import { isReservedEmail } from '../auth/reserved-email';

// 屋主的帳號有沒有可寄的 email（MIL-259，條例第 29 條第 3 項）。純函式，沒有 I/O。
//
// 通知屋主的節點有兩種完成方式：系統寄 email，與業者記錄系統外的書面通知。
// 屋主的帳號沒有可寄的 email 時，系統不寄 email，只提醒業者去通知。
// 判斷只寫在這個函式。其他地方都呼叫它。
//
// 規則：空字串與不是單一 email 的字串，以及保留網域 `.invalid`（RFC 2606，永遠不會有人收到）都算沒有可寄的 email。
// 代辦帳號（MIL-258 資料段二）的 email 是保留網域 `owner-<ulid>@proxy.invalid`，所以代辦帳號的屋主一律走系統外的書面通知。
// 保留網域的判斷與登入、寄信、邀請的守門共用 isReservedEmail（auth/reserved-email.ts），規則只寫在那裡。

const SINGLE_EMAIL = /^[^@\s,;]+@[^@\s,;]+$/;

export function isMailableOwnerEmail(email: string | null | undefined): boolean {
  if (typeof email !== 'string') return false;
  const value = email.trim();
  if (!SINGLE_EMAIL.test(value)) return false;
  return !isReservedEmail(value);
}
