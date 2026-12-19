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

  it('沒有任何按鈕、輸入欄、連結或表單：不能編輯、發布、下架', () => {
    const html = render([BASE, { ...BASE, id: 'L2', status: 'unlisted', unlistedReason: 'manual' }]);
    expect(html).not.toMatch(/<(button|input|select|textarea|form|a)\b/);
  });
});
