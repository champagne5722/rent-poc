// 拿掉文字裡的 Email 與電話（#1593）。前一手的紀錄回傳前整份走過一次，不看是哪一種事件、哪一個欄位：
// 送簽的歷程會寫收件人的 Email，使用者自己打的原因、備註、標題與檔名也可能寫進聯絡資料。
// 已寫入的內容不改，只影響前一手讀到的。分兩層：
//
// 第一層，這件案件已知的聯絡資料（knownContacts）：案件成員、簽署人與合約上的 Email 與電話，來源在 org.case_record_contacts（0532）列出。
//   只比字母與數字：不看前後接什麼、用什麼分隔，全形半形與大小寫視為相同。電話不看國碼 886 與開頭的 0，02 與 04 的 8 碼市話沒寫區碼也認得。
//   不拿來比對的（避免誤刪）：少於 8 碼的電話（不含國碼與開頭的 0）、少於 8 個英數字的 Email、寫成 8 碼時像西元日期的市話。它們只靠第二層。
//   認不出來的：用國字寫的號碼、中間夾著字母或中文的寫法、沒有區碼的 7 碼以下市話、一格裡幾支沒有區碼的電話中間沒有標點又各自用空白分段。
//   夾在別的長數字或編號文字裡的同一串數字也會拿掉。
//   兩種例外，只靠第二層：共有人同意書只收綁在這件案件合約上的，綁代辦申請的不收；去掉開頭的 0 之後還有 14 碼以上的國外電話不比對。
// 第二層，其他人的聯絡資料，照號碼的樣子猜，盡力而為：
//   電話照台灣號碼的分段比對，不是看到一串數字就拿掉，日期、金額與電號才留得住。
//   認不出來的：沒有區碼的市話、用國字寫的號碼、分隔超過 3 個字或用頓號這類標點、前後緊接別的數字、「1/02 2345 6789」這種像月日又用空白分隔的市話。
//   分不出來而拿掉的：和電話同樣開頭、同樣碼數的帳號或序號，例如日期後面用空白以外的分隔接 7 或 8 碼數字
//   （2026-01-05-1250000、2026-01-05_12345678、114-01-05 / 1250000 元）。
//
// 編號不是文字，一律原樣回傳：照欄位名稱判斷（id、…Id、…Ids 與分錄的 account），不看值長什麼樣，值像電話也不動。
// 新的編號欄位照這個方式命名就不會被改；其他名稱的字串都當成文字。

const D = '[0-9０-９]';
const SPACE = ' \\t\\u00a0\\u2000-\\u200b\\u202f\\u3000';
const DASH = '\\-－\\u2010-\\u2015\\u2212.．()（）_＿';
const MARK = `${DASH}/`;
/** 號碼中間的分隔，例如「-」「 - 」「) 」。 */
const S = `[${SPACE}${MARK}]{0,3}`;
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
/**
 * 前面接著日期、自己又是兩碼一段的 0 開頭數字，是日期的月或日，例如 114-01-05 1250000。
 * 後面用空白以外的分隔接 3 碼以上數字時是區碼，例如 5樓之1/02-2345-6789。
 */
const DATE_PART = `(?<=(?<!${D}[-/._]?)${d(1, 4)}[-/._](?:${d(1, 2)}[-/._])?)${code('0')}${D}(?!${D})(?![${SPACE}]?[${MARK}][${SPACE}]?${D}{3})`;
const HOUR_MINUTE = `(?:${digit('01')}${D}|${code('2')}${digit('0123')})${digit('012345')}${D}`;
/** 4 碼年的完整日期後面接時段時，那個 0 開頭的日不是區碼，例如 2026-01-05 (1400-1600)。 */
const DATE_BEFORE_HOURS = `(?<=(?<!${D}[-/._]?)${d(4)}[-/._]${d(1, 2)}[-/._])${code('0')}${D}[${SPACE}${MARK}]{1,3}${HOUR_MINUTE}[${SPACE}]?[${DASH}~～][${SPACE}]?${HOUR_MINUTE}(?!${D})`;
const EXTENSION = `(?:[${SPACE}]*(?:#|＃|分機|轉|ext\\.?)[${SPACE}]*${d(1, 6)}(?!${D}))?`;
const NUMBER =
  `(?<!${D})(?!${DATE_PART}|${DATE_BEFORE_HOURS})(?:(?:[+＋]?(?:${code('00')})?${code('886')}${S}${code('0')}?${S}|[(（]?${code('0')})(?:${MOBILE}|${LANDLINE})` +
  `|[+＋]${D}(?:${S}${D}){9,14})(?!${D})`;
const PHONE = new RegExp(`(${NUMBER})${EXTENSION}`, 'gi');
const EXTENSION_AT = new RegExp(EXTENSION, 'iy');

/** 文字裡夾著的編號（UUID、ULID）與雜湊（MD5、SHA-1、SHA-256）留著，只處理它前後的文字。整個編號就是 Email 的帳號時（後面緊接 @）不算。 */
const ID_IN_TEXT =
  /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![@＠])|(?<![0-9a-z])(?:01[0-9a-hjkmnp-tv-z]{24}|[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{32})(?![0-9a-z@＠]))/gi;

const LOCAL = /[\w.!#$%&'*+/=?^{|}~`-]/;
/**
 * 英數字的 Email 先比對，前後緊接的中文才留得住；其餘的（例如含中文）分不出前後的中文，一起拿掉。
 * 含中文的網域不得以數字開頭：「單價@1200元.含稅」不是 Email。
 */
const ASCII_DOMAIN = '(?:[A-Za-z0-9-]+[.．])+[A-Za-z](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const NOT_IN_EMAIL = '\\s@＠,;:()<>，。、；：（）「」';
const EMAIL_FORMS = [
  { local: LOCAL, domain: new RegExp(ASCII_DOMAIN, 'y') },
  {
    local: new RegExp(`[^${NOT_IN_EMAIL}]`),
    domain: new RegExp(`${ASCII_DOMAIN}|(?!${D})[^${NOT_IN_EMAIL}]+[.．][^\\d${NOT_IN_EMAIL}][^${NOT_IN_EMAIL}]*`, 'y'),
  },
];
/** IMG_1234@2x.png 這種圖檔倍率，不是 Email。 */
const IMAGE_SCALE = /\dx\.(?:png|jpe?g|webp|heic|gif)(?![A-Za-z0-9.-])/iy;

const matchAt = (pattern: RegExp, text: string, at: number): number => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0].length ?? 0;
};

/** 從每個 @ 往前後找，每個字最多看固定的次數。用一條規則從頭比對時，沒有空白的長文字會隨長度平方變慢。 */
function splitEmails(text: string): { emails: string[]; rest: string } {
  const emails: string[] = [];
  let rest = '';
  let from = 0;
  for (const { index: at } of text.matchAll(/[@＠]/g)) {
    if (at < from || matchAt(IMAGE_SCALE, text, at + 1)) continue;
    for (const { local, domain } of EMAIL_FORMS) {
      let start = at;
      while (start > from && local.test(text[start - 1])) start--;
      const length = start < at ? matchAt(domain, text, at + 1) : 0;
      if (length === 0) continue;
      rest += text.slice(from, start);
      from = at + 1 + length;
      emails.push(text.slice(start, from));
      break;
    }
  }
  return { emails, rest: rest + text.slice(from) };
}

const removeByShape = (text: string): string =>
  // split 帶著群組：奇數位是編號
  text.split(ID_IN_TEXT).map((part, i) => (i % 2 === 1 ? part : splitEmails(part).rest.replace(PHONE, ''))).join('');

/** 一個字裡的字母與數字：全形換半形、換小寫。分隔與符號是空的。 */
const seen = new Map<string, string>();
function lettersOf(char: string): string {
  let letters = seen.get(char);
  if (letters === undefined) {
    letters = char.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    // 用到的字有限，仍設上限，長時間執行時不會一直長大
    if (seen.size < 20_000) seen.set(char, letters);
  }
  return letters;
}
const squash = (text: string): string => Array.from(text, lettersOf).join('');

/** 比對用的聯絡資料，只有字母與數字，依最後一個字分組。只用來比對，不得回傳、寫進紀錄檔或錯誤訊息。 */
export type KnownContacts = ReadonlyMap<string, readonly string[]>;
const NONE: KnownContacts = new Map();
const MIN_LENGTH = 8;
const MAX_LENGTH = 13;

const LIKE_DATE = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;
/** 一格裡的一段數字，中間只有電話會用的分隔。斜線隔開的當成兩支。 */
const DIGIT_RUN = new RegExp(`${D}(?:[${SPACE}${DASH}]*${D})+`, 'g');
/** 聯絡備註裡的日期（114-01-05、2026/1/5、20260105）。後面用同一個分隔再接數字時可能是電話，不算。 */
const DATE_IN_CONTACT =
  /(?<!\d)(?:\d{2,4}([-/.])(?:0?[1-9]|1[0-2])\1(?:0?[1-9]|[12]\d|3[01])(?!\d|\1\d)|(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d))/g;

/** 一支電話比對用的樣子：去掉國碼與開頭的 0；8 碼的市話另加沒寫區碼的。 */
function phoneKeys(written: string): string[] {
  const number = squash(written).replace(/^(?:00)?886(?=0?[1-9]\d{7})/, '').replace(/^0+/, '');
  if (number.length > MAX_LENGTH) return [];
  return [number, ...(/^[24]\d{8}$/.test(number) ? [number.slice(1)] : [])].filter((key) => !LIKE_DATE.test(key));
}

/** 從案件的聯絡欄位收集要比對的值。一格可能寫了好幾支電話、分機或說明文字。不是文字的值略過。 */
export function knownContacts(values: readonly unknown[]): KnownContacts {
  const keys = values.flatMap((value) => {
    if (typeof value !== 'string') return [];
    const { emails, rest } = splitEmails(value);
    // 認得出樣子的先拿走，日期再拿走，剩下的數字才照長度收
    const others = rest.replace(PHONE, '\n').normalize('NFKC').replace(DATE_IN_CONTACT, '\n');
    return [
      ...emails.map(squash),
      ...(/^\s*[^@\s]+@[^@\s]+\s*$/.test(value) ? [squash(value)] : []),
      ...Array.from(rest.matchAll(PHONE), (m) => m[1]).flatMap(phoneKeys),
      // 空白隔開的可能是一支電話的分段，也可能是另一支電話或時間，兩種都收
      ...Array.from(others.matchAll(DIGIT_RUN), ([run]) => [run, ...run.split(/\s+/)]).flat().flatMap(phoneKeys),
    ];
  });
  const known = new Map<string, string[]>();
  // 長的先比：有區碼的整支拿掉，不是只拿掉後面 8 碼
  for (const key of [...new Set(keys)].filter((k) => k.length >= MIN_LENGTH).sort((a, b) => b.length - a.length)) {
    const last = key[key.length - 1];
    known.set(last, [...(known.get(last) ?? []), key]);
  }
  return known;
}

/** 電話前面的國碼與開頭的 0，跟著一起拿掉。前面還緊接別的數字時不算。 */
const PREFIX = new RegExp(`(?<!${D})(?:[+＋]?(?:${code('00')})?${code('886')}${S}${code('0')}?${S}|[(（]?${code('0')}{1,2}${S}|[+＋])$`);

const endsWith = (letters: readonly string[], key: string): boolean => {
  if (letters.length < key.length) return false;
  for (let i = 1; i <= key.length; i++) if (letters[letters.length - i] !== key[key.length - i]) return false;
  return true;
};

/**
 * 拿掉已知的聯絡資料。逐字走過，字母與數字放進 letters，結尾和已知的值相同就整段拿掉。
 * letters 裡從來不留下任何一個已知的值，所以拿掉一段之後前後接起來又是一個時也會拿掉，走一次就夠。
 */
function removeKnown(text: string, known: KnownContacts): string {
  if (known.size === 0) return text;
  const letters: string[] = [];
  /** letters 的每一個字在原文的位置。 */
  const places: number[] = [];
  const cuts: Array<{ start: number; end: number }> = [];
  let next = 0;
  for (let at = 0; at < text.length; at = next) {
    const char = String.fromCodePoint(text.codePointAt(at)!);
    next = at + char.length;
    for (const letter of lettersOf(char)) {
      letters.push(letter);
      places.push(at);
      const key = known.get(letter)?.find((k) => endsWith(letters, k));
      if (!key) continue;
      let start = places[places.length - key.length];
      while (cuts.length > 0 && cuts[cuts.length - 1].start >= start) cuts.pop();
      const floor = cuts[cuts.length - 1]?.end ?? 0;
      if (/^\d+$/.test(key)) {
        start -= PREFIX.exec(text.slice(Math.max(floor, start - 24), start))?.[0].length ?? 0;
        next += matchAt(EXTENSION_AT, text, next);
      } else if (/[@＠]/.test(text.slice(start, start + 100))) {
        // 別人的 Email 結尾剛好相同時，整個帳號一起拿掉，不留下半個
        while (start > floor && LOCAL.test(text[start - 1])) start--;
      }
      while (places.length > 0 && places[places.length - 1] >= start) {
        places.pop();
        letters.pop();
      }
      cuts.push({ start, end: next });
      break;
    }
  }
  let kept = '';
  let from = 0;
  for (const { start, end } of cuts) {
    kept += text.slice(from, start);
    from = end;
  }
  return kept + text.slice(from);
}

/** 系統寫的日期與時間，不是人打的文字，不拿已知的電話去比。 */
const TIME = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/;

function cleanText(text: string, known: KnownContacts): string {
  if (TIME.test(text)) return text;
  // 第二層拿掉一段之後，前後可能接成已知的值，所以再比一次
  const cleaned = removeKnown(removeByShape(removeKnown(text, known)), known);
  return cleaned === text ? text : cleaned.replace(/[ 　]{2,}/g, ' ').trim();
}

const IS_ID = /^(?:id|account|.*Ids?)$/;

/** 走過整個值，把每一段文字裡的 Email 與電話拿掉。編號欄位、數字、布林與鍵名不動。 */
export function withoutContacts<T>(value: T, known: KnownContacts = NONE): T {
  if (typeof value === 'string') return cleanText(value, known) as T;
  if (Array.isArray(value)) return value.map((inner) => withoutContacts(inner, known)) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, IS_ID.test(key) ? inner : withoutContacts(inner, known)])) as T;
}

/** 檔名：副檔名留著。拿掉之後沒有剩下名稱時用 fallback。 */
export function fileNameWithoutContacts(name: string, fallback: string, known: KnownContacts = NONE): string {
  const extension = /\.(?:pdf|jpe?g|png|webp|heic|heif|gif|tiff?)$/i.exec(name)?.[0] ?? '';
  return (cleanText(name.slice(0, name.length - extension.length), known) || fallback) + extension;
}
