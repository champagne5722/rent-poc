// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssetOverviewNext, { type AssetOverviewNextProps } from '@/components/asset-overview/AssetOverviewNext';
import OwnerOverview from '@/components/OwnerOverview';
import { Unauthenticated } from '@/lib/request-context';
import OwnerHomePage from './page';

// 屋主資產總覽（#889）：不帶參數是舊版；ui=next 是新版的資產總覽，示範資料，要登入；帶了不存在的示範帳號是找不到。

const state = vi.hoisted(() => ({ error: null as Error | null }));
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
    return { kind: 'org' };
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

  it('沒帶 account 時用第一個示範帳號', async () => {
    expect((await openNext()).props.account).toBe('lin@example.com');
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
