// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PhotoGallery } from './PhotoGallery';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `PHOTO${i}`);
const render = (n: number) => renderToStaticMarkup(createElement(PhotoGallery, { title: '大安兩房', photoIds: ids(n) }));

describe('租屋頁的照片', () => {
  it('只有第一張馬上載入，其餘捲到才載入；小螢幕挑小的、大螢幕挑大的', () => {
    const out = render(6);
    expect(out.match(/loading="eager"/g)).toHaveLength(1);
    expect(out.indexOf('loading="eager"')).toBeLessThan(out.indexOf('loading="lazy"'));
    expect(out).toContain('/api/rent/photos/PHOTO0/card 800w, /api/rent/photos/PHOTO0/full 1600w');
  });
  it('每一張都能用按鈕放大，名稱寫第幾張；放大後有上一張、下一張與關閉', () => {
    const out = render(3);
    expect(out).toContain('aria-label="放大大安兩房的照片，第 2 張，共 3 張"');
    expect(out).toContain('alt="大安兩房的照片，第 3 張，共 3 張"');
    for (const name of ['上一張', '下一張', '關閉照片']) expect(out).toContain(`aria-label="${name}"`);
  });
  it('桌機最多露出五張，並寫出全部的張數', () => {
    const out = render(8);
    expect(out.match(/<li class="[^"]*lg:hidden/g)).toHaveLength(3);
    expect(out).toContain('看全部 8 張照片');
  });
  it('只有一張時沒有張數與前後按鈕', () => {
    const out = render(1);
    expect(out).not.toContain('看全部');
    expect(out).not.toContain('上一張');
  });
});
