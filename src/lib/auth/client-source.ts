import { createHmac } from 'node:crypto';

// 登入請求的來源（驗證碼的累計上限用）。
//
// 來源取自 X-Forwarded-For 的最後一段：示範站跑在 Cloud Run，Google 的前端把實際連線的位址接在這個標頭的最後面，
// 前面幾段是用戶端自己帶的，可以任意偽造，所以不採用。服務前面再加一層自己的負載平衡時，最後一段會變成負載平衡器的位址，
// 所有人會算成同一個來源，到時必須改這裡（假設，見 PR 的待決定題目）。
// 沒有這個標頭（本機開發、測試）時，所有請求算同一個來源，上限照樣計算。
//
// 資料庫只存雜湊（HMAC，金鑰同驗證碼），不存位址本身。IPv6 只取前 64 位元：同一個用戶通常拿到整段 /64，逐一換位址不算新的來源。

const UNKNOWN_SOURCE = 'unknown';

function expandIpv6Prefix(address: string): string | null {
  const [head, tail, ...rest] = address.split('::');
  if (rest.length > 0) return null;
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  // 結尾是 IPv4 的寫法（::ffff:192.0.2.1）佔兩段
  const tailSegments = right.length > 0 && right[right.length - 1].includes('.') ? right.length + 1 : right.length;
  const missing = tail === undefined ? 0 : 8 - left.length - tailSegments;
  if (missing < 0 || (tail === undefined && left.length !== 8)) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (!groups.slice(0, 4).every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups
    .slice(0, 4)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':');
}

/** 把位址整理成比對用的字串。認不得的格式原樣（小寫）使用，不丟錯。 */
export function normalizeSourceAddress(raw: string): string {
  let address = raw.trim().toLowerCase();
  const bracketed = address.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) address = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(address)) address = address.replace(/:\d+$/, '');
  if (address.includes(':')) {
    const zone = address.indexOf('%');
    const prefix = expandIpv6Prefix(zone === -1 ? address : address.slice(0, zone));
    return prefix === null ? address : `${prefix}::/64`;
  }
  return address;
}

/** X-Forwarded-For 的最後一段。沒有標頭或是空的回 null。 */
export function forwardedSourceAddress(forwardedFor: string | null | undefined): string | null {
  if (!forwardedFor) return null;
  const last = forwardedFor.split(',').at(-1)?.trim() ?? '';
  return last === '' ? null : normalizeSourceAddress(last);
}

/** 存進資料庫的來源：位址的 HMAC（64 個十六進位字元）。 */
export function clientSource(forwardedFor: string | null | undefined, secret: string): string {
  return createHmac('sha256', secret).update(`otp-source:${forwardedSourceAddress(forwardedFor) ?? UNKNOWN_SOURCE}`).digest('hex');
}
