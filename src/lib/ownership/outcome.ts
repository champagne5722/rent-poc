// 核對通過時的結果判定（MIL-225 資料段一，spec MIL-220 第 119 到 123 行）。純函式，沒有 I/O。
//
// 規則以資料庫為準：registry.classify_ownership_outcome（migration 0095）在鎖內讀最新的資料判定。
// 這個函式是它的鏡像，輸入是已經讀好的事實。兩邊跑同一份案例表（outcome-cases.ts）。
// 對照測試在 outcome.test.ts 與 src/lib/pg/ownership-outcome.test.ts。
// 判定只比較列印日期，不依賴現在時間，所以沒有時間參數。
//
// 四種結果：
//   establish         規則 1。沒有別的組織持有已驗證的鍵，物件成立。
//   join              規則 2。所有權部相同，而且申請人那一列沒有人，申請人加入為共有人。
//   ownership_change  規則 3。新謄本比較新而且不同。這一段先當成規則 4，流程開個案。
//   conflict          規則 4。其他情況，開個案。
import { compareFractions, type NormalizedRoster, type OwnershipType } from './roster';

export const OWNERSHIP_OUTCOMES = ['establish', 'join', 'ownership_change', 'conflict'] as const;
export type OwnershipOutcome = (typeof OWNERSHIP_OUTCOMES)[number];

/**
 * 營運者按下通過之前，預覽函式回的結果（registry.preview_ownership_outcome）。
 * 四種結果之外，held 是項目已有未決的個案，failed 是兩項比對有一項不符。
 */
export type OutcomePreview = OwnershipOutcome | 'held' | 'failed';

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
}

export interface OutcomeResult {
  outcome: OwnershipOutcome;
  /** join 時，申請人在既有所有權部的哪一列。其他結果是 null。 */
  applicantRow: number | null;
}

const result = (outcome: OwnershipOutcome, applicantRow: number | null = null): OutcomeResult => ({ outcome, applicantRow });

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

/** 判定結果。判斷順序與資料庫函式逐步相同。 */
export function classifyOwnershipOutcome(facts: OutcomeFacts): OutcomeResult {
  if (facts.earlierCount === 0) return result('establish');

  const { existing, incoming } = facts;
  if (!incoming || !existing || facts.survivorCount !== 1 || !facts.survivorEstablished) return result('conflict');

  if (!sameRosterContent(existing, incoming)) {
    return existing.printed_on < incoming.printed_on ? result('ownership_change') : result('conflict');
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
