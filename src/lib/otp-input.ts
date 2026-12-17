// 登入驗證碼輸入框的清理（frontend-guidance F6、F7）：貼上「123 456」「123-456」也能用。
// 順序是先去掉非數字再截斷。不用 maxLength，它會在清理之前截斷，貼上帶分隔的內容時會少收數字。

/** 全形數字換成半形，取出所有數字，再取前 length 碼。 */
export function normalizeOtpInput(raw: string, length: number): string {
  const halfWidth = raw.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
  return halfWidth.replace(/\D/g, '').slice(0, length);
}
