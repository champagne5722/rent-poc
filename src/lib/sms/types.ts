// 簡訊通道介面（#534，規格 #505）。平台自己傳簡訊的唯一入口，做法與 Mailer 相同：一個介面，實作由設定選擇。
// 與簽署服務商傳驗證碼簡訊無關（那由服務商處理）。
//
// 介面的規則：
// - send 的輸入是正規化的手機號碼與內文。輸出是「通道已接受」或「失敗」加原因碼，輸出不含內文。
// - 失敗不丟例外，回傳原因碼，呼叫端據此決定重試或告知。輸入不合格（號碼格式、內文為空）是程式錯誤，丟例外。
// - 呼叫端不得把 send 放進 withTx 的 callback（外部呼叫，ADR-0012 決議 10），要先提交交易再傳。
// - 日誌與例外訊息不得帶手機號碼與內文。

import { isNormalizedTaiwanMobile } from './phone';

/** 失敗的原因碼。 */
export const SMS_FAILURE_REASONS = ['channel_disabled', 'rejected'] as const;
export type SmsFailureReason = (typeof SMS_FAILURE_REASONS)[number];

/** 原因碼的顯示名稱。「通道停用」是票 #534 指定的說法。 */
export const SMS_FAILURE_LABELS: Record<SmsFailureReason, string> = {
  channel_disabled: '通道停用',
  rejected: '通道拒絕',
};

export interface SmsMessage {
  /** 正規化的台灣手機號碼，格式見 `normalizeTaiwanMobile`。 */
  to: string;
  /** 純文字內文。 */
  text: string;
}

export type SmsSendResult = { status: 'accepted'; id: string } | { status: 'failed'; reason: SmsFailureReason };

/** 記錄用 adapter 在記憶體留的一則簡訊。 */
export interface SentSms extends SmsMessage {
  id: string;
  sentAt: Date;
}

export interface SmsChannel {
  send(message: SmsMessage): Promise<SmsSendResult>;
}

export const SMS_TEXT_MAX_LENGTH = 500;

/** 所有 adapter 共用的輸入檢查。錯誤訊息不帶號碼與內文。 */
export function assertValidSms(message: SmsMessage): void {
  if (!isNormalizedTaiwanMobile(message.to)) throw new Error('簡訊收件號碼必須是正規化的台灣手機號碼');
  if (message.text.trim() === '') throw new Error('簡訊內文不得為空');
  if (message.text.length > SMS_TEXT_MAX_LENGTH) throw new Error(`簡訊內文不得超過 ${SMS_TEXT_MAX_LENGTH} 字`);
}
