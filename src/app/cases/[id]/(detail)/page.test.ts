// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CaseDetailNext, { type CaseDetailNextProps } from '@/components/case-detail/CaseDetailNext';
import { Unauthenticated } from '@/lib/request-context';
import CaseDetailPage from './page';
import ForbiddenDetail from './ForbiddenDetail';
import Loading from './loading';
import CaseNotFound from './not-found';

// 案件詳情（#874、#955、#986）：新版是唯一的畫面（不帶 ui=next），要登入。一律讀資料庫，不讀示範資料，也不讀 ?account=。

const state = vi.hoisted(() => ({ error: null as Error | null, loadError: null as Error | null, notFound: false, next: null as unknown, loads: 0 }));
vi.mock('@/lib/case-detail/server', () => ({
  loadCaseDetailNext: async () => {
    state.loads += 1;
    if (state.error) throw state.error;
    if (state.loadError) throw state.loadError;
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
  notFound: () => {
    state.notFound = true;
    throw new Error('not-found');
  },
  // Next 自己的控制流程例外（redirect、notFound）交還給 Next，不當成讀取失敗
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && (error.message === 'not-found' || error.message.startsWith('redirect:'))) throw error;
  },
  useRouter: () => ({ push: () => undefined }),
}));

type AnyElement = ReactElement<Record<string, unknown>>;
const params = (id: string) => Promise.resolve({ id });
// 頁面不再讀 searchParams；測試仍照 Next 的呼叫方式傳進去，確認它沒有作用
const open = async (id: string, searchParams: { account?: string } = {}) =>
  (await (CaseDetailPage as (p: unknown) => Promise<AnyElement>)({ params: params(id), searchParams: Promise.resolve(searchParams) })) as AnyElement;
const openNext = async (id: string, account?: string) => {
  const wrapper = await open(id, { account });
  return (await (wrapper.type as (p: unknown) => Promise<AnyElement>)(wrapper.props)) as unknown as ReactElement<CaseDetailNextProps>;
};

beforeEach(() => {
  state.error = null;
  state.loadError = null;
  state.notFound = false;
  state.next = null;
  state.loads = 0;
});

const REAL_ID = '01HZX0000000000000000000AB';
const realDetail = { id: REAL_ID, title: '臺北市大安區測試路 1 號', caseName: '租賃案件', stateLabel: '草稿', host: '甲管理公司', nextStep: { headline: '先確認當事人', owner: null, tone: 'neutral' }, prerequisites: [], progress: { done: 0, total: 1 }, signingItems: [], otherItems: [], facts: [], scope: 'host' };

describe('案件詳情頁：編號不是資料庫的案件編號（#986）', () => {
  // 示範代號不再有示範資料可讀：沒登入導向登入，已登入是找不到；不得送進資料庫查詢
  it('已登入時，示範代號與任意字串都是找不到，不查資料庫；帶 ?account= 也一樣', async () => {
    state.next = { kind: 'ok', detail: realDetail };
    for (const id of ['L-04', 'nope']) {
      for (const account of [undefined, 'd.admin@example.com', 'nobody@example.com']) {
        state.notFound = false;
        state.loads = 0;
        await expect(openNext(id, account), `${id} ${account}`).rejects.toThrow('not-found');
        expect(state.notFound).toBe(true);
        expect(state.loads).toBe(0);
      }
    }
  });

  it('示範環境以外也是找不到', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await expect(openNext('L-04', 'd.admin@example.com')).rejects.toThrow('not-found');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('沒有登入時導向登入頁，登入後回到同一件案件（網址不帶 account）', async () => {
    state.error = new Unauthenticated();
    await expect(openNext('L-04')).rejects.toThrow('redirect:/login?next=%2Fcases%2FL-04');
    await expect(openNext('L-04', 'd.admin@example.com')).rejects.toThrow('redirect:/login?next=%2Fcases%2FL-04');
    expect(state.loads).toBe(0);
  });
});

describe('案件詳情頁：真實案件（#913）', () => {
  it('網址的編號是資料庫的案件編號時，讀資料庫：不標示範資料，沒有帳號切換', async () => {
    state.next = { kind: 'ok', detail: realDetail };
    const el = await openNext(REAL_ID);
    expect(el.type).toBe(CaseDetailNext);
    // 改寫（#1394）：props 多了載入中、找不到等狀況，detail 可能沒有，所以用 ?.
    expect(el.props.detail?.id).toBe(REAL_ID);
    // 頁籤內容（#1040）：真實案件帶 panes
    expect(Object.keys(el.props)).toEqual(['detail', 'panes']);
  });

  it('帶 ?account= 與沒帶的結果相同（不再切換示範帳號）', async () => {
    state.next = { kind: 'ok', detail: realDetail };
    const plain = await openNext(REAL_ID);
    const withAccount = await openNext(REAL_ID, 'd.admin@example.com');
    expect(withAccount.props).toEqual(plain.props);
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

  it('沒有登入時導向登入頁，登入後回到同一件案件', async () => {
    state.error = new Unauthenticated();
    await expect(openNext(REAL_ID)).rejects.toThrow(`redirect:/login?next=%2Fcases%2F${REAL_ID}`);
  });
});

describe('案件詳情頁的每一種狀況都用同一個頁面元件畫（官方外框，#1394）', () => {
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

  it('沒有權限：ForbiddenDetail 是官方外框裡的同一個詳情元件', () => {
    const el = (ForbiddenDetail as () => ReactElement<CaseDetailNextProps>)();
    expect(el.type).toBe(CaseDetailNext);
    expect(el.props).toEqual({ status: 'forbidden' });
  });

  it('找不到案件：not-found 是同一個詳情元件', () => {
    const el = (CaseNotFound as () => ReactElement<CaseDetailNextProps>)();
    expect(el.type).toBe(CaseDetailNext);
    expect(el.props).toEqual({ status: 'not_found' });
  });

  it('載入中：loading 是同一個詳情元件的骨架', () => {
    const el = (Loading as () => ReactElement<CaseDetailNextProps>)();
    expect(el.type).toBe(CaseDetailNext);
    expect(el.props).toEqual({ status: 'loading' });
  });

  it('讀取失敗：顯示載入失敗與重新載入，不是整頁錯誤；原因留在伺服器的紀錄', async () => {
    const spy = quiet();
    try {
      state.loadError = new Error('db down');
      const el = await openNext(REAL_ID);
      expect(el.type).toBe(CaseDetailNext);
      expect(el.props).toEqual({ status: 'error', caseId: REAL_ID });
      expect(spy).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });
});
