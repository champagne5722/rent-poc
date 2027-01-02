// 通知出租人的每封信的寄送結果（#1086）。純函式，沒有 I/O。
//
// 結果由寄出時間與 outbox 的狀態決定。失敗的原因只從固定的幾句挑一句，不帶 outbox 的錯誤原文：
// 錯誤原文可能含收件人 email、寄信服務的主機名稱與內部細節，不得交給畫面（#1086）。
// 分類看寄信失敗當下記在 last_error 開頭的代碼（dispatch.ts、MailDeliveryError），不從原文關鍵字猜。

export type NoticeDelivery = 'sent' | 'sending' | 'failed';

export const FAILURE_REASON_MAILBOX = '收件信箱無法投遞';
export const FAILURE_REASON_SERVICE = '寄信服務暫時失敗';
export const FAILURE_REASON_NOT_OWNER = '收件人已不是這個案件的屋主';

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

/** dispatch.ts 在 last_error 開頭記的代碼：收件信箱被拒，重寄也不會成功。 */
const RECIPIENT_REJECTED_PREFIX = '[recipient_rejected]';
/** dispatch.ts 在寄出之前發現收件人不再是屋主，略過那封信時記的說明。 */
export const RECIPIENT_NOT_OWNER_NOTE = '[recipient_not_owner] 收件人已不是這個案件的屋主，這封信不寄';

export function noticeDeliveryOf(input: NoticeDeliveryInput): NoticeDeliveryResult {
  if (input.sentAt) return { delivery: 'sent', failureReason: null };
  if (input.outboxStatus === 'skipped') return { delivery: 'failed', failureReason: input.lastError === RECIPIENT_NOT_OWNER_NOTE ? FAILURE_REASON_NOT_OWNER : FAILURE_REASON_MAILBOX };
  if (input.outboxStatus === 'dead' || input.outboxStatus === 'failed') {
    return { delivery: 'failed', failureReason: input.lastError?.startsWith(RECIPIENT_REJECTED_PREFIX) ? FAILURE_REASON_MAILBOX : FAILURE_REASON_SERVICE };
  }
  return { delivery: 'sending', failureReason: null };
}
