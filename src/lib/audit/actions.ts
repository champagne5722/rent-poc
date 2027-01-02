// 稽核事件的動作名稱（ADR-0019，MIL-82）。程式內的常數清單，是唯一的來源。
//
// 規則：
// - 格式是 `領域.動詞`，小寫英數與底線，與資料庫 audit.events 的 CHECK 一致。
// - 新增動作時只改這裡。appendAudit 在執行期拒絕清單外的動作，verifyChain 把清單外的動作當成問題回報。
// - 動作名稱一旦寫進事件就刪不掉。已用過的名稱不得改名，只能新增。
// - 範圍依 PRD P0-23 與架構 4.7。各線補自己的動作時，附上對應的票號。

export const AUDIT_ACTIONS = [
  // 營運者與維運（MIL-82）
  'operator.access', // 平台營運者存取組織資料，withTx 的 operator 脈絡自動寫入
  'break_glass.start', // 維運事故使用 break-glass 角色，開始
  'break_glass.end', // 結束
  'demo_seed.write', // #856：示範資料的種子（demo_seeder）帶入時間的寫入。payload 放寫入的種類、帶入的時間與實際寫入的時間，不放個資（ADR-0115）
  'platform_theme.update', // #1132：平台營運者調整或還原後台的品牌色，寫在平台組織的鏈（由資料庫函式 control.set_platform_brand 寫入）。payload 只放變更前後的色碼，空值代表預設

  // 權限（PRD P0-23：成員與權限變更、承租人登入、移交生效）
  'member.grant', // 成員加入組織。建組織時的第一位 admin、被邀請者登入後成為成員（MIL-106）
  'member.revoke', // 成員被移除。同交易刪除該帳號以此組織為身分的 session（MIL-106）
  'member.role_change',
  'member.invite', // MIL-106：admin 以 email 邀請，payload 放角色與邀請 ID，不放 email
  'member.invite_cancel',
  'org.create', // MIL-106：第一次登入時建立屋主或執業主體組織，寫進新組織自己的鏈
  'tenant.login',
  'auth.login', // MIL-103：屋主、經理人、營運者登入。有組織身分時寫該組織的鏈，其餘寫平台鏈。payload 放 actor_identity_level
  'auth.logout',
  'auth.membership_rejected', // MIL-103：每個請求重查成員資格，失效時拒絕並留紀錄（P0-02 AC6）
  'handover.take_effect',

  // 判定（出租權源判定、重複審核判定、執業主體與執業人員驗證）
  'rental_right.judge',
  'rental_right.verify',
  'rental_right.revoke',
  'duplicate_review.judge',
  'practice_entity.verify',
  'practice_entity.register', // MIL-106：經理人送出統編登錄。統編已被別人登錄時（改排審核台）事件也一樣，不讓匯出稽核的人推出別的組織存在
  'practice_entity.submit', // MIL-109：執業主體送出業別與證字號，寫在送件組織自己的鏈。payload 只放業別與狀態轉移，不放證字號
  'practice_entity.claim_resolve', // MIL-109：營運者判定第二個組織認領同一統編的歸屬，寫在平台組織的鏈
  'practitioner.verify', // MIL-111：營運者核對證書、任職、同意書，寫在平台組織的鏈。payload 放核對紀錄 ID、層級、結果與狀態轉移
  'practitioner.submit', // MIL-111：執業人員本人登錄或補件證書，寫在登錄者組織的鏈。payload 只放證書種類與狀態轉移，不放證號
  'employment.create', // MIL-111：建立待驗證任職，payload 放任職 ID、證書種類與是否需要同意書
  'employment.end', // MIL-111：結束任職，payload 放任職 ID 與結束日

  // 規則（專任阻擋與提示、簽章人員指派、狀態改為已失效）
  'rule.full_time_block', // MIL-111：專任規則阻擋（建立任職或營運者核對相符），payload 放證號、時間與原因，不放別的組織的任何資料
  'rule.full_time_notice', // MIL-111：專任規則提示（經紀人員掛第二家要求同意書，或同意書尚未核對），payload 同上
  'signer.assign',
  'signature.route',
  'contract.invalidate',

  // 物件身分、合約
  'property.create', // MIL-81：物件建立、修改、刪除，payload 只放租賃單位 ID 與被改的欄位名稱
  'property.update',
  'property.delete',
  'property.anchor_key', // MIL-143：補建號，payload 只放租賃單位 ID，不放鍵與地址
  'property.anchor_collision', // MIL-144、MIL-196：鍵撞到別的組織，已送審核台。MIL-221 起不再寫入：登錄是申請，不比對別人（ADR-0031）。名稱保留，因為已寫入的事件刪不掉，鏈驗證要認得它。原本只寫在平台組織的鏈，payload 只放宣稱方組織 ID 與審核單號
  'property.anchor_collision_limited', // MIL-144：24 小時內的撞號回應超過上限，建立失敗。MIL-196 起不再寫入：超過次數改為審核台的內部警示。MIL-221 起連警示也沒有。名稱保留，因為已寫入的事件刪不掉
  'property.registration_withdraw', // MIL-221：收回登錄申請，寫在收回者自己的鏈。payload 只放租賃單位 ID，不放建號與地址。有沒有衝突個案不影響這筆事件
  'property.sublet_create', // MIL-145：新增分租單位，payload 只放租賃單位 ID 與單位後綴，不放房號與地址
  'property.source_create', // MIL-210 後半：業者接受申請時，為申請含的租賃單位在業者組織建營運資料，寫在業者的鏈。payload 只放租賃單位 ID 與申請 ID，不放屋主組織與地址
  'property.archive', // MIL-145：有合約的物件刪除時改為封存，payload 只放租賃單位 ID
  'ownership.roster.record', // MIL-223：核對通過時記錄所有權部，寫在登錄方自己的鏈。payload 只放共有的類型、列數與列印日期，不放遮罩姓名
  'ownership.conflict.open', // MIL-208：兩方都通過核對，衝突個案建立。只寫在平台組織的鏈（由資料庫函式寫入）。payload 只放項目編號與雙方的組織 ID
  'ownership.conflict.contact', // MIL-208：營運者記一筆聯絡。只寫在平台組織的鏈。payload 只放聯絡編號、對象與管道，不放結果文字
  'ownership.conflict.withdraw', // MIL-221：後來的一方收回登錄申請，個案以 later_withdrawn 結案。只寫在平台組織的鏈（由資料庫函式寫入）。payload 只放後來一方的組織 ID
  'ownership.conflict.decide', // MIL-208：營運者決定。只寫在平台組織的鏈。payload 放決定與進行中的案件數，不放理由
  'ownership.change.apply', // MIL-225：所有權變更（規則 3）通過，換成新的所有權部。只寫在平台組織的鏈（由資料庫函式寫入）。payload 只放失效的節點數，不放組織名稱與 ID
  'ownership.submit', // MIL-201：送出第二類謄本，寫在送件組織自己的鏈。payload 只放送件 ID、是否有信託登記與檔案大小，不放姓名與檔名
  'co_owner_consent.upload', // MIL-227：上傳共有人同意書，寫在上傳者組織自己的鏈（由資料庫函式寫入）。payload 只放合約 ID、種類、涵蓋的列數與檔案大小，不放姓名與檔名。讀原檔記 vault.read
  'co_owner_consent.withdraw', // MIL-227：上傳者撤下待核對的同意書，寫在自己的鏈（由資料庫函式寫入）。payload 只放合約 ID
  'co_owner_consent.verify', // MIL-227 資料段二甲：營運者核對通過，寫在上傳者組織的鏈，行為者是營運者（由資料庫函式寫入）。payload 只放合約 ID、種類、涵蓋的列數與範本版本
  'co_owner_consent.reject', // MIL-227 資料段二甲：營運者退回，同上。payload 只放合約 ID、種類與固定的原因碼，不放任何文字
  'co_owner_consent.end', // MIL-227 資料段二甲：營運者記錄共有人撤回同意，同上。payload 只放合約 ID、固定的原因碼與合約狀態
  'request.create', // MIL-206：業者產生申請連結，寫在業者的鏈。payload 只放申請 ID、種類與是否有代填資料，不放碼與代填內容
  'request.link_reissue', // GitHub #253：業者重新產生一般申請的連結，寫在業者的鏈。payload 是空的：不放新碼與舊碼
  'request.claim', // MIL-206：屋主組織第一次綁定連結，寫在屋主的鏈。業者的鏈沒有這筆事件
  'request.confirm_draft', // MIL-206：屋主確認業者代填的資料，寫在屋主的鏈。payload 放申請 ID、租賃單位 ID 與是否轉入謄本
  'request.submit', // MIL-206：屋主送出申請，寫在屋主的鏈。payload 放申請 ID 與租賃單位數量
  'request.withdraw', // MIL-206：屋主收回申請，寫在屋主的鏈。payload 只放申請 ID
  'request.attach_file', // MIL-206：業者代傳謄本，寫在業者的鏈。payload 只放檔案大小，不放檔名與謄本表單欄位
  'request.file_read', // MIL-206：業者讀自己代傳的謄本原檔，寫在業者的鏈。payload 只放申請 ID
  'request.accept', // MIL-210：業者接受申請，寫在業者的鏈。payload 放指派的管理人員的任職 ID，不放管理人員的名稱
  'request.decline', // MIL-210：業者不接受申請，寫在業者的鏈。payload 是空的：不收原因，也不存原因
  'request.end', // MIL-210：業者或屋主結束已接受的申請，寫在呼叫者自己的鏈。payload 是空的：不收原因
  'request.contract_sent', // MIL-239：業者標記申請的合約已送出，寫在業者的鏈。payload 只放案件 ID
  'request.complete', // MIL-239：合約全員簽完，申請轉成已完成，寫在業者的鏈。payload 只放案件 ID
  'request.principal_notice', // MIL-212：屋主補同意「申請送出者資料告知」，寫在屋主的鏈。payload 放申請 ID 與告知版本
  'request.principal_read', // MIL-239：業者讀委託人（屋主送出者）的姓名與 email，寫在業者的鏈。payload 是空的：不放姓名與 email
  'contract.create', // MIL-83：合約的建立、複製、刪除。payload 只放 ID 與類型，不放姓名、地址、租金
  'contract.copy',
  'contract.delete',
  'anchor.merge',
  'handover.seal',
  'handover.accept',
  'contract.signed_hash',

  // 案件（MIL-115）。狀態轉移不在這裡：案件事件表已完整記錄，這裡只記建立、成員異動與未結結案
  'case_document.credential_lapsed', // 經紀人簽署說明書時不可簽章（#855），payload 放文件 ID 與任務是不是已完成
  'case_document.create', // 建立附件二或不動產說明書的草稿，payload 放文件 ID 與種類，不放檔名與內容（#855）
  'case.broker_assign', // 經紀業者替仲介成交的租約指派自家的經紀人（#855），payload 放租約案件 ID 與任職 ID
  'case.disclosure_submit', // 經紀業者上傳不動產說明書（#855），payload 放租約案件 ID 與檔案雜湊
  'case.create', // 建立案件，payload 放案件種類與業務類型
  'case_member.add', // 加入案件成員，payload 放案件 ID、關係與 party ID，不放 email
  'case_member.replace_email', // 更新承租人 email（MIL-121，P0-21 AC5），payload 放關係、舊與新的 party ID，不放 email
  'case_member.set_name', // 主辦組織改自己替承租人或共同承租人填的姓名（migration 0611），payload 放關係與成員列的編號，不放姓名
  'case.renew', // 屋主對生效中的自租案件建立續約（#1473），payload 放來源案件與續約案件的 ID，不放姓名、地址、租金
  'case_member.end', // 換承租人之後重新送簽，前一位承租人的成員資格結束（#1268），payload 放關係與 party ID，不放 email
  'case.unsettled_close', // 有未結事項仍結案（ADR-0016 決議 6），payload 放未結原因

  // 告知與同意（P0-24，MIL-84）
  'consent.record',

  // 敏感文件（含讀取）
  'vault.read',
  'vault.upload', // MIL-109：證據檔登記，payload 放檔案 ID、對象與大小，不放檔名
  'vault.delete', // MIL-109：證據檔刪除，payload 放原因與刪除方式（ADR-0017 補充，P0-04 AC5）

  // 收款帳戶（MIL-118）：payload 只放 ID、持有人種類與帳戶性質，不放姓名與銀行識別
  'payment_account.register',
  'payment_account.update',
  'payment_account.deactivate',

  // 接上案件的帳務設定（MIL-123）：payload 只放 ID、數量與旗標值，不放戶名、帳號與原因（原因存在修改紀錄表）
  'case_ledger.open', // 合約全員完成，同交易建立押金台帳與應收期別
  'case_ledger.cancel_periods', // 合約提前終止，終止日之後的期別改 cancelled
  'case.social_housing_change', // 修改社宅旗標，原因存在 org.case_social_housing_changes
  'case_remitter.add', // 登錄匯款識別，payload 只放種類
  'case_remitter.remove',
  'case.default_accounts_set', // 設定租金與押金的預設收款帳戶，payload 只放帳戶 ID

  // 帳務（鏡像帳與押金分錄、報表產生、手動繳租提醒）
  'ledger.entry',
  'ledger.reverse',
  'deposit.confirm',
  'report.generate',
  'rent_reminder.manual',

  // 動產的類別與種類（#508，規格 #461）：payload 只放編號、列舉值與被修改的欄位名稱，不放名稱
  'movable_category.create', // 組織新增自己的類別，payload 放性質
  'movable_category.disable', // 停用類別，payload 放欄位名稱
  'movable_kind.create', // 新增種類（設備詞彙庫項目），payload 放類別 ID
  'movable_kind.disable', // 停用種類，payload 放欄位名稱

  // 動產（#509，規格 #461）：payload 只放編號、列舉值與被修改的欄位名稱，不放名稱、型號、狀況與自由文字
  'movable.create', // 登記動產，payload 放種類 ID，帶取代的動產或拆分來源時再放它們的 ID
  'movable.update', // 修改動產，payload 放被修改的欄位名稱
  'movable.split', // 拆分（#512）：原本那一筆的事件，payload 放拆出的那一筆的編號
  'movable.retire', // 標記不再使用（#512），payload 放原因
  'movable.replace', // 汰換（#512）：被取代的那一筆的事件，payload 放取代它的動產的編號
  'movable_holding.create', // 新增動產的持有關係（#511），payload 放動產與所有權人的編號、持有的方式
  'movable_holding.end', // 結束動產的持有關係（#511），payload 放動產編號
  'movable.photo_add', // 新增動產照片（#513），payload 放照片編號與檔案類型
  'movable.photo_remove', // 移除動產照片（#513），payload 放照片編號

  // 點交證明（MIL-138 段二）：payload 只放 ID、種類、規則列、雜湊與原因，不放姓名、度數、屋況與補充內容
  'inspection_certificate.generate', // 出租人從已確認的點交紀錄產出證明，payload 放紀錄 ID、種類與內容快照的 SHA-256
  'inspection_certificate.send', // 送簽，payload 放規則列 ID 與規則表版本
  'inspection_certificate.complete', // 全員完成簽署，證明標為已完成。行為者是系統（簽署事件）
  'inspection_certificate.lapse', // 拒簽或撤回，證明失效。payload 放原因
  'inspection_certificate.discard', // 送簽前由出租人作廢，之後得重新產出
  'inspection_certificate.credential_lapsed', // 簽署時執業人員不可簽章（簽署當下判定），payload 放席位 rule_id 與是否已全員完成
  'inspection_certificate.auto_void_failed', // 不可簽章後的自動撤回失敗，需要出租人手動撤回

  // 點交紀錄（MIL-135）：payload 只放紀錄 ID、種類、狀態與數量，不放度數、屋況描述、補充內容與檔名。
  // 命名用 inspection：handover 是移交包，不得混用
  'inspection.create', // 出租方建立點交紀錄，payload 放紀錄 ID、種類與設備列數
  'inspection.update', // 出租方改草稿，payload 放紀錄 ID 與被改的欄位名稱
  'inspection.submit', // 出租方送出，視為出租方確認。payload 放紀錄 ID、種類與通知的承租人數
  'inspection.photo_add', // 草稿或補充紀錄新增照片，payload 放照片 ID 與位元組數，不放檔名
  'inspection.photo_remove', // 草稿刪除照片，payload 放照片 ID
  'inspection.confirm', // 承租人確認，寫在案件所在組織的鏈，行為者是承租人。payload 放紀錄 ID、已確認人數與必須確認的人數
  'inspection.confirm_on_site', // 出租方或主辦組織記錄承租人的現場確認（R6）。行為者是記錄的人。payload 放紀錄 ID、已確認人數、必須確認的人數與確認的承租人 party ID
  'inspection.complete', // 全部承租人確認，紀錄進入已確認。與最後一筆 inspection.confirm 或 inspection.confirm_on_site 同一個交易
  'inspection.withdraw', // 取消退租時撤回待承租人確認的退租點交（R10，#1038）。payload 只放案件 ID
  'inspection.supplement', // 補充紀錄（含承租人不同意）。payload 放紀錄 ID、補充紀錄 ID、作者一方與立場

  // 退租點交（MIL-136）：payload 只放 ID、種類與送達方式，不放催告內容與日期
  'move_out.start', // 出租方發起退租，案件進 move_out。payload 放案件 ID
  'move_out.cancel', // 出租方取消退租，案件回 active。payload 放案件 ID
  'inspection.demand_notice', // 出租方記催告。payload 放案件 ID、催告 ID 與送達方式
  'inspection.deem_complete', // 出租方標記視為完成（條例第 12 條第 1 項）。payload 放案件 ID 與依據的催告 ID

  // 委託管理（MIL-212 資料段二）：payload 只放 ID、數量與欄位名稱，不放地址、電話與姓名
  'contract.mandator_contact_fill', // 委託人填自己的戶籍地址、通訊地址與電話，寫在案件所在組織（業者）的鏈，行為者是委託人。payload 放案件 ID 與欄位名稱
  'contract.mandator_notice_choose', // 委託人本人選電子通知的同意（#1321），和聯絡資料同一次存檔。payload 放案件 ID、兩項選擇與當時看到的文字版本
  'case.mandate_end', // 委託管理案件終止或到期後的收尾：關閉受託人在連結案件的成員有效期，通知屋主。payload 放案件 ID、關閉的成員數與通知結果
  'case.mandate_terminate', // 終止委託管理（MIL-245）：受託人的管理員或委託人記錄終止。payload 放案件 ID 與終止方（host_org 或 mandator），不放原因：原因在案件事件，使用者輸入，刪不掉

  // 修繕紀錄（MIL-133）：payload 只放紀錄 ID、狀態、欄位名稱、費用與付款方，不放報修內容、備註與檔名。
  // 代操作（代管業者代屋主處理）時 payload 多一個 onBehalf: true
  'repair.create', // 建立修繕紀錄（承租人報修或出租方登錄）。payload 放紀錄 ID、報修人關係、是否連結設備附件列與照片張數。承租人報修另有 notifiedTo：通知送給 owner（屋主處理）或 host（主辦組織），不放個資（#1080）
  'repair.update', // 改處理過程的欄位。payload 放紀錄 ID 與被改的欄位名稱
  'repair.start', // 開始處理。payload 放紀錄 ID。屋主處理時（代管案件，#1080）多 byOwner: true，執行者是屋主本人；業者代操作多 onBehalf: true
  'repair.complete', // 完成。payload 放紀錄 ID、費用與付款方。屋主處理時（代管案件，#1080）多 byOwner: true，執行者是屋主本人；業者代操作多 onBehalf: true
  'repair.cancel', // 取消未完成的紀錄。payload 放紀錄 ID。屋主處理時（代管案件，#1080）多 byOwner: true，執行者是屋主本人；業者代操作多 onBehalf: true
  'repair.forward', // 代管業者記「已轉知屋主」。payload 放紀錄 ID 與關聯的修繕紀錄 ID
  'repair.photo_add', // 新增照片。payload 放紀錄 ID、照片 ID 與位元組數，不放檔名
  'repair.note_add', // 新增內部備註。payload 放紀錄 ID 與備註 ID，不放內容
  'repair.export_prepare', // 轉租的修繕紀錄匯出 PDF：寄信前的準備紀錄（#1036）。payload 放 attemptId、案件 ID、紀錄筆數、收件人數、PDF 的 SHA-256 與位元組數
  'repair.export_send', // 轉租的修繕紀錄匯出 PDF 寄給承租人的結果（#1036，ADR-0100 決議 5）。payload 放 attemptId、案件 ID、寄出與失敗的人數、SHA-256；sent 為 0 代表全部失敗。不放收件地址與內容

  // 轉租簽約後通知屋主（MIL-211 資料段二甲，條例第 29 條第 3 項）：payload 只放 ID 與來源，不放收件地址、次承租人的姓名與地址
  'sublease_owner_notice.queue', // 排入通知屋主的 email（合約簽完自動排入，或業者補寄）。payload 放通知 ID、合約 ID 與來源
  'sublease_owner_notice.record_external', // 業者記錄系統外的書面通知（MIL-259）。payload 放通知 ID、合約 ID、通知方式與是否附憑證，不放備註、檔名與憑證的 key
  'sublease_owner_notice.evidence_read', // 主辦組織的成員讀憑證，在讀檔之前寫入（MIL-259）。payload 放案件 ID 與通知 ID

  // 把附件二交給轉租案件的承租人與共同承租人（#1053，條例第 29 條第 2 項）：payload 只放 ID 與方式，不放收件地址、姓名與連結碼
  'sublease_consent_delivery.create', // 系統產生交付：送簽、生效時補漏、加入共同承租人、更正 email。payload 放交付 ID、文件 ID、origin 與 status（queued、awaiting_link、no_file）
  'sublease_consent_delivery.resend', // 業者重寄交付信。payload 放交付 ID 與文件 ID
  'sublease_consent_delivery.link_issue', // 業者取得連結自己轉交。payload 放交付 ID 與文件 ID
  'sublease_consent_delivery.send', // 交付信已寄出。payload 放交付 ID
  'sublease_consent_delivery.download', // 持有連結的人下載附件二（由資料庫函式 org.open_sublease_consent_link 寫入）。payload 放交付 ID

  // 系統外結算紀錄（MIL-243）：payload 只放案件 ID 與方式（method），不放備註、檔名與證明檔的 key
  'case.settlement_record', // 業者記錄系統外結算並結案。與 case.unsettled_close 不同：這筆是結算紀錄，那筆是有未結事項仍結案

  // 起租前解除（#1561）：payload 只放案件與解除的 ID，不放原因、日期、姓名、檔名與掃描檔的 key
  'before_start_cancellation.propose', // 屋主送出
  'before_start_cancellation.agree', // 每一位承租人都已同意，案件在同一個交易結案。payload 多放方式、同意的人數與通知的人數
  'before_start_cancellation.decline', // 承租人不同意，由主辦組織登記
  'before_start_cancellation.withdraw', // 主辦組織收回
  'before_start_cancellation.expire', // 過期。行為者是系統，或重新送出的人
  'before_start_cancellation.interrupt', // 等同意期間登錄入帳或送出入住點交，自動結束。payload 多放原因

  // 委託結束後的租賃案件（MIL-246）：payload 只放案件 ID 與結束方，不放姓名與備註（結束不收備註）
  'case.release', // 結束此案件：委託已無效的代管租賃案件，或租期已過的包租案件（MIL-257，屋主記錄），轉已結案。payload 放案件 ID 與結束方（host_org 或 lessor）
  'case.mandate_link', // 同一家業者續約生效，舊的代管租賃案件連到新的委託管理案件。物件是新的委託管理案件。payload 放連結的案件數

  // 契約審閱期（MIL-242）：payload 只放合約 ID 與交付日，不放姓名與地址
  'contract.review_delivery', // 業者記錄交付契約全文的日期。payload 放合約 ID 與交付日（YYYY-MM-DD）

  // 草稿升到新的範本版本（#1492）：payload 只放版本、拿掉的選用條款的代號、有沒有清空每月繳款日，不放標題、條文與其他欄位
  'contract.template_upgrade', // 編輯草稿的人把住宅租賃契約的草稿升版。payload 放 from、to、removedClauses 與 payDayCleared

  // 放棄案件（MIL-253、#855）：payload 不放使用者輸入，原因只記在案件事件
  'case.abandon', // 主辦組織的 admin 或 staff 放棄草稿或簽署中的案件，案件轉已放棄。payload 放放棄前的案件狀態，與有沒有確認雙方已同意終止契約

  // 紙本簽署業者端（MIL-249）：payload 只放 ID、位元組數與數量，不放連結碼、姓名、地址與檔名
  'paper_signing.upload', // 業者上傳掃描檔並發出確認連結。payload 放合約 ID、紙本簽署登記 ID、位元組數、簽署日與連結數
  'paper_signing.link_issue', // 重發一個席位的確認連結（舊連結同時作廢）。payload 放合約 ID、紙本簽署登記 ID、新連結 ID 與被作廢的舊連結 ID
  'paper_signing.link_revoke', // 作廢一個確認連結。payload 放合約 ID、紙本簽署登記 ID 與連結 ID

  // 簽署任務的重寄與取得連結（#1292）：合約、附件二、不動產說明書等所有簽署標的共用。物件是簽署標的。payload 只放標的種類、標的 ID 與簽署人角色，不放 Email、姓名與連結
  'signing.resend', // 業者重寄簽署通知給當前待簽方，點點簽回報成功後才寫
  'signing.link_issue', // 業者取得當前簽署人的簽署連結（連結能代簽），服務商回傳連結後才寫

  // 點交證明在系統外完成（MIL-254）：payload 只放案件 ID、點交紀錄 ID 與是否附掃描檔，不放備註、檔名與掃描檔的 key
  'inspection_certificate.external_complete', // 業者記錄點交證明在系統外完成，案件進入結算中
  'inspection_certificate.external_scan_read', // 主辦組織的成員讀掃描檔，在讀檔之前寫入。payload 放案件 ID 與點交紀錄 ID

  // 已成立物件的修正建號（MIL-219）：寫在申請組織的鏈。payload 只放項目 ID、錨點 ID 與申請組織自己的建號，不放原因文字與檔名
  'anchor.rekey.transcript', // 申請人為開著的修正建號項目補傳新謄本。payload 放謄本 ID 與檔案大小
  'anchor.rekey.approve', // 營運者核准修正建號，建號已改。行為者是營運者（由資料庫函式寫入）。payload 放項目 ID、錨點 ID 與新建號
  'anchor.rekey.reject', // 營運者駁回修正建號。行為者是營運者（由資料庫函式寫入）。payload 放項目 ID 與錨點 ID，不放原因文字

  // 代辦申請（MIL-258）：payload 只放申請 ID、種類與版本號，不放連結碼、屋主姓名、地址與代填內容
  'request.proxy_create', // 業者建立代辦申請並產生確認連結，寫在業者的鏈。payload 放種類
  'request.proxy_link_issue', // 業者重發確認連結（舊連結同時失效），寫在業者的鏈。payload 是空的
  'request.proxy_link_revoke', // 業者作廢確認連結，寫在業者的鏈。payload 是空的
  'request.proxy_contact_link_issue', // 業者請屋主補填戶籍地址、通訊地址與聯絡電話（MIL-265），產生補填連結，寫在業者的鏈。payload 是空的
  'request.proxy_contact_fill', // 屋主用補填連結填了三項（MIL-265）：寫在業者的鏈（行為者是系統，payload 是空的，不放三項）
  'request.proxy_confirm', // 屋主確認：寫在代辦帳號的鏈（payload 放告知與確認文字的版本），也寫在業者的鏈（行為者是系統，payload 是空的）
  'request.proxy_decline', // 屋主否認：control 脈絡的事件，寫在平台的鏈。業者的鏈沒有這筆事件，業者讀不到否認。payload 是空的
  'proxy_owner.create', // 平台替屋主建立代辦帳號，寫在代辦帳號的鏈。物件是申請，payload 是空的
  'request.proxy_submit', // 補送排程替屋主送出代辦申請（MIL-258 資料段二），寫在代辦帳號的鏈，行為者是系統。物件是申請，payload 放租賃單位數量

  // 所有權人（GitHub #463，規格 #416）：寫在動作所屬組織的鏈（由資料庫函式寫入）。payload 只放所有權人編號與欄位名稱，不放姓名、統一編號與代表人
  'titleholder.create', // 組織的管理員建立所有權人，同交易寫入認領。payload 放所有權人編號與寫入的欄位名稱
  'titleholder.update', // 組織的管理員修改所有權人，新增一筆版本。payload 放所有權人編號與被修改的欄位名稱

  // 第三人資料的聲明（GitHub #464，規格 #416）：寫在動作所屬組織的鏈（由資料庫函式寫入）。payload 不放法定依據的說明
  'third_party_declaration.record', // 管理員或業務人員記錄聲明。payload 放聲明編號、對象種類、對象編號與依據種類

  // 組織型態（GitHub #466，規格 #416）：寫在動作所屬組織的鏈（由資料庫函式寫入）。payload 只放列舉值與是否改名，不放名稱
  'org_form.assign', // 型態指派：組織註冊時寫入一次。payload 放型態
  'org_form.convert', // 型態轉換：個人改成家族。payload 放原型態、新型態與是否改名
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const KNOWN: ReadonlySet<string> = new Set(AUDIT_ACTIONS);

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && KNOWN.has(value);
}
