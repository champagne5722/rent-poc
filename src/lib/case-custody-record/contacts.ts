// 拿掉文字裡的 Email 與電話（#1593）。前一手的紀錄回傳前整份走過一次，不看是哪一種事件、哪一個欄位：
// 送簽的歷程會寫收件人的 Email，使用者自己打的原因、備註、標題與檔名也可能寫進聯絡資料。
// 已寫入的內容不改，只影響前一手讀到的。
// 認不出來的：沒有區碼的市話、用國字寫的號碼。

const DIGIT = '[0-9０-９]';
/** 號碼中間的分隔，最多兩個字元，例如「) 」。 */
const GAP = '[ 　\\-－–.()（）]{0,2}';
const digits = (min: number, max: number) => `(?:${GAP}${DIGIT}){${min},${max}}(?!${DIGIT})`;

/** 英數字的 Email。先拿掉它，前後緊接的中文才留得住。 */
const ASCII_EMAIL = /[\w.!#$%&'*+/=?^{|}~`-]+[@＠](?:[A-Za-z0-9-]+\.)+[A-Za-z][A-Za-z0-9-]*/g;
/** 其餘的 Email（例如含中文）。分不出前後緊接的中文，一起拿掉。 */
const OTHER_EMAIL = /[^\s@＠,;:()<>，。、；：（）「」]+[@＠][^\s@＠,;:()<>，。、；：（）「」]+\.[^\s@＠,;:()<>，。、；：（）「」]+/g;
/**
 * 國際號碼、國碼 886、0 開頭 9 到 10 碼，連同分機。
 * 第一段先吃掉 20 碼以上的英數字（編號、雜湊），原樣留著。前面是西元日期的不算，例如 2026-11-08 1500 2000。
 */
const PHONE = new RegExp(
  `[0-9A-Za-z]{20,}|(?<!${DIGIT}|(?:19|20)\\d\\d[-/.](?:\\d{1,2}[-/.])?)` +
    `(?:[+＋]${digits(8, 15)}|(?:00)?886${digits(8, 9)}|[(（]?[0０]${digits(8, 9)})(?:[ 　]*(?:#|＃|分機|轉|ext\\.?)[ 　]*${DIGIT}{1,6})?`,
  'gi',
);

function cleanText(text: string): string {
  const cleaned = text
    .replace(ASCII_EMAIL, '')
    .replace(OTHER_EMAIL, '')
    .replace(PHONE, (found) => (/^[0-9A-Za-z]{20,}$/.test(found) ? found : ''));
  return cleaned === text ? text : cleaned.replace(/[ 　]{2,}/g, ' ').trim();
}

/** 走過整個值，把每一段文字裡的 Email 與電話拿掉。數字、布林與鍵名不動。 */
export function withoutContacts<T>(value: T): T {
  if (typeof value === 'string') return cleanText(value) as T;
  if (Array.isArray(value)) return value.map(withoutContacts) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutContacts(inner)])) as T;
}
