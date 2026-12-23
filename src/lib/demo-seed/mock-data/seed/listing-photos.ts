import fs from 'node:fs';
import path from 'node:path';
import type { ListingCode } from '../codes';
import { floorPlanPng } from './photo-art';

// 示範刊登的照片與說明（#1327）。
// 公開的 LS-01 到 LS-05 放 Pexels 的室內實景照片（Pexels License，來源清單在 assets/demo-listing-photos/sources.json）。
// 下架的 LS-06 到 LS-08 沒有備照片，維持程式產生的平面示意圖（photo-art.ts）。
// 照片檔只給種子與補資料讀：放在 assets/，不在 public/，Dockerfile 的執行階段也不複製它，所以不進正式的映像檔。

/** 示範刊登的說明都以這句開頭。驗收（scripts/ci/demo-acceptance-map.mjs）用它分辨示範刊登，不得改。 */
export const DEMO_DESCRIPTION_LEAD = '示範資料，不是真實租屋。';
/** 舊種子的說明（照片是平面示意圖）。補資料只在刊登的說明與它完全相同時，才換成新說明。 */
export const OLD_DEMO_DESCRIPTION = `${DEMO_DESCRIPTION_LEAD}照片是程式產生的平面示意圖。`;
/** 放了實景照片的刊登的說明。 */
export const PHOTO_DEMO_DESCRIPTION = `${DEMO_DESCRIPTION_LEAD}照片是 Pexels 的室內實景照片，不是這間租屋本身。`;

export const DEMO_PHOTO_DIR = 'assets/demo-listing-photos';

interface SourceRow {
  file: string;
  listing: string;
  index: number;
}

let sources: readonly SourceRow[] | null = null;
function sourceRows(): readonly SourceRow[] {
  sources ??= JSON.parse(fs.readFileSync(path.join(process.cwd(), DEMO_PHOTO_DIR, 'sources.json'), 'utf8')) as SourceRow[];
  return sources;
}

/** 這筆刊登的實景照片檔名，依第幾張排列。沒有實景照片的刊登回空陣列。 */
export function realPhotoFiles(code: ListingCode): string[] {
  return sourceRows()
    .filter((r) => r.listing === code)
    .sort((a, b) => a.index - b.index)
    .map((r) => r.file);
}

export const hasRealPhotos = (code: ListingCode): boolean => realPhotoFiles(code).length > 0;

/** 實景照片的原始檔。 */
export function realPhotoBytes(code: ListingCode, index: number): Uint8Array | null {
  const file = realPhotoFiles(code)[index];
  return file ? new Uint8Array(fs.readFileSync(path.join(process.cwd(), DEMO_PHOTO_DIR, file))) : null;
}

/** 種子放的第 index 張照片（從 0 起）：有實景照片的用實景照片，其他用平面示意圖。交給 renderListingPhoto 重新編碼。 */
export async function demoPhotoBytes(code: ListingCode, index: number): Promise<Uint8Array> {
  return realPhotoBytes(code, index) ?? (await floorPlanPng(code, index));
}

/** 種子寫進刊登的說明。 */
export const demoDescriptionFor = (code: ListingCode): string => (hasRealPhotos(code) ? PHOTO_DEMO_DESCRIPTION : OLD_DEMO_DESCRIPTION);
