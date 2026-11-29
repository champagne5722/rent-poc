// 終止委託管理的欄位規則（MIL-245）。
// 這是純檔：沒有資料庫、沒有稽核，伺服器（case-store/mandate-terminate.ts）與畫面段的表單共用同一份規則。
// 欄位只有一個：終止原因 `reason`。

/** 終止原因的字數上限（以字元計，不以位元組計）。 */
export const TERMINATE_REASON_MAX_LENGTH = 200;

/**
 * 畫面在原因欄旁邊必須顯示的提示。原因會寫進案件事件，寫入後刪不掉，
 * 受託人與委託人雙方的案件頁都看得到，所以不要填姓名、電話、地址與證號等個人資料。
 */
export const TERMINATE_REASON_PRIVACY_HINT = '原因會寫進案件紀錄，寫入後無法刪除。請不要填姓名、電話、地址或證號等個人資料。';

/** 畫面在確認視窗必須說明的後果。終止立刻生效，沒有終止日。 */
export const TERMINATE_CONSEQUENCE_NOTICE = '終止立刻生效。終止後，受託的業者不能再代屋主操作。';

export const TERMINATE_MESSAGES = {
  required: '請填寫終止原因',
  tooLong: `終止原因不能超過 ${TERMINATE_REASON_MAX_LENGTH} 個字`,
} as const;

export type ParsedTerminateReason = { ok: true; reason: string } | { ok: false; message: string };

/** 檢查請求本文 `{ reason }`。原因去掉前後空白後必須是 1 到 200 個字。多的鍵一律丟掉。 */
export function parseTerminateReason(body: unknown): ParsedTerminateReason {
  const value = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>).reason : undefined;
  if (typeof value !== 'string') return { ok: false, message: TERMINATE_MESSAGES.required };
  const reason = value.trim();
  if (reason === '') return { ok: false, message: TERMINATE_MESSAGES.required };
  if ([...reason].length > TERMINATE_REASON_MAX_LENGTH) return { ok: false, message: TERMINATE_MESSAGES.tooLong };
  return { ok: true, reason };
}
