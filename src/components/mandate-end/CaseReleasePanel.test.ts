// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { CASE_RELEASE_TEXT } from '@/lib/labels/mandate-end-labels';
import type { ReleaseView } from '@/lib/mandate-end-view';
import { CaseReleasePanelBody, type ReleaseSubmit } from './CaseReleasePanel';

// 案件詳情的「結束此案件」區段（MIL-246 畫面段）：屋主頁與主辦組織頁的說明、按鈕、確認視窗的後果文字、失敗文字。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。ConfirmButton 換成會把屬性寫成 data 屬性的替身。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

vi.mock('../inspection/ConfirmButton', () => ({
  default: (props: { label: string; title: string; body: string; okText: string; cancelText: string; danger?: boolean; loading: boolean; error?: string | null }) =>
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
        'data-error': props.error ?? '',
      },
      props.label,
    ),
}));

const idle: ReleaseSubmit = { busy: false, failure: null, onSubmit: async () => true };

function render(view: NonNullable<ReleaseView>, patch: Partial<ReleaseSubmit> = {}): string {
  return renderToStaticMarkup(createElement(AntApp, null, createElement(CaseReleasePanelBody, { view, submit: { ...idle, ...patch } })));
}

describe('包租案件的屋主頁（MIL-257）', () => {
  it('能結束：寫說明，有「結束此案件」按鈕，確認視窗內文是包租的版本', () => {
    const html = render({ mode: 'owner_master_lease', blocked: null });
    expect(html).toContain('包租合約的租期已經屆滿，這個物件也沒有進行中的轉租案件。你能在這裡記錄案件已經結束。');
    expect(html).toContain('>結束此案件</button>');
    const body = html.match(/data-body="([^"]*)"/)?.[1] ?? '';
    expect(body).toBe('結束後案件變成唯讀，不能復原。房屋的返還、款項與押金的交付在系統外處理。');
    expect(html).toContain('data-danger="true"');
    expect(html).not.toContain(CASE_RELEASE_TEXT.ownerLead);
    expect(html).not.toContain(CASE_RELEASE_TEXT.hostBadge);
  });

  it('租期未屆滿：只寫原因，沒有按鈕', () => {
    const html = render({ mode: 'owner_master_lease', blocked: 'term_not_ended' });
    expect(html).toContain('包租合約的租期還沒有屆滿。租期最後一天的隔天起才能結束案件。');
    expect(html).not.toContain('data-confirm');
    expect(html).not.toContain('<button');
  });

  it('有進行中的轉租：只寫原因，沒有按鈕，不帶轉租細節', () => {
    const html = render({ mode: 'owner_master_lease', blocked: 'sublease_in_progress' });
    expect(html).toContain('這個物件還有進行中的轉租案件。請等業者處理轉租案件後再結束。');
    expect(html).not.toContain('data-confirm');
    expect(html).not.toContain('<button');
  });

  it('失敗文字傳給確認視窗', () => {
    const html = render({ mode: 'owner_master_lease', blocked: null }, { failure: '這個物件還有進行中的轉租案件。請等業者處理轉租案件後再結束。' });
    expect(html).toContain('data-error="這個物件還有進行中的轉租案件。請等業者處理轉租案件後再結束。"');
  });
});

describe('屋主頁', () => {
  const html = render({ mode: 'owner' });

  it('說明：委託已結束、業者不能再處理、結束後從物件建立新的租賃案件、款項在系統外', () => {
    expect(html).toContain('委託已結束，業者不能再處理這個案件。');
    expect(html).toContain('要在平台繼續管理時，結束後從物件建立新的租賃案件。');
    expect(html).toContain('款項與押金的交付在系統外處理。');
  });

  it('有「結束此案件」按鈕，不顯示主辦組織的標籤', () => {
    expect(html).toContain('data-confirm="true"');
    expect(html).toContain('>結束此案件</button>');
    expect(html).not.toContain(CASE_RELEASE_TEXT.hostBadge);
  });

  it('確認視窗寫明：結束後案件唯讀、不能復原、進行中的點交在系統外完成', () => {
    const body = html.match(/data-body="([^"]*)"/)?.[1] ?? '';
    expect(body).toContain('結束後案件變成唯讀，不能復原');
    expect(body).toContain('進行中的點交在系統外完成');
    expect(html).toContain(`data-ok="${CASE_RELEASE_TEXT.confirmOk}"`);
    expect(html).toContain('data-danger="true"');
  });

  it('沒有 inline style', () => {
    expect(html).not.toContain(' style="');
  });
});

describe('主辦組織頁', () => {
  it('管理員：顯示「委託已結束，待屋主處理」、說明與「結束此案件」按鈕（屋主不上線時用）', () => {
    const html = render({ mode: 'host', canRelease: true });
    expect(html).toContain('委託已結束，待屋主處理');
    expect(html).toContain('業者不能再處理這個案件。屋主按「結束此案件」後，案件結案。');
    expect(html).toContain(CASE_RELEASE_TEXT.hostAdmin);
    expect(html).toContain('data-confirm="true"');
  });

  it('業務人員或 viewer：同樣的說明，沒有按鈕，寫明只有管理員能代屋主結束', () => {
    const html = render({ mode: 'host', canRelease: false });
    expect(html).toContain('委託已結束，待屋主處理');
    expect(html).toContain(CASE_RELEASE_TEXT.hostStaff);
    expect(html).not.toContain('data-confirm="true"');
  });
});

describe('結束失敗', () => {
  it('固定文字傳給確認視窗，頁面上不重複顯示，說明與按鈕仍在', () => {
    const html = render({ mode: 'owner' }, { failure: '委託仍然有效，由業者照常處理。' });
    expect(html).toContain('data-error="委託仍然有效，由業者照常處理。"');
    expect(html).not.toContain('role="alert"');
    expect(html).toContain('data-confirm="true"');
  });

  it('處理中：確認鈕是載入狀態', () => {
    expect(render({ mode: 'owner' }, { busy: true })).toContain('data-loading="true"');
  });
});
