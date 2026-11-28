// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  OUTCOME_CHANGED_MESSAGE,
  OUTCOME_PREVIEW_VALUES,
  OWNERSHIP_CHANGE_CHECKBOX_LABEL,
  describeOutcome,
  type OutcomePreviewView,
} from '@/lib/ownership/outcome-display';
import { OUTCOME_CONFIRM_ERROR_ID, OUTCOME_CONFIRM_OK_TEXT, OutcomeConfirmBody, OutcomeConfirmFooter } from './OutcomeConfirm';

// 審核台判定前的確認步驟（MIL-225 畫面段 U1）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字、核取方塊與錯誤。
// 彈出視窗（antd Modal）在伺服器端不輸出，所以測內容元件與按鈕列。焦點移動沒有 DOM 測試環境。409 之後的流程在 decision-flow.test.ts。

function render(preview: OutcomePreviewView, extra: { checked?: boolean; notice?: string | null; error?: string | null } = {}): string {
  return renderToStaticMarkup(
    createElement(OutcomeConfirmBody, { preview, checked: extra.checked ?? false, onCheckedChange: () => undefined, notice: extra.notice, error: extra.error }),
  );
}

describe('OutcomeConfirmBody：六種結果的文字', () => {
  it('每一種結果顯示標題與每一句說明', () => {
    for (const outcome of OUTCOME_PREVIEW_VALUES) {
      const view: OutcomePreviewView = { outcome, lapsingOrgCount: 2, activeCaseCount: 5 };
      const html = render(view);
      const { title, lines } = describeOutcome(view);
      expect(html).toContain(title);
      for (const line of lines) expect(html).toContain(line);
    }
  });

  it('establish 與 join 的重點句', () => {
    expect(render({ outcome: 'establish' })).toContain('申請人會收到站內通知。');
    const join = render({ outcome: 'join' });
    expect(join).toContain('申請人加入為共有人');
    expect(join).toContain('其他共有人不會收到通知。');
  });

  it('conflict、failed、held 的重點句', () => {
    expect(render({ outcome: 'conflict' })).toContain('申請人看不到任何變化。');
    expect(render({ outcome: 'failed' })).toContain('申請會標為核對沒通過。');
    expect(render({ outcome: 'held' })).toContain('這個項目已有未決的個案，不能在這裡判定。');
  });
});

describe('OutcomeConfirmBody：所有權變更', () => {
  const change: OutcomePreviewView = { outcome: 'ownership_change', lapsingOrgCount: 2, activeCaseCount: 5 };

  it('有數字時寫出失效的組織數與進行中的案件數，並說明通知與既有案件', () => {
    const html = render(change);
    expect(html).toContain('將使 2 個組織的所有權失效，這些組織有 5 個進行中的案件。');
    expect(html).toContain('失效的組織會收到通知。');
    expect(html).toContain('這些組織既有的案件與合約不會自動取消。');
  });

  it('兩個數字不存在時，不出現數字也不出錯', () => {
    const html = render({ outcome: 'ownership_change' });
    expect(html).toContain('將使其他組織的所有權失效。');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('NaN');
    expect(html).toContain(OWNERSHIP_CHANGE_CHECKBOX_LABEL);
  });

  it('有必須勾選的核取方塊，沒勾與勾了各自反映在標記上', () => {
    const unchecked = render(change, { checked: false });
    expect(unchecked).toContain(OWNERSHIP_CHANGE_CHECKBOX_LABEL);
    expect(unchecked).toContain('type="checkbox"');
    expect(unchecked).not.toContain('checked=""');
    expect(render(change, { checked: true })).toContain('checked=""');
  });

  it('核取方塊只出現在所有權變更', () => {
    for (const outcome of OUTCOME_PREVIEW_VALUES.filter((o) => o !== 'ownership_change')) {
      const html = render({ outcome });
      expect(html).not.toContain('type="checkbox"');
      expect(html).not.toContain(OWNERSHIP_CHANGE_CHECKBOX_LABEL);
    }
  });
});

describe('OutcomeConfirmBody：提示與錯誤', () => {
  it('409 之後重新預覽，顯示「結果已改變，請重新確認」', () => {
    expect(render({ outcome: 'ownership_change' }, { notice: OUTCOME_CHANGED_MESSAGE })).toContain('結果已改變，請重新確認');
    expect(render({ outcome: 'establish' })).not.toContain('結果已改變');
  });

  it('錯誤有固定的 id，確認按鈕用 aria-describedby 指向它', () => {
    const html = render({ outcome: 'establish' }, { error: '網路發生問題。請檢查連線後再送出一次。' });
    expect(html).toContain(`id="${OUTCOME_CONFIRM_ERROR_ID}"`);
    expect(html).toContain('role="alert"');
    expect(html).toContain('網路發生問題');
  });

  it('沒有錯誤時不輸出錯誤元素', () => {
    expect(render({ outcome: 'establish' })).not.toContain(OUTCOME_CONFIRM_ERROR_ID);
  });

  it('不顯示任何組織的名稱或 ID', () => {
    const html = render({ outcome: 'ownership_change', lapsingOrgCount: 3, activeCaseCount: 1 });
    expect(html).not.toMatch(/01[0-9A-Z]{24}/);
  });
});

function renderFooter(preview: OutcomePreviewView, extra: { checked?: boolean; busy?: boolean; error?: string | null } = {}): string {
  return renderToStaticMarkup(
    createElement(OutcomeConfirmFooter, { preview, checked: extra.checked ?? false, busy: extra.busy ?? false, error: extra.error, onConfirm: () => undefined, onCancel: () => undefined }),
  );
}

/** 取出確認按鈕的開頭標籤。 */
const okButton = (html: string): string => html.slice(html.lastIndexOf('<button'));

describe('OutcomeConfirmFooter', () => {
  it('所有權變更沒勾核取方塊時，確認按鈕不能按', () => {
    expect(okButton(renderFooter({ outcome: 'ownership_change' }, { checked: false }))).toMatch(/^<button[^>]*disabled/);
  });

  it('所有權變更勾了核取方塊，確認按鈕能按', () => {
    const html = renderFooter({ outcome: 'ownership_change' }, { checked: true });
    expect(html).toContain(OUTCOME_CONFIRM_OK_TEXT);
    expect(okButton(html)).not.toMatch(/^<button[^>]*disabled/);
  });

  it('其他結果不必勾選，確認按鈕能按', () => {
    for (const outcome of ['establish', 'join', 'conflict', 'failed'] as const) {
      const html = renderFooter({ outcome });
      expect(html).toContain(OUTCOME_CONFIRM_OK_TEXT);
      expect(okButton(html)).not.toMatch(/^<button[^>]*disabled/);
    }
  });

  it('held 只有關閉，沒有確認按鈕', () => {
    const html = renderFooter({ outcome: 'held' });
    // antd 在兩個中文字的按鈕文字中間插入空白
    expect(html).toMatch(/關\s?閉/);
    expect(html).not.toContain(OUTCOME_CONFIRM_OK_TEXT);
    expect(html).not.toMatch(/取\s?消/);
  });

  it('有錯誤時，確認按鈕用 aria-describedby 指向錯誤', () => {
    expect(renderFooter({ outcome: 'establish' }, { error: '判定失敗。請稍後再送出一次。' })).toContain(`aria-describedby="${OUTCOME_CONFIRM_ERROR_ID}"`);
    expect(renderFooter({ outcome: 'establish' })).not.toContain('aria-describedby');
  });
});
