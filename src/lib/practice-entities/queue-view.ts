// 審核台佇列一列的狀態與等待時間（MIL-109、MIL-201）。純函式，沒有 I/O，前端與伺服器端都能匯入。
// 出租權源項目與其餘項目的算法不同：
// - 出租權源：等待時間只算臺北時間的週一到週五，超過 1 個工作日標警示（ADR-0028 決議 3），另有「待處理」等自己的狀態。
// - 其餘項目：等待時間算日曆日，超過 3 日加註並標警示（ADR-0017 決議 12 的積壓門檻，假設），狀態只有待核對與已結案。

import { ownershipItemStatus } from '../ownership/review-status';
import { statusPresentation, type StatusView } from '../status-presentation';
import type { QueueItem } from './desk';
import { formatWaiting, isBacklogged } from './display';

const hasOwnershipRules = (item: Pick<QueueItem, 'type'>): boolean => item.type === 'leasing_authority';

/** 狀態的名稱與色調。 */
export function queueItemStatus(item: Pick<QueueItem, 'type' | 'status' | 'resolution' | 'overdue' | 'summary'>): StatusView {
  return hasOwnershipRules(item)
    ? statusPresentation('ownershipItem', ownershipItemStatus({ status: item.status, resolution: item.resolution, overdue: item.overdue, held: item.summary.held === true }))
    : statusPresentation('reviewItem', item.status);
}

/** 等待時間的文字。warn 是超過門檻。 */
export function queueWaiting(item: Pick<QueueItem, 'type' | 'waitingMs' | 'waitingBusinessMs' | 'overdue'>): { text: string; warn: boolean } {
  if (hasOwnershipRules(item)) return { text: formatWaiting(item.waitingBusinessMs), warn: item.overdue };
  const backlogged = isBacklogged(item.waitingMs);
  return { text: backlogged ? `${formatWaiting(item.waitingMs)}（超過 3 日）` : formatWaiting(item.waitingMs), warn: backlogged };
}
