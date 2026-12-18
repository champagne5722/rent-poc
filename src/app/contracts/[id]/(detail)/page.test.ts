// @vitest-environment node
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDetail from '@/components/ContractDetail';
import ContractDocNext, { type ContractDocNextProps } from '@/components/contract-doc/ContractDocNext';
import type { ContractDocLoad } from '@/lib/contract-doc/load';
import { Unauthenticated } from '@/lib/request-context';
import ContractDetailPage from './page';
import ForbiddenDetail from './ForbiddenDetail';

// 合約詳情（#875、#914）：不帶參數是舊版，ui=next 是新版的文件頁；兩者都要登入。
// 網址是合約的 ID 時讀資料庫，是示範資料的案件代號時仍是示範資料。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false, doc: { kind: 'not_found' } as ContractDocLoad, loaded: [] as string[] }));
const CONTRACT_ID = '01HZ0000000000000000ABCDEF';
vi.mock('@/lib/contract-detail-load', () => ({ loadContractDetail: async () => ({ kind: 'ok', contract: { id: 'x' } }) }));
vi.mock('@/lib/current-request-context', () => ({
  requestContext: async () => {
    if (state.error) throw state.error;
    return { kind: 'org' };
  },
}));
vi.mock('@/lib/contract-doc/load', () => ({
  loadContractDoc: async (id: string) => {
    state.loaded.push(id);
    if (state.error) throw state.error;
    return state.doc;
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
  state.doc = { kind: 'not_found' };
  state.loaded = [];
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
    expect(el.props.accounts!.map((a) => a.email)).toContain('d.admin@example.com');
    expect(el.props.accounts!.map((a) => a.email)).not.toContain('a.admin@example.com');
    expect(renderToStaticMarkup(createElement(ContractDocNext, el.props))).toContain('示範資料');
  });

  it('示範資料的包租案件帶附件區段的兩個連結；其他案件不帶', async () => {
    expect((await openNext('P-04')).props.doc.attachments?.map((a) => a.kind)).toEqual(['condition', 'repair']);
    expect((await openNext('L-04', 'd.admin@example.com')).props.doc.attachments).toBeNull();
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
    expect(el.props.account).toBe(el.props.accounts![0].email);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一份文件', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('L-04')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FL-04%3Fui%3Dnext');
  });

  it('示範資料的案件代號不讀資料庫', async () => {
    await openNext('L-04', 'd.admin@example.com');
    expect(state.loaded).toEqual([]);
  });
});

describe('合約詳情頁：ui=next 且網址是合約的 ID（#914）', () => {
  const view = { id: CONTRACT_ID, documentName: '住宅租賃契約書' } as never;

  it('讀資料庫，照實顯示：沒有示範帳號，也沒有示範資料標記', async () => {
    state.doc = { kind: 'ok', doc: view };
    const el = (await open(CONTRACT_ID, { ui: 'next' })) as unknown as ReactElement<ContractDocNextProps>;
    expect(state.loaded).toEqual([CONTRACT_ID]);
    expect(el.type).toBe(ContractDocNext);
    expect(el.props.doc).toBe(view);
    expect(el.props.account).toBeUndefined();
    expect(el.props.accounts).toBeUndefined();
  });

  it('帶了 account 也不理它：資料庫的合約不看示範帳號', async () => {
    state.doc = { kind: 'ok', doc: view };
    const el = (await open(CONTRACT_ID, { ui: 'next', account: 'd.admin@example.com' })) as unknown as ReactElement<ContractDocNextProps>;
    expect(el.props.account).toBeUndefined();
  });

  it('讀不到（別的組織、不存在、沒有權限）是找不到', async () => {
    state.doc = { kind: 'not_found' };
    await expect(open(CONTRACT_ID, { ui: 'next' })).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
  });

  it('不是組織身分時顯示沒有權限的畫面', async () => {
    state.doc = { kind: 'forbidden' };
    expect((await open(CONTRACT_ID, { ui: 'next' })).type).toBe(ForbiddenDetail);
  });

  it('沒有案件的舊合約沒有麵包屑，改用舊版', async () => {
    state.doc = { kind: 'no_case' };
    expect((await open(CONTRACT_ID, { ui: 'next' })).type).toBe(ContractDetail);
  });

  it('沒有登入時導向登入頁，登入後回到新版的同一份合約', async () => {
    state.error = new Unauthenticated();
    await expect(open(CONTRACT_ID, { ui: 'next' })).rejects.toThrow(`redirect:/login?next=%2Fcontracts%2F${CONTRACT_ID}%3Fui%3Dnext`);
  });
});
