// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { MANDATE_TERMINATE_TEXT, RELEASE_ACTION_LABEL } from '@/lib/labels/mandate-end-labels';
import { TERMINATE_CONSEQUENCE_NOTICE, TERMINATE_REASON_MAX_LENGTH, TERMINATE_REASON_PRIVACY_HINT } from '@/lib/mandate-terminate-rules';
import { MandateTerminatePanelBody, type TerminateSubmit } from './MandateTerminatePanel';

// 案件詳情的「終止委託」區段（MIL-245 畫面段）：表單、隱私提示、確認視窗的後果文字、失敗文字。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。ConfirmButton 換成會把屬性寫成 data 屬性的替身，才看得到確認視窗的文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

vi.mock('../inspection/ConfirmButton', () => ({
  default: (props: { label: string; title: string; body: string; okText: string; cancelText: string; danger?: boolean; loading: boolean; error?: string | null; onBeforeOpen?: () => boolean }) =>
    createElement(
      'button',
      {
        type: 'button',
        'data-confirm': 'true',
        'data-title': props.title,
        'data-body': props.body,
        'data-ok': props.okText,
        'data-cancel': props.cancelText,
        'data-danger': String(props.danger === true),
        'data-loading': String(props.loading),
        'data-error': props.error ?? '',
        'data-guarded': String(typeof props.onBeforeOpen === 'function'),
      },
      props.label,
    ),
}));

const idle: TerminateSubmit = { busy: false, failure: null, onSubmit: async () => true };

function render(patch: Partial<TerminateSubmit> = {}): string {
  return renderToStaticMarkup(createElement(AntApp, null, createElement(MandateTerminatePanelBody, { submit: { ...idle, ...patch } })));
}

// renderToStaticMarkup 把 `"` 與 `&` 轉成實體，比對前先還原
const decode = (html: string) => html.replace(/&quot;/g, '"').replace(/&amp;/g, '&');

describe('終止委託區段', () => {
  const html = decode(render());

  it('有標題、說明與一個必填的原因欄位', () => {
    expect(html).toContain(MANDATE_TERMINATE_TEXT.title);
    expect(html).toContain(MANDATE_TERMINATE_TEXT.intro);
    expect(html).toContain(MANDATE_TERMINATE_TEXT.reasonLabel);
    expect(html).toContain('name="reason"');
    expect(html.match(/<textarea/g)).toHaveLength(1);
  });

  it('原因欄有 label 關聯，提示與字數計數都在', () => {
    expect(html).toMatch(/<label for="([^"]+)-reason"/);
    expect(html).toContain(MANDATE_TERMINATE_TEXT.reasonCounter(0, TERMINATE_REASON_MAX_LENGTH));
    expect(html).toContain('aria-describedby=');
  });

  it('隱私提示：寫明原因寫入後無法刪除，不要填個人資料（規則檔的常數）', () => {
    expect(html).toContain(TERMINATE_REASON_PRIVACY_HINT);
    expect(html).toContain('請不要填姓名、電話、地址或證號等個人資料');
  });

  it('欄位錯誤在互動之前不顯示', () => {
    expect(html).not.toContain('請填寫終止原因');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it('確認視窗寫明後果：立刻生效、業者不能再代操作、底下租賃案件由屋主結束或續約', () => {
    const body = html.match(/data-body="([^"]*)"/)?.[1] ?? '';
    expect(body).toContain(TERMINATE_CONSEQUENCE_NOTICE);
    expect(body).toContain('終止立刻生效');
    expect(body).toContain('業者不能再代屋主操作');
    expect(body).toContain(`按「${RELEASE_ACTION_LABEL}」`);
    expect(body).toContain('續約');
    expect(body).toContain('不能復原');
  });

  it('確認鈕是警示色，開視窗前先檢查欄位（原因必填）', () => {
    expect(html).toContain('data-danger="true"');
    expect(html).toContain('data-guarded="true"');
    expect(html).toContain(`data-title="${MANDATE_TERMINATE_TEXT.confirmTitle}"`);
    expect(html).toContain(`data-ok="${MANDATE_TERMINATE_TEXT.confirmOk}"`);
    expect(html).toContain(`data-cancel="${MANDATE_TERMINATE_TEXT.confirmCancel}"`);
  });

  it('不列出底下的租賃案件，也不判斷事由', () => {
    expect(html).not.toContain('租賃案件清單');
    expect(html).toContain('平台只記錄終止，不判斷終止的事由');
  });

  it('沒有 inline style', () => {
    expect(html).not.toContain(' style="');
  });
});

describe('終止失敗', () => {
  it('固定文字傳給確認視窗，頁面上不重複顯示，原因欄仍在（輸入不清空）', () => {
    const html = render({ failure: '案件不在生效中，不能終止。請重新整理頁面確認案件狀態。' });
    expect(html).toContain('data-error="案件不在生效中，不能終止。請重新整理頁面確認案件狀態。"');
    expect(html).toContain('name="reason"');
    expect(html).not.toContain('role="alert"');
  });

  it('處理中：確認鈕是載入狀態', () => {
    expect(render({ busy: true })).toContain('data-loading="true"');
  });
});
