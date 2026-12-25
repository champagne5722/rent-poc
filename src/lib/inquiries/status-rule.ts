// 刊登者手動改詢問狀態的規則（#1521 第 1 項）。詳情頁的「下一步」與 PATCH API 共用這一份。
import type { Inquiry, ManualStatus } from './repository';

export type ManualStatusBlockCode = 'inquiry_drafted' | 'inquiry_closed' | 'inquiry_contact_purged' | 'inquiry_not_new';

export interface ManualStatusBlock {
  code: ManualStatusBlockCode;
  message: string;
}

const BLOCKS: Record<ManualStatusBlockCode, string> = {
  inquiry_drafted: '已擬約的詢問不能改狀態',
  inquiry_closed: '已結束的詢問不能改狀態',
  inquiry_contact_purged: '聯絡資料已刪除的詢問不能改狀態',
  inquiry_not_new: '只有新的詢問能標記已聯絡',
};

const block = (code: ManualStatusBlockCode): ManualStatusBlock => ({ code, message: BLOCKS[code] });

/** 不能改成 target 時回原因；可以改時回 null。 */
export function manualStatusBlock(inquiry: Pick<Inquiry, 'status' | 'contact_purged_at'>, target: ManualStatus): ManualStatusBlock | null {
  if (inquiry.status === 'drafted') return block('inquiry_drafted');
  if (inquiry.status === 'closed') return block('inquiry_closed');
  if (inquiry.contact_purged_at !== null) return block('inquiry_contact_purged');
  if (target === 'contacted' && inquiry.status !== 'new') return block('inquiry_not_new');
  return null;
}
