// 簡訊通道的共用測試工具（#534）。#544 的「通道失敗不計次數」測試與 #553 的情境 2 用它。
import { createLogSmsChannel, SMS_FAILURE_TEST_PHONE, type LogSmsChannel } from './log-sms';
import { setSmsChannel } from './index';

/** 保留的測試號碼，記錄用 adapter 對它回「失敗」。 */
export { SMS_FAILURE_TEST_PHONE };

/** 換上全新的記錄用 adapter 並回傳它，測試結束時呼叫 restore。 */
export function installTestSmsChannel(): { channel: LogSmsChannel; restore: () => void } {
  const channel = createLogSmsChannel();
  setSmsChannel(channel);
  return { channel, restore: () => setSmsChannel(undefined) };
}
