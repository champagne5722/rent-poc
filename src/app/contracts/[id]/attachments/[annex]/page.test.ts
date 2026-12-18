// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractAnnexNext, { type ContractAnnexNextProps } from '@/components/contract-annex/ContractAnnexNext';
import { Unauthenticated } from '@/lib/request-context';
import ContractAnnexPage from './page';

// 包租契約書附件的頁面（#862）：只有新版（ui=next），要登入，附件只有 condition 與 repair 兩種。

const state = vi.hoisted(() => ({ error: null as Error | null }));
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

const open = async (id: string, annex: string, searchParams: { ui?: string; account?: string } = { ui: 'next' }) =>
  (await ContractAnnexPage({ params: Promise.resolve({ id, annex }), searchParams: Promise.resolve(searchParams) })) as ReactElement<ContractAnnexNextProps>;

beforeEach(() => {
  state.error = null;
});

describe('合約附件頁', () => {
  it('ui=next 的附件一與附件三：帶出這份附件與看得到它的帳號', async () => {
    const el = await open('P-03', 'condition', { ui: 'next', account: 'b.pm@example.com' });
    expect(el.type).toBe(ContractAnnexNext);
    expect(el.props.account).toBe('b.pm@example.com');
    expect(el.props.view.number).toBe('附件一');
    expect(el.props.view.editable).toBe(true);
    expect(el.props.accounts.map((a) => a.email)).toContain('b.pm@example.com');
    expect((await open('P-04', 'repair')).props.view).toMatchObject({ number: '附件三', editable: false });
  });

  it('沒帶 account 時用第一個看得到的帳號', async () => {
    const el = await open('P-05', 'condition');
    expect(el.props.account).toBe(el.props.accounts[0].email);
  });

  it('沒有 ui=next、附件種類不認得、案件沒有附件、帳號看不到，都是找不到', async () => {
    await expect(open('P-03', 'condition', {})).rejects.toThrow('not-found');
    await expect(open('P-03', 'annex-two')).rejects.toThrow('not-found');
    await expect(open('L-05b', 'condition')).rejects.toThrow('not-found');
    await expect(open('P-01', 'repair')).rejects.toThrow('not-found');
    await expect(open('P-03', 'condition', { ui: 'next', account: 'a.admin@example.com' })).rejects.toThrow('not-found');
    await expect(open('P-03', 'condition', { ui: 'next', account: 'nobody@example.com' })).rejects.toThrow('not-found');
  });

  it('沒登入時導到登入頁，登入後回到這一頁', async () => {
    state.error = new Unauthenticated();
    await expect(open('P-03', 'repair')).rejects.toThrow('redirect:/login?next=%2Fcontracts%2FP-03%2Fattachments%2Frepair%3Fui%3Dnext');
  });
});
