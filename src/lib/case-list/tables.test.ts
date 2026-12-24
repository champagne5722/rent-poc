import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cellText, initialListState, queryOf, runQuery, titleOf } from '@/components/reui/templates/list-table';
import { caseRow, CASE_ROWS } from '@/components/case-list/test-fixtures';
import { CASE_LIST_HEADING, caseTables } from './tables';

// 案件列表的表格資料（#1392）：正式頁與原型用同一份（ADR-0119 決議 8），只差每一列連到哪裡。
// 欄位、檢視、篩選、搜尋與排序照認可的原型（docs/ui/list-spec.md 的「案件列表」）。

const href = (id: string) => `/cases/${encodeURIComponent(id)}`;

describe('案件列表的表格資料', () => {
  it('標題與說明照原型', () => {
    expect(CASE_LIST_HEADING).toEqual({ title: '案件', description: '每件案件進行到哪一步，被什麼擋住，在這裡一次看完。' });
  });

  it('三個檢視：進行中（預設，不含已結束）、全部、已結束', () => {
    const tables = caseTables(CASE_ROWS, href);
    expect(tables.map((t) => t.label)).toEqual(['進行中', '全部', '已結束']);
    expect(tables[0].rows.map((r) => r.id)).not.toContain('C-ABORTED');
    expect(tables[1].rows).toHaveLength(CASE_ROWS.length);
    expect(tables[2].rows.map((r) => r.id)).toEqual(['C-ABORTED']);
  });

  it('欄位依序是物件、案件種類、狀態、步驟、到簽約的進度；主辦與迄日預設不顯示', () => {
    const [active] = caseTables(CASE_ROWS, href);
    expect(active.columns.map((c) => c.label)).toEqual(['物件', '案件種類', '狀態', '步驟', '到簽約的進度', '主辦', '迄日']);
    expect(active.columns.filter((c) => c.hidden).map((c) => c.label)).toEqual(['主辦', '迄日']);
  });

  it('列的標題是資產名稱，不是案件代號（原本在 CaseListNext.test.ts）', () => {
    const row = caseRow({ id: 'C-CODE', title: '測試路 9 號' });
    const [, all] = caseTables([row], href);
    expect(titleOf(all, all.rows[0])).toBe('測試路 9 號');
    expect(titleOf(all, all.rows[0])).not.toContain('C-CODE');
  });

  it('每一列看得到案件種類、狀態與到簽約的進度（原本在 CaseListNext.test.ts）', () => {
    const [, all] = caseTables(CASE_ROWS, href);
    const cells = (id: string) => {
      const row = all.rows.find((r) => r.id === id)!;
      return { kind: cellText(row.values.kind), state: cellText(row.values.state), progress: cellText(row.values.progress) };
    };
    expect(cells('C-SIGNING')).toEqual({ kind: '租賃案件', state: '簽署中', progress: '簽約 1/2' });
    expect(cells('C-MGMT')).toEqual({ kind: '委託管理案件', state: '生效中', progress: '簽約 2/2' });
    // 還沒有文件項目的案件不寫「簽約 0/0」
    expect(cells('C-ABORTED').progress).toBe('');
  });

  it('步驟與進度不在畫面判斷：表格資料與頁面只讀列上推導好的值（原本在 CaseListNext.test.ts）', () => {
    const src = ['src/lib/case-list/tables.ts', 'src/components/case-list/CaseListPage.tsx'].map((f) => readFileSync(join(process.cwd(), f), 'utf8')).join('\n');
    expect(src).not.toMatch(/deriveSpineStep|deriveDocumentItems|deriveBlockers|deriveSigningProgress/);
  });

  it('每一列連到呼叫端給的網址：正式頁是案件詳情', () => {
    const [active] = caseTables([caseRow({ id: 'A/1' })], href);
    expect(active.rows[0].href).toBe('/cases/A%2F1');
  });

  it('篩選只有狀態、案件種類、主辦，沒有文件狀態與租期（#1392 照原型拿掉）', () => {
    const [active] = caseTables(CASE_ROWS, href);
    expect(active.facets.map((f) => f.label)).toEqual(['狀態', '案件種類', '主辦']);
  });

  it('搜尋物件、案件種類或當事人', () => {
    const all = caseTables(CASE_ROWS, href)[1];
    const search = (text: string) => runQuery(all, { ...queryOf(initialListState([all]), all), search: text }).rows.map((r) => r.id);
    expect(search('新北市')).toEqual(['C-ACTIVE']);
    expect(search('王出租')).toEqual(['C-MGMT']);
    expect(search('委託管理')).toEqual(['C-MGMT']);
  });

  it('篩選後沒有結果：每個檢視都寫「找不到」與下一步，和沒有資料的文字不同', () => {
    for (const table of caseTables(CASE_ROWS, href)) {
      expect(runQuery(table, { ...queryOf(initialListState([table]), table), search: '不存在的關鍵字' }).rows).toEqual([]);
      expect(table.noMatchText).toBe('找不到符合的案件。換個關鍵字，或清除篩選。');
      expect(table.noMatchText).not.toBe(table.emptyText);
    }
  });

  it('依迄日排序，快到期的在前，沒有迄日的排在最後（找快到期的租約用排序，#1392）', () => {
    const rows = [
      caseRow({ id: 'LATE', termEnd: '2028-01-01' }),
      caseRow({ id: 'NONE', termEnd: null }),
      caseRow({ id: 'SOON', termEnd: '2027-01-31' }),
    ];
    const all = caseTables(rows, href)[1];
    expect(all.sort).toEqual({ key: 'termEnd', direction: 'asc' });
    expect(runQuery(all, queryOf(initialListState([all]), all)).rows.map((r) => r.id)).toEqual(['SOON', 'LATE', 'NONE']);
  });
});
