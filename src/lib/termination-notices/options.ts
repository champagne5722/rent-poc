import { getCase, listCurrentPartyRelations, type CaseRecord } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import { noticeHoldOf } from './advance';
import { readRentArrears } from './arrears';
import { effectiveNoticeOf, listNotices } from './read';
import { handlerCanRecord, noticeFactsOf } from './record';
import { availableBases, causesOf, earliestTerminationDate, giversOf } from './rules';
import { hostNotice, publicNotice, recorderNotice } from './views';

// 讀終止通知的回應（#1603）。呼叫端先授權。

/** 登記時要的資料：能用的依據（契約勾「不得任意終止」時沒有第一種）、能不能記 Email、欠租月數。 */
async function noticeOptions(tx: OrgTx, kase: CaseRecord, servedOn: string | null) {
  const facts = await noticeFactsOf(tx, kase);
  return {
    emailAllowed: facts.emailAgreed,
    termEnd: facts.termEnd,
    bases: availableBases(facts).map((basis) => ({
      basis,
      causes: causesOf(basis, facts.caseKind),
      givers: giversOf(basis).map((givenBy) => ({ givenBy, earliestDate: servedOn ? earliestTerminationDate(basis, givenBy, servedOn) : null })),
    })),
    // 只給人看：系統不判斷事由成不成立，也不用它擋登記
    arrears: await readRentArrears(tx, kase.id, facts.today),
  };
}

const RECORDABLE: readonly string[] = ['active', 'move_out'];

export async function hostNoticesView(tx: OrgTx, caseId: string, input: { canRecord: boolean; servedOn: string | null }) {
  const kase = (await getCase(tx, caseId))!;
  const notices = await listNotices(tx, caseId);
  const effective = await effectiveNoticeOf(tx, caseId);
  // 第一次登記只在生效中，退租中只能更正
  const canRecord = input.canRecord && (effective ? RECORDABLE.includes(kase.state) : kase.state === 'active');
  return {
    notice: effective && hostNotice(effective),
    history: notices.filter((n) => n.id !== effective?.id).map(hostNotice),
    hold: await noticeHoldOf(tx, caseId),
    canRecord,
    options: canRecord ? await noticeOptions(tx, kase, input.servedOn) : null,
  };
}

/** 案件成員。能登記的只有代管案件的屋主，而且業者的委託範圍不含點交；呼叫端的動作表已限定關係，這裡看目前使用者是不是出租人。 */
export async function memberNoticesView(tx: OrgTx, caseId: string, partyId: string, servedOn: string | null) {
  const kase = (await getCase(tx, caseId))!;
  const effective = await effectiveNoticeOf(tx, caseId);
  const open = effective ? RECORDABLE.includes(kase.state) : kase.state === 'active';
  const canRecord = open && kase.caseKind === 'lease' && kase.businessType === 'managed' && (await listCurrentPartyRelations(tx, caseId)).includes('lessor') && !(await handlerCanRecord(tx, caseId));
  if (!canRecord) return { notice: effective && publicNotice(effective), canRecord, options: null };
  return { notice: effective && recorderNotice(effective, partyId), hold: await noticeHoldOf(tx, caseId), canRecord, options: await noticeOptions(tx, kase, servedOn) };
}
