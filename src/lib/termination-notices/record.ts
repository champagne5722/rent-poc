import { checkOnBehalf } from '../access/decide-access';
import { appendAudit } from '../audit';
import { loadOnBehalfFacts } from '../authorize/on-behalf-facts';
import { leaseTermBounds } from '../case-ledger/terminate';
import { getCase, type CaseRecord } from '../case-store';
import { lockCase } from '../case-store/case-lock';
import { getContract } from '../contracts/repository';
import { remindSubleaseNotice, type SubleaseNoticeReminder } from '../inspection-records/move-out';
import { dbToday } from '../inspection-records/repository';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { advanceAfterTerminationNotice, type NoticeAdvance } from './advance';
import { noticeTermsOf } from './contract-terms';
import { effectiveNoticeOf, listNotices, type EvidenceRef, type TerminationNotice } from './read';
import { decideNotice, type NoticeCaseKind, type NoticeFacts, type NoticeInput, type NoticeRefusal } from './rules';

// 登記與更正終止通知（#1603，規格 #1585「終止通知」）。
//
// 呼叫端：route，在授權通過之後呼叫。主辦組織走自己的組織交易；代管案件的屋主走 withCaseMemberTx（業者的委託範圍不含點交時）。
// 平台只記錄，不判斷事由成不成立。資料庫的觸發器與 CHECK 守同一組規則（migration 0580），這裡先檢查是為了回明確的原因。

export type NoticeFailure =
  | { reason: 'not_found' }
  | { reason: 'not_applicable' }
  /** 登記：案件不在生效中。更正：不在生效中或退租中。 */
  | { reason: 'wrong_state' }
  /** 屋主登記時，業者的委託範圍含點交，由業者登記。 */
  | { reason: 'handler_records' }
  /** 已經有一筆通知，記錯時走更正。 */
  | { reason: 'notice_exists' }
  /** 要更正的不是有效的那一筆（沒有這一筆，或已經被更正過）。 */
  | { reason: 'notice_not_effective' }
  /** 屋主更正業者附證明檔的那一筆，沒有附自己的：屋主讀不到業者的檔，不能沿用。 */
  | { reason: 'evidence_required' }
  /** 退租中的案件，終止日更正成早於租期起日。 */
  | { reason: 'before_term_start' }
  | { reason: NoticeRefusal; earliestDate: string | null };

export interface NoticeRequest {
  caseId: string;
  notice: NoticeInput;
  /** 更正時：被更正的通知與原因。第一次登記時是 null。 */
  correction: { noticeId: string; reason: string } | null;
  actorPartyId: string;
  path: 'host_org' | 'case_member';
}

const CASE_KINDS: readonly string[] = ['lease', 'master_lease', 'sublease'];

/** 判斷要用到的事實：案件種類、契約的約定、租期迄日與今天。 */
export async function noticeFactsOf(tx: OrgTx, kase: CaseRecord): Promise<NoticeFacts> {
  const terms = noticeTermsOf(kase.currentContractId ? await getContract(tx, kase.currentContractId) : null);
  return {
    caseKind: kase.caseKind as NoticeCaseKind,
    agreedAnyTime: terms.anyTime,
    emailAgreed: terms.email,
    termEnd: (await leaseTermBounds(tx, kase.id)).termEnd,
    today: await dbToday(tx),
  };
}

/** 代管案件的業者現在能不能登記：和業者自己登記時的四個條件相同（委託有效、範圍含點交、業別已驗證、有可簽章的管理人員）。 */
export async function handlerCanRecord(tx: OrgTx, caseId: string): Promise<boolean> {
  return checkOnBehalf(await loadOnBehalfFacts(tx, caseId, new Date(), 'case_member'), 'inspection') === null;
}

/** 能不能寫入。只讀不寫，route 在寫證明檔之前先呼叫一次，交易內再呼叫一次。 */
export async function checkNotice(tx: OrgTx, input: NoticeRequest & { hasEvidence: boolean }): Promise<NoticeFailure | null> {
  const kase = await getCase(tx, input.caseId);
  if (!kase) return { reason: 'not_found' };
  if (!CASE_KINDS.includes(kase.caseKind)) return { reason: 'not_applicable' };
  if (kase.state !== 'active' && !(kase.state === 'move_out' && input.correction)) return { reason: 'wrong_state' };
  if (input.path === 'case_member' && (await handlerCanRecord(tx, input.caseId))) return { reason: 'handler_records' };

  const effective = await effectiveNoticeOf(tx, input.caseId);
  if (input.correction === null && effective) return { reason: 'notice_exists' };
  if (input.correction !== null && effective?.id !== input.correction.noticeId) return { reason: 'notice_not_effective' };

  if (input.path === 'case_member' && !input.hasEvidence && effective?.recordedByPartyId !== input.actorPartyId) return { reason: 'evidence_required' };

  const decision = decideNotice(input.notice, await noticeFactsOf(tx, kase));
  if (!decision.ok) return { reason: decision.reason, earliestDate: decision.earliestDate ?? null };
  // 起日和發起退租用同一個來源，舊案件沒有租期時用應收期別補
  const { termStart } = await leaseTermBounds(tx, input.caseId);
  if (kase.state === 'move_out' && termStart !== null && input.notice.terminationDate < termStart) return { reason: 'before_term_start' };
  return null;
}

export type RecordNoticeResult = { ok: true; notice: TerminationNotice; advance: NoticeAdvance; subleaseNotice: SubleaseNoticeReminder | null } | { ok: false; failure: NoticeFailure };

/**
 * 寫一筆通知（或更正），再看案件能不能進退租中，同一個交易。
 * evidence 是證明檔。更正時沒有附新的檔就沿用被更正的那一筆：錯的通常是日期，不是證明。
 * 退租中更正終止日時，資料庫同時更新這件案件佔著的期間；延後的那一段已有別的契約時丟 23P01（termOverlapRefusalOf 轉成說明），交易必須回滾。
 * 稽核只放編號、依據、通知的一方與方式，不放日期與原因。
 */
export async function recordNotice(tx: OrgTx, input: NoticeRequest & { evidence: EvidenceRef | null }): Promise<RecordNoticeResult> {
  // 同一件案件的兩個請求依序進來，第二個讀得到第一個寫的通知
  await lockCase(tx, input.caseId);
  const failure = await checkNotice(tx, { ...input, hasEvidence: input.evidence !== null });
  if (failure) return { ok: false, failure };

  const previous = input.correction && (await effectiveNoticeOf(tx, input.caseId));
  const id = newUlid();
  const { notice, correction, evidence } = input;
  await tx.query(
    `INSERT INTO org.termination_notices
       (id, org_id, case_id, corrects_notice_id, correction_reason, given_by, basis, cause, noticed_on, served_on, method, termination_date,
        demand_noticed_on, demand_deadline_on, reason, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
     SELECT $1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8::date, $9::date, $10, $11::date, $12::date, $13::date, $14,
            coalesce($15, p.evidence_key), coalesce($16, p.evidence_sha256), coalesce($17, p.evidence_name), coalesce($18, p.evidence_content_type), $19
       FROM (SELECT 1) one
       LEFT JOIN org.termination_notices p ON p.org_id = current_setting('app.org_id', true) AND p.case_id = $2 AND p.id = $3`,
    [
      id, input.caseId, correction?.noticeId ?? null, correction?.reason ?? null, notice.givenBy, notice.basis, notice.cause, notice.noticedOn, notice.servedOn,
      notice.method, notice.terminationDate, notice.demandNoticedOn, notice.demandDeadlineOn, notice.reason,
      evidence?.objectKey ?? null, evidence?.sha256 ?? null, evidence?.fileName ?? null, evidence?.contentType ?? null, input.actorPartyId,
    ],
  );
  await appendAudit(tx, {
    action: correction ? 'termination_notice.correct' : 'termination_notice.record',
    object: { type: 'case', id: input.caseId },
    payload: { caseId: input.caseId, noticeId: id, ...(correction ? { correctsNoticeId: correction.noticeId } : {}), basis: notice.basis, givenBy: notice.givenBy, method: notice.method },
  });
  const advance = await advanceAfterTerminationNotice(tx, { caseId: input.caseId, actorPartyId: input.actorPartyId });
  // 包租已在退租中時，更正成屋主終止或更正送達日，會改變通知轉租承租人的期限：重新算，並再通知一次
  const deadlineChanged = previous !== null && notice.givenBy === 'lessor' && (previous.givenBy !== 'lessor' || previous.servedOn !== notice.servedOn);
  const kase = (await getCase(tx, input.caseId))!;
  const corrected = !advance.advanced && deadlineChanged && kase.state === 'move_out' && kase.caseKind === 'master_lease';
  const subleaseNotice = advance.advanced ? advance.subleaseNotice : corrected ? await remindSubleaseNotice(tx, input.caseId, notice.servedOn) : null;
  return { ok: true, notice: (await listNotices(tx, input.caseId)).find((n) => n.id === id)!, advance, subleaseNotice };
}
