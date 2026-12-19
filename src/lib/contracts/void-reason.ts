// 撤回原因的規則（#943、#993）：去除前後空白後 1 到 200 字。伺服端與畫面共用同一組常數。

export const VOID_REASON_MAX_LENGTH = 200;

export type VoidReasonResult = { ok: true; reason: string } | { ok: false; message: string };

/** 檢查撤回原因。回傳去除前後空白後的原因。 */
export function parseVoidReason(value: unknown): VoidReasonResult {
  if (typeof value !== 'string' || value.trim() === '') return { ok: false, message: '請填寫撤回原因' };
  const reason = value.trim();
  if ([...reason].length > VOID_REASON_MAX_LENGTH) return { ok: false, message: `撤回原因不得超過 ${VOID_REASON_MAX_LENGTH} 字` };
  return { ok: true, reason };
}
