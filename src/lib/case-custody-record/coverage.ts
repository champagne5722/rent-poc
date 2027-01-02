// org 的每張表都必須在「已關上」或「寫了原因」其中一邊（#1593，ADR-0122 決議 4）。boundary-suite.ts 逐表比對資料庫，不看欄位名稱。
//
// 新增一張 org 表時：
//   1. 內容屬於案件，或由經手方放在資料所在的組織：在 migration 的 org_isolation 加上 `<欄位> NOT IN (SELECT org.handed_over('<種類>'))`，寫法照 0532。
//   2. 前一手要讀得到換手前的內容時，加 zz_capture_case_record 觸發器，並在 org.handled_case_record 與 read.ts 補這張表。
//   3. 兩步之一不需要時，在這裡寫原因。原因要說明換手之後的經手方為什麼不會讓前一手看到新的東西。

/** 沒有關上的表。 */
export const NOT_CLOSED: Record<string, string> = {
  case_custodies: '經手紀錄本身。app_rw 沒有權限，只經定義者函式讀',
  case_record_versions: '前一手的紀錄從這裡讀。app_rw 沒有權限，只經 org.handled_case_record 讀，到迄日為止',
  consent_records: '使用者對告知事項的同意，屬於登錄的組織，不指到案件。接手的組織處理案件時記的，記下是它記的（recorded_by_org_id），兩邊各自只讀得到自己記的（0535）',
  consent_sign_request_contacts: '共有人的聯絡資料。app_rw 沒有權限，讀寫的函式由 0534 擋下前一手。讀前一手的紀錄時只在伺服器用來比對（org.case_record_contacts）',
  consent_sign_requests: '共有人同意的簽署要求。app_rw 沒有權限，讀寫的函式由 0534 擋下前一手',
  equipment_vocabulary: '組織自己的設備詞彙，只從組織自己的設定頁寫，案件不寫它',
  listing_photos: '組織自己的刊登的照片，案件不寫它',
  listings:
    '組織自己的刊登，不是案件資料。憑交出去的案件刊登的列，會隨那件案件結束自動下架（0430），從下架時間推得出案件何時結束；換手時就下架由 #1594 做，開放換手前必須完成',
  movable_categories: '組織自己的動產分類，只從組織自己的設定頁寫，案件不寫它',
  movable_holding_endings: '組織自己的動產的權利結束日，只從動產頁寫，案件不寫它',
  movable_holdings: '組織自己的動產的權利，只從動產頁寫，案件不寫它',
  movable_photos: '組織自己的動產的照片，只從動產頁寫，案件不寫它',
  movables: '組織自己的動產。案件結束時會寫回點交內容，經手過、今天不再經手的組織由 registry.write_back_on_case_end 略過（0534）',
  notifications: '通知收件組織的站內通知。換手之後的通知寫進現在的經手方的組織，前一手沒有新的一筆（actor-suite.ts）',
  ownership_nodes: '組織自己登錄的物件的所有權核對結果，由謄本與平台核對寫，案件不寫它',
  ownership_submissions: '組織自己送出的謄本，案件不寫它',
  properties: '組織自己的物件資料，只從物件頁與接受委託管理申請寫，案件不寫它',
};

/** 關上了、但前一手的紀錄裡不放的表。 */
export const NOT_RECORDED: Record<string, string> = {
  case_links: '案件之間的關係，不是經手期間做的事',
  case_members:
    '含承租人與屋主的身分連結，迄日起不給前一手。版本另外留（zz_capture_case_contacts），Email 只在伺服器用來比對並拿掉文字裡的聯絡資料（org.case_record_contacts）',
  case_member_names:
    '主辦組織替成員填的姓名，只有填的組織自己開的交易讀得到（app.home_org_id，0611）：接手的組織一直讀不到，迄日起前一手也讀不到。不留版本，前一手的紀錄裡的姓名取自合約',
  case_remitter_ids: '匯款帳號末碼，迄日起不給前一手',
  case_renewals: '續約與來源案件的連結，不是經手期間做的事',
  co_owner_consents: '含其他共有人的姓名與簽名，迄日起不給前一手',
  before_start_cancellations: '只有屋主自管的租賃案件有。含屋主填的原因；解除的結果在案件事件',
  before_start_cancellation_consents: '起租前解除的同意，含雙方簽名的掃描檔；解除的結果在案件事件',
  before_start_cancellation_notices: '起租前解除通知承租人的紀錄，含收件人；解除的結果在案件事件',
  contract_layout_diagrams: '圖建立後不得修改，前一手的紀錄引用著就刪不掉，所以不留版本，紀錄直接讀現在的列',
  leasing_authorities: '出租權源，由系統算出',
  listing_inquiries:
    '刊登收到的詢問，含承租人的聯絡資料。擬成交出去的合約的那一筆關上，其他詢問照舊（0535）。只認得從詢問擬約的承租人，他另外留過、沒有擬約的詢問認不出來',
  notification_emails: '信的收件人與內容，含聯絡資料',
  outbox: '派送佇列，不是案件內容',
  paper_confirmations: '紙本確認連結與簽署人聯絡資料；簽署結果在合約歷程',
  paper_signings: '紙本送簽的聲明與掃描；已簽的檔案在 sign_task_files',
  payment_accounts: '收款帳戶屬於登錄它的組織，不屬於案件：前一手登錄的照舊讀得到現在的列，別的組織登錄的不給前一手',
  signature_records: '執業人員的簽章資料；簽署結果在合約歷程',
  signers: '含簽署人的 Email，只在伺服器用來比對（org.case_record_contacts）；簽署結果在合約歷程',
  signing_lapses: '簽署失效的處理狀態；結果在合約歷程',
  sublease_consent_deliveries: '附件二的交付信與連結，含收件人',
  sublease_owner_notices: '通知出租人的信，含收件人；通知這件事在案件事件',
};
