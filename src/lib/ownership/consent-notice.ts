// 共有人同意門檻的畫面訊息（MIL-226 畫面段）。
// 純函式，沒有 I/O，前後端都能匯入。文字的常數與組字都在這裡，元件只負責排版。
// 資料來源是資料段回的欄位：`ConsentEvaluation`（送簽原因的 `coOwnerConsent`）與 `CoOwnerConsentFacts`。
// 姓名只用回應裡的遮罩姓名。不提供其他共有人的聯絡方式，也不提供通知對方的入口。
// 不寫「契約無效」「租約無效」，也不寫其他共有人有沒有使用平台。每句 40 字以內。

import {
  CONSENT_BEYOND_THRESHOLD_LINE,
  needsMoreThanThreshold,
  CONSENT_STATUTE,
  CO_OWNER_CONSENT_NOT_MET_MESSAGE,
  CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE,
  coOwnerConsentFactsList,
  consentCheckApplies,
  type CoOwnerConsentFacts,
  type CoOwnerConsentFactsInput,
  type ConsentEvaluation,
  type ConsentRow,
  type FractionText,
} from './consent-threshold';

export const CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE = 'co_owner_consent_below_threshold';
export const CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE = 'co_owner_consent_signer_not_on_roster';

export type CoOwnerConsentCode = typeof CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE | typeof CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE;

export const CONSENT_NOTICE_TITLE_BELOW_THRESHOLD = '共有人的同意還沒達到門檻，目前無法送簽';
export const CONSENT_NOTICE_TITLE_SIGNER_NOT_ON_ROSTER = '最新核對的所有權部沒有你的資料，目前無法送簽';

/** 依據。 */
export const CONSENT_BASIS = `依${CONSENT_STATUTE}，出租共有物要先取得共有人的同意。`;

/** 兩種通過的條件。 */
export const CONSENT_RULE_LINES = ['同意的共有人必須過半數，而且應有部分合計逾 1/2。', '另一種是應有部分合計逾 2/3，人數不計。'] as const;

/** 最後一句。合約詳情頁的說明元件另外放「前往上傳同意書」的連結（MIL-227 畫面段乙），建約精靈裡維持純文字。 */
export const CONSENT_CLOSING = '取得同意後，請上傳共有人同意書。';

/** 簽約人不在最新所有權部時的說明。沿用資料段的固定句子。 */
export const CONSENT_SIGNER_NOT_ON_ROSTER_LINE = CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE;

/** 需要誰同意。lead 是句子，candidates 只在有多種組合時列出。 */
export interface ConsentWho {
  lead: string;
  candidates: string[];
}

/** 給畫面排版的說明，不含任何元件。 */
export interface ConsentNotice {
  code: CoOwnerConsentCode;
  title: string;
  /** 依據與通過的條件。 */
  basis: string[];
  /** 人數與應有部分的差距。 */
  gaps: string[];
  who: ConsentWho | null;
  /** 簽約人不在所有權部時沒有這一句，上傳同意書補不了。 */
  closing: string | null;
}

export const fractionLabel = (f: FractionText): string => (f.den === '1' ? f.num : `${f.num}/${f.den}`);

const isZero = (f: FractionText): boolean => f.num === '0';

const rowLabel = (r: ConsentRow): string => `${r.holderMasked}（${r.shareNum}/${r.shareDen}）`;

function gapLines(e: ConsentEvaluation): string[] {
  const lines = [`目前同意的共有人有 ${e.agreedCount} 位，全部共有人有 ${e.total} 位。`];
  lines.push(e.countGap > 0 ? `人數過半至少要 ${e.requiredCount} 位，還差 ${e.countGap} 位。` : '人數已過半。');
  if (isZero(e.shareGapToHalf)) {
    lines.push(e.shareOverHalf ? `應有部分合計 ${fractionLabel(e.agreedShare)}，已逾 1/2。` : `應有部分合計 ${fractionLabel(e.agreedShare)}，剛好 1/2，必須逾 1/2。`);
  } else {
    lines.push(`應有部分合計 ${fractionLabel(e.agreedShare)}，還要增加逾 ${fractionLabel(e.shareGapToHalf)}，才逾 1/2。`);
  }
  if (!isZero(e.shareGapToTwoThirds)) {
    lines.push(`只看應有部分時，要增加逾 ${fractionLabel(e.shareGapToTwoThirds)}，才逾 2/3。`);
  }
  if (needsMoreThanThreshold(e)) lines.push(CONSENT_BEYOND_THRESHOLD_LINE);
  return lines;
}

/**
 * 需要誰同意。
 * 最小集合只有一種：「依最新核對的謄本，需要你與王○華同意。」
 * 有多種組合：「下列共有人當中再有 N 位同意：」，後面接候選的遮罩姓名與應有部分。
 * 兩種都沒有資料時回 null，畫面不寫這一句。
 */
export function consentWhoOf(e: ConsentEvaluation): ConsentWho | null {
  if (e.minimalRows && e.minimalRows.length > 0) {
    return { lead: `依最新核對的謄本，需要你與${e.minimalRows.map((r) => r.holderMasked).join('、')}同意。`, candidates: [] };
  }
  if (e.candidates.length > 0) {
    return { lead: `下列共有人當中再有 ${e.minimalMore} 位同意：`, candidates: e.candidates.map(rowLabel) };
  }
  return null;
}

/** 未達門檻的說明。 */
export function consentNoticeOfEvaluation(e: ConsentEvaluation): ConsentNotice {
  return {
    code: CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE,
    title: CONSENT_NOTICE_TITLE_BELOW_THRESHOLD,
    basis: [CONSENT_BASIS, ...CONSENT_RULE_LINES],
    gaps: gapLines(e),
    who: consentWhoOf(e),
    closing: CONSENT_CLOSING,
  };
}

/** 簽約人不在最新所有權部的說明。 */
export function consentNoticeSignerNotOnRoster(): ConsentNotice {
  return {
    code: CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE,
    title: CONSENT_NOTICE_TITLE_SIGNER_NOT_ON_ROSTER,
    basis: [],
    gaps: [CONSENT_SIGNER_NOT_ON_ROSTER_LINE],
    who: null,
    closing: null,
  };
}

/** 送簽原因的最小形狀。建約精靈從 `/practitioners` 的回應取得，不依賴伺服器端的型別。 */
export interface ConsentReasonShape {
  code: string;
  message: string;
  coOwnerConsent?: ConsentEvaluation;
}

export function isCoOwnerConsentReason(reason: { code: string }): boolean {
  return reason.code === CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE || reason.code === CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE;
}

/**
 * 一則送簽原因轉成說明。不是共有人同意的原因回 null。
 * 未達門檻但回應沒有結構化欄位時，退回原因本身的句子，不自己編造差距。
 */
export function consentNoticeOfReason(reason: ConsentReasonShape): ConsentNotice | null {
  if (reason.code === CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_CODE) return consentNoticeSignerNotOnRoster();
  if (reason.code !== CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE) return null;
  if (reason.coOwnerConsent) return consentNoticeOfEvaluation(reason.coOwnerConsent);
  return { code: CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE, title: CONSENT_NOTICE_TITLE_BELOW_THRESHOLD, basis: [], gaps: [reason.message], who: null, closing: CONSENT_CLOSING };
}

/** 一組送簽原因裡的共有人同意說明。沒有就是 null。 */
export function consentNoticeOfReasons(reasons: readonly ConsentReasonShape[]): ConsentNotice | null {
  for (const reason of reasons) {
    const notice = consentNoticeOfReason(reason);
    if (notice) return notice;
  }
  return null;
}

/**
 * 從事實直接組說明（合約詳情頁用）。判斷與送簽前提 `coOwnerConsentReasons` 相同：
 * 轉租不檢查，單獨所有與已達門檻沒有說明，沒有所有權部的舊物件不擋。
 */
export function consentNoticeOfFacts(facts: CoOwnerConsentFactsInput | undefined, contractType: string): ConsentNotice | null {
  // 委託管理合約逐個受託單位各一份事實（MIL-212）：說明只顯示第一個沒達標的單位
  if (Array.isArray(facts)) {
    for (const unit of coOwnerConsentFactsList(facts)) {
      const notice = consentNoticeOfFacts(unit, contractType);
      if (notice) return notice;
    }
    return null;
  }
  const single = facts as CoOwnerConsentFacts | undefined;
  return single ? consentNoticeOfSingle(single, contractType) : null;
}

function consentNoticeOfSingle(facts: CoOwnerConsentFacts, contractType: string): ConsentNotice | null {
  if (!consentCheckApplies(contractType)) return null;
  if (facts.status === 'signer_not_on_roster') return consentNoticeSignerNotOnRoster();
  // 業者因為有效的申請持有物件（MIL-210 後半資料段二）：只知道沒達標，沒有差距與名單，也不能上傳同意書
  if (facts.status === 'practice') {
    return facts.met ? null : { code: CO_OWNER_CONSENT_BELOW_THRESHOLD_CODE, title: CONSENT_NOTICE_TITLE_BELOW_THRESHOLD, basis: [], gaps: [CO_OWNER_CONSENT_NOT_MET_MESSAGE], who: null, closing: null };
  }
  if (facts.status !== 'evaluated' || facts.evaluation.met) return null;
  return consentNoticeOfEvaluation(facts.evaluation);
}
