// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailMandateEnd } from '@/lib/case-detail/mandate-end';
import { MANDATE_END_NEXT_TEXT } from '@/lib/labels/mandate-end-labels';
import { TERMINATE_REASON_PRIVACY_HINT } from '@/lib/mandate-terminate-rules';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseMandateEnd, { MandateTerminateConfirmBody, terminateConfirmReady } from './CaseMandateEnd';

// 概況的「終止委託」與已結束說明（#1044）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const view = (over: Partial<CaseDetailMandateEnd> = {}): CaseDetailMandateEnd => ({ phase: 'active', caseName: '委託租賃', delists: true, canTerminate: true, ...over });
const render = (v: CaseDetailMandateEnd) => renderToStaticMarkup(createElement(CaseMandateEnd, { caseId: 'C1', view: v }));
const trigger = (html: string) => html.match(/<button[^>]*>終止委託<\/button>/)?.[0] ?? '';

describe('生效中', () => {
  it('有「終止委託」按鈕，是 danger 樣式，不是 primary', () => {
    const html = render(view());
    expect(trigger(html)).toContain('text-destructive');
    expect(html).not.toContain('data-variant="default"');
  });
  it('委託租賃的說明寫明刊登會下架；委託管理不寫', () => {
    expect(text(render(view()))).toContain(MANDATE_END_NEXT_TEXT.activeDelist);
    expect(text(render(view({ caseName: '委託管理', delists: false })))).not.toContain('刊登');
  });
  it('確認視窗在按下之前不出現', () => {
    expect(render(view())).not.toContain('role="alertdialog"');
  });
  it('沒有權限：整區不出現', () => {
    expect(render(view({ canTerminate: false }))).toBe('');
  });
});

describe('確認視窗的內容', () => {
  const body = (reason: string, error: string | null = null) =>
    renderToStaticMarkup(createElement(MandateTerminateConfirmBody, { reason, onReason: () => undefined, error }));
  it('有必填的原因欄、隱私提示與字數', () => {
    const html = body('');
    expect(html).toContain('<textarea');
    expect(html).toContain('aria-required="true"');
    expect(text(html)).toContain(TERMINATE_REASON_PRIVACY_HINT);
    expect(text(html)).toContain('0 / 200 字');
  });
  it('錯誤用 role=alert 顯示', () => {
    expect(body('x', '終止失敗')).toContain('role="alert"');
  });
  it('說明寫明後果：立刻生效、不能復原；委託租賃寫刊登下架', () => {
    expect(MANDATE_END_NEXT_TEXT.confirmBody(true)).toContain('立刻生效');
    expect(MANDATE_END_NEXT_TEXT.confirmBody(true)).toContain('不能復原');
    expect(MANDATE_END_NEXT_TEXT.confirmBody(true)).toContain('刊登會立刻下架');
    expect(MANDATE_END_NEXT_TEXT.confirmBody(false)).not.toContain('刊登');
    expect(readRepoFile('src/components/case-detail/CaseMandateEnd.tsx')).toMatch(/AlertDialogDescription[^>]*>\{MANDATE_END_NEXT_TEXT\.confirmBody/);
  });
});

describe('terminateConfirmReady', () => {
  it('原因必填：空白不行，1 到 200 字可以，201 字不行', () => {
    expect(terminateConfirmReady('')).toBe(false);
    expect(terminateConfirmReady('   ')).toBe(false);
    expect(terminateConfirmReady('不再合作')).toBe(true);
    expect(terminateConfirmReady('字'.repeat(200))).toBe(true);
    expect(terminateConfirmReady('字'.repeat(201))).toBe(false);
  });
});

describe('已結束', () => {
  it('已到期：寫已到期，委託租賃寫刊登已下架，沒有終止按鈕', () => {
    const html = render(view({ phase: 'expired', canTerminate: false }));
    const t = text(html);
    expect(t).toContain(MANDATE_END_NEXT_TEXT.expired);
    expect(t).toContain(MANDATE_END_NEXT_TEXT.endedDelist);
    expect(html).not.toContain('<button');
  });
  it('已終止：寫已終止，沒有終止按鈕', () => {
    const html = render(view({ phase: 'terminated', canTerminate: false, caseName: '委託管理', delists: false }));
    expect(text(html)).toContain(MANDATE_END_NEXT_TEXT.terminated);
    expect(text(html)).not.toContain('刊登');
    expect(html).not.toContain('<button');
  });
});
