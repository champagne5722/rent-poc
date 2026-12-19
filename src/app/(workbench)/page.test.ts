// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MyTodo, { type MyTodoProps } from '@/components/my-todo/MyTodo';
import { demoTodoRows } from '@/lib/demo-seed/mock-data/my-todo-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import WorkbenchPage from './page';

// 首頁（#871、#955）：我的待辦是唯一的畫面（不帶 ui=next），要登入。
// 預設讀資料庫（#910）；帶 account 時是示範資料，只在示範與測試環境有效（demoDataEnabled）。

const state = vi.hoisted(() => ({ error: null as Error | null, load: { kind: 'ok', rows: [] } as { kind: 'ok'; rows: unknown[] } | { kind: 'forbidden' } }));
vi.mock('@/lib/my-todo/load', () => ({
  loadMyTodo: async () => {
    if (state.error) throw state.error;
    return state.load;
  },
}));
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

const dbRows = () => (state.load as { rows: unknown[] }).rows;
type AnyElement = ReactElement<Record<string, unknown>>;
const open = async (params: { account?: string }) => (await WorkbenchPage({ searchParams: Promise.resolve(params) })) as AnyElement;
/** 頁面包在一個 async 元件裡，直接呼叫它取得結果。 */
const openNext = async (account?: string) => {
  const wrapper = await open({ account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<MyTodoProps>;
};

beforeEach(() => {
  state.error = null;
  state.load = { kind: 'ok', rows: [] };
});

describe('首頁', () => {
  it('沒帶 account 時讀資料庫：列來自資料庫的載入，沒有示範帳號', async () => {
    state.load = {
      kind: 'ok',
      rows: [{ id: 'r1', caseId: 'C1', group: 'myTurn', kind: 'case', action: '準備住宅租賃契約書', subject: '租賃案件', place: '示範大樓', waitingFor: null, dueLabel: '期限', dueDate: null, dueText: null, basis: null, facts: [] }],
    };
    const el = await openNext();
    expect(el.type).toBe(MyTodo);
    expect(el.props.rows).toBe(dbRows());
    const html = renderToStaticMarkup(createElement(MyTodo, el.props));
    expect(html).toContain('準備住宅租賃契約書');
    expect(html).not.toContain('示範資料');
  });

  it('讀資料庫時，不是組織身分（沒有待辦可看）顯示說明，不顯示清單', async () => {
    state.load = { kind: 'forbidden' };
    const el = await openNext();
    expect(el.type).not.toBe(MyTodo);
    expect(renderToStaticMarkup(el)).toContain('目前的身分沒有待辦');
  });

  it('account 選示範資料的帳號，不認得的用第一個', async () => {
    const el = await openNext('lin@example.com');
    expect(el.type).toBe(MyTodo);
    expect(el.props.rows).toEqual(demoTodoRows('lin@example.com', taipeiDateOf(new Date()) as SpecDate));
    expect((await openNext('nobody')).props.rows).toEqual(demoTodoRows('a.pm1@example.com', taipeiDateOf(new Date()) as SpecDate));
    expect(renderToStaticMarkup(createElement(MyTodo, el.props))).toContain('簽署房屋委託租賃契約書');
  });

  it('沒有登入時導向登入頁，登入後回到原網址（讀資料庫與示範資料都是）', async () => {
    state.error = new Unauthenticated();
    await expect(openNext()).rejects.toThrow('redirect:/login?next=%2F');
    await expect(openNext('lin@example.com')).rejects.toThrow('redirect:/login?next=%2F%3Faccount%3Dlin%2540example.com');
  });

  it('示範環境以外忽略 account，讀資料庫（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const el = await openNext('lin@example.com');
      expect(el.props.rows).toBe(dbRows());
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
