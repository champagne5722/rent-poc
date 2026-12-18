// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDetail from '@/components/ContractDetail';
import ContractDocNext, { type ContractDocNextProps } from '@/components/contract-doc/ContractDocNext';
import { Unauthenticated } from '@/lib/request-context';
import ContractDetailPage from './page';

// 合約詳情（#875）：不帶參數是舊版，ui=next 是新版的文件頁；兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false }));
vi.mock('@/lib/contract-detail-load', () => ({ loadContractDetail: async () => ({ kind: 'ok', contract: { id: 'x' } }) }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return { kind: 'org' };
  },
}));
vi.mock('@/components/ContractDetail', () => ({ default: () => null }));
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
const params = (id: string) => Promise.resolve({ id });
const open = async (id: string, searchParams: { ui?: string; account?: string } = {}) => (await ContractDetailPage({ params: params(id), searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (id: string, account?: string) => {
  const wrapper = await open(id, { ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<ContractDocNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.notFound = false;
});

describe('合約詳情頁', () => {
  it('不帶 ui=next 時仍是舊版', async () => {
    expect((await open('01ABC')).type).toBe(ContractDetail);
  });

  it('ui=next 是新版的文件頁：account 選示範帳號，帶出這份合約與看得到它的帳號', async () => {
    const el = await openNext('L-04', 'd.admin@example.com');
    expect(el.type).toBe(ContractDocNext);
    expect(el.props.account).toBe('d.admin@example.com');
    expect(el.props.doc.documentName).toBe('住宅租賃契約書');
    expect(el.props.accounts.map((a) => a.email)).toContain('d.admin@example.com');
    expect(el.props.accounts.map((a) => a.email)).not.toContain('a.admin@example.com');
    expect(renderToStaticMarkup(createElement(ContractDocNext, el.props))).toContain('示範資料');
  });

  it('帳號看不到這件案件、或案件沒有合約時，是找不到', async () => {
    await expect(openNext('L-04', 'a.admin@example.com')).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
    await expect(openNext('L-01', 'lin@example.com')).rejects.toThrow('not-found');
    await expect(openNext('nope')).rejects.toThrow('not-found');
  });

  it('帶了不存在的示範帳號，是找不到，不退回預設帳號', async () => {
    await expect(openNext('L-04', 'nobody@example.com')).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
  });

  it('沒帶 account 時，預設帳號看不到的案件改用第一個看得到的帳號', async () => {
    const el = await openNext('L-04');
    expect(el.props.account).toBe(el.props.accounts[0].email);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一份文件', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('L-04')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FL-04%3Fui%3Dnext');
  });
});
