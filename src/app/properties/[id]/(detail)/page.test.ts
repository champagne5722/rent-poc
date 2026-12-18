// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PropertyDetail from '@/components/PropertyDetail';
import AssetDetailNext, { type AssetDetailNextProps } from '@/components/asset-detail/AssetDetailNext';
import { Unauthenticated } from '@/lib/request-context';
import PropertyDetailPage from './page';

// 物件詳情（#888）：不帶參數是舊版，ui=next 是新版的資產詳情；兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false }));
vi.mock('@/lib/property-detail-load', () => ({ loadPropertyDetail: async () => ({ kind: 'ok', property: { id: 'x' } }) }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return { kind: 'org' };
  },
}));
vi.mock('@/components/PropertyDetail', () => ({ default: () => null }));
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
const open = async (id: string, searchParams: { ui?: string; account?: string; tab?: string } = {}) =>
  (await PropertyDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (id: string, account?: string, tab?: string) => {
  const wrapper = await open(id, { ui: 'next', account, tab });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<AssetDetailNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.notFound = false;
});

describe('物件詳情頁', () => {
  it('不帶 ui=next 時仍是舊版', async () => {
    expect((await open('01ABC')).type).toBe(PropertyDetail);
  });

  it('ui=next 是新版的資產詳情：account 選示範帳號，帶出這件資產與看得到它的帳號', async () => {
    const el = await openNext('RE-05', 'c.admin@example.com');
    expect(el.type).toBe(AssetDetailNext);
    expect(el.props.account).toBe('c.admin@example.com');
    expect(el.props.accounts.map((a) => a.email)).toEqual(expect.arrayContaining(['chen.ming@example.com', 'c.admin@example.com']));
    expect(el.props.accounts.map((a) => a.email)).not.toContain('lin@example.com');
    expect(el.props.tab).toBe('units');
    expect(renderToStaticMarkup(createElement(AssetDetailNext, el.props))).toContain('示範資料');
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
    expect(el.props.account).toBe(el.props.accounts[0].email);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一件資產', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('RE-05')).rejects.toThrow('redirect:/login?next=%2Fproperties%2FRE-05%3Fui%3Dnext');
  });
});
