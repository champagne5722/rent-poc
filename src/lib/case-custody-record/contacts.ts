// 拿掉文字裡的 Email 與電話（#1593）。前一手的紀錄回傳前整份走過一次，不看是哪一種事件、哪一個欄位：
// 送簽的歷程會寫收件人的 Email，使用者自己打的原因、備註、標題與檔名也可能寫進聯絡資料。
// 已寫入的內容不改，只影響前一手讀到的。
//
// 電話照台灣號碼的分段比對，不是看到一串數字就拿掉，日期、金額與電號才留得住。
// 認不出來的：沒有區碼的市話、用國字寫的號碼。分不出來而拿掉的：和電話同樣開頭、同樣碼數的帳號或序號。

const D = '[0-9０-９]';
/** 號碼中間的分隔，例如「-」「 - 」「) 」。 */
const S = '[ 　\\-－‐–—―.．/()（）]{0,3}';
const d = (min: number, max = min) => `${D}{${min},${max}}`;
const digit = (chars: string) => `[${chars}${[...chars].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('')}]`;
const code = (text: string) => [...text].map(digit).join('');

/** 去掉開頭的 0 之後的號碼。 */
const MOBILE = `${code('9')}(?:${d(2)}${S}${d(3)}${S}${d(3)}|${S}${d(4)}${S}${d(4)}|${d(2)}${S}${d(2)}${S}${d(2)}${S}${d(2)})`;
const LANDLINE = [
  `(?:${['826', '836'].map(code).join('|')})${S}${d(2, 3)}${S}${d(3)}`,
  `(?:${['37', '49', '82', '89'].map(code).join('|')})${S}(?:${d(3)}${S}${d(3, 4)}|${d(2)}${S}${d(4)})`,
  `(?:${code('70')}|${digit('2345678')})${S}${d(3, 4)}${S}${d(4)}`,
].join('|');
/** 前面接著日期、自己又是兩碼一段的 0 開頭數字，是日期的月或日，例如 114-01-05 1250000。 */
const DATE_PART = `(?<=(?<!${D}[-/.]?)${d(1, 4)}[-/.](?:${d(1, 2)}[-/.])?)${code('0')}${D}(?!${D})`;
const EXTENSION = `(?:[ 　]*(?:#|＃|分機|轉|ext\\.?)[ 　]*${d(1, 6)})?`;
/** 第一段先吃掉 20 碼以上的英數字（編號、雜湊），原樣留著。 */
const PHONE = new RegExp(
  `[0-9A-Za-z]{20,}|(?<!${D})(?!${DATE_PART})(?:` +
    `(?:[+＋]?(?:${code('00')})?${code('886')}${S}${code('0')}?${S}|[(（]?${code('0')})(?:${MOBILE}|${LANDLINE})` +
    `|[+＋]${D}(?:${S}${D}){9,14})(?!${D})${EXTENSION}`,
  'gi',
);

/** 英數字的 Email。先拿掉它，前後緊接的中文才留得住。IMG_1234@2x.png 這種圖檔倍率不是 Email。 */
const ASCII_EMAIL = /[\w.!#$%&'*+/=?^{|}~`-]+[@＠](?!\dx\.)(?:[A-Za-z0-9-]+[.．])+[A-Za-z][A-Za-z0-9-]*/g;
/** 其餘的 Email（例如含中文）。分不出前後緊接的中文，一起拿掉。 */
const OTHER_EMAIL = /[^\s@＠,;:()<>，。、；：（）「」]+[@＠](?!\dx\.)[^\s@＠,;:()<>，。、；：（）「」]+[.．][^\s\d@＠,;:()<>，。、；：（）「」][^\s@＠,;:()<>，。、；：（）「」]*/g;

function cleanText(text: string): string {
  const withoutEmail = /[@＠]/.test(text) ? text.replace(ASCII_EMAIL, '').replace(OTHER_EMAIL, '') : text;
  const cleaned = withoutEmail.replace(PHONE, (found) => (/^[0-9A-Za-z]{20,}$/.test(found) ? found : ''));
  return cleaned === text ? text : cleaned.replace(/[ 　]{2,}/g, ' ').trim();
}

/** 走過整個值，把每一段文字裡的 Email 與電話拿掉。數字、布林與鍵名不動。 */
export function withoutContacts<T>(value: T): T {
  if (typeof value === 'string') return cleanText(value) as T;
  if (Array.isArray(value)) return value.map(withoutContacts) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutContacts(inner)])) as T;
}

/** 檔名：副檔名留著。拿掉之後沒有剩下名稱時用 fallback。 */
export function fileNameWithoutContacts(name: string, fallback: string): string {
  const extension = /\.(?:pdf|jpe?g|png|webp|heic|heif|gif|tiff?)$/i.exec(name)?.[0] ?? '';
  return (cleanText(name.slice(0, name.length - extension.length)) || fallback) + extension;
}
