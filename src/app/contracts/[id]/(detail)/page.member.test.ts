// @vitest-environment node
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import ContractDocMember from '@/components/contract-doc/ContractDocMember';
import type { ContractDocLoad } from '@/lib/contract-doc/load';
import ContractDetailPage from './page';

// 文件頁的案件成員縮減檢視（#952）：載入結果是 member 時畫縮減檢視；讀不到時與合約不存在相同，都是 notFound。
const state = vi.hoisted(() => ({ doc: { kind: 'not_found' } as ContractDocLoad }));
vi.mock('@/lib/current-request-context', () => ({ requestContext: async () => ({ kind: 'org' }) }));
vi.mock('@/lib/contract-doc/load', () => ({ loadContractDoc: async () => state.doc }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('not-found');
  },
}));

const ID = '01HZ0000000000000000ABCDEF';
const open = () => ContractDetailPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) }) as Promise<ReactElement<{ doc: unknown }>>;

describe('文件頁：案件成員', () => {
  it('member 畫縮減檢視', async () => {
    const doc = { id: ID } as never;
    state.doc = { kind: 'member', doc };
    const el = await open();
    expect(el.type).toBe(ContractDocMember);
    expect(el.props.doc).toBe(doc);
  });

  it('讀不到是找不到', async () => {
    state.doc = { kind: 'not_found' };
    await expect(open()).rejects.toThrow('not-found');
  });
});
