// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractDraftForm from '@/components/contract-draft/ContractDraftForm';
import type { DraftEditLoad } from '@/lib/contract-draft/load';
import { Unauthenticated } from '@/lib/request-context';
import EditContractPage from './page';
import ForbiddenDetail from '../(detail)/ForbiddenDetail';

// 草稿續編頁（#949）：要登入；找不到、別組織與沒權限對外同一個結果；沒有寫入權限的人導回文件頁。

const ID = '01HZ0000000000000000ABCDEF';
const state = vi.hoisted(() => ({ result: { kind: 'not_found' } as DraftEditLoad, error: null as Error | null, loaded: [] as string[] }));
vi.mock('@/lib/contract-draft/load', () => ({
  loadDraftEdit: async (id: string) => {
    state.loaded.push(id);
    if (state.error) throw state.error;
    return state.result;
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

const view = (canWrite: boolean) =>
  ({ kind: 'ok', view: { contract: { id: ID, contract_type: 'lease', status: 'draft', fields: {}, review_delivered_on: null }, documentName: '住宅租賃契約書', statusLabel: '草稿', mandateItems: null, caseId: 'K1', caseTitle: '大安套房', caseName: '租賃案件', canWrite, canAssignPractitioners: canWrite } }) as unknown as DraftEditLoad;

const open = (id = ID) => EditContractPage({ params: Promise.resolve({ id }) });

beforeEach(() => {
  state.result = { kind: 'not_found' };
  state.error = null;
  state.loaded = [];
});

describe('草稿續編頁', () => {
  it('有寫入權限：畫出續編表單，帶合約、文件名與案件', async () => {
    state.result = view(true);
    const el = (await open()) as ReactElement<Record<string, unknown>>;
    expect(el.type).toBe(ContractDraftForm);
    expect(el.props.documentName).toBe('住宅租賃契約書');
    expect(el.props.caseId).toBe('K1');
    // 能不能指派執業人員由載入決定，頁面原樣交給表單（#1282）
    expect(el.props.canAssignPractitioners).toBe(true);
  });

  it('沒有寫入權限（viewer、案件成員）：導回文件頁', async () => {
    state.result = view(false);
    await expect(open()).rejects.toThrow(`redirect:/contracts/${ID}`);
  });

  it('找不到：notFound，與別的組織、沒有權限同一個結果', async () => {
    await expect(open()).rejects.toThrow('not-found');
  });

  it('不是組織身分：禁止畫面', async () => {
    state.result = { kind: 'forbidden' };
    expect((await open()) as ReactElement).toMatchObject({ type: ForbiddenDetail });
  });

  it('沒登入：導向登入頁，登入後回到續編頁', async () => {
    state.error = new Unauthenticated();
    await expect(open()).rejects.toThrow(`redirect:/login?next=${encodeURIComponent(`/contracts/${ID}/edit`)}`);
  });

  it('不是 ULID（示範資料的案件代號）：導回文件頁，不查資料庫', async () => {
    await expect(open('L-04')).rejects.toThrow('redirect:/contracts/L-04');
    expect(state.loaded).toEqual([]);
  });
});
