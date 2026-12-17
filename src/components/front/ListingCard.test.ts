// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { sampleListing } from '@/lib/front/test-kit';
import { ListingCard } from './ListingCard';
import { ListingNotFound } from './ListingNotFound';

const render = (listing = sampleListing) => renderToStaticMarkup(createElement(ListingCard, { listing }));

describe('租屋卡片', () => {
  it('整張卡片是一個連結，連到租屋頁', () => {
    const out = render();
    expect(out.startsWith('<a ')).toBe(true);
    expect(out).toContain(`href="/rent/listings/${sampleListing.id}"`);
    expect(out.endsWith('</a>')).toBe(true);
    expect(out.match(/<a /g)).toHaveLength(1);
  });
  it('租金在標題之前，寫法是「NT$ 18,000 / 月」', () => {
    const out = render();
    expect(out).toContain('NT$ 18,000 / 月');
    expect(out.indexOf('NT$ 18,000')).toBeLessThan(out.indexOf(sampleListing.title));
  });
  it('最下一行是刊登者標示', () => {
    const out = render({ ...sampleListing, lister_label: '代管業者 A 公司' });
    expect(out.lastIndexOf('代管業者 A 公司')).toBeGreaterThan(out.indexOf('大安區和平東路二段'));
  });
  it('沒有照片時用文字占位，標明刊登者尚未提供照片，不用 img', () => {
    const out = render();
    expect(out).toContain('刊登者尚未提供照片');
    expect(out).not.toContain('<img');
  });
  it('有封面時顯示小尺寸的照片，不重複唸說明，捲到才載入；第一張卡片馬上載入', () => {
    const listing = { ...sampleListing, cover_photo_id: '01JZ0000000000000000000009' };
    const out = render(listing);
    expect(out).toContain('src="/api/rent/photos/01JZ0000000000000000000009/card"');
    expect(out).toContain('alt=""');
    expect(out).toContain('loading="lazy"');
    expect(out).not.toContain('尚未提供照片');
    const first = renderToStaticMarkup(createElement(ListingCard, { listing, priority: true }));
    expect(first).toContain('loading="eager"');
    expect(first.toLowerCase()).toContain('fetchpriority="high"');
  });
  it('不出現術語表 _Avoid_ 欄的用詞', () => {
    // 用 Unicode 跳脫寫詞，原始文字的舊用詞檢查才不會掃到這一行
    expect(render()).not.toMatch(/\u623f\u6e90|\u623f\u6771|\u79df\u5ba2/);
  });
});

describe('找不到頁', () => {
  it('不說明原因，只給回到搜尋的連結', () => {
    const out = renderToStaticMarkup(createElement(ListingNotFound));
    expect(out).toContain('找不到這間租屋');
    expect(out).toContain('href="/rent/search"');
  });
});
