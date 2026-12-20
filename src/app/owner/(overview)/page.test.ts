// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetOverviewNext, { type AssetOverviewNextProps } from '@/components/asset-overview/AssetOverviewNext';
import { Unauthenticated } from '@/lib/request-context';
import OwnerHomePage from './page';

// 資產總覽（#889、#916、#955）：新版是唯一的畫面（不帶 ui=next），要登入。
// 沒帶 account 讀資料庫，範圍由登入者的組織脈絡決定；帶 account 是示範資料，帶了不存在的示範帳號是找不到。

const state = vi.hoisted(() => ({
  error: null as Error | null,
  context: { kind: 'org' } as { kind: string },
  loaded: [] as unknown[],
  facts: { properties: [] as unknown[], movables: [] as unknown[], activeContracts: 0 },
}));
vi.mock('@/lib/pg/database', () => ({
  withTx: async (ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    state.loaded.push(ctx);
    return fn({});
  },
}));
vi.mock('@/lib/authorize', () => ({ authorize: async () => undefined, bindAccessContext: () => undefined }));
vi.mock('@/lib/asset-overview/load', () => ({ loadAssetOverviewFacts: async () => state.facts }));
vi.mock('@/lib/request-context', async (original) => ({ ...(await original<typeof import('@/lib/request-context')>()), toDbContext: (rc: unknown) => ({ ...(rc as object), db: true }) }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return state.context;
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: () => undefined }),
}));

type AnyElement = ReactElement<Record<string, unknown>>;
const open = async (searchParams: { account?: string } = {}) => (await OwnerHomePage({ searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (account?: string) => {
  const wrapper = await open({ account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<AssetOverviewNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.context = { kind: 'org' };
  state.loaded = [];
  state.facts = { properties: [], movables: [], activeContracts: 0 };
});

describe('屋主資產總覽頁', () => {
  it('account 選示範帳號', async () => {
    const el = await openNext('chen.ming@example.com');
    expect(el.type).toBe(AssetOverviewNext);
    expect(Object.keys(el.props)).toEqual(['overview']);
    expect(el.props.overview.properties.length).toBeGreaterThan(0);
  });

  it('沒帶 account 時讀資料庫：用登入者的組織脈絡，沒有示範帳號切換', async () => {
    state.facts = {
      properties: [{ id: 'P1', address: '臺北市某路 1 號', href: '/properties/P1', registration: null, registrationDays: null, entrusted: false, units: [{ label: null, rented: false, vacantDays: null }], repairs: [], leases: [], signings: [] }],
      movables: [],
      activeContracts: 0,
    };
    const el = await openNext();
    expect(el.type).toBe(AssetOverviewNext);
    expect(state.loaded).toEqual([{ kind: 'org', db: true }]);
    expect(Object.keys(el.props)).toEqual(['overview']);
    expect(el.props.overview.properties).toHaveLength(1);
    expect(el.props.overview.properties[0].href).toBe('/properties/P1');
  });

  it('登入的不是組織身分時，沒有資產，也不讀資料庫', async () => {
    state.context = { kind: 'party' };
    const el = await openNext();
    expect(state.loaded).toEqual([]);
    expect(el.props.overview).toEqual({ properties: [], movables: [], activeContracts: 0 });
    // 空狀態只寫原因，不放去不動產登錄的動作
    expect(el.props.canHoldAssets).toBe(false);
  });

  it('示範環境以外忽略 account，讀資料庫（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await openNext('chen.ming@example.com');
      expect(state.loaded).toEqual([{ kind: 'org', db: true }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('帶了不存在的示範帳號，是找不到，不退回預設帳號', async () => {
    await expect(openNext('nobody@example.com')).rejects.toThrow('not-found');
  });

  it('沒有登入時導向登入頁，登入後回到原網址', async () => {
    state.error = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2Fowner');
    await expect(openNext('c.admin@example.com')).rejects.toThrow('redirect:/login?next=%2Fowner%3Faccount%3Dc.admin%2540example.com');
  });
});
