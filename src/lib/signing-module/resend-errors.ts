// 重寄簽署通知失敗時，把點點簽的錯誤代碼轉成給業者看的中文說明（#1026）。
// 點點簽的錯誤訊息是 `點點簽 API <路徑> 失敗（<狀態碼>）：<JSON>`。業者不該看到原始 JSON，所以依 error_key 轉寫。
// 認不得的錯誤原樣回傳。outbox 的 last_error 仍存原文，方便查原因。

/** 點點簽限制寄信頻率：429 或 request_too_frequently。 */
export function isRateLimited(error: string): boolean {
  return error.includes('request_too_frequently') || /（429）/.test(error);
}

/** 點點簽寄信失敗：error_key 是 mail_failed。重試只會再失敗，所以不自動重試（#1104）。 */
export function isMailFailed(error: string): boolean {
  return error.includes('mail_failed');
}

const EXPLANATIONS: readonly [key: string, text: string][] = [
  ['request_too_frequently', '點點簽限制寄信頻率，寄信太頻繁，請稍後再按重寄'],
  ['stage_not_found', '點點簽找不到這位簽署人的待簽關卡，平台與點點簽的簽署進度可能不同步，請重新整理頁面；仍然失敗請聯絡平台'],
  ['task_not_waiting', '這份文件在點點簽還沒進入等待簽署的狀態，請過幾秒再試'],
  ['mail_failed', '點點簽寄信失敗，請稍後再試，或改用「取得簽署連結」把連結交給簽署人'],
];

/** 轉成中文說明。429 但沒有 error_key 時也當成限制頻率。 */
export function explainResendError(error: string): string {
  for (const [key, text] of EXPLANATIONS) if (error.includes(key)) return text;
  if (isRateLimited(error)) return EXPLANATIONS[0][1];
  return error;
}
