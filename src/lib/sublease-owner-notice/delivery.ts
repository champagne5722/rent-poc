// 通知出租人的每封信的寄送結果（#1086）。純函式，沒有 I/O。
//
// 結果由寄出時間與 outbox 的狀態決定。失敗的原因只從固定的兩句挑一句，不帶 outbox 的錯誤原文：
// 錯誤原文可能含收件人 email、寄信服務的主機名稱與內部細節，不得交給畫面（#1086）。

export type NoticeDelivery = 'sent' | 'sending' | 'failed';

export const FAILURE_REASON_MAILBOX = '收件信箱無法投遞';
export const FAILURE_REASON_SERVICE = '寄信服務暫時失敗';

export interface NoticeDeliveryInput {
  sentAt: Date | null;
  /** org.outbox 那一列的狀態。找不到那一列時是 null。 */
  outboxStatus: string | null;
  lastError: string | null;
}

export interface NoticeDeliveryResult {
  delivery: NoticeDelivery;
  /** 只有寄送失敗才有。固定句子，不含原文。 */
  failureReason: string | null;
}

/** 信箱不存在、被退信、保留網域這類錯誤，重寄也不會成功，要業者改走書面通知或請屋主更正信箱。 */
const MAILBOX_ERROR = /mailbox|recipient|bounce|user unknown|no such user|invalid (address|email)|\b55[0-4]\b|信箱|收件人|保留網域/i;

export function noticeDeliveryOf(input: NoticeDeliveryInput): NoticeDeliveryResult {
  if (input.sentAt) return { delivery: 'sent', failureReason: null };
  if (input.outboxStatus === 'skipped') return { delivery: 'failed', failureReason: FAILURE_REASON_MAILBOX };
  if (input.outboxStatus === 'dead' || input.outboxStatus === 'failed') {
    return { delivery: 'failed', failureReason: input.lastError && MAILBOX_ERROR.test(input.lastError) ? FAILURE_REASON_MAILBOX : FAILURE_REASON_SERVICE };
  }
  return { delivery: 'sending', failureReason: null };
}
