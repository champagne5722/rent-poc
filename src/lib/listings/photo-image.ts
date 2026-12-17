import sharp from 'sharp';
import { LISTING_PHOTO_EDGES, type ListingPhotoSize } from './photo-request';

// 刊登照片的重新編碼（#866，ADR-0113）。
// 手機拍的照片帶拍攝位置、時間與裝置資料，公開後能找到門牌。所以不挑著刪，整張重新產生：
// 解碼、照拍攝方向轉正、縮小、輸出 WebP。sharp 預設不輸出任何中繼資料，原檔附在尾端的資料也不會跟著走。
// 呼叫端只存這裡的輸出，原始檔不寫進檔案儲存。

/** 像素數上限。很小的檔案能解開成很大的圖，用完 1 GB 的記憶體。手機常見的最高畫素是 4800 萬。 */
const MAX_PIXELS = 64_000_000;
const QUALITY = 76;

export type ListingPhotoImage = { ok: true; card: Uint8Array; full: Uint8Array } | { ok: false; error: 'unreadable' | 'too_many_pixels' };

export async function renderListingPhoto(bytes: Uint8Array): Promise<ListingPhotoImage> {
  const open = () => sharp(bytes, { limitInputPixels: MAX_PIXELS, sequentialRead: true });
  const render = async (size: ListingPhotoSize) => {
    const edge = LISTING_PHOTO_EDGES[size];
    const out = await open()
      .autoOrient()
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .webp({ quality: QUALITY })
      .toBuffer();
    return new Uint8Array(out);
  };
  try {
    const { width, height } = await sharp(bytes, { limitInputPixels: false }).metadata();
    if (width * height > MAX_PIXELS) return { ok: false, error: 'too_many_pixels' };
    // 一張做完再做下一張：機器只有 1 個 CPU 與 1 GB 記憶體
    const full = await render('full');
    return { ok: true, card: await render('card'), full };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
