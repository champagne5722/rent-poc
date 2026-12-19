// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SignLinkControl from './SignLinkControl';

// 有重寄按鈕（children）時，複製失敗的指引提到「改按重寄簽署通知」（#979）。
describe('SignLinkControl', () => {
  const blocked = { kind: 'copy_blocked', name: '王大同', cause: 'denied', title: '無法複製王大同的簽署連結', message: '瀏覽器不允許寫入剪貼簿。請允許這個網站使用剪貼簿，再按「再試一次」。' } as const;
  it('有重寄按鈕：複製失敗指引提到重寄簽署通知', () => {
    const html = renderToStaticMarkup(createElement(SignLinkControl, { signerName: '王大同', loading: false, outcome: blocked, onFetch: () => undefined }, createElement('button', null, '重寄簽署通知')));
    expect(html).toContain('也可以改按「重寄簽署通知」');
    expect(html).toContain('再試一次');
  });

  it('標題寫姓名，描述不重複標題', () => {
    const html = renderToStaticMarkup(createElement(SignLinkControl, { signerName: '王大同', loading: false, outcome: blocked, onFetch: () => undefined }));
    expect(html).toContain('無法複製王大同的簽署連結');
    expect(html.split('無法複製王大同的簽署連結').length).toBe(2);
    expect(html).not.toContain('重寄');
  });

  it('role=status 的容器一直在，沒有結果時是空的', () => {
    const html = renderToStaticMarkup(createElement(SignLinkControl, { signerName: '王大同', loading: false, outcome: null, onFetch: () => undefined }));
    expect(html).toContain('<div role="status"></div>');
  });
});
