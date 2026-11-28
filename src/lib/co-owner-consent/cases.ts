import type { CoveredRowsProblem } from './rules';

// 涵蓋的列的共用案例表（MIL-227 資料段一）。TypeScript 的 coveredRowsProblem 與資料庫的
// registry.co_owner_covered_rows_problem 跑同一份。期望值是人工對照規則寫的，不由程式算。

/** 王先生（第 1 列）與弟弟（第 2 列）各 1/2，加上第三位。 */
export const ROSTER_ROWS = [
  { row_no: 1, holder_masked: '王○明' },
  { row_no: 2, holder_masked: '王○華' },
  { row_no: 3, holder_masked: '李○美' },
] as const;

export interface CoveredRowsCase {
  name: string;
  signer: number;
  /** 選的內容，snake_case 的原始 JSON 形狀（資料庫的輸入）。 */
  selected: unknown;
  expected: CoveredRowsProblem | null;
}

export const COVERED_ROWS_CASES: readonly CoveredRowsCase[] = [
  { name: '選弟弟那一列', signer: 1, selected: [{ row_no: 2, holder_masked: '王○華' }], expected: null },
  { name: '選兩位', signer: 1, selected: [{ row_no: 2, holder_masked: '王○華' }, { row_no: 3, holder_masked: '李○美' }], expected: null },
  { name: '次序不同也可以', signer: 1, selected: [{ row_no: 3, holder_masked: '李○美' }, { row_no: 2, holder_masked: '王○華' }], expected: null },
  { name: '簽約人是第 2 列，選第 1 列', signer: 2, selected: [{ row_no: 1, holder_masked: '王○明' }], expected: null },
  { name: '沒有選', signer: 1, selected: [], expected: 'none_selected' },
  { name: '不是陣列', signer: 1, selected: null, expected: 'malformed' },
  { name: '物件不是陣列', signer: 1, selected: { row_no: 2, holder_masked: '王○華' }, expected: 'malformed' },
  { name: '列號是字串', signer: 1, selected: [{ row_no: '2', holder_masked: '王○華' }], expected: 'malformed' },
  { name: '列號是小數', signer: 1, selected: [{ row_no: 2.5, holder_masked: '王○華' }], expected: 'malformed' },
  { name: '列號小於 1', signer: 1, selected: [{ row_no: 0, holder_masked: '王○華' }], expected: 'malformed' },
  { name: '列號超過一百萬', signer: 1, selected: [{ row_no: 1000001, holder_masked: '王○華' }], expected: 'malformed' },
  { name: '缺姓名', signer: 1, selected: [{ row_no: 2 }], expected: 'malformed' },
  { name: '元素是 null', signer: 1, selected: [null], expected: 'malformed' },
  { name: '同一列選兩次', signer: 1, selected: [{ row_no: 2, holder_masked: '王○華' }, { row_no: 2, holder_masked: '王○華' }], expected: 'duplicate_row' },
  { name: '選了簽約人自己的列', signer: 1, selected: [{ row_no: 1, holder_masked: '王○明' }], expected: 'signer_row' },
  { name: '選了簽約人自己的列，另外還選了別人', signer: 1, selected: [{ row_no: 2, holder_masked: '王○華' }, { row_no: 1, holder_masked: '王○明' }], expected: 'signer_row' },
  { name: '列不在所有權部', signer: 1, selected: [{ row_no: 9, holder_masked: '王○華' }], expected: 'row_not_on_roster' },
  { name: '姓名與那一列不同', signer: 1, selected: [{ row_no: 2, holder_masked: '李○美' }], expected: 'name_mismatch' },
  { name: '姓名空字串', signer: 1, selected: [{ row_no: 2, holder_masked: '' }], expected: 'name_mismatch' },
  { name: '優先順序：重複先於自己的列', signer: 1, selected: [{ row_no: 1, holder_masked: '王○明' }, { row_no: 1, holder_masked: '王○明' }], expected: 'duplicate_row' },
  { name: '優先順序：自己的列先於不在所有權部', signer: 1, selected: [{ row_no: 1, holder_masked: '王○明' }, { row_no: 9, holder_masked: 'x' }], expected: 'signer_row' },
  { name: '優先順序：不在所有權部先於姓名不同', signer: 1, selected: [{ row_no: 9, holder_masked: 'x' }, { row_no: 2, holder_masked: '錯' }], expected: 'row_not_on_roster' },
];
