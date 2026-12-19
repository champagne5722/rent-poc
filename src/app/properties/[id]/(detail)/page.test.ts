// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetDetailNext, { type AssetDetailNextProps } from '@/components/asset-detail/AssetDetailNext';
import { assetDetailAccountsFor, demoAssetDetail } from '@/lib/demo-seed/mock-data/asset-detail';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenDetail from './ForbiddenDetail';
import PropertyDetailPage from './page';

// 資產詳情（#888、#955）：新版是唯一的畫面（不帶 ui=next），要登入。示範代號的資產只在示範與測試環境有效。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false, load: { kind: 'not_found' } as { kind: string; detail?: unknown }, loadedWith: null as unknown, property: { kind: 'ok' } as { kind: string } }));
vi.mock('@/lib/asset-detail/load', () => ({
  loadAssetDetail: async (id: string, today: string) => {
    if (state.error) throw state.error;
    state.loadedWith = { id, today };
    return state.load;
  },
}));
vi.mock('@/lib/property-detail-load', () => ({ loadPropertyDetail: async () => state.property }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return { kind: 'org' };
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    state.notFound = true;
    throw new Error('not-found');
  },
  useRouter: () => ({ push: () => undefined }),
}));

type AnyElement = ReactElement<Record<string, unknown>>;
const open = async (id: string, searchParams: { account?: string; tab?: string; create?: string; request?: string } = {}) =>
  (await PropertyDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (id: string, account?: string, tab?: string, extra: Record<string, string> = {}) => {
  const wrapper = await open(id, { account, tab, ...extra });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<AssetDetailNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.notFound = false;
  state.load = { kind: 'not_found' };
  state.loadedWith = null;
  state.property = { kind: 'ok' };
});

describe('物件詳情頁', () => {
  it('account 選示範帳號，帶出這件資產；畫面沒有示範標示（#981）', async () => {
    const el = await openNext('RE-05', 'c.admin@example.com');
    expect(el.type).toBe(AssetDetailNext);
    expect(el.props.detail).toEqual(demoAssetDetail('c.admin@example.com', 'RE-05', taipeiDateOf(new Date()) as SpecDate));
    expect(Object.keys(el.props).sort()).toEqual(['detail', 'tab']);
    expect(el.props.tab).toBe('units');
    const html = renderToStaticMarkup(createElement(AssetDetailNext, el.props));
    expect(html).not.toContain('示範資料');
    expect(html).not.toContain('示範帳號');
  });

  it('tab=cases 先開案件分頁', async () => {
    expect((await openNext('RE-05', undefined, 'cases')).props.tab).toBe('cases');
  });

  it('帳號看不到這件資產、或物件不存在、或還沒成立，是找不到', async () => {
    await expect(openNext('RE-05', 'lin@example.com')).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
    await expect(openNext('nope')).rejects.toThrow('not-found');
    await expect(openNext('RA-19', 'huang@example.com')).rejects.toThrow('not-found');
  });

  it('帶了不存在的示範帳號，是找不到，不退回預設帳號', async () => {
    await expect(openNext('RE-05', 'nobody@example.com')).rejects.toThrow('not-found');
  });

  it('沒帶 account 時，用第一個看得到的帳號', async () => {
    const el = await openNext('RE-05');
    expect(el.props.detail).toEqual(demoAssetDetail(assetDetailAccountsFor('RE-05')[0].email as never, 'RE-05', taipeiDateOf(new Date()) as SpecDate));
  });

  it('沒有登入時導向登入頁，登入後回到同一件資產', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('RE-05')).rejects.toThrow('redirect:/login?next=%2Fproperties%2FRE-05');
  });

  it('示範環境以外，示範代號的資產是找不到（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await expect(openNext('RE-05', 'c.admin@example.com')).rejects.toThrow('not-found');
      expect(state.notFound).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // 網址的編號是物件的營運資料編號（ULID）時讀資料庫；示範代號仍走示範資料
  describe('資料庫版（編號是 ULID）', () => {
    const ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const DETAIL = { id: ID, title: '臺北市大安區和平東路二段 18 號 5 樓', healthLabel: '正常', healthReasons: [], facts: [], units: [], timeline: [], caseCount: 0, movables: [], actions: [] };

    it('讀得到時用資料庫的資料：不傳示範帳號，tab=cases 先開案件分頁', async () => {
      state.load = { kind: 'ok', detail: DETAIL };
      const el = await openNext(ID, 'lin@example.com', 'cases');
      expect(el.type).toBe(AssetDetailNext);
      expect(el.props.detail).toBe(DETAIL);
      expect(el.props.tab).toBe('cases');
      expect(state.loadedWith).toMatchObject({ id: ID });
      expect((state.loadedWith as { today: string }).today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('create 帶案件種類與來源申請時，進頁就開建立對話框（#947）；種類不認得時忽略', async () => {
      state.load = { kind: 'ok', detail: DETAIL };
      const R = '01JABCDEFGHJKMNPQRSTVWXYZ1';
      expect((await openNext(ID, undefined, 'cases', { create: 'master_lease', request: R })).props.create).toEqual({ kind: 'master_lease', requestId: R });
      expect((await openNext(ID, undefined, 'cases', { create: 'sublease', request: R })).props.create).toEqual({ kind: 'sublease' });
      expect((await openNext(ID, undefined, 'cases', { create: 'management', request: R })).props.create).toEqual({ kind: 'management', requestId: R });
      expect((await openNext(ID, undefined, 'cases', { create: 'letting_mandate', request: R })).props.create).toEqual({ kind: 'letting_mandate', requestId: R });
      expect((await openNext(ID, undefined, 'cases', { create: 'management' })).props.create).toEqual({ kind: 'management' });
      expect((await openNext(ID, undefined, 'cases', { create: 'sale', request: R })).props.create).toBeUndefined();
      expect(Object.keys((await openNext(ID)).props).sort()).toEqual(['detail', 'tab']);
    });

    it('找不到（別的組織的、不存在的、沒有權限的）是找不到', async () => {
      state.load = { kind: 'not_found' };
      await expect(openNext(ID)).rejects.toThrow('not-found');
      expect(state.notFound).toBe(true);
    });

    it('目前的身分不是組織時顯示沒有權限的畫面', async () => {
      state.load = { kind: 'forbidden' };
      const wrapper = await open(ID);
      const el = (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as AnyElement;
      expect(el.type).toBe(ForbiddenDetail);
    });

    it('這一筆是登錄申請時，導到申請詳情（MIL-221）', async () => {
      state.property = { kind: 'registration' };
      await expect(openNext(ID)).rejects.toThrow(`redirect:/registrations/${ID}`);
      expect(state.notFound).toBe(false);
    });

    it('沒有登入時導向登入頁，登入後回到同一件資產', async () => {
      state.error = new Unauthenticated();
      await expect(openNext(ID)).rejects.toThrow(`redirect:/login?next=%2Fproperties%2F${ID}`);
    });
  });
});
