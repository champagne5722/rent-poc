import type { Contract } from '../types';

export type ContractSigningMethod = 'online' | 'paper';

/**
 * 合約的簽署方式（#1137）。讀簽署方式的地方都走這裡，不各寫各的預設。
 * 草稿的空值是「還沒選」，回 null。
 * 不是草稿的空值是新舊版本交錯留下的（舊版送簽不會寫簽署方式），舊版的合約一律是線上，所以當線上。
 */
export function signingMethodOf(contract: Pick<Contract, 'status' | 'signing_method'>): ContractSigningMethod | null {
  if (contract.signing_method) return contract.signing_method;
  return contract.status === 'draft' ? null : 'online';
}
