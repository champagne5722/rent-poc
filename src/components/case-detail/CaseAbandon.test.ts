// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailAbandon } from '@/lib/case-detail/view';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseAbandon, { AbandonConfirmBody, abandonConfirmReady } from './CaseAbandon';

// 概況最後的「放棄案件」（#1049）：三種情況的說明與按鈕、確認視窗的內容、確認的條件。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面；確認視窗的內容拆成 AbandonConfirmBody 單獨檢查。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const render = (view: CaseDetailAbandon) => renderToStaticMarkup(createElement(CaseAbandon, { caseId: 'C1', view }));
const body = (view: CaseDetailAbandon, over: Partial<Parameters<typeof AbandonConfirmBody>[0]> = {}) =>
  renderToStaticMarkup(createElement(AbandonConfirmBody, { view, agreed: false, reason: '', onAgreed: () => undefined, onReason: () => undefined, error: null, ...over }));
const button = (html: string) => html.match(/<button[^>]*>放棄案件<\/button>/)?.[0] ?? '';

describe('草稿與簽署中沒有文件在簽', () => {
  for (const view of [{ mode: 'abandon', draft: true }, { mode: 'abandon', draft: false }] as const) {
    it(`${view.draft ? '草稿' : '簽署中'}：有「放棄案件」按鈕，是 danger 樣式，不是 primary`, () => {
      const html = render(view);
      expect(button(html)).toContain('data-variant="destructive"');
      expect(button(html)).not.toContain('data-variant="default"');
      expect(html).not.toMatch(/data-variant="default"/);
      expect(button(html)).not.toContain('disabled=""');
    });

    it(`${view.draft ? '草稿' : '簽署中'}：說明直接寫在頁面上，包含「放棄案件不終止合約」，不只放在確認視窗`, () => {
      const t = text(render(view));
      expect(t).toContain(CASE_ABANDON_TEXT.notTerminate);
      expect(CASE_ABANDON_TEXT.notTerminate).toBe('放棄案件不終止合約，也不刪除案件底下的合約。');
    });
  }

  it('確認視窗在按下之前不出現', () => {
    expect(render({ mode: 'abandon', draft: true })).not.toContain('role="alertdialog"');
  });

  it('確認視窗寫明：案件變成唯讀、不能復原、放棄案件不終止合約也不刪除合約；沒有填寫欄位', () => {
    const html = body({ mode: 'abandon', draft: true });
    const t = text(html);
    // 唯讀與不能復原寫在視窗的說明（AlertDialogDescription），合約的影響寫在視窗內容
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('變成唯讀');
    expect(CASE_ABANDON_TEXT.confirmBody).toContain('不能復原');
    expect(readRepoFile('src/components/case-detail/CaseAbandon.tsx')).toMatch(/AlertDialogDescription>\{CASE_ABANDON_TEXT\.confirmBody\}/);
    expect(t).toContain(CASE_ABANDON_TEXT.notTerminate);
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('role="checkbox"');
  });
});

describe('還有文件在簽', () => {
  const html = render({ mode: 'withdraw_first' });

  it('提示必須先撤回送簽，原因直接寫在按鈕旁', () => {
    const t = text(html);
    expect(t).toContain('還有文件在簽署中');
    expect(t).toContain('先撤回送簽');
  });

  it('按鈕停用並用 aria-describedby 指向原因，不能按；沒有確認視窗', () => {
    expect(button(html)).toContain('disabled=""');
    expect(button(html)).toMatch(/aria-describedby="[^"]+"/);
    const id = button(html).match(/aria-describedby="([^"]+)"/)![1];
    expect(html).toContain(`id="${id}"`);
    expect(html).not.toContain('role="alertdialog"');
  });

  it('按鈕仍是 danger 樣式', () => {
    expect(button(html)).toContain('data-variant="destructive"');
  });
});

describe('合約已簽完，另一份必要文件沒有完成', () => {
  const view = { mode: 'abandon_completed' } as const;

  it('頁面先寫法律效果：契約仍然有效，放棄案件不終止合約', () => {
    const t = text(render(view));
    expect(t).toContain('契約已由雙方簽署完成');
    expect(t).toContain(CASE_ABANDON_TEXT.notTerminate);
  });

  it('確認視窗要勾選雙方已同意終止合約，並填原因（有標籤、必填、字數上限）', () => {
    const html = body(view);
    expect(text(html)).toContain('雙方已同意終止這份契約');
    expect(html).toMatch(/role="checkbox"/);
    expect(html).toMatch(/<textarea[^>]*maxLength="200"/);
    expect(html).toMatch(/<label[^>]*for="([^"]+)"[^>]*>放棄的原因（必填）<\/label>/);
    expect(html).toMatch(/aria-required="true"/);
  });

  it('沒勾選或沒填原因時不能確認；兩項都有才能', () => {
    expect(abandonConfirmReady(view, { agreed: false, reason: '屋主不同意' })).toBe(false);
    expect(abandonConfirmReady(view, { agreed: true, reason: '   ' })).toBe(false);
    expect(abandonConfirmReady(view, { agreed: true, reason: '屋主不同意' })).toBe(true);
  });

  it('其他情況不需要勾選與原因，直接能確認', () => {
    expect(abandonConfirmReady({ mode: 'abandon', draft: true }, { agreed: false, reason: '' })).toBe(true);
    expect(abandonConfirmReady({ mode: 'withdraw_first' }, { agreed: true, reason: 'x' })).toBe(false);
  });

  it('失敗時原因顯示在視窗裡，role 是 alert', () => {
    const html = body(view, { error: '契約已由雙方簽署完成。請先和對方談妥終止這份契約，再確認並填寫原因。' });
    expect(html).toMatch(/role="alert"[^>]*>[^<]*談妥終止/);
  });
});

describe('元件的來源', () => {
  const source = readRepoFile('src/components/case-detail/CaseAbandon.tsx');
  it('只用 reui 與 shadcn 的元件，不用 antd', () => {
    expect(source).not.toMatch(/from 'antd'|@ant-design/);
    expect(source).toMatch(/reui\/ui\/alert-dialog/);
  });
  it('送出沿用既有的 postAbandon，不另寫一套', () => {
    expect(source).toMatch(/postAbandon/);
    expect(source).toMatch(/case-abandon-api/);
  });
});
