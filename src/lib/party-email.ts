// 當事人 Email 的格式規則（沒有伺服端依賴，瀏覽器與伺服端共用）。案件成員與草稿的承租人欄位都用這一份，不各寫一套。

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;

/** email 一律存小寫並去掉前後空白（control.parties 的 CHECK）。格式不符回 null。 */
export function normalizePartyEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  return EMAIL_PATTERN.test(normalized) ? normalized : null;
}
