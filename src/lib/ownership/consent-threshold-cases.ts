// 共有人同意門檻的共用案例（MIL-226 資料段）。TypeScript 的 evaluateConsent（consent-threshold.test.ts）與資料庫的
// registry.evaluate_consent（src/lib/pg/co-owner-consent.test.ts）跑同一份，確認兩邊對每個案例的結果相同。
// 只給測試用。
//
// 每個案例是一份所有權部（各列的應有部分）、出面簽約的列、已核對的同意書涵蓋的列。期望值是人工算的，
// 約分後的 [分子, 分母]。列號從 1 起，遮罩姓名固定是「共有人○<列號>」。
import type { ConsentEvaluation, ConsentRow } from './consent-threshold';

export type CaseShare = [number, number];
type Fraction2 = [string, string];

export interface ConsentCase {
  name: string;
  /** 各列的應有部分，依列號。 */
  shares: CaseShare[];
  signer: number;
  covered?: number[];
  /** 公同共有：必須全體同意（民法第 828 條第 3 項）。 */
  allRequired?: boolean;
  expected: {
    met: boolean;
    byRule: 'majority' | 'two_thirds' | 'all' | null;
    agreedCount: number;
    agreedShare: Fraction2;
    shareOverHalf: boolean;
    shareOverTwoThirds: boolean;
    countGap: number;
    shareGapToHalf: Fraction2;
    shareGapToTwoThirds: Fraction2;
    minimalMore: number;
    /** 候選的列號。 */
    candidates: number[];
    /** 最小集合只有一種時的列號，多種時是 null，已達標是空陣列。 */
    minimalRows: number[] | null;
  };
}

export const consentRows = (shares: readonly CaseShare[]): ConsentRow[] =>
  shares.map(([shareNum, shareDen], i) => ({ rowNo: i + 1, holderMasked: `共有人○${i + 1}`, shareNum, shareDen }));

const ZERO: Fraction2 = ['0', '1'];
const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const CONSENT_CASES: readonly ConsentCase[] = [
  // 票面的六種
  {
    name: '各 1/2 兩人，只有簽約人：人數不過半，應有部分剛好 1/2 也不過半',
    shares: [[1, 2], [1, 2]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '2'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ['1', '6'], minimalMore: 1, candidates: [2], minimalRows: [2],
    },
  },
  {
    name: '各 1/2 兩人，兩人同意（同意書涵蓋第 2 列）：過',
    shares: [[1, 2], [1, 2]],
    signer: 1,
    covered: [2],
    expected: {
      met: true, byRule: 'majority', agreedCount: 2, agreedShare: ['1', '1'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '各 1/3 三人，只有簽約人：不過',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '3'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ['1', '6'], shareGapToTwoThirds: ['1', '3'], minimalMore: 1, candidates: [2, 3], minimalRows: null,
    },
  },
  {
    name: '各 1/3 三人，兩人同意：過（人數與應有部分都過半，合計剛好 2/3 不算逾三分之二）',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 1,
    covered: [2],
    expected: {
      met: true, byRule: 'majority', agreedCount: 2, agreedShare: ['2', '3'], shareOverHalf: true, shareOverTwoThirds: false,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '一人 3/4，另兩人各 1/8，只有簽約人：過（逾三分之二，人數不計）',
    shares: [[3, 4], [1, 8], [1, 8]],
    signer: 1,
    expected: {
      met: true, byRule: 'two_thirds', agreedCount: 1, agreedShare: ['3', '4'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '公同共有均等（三位各 1/3），簽約人是第 3 列，只有他：不過',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 3,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '3'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ['1', '6'], shareGapToTwoThirds: ['1', '3'], minimalMore: 1, candidates: [1, 2], minimalRows: null,
    },
  },
  {
    name: '公同共有均等（三位各 1/3），簽約人加上同意書涵蓋第 1 列：過',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 3,
    covered: [1],
    expected: {
      met: true, byRule: 'majority', agreedCount: 2, agreedShare: ['2', '3'], shareOverHalf: true, shareOverTwoThirds: false,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  // 事實檔的邊界
  {
    name: '剛好 1/2：一人 1/2，另三人各 1/6，只有簽約人：不過，還要 2 位，人選有多種',
    shares: [[1, 2], [1, 6], [1, 6], [1, 6]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '2'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 2, shareGapToHalf: ZERO, shareGapToTwoThirds: ['1', '6'], minimalMore: 2, candidates: [2, 3, 4], minimalRows: null,
    },
  },
  {
    name: '剛好 2/3：一人 2/3，另兩人各 1/6，只有簽約人：不過（人數 1 不過半，應有部分不逾三分之二）',
    shares: [[2, 3], [1, 6], [1, 6]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['2', '3'], shareOverHalf: true, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 1, candidates: [2, 3], minimalRows: null,
    },
  },
  {
    name: '四位各 1/4，簽約人加上同意書涵蓋第 2 列：人數剛好一半、應有部分剛好 1/2，不過',
    shares: [[1, 4], [1, 4], [1, 4], [1, 4]],
    signer: 1,
    covered: [2],
    expected: {
      met: false, byRule: null, agreedCount: 2, agreedShare: ['1', '2'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ['1', '6'], minimalMore: 1, candidates: [3, 4], minimalRows: null,
    },
  },
  // 最小集合
  {
    name: '應有部分不均：最小集合只有一種（第 2 列 1/2）',
    shares: [[1, 10], [1, 2], [2, 5]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '10'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ['2', '5'], shareGapToTwoThirds: ['17', '30'], minimalMore: 1, candidates: [2], minimalRows: [2],
    },
  },
  {
    name: '應有部分不均：再一位逾三分之二就達標（走 2/3 的路，人數仍不過半）',
    shares: [[1, 10], [3, 5], [1, 10], [1, 10], [1, 10]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '10'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 2, shareGapToHalf: ['2', '5'], shareGapToTwoThirds: ['17', '30'], minimalMore: 1, candidates: [2], minimalRows: [2],
    },
  },
  {
    name: '應有部分不均：分母不同（1/3、1/6、1/2），最小集合只有一種',
    shares: [[1, 3], [1, 6], [1, 2]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '3'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ['1', '6'], shareGapToTwoThirds: ['1', '3'], minimalMore: 1, candidates: [3], minimalRows: [3],
    },
  },
  {
    name: '簽約人是第 3 列（1/2），另兩位各 1/4：再一位就達標，兩位都行',
    shares: [[1, 4], [1, 4], [1, 2]],
    signer: 3,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '2'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ['1', '6'], minimalMore: 1, candidates: [1, 2], minimalRows: null,
    },
  },
  // 單獨所有與輸入的清理
  {
    name: '單獨所有：一列 1/1，永遠過',
    shares: [[1, 1]],
    signer: 1,
    expected: {
      met: true, byRule: 'majority', agreedCount: 1, agreedShare: ['1', '1'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '同意書涵蓋的列含簽約人自己與不存在的列：去重並忽略',
    shares: [[1, 2], [1, 2]],
    signer: 1,
    covered: [1, 99, 2],
    expected: {
      met: true, byRule: 'majority', agreedCount: 2, agreedShare: ['1', '1'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  // 規模與大分母
  {
    name: '五十位各 1/50，只有簽約人：還要 25 位（共 26 位才過半），候選是其餘 49 位',
    shares: Array.from({ length: 50 }, (): CaseShare => [1, 50]),
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '50'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 25, shareGapToHalf: ['12', '25'], shareGapToTwoThirds: ['97', '150'], minimalMore: 25, candidates: range(2, 50), minimalRows: null,
    },
  },
  {
    name: '五十位各 1/50，26 位同意：過（人數 26 > 25，應有部分 13/25 > 1/2）',
    shares: Array.from({ length: 50 }, (): CaseShare => [1, 50]),
    signer: 1,
    covered: range(2, 26),
    expected: {
      met: true, byRule: 'majority', agreedCount: 26, agreedShare: ['13', '25'], shareOverHalf: true, shareOverTwoThirds: false,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ['11', '75'], minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '分母上限（999999）：1/999999 與 999998/999999，差距約分正確',
    shares: [[1, 999999], [999998, 999999]],
    signer: 1,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['1', '999999'], shareOverHalf: false, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ['999997', '1999998'], shareGapToTwoThirds: ['666665', '999999'], minimalMore: 1, candidates: [2], minimalRows: [2],
    },
  },
  // 公同共有（民法第 828 條第 3 項）：必須全體同意，過半數與逾三分之二都不夠
  {
    name: '公同共有，三位各 1/3，兩位同意：不過（必須全體同意）',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 1,
    covered: [2],
    allRequired: true,
    expected: {
      met: false, byRule: null, agreedCount: 2, agreedShare: ['2', '3'], shareOverHalf: true, shareOverTwoThirds: false,
      countGap: 1, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 1, candidates: [3], minimalRows: [3],
    },
  },
  {
    name: '公同共有，一位持 3/4（潛在應有部分）同意，另兩位各 1/8 沒同意：不過，逾三分之二也不夠',
    shares: [[3, 4], [1, 8], [1, 8]],
    signer: 1,
    allRequired: true,
    expected: {
      met: false, byRule: null, agreedCount: 1, agreedShare: ['3', '4'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 2, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 2, candidates: [2, 3], minimalRows: [2, 3],
    },
  },
  {
    name: '公同共有，三位全體同意（同意書涵蓋第 2、3 列）：過',
    shares: [[1, 3], [1, 3], [1, 3]],
    signer: 1,
    covered: [2, 3],
    allRequired: true,
    expected: {
      met: true, byRule: 'all', agreedCount: 3, agreedShare: ['1', '1'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
  {
    name: '公同共有，只有一位（出面簽約人）：全體同意就是他自己，過',
    shares: [[1, 1]],
    signer: 1,
    allRequired: true,
    expected: {
      met: true, byRule: 'all', agreedCount: 1, agreedShare: ['1', '1'], shareOverHalf: true, shareOverTwoThirds: true,
      countGap: 0, shareGapToHalf: ZERO, shareGapToTwoThirds: ZERO, minimalMore: 0, candidates: [], minimalRows: [],
    },
  },
];

/** 案例的期望值轉成 evaluateConsent 的輸出形狀，方便整份比對。 */
export function expectedEvaluation(c: ConsentCase): ConsentEvaluation {
  const rows = consentRows(c.shares);
  const pick = (nos: number[]) => nos.map((n) => rows.find((r) => r.rowNo === n)!);
  const e = c.expected;
  return {
    met: e.met,
    byRule: e.byRule,
    agreedCount: e.agreedCount,
    total: c.shares.length,
    requiredCount: c.allRequired ? c.shares.length : Math.floor(c.shares.length / 2) + 1,
    agreedShare: { num: e.agreedShare[0], den: e.agreedShare[1] },
    shareOverHalf: e.shareOverHalf,
    shareOverTwoThirds: e.shareOverTwoThirds,
    countGap: e.countGap,
    shareGapToHalf: { num: e.shareGapToHalf[0], den: e.shareGapToHalf[1] },
    shareGapToTwoThirds: { num: e.shareGapToTwoThirds[0], den: e.shareGapToTwoThirds[1] },
    minimalMore: e.minimalMore,
    candidates: pick(e.candidates),
    minimalRows: e.minimalRows === null ? null : pick(e.minimalRows),
  };
}
