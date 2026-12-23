import { describe, expect, it } from 'vitest';
import type { ListTableData } from '@/components/reui/templates/list-table';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { INFO_DEMO_HREF } from './demo-views';
import { runQuery, initialListState, queryOf } from '@/components/reui/templates/list-table';
import { contractTables, demoListComposition } from './demo-list';

// 資料列表的示範資料（#1222）：版型示範（templates/list）與應用組合（compositions/list）共用。

const statusesOf = (table: ListTableData) => table.rows.map((r) => r.values.status as { label: string; tone: string });
const views = (kind: 'contract' | 'receivablePeriod') => statusValues(kind).map((v) => statusPresentation(kind, v as never));

describe('合約的示範資料', () => {
  const [all, signing, review] = contractTables();

  it('保留三個檢視分頁；待審核沒有資料，寫原因與接下來做什麼', () => {
    expect([all, signing, review].map((t) => t.label)).toEqual(['全部', '簽署中', '待審核']);
    expect(review.rows).toEqual([]);
    expect(review.emptyText.match(/。/g)!.length).toBeGreaterThanOrEqual(2);
    expect(signing.rows.length).toBeGreaterThan(0);
    expect(signing.rows.length).toBeLessThan(all.rows.length);
  });

  it('至少 24 筆，第 1 筆是信義路三段 120 號 5 樓，每一種合約狀態都有', () => {
    expect(all.rows.length).toBeGreaterThanOrEqual(24);
    expect(all.rows[0].values.title).toBe('信義路三段 120 號 5 樓');
    expect(new Set(statusesOf(all).map((s) => s.label))).toEqual(new Set(views('contract').map((v) => v.label)));
  });

  it('欄位依序是物件、合約類型、對象、狀態、等待、更新日期', () => {
    expect(all.columns.map((c) => c.label)).toEqual(['物件', '合約類型', '對象', '狀態', '等待', '更新日期']);
  });

  it('只有等別人簽的合約有等待天數，有的超過警示的天數、有的沒有', () => {
    for (const r of all.rows) expect(r.values.wait !== undefined, String(r.values.title)).toBe(['簽署中', '待執業人員簽'].includes((r.values.status as { label: string }).label));
    const warnFrom = all.columns.find((c) => c.kind === 'days')!.warnFrom!;
    const waits = signing.rows.map((r) => r.values.wait as number);
    expect(waits.some((w) => w >= warnFrom) && waits.some((w) => w < warnFrom)).toBe(true);
  });
});

describe('應用組合的兩個情境', () => {
  const v = demoListComposition({ params: {} });
  const [contracts, receivables] = v.tables!;

  it('頁首是「設計系統 › 應用組合 › 資料列表」，主要動作一個', () => {
    expect([v.title, v.crumb!.trail![0].label, v.action!.label]).toEqual(['資料列表', '應用組合', '建立合約']);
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
    const state = initialListState([receivables]);
    const result = runQuery(receivables, { ...queryOf(state, receivables), pageSize: 200 });
    const dueOf = (r: (typeof result.rows)[number]) => r.values.dueOn as string;
    const statusOf = (r: (typeof result.rows)[number]) => (r.values.status as { label: string }).label;
    expect(statusOf(result.rows[0])).toBe('逾期');
    for (let i = 1; i < result.rows.length; i++) {
      if (statusOf(result.rows[i]) === statusOf(result.rows[i - 1])) expect(dueOf(result.rows[i]) >= dueOf(result.rows[i - 1])).toBe(true);
    }
    expect(result.rows.filter((r) => statusOf(r) === '逾期').map(dueOf)).toEqual(result.rows.filter((r) => statusOf(r) === '逾期').map(dueOf).sort());
    expect(contracts.thenBy).toBeUndefined();
  });

  it('有一筆特別長的物件名稱', () => {
    expect(Math.max(...contracts.rows.map((r) => String(r.values.title).length))).toBeGreaterThan(40);
  });

  for (const table of [...contractTables(), ...demoListComposition({ params: {} }).tables!]) {
    it(`${table.label}：日期都是 YYYY-MM-DD 的真實日期，金額是整數，狀態的名稱與顏色取自狀態呈現表，連結進詳情示範，編號不重複`, () => {
      const known = [...views('contract'), ...views('receivablePeriod')].map((x) => JSON.stringify([x.label, x.tone]));
      for (const row of table.rows) {
        for (const column of table.columns) {
          const value = row.values[column.key];
          if (column.kind === 'date') expect(new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10)).toBe(value);
          if (column.kind === 'amount') expect(Number.isInteger(value)).toBe(true);
        }
        const { label, tone } = row.values.status as { label: string; tone: string };
        expect(known).toContain(JSON.stringify([label, tone]));
        expect(row.href).toBe(INFO_DEMO_HREF);
      }
      expect(new Set(table.rows.map((r) => r.id)).size).toBe(table.rows.length);
      // 篩選的選項涵蓋資料裡的每一個值，不然那些列永遠篩不出來
      for (const facet of table.facets) for (const row of table.rows) expect(facet.options).toContain(typeof row.values[facet.key] === 'object' ? (row.values[facet.key] as { label: string }).label : row.values[facet.key]);
    });
  }
});

describe('網址參數', () => {
  it('預設是「一般」，沒有勾選；select=multi 才有勾選與兩個示範動作', () => {
    expect(demoListComposition({ params: {} }).selection).toBeUndefined();
    expect(demoListComposition({ params: { select: 'other' } }).selection).toBeUndefined();
    const { selection } = demoListComposition({ params: { select: 'multi' } });
    expect(selection!.actions).toHaveLength(2);
    for (const a of selection!.actions) expect(a.doneText).toContain('示範');
    // 兩個動作的結果不同，接著按第二個時看得出有反應
    expect(new Set(selection!.actions.map((a) => a.doneText)).size).toBe(2);
  });
  it('兩種的連結保留其他參數，並標出現在是哪一種', () => {
    const options = (params: Record<string, string>) => demoListComposition({ params }).modes!.options.map((o) => [o.label, o.href, o.current]);
    expect(options({ theme: 'reui' })).toEqual([['一般', '/settings/design-system/compositions/list?theme=reui', true], ['可勾選多筆', '/settings/design-system/compositions/list?theme=reui&select=multi', false]]);
    expect(options({ select: 'multi' }).map((o) => o[2])).toEqual([false, true]);
    expect(options({ select: 'multi' })[0][1]).toBe('/settings/design-system/compositions/list');
  });
  it('state：載入中、錯誤（可以重新載入）、空（兩張表都沒有資料）', () => {
    expect(demoListComposition({ params: { state: 'loading' } }).status).toEqual({ kind: 'loading' });
    const error = demoListComposition({ params: { state: 'error', theme: 'reui' } }).status!;
    expect(error).toMatchObject({ kind: 'error', retry: { label: '重新載入', href: '/settings/design-system/compositions/list?theme=reui' } });
    expect(demoListComposition({ params: { state: 'empty' } }).tables!.map((t) => t.rows.length)).toEqual([0, 0]);
  });
});
