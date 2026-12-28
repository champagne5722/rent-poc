import { taiwanDate } from '../cases';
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
import { effectiveNoticeOf, type TerminationNotice } from '../termination-notices/read';
import { advanceCaseAfterMoveOutInspection, type AdvanceOutcome } from './case-advance';
import { endReasonPayload, EXPIRY_MOVE_OUT_LEAD_DAYS, subleaseNoticeDeadline, type MoveOutEndReason } from './end-reason';
import { hasMovedIn } from './occupancy';
import type { DemandNoticeInput } from './content';
import { confirmedPartyIds, dbToday, findRecord, getInspection, latestDeadlineNotice, listDemandNotices, requiredLessees } from './repository';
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
  /** 雙方同意的終止日早於租期開始或晚於租期結束（#1038）。 */
  | 'out_of_term'
  /** 沒有終止通知，也沒有說結束原因是哪一種（#1603）。 */
  | 'end_reason_required'
  /** 送的是舊的「提前終止」：一方通知終止必須登記終止通知，雙方同意要明說（#1603）。 */
  | 'termination_notice_required'
  /** 原因選到期，但離租期迄日還超過 30 天（#1603）。 */
  | 'term_not_ending'
  /** 雙方同意的日期晚於今天。 */
  | 'agreed_on_in_future'
  /** 已經有終止通知，不能再改成雙方同意提前終止（#1603）。 */
  | 'termination_notice_exists'
  /** 提前終止而終止日還沒過，卻沒有入住的紀錄：先完成入住點交，或由經手方聲明承租人已經入住（#1603）。 */
  | 'not_moved_in'
  /** 終止通知的終止日早於起租日：這份租約不會起租，不走退租（怎麼結束由 #1554 做）。 */
  | 'termination_before_term_start'
  /** 屋主自租的案件有草稿或簽署中的續約案件（#1475）：先放棄續約才能退租。 */
  | 'renewal_in_progress'
  /** 終止通知已經送達（#1603）：不得單方取消退租。 */
  | 'termination_notice_served';

/**
 * 屋主提前終止包租時給包租業者的提醒（R12，ADR-0104 決議 4，條例第 30 條第 1 項）。
 * deadline 是知悉的次日起五日內的最後一天。subleaseCaseIds 是這個包租案件底下還沒結束的轉租案件，最多 100 筆，total 是全部的筆數。
 */
export interface SubleaseNoticeReminder {
  deadline: string;
  subleaseCaseIds: string[];
  total: number;
}

/** 擋下時給說明用的日期：`term_not_ending` 帶租期迄日，`termination_notice_exists` 帶通知的終止日。 */
export interface MoveOutFailureDetail {
  termEnd?: string | null;
  terminationDate?: string;
}

export type MoveOutResult =
  | { ok: true; state: 'move_out'; subleaseNotice: SubleaseNoticeReminder | null }
  | { ok: true; state: 'active' }
  | ({ ok: false; reason: MoveOutFailure } & MoveOutFailureDetail);

/**
 * 包租提前終止時給主辦組織的站內通知。不放原因文字與承租人資料：原因是使用者輸入，可能含個資。
 * by 是 lessor：屋主通知終止，條例第 30 條第 1 項的五日期限。
 * by 是 mutual：雙方同意提前終止。條例第 30 條第 1 項寫的是「出租人提前終止」，雙方同意時法律沒有明文；
 *   轉租的承租人一樣受影響，所以比照同一個期限提醒，文字寫明這是比照，不寫成法定期限。
 */
export function subleaseNoticeDueText(deadline: string, total: number, by: 'lessor' | 'mutual' = 'lessor'): { title: string; body: string } {
  const holiday = '期限的最後一天是休息日時，依民法第 122 條順延到下一個上班日。';
  if (by === 'mutual') {
    return {
      title: '包租經雙方同意提前終止：請通知轉租的承租人',
      body:
        `包租經雙方同意提前終止，底下有 ${total} 件轉租案件還沒結束。轉租不會自動終止。` +
        `租賃住宅市場發展及管理條例第 30 條第 1 項的五日期限寫的是出租人提前終止；雙方同意時法律沒有明文，建議比照在 ${deadline}（含）以前通知這些承租人終止轉租契約。` +
        holiday,
    };
  }
  return {
    title: '屋主提前終止包租：請通知轉租的承租人',
    body:
      `屋主提前終止包租，底下有 ${total} 件轉租案件還沒結束。轉租不會自動終止。` +
      `依租賃住宅市場發展及管理條例第 30 條第 1 項，請在 ${deadline}（含）以前通知這些承租人終止轉租契約。` +
      holiday,
  };
}

/** 終止通知更正成不是屋主終止之後，先前發過的期限提醒不再適用。 */
export function subleaseNoticeWithdrawnText(): { title: string; body: string } {
  return {
    title: '屋主提前終止包租的通知已更正：先前的期限不再適用',
    body: '終止通知已經更正，不再是屋主通知終止。先前請你通知轉租承租人的期限不再適用；轉租案件的狀態沒有改變，請到案件確認更正後的終止通知。',
  };
}

const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

export interface StartMoveOutInput {
  caseId: string;
  actorPartyId: string | null;
  /** 結束原因。有終止通知時一律照通知，這裡傳的不採用（雙方同意會被擋下，避免談妥的日期被悄悄丟掉）。 */
  endReason?: MoveOutEndReason | null;
  /** 經手方聲明：承租人已經入住，只是系統裡沒有入住點交紀錄。只有人按的入口會傳，自動推進不傳。 */
  movedInWithoutRecord?: boolean;
  /** 事件發生的時間，預設是現在。示範資料用它帶規格的日期（ADR-0115）。 */
  now?: Date;
  /** 今天（台灣日期）。預設由 now 算，沒有 now 時是資料庫的今天；排程傳它自己的日期。 */
  today?: string;
}

/**
 * 發起退租：案件從 active 進 move_out（dispatch 的 start_move_out）。委託管理案件沒有退租。
 * 承租人沒有這個權限（ADR-0016 決議 7），權限由 route 把關。
 * 這是進退租中唯一的入口（#1603）：人按的「發起退租」與終止通知的自動推進都走這裡，條件只寫在這裡一份。
 *
 * 結束只有三種，寫進 move_out_started 事件：
 * - 一方通知終止：必須有有效的終止通知（依據、送達日與證明）。結束原因、終止日與依據一律照通知，事件另記通知的編號。
 * - 租期到期：到期前 30 天起（EXPIRY_MOVE_OUT_LEAD_DAYS）。更早就不是到期，要走通知或雙方同意。
 * - 雙方同意提前終止：填終止日、原因與雙方同意的日期。已經有終止通知時不能用。
 * 沒有通知又沒有說是哪一種，或送舊的「提前終止」，都擋下：沒有依據、送達日與證明的單方終止進不了退租中。
 *
 * 入住的事實（提前終止而終止日還沒過時才看）：進了退租中就不能再建入住點交，所以必須已經入住
 * （hasMovedIn：入住點交雙方確認，或續約案件的新租期已開始）；沒有紀錄時，租期已開始而且經手方聲明承租人已經入住才放行，事件記 movedInDeclared。
 * 終止日已過、或原因是到期時，租約已經或即將結束，不再要求入住點交。
 * 終止通知的終止日早於起租日時不走退租（#1554）。
 *
 * 包租：屋主通知終止時，通知轉租承租人的期限在登記通知當下就已經通知業者（recordNotice），這裡只回期限與清單，不再通知一次。
 * 雙方同意提前終止時在這裡通知，文字寫明是比照。轉租案件不自動結束，狀態不變。
 */
export async function startMoveOut(tx: OrgTx, input: StartMoveOutInput): Promise<MoveOutResult> {
  // 先鎖案件：和登記終止通知依序進行，下面讀到的通知才不會漏掉剛寫入的那一筆（#1603）
  await lockCase(tx, input.caseId);
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  if (kase.kind !== 'lease' || isEntrustmentCaseKind(kase.caseKind)) return { ok: false, reason: 'not_applicable' };
  if (kase.state !== 'active') return { ok: false, reason: 'wrong_state' };
  // 續約進行中（草稿或簽署中）不得退租（#1475）。先鎖住來源案件，和建立續約案件（createRenewalCaseDraft）依序進行，
  // 兩個請求同時到達時不會一邊退租、一邊開出續約。不是租賃自管的案件鎖不到，也不會有續約
  if (kase.caseKind === 'lease' && (await lockRenewalSource(tx, kase.orgId, input.caseId)) && (await renewalInProgressOf(tx, input.caseId))) {
    return { ok: false, reason: 'renewal_in_progress' };
  }

  const today = input.today ?? (input.now ? taiwanDate(input.now) : await dbToday(tx));
  const bounds = await leaseTermBounds(tx, input.caseId);
  const isMasterLease = kase.caseKind === 'master_lease';
  const notice = await effectiveNoticeOf(tx, input.caseId);
  const given = input.endReason ?? null;
  let endReason: Exclude<MoveOutEndReason, { kind: 'unspecified_early_termination' }>;
  if (notice) {
    if (given?.kind === 'mutual_termination') return { ok: false, reason: 'termination_notice_exists', terminationDate: notice.terminationDate };
    if (bounds.termStart !== null && notice.terminationDate < bounds.termStart) return { ok: false, reason: 'termination_before_term_start' };
    endReason = endReasonOfNotice(notice, isMasterLease);
  } else {
    if (given === null) return { ok: false, reason: 'end_reason_required' };
    if (given.kind === 'unspecified_early_termination' || given.kind === 'early_termination') return { ok: false, reason: 'termination_notice_required' };
    if (given.kind === 'expiry') {
      if (bounds.termEnd !== null && today < addDays(bounds.termEnd, -EXPIRY_MOVE_OUT_LEAD_DAYS)) return { ok: false, reason: 'term_not_ending', termEnd: bounds.termEnd };
    } else {
      if (!withinTerm(given.terminationDate, bounds)) return { ok: false, reason: 'out_of_term' };
      if (given.agreedOn > today) return { ok: false, reason: 'agreed_on_in_future' };
    }
    endReason = given;
  }

  let movedInDeclared = false;
  if (endReason.kind !== 'expiry' && today <= endReason.terminationDate && !(await hasMovedIn(tx, input.caseId, bounds.termStart, today))) {
    const termStarted = bounds.termStart === null || bounds.termStart <= today;
    if (!(input.movedInWithoutRecord === true && termStarted)) return { ok: false, reason: 'not_moved_in' };
    movedInDeclared = true;
  }

  // 包租提前終止：通知轉租承租人的期限。屋主通知終止從送達日算；雙方同意從同意的日期算（比照）
  const knownOn = !isMasterLease ? null : endReason.kind === 'mutual_termination' ? endReason.agreedOn : endReason.kind === 'early_termination' ? endReason.knownOn : null;
  const noticeDeadline = knownOn === null ? null : subleaseNoticeDeadline(knownOn);

  const result = await dispatch(
    tx,
    input.caseId,
    {
      type: 'start_move_out',
      endPayload: {
        ...endReasonPayload(endReason, noticeDeadline),
        ...(notice ? { terminationNoticeId: notice.id, terminationBasis: notice.basis } : {}),
        ...(movedInDeclared ? { movedInDeclared: true } : {}),
      },
    },
    { ...(input.actorPartyId ? { actor: { partyId: input.actorPartyId } } : {}), ...(input.now ? { now: input.now } : {}) },
  );
  if (!result.ok) return { ok: false, reason: 'wrong_state' };
  await appendAudit(tx, { action: 'move_out.start', object: { type: 'case', id: input.caseId }, payload: { caseId: input.caseId } });

  const subleaseNotice = knownOn === null ? null : await remindSubleaseNotice(tx, input.caseId, knownOn, endReason.kind === 'mutual_termination' ? 'mutual' : 'silent');
  return { ok: true, state: 'move_out', subleaseNotice };
}

/**
 * 包租提前終止：算出通知轉租承租人的期限，列出還沒結束的轉租案件。
 * mode 是 lessor 或 mutual 時，底下有轉租就在主辦組織寫站內通知；silent 只算不通知（期限已經通知過）。
 */
export async function remindSubleaseNotice(tx: OrgTx, caseId: string, knownOn: string, mode: 'lessor' | 'mutual' | 'silent' = 'lessor'): Promise<SubleaseNoticeReminder> {
  const deadline = subleaseNoticeDeadline(knownOn);
  const open = await openSubleasesOf(tx, caseId);
  if (mode !== 'silent' && open.total > 0) await notify(tx, { kind: 'master_lease.sublease_notice_due', ...subleaseNoticeDueText(deadline, open.total, mode), linkPath: `/cases/${caseId}` });
  return { deadline, subleaseCaseIds: open.ids, total: open.total };
}

/** 屋主終止包租的通知更正成不是屋主終止：底下有轉租時，通知業者先前的期限不再適用。 */
export async function withdrawSubleaseNotice(tx: OrgTx, caseId: string): Promise<void> {
  if ((await openSubleasesOf(tx, caseId)).total > 0) await notify(tx, { kind: 'master_lease.sublease_notice_due', ...subleaseNoticeWithdrawnText(), linkPath: `/cases/${caseId}` });
}

/** 終止通知換成發起退租的結束原因。包租要說明是不是屋主終止，屋主終止時業者知悉的日期是送達日。 */
function endReasonOfNotice(notice: TerminationNotice, isMasterLease: boolean): Extract<MoveOutEndReason, { kind: 'early_termination' }> {
  const byLessor = notice.givenBy === 'lessor';
  return {
    kind: 'early_termination',
    terminationDate: notice.terminationDate,
    reason: notice.reason,
    terminatedByLessor: isMasterLease ? byLessor : null,
    knownOn: isMasterLease && byLessor ? notice.servedOn : null,
  };
}

/**
 * 取消退租：案件從 move_out 回 active（R10，ADR-0016 決議 7：退租點交雙方確認前，發起者得取消）。
 * - 退租點交是草稿：草稿留著，重新發起退租後沿用。
 * - 退租點交待承租人確認：撤回這筆紀錄（migration 0400），承租人不能再確認，重新發起退租後建新的退租點交。
 *   部分承租人的確認與已記的催告留在撤回的紀錄上，當作歷史。
 * - 退租點交已確認或視為完成：雙方已確認，不能取消（inspection_submitted）。
 * - 有終止通知：送達就生效，不能單方取消（termination_notice_served，#1603）。雙方同意取消由 #1602 做。
 * - 終點延後的那一段已有別的契約：資料庫擋下，丟出 23P01（termOverlapRefusalOf 轉成說明），呼叫端的交易必須回滾（#1605）。
 */
export async function cancelMoveOut(tx: OrgTx, input: { caseId: string; actorPartyId: string }): Promise<MoveOutResult> {
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { ok: false, reason: 'not_found' };
  if (kase.kind !== 'lease' || isEntrustmentCaseKind(kase.caseKind)) return { ok: false, reason: 'not_applicable' };
  if (kase.state !== 'move_out') return { ok: false, reason: 'wrong_state' };
  if (await effectiveNoticeOf(tx, input.caseId)) return { ok: false, reason: 'termination_notice_served' };
  const record = await findRecord(tx, input.caseId, { kind: 'move_out' }, 'lessor', true);
  if (record && record.state !== 'draft' && record.state !== 'pending_lessee_confirmation') return { ok: false, reason: 'inspection_submitted' };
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
