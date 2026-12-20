import { checkPhotoFile } from '@/components/inspection/photo-check';
import { MAX_PHOTOS_PER_RECORD } from '../inspection-records/content';
import type { InspectionPhoto } from '../inspection-records/types';

// 點交草稿的照片上傳（#1103）。純函式：網路呼叫由呼叫端傳入，所以不碰 fetch。
// 伺服器仍是最後一道檢查（類型看檔頭、張數與大小）；這裡只讓使用者不必等上傳完才知道不行。

/** 屬於點交紀錄本身的照片。掛在補充紀錄上的照片不算。 */
export const draftPhotos = (photos: readonly InspectionPhoto[]): InspectionPhoto[] => photos.filter((p) => p.supplementId === null);

/** 這份點交紀錄還能再傳幾張。 */
export const photoSlotsLeft = (count: number): number => Math.max(0, MAX_PHOTOS_PER_RECORD - count);

export type UploadOutcome = { ok: true; data: InspectionPhoto } | { ok: false; message: string };

export interface UploadPhotosOptions {
  rowNo: number | null;
  caption: string;
  slotsLeft: number;
  upload: (file: File, options: { rowNo: number | null; caption: string }) => Promise<UploadOutcome>;
}

/**
 * 依序上傳。檔案不合規定的跳過並記原因；伺服器拒絕時停下，已成功的保留。
 * 選的張數超過剩下的名額時一張都不傳，免得傳到一半才被擋。
 */
export async function uploadPhotos(files: readonly File[], { rowNo, caption, slotsLeft, upload }: UploadPhotosOptions): Promise<{ photos: InspectionPhoto[]; errors: string[] }> {
  if (files.length > slotsLeft) return { photos: [], errors: [`這份點交紀錄最多 ${MAX_PHOTOS_PER_RECORD} 張照片，還能再傳 ${slotsLeft} 張。`] };
  const photos: InspectionPhoto[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const problem = checkPhotoFile(file);
    if (problem) {
      errors.push(`${file.name}：${problem}`);
      continue;
    }
    const result = await upload(file, { rowNo, caption });
    if (!result.ok) {
      errors.push(`${file.name}：${result.message}`);
      break;
    }
    photos.push(result.data);
  }
  return { photos, errors };
}
