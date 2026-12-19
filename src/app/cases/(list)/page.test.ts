// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CaseListNext, { type CaseListNextProps } from '@/components/case-list/CaseListNext';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { demoCaseRows } from '@/lib/demo-seed/mock-data/case-list-rows';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import CasesPage from './page';
import ForbiddenList from './ForbiddenList';

// 案件列表（#872、#955）：新版是唯一的畫面（不帶 ui=next），讀資料庫（#911）；帶 account 是純示範資料的檢視，只在示範與測試環境有效。兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null, next: { kind: 'ok', rows: [{ id: 'DB1' }], demoCount: 0, email: 'a.admin@example.com' } as unknown }));
vi.mock('@/lib/case-list/load', () => ({
  loadCaseListNext: async () => {
    if (state.error) throw state.error;
    return state.next;
  },
}));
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
const open = async (params: { account?: string }) => (await CasesPage({ searchParams: Promise.resolve(params) })) as AnyElement;
const openNext = async (account?: string) => {
  const wrapper = await open({ account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<CaseListNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.next = { kind: 'ok', rows: [{ id: 'DB1' }], demoCount: 0, email: 'a.admin@example.com' };
});

const openDbElement = async () => (await ((await open({})).type as (p: unknown) => Promise<ReactElement<CaseListNextProps>>)({})) as ReactElement<CaseListNextProps>;

describe('案件列表頁', () => {
  it('讀資料庫：列來自載入結果，頁面只傳列，不傳示範帳號', async () => {
    const el = await openDbElement();
    expect(el.type).toBe(CaseListNext);
    expect(el.props.rows).toEqual([{ id: 'DB1' }]);
    expect(Object.keys(el.props)).toEqual(['rows']);
  });

  it('資料庫沒有的示範案件補進來時，頁首也不標示範資料（#981）', async () => {
    state.next = { kind: 'ok', rows: [{ id: 'DB1' }, { id: 'L-05c', source: 'demo' }], demoCount: 1, email: 'a.admin@example.com' };
    expect(Object.keys((await openDbElement()).props)).toEqual(['rows']);
  });

  it('不是組織身分或沒有權限時顯示沒有權限', async () => {
    state.next = { kind: 'forbidden' };
    expect((await openDbElement()).type).toBe(ForbiddenList);
  });

  it('account 是純示範資料的檢視，account 選示範帳號，不認得的用第一個', async () => {
    const el = await openNext('lin@example.com');
    expect(el.type).toBe(CaseListNext);
    const today = taipeiDateOf(new Date()) as SpecDate;
    expect(el.props.rows).toEqual(demoCaseRows('lin@example.com', today));
    expect((await openNext('nobody')).props.rows).toEqual(demoCaseRows('a.admin@example.com', today));
    expect(Object.keys(el.props)).toEqual(['rows']);
    expect(renderToStaticMarkup(createElement(CaseListNext, el.props))).toContain('租賃案件');
  });

  it('示範環境以外忽略 account，讀資料庫，資料庫列表也不補示範資料（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const el = await openNext('lin@example.com');
      expect(el.props.rows).toEqual([{ id: 'DB1' }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('沒有登入時導向登入，登入後回到原網址', async () => {
    state.error = new Unauthenticated();
    await expect(openDbElement()).rejects.toThrow('redirect:/login?next=%2Fcases');
    await expect(openNext('lin@example.com')).rejects.toThrow('redirect:/login?next=%2Fcases%3Faccount%3Dlin%2540example.com');
  });
});
