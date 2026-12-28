import { getCase, listCurrentPartyRelations, type CaseRecord } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import { noticeHoldOf } from './advance';
import { readRentArrears } from './arrears';
import { effectiveNoticeOf, listNotices } from './read';
import { handlerCanRecord, moveOutInspectionConfirmed, noticeFactsOf } from './record';
import { availableBases, causesOf, earliestTerminationDate, giversOf, hasNoPriorNoticeException, NO_PRIOR_NOTICE_NOT_COVERED } from './rules';
import { hostNotice, publicNotice, recorderNotice } from './views';

// 讀終止通知的回應（#1603）。呼叫端先授權。

/** 登記時要的資料：能用的依據（契約勾「不得任意終止」時沒有第一種）、能不能記 Email、欠租月數。 */
async function noticeOptions(tx: OrgTx, kase: CaseRecord, servedOn: string | null) {
  const facts = await noticeFactsOf(tx, kase);
  return {
    emailAllowed: facts.emailAgreed,
    termEnd: facts.termEnd,
    // 依據表沒有涵蓋的情形，登記的畫面必須顯示
    notCovered: NO_PRIOR_NOTICE_NOT_COVERED,
    bases: availableBases(facts).map((basis) => ({
      basis,
      // 這種依據會碰到「得不先期通知」的但書，系統仍照滿 30 日計算
      noPriorNoticeExceptionNotCovered: hasNoPriorNoticeException(basis),
      causes: causesOf(basis, facts.caseKind),
      givers: giversOf(basis).map((givenBy) => ({ givenBy, earliestDate: servedOn ? earliestTerminationDate(basis, givenBy, servedOn) : null })),
    })),
    // 只給人看：系統不判斷事由成不成立，也不用它擋登記。月租用案件記的契約月租
    arrears: await readRentArrears(tx, kase.id, kase.monthlyRent, facts.today),
  };
}

/**
 * 案件現在還收不收登記或更正，和寫入（checkNotice）、資料庫（migration 0580）同一條界線：
 * 第一次登記只在生效中；更正在生效中，或退租中而且退租點交還沒有雙方確認（確認之後、進結算中之後都不得更正）。
 */
async function openForRecord(tx: OrgTx, kase: CaseRecord, hasNotice: boolean): Promise<boolean> {
  if (kase.state === 'active') return true;
  return hasNotice && kase.state === 'move_out' && !(await moveOutInspectionConfirmed(tx, kase.id));
}

export async function hostNoticesView(tx: OrgTx, caseId: string, input: { canRecord: boolean; servedOn: string | null }) {
  const kase = (await getCase(tx, caseId))!;
  const notices = await listNotices(tx, caseId);
  const effective = await effectiveNoticeOf(tx, caseId);
  const canRecord = input.canRecord && (await openForRecord(tx, kase, effective !== null));
  return {
    notice: effective && hostNotice(effective),
    history: notices.filter((n) => n.id !== effective?.id).map(hostNotice),
    hold: await noticeHoldOf(tx, caseId),
    canRecord,
    options: canRecord ? await noticeOptions(tx, kase, input.servedOn) : null,
  };
}

/**
 * 案件成員。能登記的只有代管案件的屋主，而且業者的委託範圍不含點交；呼叫端的動作表已限定關係，這裡看目前使用者是不是出租人。
 * canWrite 是呼叫者的身分能不能寫入（屋主在自己的組織是唯讀角色時不能，和登記時的授權同一個判斷），不能寫入的人讀到的也是不能登記。
 */
export async function memberNoticesView(tx: OrgTx, caseId: string, input: { partyId: string; canWrite: boolean; servedOn: string | null }) {
  const { partyId, servedOn } = input;
  const kase = (await getCase(tx, caseId))!;
  const effective = await effectiveNoticeOf(tx, caseId);
  const open = input.canWrite && (await openForRecord(tx, kase, effective !== null));
  const canRecord = open && kase.caseKind === 'lease' && kase.businessType === 'managed' && (await listCurrentPartyRelations(tx, caseId)).includes('lessor') && !(await handlerCanRecord(tx, caseId));
  if (!canRecord) return { notice: effective && publicNotice(effective), canRecord, options: null };
  return { notice: effective && recorderNotice(effective, partyId), hold: await noticeHoldOf(tx, caseId), canRecord, options: await noticeOptions(tx, kase, servedOn) };
}
