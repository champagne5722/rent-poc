// 承租人端點交 API 的呼叫（MIL-141 畫面段 B）。畫面只透過這裡呼叫 /api/tenant/cases/[id]/inspections。
// 回傳形狀與業者端的 inspection-api.ts 相同：{ ok: true, data } 或 { ok: false, status, code, message }，不丟例外。
// 子路徑與業者端相同（confirm、supplements、photos），所以直接用 inspection-api.ts 的 call、addSupplement 與 photoUrl，只換 API 根路徑。

import { addSupplement, call, inspectionsApiBase, photoUrl, type ApiResult } from '@/components/inspection/inspection-api';
import type { SupplementSubmit } from '@/components/inspection/InspectionSupplementForm';
import { tenantConfirmErrorText } from '@/lib/labels/tenant-inspection-labels';
import type { TenantInspectionView } from '@/lib/tenant/views';

export const TENANT_API_ROOT = '/api/tenant/cases';

export interface ConfirmResult {
  view: TenantInspectionView;
  alreadyConfirmed: boolean;
  /** 全部承租人都已確認，紀錄進入已確認。 */
  completed: boolean;
  /** 退租點交確認後，案件進入結算中。 */
  caseAdvanced: boolean;
}

/** 承租人確認一份點交紀錄。每位承租人各確認一次，重複按不報錯（alreadyConfirmed 為真）。 */
export const confirmInspection = (caseId: string, inspectionId: string): Promise<ApiResult<ConfirmResult>> =>
  call<ConfirmResult>(`${inspectionsApiBase(TENANT_API_ROOT, caseId)}/${inspectionId}/confirm`, { method: 'POST' }, tenantConfirmErrorText);

/** 承租人的補充紀錄。沒有照片送 JSON，有照片送 multipart。stance 是 disagree 時伺服器通知主辦組織。 */
export const submitTenantSupplement: SupplementSubmit = ({ caseId, inspectionId, body, files, stance }) =>
  addSupplement(caseId, inspectionId, body, files, { root: TENANT_API_ROOT, stance });

export const tenantPhotoUrl = (caseId: string, inspectionId: string, photoId: string): string => photoUrl(caseId, inspectionId, photoId, TENANT_API_ROOT);

/** 已簽點交證明的下載連結。下載是檔案，畫面用連結，不經 fetch。 */
export const tenantCertificateSignedPdfUrl = (caseId: string, certificateId: string): string => `${TENANT_API_ROOT}/${caseId}/inspection-certificates/${certificateId}/signed-pdf`;
