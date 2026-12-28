// 終止通知的規則（#1603，規格 #1585「終止通知」）。純函式，沒有資料庫，畫面與伺服端共用。
//
// 通知到達就生效（民法第 95 條），所以記的是已經發生的事實。系統只算最早的終止日，不判斷事由成不成立。
// 同一組規則在資料庫再守一次（migration 0580：org.termination_notices 的計算欄位 earliest_termination_date 與 CHECK），改這裡時兩邊要一起改。

import { daysInMonth, formatDate, parseDate } from '../receivables/dates';

/** 終止的依據。依據表的順序（#1585）。 */
export const TERMINATION_BASES = ['agreed_any_time', 'lessor_statutory', 'lessor_rebuild', 'lessee_statutory', 'lessee_death'] as const;
export type TerminationBasis = (typeof TERMINATION_BASES)[number];

/** 誰通知。lessor 是這份契約的出租人（包租是屋主，轉租是包租業者），lessee_heir 是承租人的繼承人。 */
export const NOTICE_GIVERS = ['lessor', 'lessee', 'lessee_heir'] as const;
export type NoticeGiver = (typeof NOTICE_GIVERS)[number];

/** 法定事由的種類。只有出租人與承租人的法定事由要填。 */
export const TERMINATION_CAUSES = ['rent_arrears', 'damage_not_repaired', 'unauthorized_sublet', 'long_term_care', 'uninhabitable', 'other'] as const;
export type TerminationCause = (typeof TERMINATION_CAUSES)[number];

/** 送達的方式。當面交付必須由對方簽收。 */
export const NOTICE_METHODS = ['mail', 'email', 'hand_delivery_signed'] as const;
export type NoticeMethod = (typeof NOTICE_METHODS)[number];

export type NoticeCaseKind = 'lease' | 'master_lease' | 'sublease';

/**
 * 依據表沒有涵蓋的情形（#1603 的議題留言）：契約的法定事由裡，有幾款寫明「得不先期通知」
 * （住宅租賃契約第十七條第五款、第十款與第十八條第三款前段情況危急；包租、轉租契約的對應條款）。
 * 規格 #1585 的依據表沒有這一列，系統對法定事由一律照送達後滿 30 日計算。
 * 登記的選項與太早被擋下的說明都帶這句話，登記的人才不會以為系統算的期間已經含這些情形。
 */
export const NO_PRIOR_NOTICE_NOT_COVERED = '契約寫明「得不先期通知」的情形（例如危害公共安全、情況危急），系統還沒有涵蓋，法定事由一律照送達後滿 30 日計算';

/** 會碰到「得不先期通知」但書的依據：出租人與承租人的法定事由。 */
export const hasNoPriorNoticeException = (basis: TerminationBasis): boolean => basis === 'lessor_statutory' || basis === 'lessee_statutory';

/** 原因文字的字數上限（字元），和發起退租的原因相同。 */
export const NOTICE_REASON_MAX = 200;

interface BasisRule {
  givers: readonly NoticeGiver[];
  /** 送達後要滿多久。 */
  period: { months: number } | { days: number };
  causes: readonly TerminationCause[];
}

const RULES: Readonly<Record<TerminationBasis, BasisRule>> = {
  // 民法第 453 條，住宅租賃契約應記載事項第 14 點
  agreed_any_time: { givers: ['lessor', 'lessee'], period: { months: 1 }, causes: [] },
  // 租賃住宅市場發展及管理條例第 10 條
  lessor_statutory: { givers: ['lessor'], period: { days: 30 }, causes: ['rent_arrears', 'damage_not_repaired', 'unauthorized_sublet', 'other'] },
  lessor_rebuild: { givers: ['lessor'], period: { months: 3 }, causes: [] },
  // 條例第 11 條
  lessee_statutory: { givers: ['lessee'], period: { days: 30 }, causes: ['long_term_care', 'uninhabitable', 'other'] },
  lessee_death: { givers: ['lessee_heir'], period: { days: 30 }, causes: [] },
};

const addDays = (date: string, days: number): string => {
  const { year, month, day } = parseDate(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
};

/** 期間末日：從 start 起算滿 n 個月。最後之月沒有相當日時是那個月的末日（民法第 121 條第 2 項）。 */
function endOfMonths(start: string, months: number): string {
  const { year, month, day } = parseDate(start);
  const index = year * 12 + (month - 1) + months;
  const [y, m] = [Math.floor(index / 12), (index % 12) + 1];
  return day > daysInMonth(y, m) ? formatDate(y, m, daysInMonth(y, m)) : addDays(formatDate(y, m, day), -1);
}

function endOfMonth(date: string): string {
  const { year, month } = parseDate(date);
  return formatDate(year, month, daysInMonth(year, month));
}

/** 出租人依任意終止時，終止日算到當月月底（民法第 450 條第 3 項、第 453 條）。 */
const endsAtMonthEnd = (basis: TerminationBasis, givenBy: NoticeGiver): boolean => basis === 'agreed_any_time' && givenBy === 'lessor';

/** 最早的終止日。期間從送達日的隔天起算（民法第 120 條第 2 項）。 */
export function earliestTerminationDate(basis: TerminationBasis, givenBy: NoticeGiver, servedOn: string): string {
  const { period } = RULES[basis];
  const start = addDays(servedOn, 1);
  const end = 'months' in period ? endOfMonths(start, period.months) : addDays(start, period.days - 1);
  return endsAtMonthEnd(basis, givenBy) ? endOfMonth(end) : end;
}

export interface NoticeInput {
  givenBy: NoticeGiver;
  basis: TerminationBasis;
  cause: TerminationCause | null;
  /** 通知日、送達日、終止日，YYYY-MM-DD。 */
  noticedOn: string;
  servedOn: string;
  method: NoticeMethod;
  terminationDate: string;
  /** 欠租的事由必填：另外催告的日期與所定期限。 */
  demandNoticedOn: string | null;
  demandDeadlineOn: string | null;
  reason: string;
}

export interface NoticeFacts {
  caseKind: NoticeCaseKind;
  /** 契約約定得任意終止。 */
  agreedAnyTime: boolean;
  /** 契約約定得用電子郵件通知。 */
  emailAgreed: boolean;
  /** 租期迄日。沒有時不檢查。 */
  termEnd: string | null;
  today: string;
}

export type NoticeRefusal =
  | 'basis_not_applicable'
  | 'wrong_party'
  | 'any_time_not_agreed'
  | 'cause_required'
  | 'cause_mismatch'
  | 'demand_required'
  | 'demand_not_applicable'
  | 'demand_dates_reversed'
  | 'email_not_agreed'
  | 'served_in_future'
  | 'served_before_noticed'
  /** 最早的終止日已經在租期迄日之後：租約到期就結束。 */
  | 'term_ends_first'
  | 'before_earliest'
  | 'after_term_end'
  | 'not_month_end';

export type NoticeDecision = { ok: true; earliestDate: string } | { ok: false; reason: NoticeRefusal; earliestDate?: string };

/** 這種案件能用的依據。包租的承租人是業者，沒有繼承人終止。沒有約定得任意終止時，第一種不出現。 */
export function availableBases(facts: Pick<NoticeFacts, 'caseKind' | 'agreedAnyTime'>): TerminationBasis[] {
  return TERMINATION_BASES.filter((basis) => (basis === 'agreed_any_time' ? facts.agreedAnyTime : !(basis === 'lessee_death' && facts.caseKind === 'master_lease')));
}

/** 這種依據能選的事由。包租的承租人是業者，沒有長期療養。 */
export function causesOf(basis: TerminationBasis, caseKind: NoticeCaseKind): TerminationCause[] {
  return RULES[basis].causes.filter((cause) => !(cause === 'long_term_care' && caseKind === 'master_lease'));
}

export const giversOf = (basis: TerminationBasis): readonly NoticeGiver[] => RULES[basis].givers;

/** 這筆通知能不能記。日期都是 YYYY-MM-DD，字串比較即可。 */
export function decideNotice(input: NoticeInput, facts: NoticeFacts): NoticeDecision {
  const refuse = (reason: NoticeRefusal, earliestDate?: string): NoticeDecision => ({ ok: false, reason, ...(earliestDate ? { earliestDate } : {}) });

  if (!availableBases(facts).includes(input.basis)) return refuse(input.basis === 'agreed_any_time' ? 'any_time_not_agreed' : 'basis_not_applicable');
  if (!RULES[input.basis].givers.includes(input.givenBy)) return refuse('wrong_party');
  const causes = causesOf(input.basis, facts.caseKind);
  if (causes.length > 0 && input.cause === null) return refuse('cause_required');
  if (input.cause !== null && !causes.includes(input.cause)) return refuse('cause_mismatch');

  if (input.cause === 'rent_arrears') {
    if (input.demandNoticedOn === null || input.demandDeadlineOn === null) return refuse('demand_required');
    if (input.demandDeadlineOn < input.demandNoticedOn || input.demandNoticedOn > input.noticedOn) return refuse('demand_dates_reversed');
  } else if (input.demandNoticedOn !== null || input.demandDeadlineOn !== null) {
    return refuse('demand_not_applicable');
  }

  if (input.method === 'email' && !facts.emailAgreed) return refuse('email_not_agreed');
  if (input.servedOn > facts.today) return refuse('served_in_future');
  if (input.servedOn < input.noticedOn) return refuse('served_before_noticed');

  const earliestDate = earliestTerminationDate(input.basis, input.givenBy, input.servedOn);
  if (facts.termEnd !== null && earliestDate > facts.termEnd) return refuse('term_ends_first', earliestDate);
  if (input.terminationDate < earliestDate) return refuse('before_earliest', earliestDate);
  if (facts.termEnd !== null && input.terminationDate > facts.termEnd) return refuse('after_term_end', earliestDate);
  if (endsAtMonthEnd(input.basis, input.givenBy) && input.terminationDate !== endOfMonth(input.terminationDate)) return refuse('not_month_end', earliestDate);
  return { ok: true, earliestDate };
}
