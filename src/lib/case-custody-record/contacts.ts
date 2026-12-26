// 拿掉文字裡的 Email 與電話（#1593）。前一手的紀錄回傳前整份走過一次，不看是哪一種事件、哪一個欄位：
// 送簽的歷程會寫收件人的 Email，使用者自己打的原因、備註、標題與檔名也可能寫進聯絡資料。
// 已寫入的內容不改，只影響前一手讀到的。
//
// 編號不是文字，一律原樣回傳：照欄位名稱判斷（id、…Id、…Ids 與分錄的 account），不看值長什麼樣，值像電話也不動。
// 新的編號欄位照這個方式命名就不會被改；其他名稱的字串都當成文字。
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

/** 文字裡夾著的編號（UUID、ULID）留著，只處理它前後的文字。整個編號就是 Email 的帳號時（後面緊接 @）不算。 */
const ID_IN_TEXT = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![@＠])|(?<![0-9a-z])[0-9a-hjkmnp-tv-z]{26}(?![0-9a-z@＠]))/gi;

/** 英數字的 Email 先比對，前後緊接的中文才留得住；其餘的（例如含中文）分不出前後的中文，一起拿掉。 */
const EMAIL_FORMS = [
  { local: /[\w.!#$%&'*+/=?^{|}~`-]/, domain: /(?:[A-Za-z0-9-]+[.．])+[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?/y },
  { local: /[^\s@＠,;:()<>，。、；：（）「」]/, domain: /[^\s@＠,;:()<>，。、；：（）「」]+[.．][^\s\d@＠,;:()<>，。、；：（）「」][^\s@＠,;:()<>，。、；：（）「」]*/y },
];
/** IMG_1234@2x.png 這種圖檔倍率，不是 Email。 */
const IMAGE_SCALE = /\dx\.(?:png|jpe?g|webp|heic|gif)(?![A-Za-z0-9.-])/iy;

const matchAt = (pattern: RegExp, text: string, at: number): number => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0].length ?? 0;
};

/** 從每個 @ 往前後找，每個字最多看固定的次數。用一條規則從頭比對時，沒有空白的長文字會隨長度平方變慢。 */
function removeEmails(text: string): string {
  let kept = '';
  let from = 0;
  for (const { index: at } of text.matchAll(/[@＠]/g)) {
    if (at < from || matchAt(IMAGE_SCALE, text, at + 1)) continue;
    for (const { local, domain } of EMAIL_FORMS) {
      let start = at;
      while (start > from && local.test(text[start - 1])) start--;
      const length = start < at ? matchAt(domain, text, at + 1) : 0;
      if (length === 0) continue;
      kept += text.slice(from, start);
      from = at + 1 + length;
      break;
    }
  }
  return kept + text.slice(from);
}

const removePhones = (text: string): string => text.replace(PHONE, (found) => (/^[0-9A-Za-z]{20,}$/.test(found) ? found : ''));

function cleanText(text: string): string {
  // split 帶著群組：奇數位是編號
  const cleaned = text.split(ID_IN_TEXT).map((part, i) => (i % 2 === 1 ? part : removePhones(removeEmails(part)))).join('');
  return cleaned === text ? text : cleaned.replace(/[ 　]{2,}/g, ' ').trim();
}

const IS_ID = /^(?:id|account|.*Ids?)$/;

/** 走過整個值，把每一段文字裡的 Email 與電話拿掉。編號欄位、數字、布林與鍵名不動。 */
export function withoutContacts<T>(value: T): T {
  if (typeof value === 'string') return cleanText(value) as T;
  if (Array.isArray(value)) return value.map(withoutContacts) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, IS_ID.test(key) ? inner : withoutContacts(inner)])) as T;
}

/** 檔名：副檔名留著。拿掉之後沒有剩下名稱時用 fallback。 */
export function fileNameWithoutContacts(name: string, fallback: string): string {
  const extension = /\.(?:pdf|jpe?g|png|webp|heic|heif|gif|tiff?)$/i.exec(name)?.[0] ?? '';
  return (cleanText(name.slice(0, name.length - extension.length)) || fallback) + extension;
}
