// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HostedListing } from '@/lib/listings/hosted-read';
import HostedListings from './HostedListings';

// 屋主在資產詳情看業者的刊登（#1024）：唯讀。沒有編輯、發布、下架、照片管理等動作。

const BASE: HostedListing = {
  id: 'L1',
  status: 'published',
  title: '大安區近捷運套房',
  description: '採光好',
  rent: 18000,
  deposit: 36000,
  managementFee: 500,
  availableFrom: '2027-01-01',
  buildingAge: 20,
  legalUse: '住宅',
  city: '臺北市',
  district: '大安區',
  publicAddress: '臺北市大安區某路',
  propertyType: '公寓',
  size: 25,
  equipment: [],
  listerLabel: '甲業者有限公司',
  publishedAt: '2026-12-01T02:00:00.000Z',
  unlistedAt: null,
  unlistedReason: null,
  sourceCaseKind: 'master_lease',
  photoIds: [],
};
const render = (listings: HostedListing[]) => renderToStaticMarkup(createElement(HostedListings, { listings }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('業者的刊登（唯讀）', () => {
  it('沒有業者的刊登時整區不顯示', () => {
    expect(render([])).toBe('');
  });

  it('寫刊登者、狀態、租金與標題；案件種類寫成包租或委託租賃', () => {
    const t = text(render([BASE]));
    for (const s of ['業者的刊登', '甲業者有限公司', '刊登中', '大安區近捷運套房', '$18,000', '包租']) expect(t).toContain(s);
    expect(text(render([{ ...BASE, sourceCaseKind: 'letting_mandate' }]))).toContain('委託租賃');
  });

  it('已下架的寫下架原因', () => {
    const t = text(render([{ ...BASE, status: 'unlisted', unlistedAt: '2026-12-05T02:00:00.000Z', unlistedReason: 'case_ended' }]));
    expect(t).toContain('已下架');
    expect(t).toContain('包租或委託租賃結束，自動下架');
  });

  it('公開中的刊登顯示照片（唯讀），封面在前，圖片網址是前台的照片網址（#1111）', () => {
    const html = render([{ ...BASE, photoIds: ['P1', 'P2'] }]);
    expect(html).toContain('src="/api/rent/photos/P1/card"');
    expect(html).toContain('src="/api/rent/photos/P2/card"');
    expect(html).toContain('alt="第 1 張照片，封面"');
    expect(html).toContain('alt="第 2 張照片"');
    expect(html.indexOf('/P1/')).toBeLessThan(html.indexOf('/P2/'));
    expect(text(html)).toContain('照片（2）');
  });

  it('公開中但沒有照片時寫明；已下架的刊登沒有照片區，也不說照片沒了', () => {
    expect(text(render([BASE]))).toContain('這筆刊登還沒有照片');
    const t = text(render([{ ...BASE, status: 'unlisted', unlistedAt: '2026-12-05T02:00:00.000Z', unlistedReason: 'manual' }]));
    expect(t).toContain('已下架');
    expect(t).not.toContain('照片');
  });

  it('有照片時仍沒有任何按鈕、輸入欄、連結或表單', () => {
    expect(render([{ ...BASE, photoIds: ['P1'] }])).not.toMatch(/<(button|input|select|textarea|form|a)\b/);
  });

  it('沒有任何按鈕、輸入欄、連結或表單：不能編輯、發布、下架', () => {
    const html = render([BASE, { ...BASE, id: 'L2', status: 'unlisted', unlistedReason: 'manual' }]);
    expect(html).not.toMatch(/<(button|input|select|textarea|form|a)\b/);
  });
});
