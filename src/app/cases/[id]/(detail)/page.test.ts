// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CaseDetail from '@/components/CaseDetail';
import CaseDetailNext, { type CaseDetailNextProps } from '@/components/case-detail/CaseDetailNext';
import { Unauthenticated } from '@/lib/request-context';
import CaseDetailPage from './page';
import ForbiddenDetail from './ForbiddenDetail';

// 案件詳情（#874）：不帶參數是舊版，ui=next 是新版的案件詳情；兩者都要登入。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false, next: null as unknown }));
vi.mock('@/lib/case-detail/server', () => ({
  loadCaseDetailNext: async () => {
    if (state.error) throw state.error;
    return state.next;
  },
}));
vi.mock('@/lib/case-detail-load', () => ({ loadCaseDetail: async () => ({ kind: 'ok', members: [], contracts: [], events: [], caseRow: { id: 'x' } }) }));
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
const params = (id: string) => Promise.resolve({ id });
const open = async (id: string, searchParams: { ui?: string; account?: string } = {}) => (await CaseDetailPage({ params: params(id), searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (id: string, account?: string) => {
  const wrapper = await open(id, { ui: 'next', account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<CaseDetailNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.notFound = false;
  state.next = null;
});

const REAL_ID = '01HZX0000000000000000000AB';
const realDetail = { id: REAL_ID, title: '臺北市大安區測試路 1 號', caseName: '租賃案件', stateLabel: '草稿', host: '甲管理公司', nextStep: { headline: '先確認當事人', owner: null, tone: 'neutral' }, prerequisites: [], progress: { done: 0, total: 1 }, signingItems: [], otherItems: [], facts: [], scope: 'host' };

describe('案件詳情頁', () => {
  it('不帶 ui=next 時仍是舊版', async () => {
    expect((await open('01ABC')).type).toBe(CaseDetail);
  });

  it('ui=next 是新版：account 選示範帳號，帶出這一件案件的詳情與看得到它的帳號', async () => {
    const el = await openNext('L-04', 'd.admin@example.com');
    expect(el.type).toBe(CaseDetailNext);
    expect(el.props.account).toBe('d.admin@example.com');
    expect(el.props.detail.id).toBe('L-04');
    expect(el.props.accounts?.map((a) => a.email)).toContain('d.admin@example.com');
    expect(el.props.accounts?.map((a) => a.email)).not.toContain('a.admin@example.com');
    expect(renderToStaticMarkup(createElement(CaseDetailNext, el.props))).toContain('住宅租賃契約書');
  });

  it('帳號看不到這件案件、或沒有這件案件時，是找不到', async () => {
    await expect(openNext('L-04', 'a.admin@example.com')).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
    await expect(openNext('nope', 'a.admin@example.com')).rejects.toThrow('not-found');
  });

  it('沒帶 account 時，預設帳號看不到的案件改用第一個看得到的帳號', async () => {
    const el = await openNext('L-04');
    expect(el.props.detail.id).toBe('L-04');
    expect(el.props.account).toBe(el.props.accounts?.[0].email);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一件案件', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('L-04')).rejects.toThrow('redirect:/login?next=%2Fcases%2FL-04%3Fui%3Dnext');
  });
});

describe('案件詳情頁：真實案件（#913）', () => {
  it('網址的編號是資料庫的案件編號時，讀資料庫：不標示範資料，沒有帳號切換', async () => {
    state.next = { kind: 'ok', detail: realDetail };
    const el = await openNext(REAL_ID);
    expect(el.type).toBe(CaseDetailNext);
    expect(el.props.detail.id).toBe(REAL_ID);
    expect(el.props.accounts).toBeUndefined();
    expect(el.props.account).toBeUndefined();
  });

  it('資料庫沒有這件案件、或這個身分看不到，是找不到', async () => {
    state.next = { kind: 'not_found' };
    await expect(openNext(REAL_ID)).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
  });

  it('不是組織身分時顯示沒有權限的畫面', async () => {
    state.next = { kind: 'forbidden' };
    const el = await openNext(REAL_ID);
    expect(el.type).toBe(ForbiddenDetail);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一件案件', async () => {
    state.error = new Unauthenticated();
    await expect(openNext(REAL_ID)).rejects.toThrow(`redirect:/login?next=%2Fcases%2F${REAL_ID}%3Fui%3Dnext`);
  });
});
