// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import LeaveNotice from './LeaveNotice';

// 離開前的提醒（#1282）：role=alert 會播報，tabindex=-1 讓程式能把焦點移進來。

describe('LeaveNotice', () => {
  it('提醒文字、alert、可以被程式聚焦', () => {
    const html = renderToStaticMarkup(createElement(LeaveNotice, { text: '執業人員還沒選完，現在離開，這次的選擇不會保留。', noticeRef: null }));
    expect(html).toContain('role="alert"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('執業人員還沒選完');
  });
});
