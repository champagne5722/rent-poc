// 哪些指到案件的表不必對前一手關上，或不必留版本（#1593，ADR-0122 決議 4）。boundary-suite.ts 逐表比對資料庫。
//
// 新增一張有 case_id、contract_id、sign_task_id、subject_id、paper_signing_id 或 source_case_id 的 org 表時：
//   1. 在 migration 的 org_isolation 加上 `<欄位> NOT IN (SELECT org.handed_over('<種類>'))`，寫法照 0532。
//   2. 前一手要讀得到換手前的內容時，加 zz_capture_case_record 觸發器，並在 org.handled_case_record 與 read.ts 補這張表。
//   3. 兩步之一不需要時，在這裡寫原因。

/** 沒有關上的表。 */
export const NOT_CLOSED: Record<string, string> = {
  case_custodies: '經手紀錄本身。app_rw 沒有權限，只經定義者函式讀',
  consent_sign_requests: '共有人同意的簽署要求。app_rw 沒有權限，讀寫的函式由 0534 擋下前一手',
  listing_inquiries: '組織自己的刊登收到的詢問，不是案件資料',
  listings: '組織自己的刊登，不是案件資料',
};

/** 關上了、但前一手的紀錄裡不放的表。 */
export const NOT_RECORDED: Record<string, string> = {
  case_links: '案件之間的關係，不是經手期間做的事',
  case_members: '含承租人與屋主的身分連結，迄日起不給前一手',
  case_remitter_ids: '匯款帳號末碼，迄日起不給前一手',
  case_renewals: '續約與來源案件的連結，不是經手期間做的事',
  co_owner_consents: '含其他共有人的姓名與簽名，迄日起不給前一手',
  leasing_authorities: '刊登權的來源，由系統算出',
  notification_emails: '信的收件人與內容，含聯絡資料',
  outbox: '派送佇列，不是案件內容',
  paper_confirmations: '紙本確認連結與簽署人聯絡資料；簽署結果在合約歷程',
  paper_signings: '紙本送簽的聲明與掃描；已簽的檔案在 sign_task_files',
  signature_records: '執業人員的簽章資料；簽署結果在合約歷程',
  signers: '含簽署人的 Email；簽署結果在合約歷程',
  signing_lapses: '簽署失效的處理狀態；結果在合約歷程',
  sublease_consent_deliveries: '附件二的交付信與連結，含收件人',
  sublease_owner_notices: '通知出租人的信，含收件人；通知這件事在案件事件',
};
