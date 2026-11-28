// 結果判定的共用案例（MIL-225 資料段一）。TypeScript 的 classifyOwnershipOutcome（outcome.test.ts）與資料庫的
// registry.classify_ownership_outcome（src/lib/pg/ownership-outcome.test.ts）跑同一份，確認兩邊對每個案例的判定相同。
// 只給測試用。
//
// 一個案例描述「物件現在的樣子」與「這次的申請」：
//   existing  null 代表沒有已成立的物件。roster 是先成立的一方（王先生）通過核對時填的所有權部，null 代表沒帶。
//   joined    已經加入的另一位共有人（弟弟）。row 是他的那一列。state 是他的節點現在活著或已失效。
//             claimant 為真代表這次的申請人就是他（他已有活的對應，又想對應另一列）。
//   incoming  這次的申請人（丙，或 claimant 為真時是弟弟）填的所有權部。null 代表沒帶。
import type { RosterInput, RosterRowInput } from './roster';
import type { OwnershipOutcome } from './outcome';

export interface OutcomeCase {
  name: string;
  existing: null | { roster: RosterInput | null; joined?: { row: number; state: 'live' | 'lapsed'; claimant?: boolean } };
  incoming: RosterInput | null;
  expected: OwnershipOutcome;
  /** join 時，申請人對到既有所有權部的哪一列。 */
  applicantRow?: number;
}

export type Share = [number, number];

export const row = (holder: string, seq: string | null, share: Share | null, applicant = false): RosterRowInput => ({
  registration_seq: seq,
  holder_masked: holder,
  share_num: share ? share[0] : null,
  share_den: share ? share[1] : null,
  is_applicant: applicant,
});

export const roster = (ownership_type: RosterInput['ownership_type'], rows: RosterRowInput[], printed_on = '2026-11-20'): RosterInput => ({
  printed_on,
  ownership_type,
  rows,
});

export const HALF: Share = [1, 2];
export const THIRD: Share = [1, 3];

/** 王○明與王○華各二分之一。applicant 是申請人那一列（從 1 起）。 */
export const twoHalves = (applicant: number, printed_on = '2026-11-20'): RosterInput =>
  roster('common', [row('王○明', '0001', HALF, applicant === 1), row('王○華', '0002', HALF, applicant === 2)], printed_on);

/** 三人各三分之一。 */
export const threeThirds = (applicant: number, printed_on = '2026-11-20'): RosterInput =>
  roster(
    'common',
    [row('王○明', '0001', THIRD, applicant === 1), row('王○華', '0002', THIRD, applicant === 2), row('王○珍', '0003', THIRD, applicant === 3)],
    printed_on,
  );

/** 把申請人換成另一列，其餘不變。 */
export function withApplicant(base: RosterInput, applicant: number): RosterInput {
  return { ...base, rows: base.rows.map((r, i) => ({ ...r, is_applicant: i + 1 === applicant })) };
}

const existingTwo = { roster: twoHalves(1) };

export const OUTCOME_CASES: readonly OutcomeCase[] = [
  // 規則 1
  { name: '規則 1：沒有已成立的物件，帶所有權部', existing: null, incoming: twoHalves(1), expected: 'establish' },
  { name: '規則 1：沒有已成立的物件，沒帶所有權部', existing: null, incoming: null, expected: 'establish' },

  // 規則 2
  { name: '規則 2：所有權部相同，申請人的列沒有人', existing: existingTwo, incoming: twoHalves(2), expected: 'join', applicantRow: 2 },
  { name: '規則 2：列印日期較新但內容相同，視為相同', existing: existingTwo, incoming: twoHalves(2, '2026-11-25'), expected: 'join', applicantRow: 2 },
  { name: '規則 2：列印日期較舊但內容相同，視為相同', existing: existingTwo, incoming: twoHalves(2, '2026-11-01'), expected: 'join', applicantRow: 2 },
  {
    name: '規則 2：應有部分通分後相等（2/4 對 1/2）',
    existing: existingTwo,
    incoming: roster('common', [row('王○明', '0001', [2, 4]), row('王○華', '0002', [2, 4], true)]),
    expected: 'join',
    applicantRow: 2,
  },
  {
    name: '規則 2：既有的推定均等，新的明寫 1/2，推定標記不比',
    existing: { roster: roster('common', [row('王○明', '0001', null, true), row('王○華', '0002', null)]) },
    incoming: twoHalves(2),
    expected: 'join',
    applicantRow: 2,
  },
  {
    name: '規則 2：三位共有人，第二位已加入，第三位加入',
    existing: { roster: threeThirds(1), joined: { row: 2, state: 'live' } },
    incoming: threeThirds(3),
    expected: 'join',
    applicantRow: 3,
  },
  {
    name: '規則 2：申請人的列只有已失效的節點留下的對應，不算有人',
    existing: { roster: twoHalves(1), joined: { row: 2, state: 'lapsed' } },
    incoming: twoHalves(2),
    expected: 'join',
    applicantRow: 2,
  },
  {
    name: '規則 2：登記次序都沒有時，用遮罩姓名與應有部分找申請人的列',
    existing: { roster: roster('common', [row('王○明', null, HALF, true), row('王○華', null, HALF)]) },
    incoming: roster('common', [row('王○明', null, HALF), row('王○華', null, HALF, true)]),
    expected: 'join',
    applicantRow: 2,
  },

  // 申請人的列已有人，或無法分辨
  { name: '申請人的列已有活的節點（申請人對到先成立的一方）', existing: existingTwo, incoming: twoHalves(1), expected: 'conflict' },
  {
    name: '申請人的列已有活的節點（對到已加入的共有人）',
    existing: { roster: twoHalves(1), joined: { row: 2, state: 'live' } },
    incoming: twoHalves(2),
    expected: 'conflict',
  },
  {
    name: '申請人的組織已有活的對應，又想對應另一列',
    existing: { roster: threeThirds(1), joined: { row: 2, state: 'live', claimant: true } },
    incoming: threeThirds(3),
    expected: 'conflict',
  },
  {
    name: '申請人對到兩列（兩列的姓名、次序、應有部分完全相同）',
    existing: { roster: roster('common', [row('王○明', '0001', HALF, true), row('王○明', '0001', HALF)]) },
    incoming: roster('common', [row('王○明', '0001', HALF), row('王○明', '0001', HALF, true)]),
    expected: 'conflict',
  },

  // 規則 3：新謄本較新而且不同。這一段先當成規則 4
  {
    name: '規則 3：新謄本只有一位所有權人，列印日期較新',
    existing: existingTwo,
    incoming: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26'),
    expected: 'ownership_change',
  },
  { name: '規則 3：類型不同，列印日期較新', existing: existingTwo, incoming: { ...twoHalves(2, '2026-11-26'), ownership_type: 'joint' }, expected: 'ownership_change' },
  {
    name: '規則 3：列數不同，列印日期較新',
    existing: existingTwo,
    incoming: threeThirds(3, '2026-11-26'),
    expected: 'ownership_change',
  },
  {
    name: '規則 3：應有部分不同（1/3 與 2/3），列印日期較新',
    existing: existingTwo,
    incoming: roster('common', [row('王○明', '0001', THIRD), row('王○華', '0002', [2, 3], true)], '2026-11-26'),
    expected: 'ownership_change',
  },
  {
    name: '規則 3：遮罩姓名不同，列印日期較新',
    existing: existingTwo,
    incoming: roster('common', [row('王○明', '0001', HALF), row('李○華', '0002', HALF, true)], '2026-11-26'),
    expected: 'ownership_change',
  },
  {
    name: '規則 3：既有已有已加入的共有人，新謄本較新而且不同',
    existing: { roster: twoHalves(1), joined: { row: 2, state: 'live' } },
    incoming: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-26'),
    expected: 'ownership_change',
  },

  // 規則 4：不同但不比較新
  {
    name: '規則 4：新謄本不同，列印日期相同',
    existing: existingTwo,
    incoming: roster('sole', [row('陳○生', '0001', null, true)]),
    expected: 'conflict',
  },
  {
    name: '規則 4：新謄本不同，列印日期較舊',
    existing: existingTwo,
    incoming: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-01'),
    expected: 'conflict',
  },
  { name: '規則 4：類型不同，列印日期相同', existing: existingTwo, incoming: { ...twoHalves(2), ownership_type: 'joint' }, expected: 'conflict' },
  { name: '規則 4：列數不同，列印日期較舊', existing: existingTwo, incoming: threeThirds(3, '2026-11-01'), expected: 'conflict' },
  {
    name: '規則 4：應有部分不同，列印日期相同',
    existing: existingTwo,
    incoming: roster('common', [row('王○明', '0001', THIRD), row('王○華', '0002', [2, 3], true)]),
    expected: 'conflict',
  },
  {
    name: '規則 4：登記次序不同，列印日期相同',
    existing: existingTwo,
    incoming: roster('common', [row('王○明', '0001', HALF), row('王○華', '0009', HALF, true)]),
    expected: 'conflict',
  },
  {
    name: '規則 4：列的次序對調，列印日期相同',
    existing: existingTwo,
    incoming: roster('common', [row('王○華', '0002', HALF, true), row('王○明', '0001', HALF)]),
    expected: 'conflict',
  },

  // 規則 4：沒有所有權部
  { name: '規則 4：既有的物件沒有所有權部', existing: { roster: null }, incoming: twoHalves(2), expected: 'conflict' },
  { name: '規則 4：既有的物件沒有所有權部，這次也沒帶', existing: { roster: null }, incoming: null, expected: 'conflict' },
  { name: '規則 4：這次沒帶所有權部，既有的物件有', existing: existingTwo, incoming: null, expected: 'conflict' },
];
