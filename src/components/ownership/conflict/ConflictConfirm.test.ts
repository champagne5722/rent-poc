// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CONFLICT_CONFIRM_CHECKBOX_LABEL,
  CONFLICT_CONFIRM_ERROR_ID,
  CONFLICT_CONFIRM_OK_TEXT,
  ConflictConfirmBody,
  ConflictConfirmFooter,
  confirmLines,
} from './ConflictConfirm';

// 後來的成立的第二道確認（MIL-225 畫面段二）。彈出視窗（antd Modal）在伺服器端不輸出，所以測內容元件與按鈕列。
// 焦點的移動沒有 DOM 測試環境：視窗的設定（焦點限制、不因點背景關閉、關閉後由呼叫端還焦點）與 U1 的 OutcomeConfirm 相同。

const counts = { lapsingOrgCount: 2, activeCaseCount: 5 };
const body = (extra: { checked?: boolean; notice?: string | null; error?: string | null } = {}) =>
  renderToStaticMarkup(createElement(ConflictConfirmBody, { counts, checked: extra.checked ?? false, onCheckedChange: () => undefined, notice: extra.notice, error: extra.error }));
const footer = (extra: { checked?: boolean; busy?: boolean; error?: string | null } = {}) =>
  renderToStaticMarkup(createElement(ConflictConfirmFooter, { checked: extra.checked ?? false, busy: extra.busy ?? false, error: extra.error, onConfirm: () => undefined, onCancel: () => undefined }));

describe('確認視窗的內容', () => {
  it('寫出失效的組織數與進行中的案件數，並說明通知與既有案件', () => {
    expect(confirmLines(counts)).toEqual([
      '將使 2 個組織的所有權失效，這些組織有 5 個進行中的案件。',
      '失效的組織會收到通知。',
      '這些組織既有的案件與合約不會自動取消。',
    ]);
    const html = body();
    for (const line of confirmLines(counts)) expect(html).toContain(line);
  });

  it('有一個必須勾選的核取方塊，沒勾與勾了反映在標記上', () => {
    expect(body()).toContain(CONFLICT_CONFIRM_CHECKBOX_LABEL);
    expect(body()).toContain('type="checkbox"');
    expect(body({ checked: false })).not.toContain('checked=""');
    expect(body({ checked: true })).toContain('checked=""');
  });

  it('預覽之後情況變了的提醒與失敗的錯誤文字', () => {
    expect(body({ notice: '結果已改變，請重新確認' })).toContain('結果已改變，請重新確認');
    const html = body({ error: '網路發生問題' });
    expect(html).toContain(`id="${CONFLICT_CONFIRM_ERROR_ID}"`);
    expect(html).toContain('role="alert"');
    expect(body()).not.toContain(CONFLICT_CONFIRM_ERROR_ID);
  });

  it('只顯示數量，不出現組織的名稱或 ID', () => {
    const html = body();
    expect(html).not.toContain('王家');
    expect(html).not.toContain('ORG');
  });
});

describe('確認視窗的按鈕列', () => {
  it('沒勾核取方塊時確認鈕停用，勾了才能按', () => {
    expect(footer({ checked: false })).toMatch(/<button[^>]*disabled=""[^>]*>[^]*確認送出決定/);
    expect(footer({ checked: true })).not.toMatch(/<button[^>]*disabled=""[^>]*>[^]*確認送出決定/);
    expect(footer()).toContain(CONFLICT_CONFIRM_OK_TEXT);
    expect(footer()).toContain('取 消');
  });

  it('送出中取消鈕停用，失敗時確認鈕引用錯誤文字', () => {
    expect(footer({ busy: true, checked: true })).toMatch(/<button[^>]*disabled=""[^>]*>[^]*取 消/);
    expect(footer({ checked: true, error: 'x' })).toContain(`aria-describedby="${CONFLICT_CONFIRM_ERROR_ID}"`);
    expect(footer({ checked: true })).not.toContain('aria-describedby');
  });
});
