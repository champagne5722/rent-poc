// 步驟輸出的印出前檢查（#1414）。repo 與 Actions 的紀錄是公開的，判斷寧可多隱藏。規則表見 output-guard.test.mjs 檔頭。
// 純函式，沒有副作用，不讀檔、不讀 process.env（環境由呼叫端傳入）。

export const HIDDEN_MESSAGE = '輸出含連線資訊，已隱藏';
export const GUARD_FAILED_MESSAGE = '輸出檢查程式自己出錯，已隱藏輸出';

/** 比對金鑰值的最短長度。更短的值（例如 true、1）會讓幾乎所有輸出都被隱藏。 */
const MIN_SECRET_LENGTH = 4;

const PATTERNS = [
  /[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*@/i, // 任何帶帳號（或帳密）的網址：scheme://user[:pw]@host
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver):\/\//i, // 資料庫類連線字串，不論有沒有帳密
  /\bpassword\s*=/i, // key=value 形式的連線字串
  // email：網域最後一段必須是英文字母（或 xn-- 開頭）的頂級網域。pg@9.0.、套件路徑 node_modules/@scope/pkg 因此不算
  /[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+(?:xn--[a-z0-9-]+|\p{L}{2,})/iu,
];

/**
 * @param {unknown} text 要印的輸出
 * @param {unknown} env 環境變數（物件）
 * @param {unknown} secretEnvNames 要拿來比對的環境變數名稱清單
 * @returns {{ ok: boolean, text: string }} ok 為 false 時 text 是固定訊息，不含原文
 */
export function guardOutput(text, env, secretEnvNames) {
  const hidden = { ok: false, text: HIDDEN_MESSAGE };
  if (typeof text !== 'string' || !env || typeof env !== 'object' || !Array.isArray(secretEnvNames)) return hidden;
  if (PATTERNS.some((re) => re.test(text))) return hidden;
  for (const name of secretEnvNames) {
    const value = env[name];
    if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) continue;
    if (text.includes(value) || text.includes(encodeURIComponent(value))) return hidden;
  }
  return { ok: true, text };
}
