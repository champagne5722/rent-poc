import sharp from 'sharp';
import { checkImagePixels, MAX_PIXELS, runImageJob } from '../image-render/shared';
import { LISTING_PHOTO_EDGES, type ListingPhotoSize } from './photo-request';

// 刊登照片的重新編碼（#866，ADR-0114）。
// 手機拍的照片帶拍攝位置、時間與裝置資料，公開後能找到門牌。所以不挑著刪，整張重新產生：
// 解碼、照拍攝方向轉正、縮小、輸出 WebP。sharp 預設不輸出任何中繼資料，原檔附在尾端的資料也不會跟著走。
// 呼叫端只存這裡的輸出，原始檔不寫進檔案儲存。

const QUALITY = 76;

export type ListingPhotoImage = { ok: true; card: Uint8Array; full: Uint8Array } | { ok: false; error: 'unreadable' | 'too_many_pixels' };

// 排隊與像素上限和契約的位置格局示意圖共用（image-render/shared.ts）。
export function renderListingPhoto(bytes: Uint8Array): Promise<ListingPhotoImage> {
  return runImageJob(() => render(bytes));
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
    const refused = await checkImagePixels(bytes);
    if (refused) return { ok: false, error: refused };
    return { ok: true, card: await resized('card'), full: await resized('full') };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
