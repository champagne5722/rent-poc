// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { AbandonView } from '@/lib/case-abandon-view';
import { CASE_ABANDON_TEXT } from '@/lib/labels/case-abandon-labels';
import { CaseAbandonPanelBody, type AbandonSubmit } from './CaseAbandonPanel';

// 案件詳情的「放棄案件」區段（MIL-253）：草稿的說明、按鈕、確認視窗的後果文字，簽署中的順序說明，失敗文字。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。ConfirmButton 換成會把屬性寫成 data 屬性的替身。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

vi.mock('../inspection/ConfirmButton', () => ({
  default: (props: { label: string; title: string; body: string; okText: string; cancelText: string; danger?: boolean; disabled?: boolean; loading: boolean; error?: string | null }) =>
    createElement(
      'button',
      {
        type: 'button',
        'data-confirm': 'true',
        'data-title': props.title,
        'data-body': props.body,
        'data-ok': props.okText,
        'data-danger': String(props.danger === true),
        'data-loading': String(props.loading),
        'data-disabled': String(props.disabled === true),
        'data-error': props.error ?? '',
      },
      props.label,
    ),
}));

const idle: AbandonSubmit = { busy: false, failure: null, onSubmit: async () => true };

function render(view: NonNullable<AbandonView>, patch: Partial<AbandonSubmit> = {}): string {
  return renderToStaticMarkup(createElement(AntApp, null, createElement(CaseAbandonPanelBody, { view, submit: { ...idle, ...patch } })));
}

describe('草稿', () => {
  const html = render({ mode: 'abandon', draft: true });

  it('說明：案件還在草稿、放棄後不再進行、合約不會刪除', () => {
    expect(html).toContain('這個案件還在草稿。放棄後，案件不再進行。');
    expect(html).toContain('案件下的合約不會刪除，仍然能查看。');
  });

  it('有「放棄案件」按鈕，確認視窗用警示色', () => {
    expect(html).toContain('data-confirm="true"');
    expect(html).toContain('>放棄案件</button>');
    expect(html).toContain('data-danger="true"');
    expect(html).toContain(`data-ok="${CASE_ABANDON_TEXT.confirmOk}"`);
  });

  it('確認視窗寫明：放棄後案件唯讀、不能復原、合約不會刪除、從物件建立新的案件', () => {
    const body = html.match(/data-body="([^"]*)"/)?.[1] ?? '';
    expect(body).toContain('放棄後案件變成唯讀，不能復原');
    expect(body).toContain('案件下的合約不會刪除');
    expect(body).toContain('從物件建立新的案件');
  });

  it('送出中：按鈕是載入狀態', () => {
    expect(render({ mode: 'abandon', draft: true }, { busy: true })).toContain('data-loading="true"');
    expect(html).toContain('data-loading="false"');
  });

  it('失敗：固定文字傳給確認視窗，頁面上不重複顯示', () => {
    const failed = render({ mode: 'abandon', draft: true }, { failure: '放棄失敗，請稍後再試。' });
    expect(failed).toContain('data-error="放棄失敗，請稍後再試。"');
    expect(failed).not.toContain('role="alert"');
    expect(html).not.toContain('放棄失敗');
  });
});

describe('簽署中', () => {
  const html = render({ mode: 'withdraw_first' });

  it('說明順序：先撤回簽署中的文件，才能放棄', () => {
    expect(html).toContain('還有文件在簽署中，不能直接放棄案件。');
    expect(html).toContain('先撤回簽署中的文件，才能放棄。');
  });

  it('沒有按鈕', () => {
    expect(html).not.toContain('data-confirm');
    expect(html).not.toContain('<button');
  });
});

describe('契約已簽完，另一份必要文件沒有完成（#855）', () => {
  const html = render({ mode: 'abandon_completed' });

  it('說明契約仍然有效、平台不終止契約、已完成的文件會保留', () => {
    expect(html).toContain('契約已由雙方簽署完成，在雙方之間仍然有效。放棄案件不會終止契約。');
    expect(html).toContain('已完成的文件會保留');
  });

  it('沒有勾選同意與原因之前，按鈕不能按', () => {
    expect(html).toContain('雙方已同意終止這份契約');
    expect(html).toContain('放棄的原因</label>');
    expect(html).toContain('data-disabled="true"');
  });
});
