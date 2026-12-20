import { remainingDays } from '../my-todo/sort';
import type { SubleaseOwnerNoticeStatus } from './reads';

// 「轉租通知待處理」的判斷（#1086，條例第 29 條第 3 項）。純函式，沒有 I/O。
// 期限是簽完日加 30 日（reads.ts 的 dueOn，取自案件模型）。已通知（任一封已寄出，或已記錄系統外書面通知）就沒有待辦。

/** 期限前幾日開始提醒。 */
export const NOTICE_TODO_SOON_DAYS = 7;

export type SubleaseNoticeTodoReason =
  /** 最近一封寄送失敗，還沒有通知：要重寄或改走書面通知。 */
  | 'delivery_failed'
  /** 已過期限，仍未通知。 */
  | 'overdue'
  /** 期限前 7 日內，仍未寄出。 */
  | 'due_soon';

/** today 是台北日曆日 YYYY-MM-DD。沒有待辦回 null。 */
export function subleaseNoticeTodoReason(status: SubleaseOwnerNoticeStatus, today: string): SubleaseNoticeTodoReason | null {
  if (!status.applicable || status.notified || status.dueOn === null) return null;
  if (status.notices[0]?.delivery === 'failed') return 'delivery_failed';
  const remaining = remainingDays(today, status.dueOn);
  if (remaining < 0) return 'overdue';
  return remaining <= NOTICE_TODO_SOON_DAYS ? 'due_soon' : null;
}
