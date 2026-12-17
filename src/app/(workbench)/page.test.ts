// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Workbench from '@/components/Workbench';
import MyTodo, { type MyTodoProps } from '@/components/my-todo/MyTodo';
import { Unauthenticated } from '@/lib/request-context';
import WorkbenchPage from './page';

// 首頁（#871）：不帶參數是舊的工作台，ui=next 是新版的我的待辦；兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('@/lib/workbench-load', () => ({ loadWorkbench: async () => ({ kind: 'ok', contracts: [], progress: {}, propertyCount: 0 }) }));
vi.mock('@/lib/mandate-requests/owner-reminders', () => ({ loadOwnerRequestReminders: async () => [] }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return { kind: 'org' };
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  useRouter: () => ({ push: () => undefined }),
}));

type AnyElement = ReactElement<Record<string, unknown>>;
const open = async (params: { ui?: string; account?: string }) => (await WorkbenchPage({ searchParams: Promise.resolve(params) })) as AnyElement;
/** 新版包在一個 async 元件裡，直接呼叫它取得結果。 */
const openNext = async (account?: string) => {
  const wrapper = await open({ ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<MyTodoProps>;
};

beforeEach(() => {
  state.error = null;
});

describe('首頁', () => {
  it('不帶 ui=next 時仍是工作台', async () => {
    expect((await open({})).type).toBe(Workbench);
    expect((await open({ ui: 'other' })).type).toBe(Workbench);
  });

  it('ui=next 是我的待辦，account 選示範帳號，不認得的用第一個', async () => {
    const el = await openNext('lin@example.com');
    expect(el.type).toBe(MyTodo);
    expect(el.props.account).toBe('lin@example.com');
    expect((await openNext('nobody')).props.account).toBe('a.pm1@example.com');
    expect(renderToStaticMarkup(createElement(MyTodo, el.props))).toContain('簽署房屋委託租賃契約書');
  });

  it('沒有登入時導向登入頁，登入後回到新版', async () => {
    state.error = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2F%3Fui%3Dnext');
  });
});
