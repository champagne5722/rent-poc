// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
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
    expect(config.open.href?.(rows[0])).toBe(`/cases/${rows[0].id}?ui=next&account=d.admin%40example.com`);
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
    expect(config.open.href?.({ ...demo, source: 'demo' })).toBe(`/cases/${demo.id}?ui=next&account=d.admin%40example.com`);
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
