// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { formatPinRent } from '@/lib/front/format';
import { sampleListing } from '@/lib/front/test-kit';
import { toMapListings } from './map-listing';
import { PreviewCard } from './PreviewCard';

// 地圖的元件（#821）。專案沒有 DOM 測試環境，焦點、Esc 與標籤的互動用瀏覽器驗證，結果寫在 PR。

const card = (count: number, index = 0) => {
  const listings = Array.from({ length: count }, (_, i) => ({ ...sampleListing, id: `${i}`, rent: 10000 + i }));
  return renderToStaticMarkup(createElement(PreviewCard, { listings, index, onIndex: () => {}, onClose: () => {} }));
};

describe('地圖用的租屋資料', () => {
  it('只有編號、租金與大概位置；沒有位置的租屋不上地圖', () => {
    expect(toMapListings([sampleListing, { ...sampleListing, id: 'x', approx_lat: null, approx_lng: null }])).toEqual([
      { id: sampleListing.id, rent: 18000, lng: 121.54321, lat: 25.02612 },
    ]);
  });
  it('標籤的租金不加「/ 月」', () => {
    expect(formatPinRent(18000)).toBe('NT$ 18,000');
  });
});

describe('租屋小卡', () => {
  it('寫租金、標題、類型坪數路段與刊登者標示，整塊連到租屋頁，有關閉按鈕', () => {
    const out = card(1);
    for (const text of ['NT$ 10,000 / 月', '大安森林公園旁兩房', '整層住家・22.5 坪・大安區和平東路二段', '屋主自租', 'aria-label="關閉租屋小卡"', 'href="/rent/listings/0"']) expect(out).toContain(text);
    expect(out).not.toContain('下一間');
  });
  it('同一個位置有好幾間時，能一間一間看，到底時按鈕停用', () => {
    const out = card(3, 2);
    expect(out).toContain('這個位置的第 3 間，共 3 間');
    expect(out).toContain('NT$ 10,002 / 月');
    expect(out).toMatch(/aria-label="下一間"[^>]*disabled|disabled=""[^>]*aria-label="下一間"/);
  });
});
