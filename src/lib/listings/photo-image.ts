import sharp from 'sharp';
import { LISTING_PHOTO_EDGES, type ListingPhotoSize } from './photo-request';

// 刊登照片的重新編碼（#866，ADR-0114）。
// 手機拍的照片帶拍攝位置、時間與裝置資料，公開後能找到門牌。所以不挑著刪，整張重新產生：
// 解碼、照拍攝方向轉正、縮小、輸出 WebP。sharp 預設不輸出任何中繼資料，原檔附在尾端的資料也不會跟著走。
// 呼叫端只存這裡的輸出，原始檔不寫進檔案儲存。

/**
 * 像素數上限。很小的檔案能解開成很大的圖，用完機器 1 GB 的記憶體。手機常見的最高畫素是 4800 萬。
 * 漸進式的 JPEG 與交錯式的 PNG 不能邊讀邊縮，要整張解開，所以上限較低。
 */
const MAX_PIXELS = 50_000_000;
const MAX_PIXELS_PROGRESSIVE = 25_000_000;
const QUALITY = 76;

export type ListingPhotoImage = { ok: true; card: Uint8Array; full: Uint8Array } | { ok: false; error: 'unreadable' | 'too_many_pixels' };

// 同一個執行個體一次只處理一張，同時上傳的排隊。機器只有 1 個 CPU 與 1 GB 記憶體。
let queue: Promise<unknown> = Promise.resolve();

export function renderListingPhoto(bytes: Uint8Array): Promise<ListingPhotoImage> {
  const job = queue.then(() => render(bytes));
  queue = job;
  return job;
}

/** 不會丟例外：讀不出來的檔案回 unreadable，排在後面的照常處理。 */
async function render(bytes: Uint8Array): Promise<ListingPhotoImage> {
  const resized = async (size: ListingPhotoSize) => {
    const edge = LISTING_PHOTO_EDGES[size];
    const out = await sharp(bytes, { limitInputPixels: MAX_PIXELS, sequentialRead: true })
      .autoOrient()
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .webp({ quality: QUALITY })
      .toBuffer();
    return new Uint8Array(out);
  };
  try {
    const { width, height, isProgressive } = await sharp(bytes, { limitInputPixels: false }).metadata();
    if (width * height > (isProgressive ? MAX_PIXELS_PROGRESSIVE : MAX_PIXELS)) return { ok: false, error: 'too_many_pixels' };
    return { ok: true, card: await resized('card'), full: await resized('full') };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
