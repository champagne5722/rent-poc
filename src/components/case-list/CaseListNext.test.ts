// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import { buildListView, defaultViewState } from '@/lib/list-workspace/view';
import { subjectStateOfContract } from '@/lib/case-store/documents';
import type { CaseListRow } from '@/lib/case-list/row';
import type { ListRule } from '@/lib/list-workspace/types';
import { DEMO_CASE_ACCOUNTS, demoCaseRows } from '@/lib/demo-seed/mock-data/case-list-rows';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseListNext, { caseListConfig, type CaseListNextProps } from './CaseListNext';
import CaseListPeek from './CaseListPeek';

// 新版案件列表的畫面（#872）。看得到哪些案件在 case-list-rows.test.ts，這裡檢查畫面有沒有把它們寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-17';
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const rowsOf = (email: AccountEmail) => demoCaseRows(email, TODAY);
const page = (email: AccountEmail) => text(renderToStaticMarkup(createElement(CaseListNext, { rows: rowsOf(email), account: email, accounts: DEMO_CASE_ACCOUNTS })));

describe('新版案件列表', () => {
  it('標題是選單名稱，標明示範資料；檢視分頁是進行中、全部、已結束', () => {
    const t = page('a.admin@example.com');
    expect(t).toContain('|案件|');
    expect(t).toContain('示範資料');
    const at = ['進行中', '全部', '已結束'].map((label) => t.indexOf(`|${label}|`));
    expect(at.every((i) => i > -1)).toBe(true);
  });

  it('預設不顯示已結束的案件：林小姐的已放棄案件不在預設的列裡', () => {
    const rows = rowsOf('lin@example.com');
    const ended = rows.filter((r) => r.statusClass === 'ended');
    expect(ended.length).toBeGreaterThan(0);
    const t = page('lin@example.com');
    // 預設檢視的列數加已結束的列數等於全部
    expect(t).toContain(`|${rows.length - ended.length} / ${rows.length}|`);
  });

  it('每一列看得到案件種類、狀態與到簽約的進度', () => {
    const t = page('d.admin@example.com');
    expect(t).toContain('|委託管理案件|');
    expect(t).toContain('|租賃案件|');
    expect(t).toContain('|簽署中|');
    expect(t).toMatch(/\|簽約 \d+\/\d+\|/);
  });

  it('列的標題是資產名稱，不是案件代號', () => {
    const t = page('b.admin@example.com');
    for (const r of rowsOf('b.admin@example.com').filter((x) => x.statusClass !== 'ended')) expect(t).toContain(`|${r.title}|`);
    expect(t).not.toMatch(/\b[PS]-\d{2}[a-z]?\b/);
  });

  it('摘要：六步的位置、到簽約的文件項目與狀態', () => {
    const row = rowsOf('d.admin@example.com').find((r) => r.state === 'signing')!;
    const t = text(renderToStaticMarkup(createElement(CaseListPeek, { row, caseName: '租賃案件' })));
    for (const step of ['建立', '確認當事人', '準備合約與文件', '簽署', '進行中', '結束']) expect(t).toContain(`|${step}|`);
    expect(t).toContain('簽署中');
    expect(t).toContain(`${row.progress.done}/${row.progress.total}`);
  });

  it('摘要的「開啟完整頁」開到這一件的新版詳情，帶著目前的示範帳號（#874）', () => {
    const rows = rowsOf('d.admin@example.com');
    const config = caseListConfig(rows, 'd.admin@example.com');
    expect(config.open.href?.(rows[0])).toBe(`/cases/${rows[0].id}?account=d.admin%40example.com`);
  });

  it('讀資料庫時沒有示範帳號切換；全部來自資料庫時不標示範，補了示範案件才標含示範資料（#911）', () => {
    const rows = rowsOf('d.admin@example.com');
    const html = (props: Partial<CaseListNextProps>) => renderToStaticMarkup(createElement(CaseListNext, { rows, account: 'd.admin@example.com', ...props }));
    expect(html({})).not.toContain('示範資料');
    expect(html({})).not.toContain('aria-label="示範帳號"');
    expect(text(html({ includesDemo: true }))).toContain('|含示範資料|');
    expect(html({ includesDemo: true })).not.toContain('aria-label="示範帳號"');
    expect(renderToStaticMarkup(createElement(CaseListNext, { rows, account: 'd.admin@example.com', accounts: DEMO_CASE_ACCOUNTS }))).toContain('aria-label="示範帳號"');
  });

  it('資料庫的案件開到案件詳情；示範補上的列開到示範詳情（#911）', () => {
    const [demo] = rowsOf('d.admin@example.com');
    const config = caseListConfig([demo], 'd.admin@example.com', false);
    expect(config.open.href?.({ ...demo, id: '01JDBCASE' })).toBe('/cases/01JDBCASE');
    expect(config.open.href?.({ ...demo, source: 'demo' })).toBe(`/cases/${demo.id}?account=d.admin%40example.com`);
  });

  it('摘要標明示範補上的列還沒寫進資料庫', () => {
    const [row] = rowsOf('d.admin@example.com');
    const note = (r: typeof row) => text(renderToStaticMarkup(createElement(CaseListPeek, { row: r, caseName: '租賃案件' })));
    expect(note({ ...row, source: 'demo' })).toContain('示範資料，還沒寫進資料庫');
    expect(note(row)).not.toContain('還沒寫進資料庫');
  });

  it('步驟與進度不在畫面判斷：元件只讀列上推導好的值', () => {
    const src = readRepoFile('src/components/case-list/CaseListNext.tsx') + readRepoFile('src/components/case-list/CaseListPeek.tsx');
    expect(src).not.toMatch(/deriveSpineStep|deriveDocumentItems|deriveBlockers|deriveSigningProgress/);
  });
});

// 文件狀態篩選（#953，規格 #994）。測試縫是篩選的純函式：給定列與條件，哪些列被留下。
describe('文件狀態篩選', () => {
  const [template] = rowsOf('d.admin@example.com');
  const mk = (id: string, documentStates: CaseListRow['documentStates'], over: Partial<CaseListRow> = {}): CaseListRow => ({ ...template, id, documentStates, ...over });
  const config = caseListConfig([template], 'd.admin@example.com');
  const docRule = (value: string[]): ListRule => ({ path: ['documentState'], operator: 'is_any_of', value });
  const idsOf = (rows: CaseListRow[], filters: ListRule[]) =>
    buildListView(config, rows, { ...defaultViewState(config), filters }).sections.flatMap((s) => s.rows.map((r) => r.id)).sort();

  const rows = [
    mk('draft', ['draft']),
    mk('signing', ['signing']),
    mk('done', ['completed']),
    mk('declined', ['declined']),
    mk('voided', ['voided']),
    mk('mixed', ['completed', 'signing']),
    mk('none', []),
    mk('other-org', [], { host: '別家業者' }),
  ];

  it('篩選欄位「文件狀態」是多選，選項依序為草稿、簽署中、已完成、已拒簽、已撤回，只有「是」一個運算子', () => {
    const field = config.filters.find((f) => f.id === 'documentState');
    expect(field).toMatchObject({ kind: 'select', label: '文件狀態', isOnly: true });
    expect(field?.kind === 'select' && field.options.map((o) => o.label)).toEqual(['草稿', '簽署中', '已完成', '已拒簽', '已撤回']);
  });

  it.each([
    ['draft', ['draft']],
    ['signing', ['signing', 'mixed']],
    ['completed', ['done', 'mixed']],
    ['declined', ['declined']],
    ['voided', ['voided']],
  ])('只選「%s」：案件裡任一份文件是這個狀態就列出', (state, ids) => {
    expect(idsOf(rows, [docRule([state])])).toEqual([...ids].sort());
  });

  it('複選是「或」', () => {
    expect(idsOf(rows, [docRule(['signing', 'declined'])])).toEqual(['declined', 'mixed', 'signing']);
  });

  it('沒有簽署標的的項目不算任何狀態；沒有文件資料的列（別組織主辦）選了任何狀態都不列出', () => {
    for (const state of ['draft', 'signing', 'completed', 'declined', 'voided']) {
      const hit = idsOf(rows, [docRule([state])]);
      expect(hit).not.toContain('none');
      expect(hit).not.toContain('other-org');
    }
  });

  it('畫面的「反轉條件」不會把它變成「不是」：反轉後結果不變，沒有文件資料的列仍不列出', () => {
    const negated: ListRule = { path: ['documentState'], operator: 'is_any_of', value: ['signing'], negated: true };
    expect(idsOf(rows, [negated])).toEqual(['mixed', 'signing']);
    expect(idsOf(rows, [{ ...negated, operator: 'is_none_of', negated: false }])).toEqual(['mixed', 'signing']);
  });

  it('沒選任何值時條件不生效，所有列都在', () => {
    expect(idsOf(rows, [docRule([])])).toHaveLength(rows.length);
  });

  it('與既有條件是「且」', () => {
    const rs = [mk('a', ['signing'], { kind: 'lease' }), mk('b', ['signing'], { kind: 'management' }), mk('c', ['draft'], { kind: 'lease' })];
    const kind: ListRule = { path: ['kind'], operator: 'is_any_of', value: ['lease'] };
    expect(idsOf(rs, [docRule(['signing']), kind])).toEqual(['a']);
    const keyword: ListRule = { path: ['keyword'], operator: 'contains', value: 'zzz-沒有這個字' };
    expect(idsOf(rs, [docRule(['signing']), keyword])).toEqual([]);
  });

  it('在「進行中」「全部」「已結束」三個檢視下都能套用', () => {
    const rs = [mk('n', ['signing'], { statusClass: 'not_started' }), mk('p', ['signing'], { statusClass: 'in_progress' }), mk('e', ['signing'], { statusClass: 'ended' }), mk('x', ['draft'], { statusClass: 'ended' })];
    const expected: Record<string, string[]> = { active: ['n', 'p'], all: ['e', 'n', 'p'], ended: ['e'] };
    for (const preset of config.presets) {
      const state = { ...defaultViewState(config), ...preset.state, filters: [...(preset.state.filters ?? []), docRule(['signing'])] };
      const ids = buildListView(config, rs, state).sections.flatMap((s) => s.rows.map((r) => r.id)).sort();
      expect(ids).toEqual(expected[preset.id]);
    }
  });

  it('篩到沒有結果時，隱藏的列數等於被篩掉的列數', () => {
    const result = buildListView(config, [mk('a', ['draft'])], { ...defaultViewState(config), filters: [docRule(['declined'])] });
    expect(result).toMatchObject({ shown: 0, hidden: 1 });
  });
});

// 與舊合約列表一致（#953）。舊篩選邏輯取自 `git show 3e68cd804^:src/lib/contract-list.ts` 的 matchesFilter：
// 「簽署中」是三種待簽署狀態合併，其餘狀態各自精確比對。這裡用固定的七種合約狀態當資料，兩邊的結果必須相同。
describe('只看合約文件時，文件狀態的結果與舊合約列表一致', () => {
  const CONTRACT_STATUSES = ['draft', 'awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord', 'completed', 'declined', 'voided'];
  const oldFilter = (status: string, filter: 'signing' | 'draft' | 'completed' | 'declined' | 'voided') =>
    filter === 'signing' ? ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'].includes(status) : status === filter;

  const [template] = rowsOf('d.admin@example.com');
  const config = caseListConfig([template], 'd.admin@example.com');
  const rows: CaseListRow[] = CONTRACT_STATUSES.map((status) => ({ ...template, id: status, documentStates: [subjectStateOfContract(status)] }));

  it.each(['draft', 'signing', 'completed', 'declined', 'voided'] as const)('篩「%s」', (filter) => {
    const filters: ListRule[] = [{ path: ['documentState'], operator: 'is_any_of', value: [filter] }];
    const now = buildListView(config, rows, { ...defaultViewState(config), filters }).sections.flatMap((s) => s.rows.map((r) => r.id)).sort();
    const before = CONTRACT_STATUSES.filter((s) => oldFilter(s, filter)).sort();
    expect(now).toEqual(before);
  });
});

describe('列帶著文件簽署狀態與案件起日（#953）', () => {
  it('示範列：每一列都有 termStart 與 documentStates，沒有簽署標的的項目不出現', () => {
    for (const { email } of DEMO_CASE_ACCOUNTS) {
      for (const r of rowsOf(email)) {
        expect(r).toHaveProperty('termStart');
        expect(Array.isArray(r.documentStates)).toBe(true);
        for (const s of r.documentStates) expect(['draft', 'signing', 'completed', 'declined', 'voided']).toContain(s);
      }
    }
    const all = DEMO_CASE_ACCOUNTS.flatMap((a) => rowsOf(a.email));
    expect(all.some((r) => r.documentStates.length > 0)).toBe(true);
    expect(all.some((r) => r.termStart !== null)).toBe(true);
  });

  it('示範列：別組織主辦的列（屋主帳號看到的）沒有文件資料', () => {
    const owner = rowsOf('chen.ming@example.com');
    const foreign = owner.filter((r) => r.host !== '陳家');
    expect(foreign.length).toBeGreaterThan(0);
    for (const r of foreign) expect(r.documentStates).toEqual([]);
  });
});


// 租期篩選（#954，規格 #994）。重疊的各種情形在 src/lib/list-workspace/date-range.test.ts；這裡驗案件列表的設定。
describe('租期篩選', () => {
  const [template] = rowsOf('d.admin@example.com');
  const config = caseListConfig([template], 'd.admin@example.com');
  const termRule = (value: unknown): ListRule => ({ path: ['term'], operator: 'overlaps', value });
  const idsOf = (rows: CaseListRow[], filters: ListRule[]) =>
    buildListView(config, rows, { ...defaultViewState(config), filters }).sections.flatMap((s) => s.rows.map((r) => r.id)).sort();
  const mk = (id: string, termStart: string | null, termEnd: string | null, over: Partial<CaseListRow> = {}): CaseListRow => ({ ...template, id, termStart, termEnd, ...over });

  it('篩選欄位「租期」是日期區間', () => {
    expect(config.filters.find((f) => f.id === 'term')).toMatchObject({ kind: 'date-range', label: '租期' });
  });
  it('用案件的起日與迄日：重疊的列出，沒有起日的不列入，不定期從起日起算', () => {
    const rows = [mk('in', '2026-12-05', '2026-12-20'), mk('before', '2026-01-01', '2026-11-30'), mk('open', '2026-12-31', null), mk('none', null, null)];
    expect(idsOf(rows, [termRule(['2026-12-01', '2026-12-31'])])).toEqual(['in', 'open']);
    expect(idsOf(rows, [termRule(['2026-12-01', '2026-12-30'])])).toEqual(['in']);
  });
  it('與文件狀態合用是「且」', () => {
    const rows = [mk('a', '2026-12-05', '2026-12-20', { documentStates: ['signing'] }), mk('b', '2026-12-05', '2026-12-20', { documentStates: ['draft'] }), mk('c', '2025-01-01', '2025-12-31', { documentStates: ['signing'] })];
    const doc: ListRule = { path: ['documentState'], operator: 'is_any_of', value: ['signing'] };
    expect(idsOf(rows, [doc, termRule(['2026-12-01', '2026-12-31'])])).toEqual(['a']);
  });
  it('條件未完成時不篩掉資料', () => {
    const rows = [mk('a', '2026-12-05', '2026-12-20'), mk('b', null, null)];
    expect(idsOf(rows, [termRule(['2026-12-01', undefined])])).toEqual(['a', 'b']);
    expect(idsOf(rows, [termRule(['2026-12-31', '2026-12-01'])])).toEqual(['a', 'b']);
  });
});
