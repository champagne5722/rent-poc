// 同意簽署要求與聯絡表（GitHub #537，規格 #505，migration 0105_consent_sign_requests）。
// 兩張 org 表都掛組織 RLS（org_isolation），但 app_rw 沒有任何直接權限，讀寫只經 org schema 的定義者函式：
//   org.end_consent_sign_request（結束要求，唯一能改狀態的函式）與 org.list_consent_sign_requests（讀取，不回個資與連結資料）。
// 所以不登記 orgTables（通用探測要以 app_rw 寫入再讀回），改登記 orgDefinerOnlyTables。
// 列的跨組織隔離、狀態轉移、聯絡列的刪除由 src/lib/consent-sign-requests/ 的行為測試驗證。
// 兩個函式在 org schema，不是 registry 函式，所以不需要 registry 的揭露登記。
import type { OrgDefinerOnlyTable, RlsRegistration } from './types';

const orgDefinerOnlyTables: Record<string, OrgDefinerOnlyTable> = {
  'org.consent_sign_requests': {
    reason:
      '同意簽署要求，每位共有人一列（#537）。app_rw 沒有任何權限。只經 org.end_consent_sign_request 變更狀態（單向，結束狀態不能轉回），經 org.list_consent_sign_requests 讀取。只存遮罩姓名，不存全名、手機號碼與 email。建立要求的函式由 #543 新增，連結欄位由 #542 寫',
  },
  'org.consent_sign_request_contacts': {
    reason:
      '同意簽署要求聯絡表，存手機號碼與選填 email，只為補寄邀請而保存（#537，決議 59）；要求還在時，前一手讀紀錄也用它比對並拿掉文字裡的聯絡資料，不回傳（org.case_record_contacts，#1593）。app_rw 沒有任何權限，連讀取也沒有。要求結束的同一個交易內由觸發器刪除。讀寫的函式由 #543 與 #544 新增',
  },
};

export const consentSignRequestsRls: RlsRegistration = { orgDefinerOnlyTables };
