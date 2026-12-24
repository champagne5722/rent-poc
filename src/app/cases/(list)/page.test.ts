// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CaseListPage, { type CaseListPageProps } from '@/components/case-list/CaseListPage';
import { Unauthenticated } from '@/lib/request-context';
import CasesPage from './page';

// 案件列表（#872、#955、#987、#1392）：新版是唯一的畫面（不帶 ui=next），資料只來自資料庫（#911）；網址的 account 不再切換成示範資料。要登入。

const state = vi.hoisted(() => ({ canCreate: true as boolean | Error, error: null as Error | null, next: { kind: 'ok', rows: [{ id: 'DB1' }] } as unknown }));
/** Next 自己的控制流程例外（redirect、notFound、動態渲染的訊號）。頁面不得把它們當成讀取失敗。 */
const NEXT_INTERNAL = vi.hoisted(() => Object.assign(new Error('NEXT_INTERNAL'), { digest: 'NEXT_INTERNAL' }));
vi.mock('@/lib/case-list/load', () => ({
  loadCaseListNext: async () => {
    if (state.error) throw state.error;
    return state.next;
  },
}));
vi.mock('@/lib/case-create/can-create', () => ({
  loadCanCreateCase: async () => {
    if (state.canCreate instanceof Error) throw state.canCreate;
    return state.canCreate;
  },
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  unstable_rethrow: (error: unknown) => {
    if (error === NEXT_INTERNAL) throw error;
  },
  useRouter: () => ({ push: () => undefined }),
}));

// 頁面不讀網址參數；測試仍帶 account，確認它不影響結果
const open = async (account?: string) =>
  (await (CasesPage as unknown as (p: unknown) => Promise<ReactElement<CaseListPageProps>>)({ searchParams: Promise.resolve({ account }) })) as ReactElement<CaseListPageProps>;

beforeEach(() => {
  state.error = null;
  state.canCreate = true;
  state.next = { kind: 'ok', rows: [{ id: 'DB1' }] };
});

describe('案件列表頁', () => {
  it('讀資料庫：列來自載入結果，頁面只傳列，不傳示範帳號', async () => {
    const el = await open();
    expect(el.type).toBe(CaseListPage);
    expect(el.props.rows).toEqual([{ id: 'DB1' }]);
    expect(Object.keys(el.props)).toEqual(['rows', 'canCreate']);
  });

  it('網址帶 account 也讀資料庫，不顯示示範資料，示範環境與其他環境一樣（#987）', async () => {
    for (const nodeEnv of ['test', 'production']) {
      vi.stubEnv('NODE_ENV', nodeEnv);
      try {
        const el = await open('lin@example.com');
        expect(el.type).toBe(CaseListPage);
        expect(el.props.rows).toEqual([{ id: 'DB1' }]);
        expect(Object.keys(el.props)).toEqual(['rows', 'canCreate']);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });

  it('唯讀成員：把「不能建立案件」交給列表，對話框寫出權限不足（#1249）', async () => {
    state.canCreate = false;
    expect((await open()).props.canCreate).toBe(false);
  });

  it('不是組織身分或沒有權限時顯示沒有權限（官方外框裡的同一個列表元件，#1392）', async () => {
    state.next = { kind: 'forbidden' };
    const el = await open();
    expect(el.type).toBe(CaseListPage);
    expect(el.props).toEqual({ forbidden: true });
  });

  it('讀取失敗時顯示載入失敗的畫面，不是整頁錯誤（#1392）', async () => {
    state.error = new Error('db down');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const el = await open();
      expect(el.type).toBe(CaseListPage);
      expect(el.props).toEqual({ status: 'error' });
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('讀取能不能新增案件失敗時，也是載入失敗的畫面（#1392）', async () => {
    state.canCreate = new Error('db down');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await open()).props).toEqual({ status: 'error' });
    } finally {
      spy.mockRestore();
    }
  });

  it('Next 自己的控制流程例外照樣往外丟，不當成讀取失敗', async () => {
    state.error = NEXT_INTERNAL;
    await expect(open()).rejects.toBe(NEXT_INTERNAL);
  });

  it('沒有登入時導向登入，登入後回到原網址', async () => {
    state.error = new Unauthenticated();
    await expect(open()).rejects.toThrow('redirect:/login?next=%2Fcases');
  });
});
