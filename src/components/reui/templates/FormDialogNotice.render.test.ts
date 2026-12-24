import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormDialogNotice } from './FormDialogTemplate';

// 對話框的原因框（#1392）：讀取中是一般狀態（role=status、不是紅色），其他原因是錯誤（role=alert、紅色），和資產頁的對話框（#1255）同一個行為。

describe('FormDialogNotice', () => {
  it('讀取中：role=status，不用錯誤樣式', () => {
    const html = renderToStaticMarkup(createElement(FormDialogNotice, { notice: { message: '正在讀取這件資產的資料。', pending: true } }));
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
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
