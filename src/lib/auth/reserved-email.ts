// 保留網域的 email（RFC 2606 的 `.invalid`，永遠不會有人收到信）。純函式，沒有 I/O。
//
// 代辦帳號（MIL-258）的 email 是平台產生的 `owner-<ulid>@proxy.invalid`。這種帳號沒有人能登入，也沒有信箱。
// 守門的地方（各處呼叫這個檔，判斷只寫在這裡）：
//   1. 登入：要求驗證碼與驗證兩條路徑都拒絕，回應與「沒有這個帳號」相同（src/lib/auth/login-flow.ts）。
//   2. 寄信：通知 email 的排空跳過這種收件人（src/lib/notifications/dispatch.ts）。
//   3. 邀請：邀請成員不能用這種 email（src/lib/orgs/members.ts）。
//   4. 資料庫：control.sessions 的觸發器拒絕代辦帳號開 session（migration 0090_proxy_requests）。

/** 代辦帳號 email 的網域。 */
export const PROXY_EMAIL_DOMAIN = 'proxy.invalid';

/** 代辦帳號的 email。party 編號是 ULID，email 一律小寫。與 migration 0090_proxy_requests 的 registry.proxy_confirm_begin 同一條規則。 */
export function proxyAccountEmail(partyId: string): string {
  return `owner-${partyId.toLowerCase()}@${PROXY_EMAIL_DOMAIN}`;
}

/** email 的網域是保留網域 `.invalid`（含 `invalid` 本身）。不是 email 格式的字串回 false。 */
export function isReservedEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string') return false;
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  return domain === 'invalid' || domain.endsWith('.invalid');
}
