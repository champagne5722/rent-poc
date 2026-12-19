// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SignLinkControl from './SignLinkControl';

// 有重寄按鈕（children）時，複製失敗的指引提到「改按重寄簽署通知」（#979）。
describe('SignLinkControl', () => {
  const blocked = { kind: 'copy_blocked', name: '王大同', message: '無法複製簽署連結：瀏覽器不允許寫入剪貼簿。' } as const;
  it('有重寄按鈕：複製失敗指引提到重寄簽署通知', () => {
    const html = renderToStaticMarkup(createElement(SignLinkControl, { signerName: '王大同', loading: false, outcome: blocked, onFetch: () => undefined }, createElement('button', null, '重寄簽署通知')));
    expect(html).toContain('也可以改按「重寄簽署通知」');
    expect(html).toContain('再試一次');
  });
});
