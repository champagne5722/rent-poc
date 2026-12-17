// 承租人報修表單的驗證（MIL-141）。純函式，沒有 I/O，也不依賴 React。
// 規則與伺服器的 src/lib/repairs/content.ts 一致。伺服器仍然是最後一道檢查，這裡只負責讓使用者早一點看到問題。
// 表單有兩個文字欄位、對應設備（選填）與照片。報修人、管道、報修日由伺服器決定，表單沒有這些欄位。

import { checkPhotoFile } from '@/components/inspection/photo-check';
import { DESCRIPTION_MAX_CHARS, LOCATION_MAX_CHARS, MAX_PHOTOS_PER_TENANT_REPORT } from '@/lib/repairs/content';
import { TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';

export interface TenantReportForm {
  description: string;
  location: string;
  /** 設備附件的列序號。空字串是不指定。 */
  annexRowNo: string;
}

export type TenantReportField = Exclude<keyof TenantReportForm, 'annexRowNo'>;
export type TenantReportErrors = Partial<Record<TenantReportField, string>>;

export const TENANT_REPORT_FIELD_ORDER: readonly TenantReportField[] = ['description', 'location'];

export const emptyTenantReportForm = (): TenantReportForm => ({ description: '', location: '', annexRowNo: '' });

const len = (text: string): number => [...text.trim()].length;

export function validateTenantReport(form: TenantReportForm): TenantReportErrors {
  const errors: TenantReportErrors = {};
  if (form.description.trim() === '') errors.description = TENANT_REPAIR_TEXT.descriptionRequired;
  else if (len(form.description) > DESCRIPTION_MAX_CHARS) errors.description = TENANT_REPAIR_TEXT.descriptionTooLong(DESCRIPTION_MAX_CHARS);
  if (len(form.location) > LOCATION_MAX_CHARS) errors.location = TENANT_REPAIR_TEXT.locationTooLong(LOCATION_MAX_CHARS);
  return errors;
}

/** 只留下已經「離開過」或送出過的欄位的錯誤（F8）。輸入中不會冒出新的錯誤，已出現的錯誤在修正後馬上消失。 */
export function visibleErrors(errors: TenantReportErrors, touched: ReadonlySet<TenantReportField>, submitted: boolean): TenantReportErrors {
  if (submitted) return errors;
  const shown: TenantReportErrors = {};
  for (const key of TENANT_REPORT_FIELD_ORDER) {
    const message = errors[key];
    if (message !== undefined && touched.has(key)) shown[key] = message;
  }
  return shown;
}

/** 選照片時的檢查：張數與每張的類型、大小。回錯誤文字，沒有問題回 null。 */
export function checkTenantPhotos(files: readonly Pick<File, 'name' | 'type' | 'size'>[]): string | null {
  if (files.length > MAX_PHOTOS_PER_TENANT_REPORT) return TENANT_REPAIR_TEXT.tooManyPhotos;
  for (const file of files) {
    const problem = checkPhotoFile(file);
    if (problem) return `${file.name}：${problem}`;
  }
  return null;
}
