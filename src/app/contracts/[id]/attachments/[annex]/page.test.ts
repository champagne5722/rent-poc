// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractAnnexNext, { type ContractAnnexNextProps } from '@/components/contract-annex/ContractAnnexNext';
import { Unauthenticated } from '@/lib/request-context';
import ContractAnnexPage from './page';

// 包租契約書附件的頁面（#862）：只有新版（不帶 ui=next，#955），要登入，附件只有 condition 與 repair 兩種。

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

const open = async (id: string, annex: string, searchParams: { account?: string } = {}) =>
  (await ContractAnnexPage({ params: Promise.resolve({ id, annex }), searchParams: Promise.resolve(searchParams) })) as ReactElement<ContractAnnexNextProps>;

beforeEach(() => {
  state.error = null;
  state.load = { kind: 'not_found' };
});

describe('合約附件頁', () => {
  it('附件一與附件三：帶出這份附件與看得到它的帳號', async () => {
    const el = await open('P-03', 'condition', { account: 'b.pm@example.com' });
    expect(el.type).toBe(ContractAnnexNext);
    expect(el.props.account).toBe('b.pm@example.com');
    expect(el.props.view.number).toBe('附件一');
    expect(el.props.view.editable).toBe(true);
    expect(el.props.accounts!.map((a) => a.email)).toContain('b.pm@example.com');
    expect((await open('P-04', 'repair')).props.view).toMatchObject({ number: '附件三', editable: false });
  });

  it('沒帶 account 時用第一個看得到的帳號', async () => {
    const el = await open('P-05', 'condition');
    expect(el.props.account).toBe(el.props.accounts![0].email);
  });

  it('附件種類不認得、案件沒有附件、帳號看不到，都是找不到', async () => {
    await expect(open('P-03', 'annex-two')).rejects.toThrow('not-found');
    await expect(open('L-05b', 'condition')).rejects.toThrow('not-found');
    await expect(open('P-01', 'repair')).rejects.toThrow('not-found');
    await expect(open('P-03', 'condition', { account: 'a.admin@example.com' })).rejects.toThrow('not-found');
    await expect(open('P-03', 'condition', { account: 'nobody@example.com' })).rejects.toThrow('not-found');
  });

  it('沒登入時導到登入頁，登入後回到這一頁', async () => {
    state.error = new Unauthenticated();
    await expect(open('P-03', 'repair')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FP-03%2Fattachments%2Frepair');
  });

  it('合約的 ID（資料庫）：載入得到就用資料庫的資料，沒有示範標示；找不到是找不到', async () => {
    const id = '01MA4FXRTRGWEK94AB89JETDXF';
    state.load = { kind: 'ok', view: { id, kind: 'repair' } };
    const wrapper = (await open(id, 'repair')) as unknown as ReactElement<{ id: string; annex: string }>;
    const el = (await (wrapper.type as (p: unknown) => Promise<ReactElement<ContractAnnexNextProps>>)(wrapper.props));
    expect(el.type).toBe(ContractAnnexNext);
    expect(el.props.demo).toBe(false);
    state.load = { kind: 'not_found' };
    const missing = (await open(id, 'repair')) as unknown as ReactElement<{ id: string; annex: string }>;
    await expect((missing.type as (p: unknown) => Promise<unknown>)(missing.props)).rejects.toThrow('not-found');
  });

  it('示範環境以外，案件代號的附件是找不到（#955）', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await expect(open('P-03', 'condition', { account: 'b.pm@example.com' })).rejects.toThrow('not-found');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('合約的 ID 沒登入時導到登入頁', async () => {
    const id = '01MA4FXRTRGWEK94AB89JETDXF';
    state.error = new Unauthenticated();
    const wrapper = (await open(id, 'condition')) as unknown as ReactElement<{ id: string; annex: string }>;
    await expect((wrapper.type as (p: unknown) => Promise<unknown>)(wrapper.props)).rejects.toThrow(`redirect:/login?next=${encodeURIComponent(`/contracts/${id}/attachments/condition`)}`);
  });
});
