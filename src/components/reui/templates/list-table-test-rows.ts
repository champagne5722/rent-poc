import { compareValues, matchesSearch, secondSort, type ListSort, type ListTableData, type ListTableRow } from './list-table';

// 只給測試用：不畫畫面，照資料表的規則（list-table.ts）算出搜尋與排序之後的列。排序的方向、沒有值的列在最後、第二順序，和 blocks/tasks/data-table.tsx 相同。
export function rowsOf(table: ListTableData, { search = '', sort = table.sort }: { search?: string; sort?: ListSort } = {}): ListTableRow[] {
  const order = [sort, secondSort(table, sort?.key)].flatMap((s) => {
    const column = table.columns.find((c) => c.key === s?.key);
    return s && column ? [{ column, direction: s.direction }] : [];
  });
  return table.rows
    .filter((row) => matchesSearch(table, row, search))
    .sort((a, b) => {
      for (const { column, direction } of order) {
        const [x, y] = [a.values[column.key], b.values[column.key]];
        const by = x === undefined || y === undefined ? (x === y ? 0 : x === undefined ? 1 : -1) : compareValues(column, x, y) * (direction === 'asc' ? 1 : -1);
        if (by !== 0) return by;
      }
      return 0;
    });
}
