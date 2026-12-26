// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDocNext, { type ContractDocNextProps } from '@/components/contract-doc/ContractDocNext';
import type { ContractDocLoad } from '@/lib/contract-doc/load';
import { Unauthenticated } from '@/lib/request-context';
import ContractDetailPage from './page';
import ForbiddenDetail from './ForbiddenDetail';

// 文件頁（#875、#914、#955、#986）：新版是唯一的畫面（不帶 ui=next），要登入，一律讀資料庫。
// 網址是合約的 ID；不是 ID 的網址是找不到，網址上的 ?account= 不理它。

const state = vi.hoisted(() => ({ error: null as Error | null, notFound: false, doc: { kind: 'not_found' } as ContractDocLoad, loaded: [] as string[] }));
const CONTRACT_ID = '01HZ0000000000000000ABCDEF';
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
const open = async (id: string, searchParams: { notice?: string } = {}) => (await ContractDetailPage({ params: params(id), searchParams: Promise.resolve(searchParams) })) as AnyElement;

beforeEach(() => {
  state.error = null;
  state.notFound = false;
  state.doc = { kind: 'not_found' };
  state.loaded = [];
});

describe('合約詳情頁：不是合約 ID 的網址（#986）', () => {
  it('舊的示範代號：已登入是找不到，未登入先導向登入；都不讀資料庫', async () => {
    for (const code of ['L-04', 'P-04', 'nope']) {
      await expect(open(code)).rejects.toThrow('not-found');
    }
    expect(state.notFound).toBe(true);
    expect(state.loaded).toEqual([]);
    state.error = new Unauthenticated();
    await expect(open('L-04')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FL-04');
  });
});

describe('文件頁：網址是合約的 ID（#914）', () => {
  const view = { id: CONTRACT_ID, documentName: '住宅租賃契約書' } as never;

  it('讀資料庫，照實顯示：沒有示範帳號，也沒有示範資料標記', async () => {
    state.doc = { kind: 'ok', doc: view };
    const el = (await open(CONTRACT_ID)) as unknown as ReactElement<ContractDocNextProps>;
    expect(state.loaded).toEqual([CONTRACT_ID]);
    expect(el.type).toBe(ContractDocNext);
    expect(el.props.doc).toBe(view);
  });

  it('網址帶了 account 也不理它：不看示範帳號，頁面不接這個參數', async () => {
    state.doc = { kind: 'ok', doc: view };
    const wrapper = (await ContractDetailPage({ params: params(CONTRACT_ID), searchParams: Promise.resolve({ account: 'd.admin@example.com' } as never) })) as unknown as ReactElement<ContractDocNextProps>;
    expect(wrapper.props.doc).toBe(view);
    expect(Object.keys(wrapper.props).sort()).toEqual(['doc', 'notice']);
  });

  it('契約書已送出、附件二沒有送出（#1672）：頁面寫出原因與下一步；不認得的代碼不顯示', async () => {
    state.doc = { kind: 'ok', doc: view };
    const noticeOf = async (notice: string) => ((await open(CONTRACT_ID, { notice })) as unknown as ReactElement<ContractDocNextProps>).props.notice;
    expect(await noticeOf('consent_source_changed')).toBe('包租契約書送出之後已撤回、被拒簽或換成新的一份，附件二（轉租同意確認書）沒有送出。附件二會和新的契約書一起送出');
    expect(await noticeOf('consent_already_sent')).toMatch(/契約書已送出.*請到案件頁確認/);
    expect(await noticeOf('consent_unsent')).toMatch(/請到案件頁重送附件二/);
    expect(await noticeOf('sent')).toMatch(/已送簽/);
    expect(await noticeOf('voided')).toBe('合約已撤回。要修改內容，請複製為新草稿');
    expect(await noticeOf('voided_copy_closed')).toBe('合約已撤回');
    expect(await noticeOf('toString')).toBeUndefined();
  });

  it('讀不到（別的組織、不存在、沒有權限）是找不到', async () => {
    state.doc = { kind: 'not_found' };
    await expect(open(CONTRACT_ID)).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
  });

  it('不是組織身分時顯示沒有權限的畫面', async () => {
    state.doc = { kind: 'forbidden' };
    expect((await open(CONTRACT_ID)).type).toBe(ForbiddenDetail);
  });

  it('沒有案件的合約是找不到：舊版不再有路由，正式流程也不會建出沒有案件的合約（#955）', async () => {
    state.doc = { kind: 'no_case' };
    await expect(open(CONTRACT_ID)).rejects.toThrow('not-found');
    expect(state.notFound).toBe(true);
  });

  it('沒有登入時導向登入頁，登入後回到同一份合約', async () => {
    state.error = new Unauthenticated();
    await expect(open(CONTRACT_ID)).rejects.toThrow(`redirect:/login?next=%2Fcontracts%2F${CONTRACT_ID}`);
  });
});
