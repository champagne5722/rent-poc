import { appendAudit } from '../audit';
import { moveOutEndSource } from '../case-end-source';
import { getDepositBalance, pendingCancellation } from '../case-ledger';
import { dispatch, getCase, hasValidMandate, openSubleasesOf } from '../case-store';
import { MOVE_OUT_CLOSE_FIXED_FACTS } from '../inspection-records/case-advance';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { toRecord, type SettlementRow, SETTLEMENT_COLUMNS } from './read';
import {
  type RecordSettlementInput,
  type RecordSettlementResult,
  type SettlementFailure,
} from './types';

// 記錄系統外結算並結案（MIL-243，事實檔 2.3）。一個動作做兩件事：寫一筆系統外結算紀錄，並呼叫 dispatch(close)。
// 結案事件、結算紀錄與稽核事件在呼叫端的同一個交易，任一失敗一起回滾。
//
// 呼叫端必須先 authorize('case.close', ...)。兩條路徑（MIL-246）：主辦組織的人員（`path` 是 host_org），
// 與委託已無效後的屋主（`path` 是 case_member，走 withCaseMemberTx，寫入的是案件所在組織的表）。
// 這個函式不檢查權限，只檢查案件的事實。屋主路徑多檢查一條：案件必須是代管租賃案件，而且委託已無效
// （`registry.on_behalf_mandate` 回零列）。判定必須在案件所在的組織內做，授權當下屋主的交易還沒有組織脈絡。資料庫的觸發器 org.case_settlements_before_insert 再檢查一次：
// 案件是租賃案件、正在結算中、結算日不晚於今天、記錄人是目前的使用者、包租案件底下沒有未結束的轉租案件。
//
// 提前終止之後還有該取消而沒取消的應收期別時，回 periods_pending_cancellation，什麼都不寫（#1721）。
//
// 押金餘額不是 0 時仍然結案，但必須填未結原因（R2，ADR-0016 決議 6，#1038）。沿用 decideClose：事件放使用者填的未結原因，
// dispatch 另寫 case.unsettled_close 稽核（稽核不放原因文字）。只讀餘額，不寫任何台帳。
// 備註只存在 org.case_settlements。案件事件與稽核事件都不放備註（事件寫入後刪不掉，ADR-0019 決議 5）。

/** 資料庫的台北日期，與觸發器用同一個來源。 */
async function todayInTaipeiFromDb(tx: OrgTx): Promise<string> {
  const { rows } = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d`);
  return rows[0].d;
}

/** 鎖住案件列。同一個案件的兩個併發請求依序進來，第二個讀到的是結案後的狀態，回 wrong_state。 */
async function lockCase(tx: OrgTx, caseId: string): Promise<void> {
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true) FOR UPDATE`, [caseId]);
}

/**
 * 案件現在能不能記錄：回擋下的原因，能記錄回 null。只讀不寫。
 * route 在動作表因案件狀態拒絕時用它決定回 404、409 not_applicable 或 409 wrong_state。
 */
export async function settlementBlocker(tx: OrgTx, caseId: string): Promise<SettlementFailure | null> {
  const kase = await getCase(tx, caseId);
  if (!kase) return { reason: 'not_found' };
  if (kase.kind !== 'lease') return { reason: 'not_applicable' };
  if (kase.state !== 'settling') return { reason: 'wrong_state' };
  if (kase.caseKind === 'master_lease') {
    const open = await openSubleasesOf(tx, caseId);
    if (open.total > 0) return { reason: 'open_subleases', subleaseCaseIds: open.ids, total: open.total };
  }
  return null;
}

/**
 * 有待取消的期別時，要不要擋下這次結算（#1721）。只擋自己能取消應收期別的人：
 * - 主辦組織的路徑：呼叫端傳 `canCancelPeriods`（route 用 hasCancelPeriodsAccess 算）。沒有傳時當作能取消。
 *   代管業者的委託範圍不含收租時不能取消（ledger.cancel_periods），所以不擋。
 * - 屋主的路徑（case_member，MIL-246）：屋主沒有取消應收期別的權限（#1182），不擋。
 * 不擋的兩種情況，預繳的租金仍會留在已結案的案件，是已知的缺口（PR #1735 的缺口聲明）。
 */
function canBlockOnPendingPeriods(input: RecordSettlementInput): boolean {
  return input.path === 'host_org' && input.canCancelPeriods !== false;
}

export async function recordSettlement(tx: OrgTx, input: RecordSettlementInput): Promise<RecordSettlementResult> {
  await lockCase(tx, input.caseId);
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, failure: { reason: 'not_found' } };
  if (kase.kind !== 'lease') return { ok: false, failure: { reason: 'not_applicable' } };
  if (kase.state !== 'settling') return { ok: false, failure: { reason: 'wrong_state' } };
  if (input.path === 'case_member') {
    // 屋主只能結自己的代管租賃案件，而且委託已無效。授權已擋過，這裡是防禦：函式不信任呼叫端
    if (kase.caseKind !== 'lease' || kase.businessType !== 'managed') return { ok: false, failure: { reason: 'not_found' } };
    if (await hasValidMandate(tx, input.caseId)) return { ok: false, failure: { reason: 'mandate_still_valid' } };
  }
  if (input.settledOn > (await todayInTaipeiFromDb(tx))) return { ok: false, failure: { reason: 'settled_on_in_future' } };
  if (kase.caseKind === 'master_lease') {
    const open = await openSubleasesOf(tx, input.caseId);
    if (open.total > 0) return { ok: false, failure: { reason: 'open_subleases', subleaseCaseIds: open.ids, total: open.total } };
  }

  // 先檢查未結原因再寫：餘額不是 0 而沒有原因時什麼都不寫
  const balance = await getDepositBalance(tx, input.caseId);
  const unsettledDeposit = balance !== 0;
  const unsettledReason = input.unsettledReason?.trim() || null;
  if (unsettledDeposit && unsettledReason === null) return { ok: false, failure: { reason: 'unsettled_reason_required' } };

  // 提前終止之後、該取消而還沒取消的應收期別（#1721）：先擋下，請使用者先取消應收期別。
  // 結案後不能再取消，放行的話配在上面的租金會永遠留在租金收入，沒有配置的也會留成生效未入帳的期別。不代為取消：取消不能復原，必須由人按。
  // 案件已經鎖住，取消應收期別也鎖同一列，所以這裡讀到的就是提交時的樣子。
  // 只在呼叫者自己能取消時擋下（canBlockOnPendingPeriods）：擋下一個自己解不開的人，案件就結不了。
  if (canBlockOnPendingPeriods(input)) {
    const pending = await pendingCancellation(tx, input.caseId);
    if (pending) return { ok: false, failure: { reason: 'periods_pending_cancellation', ...pending } };
  }

  // 先寫紀錄再結案：觸發器要求案件仍在結算中
  const id = newUlid();
  const evidence = input.evidence;
  const { rows } = await tx.query<SettlementRow>(
    `INSERT INTO org.case_settlements
       (id, org_id, case_id, method, settled_on, note, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, now()))
     RETURNING ${SETTLEMENT_COLUMNS}`,
    [
      id,
      input.caseId,
      input.method,
      input.settledOn,
      input.note,
      evidence?.objectKey ?? null,
      evidence?.sha256 ?? null,
      evidence?.fileName ?? null,
      evidence?.contentType ?? null,
      input.actorPartyId,
      input.now ?? null,
    ],
  );

  // 結束的來源（#1556）：走退租結案時，從發起退租那一筆帶過來。沒有填原因是空值，不猜
  const endSource = await moveOutEndSource(tx, input.caseId);
  const closed = await dispatch(
    tx,
    input.caseId,
    {
      type: 'close',
      unsettled: { depositBalanceNonZero: unsettledDeposit, ...MOVE_OUT_CLOSE_FIXED_FACTS },
      unsettledReason: unsettledDeposit ? unsettledReason : null,
      endSource,
    },
    { actor: { partyId: input.actorPartyId }, expectedVersion: kase.stateVersion, ...(input.now ? { now: input.now } : {}) },
  );
  // 案件在結算中，未結原因也已備妥，純函式不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!closed.ok) throw new Error(`案件 ${input.caseId} 在結算中卻不接受結案`);

  await appendAudit(tx, {
    action: 'case.settlement_record',
    object: { type: 'case', id: input.caseId },
    payload: { case_id: input.caseId, method: input.method },
  });
  return { ok: true, record: toRecord(rows[0]), unsettledDeposit };
}
