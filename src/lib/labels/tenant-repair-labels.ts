// 承租人端修繕分頁的文字（MIL-141、MIL-140）。純常數與純函式，畫面與測試共用。
// 稱謂用法定稱謂：出租人、承租人。平台只記錄，不判斷期限是否相當，也不判斷費用該由誰負擔。
// 這個檔不寫預設天數，不寫「逾期」「違約」「應由」這類判斷的說法。

import { MAX_PHOTOS_PER_TENANT_REPORT } from '../repairs/content';

export const TENANT_REPAIR_TAB_KEY = 'repairs';
export const TENANT_REPAIR_TAB_LABEL = '修繕';

/** 案件在這些狀態時承租人才能報修（與伺服器的動作表 repair.report 一致）。控制項另外看 readOnly。 */
export const TENANT_REPAIR_OPEN_STATES: readonly string[] = ['active', 'move_out', 'settling'];

export const TENANT_REPAIR_TEXT = {
  loading: '正在讀取修繕紀錄',
  loadFailed: '目前無法讀取修繕紀錄，請稍後再試。',
  listTitle: '修繕紀錄列表',
  emptyTitle: '還沒有修繕紀錄',
  emptyDetail: '有需要修繕的地方時，請按「我要報修」。',
  readOnlyEmpty: '這個案件沒有修繕紀錄。',
  readOnlyNotice: '案件已結束，修繕紀錄只能查看，不能再報修。',
  notOpenNotice: '案件目前不在租賃中，還不能報修。',
  reportHint: '報修後，出租人或代管業者會收到通知。平台只記錄，不判斷期限是否相當。',
  reportButton: '我要報修',
  reportTitle: '報修',
  fieldDescription: '報修內容',
  fieldDescriptionHint: '請說明哪裡壞了、什麼時候開始。',
  fieldLocation: '損壞部位（選填）',
  fieldAnnexRow: '對應設備（選填）',
  annexRowGone: '合約的設備清單沒有這一列，請重新整理頁面後再選。',
  fieldPhoto: '照片（選填）',
  photoRule: `照片最多 ${MAX_PHOTOS_PER_TENANT_REPORT} 張，每張 10 MB 以內，格式是 JPEG 或 PNG。送出後不能補照片，請一次選好。`,
  photoSelected: (n: number) => `已選 ${n} 張，最多 ${MAX_PHOTOS_PER_TENANT_REPORT} 張`,
  tooManyPhotos: `照片最多 ${MAX_PHOTOS_PER_TENANT_REPORT} 張，請重新選擇。`,
  descriptionRequired: '請填報修內容，說明哪裡壞了',
  descriptionTooLong: (max: number) => `報修內容最長 ${max} 字，請刪減`,
  locationTooLong: (max: number) => `損壞部位最長 ${max} 字，請刪減`,
  summaryTitle: '還不能送出',
  submit: '送出報修',
  cancel: '取消',
  submitted: '已送出報修',
  rejected: '現在不能報修。案件可能已結束或不在租賃中，請重新整理頁面確認。',
  genericError: '送出沒有成功，請稍後再試。',
  mineTag: '我報的',
  reportedOn: '報修日',
  reporter: '報修人',
  location: '損壞部位',
  description: '報修內容',
  handler: '處理者',
  startedAt: '開始處理',
  processTitle: '處理與回應',
  processNote: '處理過程是處理者自己填的紀錄。平台只記錄，不判斷期限是否相當。',
  processEmpty: '出租人或代管業者還沒有回應。',
  completionTitle: '完成資料',
  cancellationTitle: '取消資料',
  cancelReason: '取消原因',
  noCancelReason: '沒有填原因',
  photosTitle: '照片',
  noPhotos: '沒有照片。',
  imageOf: (n: number) => `修繕照片 ${n}`,
} as const;

/**
 * 報修失敗時的文字。404、403、409 都是「現在不能報修」：伺服器對非成員、案件不存在、案件已結束與不適用的案件
 * 回同一種拒絕，畫面分不出原因，一律寫固定文字。400 與 413 是請求本身的問題，伺服器的訊息已經寫明怎麼修正。
 */
export function tenantRepairErrorText(status: number, code: string | null, serverMessage?: string | null): string {
  if (code === 'too_many_photos') return TENANT_REPAIR_TEXT.tooManyPhotos;
  if (code === 'unknown_annex_row') return TENANT_REPAIR_TEXT.annexRowGone;
  if (status === 403 || status === 404 || status === 409) return TENANT_REPAIR_TEXT.rejected;
  if ((status === 400 || status === 413) && serverMessage) return serverMessage;
  return TENANT_REPAIR_TEXT.genericError;
}
