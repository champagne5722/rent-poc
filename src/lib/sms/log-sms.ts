import { newUlid } from '../pg/ulid';
import { assertValidSms, type SentSms, type SmsChannel } from './types';

// 記錄用 adapter（#534）：本機、測試與 demo 用。簡訊內容放在伺服器記憶體，供示範頁讀取。
// 不寫資料庫（內容含同意邀請連結，也不經 org.notification_emails），重啟後消失。
// 不寫日誌：日誌不得印手機號碼與內文，所以這個 adapter 沒有 sink。
// 記憶體只在單一程序內有效。demo 的 Cloud Run 是 max-instances=1，所以夠用。

/** 保留的測試號碼：明顯的假值。對它傳簡訊，記錄用 adapter 回「失敗」，其餘號碼回「通道已接受」。 */
export const SMS_FAILURE_TEST_PHONE = '+886900000000';

export interface LogSmsChannel extends SmsChannel {
  /** 最近的簡訊，新的在前。回傳複本。 */
  recent(): readonly SentSms[];
}

export interface LogSmsChannelOptions {
  now?: () => Date;
  /** 記憶體保留的則數，預設 50。 */
  capacity?: number;
}

export function createLogSmsChannel(options: LogSmsChannelOptions = {}): LogSmsChannel {
  const now = options.now ?? (() => new Date());
  const capacity = options.capacity ?? 50;
  const items: SentSms[] = [];
  return {
    async send(message) {
      assertValidSms(message);
      if (message.to === SMS_FAILURE_TEST_PHONE) return { status: 'failed', reason: 'rejected' };
      const sms: SentSms = { ...message, id: newUlid(), sentAt: now() };
      items.unshift(sms);
      if (items.length > capacity) items.length = capacity;
      return { status: 'accepted', id: sms.id };
    },
    recent: () => [...items],
  };
}
