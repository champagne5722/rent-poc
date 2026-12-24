import { describe, expect, it } from 'vitest';
import type { DetailSection } from './DashboardDetailTemplate';
import { visibleSections } from './detail-sections';

const table = (id: string, rows: number): DetailSection => ({
  id,
  title: id,
  block: { kind: 'table', columns: [{ key: 'name', label: '姓名' }], rows: Array.from({ length: rows }, (_, i) => ({ id: `${id}-${i}`, cells: { name: '王小明' } })) },
});
const text: DetailSection = { id: 'text', title: 'text', block: { kind: 'text', text: '沒有要處理的文件項目。' } };

describe('詳情版型的分區', () => {
  it('沒有資料列的表格整個分區不畫，不留只有表頭的表格', () => {
    expect(visibleSections([table('empty', 0), text]).map((s) => s.id)).toEqual(['text']);
  });

  it('有資料列的表格與其他種類的區塊都留著，順序不變', () => {
    expect(visibleSections([text, table('full', 2), table('empty', 0)]).map((s) => s.id)).toEqual(['text', 'full']);
  });
});
