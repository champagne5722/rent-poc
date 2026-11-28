import type { ContractStatus } from '../types';

// 承租人端看到的合約狀態用語（MIL-121）。後台的合約狀態名稱帶當事人稱謂（例如「待承租人簽」），
// 是出租人視角；承租人端改用承租人看得懂的說法。
export const TENANT_CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  draft: '出租人準備中',
  awaiting_tenant: '等待你簽署',
  awaiting_practitioner: '簽署中',
  awaiting_landlord: '簽署中',
  completed: '已簽署完成',
  declined: '已拒簽',
  voided: '已撤回',
};

export function tenantContractStatusLabel(status: ContractStatus | null): string {
  return status === null ? '尚無合約' : TENANT_CONTRACT_STATUS_LABELS[status];
}
