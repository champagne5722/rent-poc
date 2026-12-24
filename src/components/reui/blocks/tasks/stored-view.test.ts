import { describe, expect, it } from 'vitest';
import type { ListTableData } from '@/components/reui/templates/list-table';
import { restoreStoredView, storedViewOf } from './stored-view';

// 列表的顯示設定存在瀏覽器（#1392）：舊的案件列表（ListWorkspace）會記住使用者調過的欄位與排序，換成官方外觀後照樣記住。
// 篩選與搜尋不存：和舊頁相同，條件不存瀏覽器。

const table = {
  id: 'active',
  columns: [
    { key: 'title', label: '物件', kind: 'title' },
    { key: 'host', label: '主辦', kind: 'text', hidden: true },
    { key: 'termEnd', label: '迄日', kind: 'date', hidden: true },
  ],
} as unknown as ListTableData;

describe('列表的顯示設定', () => {
  it('存每張表的欄位顯示與排序，不存篩選與分頁', () => {
    const raw = storedViewOf({
      active: { columnVisibility: { termEnd: true }, sorting: [{ id: 'termEnd', desc: true }], columnFilters: [{ id: 'host', value: ['甲'] }], rowSelection: {}, pagination: { pageIndex: 2, pageSize: 10 } },
    });
    expect(JSON.parse(raw)).toEqual({ v: 1, tables: { active: { columnVisibility: { termEnd: true }, sorting: [{ id: 'termEnd', desc: true }] } } });
  });

  it('讀回：只收這張表有的欄位', () => {
    const raw = JSON.stringify({ v: 1, tables: { active: { columnVisibility: { termEnd: true, gone: true }, sorting: [{ id: 'gone', desc: false }, { id: 'termEnd', desc: true }] } } });
    expect(restoreStoredView(table, raw)).toEqual({ columnVisibility: { termEnd: true }, sorting: [{ id: 'termEnd', desc: true }] });
  });

  it('沒有存過、格式不對或是別的版本：不還原', () => {
    for (const raw of [null, '', '{', '[]', JSON.stringify({ v: 2, tables: {} }), JSON.stringify({ v: 1, tables: { other: {} } })]) {
      expect(restoreStoredView(table, raw)).toBeNull();
    }
  });

  it('值的型別不對時略過那一項', () => {
    const raw = JSON.stringify({ v: 1, tables: { active: { columnVisibility: { termEnd: 'yes' }, sorting: 'termEnd' } } });
    expect(restoreStoredView(table, raw)).toEqual({ columnVisibility: {}, sorting: undefined });
  });
});
