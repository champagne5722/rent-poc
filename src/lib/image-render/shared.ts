import sharp from 'sharp';

// 使用者上傳的圖重新編碼時共用的限制（#866 刊登照片、#1337 位置格局示意圖）。
// 兩處共用同一個排隊與同一組像素上限：機器只有 1 個 CPU 與 1 GB 記憶體，各排各的隊會讓兩邊同時解碼而用完記憶體。

/**
 * 像素數上限。很小的檔案能解開成很大的圖，用完機器 1 GB 的記憶體。手機常見的最高畫素是 4800 萬。
 * 漸進式的 JPEG 與交錯式的 PNG 不能邊讀邊縮，要整張解開，所以上限較低。
 */
export const MAX_PIXELS = 50_000_000;
export const MAX_PIXELS_PROGRESSIVE = 25_000_000;

let queue: Promise<unknown> = Promise.resolve();

/** 同一個執行個體一次只處理一張，同時上傳的排隊。`job` 不得丟例外，否則排在後面的會跟著失敗。 */
export function runImageJob<T>(job: () => Promise<T>): Promise<T> {
  const next = queue.then(job);
  queue = next;
  return next;
}

/** 讀檔頭看像素數，超過上限回 'too_many_pixels'，讀不出來回 'unreadable'，其餘回 null。 */
export async function checkImagePixels(bytes: Uint8Array): Promise<'too_many_pixels' | 'unreadable' | null> {
  try {
    const { width, height, isProgressive } = await sharp(bytes, { limitInputPixels: false }).metadata();
    if (!width || !height) return 'unreadable';
    return width * height > (isProgressive ? MAX_PIXELS_PROGRESSIVE : MAX_PIXELS) ? 'too_many_pixels' : null;
  } catch {
    return 'unreadable';
  }
}
