// 共有人同意門檻（MIL-226 資料段，民法第 820 條第 1 項）。
// 純函式，沒有 I/O，前後端都能匯入。資料庫的 registry.evaluate_consent（migration 0100_co_owner_consents）與這支跑同一份案例表
// （consent-threshold-cases.ts），確認兩邊對每個案例的結果相同。
//
// 門檻（分別共有，民法第 820 條第 1 項）：同意的共有人人數嚴格過半，而且應有部分合計嚴格大於二分之一，
// 或者應有部分合計嚴格大於三分之二（人數不計）。全程用整數分數（BigInt），不用浮點數。
// 出租共有物是管理行為，適用第 820 條第 1 項。土地法第 34 條之 1 只涵蓋處分、變更與設定負擔，沒有列出租，不適用。
//
// 公同共有（民法第 828 條第 3 項）：必須全體公同共有人同意（`allRequired`）。第 828 條第 2 項讓第 820 條準用於公同共有，
// 可能允許過半數，但本系統採較嚴的全體同意，只會多要同意，不會違法。之後得放寬（ADR-0031 的 2026-12-18 補充）。
// 「契約另有約定」（第 820 條第 1 項前段）不在這次範圍。
//
// 同意的來源：出面簽約的共有人自己那一列，加上 `coveredRowNos`（已核對的同意書涵蓋的列，MIL-227 的接點）。
// 其他共有人在不在平台上不影響結果：函式的輸入只有所有權部的列，沒有任何對應的資訊。

import type { RightsScope } from '../types';
import { compareFractions, reduceFraction, sumFractions, type Fraction } from './roster';

/** 條文名稱。分別共有的訊息寫它。 */
export const CONSENT_STATUTE = '民法第 820 條第 1 項';

/** 公同共有的條文名稱（必須全體同意）。 */
export const CO_OWNER_JOINT_STATUTE = '民法第 828 條第 3 項';

/** 所有權部的一列。 */
export interface ConsentRow {
  rowNo: number;
  holderMasked: string;
  shareNum: number;
  shareDen: number;
}

/** 分數的文字形式：分母可能超過 Number 的安全範圍，所以用字串，JSON 能直接傳。 */
export interface FractionText {
  num: string;
  den: string;
}

/** 通過的條件。majority 是人數與應有部分都過半，two_thirds 是應有部分逾三分之二。兩者都成立時記 majority。all 是公同共有的全體同意。 */
export type ConsentRule = 'majority' | 'two_thirds' | 'all';

export interface ConsentInput {
  rows: readonly ConsentRow[];
  /** 出面簽約的共有人那一列。必須在 rows 裡。 */
  signerRowNo: number;
  /** 已核對的同意書涵蓋的列（MIL-227 的接點）。不在 rows 裡的列號忽略。這一段的呼叫端傳空陣列。 */
  coveredRowNos: readonly number[];
  /** 公同共有：必須全體同意（民法第 828 條第 3 項）。省略或 false 是分別共有，照第 820 條第 1 項。 */
  allRequired?: boolean;
}

export interface ConsentEvaluation {
  met: boolean;
  /** 通過時是成立的條件，沒通過時是 null。 */
  byRule: ConsentRule | null;
  /** 同意的人數（出面簽約人加上同意書涵蓋的列，去重）。 */
  agreedCount: number;
  /** 共有人總數（列數）。公同共有也一列一人。 */
  total: number;
  /** 人數過半至少要幾位：floor(total / 2) + 1。 */
  requiredCount: number;
  /** 同意的應有部分合計，約分。 */
  agreedShare: FractionText;
  shareOverHalf: boolean;
  shareOverTwoThirds: boolean;
  /** 人數還差幾位（過半的規則）。已達到是 0。 */
  countGap: number;
  /** 應有部分合計還要增加多少，才能大於二分之一。增加的量必須大於這個值。已大於二分之一時是 0。 */
  shareGapToHalf: FractionText;
  /** 同上，對三分之二。 */
  shareGapToTwoThirds: FractionText;
  /** 再多幾位共有人同意就能達標的最小數量。已達標是 0。 */
  minimalMore: number;
  /** 出現在任一種最小集合裡的列（依列號）。已達標是空陣列。 */
  candidates: ConsentRow[];
  /** 最小集合只有一種時是那幾列，有多種時是 null。已達標是空陣列。 */
  minimalRows: ConsentRow[] | null;
}

// tsconfig 的 target 低於 ES2020，不能寫 BigInt 字面值
const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const THREE = BigInt(3);

const ONE_FRACTION: Fraction = { num: ONE, den: ONE };
const HALF: Fraction = { num: ONE, den: TWO };
const TWO_THIRDS: Fraction = { num: TWO, den: THREE };

const fractionOf = (row: ConsentRow): Fraction => ({ num: BigInt(row.shareNum), den: BigInt(row.shareDen) });

const text = (f: Fraction): FractionText => ({ num: f.num.toString(), den: f.den.toString() });

/** max(0, threshold - share)，約分。 */
function gapTo(threshold: Fraction, share: Fraction): Fraction {
  if (compareFractions(share, threshold) >= 0) return { num: ZERO, den: ONE };
  return reduceFraction({ num: threshold.num * share.den - share.num * threshold.den, den: threshold.den * share.den });
}

/** 判斷一組同意是否達標。回成立的條件，沒達標回 null。人數用整數比較（2k > n），不除。 */
function ruleMet(count: number, total: number, share: Fraction): ConsentRule | null {
  if (count * 2 > total && compareFractions(share, HALF) === 1) return 'majority';
  if (compareFractions(share, TWO_THIRDS) === 1) return 'two_thirds';
  return null;
}

/**
 * 算同意門檻。輸入的列必須是同一份所有權部的全部列。
 * 最小集合的算法：把還沒同意的列依應有部分由大到小排，取最前面的 m 位加進來，第一個達標的 m 就是最少還需要的人數。
 * 同樣人數時，取最大的 m 個合計最大，所以它達標就代表有達標的 m 位集合。
 * 候選是出現在任一種達標的 m 位集合裡的列：第 i 位（i 在前 m 位內）一定在，其餘的列要與前 m - 1 位一起算。
 * 最小集合只有一種，等於候選的數量剛好是 m。
 */
export function evaluateConsent(input: ConsentInput): ConsentEvaluation {
  const rows = [...input.rows].sort((a, b) => a.rowNo - b.rowNo);
  const total = rows.length;
  if (total < 1) throw new RangeError('所有權部至少要有一列');
  if (!rows.some((r) => r.rowNo === input.signerRowNo)) throw new RangeError('出面簽約的列不在所有權部裡');

  const agreedNos = new Set<number>([input.signerRowNo, ...input.coveredRowNos.filter((n) => rows.some((r) => r.rowNo === n))]);
  const agreed = rows.filter((r) => agreedNos.has(r.rowNo));
  const others = rows
    .filter((r) => !agreedNos.has(r.rowNo))
    .sort((a, b) => {
      const c = compareFractions(fractionOf(b), fractionOf(a));
      return c !== 0 ? c : a.rowNo - b.rowNo;
    });

  const agreedShare = sumFractions(agreed.map(fractionOf));
  const allRequired = input.allRequired === true;
  const requiredCount = allRequired ? total : Math.floor(total / 2) + 1;
  const byRule: ConsentRule | null = allRequired ? (agreed.length === total ? 'all' : null) : ruleMet(agreed.length, total, agreedShare);

  const base = {
    total,
    requiredCount,
    agreedCount: agreed.length,
    agreedShare: text(agreedShare),
    shareOverHalf: compareFractions(agreedShare, HALF) === 1,
    shareOverTwoThirds: compareFractions(agreedShare, TWO_THIRDS) === 1,
    countGap: Math.max(0, requiredCount - agreed.length),
    shareGapToHalf: text(gapTo(HALF, agreedShare)),
    shareGapToTwoThirds: text(gapTo(TWO_THIRDS, agreedShare)),
  };
  if (byRule) return { ...base, met: true, byRule, minimalMore: 0, candidates: [], minimalRows: [] };

  // 公同共有：還沒同意的每一位都要加進來，最小集合只有一種
  if (allRequired) {
    const all = [...others].sort((a, b) => a.rowNo - b.rowNo);
    return { ...base, met: false, byRule: null, minimalMore: all.length, candidates: all, minimalRows: all };
  }

  const satisfiedWith = (more: readonly ConsentRow[]): boolean =>
    ruleMet(agreed.length + more.length, total, sumFractions([...agreed, ...more].map(fractionOf))) !== null;

  // 還沒同意的全部加進來一定達標（總數過半、合計是 1），所以迴圈一定在 others.length 以內結束
  let m = 1;
  while (m < others.length && !satisfiedWith(others.slice(0, m))) m += 1;

  const candidates = others.filter((r, i) => i < m || satisfiedWith([...others.slice(0, m - 1), r])).sort((a, b) => a.rowNo - b.rowNo);
  return { ...base, met: false, byRule: null, minimalMore: m, candidates, minimalRows: candidates.length === m ? candidates : null };
}

// ---------------------------------------------------------------------------
// 資料庫函式的回傳與送簽前提的事實

/** 資料庫函式 registry.check_co_owner_consent 的回傳（snake_case 的 jsonb），轉成 TypeScript 的形狀前的樣子。 */
interface RawRow {
  row_no: number;
  holder_masked: string;
  share_num: number;
  share_den: number;
}

export interface RawConsentEvaluation {
  met: boolean;
  by_rule: ConsentRule | null;
  agreed_count: number;
  total: number;
  required_count: number;
  agreed_share: FractionText;
  share_over_half: boolean;
  share_over_two_thirds: boolean;
  count_gap: number;
  share_gap_to_half: FractionText;
  share_gap_to_two_thirds: FractionText;
  minimal_more: number;
  candidates: RawRow[];
  minimal_rows: RawRow[] | null;
}

export type RawCoOwnerConsent =
  | { status: 'not_applicable' | 'no_roster' | 'signer_not_on_roster' }
  | ({ status: 'evaluated'; ownership_type: 'sole' | 'common' | 'joint'; signer_row_no: number; signer_row: RawRow } & RawConsentEvaluation);

const rowOf = (r: RawRow): ConsentRow => ({ rowNo: r.row_no, holderMasked: r.holder_masked, shareNum: r.share_num, shareDen: r.share_den });

/** 資料庫回傳的評估結果轉成 TypeScript 的形狀。 */
export function consentEvaluationOf(raw: RawConsentEvaluation): ConsentEvaluation {
  return {
    met: raw.met,
    byRule: raw.by_rule,
    agreedCount: raw.agreed_count,
    total: raw.total,
    requiredCount: raw.required_count,
    agreedShare: raw.agreed_share,
    shareOverHalf: raw.share_over_half,
    shareOverTwoThirds: raw.share_over_two_thirds,
    countGap: raw.count_gap,
    shareGapToHalf: raw.share_gap_to_half,
    shareGapToTwoThirds: raw.share_gap_to_two_thirds,
    minimalMore: raw.minimal_more,
    candidates: raw.candidates.map(rowOf),
    minimalRows: raw.minimal_rows === null ? null : raw.minimal_rows.map(rowOf),
  };
}

/**
 * 送簽前提的共有人同意事實（送簽預覽、送簽與精靈共用）。
 * - not_applicable：呼叫者在這個物件上沒有已核對的節點。前面的核對檢查已經擋下，這裡不重複。
 * - no_roster：舊物件沒有所有權部。不擋，行為與 MIL-226 之前相同（已知限制）。
 * - signer_not_on_roster：最新的所有權部沒有出面簽約人的列。擋下（P5）。
 * - evaluated：有所有權部而且找到出面簽約人的列。單獨所有（total 為 1）永遠達標。
 */
export type CoOwnerConsentFacts =
  | { status: 'not_applicable' | 'no_roster' | 'signer_not_on_roster' }
  | { status: 'evaluated'; ownershipType: 'sole' | 'common' | 'joint'; signerRowNo: number; signerRow: ConsentRow; evaluation: ConsentEvaluation }
  // 業者因為有效的申請持有單位（MIL-210 後半資料段二）：只有布林，不帶人數、差距與候選名單。
  // registry.practice_co_owner_consent_met 對屋主的同意狀態回答。任何一份有效的申請達標就算達標
  | { status: 'practice'; met: boolean };

/** 委託管理合約逐個受託單位的同意事實，原因要指出是哪一個單位（MIL-212）。名稱取業者自己的物件列。 */
export type UnitCoOwnerConsentFacts = CoOwnerConsentFacts & { unitLabel?: string };

/** 送簽前提的同意事實：單一單位，或委託管理合約逐個受託單位一份。 */
export type CoOwnerConsentFactsInput = CoOwnerConsentFacts | readonly UnitCoOwnerConsentFacts[];

/** 統一成陣列。單一單位是只有一個元素的陣列。 */
export function coOwnerConsentFactsList(input: CoOwnerConsentFactsInput | undefined): readonly UnitCoOwnerConsentFacts[] {
  if (input === undefined) return [];
  return Array.isArray(input) ? input : [input as UnitCoOwnerConsentFacts];
}

export function coOwnerConsentFactsOf(raw: RawCoOwnerConsent): CoOwnerConsentFacts {
  if (raw.status !== 'evaluated') return { status: raw.status };
  return { status: 'evaluated', ownershipType: raw.ownership_type, signerRowNo: raw.signer_row_no, signerRow: rowOf(raw.signer_row), evaluation: consentEvaluationOf(raw) };
}

/**
 * 契約的權利範圍（MIL-226 決定 14，租賃合約範本 v4 起印出）：出面簽約人那一列的應有部分，約分。
 * 單獨所有是「全部」。沒有評估結果（沒有所有權部、呼叫者不是已核對所有權人、簽約人不在所有權部）時回 undefined，契約不印權利範圍。
 * 由伺服器端在建立合約時算，呼叫端不能傳入。
 */
export function rightsScopeOf(facts: CoOwnerConsentFacts | undefined): RightsScope | undefined {
  if (!facts || facts.status !== 'evaluated') return undefined;
  const share = reduceFraction({ num: BigInt(facts.signerRow.shareNum), den: BigInt(facts.signerRow.shareDen) });
  if (facts.ownershipType === 'sole' || compareFractions(share, ONE_FRACTION) === 0) return { kind: 'whole' };
  return { kind: 'share', num: Number(share.num), den: Number(share.den) };
}

/** 哪些合約類型檢查共有人的同意門檻。轉租不檢查：轉租人沒有處分共有物的權利，同意在上游的包租契約已經檢查過（MIL-226 決定 7）。 */
export function consentCheckApplies(contractType: string): boolean {
  return contractType === 'lease' || contractType === 'master_lease' || contractType === 'management' || contractType === 'letting_mandate';
}

// ---------------------------------------------------------------------------
// 訊息

/**
 * 業者送簽時共有人的同意沒有達標的固定句子。業者只知道沒達標：不寫人數、差距、候選名單與任何共有人的資料（MIL-210 後半資料段二）。
 * 要補的同意由屋主處理，業者請屋主確認。
 */
export const CO_OWNER_CONSENT_NOT_MET_MESSAGE =
  '共有人的同意還沒有達到法定的門檻（分別共有是民法第 820 條第 1 項，公同共有是第 828 條第 3 項），無法送簽。請與屋主確認共有人的同意。';

/** 簽約人不在最新所有權部時的固定句子。不因任何其他共有人的狀態而不同。 */
export const CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE =
  '最新核對的所有權部沒有你的資料，無法送簽。請確認物件的所有權登記是否已變更。';

/**
 * 第 820 條的條件已經達到卻沒有通過：信託受託人還沒全體同意（#484，資料庫的 co_owner_consent_basis），或公同共有還沒全體同意。
 * 這句話對兩種情形都成立，因為說明元件分不出共有的類型。
 * 句子不寫是信託：登記原因只給自己那一列的所有權人讀（GLOSSARY.md「所有權部」）。
 */
export const CONSENT_BEYOND_THRESHOLD_LINE = '除了人數與應有部分的條件，還必須取得下列共有人的同意。';
export const needsMoreThanThreshold = (e: ConsentEvaluation): boolean => !e.met && (e.shareOverTwoThirds || (e.countGap === 0 && e.shareOverHalf));

const fractionLabel = (f: FractionText): string => (f.den === '1' ? f.num : `${f.num}/${f.den}`);

const isZero = (f: FractionText): boolean => f.num === '0';

const rowLabel = (r: ConsentRow): string => `${r.holderMasked}（${r.shareNum}/${r.shareDen}）`;

/**
 * 未達門檻時給屋主看的訊息。每句 40 字以內。寫人數與應有部分的差距與條號，不寫契約是否有效。
 * 最小集合只有一種時寫那幾位的遮罩姓名，有多種時列候選。遮罩姓名是屋主本來就讀得到的名單。
 */
export function consentShortfallMessage(evaluation: ConsentEvaluation, options: { allRequired?: boolean } = {}): string {
  const e = evaluation;
  if (options.allRequired) {
    // 公同共有（民法第 828 條第 3 項）：必須全體同意，不寫過半數與 2/3
    const sentences = [
      `依${CO_OWNER_JOINT_STATUTE}，出租公同共有物要先取得全體公同共有人的同意。`,
      `目前同意的共有人有 ${e.agreedCount} 位（共 ${e.total} 位）。`,
      `還差 ${e.countGap} 位。`,
    ];
    if (e.minimalRows) sentences.push(`需要你與${e.minimalRows.map(rowLabel).join('、')}同意。`);
    return sentences.join('');
  }
  const sentences = [
    `依${CONSENT_STATUTE}，出租共有物要先取得共有人的同意。`,
    '同意的共有人必須過半數，而且應有部分合計逾 1/2。',
    '另一種是應有部分合計逾 2/3，人數不計。',
    `目前同意的共有人有 ${e.agreedCount} 位（共 ${e.total} 位）。`,
    `應有部分合計 ${fractionLabel(e.agreedShare)}。`,
    e.countGap > 0 ? `人數還差 ${e.countGap} 位。` : '人數已過半。',
    isZero(e.shareGapToHalf)
      ? e.shareOverHalf
        ? '應有部分合計已逾 1/2。'
        : '應有部分合計剛好 1/2，必須逾 1/2。'
      : `應有部分合計還要增加逾 ${fractionLabel(e.shareGapToHalf)}，才逾 1/2。`,
  ];
  if (needsMoreThanThreshold(e)) sentences.push(CONSENT_BEYOND_THRESHOLD_LINE);
  if (e.minimalRows) {
    sentences.push(`需要你與${e.minimalRows.map(rowLabel).join('、')}同意。`);
  } else if (e.candidates.length > 0) {
    sentences.push(`還要再有 ${e.minimalMore} 位共有人同意。人選在下列之中：${e.candidates.map(rowLabel).join('、')}。`);
  }
  return sentences.join('');
}
