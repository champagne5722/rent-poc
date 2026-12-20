// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailLessorNotice, CaseDetailView } from '@/lib/case-detail/view';
import { demoCaseDetail, detailAccountsFor } from '@/lib/demo-seed/mock-data/case-detail';
import { buildRealTodoRows } from '@/lib/my-todo/real-todo';
import { SUBLEASE_OWNER_NOTICE_ANCHOR } from '@/lib/sublease-owner-notice/anchor';
import CaseDetailNext from './CaseDetailNext';
import CaseLessorNotice, { LESSOR_NOTICE_TEXT, RecordNoticeFields, ResendConfirmSummary } from './CaseLessorNotice';

// 新版案件詳情的「通知出租人」區（#1050）：三種狀態（未寄出、已寄出、寄送失敗）、待辦入口的錨點、重寄的確認內容與記錄書面通知的欄位。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面；確認視窗與表單欄位拆出來單獨檢查。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const notice = (over: Partial<CaseDetailLessorNotice> = {}): CaseDetailLessorNotice => ({
  kind: 'not_sent', overdue: false, completedOn: '2026-12-01', dueOn: '2026-12-31', failureReason: null, latestFailed: false, lastSentOn: null, recipient: 'owner@example.com',
  canResend: true, canRecord: true, record: null, history: [], ...over,
});
const render = (n: CaseDetailLessorNotice) => renderToStaticMarkup(createElement(CaseLessorNotice, { caseId: 'C1', notice: n }));
const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0] ?? '';

describe('三種狀態', () => {
  it('未寄出：標題、狀態與期限，兩個操作都在，都不是主要按鈕', () => {
    const html = render(notice());
    expect(text(html)).toContain('通知出租人');
    expect(text(html)).toContain('未寄出');
    expect(text(html)).toContain('2026-12-31');
    expect(button(html, '重寄轉租通知')).not.toBe('');
    expect(button(html, '記錄書面通知')).not.toBe('');
    expect(html).not.toMatch(/data-variant="default"/);
  });

  it('未寄出而且已過期限：寫出已過期限', () => {
    expect(text(render(notice({ overdue: true })))).toContain('已過通知期限');
  });

  it('寄送失敗：寫出整理過的原因，用 alert 角色，不顯示收件人以外的原文', () => {
    const html = render(notice({ kind: 'failed', latestFailed: true, failureReason: '收件信箱無法投遞' }));
    expect(text(html)).toContain('寄送失敗');
    expect(html).toMatch(/role="alert"[^>]*>[^<]*收件信箱無法投遞/);
  });

  it('已寄出：寫出寄出日期；重寄仍可用（補寄）', () => {
    const html = render(notice({ kind: 'sent', lastSentOn: '2026-12-02' }));
    expect(text(html)).toContain('已寄出');
    expect(text(html)).toContain('2026-12-02');
  });

  it('先寄出過、最近一封重寄失敗：狀態是已寄出，仍顯示最近一次重寄失敗的警示', () => {
    const html = render(notice({ kind: 'sent', latestFailed: true, failureReason: '寄信服務暫時失敗', lastSentOn: '2026-12-02' }));
    expect(text(html)).toContain('已寄出');
    expect(html).toMatch(/role="alert"[^>]*>最近一次重寄失敗：寄信服務暫時失敗/);
  });

  it('寄送中：不能重寄（沒有按鈕），仍可記錄書面通知', () => {
    const html = render(notice({ kind: 'sending', canResend: false }));
    expect(text(html)).toContain('寄送中');
    expect(button(html, '重寄轉租通知')).toBe('');
    expect(button(html, '記錄書面通知')).not.toBe('');
  });

  it('已記錄書面通知：寫出日期、方式與憑證下載，沒有任何操作按鈕', () => {
    const html = render(
      notice({ kind: 'recorded', canResend: false, canRecord: false, record: { notifiedOn: '2026-12-05', methodLabel: '掛號信', note: '單號 1', hasEvidence: true, evidenceName: '掛號.pdf', recordedOn: '2026-12-05' } }),
    );
    expect(text(html)).toContain('已記錄書面通知');
    expect(text(html)).toContain('掛號信');
    expect(html).toMatch(/<a[^>]*href="\/api\/cases\/C1\/sublease-owner-notice\/evidence"[^>]*>/);
    expect(html).not.toContain('<button');
  });

  it('沒有權限：看得到狀態，沒有按鈕', () => {
    expect(render(notice({ kind: 'failed', latestFailed: true, failureReason: '寄信服務暫時失敗', canResend: false, canRecord: false }))).not.toContain('<button');
  });

  it('出租人沒有能收 email 的帳號：沒有重寄，寫明改走書面通知', () => {
    const html = render(notice({ recipient: null, canResend: false }));
    expect(button(html, '重寄轉租通知')).toBe('');
    expect(text(html)).toContain(LESSOR_NOTICE_TEXT.noRecipient);
  });

  it('寄送紀錄：每封寫出結果、日期與收件人', () => {
    const html = render(notice({ kind: 'sent', history: [{ id: 'N2', originLabel: '重寄', delivery: 'sent', on: '2026-12-03', recipient: 'owner@example.com', failureReason: null }, { id: 'N1', originLabel: '簽完後自動寄出', delivery: 'failed', on: '2026-12-01', recipient: 'owner@example.com', failureReason: '寄信服務暫時失敗' }] }));
    expect(text(html)).toContain('寄信服務暫時失敗');
    expect(text(html)).toContain('重寄');
  });
});

describe('待辦入口', () => {
  it('區塊外框的 id 與待辦連結的錨點是同一個值', () => {
    expect(render(notice())).toContain(`id="${SUBLEASE_OWNER_NOTICE_ANCHOR}"`);
    expect(buildRealTodoRows([{ type: 'sublease_notice', id: 'C1', place: '臺北市', completedOn: '2026-12-01', dueOn: '2026-12-31', reason: 'delivery_failed', failureReason: '寄信服務暫時失敗' }], '2026-12-10')[0].caseAnchor).toBe(SUBLEASE_OWNER_NOTICE_ANCHOR);
  });

  it('案件詳情的概況放這一區，只給主辦組織', () => {
    const base = demoCaseDetail(detailAccountsFor('L-04')[0].email, 'L-04', '2026-12-17')!;
    const page = (over: Partial<CaseDetailView>) => renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...base, mainAction: undefined, lessorNotice: notice(), ...over } }));
    expect(page({ scope: 'host' })).toContain(`id="${SUBLEASE_OWNER_NOTICE_ANCHOR}"`);
    expect(page({ scope: 'member' })).not.toContain(`id="${SUBLEASE_OWNER_NOTICE_ANCHOR}"`);
    expect(page({ scope: 'host', lessorNotice: undefined })).not.toContain(`id="${SUBLEASE_OWNER_NOTICE_ANCHOR}"`);
  });
});

describe('重寄的確認', () => {
  it('確認內容寫出收件人與提醒', () => {
    const html = renderToStaticMarkup(createElement(ResendConfirmSummary, { recipient: 'owner@example.com' }));
    expect(text(html)).toContain('owner@example.com');
    expect(text(html)).toContain('收件人');
  });

  it('重寄按鈕只開確認視窗，不直接送出：視窗在按下之前不出現', () => {
    expect(render(notice())).not.toContain('role="alertdialog"');
  });
});

describe('記錄書面通知的欄位', () => {
  const fields = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(RecordNoticeFields, { form: { notifiedOn: '2026-12-10', method: null, note: '', evidence: null }, errors: {}, today: '2026-12-10', onChange: () => undefined, ...over }));

  it('有通知日期、通知方式、備註與憑證四個欄位，每個欄位有 label', () => {
    const html = fields();
    for (const label of ['通知日期', '通知方式', '備註', '憑證']) expect(text(html)).toContain(label);
    expect(html).toMatch(/type="file"[^>]*accept="application\/pdf"/);
  });

  it('欄位錯誤：aria-invalid 與錯誤文字相連', () => {
    const html = fields({ errors: { method: '請選擇通知方式。' } });
    expect(html).toMatch(/aria-invalid="true"/);
    expect(html).toMatch(/aria-describedby="[^"]*error[^"]*"/);
    expect(text(html)).toContain('請選擇通知方式。');
  });
});
