import { createLogSmsChannel, type LogSmsChannel } from './log-sms';
import type { SentSms, SmsChannel, SmsMessage, SmsSendResult } from './types';

// 簡訊通道的取得入口。app 內只從這裡拿，不直接建 adapter。
//
// 環境變數 SMS_CHANNEL_ENABLED：`true` 或 `false`。沒設時，非正式環境是 true，正式環境（NODE_ENV=production）是 false。
// 通道停用時 sendSms 回「失敗」加原因碼 channel_disabled（通道停用），示範頁回找不到。
// 寫錯的值丟例外，不得默默當成啟用或停用（失敗封閉）。
// 第一版只有記錄用 adapter，沒有選服務商。真實服務商選定後另開票。

export { normalizeTaiwanMobile, isNormalizedTaiwanMobile } from './phone';
export { SMS_FAILURE_LABELS, SMS_FAILURE_REASONS } from './types';
export type { SentSms, SmsChannel, SmsFailureReason, SmsMessage, SmsSendResult } from './types';

export const SMS_CHANNEL_ENABLED_ENV = 'SMS_CHANNEL_ENABLED';

type Env = Readonly<Record<string, string | undefined>>;

// 掛 globalThis：dev 模式模組重載、route 與 server component 各自的模組圖，都要拿到同一份記憶體
const g = globalThis as unknown as { __rentPocLogSms?: LogSmsChannel; __rentPocSmsOverride?: SmsChannel };

/** 測試用：換掉 getSmsChannel() 的回傳。傳 undefined 復原。 */
export function setSmsChannel(channel: SmsChannel | undefined): void {
  g.__rentPocSmsOverride = channel;
}

export function smsChannelEnabled(env: Env = process.env): boolean {
  const raw = env[SMS_CHANNEL_ENABLED_ENV]?.trim();
  if (raw === undefined || raw === '') return env.NODE_ENV !== 'production';
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${SMS_CHANNEL_ENABLED_ENV} 的值必須是 true 或 false`);
}

function logChannel(): LogSmsChannel {
  return (g.__rentPocLogSms ??= createLogSmsChannel());
}

export function getSmsChannel(): SmsChannel {
  return g.__rentPocSmsOverride ?? logChannel();
}

/** 傳簡訊的入口。通道停用時不呼叫 adapter，回「失敗」加 channel_disabled。 */
export async function sendSms(message: SmsMessage, env: Env = process.env): Promise<SmsSendResult> {
  if (!smsChannelEnabled(env)) return { status: 'failed', reason: 'channel_disabled' };
  return getSmsChannel().send(message);
}

/**
 * 示範頁用。通道啟用且目前是記錄用 adapter（沒被測試換掉）時回傳最近的簡訊，其他情況回傳 null，頁面據此回找不到。
 * 正式環境沒明確啟用時是停用，所以回 null。
 */
export function recentLoggedSms(env: Env = process.env): readonly SentSms[] | null {
  if (g.__rentPocSmsOverride) return null;
  if (!smsChannelEnabled(env)) return null;
  return logChannel().recent();
}
