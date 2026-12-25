import sharp from 'sharp';
import { checkImagePixels, MAX_PIXELS, runImageJob } from '../image-render/shared';

// 位置格局示意圖的重新編碼（#1337，做法同 ADR-0114）。
// 手機拍的圖帶拍攝位置、時間與裝置資料，所以不挑著刪，整張重新產生：解碼、照拍攝方向轉正、縮到長邊 2000 像素以內、
// 補白底、輸出 JPEG（PDF 函式庫讀不了 WebP）。sharp 預設不輸出任何中繼資料，原檔附在尾端的資料也不會跟著走。
// 呼叫端只存這裡的輸出，原始檔不寫進檔案儲存。
// 排隊與像素上限和刊登照片共用（image-render/shared.ts），不另寫一份。

/** 長邊上限（像素）。A4 印出來約 240 dpi，夠看清楚格局。 */
export const LAYOUT_DIAGRAM_MAX_EDGE = 2000;
const QUALITY = 85;

export type LayoutDiagramImage = { ok: true; jpeg: Uint8Array; width: number; height: number } | { ok: false; error: 'unreadable' | 'too_many_pixels' };

export function renderLayoutDiagram(bytes: Uint8Array): Promise<LayoutDiagramImage> {
  return runImageJob(() => render(bytes));
}

/** 不會丟例外：讀不出來的檔案回 unreadable，排在後面的照常處理。 */
async function render(bytes: Uint8Array): Promise<LayoutDiagramImage> {
  try {
    const refused = await checkImagePixels(bytes);
    if (refused) return { ok: false, error: refused };
    const { data, info } = await sharp(bytes, { limitInputPixels: MAX_PIXELS, sequentialRead: true })
      .autoOrient()
      .resize({ width: LAYOUT_DIAGRAM_MAX_EDGE, height: LAYOUT_DIAGRAM_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: QUALITY })
      .toBuffer({ resolveWithObject: true });
    return { ok: true, jpeg: new Uint8Array(data), width: info.width, height: info.height };
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}
