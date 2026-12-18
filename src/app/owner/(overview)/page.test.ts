// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetOverviewNext, { type AssetOverviewNextProps } from '@/components/asset-overview/AssetOverviewNext';
import OwnerOverview from '@/components/OwnerOverview';
import { Unauthenticated } from '@/lib/request-context';
import OwnerHomePage from './page';

// 屋主資產總覽（#889、#916）：不帶參數是舊版；ui=next 是新版的資產總覽，要登入。
// 沒帶 account 讀資料庫，範圍由登入者的組織脈絡決定；帶 account 是示範資料，帶了不存在的示範帳號是找不到。

const state = vi.hoisted(() => ({
  error: null as Error | null,
  context: { kind: 'org' } as { kind: string },
  loaded: [] as unknown[],
  source: { rows: [] as unknown[], hrefs: new Map<string, string>() },
}));
vi.mock('@/lib/pg/database', () => ({
  withTx: async (ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    state.loaded.push(ctx);
    return fn({});
  },
}));
vi.mock('@/lib/authorize', () => ({ authorize: async () => undefined, bindAccessContext: () => undefined }));
vi.mock('@/lib/asset-overview/load', () => ({ loadAssetOverviewSource: async () => state.source }));
vi.mock('@/lib/request-context', async (original) => ({ ...(await original<typeof import('@/lib/request-context')>()), toDbContext: (rc: unknown) => ({ ...(rc as object), db: true }) }));
vi.mock('@/lib/owner-overview-pg-source', () => ({
  createPgOverviewSource: () => ({ load: async () => ({ asOf: '2026-12-17T00:00:00Z', units: [], cases: [], requests: [], mandates: [] }) }),
}));
vi.mock('@/lib/current-owner-session', () => ({ currentOwnerSession: async () => ({ displayName: 'x', orgId: 'o' }) }));
vi.mock('@/lib/property-register-load', () => ({ loadCanRegisterProperty: async () => false }));
vi.mock('@/lib/owner-overview', () => ({
  deriveOverview: () => ({ summary: { asOf: '2026-12-17T00:00:00Z' }, rows: [] }),
  deriveAttention: () => [],
  deriveMandatorCases: () => [],
}));
vi.mock('@/components/OwnerOverview', () => ({ default: () => null }));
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
const open = async (searchParams: { ui?: string; account?: string } = {}) => (await OwnerHomePage({ searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (account?: string) => {
  const wrapper = await open({ ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<AssetOverviewNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.context = { kind: 'org' };
  state.loaded = [];
  state.source = { rows: [], hrefs: new Map() };
});

describe('屋主資產總覽頁', () => {
  it('不帶 ui=next 時仍是舊版', async () => {
    expect((await open()).type).toBe(OwnerOverview);
  });

  it('ui=next 是新版的資產總覽：account 選示範帳號', async () => {
    const el = await openNext('chen.ming@example.com');
    expect(el.type).toBe(AssetOverviewNext);
    expect(el.props.account).toBe('chen.ming@example.com');
    expect(el.props.accounts).toHaveLength(8);
    expect(el.props.overview.total).toBeGreaterThan(0);
  });

  it('沒帶 account 時讀資料庫：用登入者的組織脈絡，沒有示範帳號切換', async () => {
    state.source = {
      rows: [{ view: 'property', id: 'P1', title: '臺北市某路 1 號', established: true, health: 'on_track', healthReasons: ['沒有逾期、空置、修繕或到期的問題'], currentFlow: '沒有進行中的案件', flowCounts: { renting: 0, letting: 0, idle: 1 } }],
      hrefs: new Map([['P1', '/properties/P1']]),
    };
    const el = await openNext();
    expect(el.type).toBe(AssetOverviewNext);
    expect(state.loaded).toEqual([{ kind: 'org', db: true }]);
    expect(el.props.accounts).toBeUndefined();
    expect(el.props.account).toBeUndefined();
    expect(el.props.overview.total).toBe(1);
    expect(el.props.overview.sections[0].rows[0].href).toBe('/properties/P1');
  });

  it('登入的不是組織身分時，沒有資產，也不讀資料庫', async () => {
    state.context = { kind: 'party' };
    const el = await openNext();
    expect(state.loaded).toEqual([]);
    expect(el.props.overview.total).toBe(0);
  });

  it('帶了不存在的示範帳號，是找不到，不退回預設帳號', async () => {
    await expect(openNext('nobody@example.com')).rejects.toThrow('not-found');
  });

  it('沒有登入時導向登入頁，登入後回到新版的資產總覽', async () => {
    state.error = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2Fowner%3Fui%3Dnext');
    await expect(openNext('c.admin@example.com')).rejects.toThrow('redirect:/login?next=%2Fowner%3Fui%3Dnext%26account%3Dc.admin%2540example.com');
  });
});
