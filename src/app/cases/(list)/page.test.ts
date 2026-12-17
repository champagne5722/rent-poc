// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CaseList from '@/components/CaseList';
import CaseListNext, { type CaseListNextProps } from '@/components/case-list/CaseListNext';
import { Unauthenticated } from '@/lib/request-context';
import CasesPage from './page';

// 案件列表（#872）：不帶參數是舊版，ui=next 是新版的案件列表；兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('@/lib/case-list-load', () => ({ loadCaseList: async () => ({ kind: 'ok', rows: [] }) }));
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
  useRouter: () => ({ push: () => undefined }),
}));

type AnyElement = ReactElement<Record<string, unknown>>;
const open = async (params: { ui?: string; account?: string }) => (await CasesPage({ searchParams: Promise.resolve(params) })) as AnyElement;
const openNext = async (account?: string) => {
  const wrapper = await open({ ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<CaseListNextProps>;
};

beforeEach(() => {
  state.error = null;
});

describe('案件列表頁', () => {
  it('不帶 ui=next 時仍是舊版', async () => {
    expect((await open({})).type).toBe(CaseList);
  });

  it('ui=next 是新版，account 選示範帳號，不認得的用第一個', async () => {
    const el = await openNext('lin@example.com');
    expect(el.type).toBe(CaseListNext);
    expect(el.props.account).toBe('lin@example.com');
    expect((await openNext('nobody')).props.account).toBe('a.admin@example.com');
    expect(renderToStaticMarkup(createElement(CaseListNext, el.props))).toContain('租賃案件');
  });

  it('沒有登入時導向登入頁，登入後回到新版', async () => {
    state.error = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2Fcases%3Fui%3Dnext');
  });
});
