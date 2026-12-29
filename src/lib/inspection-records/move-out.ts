import { isEntrustmentCaseKind } from '../cases/case-kind';
import { appendAudit } from '../audit';
import { dispatch, getCase, openSubleasesOf } from '../case-store';
import { lockCase } from '../case-store/case-lock';
import { lockRenewalSource, renewalInProgressOf } from '../case-store/renewal';
import type { OrgTx } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import { decideHandoverRecordTransition } from '../tenancy-records';
import { leaseTermBounds, withinTerm } from '../case-ledger/terminate';
import { notify } from '../notifications';
import { advanceCaseAfterMoveOutInspection, type AdvanceOutcome } from './case-advance';
import { endReasonPayload, subleaseNoticeDeadline, type MoveOutEndReason } from './end-reason';
import type { DemandNoticeInput } from './content';
import { confirmedPartyIds, dbToday, findRecord, getInspection, latestDeadlineNotice, listDemandNotices, moveOutRecordCanProgress, requiredLessees } from './repository';
import type { InspectionView } from './types';

// 退租：發起、取消、催告、視為完成（MIL-136 資料段，租賃住宅市場發展及管理條例第 12 條第 1 項）。
//
// 呼叫端：出租方的 route，在 authorize() 通過、而且是主辦組織的成員之後呼叫，交易是主辦組織的組織交易。
// 承租人沒有這些方法。承租人的確認與補充用 confirmInspection 與 addLesseeSupplement。
//
// 平台不判斷催告的所定期限是否相當，也不判斷承租人是否仍不會同。平台只記錄出租方填的催告，
// 在所定期限屆至（資料庫的台北日期晚於所定期限）之後，讓出租方標記視為完成。
// 資料庫的觸發器守同一條規則（migration 0110_inspections_and_repairs），這裡先檢查是為了回傳明確的原因，而不是讓交易因例外回滾。
//
// 不做任何押金的結算、扣抵與返還。

// --- 發起與取消退租（F3）-----------------------------------------------------------------------------

export type MoveOutFailure =
  | 'not_found'
  | 'not_applicable'
  | 'wrong_state'
  | 'inspection_submitted'
  /** 提前終止的終止日早於租期開始或晚於租期結束（#1038）。 */
  | 'out_of_term'
  /** 包租案件提前終止，沒有說是不是屋主提前終止（R12 要靠它判斷）。 */
  | 'terminated_by_required'
  /** 屋主提前終止包租，沒有填包租業者知悉的日期。 */
  | 'known_on_required'
  /** 知悉日晚於今天。 */
  | 'known_on_in_future'
  /** 屋主自租的案件有草稿或簽署中的續約案件（#1475）：先放棄續約才能退租。 */
  | 'renewal_in_progress'
  /** 終止日之後的應收期別已經取消（#1784）：取消不能復原，退租不能再取消。 */
  | 'periods_cancelled';

/**
 * 屋主提前終止包租時給包租業者的提醒（R12，ADR-0104 決議 4，條例第 30 條第 1 項）。
 * deadline 是知悉的次日起五日內的最後一天。subleaseCaseIds 是這個包租案件底下還沒結束的轉租案件，最多 100 筆，total 是全部的筆數。
 */
export interface SubleaseNoticeReminder {
  deadline: string;
  subleaseCaseIds: string[];
  total: number;
}

export type MoveOutResult =
  | { ok: true; state: 'move_out'; subleaseNotice: SubleaseNoticeReminder | null }
  | { ok: true; state: 'active' }
  | { ok: false; reason: MoveOutFailure };

/** 包租提前終止時給主辦組織的站內通知。不放原因文字與承租人資料：原因是使用者輸入，可能含個資。 */
export function subleaseNoticeDueText(deadline: string, total: number): { title: string; body: string } {
  return {
    title: '屋主提前終止包租：請通知轉租的承租人',
    body:
      `屋主提前終止包租，底下有 ${total} 件轉租案件還沒結束。轉租不會自動終止。` +
      `依租賃住宅市場發展及管理條例第 30 條第 1 項，請在 ${deadline}（含）以前通知這些承租人終止轉租契約。` +
      '期限的最後一天是休息日時，依民法第 122 條順延到下一個上班日。',
  };
}

/**
 * 發起退租：案件從 active 進 move_out（dispatch 的 start_move_out）。委託管理案件沒有退租。
 * 承租人沒有這個權限（ADR-0016 決議 7），權限由 route 的 authorize('move_out.start') 把關。
 *
 * 結束原因（#1038）寫進 move_out_started 事件。提前終止時終止日必須在租期內。
 * 包租案件提前終止時必須說明是不是屋主提前終止；是的話必須填知悉日，系統算出通知轉租承租人的期限，
 * 列出底下還沒結束的轉租案件，並在主辦組織寫站內通知（R12）。轉租案件不自動結束，狀態不變。
 * `endReason` 是 null 時照舊發起（結束原因由畫面補上之前的相容），事件的 endReason 是 null。
 * `now` 是事件發生的時間，預設是現在。示範資料用它帶規格的日期（ADR-0115），網站的身分傳與資料庫時間差超過 5 分鐘的值會被資料庫擋下。
 */
export async function startMoveOut(
  tx: OrgTx,
  input: { caseId: string; actorPartyId: string; endReason?: MoveOutEndReason | null; now?: Date },
): Promise<MoveOutResult> {
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  if (kase.kind !== 'lease' || isEntrustmentCaseKind(kase.caseKind)) return { ok: false, reason: 'not_applicable' };
  if (kase.state !== 'active') return { ok: false, reason: 'wrong_state' };
  // 續約進行中（草稿或簽署中）不得退租（#1475）。先鎖住來源案件，和建立續約案件（createRenewalCaseDraft）依序進行，
  // 兩個請求同時到達時不會一邊退租、一邊開出續約。不是租賃自管的案件鎖不到，也不會有續約
  if (kase.caseKind === 'lease' && (await lockRenewalSource(tx, kase.orgId, input.caseId)) && (await renewalInProgressOf(tx, input.caseId))) {
    return { ok: false, reason: 'renewal_in_progress' };
  }

  const endReason = input.endReason ?? null;
  let noticeDeadline: string | null = null;
  if (endReason?.kind === 'early_termination') {
    if (!withinTerm(endReason.terminationDate, await leaseTermBounds(tx, input.caseId))) return { ok: false, reason: 'out_of_term' };
    if (kase.caseKind === 'master_lease') {
      if (endReason.terminatedByLessor === null) return { ok: false, reason: 'terminated_by_required' };
      if (endReason.terminatedByLessor) {
        if (endReason.knownOn === null) return { ok: false, reason: 'known_on_required' };
        if (endReason.knownOn > (await dbToday(tx))) return { ok: false, reason: 'known_on_in_future' };
        noticeDeadline = subleaseNoticeDeadline(endReason.knownOn);
      }
    }
  }

  const result = await dispatch(
    tx,
    input.caseId,
    { type: 'start_move_out', endPayload: endReasonPayload(endReason, noticeDeadline) },
    { actor: { partyId: input.actorPartyId }, ...(input.now ? { now: input.now } : {}) },
  );
  if (!result.ok) return { ok: false, reason: 'wrong_state' };
  await appendAudit(tx, { action: 'move_out.start', object: { type: 'case', id: input.caseId }, payload: { caseId: input.caseId } });
  // 進退租中的當下重新評估一次（#1720）：舊資料裡退租點交在案件生效中就完成的案件，這裡不評估就永遠卡在退租中
  await advanceCaseAfterMoveOutInspection(tx, { caseId: input.caseId, actorPartyId: input.actorPartyId, ...(input.now ? { now: input.now } : {}) });

  let subleaseNotice: SubleaseNoticeReminder | null = null;
  if (noticeDeadline !== null) {
    const open = await openSubleasesOf(tx, input.caseId);
    subleaseNotice = { deadline: noticeDeadline, subleaseCaseIds: open.ids, total: open.total };
    if (open.total > 0) {
      await notify(tx, { kind: 'master_lease.sublease_notice_due', ...subleaseNoticeDueText(noticeDeadline, open.total), linkPath: `/cases/${input.caseId}` });
    }
  }
  return { ok: true, state: 'move_out', subleaseNotice };
}

/**
 * 取消退租：案件從 move_out 回 active（R10，ADR-0016 決議 7：退租點交雙方確認前，發起者得取消）。
 * - 退租點交是草稿：草稿留著，重新發起退租後沿用。
 * - 退租點交待承租人確認：撤回這筆紀錄（migration 0400），承租人不能再確認，重新發起退租後建新的退租點交。
 *   部分承租人的確認與已記的催告留在撤回的紀錄上，當作歷史。
 * - 退租點交已確認或視為完成：雙方已確認，不能取消（inspection_submitted）。
 * - 終點延後的那一段已有別的契約：資料庫擋下，丟出 23P01（termOverlapRefusalOf 轉成說明），呼叫端的交易必須回滾（#1605）。
 * - 終止日之後的應收期別已經取消：不能取消（periods_cancelled，#1784）。
 */
export async function cancelMoveOut(tx: OrgTx, input: { caseId: string; actorPartyId: string }): Promise<MoveOutResult> {
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  if (kase.kind !== 'lease' || isEntrustmentCaseKind(kase.caseKind)) return { ok: false, reason: 'not_applicable' };
  if (kase.state !== 'move_out') return { ok: false, reason: 'wrong_state' };
  const record = await findRecord(tx, input.caseId, { kind: 'move_out' }, 'lessor', true);
  if (record && record.state !== 'draft' && record.state !== 'pending_lessee_confirmation') return { ok: false, reason: 'inspection_submitted' };
  // 應收期別已經取消過（#1784）：取消不能復原，退租也就不能再取消。屋主有「結束此案件」的出口時能在退租中取消應收期別
  // （src/lib/case-ledger/cancel-authority.ts）；之後案件只能往前走（結算，或結束此案件）。先鎖案件，和取消應收期別依序進行
  await lockCase(tx, input.caseId);
  if (await hasCancelledPeriods(tx, input.caseId)) return { ok: false, reason: 'periods_cancelled' };
  const withdrawn = record?.state === 'pending_lessee_confirmation' ? record : null;
  if (withdrawn) {
    // 先撤回再轉移：資料庫要求撤回時案件仍在退租中
    await tx.query(
      `UPDATE org.inspection_records SET state = 'withdrawn', withdrawn_at = now(), withdrawn_by_party_id = $3
        WHERE id = $1 AND case_id = $2 AND org_id = current_setting('app.org_id', true)`,
      [withdrawn.id, input.caseId, input.actorPartyId],
    );
  }
  // 期間的終點延後時，資料庫在這裡鎖住物件再檢查重疊（migration 0514）。稽核一律在這之後才寫：寫稽核會握住組織的稽核鏈，
  // 送簽是先鎖物件、再寫稽核，順序相反時兩邊同時發生會互等，資料庫會中止其中一方
  const result = await dispatch(tx, input.caseId, { type: 'cancel_move_out' }, { actor: { partyId: input.actorPartyId } });
  if (withdrawn) await appendAudit(tx, { action: 'inspection.withdraw', object: { type: 'inspection', id: withdrawn.id }, payload: { caseId: input.caseId } });
  if (!result.ok) return { ok: false, reason: 'wrong_state' };
  await appendAudit(tx, { action: 'move_out.cancel', object: { type: 'case', id: input.caseId }, payload: { caseId: input.caseId } });
  return { ok: true, state: 'active' };
}

// --- 催告 ------------------------------------------------------------------------------------------------

export type DemandNoticeFailure =
  | 'not_found'
  | 'not_move_out'
  | 'invalid_transition'
  /** 催告日晚於資料庫的今天。 */
  | 'noticed_in_future'
  /** 所定期限不在今天之後：期限已過才記，等於事後補一筆沒有經過期間的催告。 */
  | 'deadline_not_in_future';

export type DemandNoticeResult = { ok: true; view: InspectionView; noticeId: string } | { ok: false; reason: DemandNoticeFailure };

/**
 * 記一筆催告。退租點交必須在待承租人確認（出租方已送出，承租人還沒有全部確認）。
 * 同一份點交可以記多筆（例如延長期限）。視為完成依據所定期限最晚的那一筆。
 * 記了催告不會推進案件，也不會把點交標為完成：所定期限屆至之後，出租方要另外標記視為完成。
 * 稽核 payload 只放 ID 與送達方式，不放內容。
 */
export async function recordDemandNotice(
  tx: OrgTx,
  input: { caseId: string; recordId: string; actorPartyId: string; notice: DemandNoticeInput },
): Promise<DemandNoticeResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.kind !== 'move_out') return { ok: false, reason: 'not_move_out' };
  if (record.state !== 'pending_lessee_confirmation') return { ok: false, reason: 'invalid_transition' };
  const today = await dbToday(tx);
  if (input.notice.noticedOn > today) return { ok: false, reason: 'noticed_in_future' };
  if (input.notice.deadlineOn <= today) return { ok: false, reason: 'deadline_not_in_future' };

  const id = newUlid();
  await tx.query(
    `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8)`,
    [id, input.caseId, record.id, input.notice.noticedOn, input.notice.deadlineOn, input.notice.method, input.notice.content, input.actorPartyId],
  );
  await appendAudit(tx, {
    action: 'inspection.demand_notice',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: input.caseId, noticeId: id, method: input.notice.method },
  });
  return { ok: true, view: (await getInspection(tx, input.caseId, record.id, 'lessor'))!, noticeId: id };
}

// --- 視為完成 ---------------------------------------------------------------------------------------------

export type DeemFailure =
  | 'not_found'
  | 'not_move_out'
  | 'invalid_transition'
  | 'no_demand_notice'
  /** 所定期限最晚的那一筆還沒屆至。 */
  | 'deadline_not_passed'
  /** 全部承租人已經確認：那是確認完成，不是視為完成。 */
  | 'already_confirmed';

export type DeemResult =
  | { ok: true; view: InspectionView; noticeId: string; advance: AdvanceOutcome }
  | { ok: false; reason: DeemFailure; /** deadline_not_passed 時，所定期限最晚的那一筆的所定期限。 */ deadlineOn?: string };

/**
 * 出租方標記「依條例第 12 條第 1 項視為完成點交」。
 * 條件：退租點交、待承租人確認、有催告、所定期限最晚的那一筆已屆至（資料庫日期，期限當天不算屆至）、
 * 全部承租人還沒有都確認。紀錄的狀態是 deemed_completed，與承租人確認的 confirmed 分開，並記下依據的催告與標記的人。
 * 標記之後案件進 settling（催告路徑，任何案件種類都能推進）。同一個交易，推進失敗時標記一起回滾。
 */
export async function markDeemedCompleted(tx: OrgTx, input: { caseId: string; recordId: string; actorPartyId: string }): Promise<DeemResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.kind !== 'move_out') return { ok: false, reason: 'not_move_out' };
  if (!decideHandoverRecordTransition(record.state, { type: 'deem_completed' }).ok) return { ok: false, reason: 'invalid_transition' };
  // 動作表已限制案件在退租中。這裡在鎖住紀錄之後再看一次，和取消退租依序進行（#1720）
  if (!(await moveOutRecordCanProgress(tx, record))) return { ok: false, reason: 'invalid_transition' };

  const latest = latestDeadlineNotice(await listDemandNotices(tx, input.caseId, record.id));
  if (!latest) return { ok: false, reason: 'no_demand_notice' };
  if (!((await dbToday(tx)) > latest.deadlineOn)) return { ok: false, reason: 'deadline_not_passed', deadlineOn: latest.deadlineOn };

  const lessees = await requiredLessees(tx, input.caseId);
  const confirmed = new Set(await confirmedPartyIds(tx, record.id));
  if (lessees.length > 0 && lessees.every((l) => confirmed.has(l.partyId))) return { ok: false, reason: 'already_confirmed' };

  await tx.query(
    `UPDATE org.inspection_records
        SET state = 'deemed_completed', deemed_completed_at = now(), deemed_by_party_id = $3, deemed_notice_id = $4
      WHERE id = $1 AND case_id = $2 AND org_id = current_setting('app.org_id', true)`,
    [record.id, input.caseId, input.actorPartyId, latest.id],
  );
  await appendAudit(tx, {
    action: 'inspection.deem_complete',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: input.caseId, noticeId: latest.id },
  });
  const advance = await advanceCaseAfterMoveOutInspection(tx, { caseId: input.caseId, actorPartyId: input.actorPartyId });
  return { ok: true, view: (await getInspection(tx, input.caseId, record.id, 'lessor'))!, noticeId: latest.id, advance };
}

/** 這件案件有沒有已取消的應收期別。只有取消應收期別（提前終止）會把期別改成已取消。 */
async function hasCancelledPeriods(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.receivable_periods WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND state = 'cancelled' LIMIT 1`,
    [caseId],
  );
  return rows.length > 0;
}

// --- 重新檢查（#1720）--------------------------------------------------------------------------------------

export type ReevaluateResult = { ok: true; outcome: AdvanceOutcome } | { ok: false; reason: 'not_found' | 'not_applicable' };

/**
 * 已經卡住的案件的出口（#1720）：案件在退租中，推進到結算中的前提（雙方確認、點交證明完成、記錄在系統外完成或視為完成）
 * 早就成立，卻沒有被評估過。使用者自己按，系統照現有的規則重新評估一次；前提不成立時什麼都不寫，回報還缺什麼。
 * 不新增任何規則，也不替任何人確認：判斷仍是 canAdvanceToSettling，轉移仍走 dispatch()。
 */
export async function reevaluateMoveOut(tx: OrgTx, input: { caseId: string; actorPartyId: string }): Promise<ReevaluateResult> {
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  if (kase.kind !== 'lease' || isEntrustmentCaseKind(kase.caseKind)) return { ok: false, reason: 'not_applicable' };
  // 先鎖退租點交：和確認、取消退租依序進行
  await findRecord(tx, input.caseId, { kind: 'move_out' }, 'lessor', true);
  const outcome = await advanceCaseAfterMoveOutInspection(tx, { caseId: input.caseId, actorPartyId: input.actorPartyId });
  if (outcome.advanced) await appendAudit(tx, { action: 'move_out.reevaluate', object: { type: 'case', id: input.caseId }, payload: { caseId: input.caseId, via: outcome.via } });
  return { ok: true, outcome };
}
