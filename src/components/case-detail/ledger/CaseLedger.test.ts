// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { casePanes } from '../case-panes';
import { LedgerBody, type LedgerBodyProps, type LedgerLoad, type LedgerSetup } from './CaseLedger';
import { signingLease } from '../test-fixtures';

// 新版案件詳情「帳務」頁籤（#1042，規格 #1028 R7）：畫什麼、誰能按什麼。網路呼叫的形狀在 ledger-api.test.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');

const period = (key: string, over: Record<string, unknown> = {}) => ({
  id: `P-${key}`, caseId: 'C1', periodKey: key, periodStart: `${key}-01`, periodEnd: `${key}-28`, dueDate: `${key}-05`, amount: 12000,
  status: 'unpaid', allocated: 0, outstanding: 12000, overdue: false, overdueAt: null, ...over,
});
const setup = (over: Partial<LedgerSetup> = {}): LedgerSetup =>
  ({
    canRecordPayment: true,
    depositLedger: { id: 'D1', caseId: 'C1', expectedAmount: 24000, status: 'open', createdAt: '2026-12-01T00:00:00Z' },
    depositBalance: 0,
    depositCollected: 0,
    prepaidBalance: 0,
    periods: [period('2026-12', { status: 'paid', allocated: 12000, outstanding: 0 }), period('2027-01', { overdue: true })],
    receipts: [],
    defaultAccounts: null,
    ...over,
  }) as unknown as LedgerSetup;
const ready = (s: LedgerSetup = setup()): LedgerLoad => ({ status: 'ready', setup: s });
const render = (over: Partial<LedgerBodyProps> & { load: LedgerLoad }) =>
  renderToStaticMarkup(createElement(LedgerBody, { caseId: 'C1', onReload: async () => undefined, ...over }));

describe('帳務區的狀態', () => {
  it('讀取中與讀不到：寫狀態，不畫操作', () => {
    expect(text(render({ load: { status: 'loading' } }))).toContain('正在讀取帳務');
    const html = render({ load: { status: 'unavailable' } });
    expect(text(html)).toContain('目前無法操作');
    expect(html).not.toContain('登錄收租');
  });
  it('重新載入失敗：仍顯示上一次的資料與錯誤', () => {
    const t = text(render({ load: { status: 'ready', setup: setup(), reloadError: '網路中斷' } }));
    expect(t).toContain('網路中斷');
    expect(t).toContain('2027-01');
  });
});

describe('應收期別與未收', () => {
  it('列出期別、金額、狀態；逾期顯示逾期；寫出未收合計', () => {
    const t = text(render({ load: ready() }));
    for (const s of ['2026-12', '2027-01', '已入帳', '逾期', '未收合計', '$12,000']) expect(t).toContain(s);
  });
  it('已取消的期別不計入未收', () => {
    const s = setup({ periods: [period('2027-02', { status: 'cancelled', outstanding: 0 })] as never });
    const t = text(render({ load: ready(s) }));
    expect(t).toContain('已取消');
    expect(t).toContain('目前沒有未收');
  });
  it('合約還沒全員簽完：沒有台帳，說明原因，沒有登錄收租', () => {
    const html = render({ load: ready(setup({ depositLedger: null, periods: [] })) });
    expect(text(html)).toContain('合約全員簽署完成後');
    expect(html).not.toContain('<button');
  });
  it('預收租金有值時顯示', () => {
    expect(text(render({ load: ready(setup({ prepaidBalance: 3000 })) }))).toContain('預收租金');
  });
});

describe('登錄收租只給有入帳權限的人（R7）', () => {
  it('有權限：有登錄收租按鈕', () => {
    expect(render({ load: ready() })).toMatch(/<button[^>]*>登錄收租<\/button>/);
  });
  it('案件已結束：說明這筆錢要記到哪裡，有續約案件時給連結，不說是沒有權限', () => {
    const ended = (renewalCaseId: string | null) => render({ load: ready(setup({ canRecordPayment: false, caseEnded: { message: '這件案件已結束，不能再登錄入帳。', renewalCaseId } })) });
    expect(text(ended('C2'))).toContain('這件案件已結束，不能再登錄入帳。');
    expect(ended('C2')).toMatch(/<a[^>]*href="\/cases\/C2"[^>]*>前往續約案件<\/a>/);
    expect(ended(null)).not.toContain('前往續約案件');
    expect(ended('C2') + ended(null)).not.toContain('你沒有登錄收租的權限');
  });
  it('沒有權限：唯讀，沒有任何按鈕，寫明只能查看', () => {
    const html = render({ load: ready(setup({ canRecordPayment: false })) });
    expect(html).not.toContain('<button');
    expect(text(html)).toContain('只能查看');
  });
});

describe('入帳紀錄', () => {
  it('沒有紀錄：空狀態；有紀錄：列出金額、帳戶、備註標記', () => {
    expect(text(render({ load: ready() }))).toContain('還沒有入帳紀錄');
    const r = { id: 'R1', purpose: 'rent', amount: 12000, valueDate: '2026-12-05', source: 'manual', isCash: false, accountName: '玉山帳戶', recordedByName: '王經理', recordedAt: '2026-12-05T03:00:00Z', reversed: true, holderAcknowledged: false, evidenceReuseOf: null, hasEvidence: true };
    const t = text(render({ load: ready(setup({ receipts: [r] as never })) }));
    for (const s of ['2026-12-05', '玉山帳戶', '使用者登錄', '已沖銷', '已附證明檔']) expect(t).toContain(s);
  });
});

describe('接進頁籤', () => {
  const base = signingLease();
  const view = (over: Partial<CaseDetailView>): CaseDetailView => ({ ...base, scope: 'host', ...over });
  it('租賃類、生效中：帳務頁籤有內容', () => {
    const html = renderToStaticMarkup(createElement('div', null, casePanes(view({ kind: 'lease', state: 'active' })).billing));
    expect(text(html)).toContain('正在讀取帳務');
  });
  it('委託管理、簽署中、別的組織的成員：沒有', () => {
    expect(casePanes(view({ kind: 'management', state: 'active' })).billing).toBeUndefined();
    expect(casePanes(view({ kind: 'lease', state: 'signing' })).billing).toBeUndefined();
    expect(casePanes(view({ kind: 'lease', state: 'active', scope: 'member' })).billing).toBeUndefined();
  });
});
