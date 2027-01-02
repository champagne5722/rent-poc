// ULID（ADR-0012 決議 9）：Crockford base32，26 碼，前 10 碼是毫秒時間戳，後 16 碼是隨機。
// 格式檢查與 db/migrations/0010_accounts_and_audit.sql 的 CHECK 同一條規則。
// 這個檔案不依賴 node 內建模組，前端也能 import（顯示末 6 碼）。

const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;

export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_PATTERN.test(value);
}

/** 畫面上顯示的短編碼：ULID 末 6 碼。只供辨識，不保證唯一，系統內一律用完整 ULID。 */
export function shortUlid(value: unknown): string {
  return isUlid(value) ? value.slice(-6) : '';
}

export interface UlidFactoryOptions {
  /** 毫秒時間，測試用。 */
  now?: () => number;
  /** 回傳 0 到 31 的整數，測試用。 */
  random?: () => number;
}

function defaultRandom(): number {
  const bytes = new Uint8Array(1);
  // 32 剛好整除 256，取低 5 位元沒有偏差
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0] & 31;
}

function encodeTime(ms: number): string {
  let rest = ms;
  let out = '';
  for (let i = 0; i < TIME_LENGTH; i++) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/**
 * 單調遞增的 ULID 產生器。同一個產生器產出的 ID，字典序一定遞增：
 * 同一毫秒內把隨機部分加 1，隨機部分溢位時時間戳進位，時鐘倒退時沿用上一個時間戳。
 * 設備詞彙庫靠這一點保證「平台預設在前、依原順序」（ORDER BY id）。
 */
export function createUlidFactory(options: UlidFactoryOptions = {}): () => string {
  const now = options.now ?? Date.now;
  const random = options.random ?? defaultRandom;
  let lastTime = -1;
  let lastRandom: number[] = [];

  return () => {
    let time = now();
    if (time <= lastTime) {
      time = lastTime;
      // 隨機部分加 1，從最後一位進位
      const next = [...lastRandom];
      let i = RANDOM_LENGTH - 1;
      while (i >= 0 && next[i] === 31) {
        next[i] = 0;
        i--;
      }
      if (i < 0) {
        // 整個隨機部分溢位：時間戳進位，隨機部分歸零
        time = lastTime + 1;
      } else {
        next[i] += 1;
      }
      lastRandom = i < 0 ? new Array<number>(RANDOM_LENGTH).fill(0) : next;
    } else {
      lastRandom = Array.from({ length: RANDOM_LENGTH }, random);
    }
    lastTime = time;
    return encodeTime(time) + lastRandom.map((n) => ALPHABET[n]).join('');
  };
}

const next = createUlidFactory();

/** 產生一個新的 ULID。同一程序內單調遞增。 */
export function newUlid(): string {
  return next();
}

// 當事人編號的時間部分不得是建立時間：用 email 加成員的人拿得到這個編號，是剛建立的還是早就有的，從時間就看得出來，
// 等於回答了「這個 email 在不在平台」。時間部分改從固定起點到現在之間隨機取一個，新的與舊的編號分不出來。
// 起點必須早於平台上最早的當事人。
const OPAQUE_ID_EPOCH_MS = Date.UTC(2025, 0, 1);

export interface OpaqueIdOptions {
  /** 毫秒時間，測試用。 */
  now?: () => number;
  /** 回傳 0（含）到 1（不含）的數，決定時間部分落在起點到現在之間的哪裡，測試用。 */
  fraction?: () => number;
  /** 回傳 0 到 31 的整數，測試用。 */
  random?: () => number;
}

function defaultFraction(): number {
  const words = new Uint32Array(2);
  globalThis.crypto.getRandomValues(words);
  // 53 位元，和 Math.random 的精度相同，來源是密碼學亂數
  return ((words[0] >>> 5) * 67108864 + (words[1] >>> 6)) / 9007199254740992;
}

/** 格式與 ULID 相同、時間部分不透露建立時間的編號。不保證遞增，不得拿來排序。 */
export function newOpaqueId(options: OpaqueIdOptions = {}): string {
  const now = (options.now ?? Date.now)();
  const span = Math.max(1, now - OPAQUE_ID_EPOCH_MS);
  const time = OPAQUE_ID_EPOCH_MS + Math.floor((options.fraction ?? defaultFraction)() * span);
  const random = options.random ?? defaultRandom;
  return encodeTime(time) + Array.from({ length: RANDOM_LENGTH }, () => ALPHABET[random()]).join('');
}
