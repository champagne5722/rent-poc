// 「通知屋主」區塊的顯示狀態（MIL-211 畫面段甲）。純函式，依 GET 的回傳決定要畫哪一種狀態。
// 狀態的優先順序：不適用（不畫）、已記錄書面通知（MIL-259）、已寄出、沒有能收到 email 的屋主（警示）、已排入未寄出、逾期、尚未寄出。

import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from '@/lib/sublease-owner-notice/reads';

export type OwnerNoticeKind = 'hidden' | 'recorded' | 'no_owner' | 'notified' | 'queued' | 'overdue' | 'pending';

export interface OwnerNoticeView {
  kind: OwnerNoticeKind;
  /** 最近一次寄出的時間（ISO）。沒有寄出過是 null。 */
  lastSentAt: string | null;
  /** 補寄按鈕要不要出現且可按：有寫入權限，而且屋主的帳號有可寄的 email。 */
  canResend: boolean;
  /** 「記錄書面通知」按鈕要不要出現：有記錄的權限，通知有義務，而且還沒有記錄（一份轉租合約最多一筆）。 */
  canRecord: boolean;
}

/** 台北今天的日期（YYYY-MM-DD）。 */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** 新的在前，第一筆有寄出時間的就是最近一次。 */
export function lastSentAt(notices: readonly SubleaseOwnerNoticeRecord[]): string | null {
  return notices.find((n) => n.sentAt !== null)?.sentAt ?? null;
}

/**
 * @param canSend 呼叫者有補寄的權限（案件詳情載入的旗標）。補寄的 route 另有授權與限流。
 * @param today 台北今天的日期，測試用。
 * @param canRecord 呼叫者有記錄書面通知的權限（案件詳情載入的旗標）。記錄的 route 另有授權。
 */
export function ownerNoticeView(status: SubleaseOwnerNoticeStatus, canSend: boolean, today: string = taipeiToday(), canRecord = false): OwnerNoticeView {
  const sentAt = lastSentAt(status.notices);
  const canResend = canSend && status.ownerCanReceiveEmail;
  const recordable = canRecord && status.externalRecord === null;
  if (!status.applicable) return { kind: 'hidden', lastSentAt: null, canResend: false, canRecord: false };
  if (status.externalRecord) return { kind: 'recorded', lastSentAt: sentAt, canResend, canRecord: false };
  if (status.notified) return { kind: 'notified', lastSentAt: sentAt, canResend, canRecord: recordable };
  if (!status.ownerCanReceiveEmail) return { kind: 'no_owner', lastSentAt: sentAt, canResend: false, canRecord: recordable };
  if (status.notices.length > 0) return { kind: 'queued', lastSentAt: sentAt, canResend, canRecord: recordable };
  const overdue = status.dueOn !== null && today > status.dueOn;
  return { kind: overdue ? 'overdue' : 'pending', lastSentAt: sentAt, canResend, canRecord: recordable };
}
