// 矛盾個案的三種決定的共用案例（MIL-225 資料段三）。TypeScript 的 planConflictDecision（conflict-decision.test.ts）與資料庫的
// registry.analyze_ownership_conflict（src/lib/pg/ownership-conflict-decision.test.ts）跑同一份，確認兩邊對每個案例的結果相同。
// 只給測試用。
//
// 一個案例描述「物件現在的樣子」、「這次的草稿」與「個案為什麼開」：
//   existing        先成立的一方（甲）通過核對時填的所有權部。null 代表甲沒帶所有權部。申請人標記在甲那一列。
//   joined          已經加入的共有人（乙、丁）。row 是他那一列，state 是開個案之前他的節點活著或已失效。
//   unlinked        舊的並存決定留下的節點數：已驗證，在所有權部沒有任何對應。
//   draft           申請人（丙）的草稿。null 代表沒帶。
//   lapseAfterOpen  開個案之後，這幾列（舊所有權部的列號）的節點失效（甲退出、營運者另處理等）。決定時以最新的狀態為準。
//   openReason      classify_ownership_outcome 開個案時記的原因。
//   expected        每種決定的結果。ok 列出資料動作，blocked 列出 409 的錯誤碼。
import type { RosterInput } from './roster';
import { HALF, THIRD, row, roster, twoHalves } from './outcome-cases';
import type { ConflictBlockCode, ConflictBranch, ConflictDecisionKind, OpenReason } from './conflict-decision';

export interface ExpectedOk {
  kind: 'ok';
  branch: ConflictBranch;
  lapseRows?: readonly number[];
  lapseWithoutRow?: number;
  carry?: ReadonlyArray<[number, number]>;
  applicantRow?: number | null;
}
export type Expected = ExpectedOk | { kind: 'blocked'; code: ConflictBlockCode };

export interface ConflictDecisionCase {
  name: string;
  existing: RosterInput | null;
  joined: ReadonlyArray<{ row: number; state: 'live' | 'lapsed' }>;
  unlinked?: number;
  draft: RosterInput | null;
  lapseAfterOpen?: readonly number[];
  openReason: OpenReason;
  expected: Record<ConflictDecisionKind, Expected>;
}

const NEWER = '2026-11-26';
const rejected: Expected = { kind: 'ok', branch: 'reject' };
const okOf = (e: ExpectedOk): Expected => e;
const blockedWith = (code: ConflictBlockCode): Expected => ({ kind: 'blocked', code });

/** 與所有權部同樣的兩列，只有列印日期不同的申請人在第 n 列。 */
const claims = (n: number) => twoHalves(n);

export const CONFLICT_DECISION_CASES: readonly ConflictDecisionCase[] = [
  // 兩人主張同一列（row_contested）
  {
    name: '丙主張王先生那一列：王先生失效，丙取得那一列。加入為共有人不行',
    existing: twoHalves(1),
    joined: [],
    draft: claims(1),
    openReason: 'row_contested',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'same_row', lapseRows: [1], applicantRow: 1 }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
  {
    name: '丙主張王先生那一列，弟弟也在：只有王先生失效，弟弟留下',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: claims(1),
    openReason: 'row_contested',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'same_row', lapseRows: [1], applicantRow: 1 }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
  {
    name: '丙主張弟弟那一列：只有弟弟失效，王先生留下',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: claims(2),
    openReason: 'row_contested',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'same_row', lapseRows: [2], applicantRow: 2 }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
  {
    name: '丙主張王先生那一列，開個案之後王先生已失效，弟弟仍在：不必失效任何人，丙可以取得那一列，也可以加入為共有人',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: claims(1),
    lapseAfterOpen: [1],
    openReason: 'row_contested',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'same_row', lapseRows: [], applicantRow: 1 }),
      later_rejected: rejected,
      coexist: okOf({ kind: 'ok', branch: 'coexist_link', applicantRow: 1 }),
    },
  },
  {
    name: '丙的列對到舊所有權部的兩列（兩列完全相同）：分不出是哪一列',
    existing: roster('common', [row('王○明', '0001', HALF, true), row('王○明', '0001', HALF)]),
    joined: [],
    draft: roster('common', [row('王○明', '0001', HALF), row('王○明', '0001', HALF, true)]),
    openReason: 'row_contested',
    expected: {
      later_prevails: blockedWith('conflict_needs_reopen'),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },

  // 草稿不比既有的新（draft_not_newer）
  {
    name: '草稿的列印日期比較舊：後來的成立與加入為共有人都不行',
    existing: twoHalves(1),
    joined: [],
    draft: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-01'),
    openReason: 'draft_not_newer',
    expected: {
      later_prevails: blockedWith('draft_older_than_roster'),
      later_rejected: rejected,
      coexist: blockedWith('draft_older_than_roster'),
    },
  },
  {
    name: '草稿的列印日期相同而且內容不同：不比既有的新，同樣不行',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: roster('sole', [row('陳○生', '0001', null, true)]),
    openReason: 'draft_not_newer',
    expected: {
      later_prevails: blockedWith('draft_older_than_roster'),
      later_rejected: rejected,
      coexist: blockedWith('draft_older_than_roster'),
    },
  },

  // 草稿比較新，但規則 3 無法分辨（change_ambiguous）
  {
    name: '丙的列對到王先生那一列：王先生失效，沒有人帶過去',
    existing: twoHalves(1),
    joined: [],
    draft: roster('common', [row('王○明', '0001', THIRD, true), row('陳○生', '0003', [2, 3])], NEWER),
    openReason: 'change_ambiguous',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'change', lapseRows: [1], carry: [] }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
  {
    name: '丙的列對到弟弟那一列：弟弟失效，王先生帶到新所有權部',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: roster('common', [row('王○明', '0001', THIRD), row('王○華', '0002', [2, 3], true)], NEWER),
    openReason: 'change_ambiguous',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'change', lapseRows: [2], carry: [[1, 1]] }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
  {
    name: '舊的並存留下沒有對應的節點：它找不到列，失效。王先生帶到新所有權部',
    existing: twoHalves(1),
    joined: [],
    unlinked: 1,
    draft: roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], NEWER),
    openReason: 'change_ambiguous',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'change', lapseRows: [], lapseWithoutRow: 1, carry: [[1, 1]] }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },

  // 沒有可比對的所有權部（舊行為）
  {
    name: '營運者沒帶所有權部：後來的成立只讓先前唯一的節點失效，並存只寫標記',
    existing: twoHalves(1),
    joined: [],
    draft: null,
    openReason: 'no_roster',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'legacy', lapseWithoutRow: 1 }),
      later_rejected: rejected,
      coexist: okOf({ kind: 'ok', branch: 'coexist_legacy' }),
    },
  },
  {
    name: '先成立的一方沒有所有權部：舊行為',
    existing: null,
    joined: [],
    draft: twoHalves(2),
    openReason: 'survivor_without_roster',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'legacy', lapseWithoutRow: 1 }),
      later_rejected: rejected,
      coexist: okOf({ kind: 'ok', branch: 'coexist_legacy' }),
    },
  },
  {
    name: '先前有兩個別的組織的節點而且沒有所有權部：後來的成立回 conflict_needs_reopen，並存照舊',
    existing: null,
    joined: [],
    unlinked: 1,
    draft: twoHalves(2),
    openReason: 'survivor_without_roster',
    expected: {
      later_prevails: blockedWith('conflict_needs_reopen'),
      later_rejected: rejected,
      coexist: okOf({ kind: 'ok', branch: 'coexist_legacy' }),
    },
  },
  {
    name: '鍵上有王先生與弟弟兩個節點，新謄本只有丙一人而且丙的列對到王先生那一列：王先生與弟弟都失效',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    draft: roster('sole', [row('王○明', '0001', null, true)], NEWER),
    openReason: 'change_ambiguous',
    expected: {
      later_prevails: okOf({ kind: 'ok', branch: 'change', lapseRows: [1, 2], carry: [] }),
      later_rejected: rejected,
      coexist: blockedWith('coexist_roster_mismatch'),
    },
  },
];
