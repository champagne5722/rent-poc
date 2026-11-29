// 修繕照片的批次上傳（MIL-133 畫面段）。伺服器一次收一張，所以逐張上傳。
// 先用 photo-check.ts 檢查類型與大小（只讀，不修改入住點交的檔）。某一張失敗不中斷其他張，失敗的列出來讓使用者重試。

import { MAX_PHOTOS_PER_REPAIR } from '@/lib/repairs/content';
import { checkPhotoFile } from '@/components/inspection/photo-check';
import { uploadRepairPhoto } from './repair-api';

export interface FailedPhoto {
  file: File;
  message: string;
}

export interface UploadOutcome {
  uploaded: number;
  failed: FailedPhoto[];
}

/** 選檔時的檢查：張數與每張的類型、大小。回錯誤文字，沒有問題回 null。 */
export function checkPhotoSelection(files: readonly Pick<File, 'name' | 'type' | 'size'>[], alreadyHave = 0): string | null {
  if (alreadyHave + files.length > MAX_PHOTOS_PER_REPAIR) return `每筆修繕紀錄最多 ${MAX_PHOTOS_PER_REPAIR} 張照片，目前已有 ${alreadyHave} 張`;
  for (const file of files) {
    const problem = checkPhotoFile(file);
    if (problem) return `${file.name}：${problem}`;
  }
  return null;
}

export async function uploadPhotos(caseId: string, repairId: string, files: readonly File[], caption = ''): Promise<UploadOutcome> {
  const outcome: UploadOutcome = { uploaded: 0, failed: [] };
  for (const file of files) {
    const problem = checkPhotoFile(file);
    if (problem) {
      outcome.failed.push({ file, message: problem });
      continue;
    }
    const result = await uploadRepairPhoto(caseId, repairId, file, caption);
    if (result.ok) outcome.uploaded += 1;
    else outcome.failed.push({ file, message: result.message });
  }
  return outcome;
}
