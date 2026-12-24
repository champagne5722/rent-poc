import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormDialogNotice } from './FormDialogTemplate';

// 對話框的原因框（#1392）：讀取中是一般樣式、不是 live region，用 role=progressbar 表示載入中（frontend-guidance A9）；其他原因是錯誤（role=alert、紅色）。

describe('FormDialogNotice', () => {
  it('讀取中：不是 live region，用 progressbar 表示載入中，不用錯誤樣式', () => {
    const html = renderToStaticMarkup(createElement(FormDialogNotice, { notice: { message: '正在讀取這件資產的資料。', pending: true } }));
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('aria-live');
    expect(html).toContain('role="progressbar"');
    expect(html).not.toContain('text-destructive');
    expect(html).toContain('正在讀取這件資產的資料。');
  });

  it('其他原因：role=alert，錯誤樣式，重試鈕與去處照舊', () => {
    const html = renderToStaticMarkup(
      createElement(FormDialogNotice, { notice: { message: '讀取這件資產的資料失敗。', retryLabel: '重新讀取', link: { label: '去核對', href: '/x' } }, onRetry: () => undefined }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('text-destructive');
    expect(html).toContain('重新讀取');
    expect(html).toContain('去核對');
  });
});
