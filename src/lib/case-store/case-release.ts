import { appendAudit } from '../audit';
import { taiwanDate } from '../cases';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { dispatch } from './dispatch';
import { masterLeaseReleasable } from './master-lease-release';
import { getTerminationDate } from './termination-date';

// 結束此案件的資料函式（MIL-246，事實檔 2.4，ADR-0024 修訂）。委託已無效的代管租賃案件，在生效中或退租中轉成已結案。
// 主辦組織的管理員與屋主共用同一個函式：管理員走 `inOrgTxAs`，屋主走 `withCaseMemberTx`（屋主是別的組織的成員，
// 寫的是業者組織的案件）。差別只在 `by`，只進稽核事件。
//
// 規則：
// - 轉移重用 `handover_effective`（生效中、退租中轉已結案，事件 `handed_over`，`dispatch` 寫未結的稽核）。
//   移交包 ID 欄位填這次操作的 ULID，不新增第二種轉移。
// - 條件是委託已無效：`registry.on_behalf_mandate` 回零列，與凍結規則（MIL-245）同一個判定。
//   委託仍然有效時什麼都不寫，回 `mandate_still_valid`。
// - 不搬資料，不通知承租人，不選去向，不收備註。款項與押金的交付在系統外處理。
// - 呼叫端必須先通過 `case.release` 的授權。屋主的交易（`CaseMemberTx`）寫入的組織脈絡是案件所在的組織，
//   所以呼叫端必須傳 `tx.caseId`，不接受別的案件 ID。
// - 判定「委託已無效」必須在組織脈絡內做。授權當下屋主的交易還沒有組織脈絡，所以條件放在這裡，不放在 decideAccess。
//
// 包租案件（MIL-257）：同一個函式加一個分支，只有屋主（`by` 是 `lessor`）能走。
// - 條件由 `masterLeaseReleasable` 判定（租期已過、沒有進行中的轉租、案件有來源申請），載入旗標用同一個函式。
// - 轉移是 `release_master_lease`：事件 `closed` 加 `via=owner_release`，沒有 `audit_unsettled_close`。
// - 允許的狀態多一個結算中（包租案件進結算後屋主也要有出口）。代管租賃在結算中另有屋主的結算路徑，這裡仍回 `wrong_state`。
// - 稽核沿用 `case.release`，payload 只有 `{ by }`。
//
// 記了終止日的代管租賃案件（#1786）：終止日只有一個來源（getTerminationDate）。這一天還沒到時租約還沒結束，
// 不能用這個入口先把案件結掉，回 `end_date_not_reached`，什麼都不寫。到了之後和以前一樣能結束。
// 沒有記終止日（到期、沒有填原因、已取消退租）的案件不受影響。包租案件的條件不動。

/** 誰結束的：主辦組織的管理員（`host_org`）或屋主（`lessor`）。只進稽核事件。 */
export type ReleasedBy = 'host_org' | 'lessor';

export type ReleaseCaseResult =
  | { ok: true; state: 'closed'; stateVersion: number }
  /** 案件不在生效中或退租中，或同時有人先結束了。 */
  | { ok: false; reason: 'wrong_state' }
  /** 委託仍然有效：由業者照常處理，不能結束。 */
  | { ok: false; reason: 'mandate_still_valid' }
  /** 代管租賃案件記下的終止日還沒到（#1786）。terminationDate 是記下的那一天。 */
  | { ok: false; reason: 'end_date_not_reached'; terminationDate: string }
  /** 包租案件：租期還沒過，或沒填租期。 */
  | { ok: false; reason: 'master_lease_term_not_ended' }
  /** 包租案件：這個物件有進行中的轉租案件。 */
  | { ok: false; reason: 'sublease_in_progress' }
  /** 不是這個組織的代管租賃或包租案件，或沒有來源申請的舊包租案件。授權通過後不會發生，保留給防禦。 */
  | { ok: false; reason: 'not_found' };

/**
 * 這個代管租賃案件現在有沒有有效的委託。判定與凍結規則相同：`registry.on_behalf_mandate` 回一列才是有效。
 * 函式只在組織脈絡內有意義：它看 `app.org_id`，案件必須是這個組織的代管租賃案件。其他情況一律回零列，也就是「無效」。
 * 所以呼叫端必須在已切到案件所在組織的交易內呼叫（組織交易，或 `withCaseMemberTx` 的 fn 內）。
 */
export async function hasValidMandate(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query('SELECT 1 FROM registry.on_behalf_mandate($1)', [caseId]);
  return rows.length > 0;
}

export async function releaseCase(
  tx: OrgTx,
  caseId: string,
  input: { actorPartyId: string; by: ReleasedBy },
  now: Date = new Date(),
): Promise<ReleaseCaseResult> {
  // 只認目前組織自己的代管租賃案件與包租案件。屋主的交易能看到整個案件組織，所以明確限定 org_id。
  // 鎖住案件列：同一個案件的兩個併發請求依序進來，第二個讀到已結案，回 wrong_state
  const { rows } = await tx.query<{ state: string; state_version: number; case_kind: string }>(
    `SELECT state, state_version, case_kind FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)
        AND ((case_kind = 'lease' AND business_type = 'managed') OR case_kind = 'master_lease')
      FOR UPDATE`,
    [caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  const { state, state_version: stateVersion } = rows[0];
  const isMasterLease = rows[0].case_kind === 'master_lease';

  if (isMasterLease) {
    // 包租案件只有屋主能結束。主辦組織的路徑不會進來（動作表沒有給包租的主辦組織角色），防禦用
    if (input.by !== 'lessor') return { ok: false, reason: 'not_found' };
    const check = await masterLeaseReleasable(tx, caseId, now);
    switch (check) {
      case 'ok':
        break;
      case 'wrong_state':
        return { ok: false, reason: 'wrong_state' };
      case 'term_not_ended':
        return { ok: false, reason: 'master_lease_term_not_ended' };
      case 'sublease_in_progress':
        return { ok: false, reason: 'sublease_in_progress' };
      case 'not_found':
      case 'no_source_request':
        return { ok: false, reason: 'not_found' };
    }
    const released = await dispatch(tx, caseId, { type: 'release_master_lease' }, { now, actor: { partyId: input.actorPartyId }, expectedVersion: stateVersion });
    // 狀態與案件種類都已檢查，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
    if (!released.ok) throw new Error(`案件 ${caseId} 在 ${state} 卻不接受屋主結束包租`);
    await appendAudit(tx, { action: 'case.release', object: { type: 'case', id: caseId }, payload: { by: input.by } });
    return { ok: true, state: 'closed', stateVersion: released.stateVersion };
  }

  if (state !== 'active' && state !== 'move_out') return { ok: false, reason: 'wrong_state' };
  // 委託仍然有效：什麼都不寫
  if (await hasValidMandate(tx, caseId)) return { ok: false, reason: 'mandate_still_valid' };
  // 案件列已經鎖住：發起與取消退租都要改案件列，所以這裡讀到的終止日在這個交易結束前不會變
  const terminationDate = await getTerminationDate(tx, caseId);
  if (terminationDate !== null && taiwanDate(now) < terminationDate) return { ok: false, reason: 'end_date_not_reached', terminationDate };

  const result = await dispatch(
    tx,
    caseId,
    { type: 'handover_effective', handoverId: newUlid(), effectiveDate: taiwanDate(now) },
    { now, actor: { partyId: input.actorPartyId }, expectedVersion: stateVersion },
  );
  // 案件在生效中或退租中，生效日是今天，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!result.ok) throw new Error(`案件 ${caseId} 在 ${state} 卻不接受結束`);

  // payload 只放結束方。結束不收備註，事件裡沒有使用者輸入
  await appendAudit(tx, {
    action: 'case.release',
    object: { type: 'case', id: caseId },
    payload: { by: input.by },
  });
  return { ok: true, state: 'closed', stateVersion: result.stateVersion };
}
