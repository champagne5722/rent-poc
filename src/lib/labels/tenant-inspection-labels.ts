// 承租人案件頁「點交」分頁的文字（MIL-141 畫面段 B）。分頁標籤、空狀態、確認、補充紀錄的不同意、點交證明的狀態列與錯誤文字。
// 與業者端共用的文字（點交紀錄的欄位、補充紀錄的標題）在 inspection-labels.ts，這裡只放承租人端才有的字。
// 稱謂用法定稱謂：出租人、承租人。平台不代承租人確認，也沒有自動確認或自動視為完成的說法。每句 40 字以內。

import { inspectionErrorText } from './inspection-labels';

export const TENANT_INSPECTION_TEXT = {
  tabLabel: '點交',
  tabPendingTag: '待確認',
  // 空狀態
  moveInEmpty: '出租人還沒有送出入住點交。送出後，你會在這裡看到內容並確認。',
  moveOutEmpty: '還沒有退租點交。出租人送出退租點交後，你會在這裡看到內容並確認。',
  // 案件狀態提示
  settlingNotice: '案件在結算中。你仍然能新增補充紀錄，但不能再確認點交。',
  closedNotice: '這個案件已結束，點交紀錄只能查看。',
  // 等待確認
  waitingDetail: '請看過內容與照片。沒有問題就按確認。不同意時，請新增補充紀錄並標示不同意。',
  confirmedClosed: '點交紀錄已鎖定。案件已結束，只能查看。',
  waitingMineDone: '你已確認這份紀錄，等其他承租人確認。',
  waitingSettling: '案件在結算中，這份紀錄不能再確認。你仍然能新增補充紀錄。',
  waitingClosed: '案件已結束，這份紀錄不能再確認。',
  myPendingName: '你',
  otherPendingName: '其他承租人',
  // 確認
  confirmTitle: (kindLabel: string) => `確認${kindLabel}`,
  confirmHint: '確認表示你同意這份紀錄的內容。全部承租人確認後，紀錄才算完成。',
  /** 入住與退租的確認鈕可能同時出現，名稱帶上種類。 */
  confirmButton: (kindLabel: string) => `確認${kindLabel}紀錄`,
  confirmModalTitle: '確認這份點交紀錄？',
  confirmModalBody: '確認後，這份紀錄不能再修改。你仍然能新增補充紀錄。',
  confirmOk: '確認',
  confirmCancel: '先不要',
  confirmDone: '已確認這份點交紀錄',
  confirmDoneAllDone: '已確認。全部承租人都已確認，這份紀錄完成。',
  confirmInvalid: '這份點交紀錄現在不能確認。請重新整理頁面。',
  // 補充紀錄的不同意
  disagreeLabel: '我不同意這份紀錄的內容',
  disagreeHint: '標示不同意後，出租人或代管業者會收到站內通知。通知不含你寫的內容。',
  // 點交證明的狀態列
  certificateTitle: '點交證明',
  certificateNone: '出租人還沒有送出點交證明。送出後，簽署信會寄到你的 email。',
  certificateSigning: '點交證明簽署中。簽署完成後，案件才會進入結算中。',
  certificateCompleted: '點交證明已完成簽署。',
  certificateLapsed: '點交證明已失效，等待出租人重新產出。',
  certificateDownload: '下載已簽點交證明',
  certificateNotIntact: '點交證明的內容與產出時不一致，暫時不能下載。請聯絡出租人。',
  certificateSentAt: '送簽時間',
  certificateCompletedAt: '完成時間',
  certificateLapsedAt: '失效時間',
} as const;

/** 承租人確認點交失敗的文字。invalid_transition 在這裡的意思是紀錄已不在待確認，與業者端「已經送出」不同。 */
export function tenantConfirmErrorText(code: string | null | undefined, serverMessage?: string | null): string {
  if (code === 'invalid_transition') return TENANT_INSPECTION_TEXT.confirmInvalid;
  return inspectionErrorText(code, serverMessage);
}
