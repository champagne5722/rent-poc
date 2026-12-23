// Email 遮罩：保留第一個字元與網域，例如 `c***@example.com`。規則與資料庫函式 registry.mask_email 相同（db/migrations/0025_practitioners.sql）。
// 回應要寫出「寄給誰」又不能洩漏完整 Email 時用。

export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  return `${Array.from(email)[0] ?? ''}***${at >= 0 ? email.slice(at) : ''}`;
}
