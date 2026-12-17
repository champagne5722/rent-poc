// 核對通過時的結果判定（MIL-225 資料段一，spec MIL-220 第 119 到 123 行）。純函式，沒有 I/O。
//
// 規則以資料庫為準：registry.classify_ownership_outcome（migration 0072_ownership_rosters）在鎖內讀最新的資料判定。
// 這個函式是它的鏡像，輸入是已經讀好的事實。兩邊跑同一份案例表（outcome-cases.ts）。
// 對照測試在 outcome.test.ts 與 src/lib/pg/ownership-outcome.test.ts。
// 判定只比較列印日期，不依賴現在時間，所以沒有時間參數。
//
// 四種結果：
//   establish         規則 1。沒有別的組織持有已驗證的鍵，物件成立。
//   join              規則 2。所有權部相同，而且申請人那一列沒有人，申請人加入為共有人。
//   ownership_change  規則 3。新謄本比較新而且不同，而且每一列都分辨得出來（planOwnershipChange）。換成新的所有權部。
//   conflict          規則 4。其他情況，包括規則 3 無法分辨的情況，開個案。
import { compareFractions, type NormalizedRoster, type OwnershipType } from './roster';

export const OWNERSHIP_OUTCOMES = ['establish', 'join', 'ownership_change', 'conflict'] as const;
export type OwnershipOutcome = (typeof OWNERSHIP_OUTCOMES)[number];

/**
 * 營運者按下通過之前，預覽函式回的結果（registry.preview_ownership_outcome）。
 * 四種結果之外，held 是項目已有未決的個案，failed 是兩項比對有一項不符。
 */
export type OutcomePreview = OwnershipOutcome | 'held' | 'failed';

/**
 * 預覽函式的回傳（registry.preview_ownership_outcome，jsonb）。route 的回應是 { data: OutcomePreviewResult }。
 * 兩個數字只在結果是 ownership_change 時出現：會失效的組織數，與這些組織進行中的案件總數。
 * 只有總數，沒有任何組織、案件或節點的 ID 與名稱。
 */
export interface OutcomePreviewResult {
  outcome: OutcomePreview;
  lapsing_org_count?: number;
  active_case_count?: number;
}

/** 既有所有權部的一列，加上這一列的對應狀態。 */
export interface ExistingRosterRow {
  registration_seq: string | null;
  holder_masked: string;
  share_num: number;
  share_den: number;
  /** 這一列的對應。live 是對應的節點在已驗證的鍵有列。lapsed 是對應還在，但節點已失效。null 是沒有對應。 */
  link: 'live' | 'lapsed' | null;
  /** 對應屬於這次的申請人所在的組織。只在 link 是 live 時有意義。 */
  link_is_claimant?: boolean;
}

export interface ExistingRosterFacts {
  printed_on: string;
  ownership_type: OwnershipType;
  /** 列的次序就是 row_no。 */
  rows: readonly ExistingRosterRow[];
}

export interface OutcomeFacts {
  /** 別的組織持有的已驗證的鍵（同一個鍵）有幾列。0 代表沒有已成立的物件。 */
  earlierCount: number;
  /** 這些列的錨點，沿合併鏈走到存續的錨點，有幾個不同的。必須剛好 1 個才能判斷。 */
  survivorCount: number;
  survivorEstablished: boolean;
  /** 存續錨點上列印日期最新的一份所有權部。沒有時是 null。 */
  existing: ExistingRosterFacts | null;
  /** 營運者這次填的所有權部（已正規化）。沒帶時是 null。 */
  incoming: NormalizedRoster | null;
  /**
   * 別的組織持有的已驗證的鍵中，在既有所有權部沒有活的對應的有幾個（例如營運者決定並存的一方）。
   * 規則 3 要靠對應決定誰失效，沒有對應的節點無法判斷，所以大於 0 時開個案。沒給時當成 0。
   */
  unlinkedVerified?: number;
}

export interface OutcomeResult {
  outcome: OwnershipOutcome;
  /** join 時，申請人在既有所有權部的哪一列。其他結果是 null。 */
  applicantRow: number | null;
  /** ownership_change 時，哪些列帶到新的所有權部、哪些列的節點失效。其他結果是 null。 */
  change: OwnershipChangePlan | null;
}

const result = (outcome: OwnershipOutcome, applicantRow: number | null = null, change: OwnershipChangePlan | null = null): OutcomeResult => ({
  outcome,
  applicantRow,
  change,
});

/** 規則 3 的計畫。列號都從 1 起。 */
export interface OwnershipChangePlan {
  /** 舊所有權部的列帶到新所有權部的哪一列。只含舊的那一列有活的對應的。 */
  carry: ReadonlyArray<{ oldRow: number; newRow: number }>;
  /** 舊所有權部有活的對應、但新所有權部找不到那一列：那一列的節點失效。 */
  lapse: readonly number[];
}

const sameShare = (a: { share_num: number; share_den: number }, b: { share_num: number; share_den: number }): boolean =>
  compareFractions({ num: BigInt(a.share_num), den: BigInt(a.share_den) }, { num: BigInt(b.share_num), den: BigInt(b.share_den) }) === 0;

/** 一列的比對欄位：遮罩姓名、登記次序、應有部分（整數交叉相乘）。share_presumed 不比。 */
const sameRow = (
  a: { registration_seq: string | null; holder_masked: string; share_num: number; share_den: number },
  b: { registration_seq: string | null; holder_masked: string; share_num: number; share_den: number },
): boolean => a.holder_masked === b.holder_masked && a.registration_seq === b.registration_seq && sameShare(a, b);

/**
 * 兩份所有權部的內容相同：類型相同、列數相同，而且每一列（照次序）的遮罩姓名、登記次序、應有部分都相同。
 * 列印日期不比。申請人標記不比。
 */
export function sameRosterContent(existing: ExistingRosterFacts, incoming: NormalizedRoster): boolean {
  if (existing.ownership_type !== incoming.ownership_type || existing.rows.length !== incoming.rows.length) return false;
  return incoming.rows.every((row, i) => sameRow(existing.rows[i], row));
}

/** 對應用的鍵：遮罩姓名加登記次序。應有部分不比，持分變了人還在。 */
const holderKey = (r: { holder_masked: string; registration_seq: string | null }): string => JSON.stringify([r.holder_masked, r.registration_seq]);

/**
 * 規則 3 的列對應與誰失效（MIL-225 資料段二）。回 null 代表無法分辨，整件事改開個案（規則 4）。
 * 資料庫的鏡像是 registry.ownership_change_plan（migration 0072_ownership_rosters），兩邊跑同一份案例表（ownership-change-cases.ts）。
 * 無法分辨的情況：
 *   1. 新所有權部的一列對到舊所有權部的多列，或多列對到同一列。
 *   2. 申請人的列對到舊所有權部的一列，而那一列已有別人的活的對應。
 *   3. 申請人的組織在舊所有權部已有活的對應。
 *   4. 別的組織有已驗證的鍵，卻在舊所有權部沒有活的對應（unlinkedVerified 大於 0）。
 *   5. 新所有權部沒有申請人那一列。
 */
export function planOwnershipChange(existing: ExistingRosterFacts, incoming: NormalizedRoster, unlinkedVerified = 0): OwnershipChangePlan | null {
  if (unlinkedVerified > 0) return null;
  const applicantIndex = incoming.rows.findIndex((r) => r.is_applicant);
  if (applicantIndex < 0) return null;
  if (existing.rows.some((r) => r.link === 'live' && r.link_is_claimant)) return null;

  const oldByKey = new Map<string, number[]>();
  existing.rows.forEach((r, i) => oldByKey.set(holderKey(r), [...(oldByKey.get(holderKey(r)) ?? []), i]));
  const newMatches = incoming.rows.map((r) => oldByKey.get(holderKey(r)) ?? []);
  const oldMatches: number[][] = existing.rows.map(() => []);
  newMatches.forEach((olds, i) => olds.forEach((j) => oldMatches[j].push(i)));
  if (newMatches.some((m) => m.length > 1) || oldMatches.some((m) => m.length > 1)) return null;

  const applicantOld = newMatches[applicantIndex][0];
  if (applicantOld !== undefined && existing.rows[applicantOld].link === 'live') return null;

  const carry: Array<{ oldRow: number; newRow: number }> = [];
  const lapse: number[] = [];
  existing.rows.forEach((r, j) => {
    if (r.link !== 'live') return;
    const to = oldMatches[j][0];
    if (to === undefined) lapse.push(j + 1);
    else carry.push({ oldRow: j + 1, newRow: to + 1 });
  });
  return { carry, lapse };
}

/** 判定結果。判斷順序與資料庫函式逐步相同。 */
export function classifyOwnershipOutcome(facts: OutcomeFacts): OutcomeResult {
  if (facts.earlierCount === 0) return result('establish');

  const { existing, incoming } = facts;
  if (!incoming || !existing || facts.survivorCount !== 1 || !facts.survivorEstablished) return result('conflict');

  if (!sameRosterContent(existing, incoming)) {
    if (existing.printed_on >= incoming.printed_on) return result('conflict');
    const change = planOwnershipChange(existing, incoming, facts.unlinkedVerified ?? 0);
    return change ? result('ownership_change', null, change) : result('conflict');
  }

  // 內容相同。找申請人那一列在既有所有權部的對應列。找到零列或兩列以上，無法分辨，開個案。
  const applicant = incoming.rows.find((r) => r.is_applicant);
  if (!applicant) return result('conflict');
  const matches = existing.rows.map((r, i) => (sameRow(r, applicant) ? i + 1 : 0)).filter((n) => n > 0);
  if (matches.length !== 1 || matches[0] !== applicant.row_no) return result('conflict');
  const rowNo = matches[0];

  // 這一列已有活的對應，或申請人的組織在這份所有權部已有活的對應：開個案。已失效的節點留下的對應不算。
  if (existing.rows[rowNo - 1].link === 'live') return result('conflict');
  if (existing.rows.some((r) => r.link === 'live' && r.link_is_claimant)) return result('conflict');
  return result('join', rowNo);
}
