import { appendAudit } from '../audit';
import { taiwanDate } from '../cases';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { dispatch } from './dispatch';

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

/** 誰結束的：主辦組織的管理員（`host_org`）或屋主（`lessor`）。只進稽核事件。 */
export type ReleasedBy = 'host_org' | 'lessor';

export type ReleaseCaseResult =
  | { ok: true; state: 'closed'; stateVersion: number }
  /** 案件不在生效中或退租中，或同時有人先結束了。 */
  | { ok: false; reason: 'wrong_state' }
  /** 委託仍然有效：由業者照常處理，不能結束。 */
  | { ok: false; reason: 'mandate_still_valid' }
  /** 不是這個組織的代管租賃案件。授權通過後不會發生，保留給防禦。 */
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
  // 只認目前組織自己的代管租賃案件。屋主的交易能看到整個案件組織，所以明確限定 org_id。
  // 鎖住案件列：同一個案件的兩個併發請求依序進來，第二個讀到已結案，回 wrong_state
  const { rows } = await tx.query<{ state: string; state_version: number }>(
    `SELECT state, state_version FROM org.cases
      WHERE id = $1 AND org_id = current_setting('app.org_id', true)
        AND kind = 'lease' AND case_kind = 'lease' AND business_type = 'managed'
      FOR UPDATE`,
    [caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  if (rows[0].state !== 'active' && rows[0].state !== 'move_out') return { ok: false, reason: 'wrong_state' };
  // 委託仍然有效：什麼都不寫
  if (await hasValidMandate(tx, caseId)) return { ok: false, reason: 'mandate_still_valid' };

  const result = await dispatch(
    tx,
    caseId,
    { type: 'handover_effective', handoverId: newUlid(), effectiveDate: taiwanDate(now) },
    { now, actor: { partyId: input.actorPartyId }, expectedVersion: rows[0].state_version },
  );
  // 案件在生效中或退租中，生效日是今天，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!result.ok) throw new Error(`案件 ${caseId} 在 ${rows[0].state} 卻不接受結束`);

  // payload 只放結束方。結束不收備註，事件裡沒有使用者輸入
  await appendAudit(tx, {
    action: 'case.release',
    object: { type: 'case', id: caseId },
    payload: { by: input.by },
  });
  return { ok: true, state: 'closed', stateVersion: result.stateVersion };
}
