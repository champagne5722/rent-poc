// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractAnnexNext, { type ContractAnnexNextProps } from '@/components/contract-annex/ContractAnnexNext';
import { Unauthenticated } from '@/lib/request-context';
import ContractAnnexPage from './page';

// 包租契約書附件的頁面（#862、#986）：只有新版（不帶 ui=next，#955），要登入，一律讀資料庫，附件只有 condition 與 repair 兩種。

const state = vi.hoisted(() => ({ error: null as Error | null, load: { kind: 'not_found' } as { kind: string; view?: unknown } }));
vi.mock('@/lib/contract-annex/load', () => ({ loadContractAnnex: async () => {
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
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('not-found');
  },
  useRouter: () => ({ push: () => undefined }),
}));

const ID = '01MA4FXRTRGWEK94AB89JETDXF';
const open = async (id: string, annex: string) => (await ContractAnnexPage({ params: Promise.resolve({ id, annex }) })) as unknown as ReactElement<{ id: string; annex: string }>;
const render = async (id: string, annex: string) => {
  const wrapper = await open(id, annex);
  return (await (wrapper.type as (p: unknown) => Promise<ReactElement<ContractAnnexNextProps>>)(wrapper.props));
};

beforeEach(() => {
  state.error = null;
  state.load = { kind: 'not_found' };
});

describe('合約附件頁', () => {
  it('附件種類不認得、網址不是合約 ID（舊的案件代號），都是找不到，不讀資料庫（#986）', async () => {
    await expect(open(ID, 'annex-two')).rejects.toThrow('not-found');
    for (const code of ['P-03', 'P-04', 'L-05b']) await expect(open(code, 'condition')).rejects.toThrow('not-found');
  });

  it('合約的 ID：載入得到就用資料庫的資料，頁面只傳畫面資料，不傳示範旗標或示範帳號', async () => {
    state.load = { kind: 'ok', view: { id: ID, kind: 'repair' } };
    const el = await render(ID, 'repair');
    expect(el.type).toBe(ContractAnnexNext);
    expect(Object.keys(el.props).sort()).toEqual(['view']);
    expect(el.props.view).toBe(state.load.view);
  });

  it('找不到是找不到；不是組織身分時顯示沒有權限的畫面', async () => {
    state.load = { kind: 'not_found' };
    await expect(render(ID, 'repair')).rejects.toThrow('not-found');
    state.load = { kind: 'forbidden' };
    expect((await render(ID, 'repair')).type).not.toBe(ContractAnnexNext);
  });

  it('網址不是合約 ID 時，未登入先導向登入，登入後回到這一頁', async () => {
    state.error = new Unauthenticated();
    await expect(open('P-03', 'repair')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FP-03%2Fattachments%2Frepair');
  });

  it('沒登入時導到登入頁，登入後回到這一頁', async () => {
    state.error = new Unauthenticated();
    await expect(render(ID, 'condition')).rejects.toThrow(`redirect:/login?next=${encodeURIComponent(`/contracts/${ID}/attachments/condition`)}`);
  });
});
