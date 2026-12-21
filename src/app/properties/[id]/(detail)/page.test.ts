// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetDetailNext, { type AssetDetailNextProps } from '@/components/asset-detail/AssetDetailNext';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';
import PropertyDetailPage from './page';

// 資產詳情（#888、#955、#986）：新版是唯一的畫面（不帶 ui=next），要登入。一律讀資料庫，不讀示範資料，也不讀 ?account=。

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

describe('物件詳情頁：編號不是資料庫的物件編號（#986）', () => {
  // 示範代號不再有示範資料可讀：沒登入導向登入，已登入是找不到；不得送進資料庫查詢
  it('已登入時，示範代號與任意字串都是找不到，不查資料庫；帶 ?account= 或 tab 也一樣', async () => {
    for (const id of ['RE-05', 'RA-19', 'nope']) {
      for (const searchParams of [{}, { account: 'c.admin@example.com' }, { account: 'nobody@example.com' }, { tab: 'cases' }]) {
        state.notFound = false;
        state.loadedWith = null;
        await expect(openNext(id, searchParams.account, searchParams.tab), `${id} ${JSON.stringify(searchParams)}`).rejects.toThrow('not-found');
        expect(state.notFound).toBe(true);
        expect(state.loadedWith).toBeNull();
      }
    }
  });

  it('示範環境以外也是找不到', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await expect(openNext('RE-05', 'c.admin@example.com')).rejects.toThrow('not-found');
      expect(state.notFound).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('沒有登入時導向登入頁，登入後回到同一個網址（不帶 account）', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('RE-05')).rejects.toThrow('redirect:/login?next=%2Fproperties%2FRE-05');
    await expect(openNext('RE-05', 'c.admin@example.com')).rejects.toThrow('redirect:/login?next=%2Fproperties%2FRE-05');
    expect(state.loadedWith).toBeNull();
  });
});

describe('物件詳情頁', () => {
  describe('資料庫版（編號是 ULID）', () => {
    const ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
    const DETAIL = { id: ID, title: '臺北市大安區和平東路二段 18 號 5 樓', healthLabel: '正常', healthReasons: [], facts: [], units: [], timeline: [], caseCount: 0, movables: [], actions: [] };

    it('讀得到時用資料庫的資料：不傳示範帳號，tab=cases 先開案件分頁', async () => {
      state.load = { kind: 'ok', detail: DETAIL };
      const el = await openNext(ID, 'lin@example.com', 'cases');
      expect(el.type).toBe(AssetDetailNext);
      expect(el.props.detail).toBe(DETAIL);
      expect(el.props.tab).toBe('cases');
      expect((await openNext(ID)).props.tab).toBe('units');
      expect(state.loadedWith).toMatchObject({ id: ID });
      expect((state.loadedWith as { today: string }).today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('帶 ?account= 與沒帶的結果相同；畫面沒有示範標示（#981）', async () => {
      state.load = { kind: 'ok', detail: DETAIL };
      const plain = await openNext(ID);
      const withAccount = await openNext(ID, 'lin@example.com');
      expect(withAccount.props).toEqual(plain.props);
      const html = renderToStaticMarkup(createElement(AssetDetailNext, withAccount.props));
      expect(html).not.toContain('示範資料');
      expect(html).not.toContain('示範帳號');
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
