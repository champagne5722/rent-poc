// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildLiveAssetDetail } from '@/lib/asset-detail/live';
import type { AssetDetailView } from '@/lib/asset-detail/view';
import { buildLiveAssetRows } from '@/lib/asset-list/live-rows';
import type { PropertyAssetRow } from '@/lib/asset-list/row';
import AssetDetailNext from '@/components/asset-detail/AssetDetailNext';
import AssetListPeek from './AssetListPeek';

// 整戶被分租單位取代之後，整戶上的案件在資產列表的摘要與資產詳情都看得到，寫法一致，點得進案件詳情（#1258）。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const TODAY = '2026-12-18';
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

const row = (): PropertyAssetRow => {
  const rows = buildLiveAssetRows({
    viewer: { orgId: 'OP', capabilities: [] },
    today: TODAY,
    properties: [{ id: 'P1', address: '臺北市大安區測試路 1 號', stage: 'property', failed: false, type: '整層住家', size: 20, owned: false, holders: null, units: [{ rentalUnitId: 'S1', label: '分租 301' }], retiredUnitIds: ['W'] }],
    movables: [],
    cases: [{ id: 'KW', hostOrgId: 'OP', hostOrgName: '小日子', kind: 'master_lease', state: 'active', businessType: null, termStart: '2026-01-01', termEnd: '2028-12-31', unitIds: ['W'] }],
    publishedUnitIds: new Set(),
  });
  return rows[0] as PropertyAssetRow;
};

const detail = (): AssetDetailView =>
  buildLiveAssetDetail(
    {
      id: 'P1',
      address: '臺北市大安區測試路 1 號',
      type: '整層住家',
      size: 20,
      units: [{ rentalUnitId: 'W', suffix: '0000', label: null }, { rentalUnitId: 'S1', suffix: '0001', label: '分租 301' }],
      retiredUnitIds: ['W'],
      cases: [{ id: 'KW', caseKind: 'master_lease', state: 'active', businessType: null, hostOrgName: '小日子', termStart: '2026-01-01', termEnd: '2028-12-31', rentalUnitIds: ['W'] }],
      publicListingUnitIds: new Set(),
      holding: null,
      movables: [],
      availableKinds: [],
    },
    TODAY,
  );

const listHtml = () => renderToStaticMarkup(createElement(AssetListPeek, { row: row() }));
const detailHtml = () => renderToStaticMarkup(createElement(AssetDetailNext, { detail: detail() }));

describe.each([
  ['資產列表的摘要', listHtml],
  ['資產詳情', detailHtml],
])('%s', (_name, render) => {
  it('有「整戶上的案件」一區：寫明涵蓋整戶、不計入租賃單位，案件種類、狀態、主辦與期間，點得進案件詳情', () => {
    const html = render();
    expect(text(html)).toContain('整戶上的案件');
    expect(text(html)).toContain('涵蓋整戶・主辦：小日子');
    expect(text(html)).not.toContain('不計入租賃單位');
    expect(text(html)).toMatch(/包租案件\|+生效中/);
    expect(html).toMatch(/<a[^>]*href="\/cases\/KW"/);
    expect(text(html)).toContain('小日子');
    expect(text(html)).toContain('2026-01-01 至 2028-12-31');
  });
});

describe('沒有整戶上的案件', () => {
  it('兩頁都沒有這一區', () => {
    const r = { ...row(), wholeCases: undefined };
    expect(renderToStaticMarkup(createElement(AssetListPeek, { row: r }))).not.toContain('整戶上的案件');
    expect(renderToStaticMarkup(createElement(AssetDetailNext, { detail: { ...detail(), wholeCases: undefined } }))).not.toContain('整戶上的案件');
  });
});

describe('資產詳情：整戶被取代之後，整戶原本能做的事仍在', () => {
  const VIEW = { propertyId: 'P1', listing: null, canEdit: true, canPublish: true, canRemovePhotos: true, blockedReason: null, brokers: null, place: { area: null, suggestion: null } };
  const withExtras = () => ({ ...detail(), listing: VIEW, management: { archived: false, canManage: true, canArchive: true, ownershipRoster: null } }) as never;
  const html = () => renderToStaticMarkup(createElement(AssetDetailNext, { detail: withExtras() }));

  it('租賃單位分頁的單位只有分租單位，案件只出現一次（在「整戶上的案件」）', () => {
    const h = html();
    expect(h).toContain('分租 301');
    expect(text(h)).toContain('1 個租賃單位');
    expect(h.match(/href="\/cases\/KW"/g)).toHaveLength(1);
    expect(h.match(/aria-label="租賃單位"/g)).toHaveLength(1);
  });

  it('新增分租單位的入口、整戶的刊登區都還在；案件分頁（時間軸）在「案件」分頁，列出整戶這個標的', () => {
    const h = html();
    expect(h).toContain('新增分租單位');
    expect(h).toContain('aria-label="刊登"');
    const cases = renderToStaticMarkup(createElement(AssetDetailNext, { detail: withExtras(), tab: 'cases' }));
    expect(cases).toMatch(/href="\/cases\/KW"/);
    expect(text(cases)).toContain('整戶');
  });
});
