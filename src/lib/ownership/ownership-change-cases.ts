// 規則 3（所有權變更）的共用案例（MIL-225 資料段二）。TypeScript 的 planOwnershipChange 與 classifyOwnershipOutcome
// （ownership-change.test.ts）與資料庫的 registry.ownership_change_plan、classify_ownership_outcome（src/lib/pg/ownership-change.test.ts）跑同一份。
// 只給測試用。
//
// 一個案例描述「物件現在的樣子」與「這次的申請」：
//   existing  先成立的一方（甲）通過核對時填的所有權部。申請人標記在甲那一列。
//   joined    已經加入的其他共有人。row 是他的那一列，state 是他的節點現在活著或已失效。
//   incoming  這次的申請人（丙）填的所有權部。
//   expected  結果。ownership_change 時列出舊所有權部的哪一列帶到新所有權部的哪一列（carry），哪些舊的列的節點失效（lapse）。
import type { RosterInput } from './roster';
import { HALF, row, roster, THIRD, twoHalves, threeThirds, type Share } from './outcome-cases';

export interface ChangeCase {
  name: string;
  existing: RosterInput;
  joined: ReadonlyArray<{ row: number; state: 'live' | 'lapsed' }>;
  incoming: RosterInput;
  expected: { outcome: 'conflict' } | { outcome: 'ownership_change'; carry: ReadonlyArray<[number, number]>; lapse: readonly number[] };
}

const NEWER = '2026-11-26';
const QUARTER: Share = [1, 4];
const TWO_THIRDS: Share = [2, 3];

const change = (carry: Array<[number, number]>, lapse: number[]) => ({ outcome: 'ownership_change' as const, carry, lapse });
const conflict = { outcome: 'conflict' as const };

export const CHANGE_CASES: readonly ChangeCase[] = [
  {
    name: '弟弟把二分之一賣給陳先生：王先生留下，弟弟失效',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], NEWER),
    expected: change([[1, 1]], [2]),
  },
  {
    name: '陳先生買下整間：新謄本只有陳先生，王先生與弟弟都失效',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('sole', [row('陳○生', '0001', null, true)], NEWER),
    expected: change([], [1, 2]),
  },
  {
    name: '應有部分變了，人還在：兩人都留下',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('common', [row('王○明', '0001', QUARTER), row('王○華', '0002', QUARTER), row('陳○生', '0003', HALF, true)], NEWER),
    expected: change(
      [
        [1, 1],
        [2, 2],
      ],
      [],
    ),
  },
  {
    name: '列的次序換了，人還在：用遮罩姓名加登記次序對應',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('common', [row('陳○生', '0003', THIRD, true), row('王○華', '0002', THIRD), row('王○明', '0001', THIRD)], NEWER),
    expected: change(
      [
        [1, 3],
        [2, 2],
      ],
      [],
    ),
  },
  {
    name: '舊所有權部只有已失效的節點留下的對應：不算活的，不會再失效',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'lapsed' }],
    incoming: roster('common', [row('王○明', '0001', HALF), row('陳○生', '0003', HALF, true)], NEWER),
    expected: change([[1, 1]], []),
  },
  {
    name: '登記次序不同算不同人：王先生那一列找不到，王先生失效',
    existing: twoHalves(1),
    joined: [],
    incoming: roster('common', [row('王○明', '0009', HALF), row('陳○生', '0003', HALF, true)], NEWER),
    expected: change([], [1]),
  },
  {
    name: '登記次序都沒有：只用遮罩姓名對應',
    existing: roster('common', [row('王○明', null, HALF, true), row('王○華', null, HALF)]),
    joined: [],
    incoming: roster('common', [row('王○明', null, HALF), row('陳○生', null, HALF, true)], NEWER),
    expected: change([[1, 1]], []),
  },
  {
    name: '申請人的列對到舊的一列，那一列沒有活的對應：不影響其他人',
    existing: threeThirds(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('common', [row('王○明', '0001', QUARTER), row('王○華', '0002', QUARTER), row('王○珍', '0003', HALF, true)], NEWER),
    expected: change(
      [
        [1, 1],
        [2, 2],
      ],
      [],
    ),
  },
  {
    name: '申請人的列對到舊的一列，那一列有活的對應：無法分辨，開個案',
    existing: twoHalves(1),
    joined: [],
    incoming: roster('common', [row('王○明', '0001', THIRD, true), row('陳○生', '0003', TWO_THIRDS)], NEWER),
    expected: conflict,
  },
  {
    name: '申請人的列對到已加入的共有人那一列：無法分辨，開個案',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('common', [row('王○明', '0001', THIRD), row('王○華', '0002', TWO_THIRDS, true)], NEWER),
    expected: conflict,
  },
  {
    name: '新所有權部的一列對到舊的多列（舊的有兩列同名同次序）：無法分辨，開個案',
    existing: roster('common', [row('王○明', '0001', HALF, true), row('王○明', '0001', HALF)]),
    joined: [],
    incoming: roster('common', [row('王○明', '0001', QUARTER), row('陳○生', '0003', [3, 4], true)], NEWER),
    expected: conflict,
  },
  {
    name: '新所有權部的多列對到舊的一列（新的有兩列同名同次序）：無法分辨，開個案',
    existing: twoHalves(1),
    joined: [],
    incoming: roster('common', [row('王○明', '0001', QUARTER), row('王○明', '0001', QUARTER), row('陳○生', '0003', HALF, true)], NEWER),
    expected: conflict,
  },
  {
    name: '新謄本不同但列印日期較舊：開個案，不換',
    existing: twoHalves(1),
    joined: [{ row: 2, state: 'live' }],
    incoming: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-01'),
    expected: conflict,
  },
  {
    name: '新謄本不同但列印日期相同：開個案，不換',
    existing: twoHalves(1),
    joined: [],
    incoming: roster('sole', [row('陳○生', '0001', null, true)], '2026-11-20'),
    expected: conflict,
  },
];
