import { describe, expect, it } from 'vitest';
import type { ListTableData } from '@/components/reui/templates/list-table';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { rowsOf } from '@/components/reui/templates/list-table-test-rows';
import { demoListComposition } from './demo-list';

// 應用組合「資料列表」的示範資料（#1222）。

const statusesOf = (table: ListTableData) => table.rows.map((r) => r.values.status as { label: string; tone: string });
const views = (kind: 'contract' | 'receivablePeriod') => statusValues(kind).map((v) => statusPresentation(kind, v as never));

describe('應用組合的兩個情境', () => {
  const v = demoListComposition({ params: {} });
  const [contracts, receivables] = v.tables!;

  it('主要動作一個，連到新增案件的原型', () => {
    expect([v.title, v.action]).toEqual(['資料列表', { label: '建立合約', href: '/settings/design-system/prototypes/cases/new' }]);
  });

  it('至少 24 筆合約，第 1 筆是信義路三段 120 號 5 樓，每一種合約狀態都有', () => {
    expect(contracts.rows.length).toBeGreaterThanOrEqual(24);
    expect(contracts.rows[0].values.title).toBe('信義路三段 120 號 5 樓');
    expect(new Set(statusesOf(contracts).map((s) => s.label))).toEqual(new Set(views('contract').map((x) => x.label)));
  });

  it('只有等別人簽的合約有等待天數，有的超過警示的天數、有的沒有', () => {
    for (const r of contracts.rows) expect(r.values.wait !== undefined, String(r.values.title)).toBe(['簽署中', '待執業人員簽'].includes((r.values.status as { label: string }).label));
    const warnFrom = contracts.columns.find((c) => c.kind === 'days')!.warnFrom!;
    const waits = contracts.rows.flatMap((r) => (typeof r.values.wait === 'number' ? [r.values.wait] : []));
    expect(waits.some((w) => w >= warnFrom) && waits.some((w) => w < warnFrom)).toBe(true);
  });

  it('合約、應收款項各一張表，都有金額與日期', () => {
    expect(v.tables!.map((t) => t.label)).toEqual(['合約', '應收款項']);
    expect(contracts.columns.map((c) => c.label)).toEqual(['物件', '合約類型', '對象', '狀態', '等待', '月租金', '更新日期']);
    expect(receivables.columns.map((c) => c.label)).toEqual(['物件', '期別', '承租人', '入帳狀態', '應收金額', '到期日']);
  });

  // 官方的側欄寬 288px 時，1280 寬的內容區只剩 934px：預設欄位要放得下，連勾選欄一起（#1222 的實測）
  it('預設顯示的欄位：合約是物件、狀態、月租金、更新日期；應收款項是物件、承租人、入帳狀態、應收金額、到期日', () => {
    const shown = (t: typeof contracts) => t.columns.filter((c) => !c.hidden).map((c) => c.label);
    expect(shown(contracts)).toEqual(['物件', '狀態', '月租金', '更新日期']);
    expect(shown(receivables)).toEqual(['物件', '承租人', '入帳狀態', '應收金額', '到期日']);
  });

  it('應收款項有 200 筆，入帳狀態每一種都有，最先看到逾期的', () => {
    expect(receivables.rows).toHaveLength(200);
    expect(new Set(statusesOf(receivables).map((s) => s.label))).toEqual(new Set(views('receivablePeriod').map((x) => x.label)));
    expect(receivables.sort).toEqual({ key: 'status', direction: 'asc' });
    expect(receivables.columns.find((c) => c.key === 'status')!.order![0]).toBe('逾期');
  });

  it('應收款項照入帳狀態排序時，同一個狀態內的到期日由早到晚；合約的順序不變（#1222）', () => {
    const rows = rowsOf(receivables);
    const dueOf = (r: (typeof rows)[number]) => r.values.dueOn as string;
    const statusOf = (r: (typeof rows)[number]) => (r.values.status as { label: string }).label;
    expect(statusOf(rows[0])).toBe('逾期');
    for (let i = 1; i < rows.length; i++) {
      if (statusOf(rows[i]) === statusOf(rows[i - 1])) expect(dueOf(rows[i]) >= dueOf(rows[i - 1])).toBe(true);
    }
    expect(rows.filter((r) => statusOf(r) === '逾期').map(dueOf)).toEqual(rows.filter((r) => statusOf(r) === '逾期').map(dueOf).sort());
    expect(contracts.thenBy).toBeUndefined();
  });

  it('有一筆特別長的物件名稱', () => {
    expect(Math.max(...contracts.rows.map((r) => String(r.values.title).length))).toBeGreaterThan(40);
  });

  for (const table of demoListComposition({ params: {} }).tables!) {
    it(`${table.label}：日期都是 YYYY-MM-DD 的真實日期，金額是整數，狀態的名稱與顏色取自狀態呈現表，連到案件詳情的原型，編號不重複`, () => {
      const known = [...views('contract'), ...views('receivablePeriod')].map((x) => JSON.stringify([x.label, x.tone]));
      for (const row of table.rows) {
        for (const column of table.columns) {
          const value = row.values[column.key];
          if (column.kind === 'date') expect(new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10)).toBe(value);
          if (column.kind === 'amount') expect(Number.isInteger(value)).toBe(true);
        }
        const { label, tone } = row.values.status as { label: string; tone: string };
        expect(known).toContain(JSON.stringify([label, tone]));
        expect(row.href).toBe('/settings/design-system/prototypes/cases/case-1');
      }
      expect(new Set(table.rows.map((r) => r.id)).size).toBe(table.rows.length);
      // 篩選的選項涵蓋資料裡的每一個值，不然那些列永遠篩不出來
      for (const facet of table.facets) for (const row of table.rows) expect(facet.options).toContain(typeof row.values[facet.key] === 'object' ? (row.values[facet.key] as { label: string }).label : row.values[facet.key]);
    });
  }
});

describe('勾選與狀態', () => {
  it('一律可以勾選，有兩個示範動作', () => {
    const { selection } = demoListComposition({ params: {} });
    expect(selection!.actions).toHaveLength(2);
    for (const a of selection!.actions) expect(a.doneText).toContain('示範');
    // 兩個動作的結果不同，接著按第二個時看得出有反應
    expect(new Set(selection!.actions.map((a) => a.doneText)).size).toBe(2);
  });
  it('state：載入中、錯誤（可以重新載入）、空（兩張表都沒有資料）', () => {
    expect(demoListComposition({ params: { state: 'loading' } }).status).toEqual({ kind: 'loading' });
    const error = demoListComposition({ params: { state: 'error', from: 'x' } }).status!;
    expect(error).toMatchObject({ kind: 'error', retry: { label: '重新載入', href: '/settings/design-system/compositions/list?from=x' } });
    expect(demoListComposition({ params: { state: 'empty' } }).tables!.map((t) => t.rows.length)).toEqual([0, 0]);
  });
});
