# 地圖 #845：資料庫結構與測試盤點

> **歷史資料（2026-12-28 標記）**：這是 2026-12-17 的資料庫盤點，內容反映當時的規劃與程式。現行的決定看 `docs/adr/` 與 `GLOSSARY.md`。文中若寫承租人登入或承租人端，那是舊做法：承租人不登入的決定見 ADR-0100，改用免登入連結已定、還沒做（#1588、#1630）。以下原文保留。

盤點日期 2026-12-17。範圍是 這個 repo 的 `db/migrations`（111 檔、49,015 行）、migration 執行器、種子、CI、部署與 pg 測試輔助檔。只讀，沒有執行任何 migration，沒有連資料庫。

限制：這次沒有執行環境，所有數量來自 grep 與讀檔，沒有用 PGlite 實際套用後查系統目錄。第 1 節的表數量與「只增」欄必須由實作者用系統目錄再驗一次（建議的驗法在第 5 節）。標「?」的格子是沒有逐表核對的欄位。

## 結論

1. 現況資料表是 110 張（org 52、registry 31、control 21、audit 5、vault 1），另有執行器自己建的 `control.schema_migrations` 1 張，共 111 張，外加 1 個 view（`org.deposit_balances`）。111 個 migration 檔建立過 112 張表，其中 2 張建好後又刪掉。
2. 要拿掉的項目：確定 6 組，待主控決定 6 組（第 1.2 節）。「搬移指紋」與「每日比對」在 repo 裡沒有程式碼，只存在於 ADR-0095 的文字，沒有東西可拿。
3. 沒有測試守住或只有部分測試守住的規則有 4 條（第 2 節的「缺口」欄）。
4. 已套用舊 migration 的 demo 資料庫遇到新基準檔，執行器會在動任何資料之前就報錯停下（`src/lib/pg/migrate.ts:71-75`）。必須先照 `docs/deployment.md:475-509` 的「清空 demo 資料」重建資料庫，而且第一個檔必須由 `postgres` 身分執行。
5. 建議做法：先用「套完舊檔後的系統目錄」當驗收基準，再依領域重寫成約 10 個檔（第 5 節）。純匯出整理與純手寫各有硬傷。

最重要的 5 個發現：

| 序 | 發現 | 證據 |
|---|---|---|
| 1 | 舊 migration 不能直接換成基準檔。執行器對每個已記錄的檔名檢查「目錄裡還在」與「SHA-256 相同」，不符就丟錯，錯誤發生在套用任何新檔之前。demo 的 CI 會卡在「執行 migration」那一步，舊版 Cloud Run 照常服務。重建要先清庫。第一個檔建立角色與 schema，只能由 `postgres` 跑，CI 的 `app_owner` 跑不動 | `src/lib/pg/migrate.ts:71-76、82`；`.github/workflows/ci-deploy.yml:365-368`；`docs/deployment.md:475-509` |
| 2 | 49,015 行中 18,287 行是 `0031_section_code_data.sql`（段碼參照資料 17,878 列，佔 37%），結構本體約 30,700 行。函式有 459 個 `CREATE FUNCTION` 敘述，其中 104 個是 `CREATE OR REPLACE`，另有 26 行 `DROP FUNCTION` 換簽名。「某函式最後長什麼樣」要靠系統目錄才準，人工逐檔合併很容易漏 | 第 5 節的 grep 數字；`db/migrations/0031_section_code_data.sql`（18,287 行） |
| 3 | 有幾條「必須保留」的規則其實不在資料庫層：已簽合約快照不改寫，只靠 repository 的 `WHERE status = 'draft'`，`app_rw` 對 `org.contracts` 有 UPDATE 權限；ADR-0013 決議 10 的「主要出租權源」部分唯一索引從沒建過，測試登記裡仍標 `pending`。重寫基準檔是補守門的機會，也是漏掉規則的風險點 | `src/lib/contracts/repository.ts:183-221`；`src/lib/pg/rls-cases.ts:245-248` |
| 4 | 「只為相容而存在」的東西大半在 migration 之外：18 個測試檔綁定特定 migration 檔名或編號（升級測試、讀 SQL 原文）；`control.orgs.kind` 在非測試的 TypeScript 有 156 處出現、在 SQL 有 54 處；`org.cases` 同時有舊欄位 `kind` 與新欄位 `case_kind`；另有 4 個 TypeScript 檔只為舊資料存在 | 第 1.2 節與第 4 節 |
| 5 | 目標模型有一部分資料庫裡還沒有：持有關係（holdings）表、第五種案件「委託租賃」（`case_kind` 的 CHECK 只有 4 個值）、動產與合約設備附件的銜接。組織型態與管理方能力函式（`0203`）在非測試程式裡沒有任何呼叫端。所以 #845 的「乾淨 schema」包含新設計，不是純合併 | `db/migrations/0077_case_kind.sql:87-88`；`src/` 對 `assign_org_form` 的 grep 只有測試輔助與稽核動作清單 |

## 1. 現在的資料表

### 1.1 清單

欄位說明：
- 定形：最後一次改變欄位或約束的 migration。函式重寫不算。
- RLS：「org RLS」是 ENABLE 加 FORCE，政策 `org_isolation`（`org_id = current_setting('app.org_id', true)`）。「函式專用」是不掛 RLS，`app_rw` 沒有任何直接權限，只經 SECURITY DEFINER 函式（registry、vault）。「逐表授權」是 control，不掛組織 RLS，逐表 GRANT。「audit RLS」是 FORCE，歸 `audit_owner`。
- 只增：「增」是 UPDATE 與 DELETE 都被觸發器或權限擋下。「限」是不得刪除，或只有部分欄位與狀態可往前改。「否」是一般可改。「?」是沒有逐表核對。
- RLS 欄的來源是各檔的 `ENABLE ROW LEVEL SECURITY` 行（grep 結果）與 `src/lib/pg/rls-catalog-kit.ts:24-31` 的 schema 分類。

org（52 張，全部 org RLS）：

| 表 | 用途 | 定形 | 只增 |
|---|---|---|---|
| org.properties | 組織自存的營運資料（對應一個租賃單位），含舊設備欄位 | 0116（0003、0032、0100） | 否，刪除受 0088 觸發器限制 |
| org.equipment_vocabulary | 動產的「種類」字典（名稱是舊的設備詞彙庫） | 0230 | 限，不得刪除 |
| org.contracts | 合約本體與欄位快照 | 0275（0045、0083、0116、0121） | 否，應用層限草稿 |
| org.contract_events | 合約歷程 | 0116（0012） | 增（權限 0004:67） |
| org.contract_practitioner_assignments | 無案件合約的執業人員指派（過渡表） | 0005 | 否 |
| org.sign_tasks | 簽署任務 | 0260（0116、0120） | 否，狀態往前 |
| org.signers | 簽署人 | 0260（0116） | 否 |
| org.sign_task_files | 已簽 PDF 與稽核檔的紀錄 | 0116（0008） | 否 |
| org.outbox | 簽署模組的 outbox | 0260（0054） | 否 |
| org.signature_records | 簽章紀錄（執業人員席位與點交證明） | 0111（0103） | 增（0009:73-77） |
| org.signing_lapses | 簽署中失效紀錄 | 0111（0103） | ? |
| org.contract_mandate_items | 委託標的清單 | 0106 | 限（0106:157、0112 凍結） |
| org.consent_records | 個資告知同意紀錄 | 0020 | 增（0020:62） |
| org.cases | 案件 | 0104（0045、0055、0077、0093） | 限（0112、0119 凍結欄位） |
| org.case_members | 案件成員 | 0084 | 否，valid_period 關閉 |
| org.case_events | 案件事件 | 0049 | 增（0045:126-130） |
| org.ledger_journals | 帳務分錄頭 | 0056 | 增（0050:210-216） |
| org.ledger_entries | 帳務分錄列 | 0050 | 增 |
| org.payment_accounts | 收款帳戶 | 0074 | 限（0052:99） |
| org.notifications | 站內通知 | 0053 | ? |
| org.notification_emails | 寄出的信件留存 | 0053 | ? |
| org.deposit_ledgers | 押金台帳 | 0055 | 限 |
| org.receivable_periods | 應收期別 | 0075 | 限 |
| org.case_remitter_ids | 案件匯款人識別 | 0055 | ? |
| org.case_social_housing_changes | 社宅旗標變更 | 0055 | 增（0055:185） |
| org.receipt_confirmations | 收款確認 | 0075 | 增 |
| org.receipt_allocations | 收款分配 | 0075 | 限 |
| org.deposit_holder_acknowledgments | 押金保管人確認 | 0075 | 增 |
| org.ownership_nodes | 各組織對某物件的所有權主張節點 | 0079 | 限（0079:153） |
| org.ownership_submissions | 謄本送件 | 0079 | 增 |
| org.inspection_records | 點交紀錄 | 0110（0102） | 限，送出後鎖定 |
| org.inspection_supplements | 點交補充紀錄 | 0102 | 增 |
| org.inspection_photos | 點交照片 | 0102 | 限，草稿可增刪 |
| org.inspection_confirmations | 承租人確認點交 | 0102 | 增 |
| org.co_owner_consents | 共有人同意書上傳 | 0129（0105） | 增 |
| org.repair_records | 修繕與轉知紀錄 | 0109 | 限，不得刪除 |
| org.repair_photos | 修繕照片 | 0109 | 增 |
| org.repair_internal_notes | 修繕內部備註 | 0109 | 增 |
| org.inspection_demand_notices | 退租點交催告 | 0110 | 增 |
| org.inspection_certificates | 點交證明 | 0111 | 限，不得刪除 |
| org.sublease_owner_notices | 轉租後通知屋主的留存 | 0125（0114） | 增 |
| org.case_settlements | 系統外結算紀錄 | 0118 | 增 |
| org.paper_signings | 紙本簽署紀錄 | 0122 | 增 |
| org.paper_confirmations | 紙本簽署確認 | 0123（0122） | 限 |
| org.inspection_external_completions | 點交在系統外完成的紀錄 | 0124 | 增 |
| org.movable_categories | 動產類別 | 0230 | 限，不得刪除 |
| org.movables | 動產 | 0231 | 限，不得刪除 |
| org.movable_photos | 動產照片 | 0235 | 限，不更新 |
| org.consent_sign_requests | 共有人同意書的電子簽署要求 | 0261 | 限 |
| org.consent_sign_request_contacts | 上述要求的聯絡資料 | 0261 | ? |
| org.listings | 刊登 | 0276（0270、0273） | 限（0270:128 守門） |
| org.listing_inquiries | 刊登詢問 | 0271（0274） | 限 |

registry（31 張，函式專用，沒有組織 RLS）：

| 表 | 用途 | 定形 | 只增 |
|---|---|---|---|
| registry.anchors | 物件（全系統唯一的房子） | 0088 | 否，0088:104 守門 |
| registry.rental_units | 租賃單位 | 0101（0032） | 否 |
| registry.areas、registry.sections | 段碼參照表（資料在 0031） | 0030 | 限，不得刪除 |
| registry.practice_entities | 執業主體（業者） | 0043 | 否 |
| registry.practice_licenses | 業別證明 | 0043 | 否 |
| registry.review_items | 審核台項目 | 0113 | 否 |
| registry.credential_checks | 證書與業別核對紀錄 | 0043 | 增 |
| registry.practitioners | 執業人員證書 | 0047 | ? |
| registry.practitioner_employments | 專任任職 | 0047 | ? |
| registry.ownership_decisions | 所有權核對判定 | 0079 | 增 |
| registry.verified_ownership_keys | 已驗證的建號鍵 | 0095（0085） | 限（0085:218 守門） |
| registry.ownership_conflicts | 所有權衝突個案 | 0098（0085、0088） | 限（0085:126） |
| registry.ownership_contacts | 衝突個案聯絡紀錄 | 0085 | 增 |
| registry.mandate_requests | 委託管理與包租申請 | 0133（0086、0087、0104、0106、0126） | 否 |
| registry.mandate_request_units | 申請涵蓋的租賃單位 | 0086 | ? |
| registry.ownership_rosters | 謄本所有權部標頭 | 0092 | 增 |
| registry.ownership_roster_rows | 所有權部的列 | 0097（0092） | 增 |
| registry.ownership_roster_links | 所有權部的列對應到哪個節點 | 0096（0092、0095） | 增 |
| registry.ownership_roster_drafts | 被個案擋住時暫存的所有權部 | 0092 | 增 |
| registry.request_cases | 申請與案件的連結 | 0104 | ? |
| registry.request_case_units | 申請案件涵蓋的單位 | 0106 | ? |
| registry.request_mandate_scopes | 申請的代操作範圍快照 | 0112 | ? |
| registry.co_owner_consent_resolutions | 同意書不再待核對的事件 | 0129（0105、0113） | 增 |
| registry.co_owner_consent_endings | 同意結束紀錄 | 0129（0113） | 增 |
| registry.proxy_owners | 代辦帳號的屋主 | 0126 | ? |
| registry.titleholders | 所有權人核心 | 0200 | 增 |
| registry.titleholder_versions | 所有權人版本 | 0200 | 增 |
| registry.titleholder_claims | 組織認領所有權人 | 0200 | 增 |
| registry.titleholder_merges | 所有權人併入 | 0200 | 增 |
| registry.third_party_declarations | 第三方聲明 | 0201 | 增 |

control（21 張加 `schema_migrations`，逐表授權，不掛 RLS）：

| 表 | 用途 | 定形 | 只增 |
|---|---|---|---|
| control.orgs | 組織（含舊的 `kind` 與新的 `org_form`） | 0203（0002） | 否 |
| control.parties、users、org_memberships、sessions、login_otps | 身分、帳號、成員、登入工作階段與驗證碼 | 0040（sessions 觸發器 0126:117） | 否 |
| control.org_invitations | 組織邀請 | 0041 | 否 |
| control.sign_task_routes | webhook 找組織用的路由 | 0120 | 否 |
| control.inbox_messages | webhook 收件匣 | 0120 | 否 |
| control.timer_fires | 計時器冪等紀錄 | 0007 | 否 |
| control.deposit_holder_rules | 押金保管人規則（含種子資料） | 0093（0051、0081） | 否 |
| control.paper_confirmation_routes | 紙本確認連結的路由 | 0122 | 否 |
| control.ops_roles、ops_role_function_units、ops_departments、ops_staff、ops_staff_roles、ops_invitations | 營運端角色、部門、員工與邀請（含種子資料） | 0137 | 限，員工不得刪 |
| control.published_listings | 前台唯一能讀的發布快照 | 0276（0270） | 否，由觸發器維護 |
| control.published_listing_routes | 刊登對應組織的路由 | 0270 | 否 |
| control.listing_location_secret | 刊登位置模糊化用的祕密（migration 內隨機產生） | 0276:23-28 | 否 |
| control.schema_migrations | 執行器的紀錄表，不是 migration 建的 | 執行器 `migrate.ts:51-57` | 否 |

audit（5 張，audit RLS，歸 `audit_owner`）：`audit.events`（稽核事件，0010）、`audit.chain_heads`（鏈頭，0010）、`audit.anchor_batches`、`audit.anchor_leaves`、`audit.anchor_runs`（錨定，0011）。全部是增（觸發器 0010:52-59、0011:49-59），`chain_heads` 的更新只經 `audit.append`。

vault（1 張，函式專用，歸 `vault_owner`）：`vault.credential_evidence`（特種個資與證件影像的中繼資料，0048，原 0044）。只增?。

view：`org.deposit_balances`（0056；0078:11 收回多餘權限）。

建好後又刪掉的表（不進基準）：`org.contract_credential_snapshots`（0005:37 建，0009:89 刪）、`registry.platform_settings`（0073:18 建，0088:999 刪）。

### 1.2 只為相容或搬移而存在的項目

「確定」是 #845 地圖明講可拿（舊設備欄位、相容欄位、搬移程式）或建後即刪的項目。「待決」是需要主控決定，原因寫在最後一欄。

| 代號 | 狀態 | 項目 | 位置（檔案:行） | 說明與影響 |
|---|---|---|---|---|
| C1 | 確定 | 舊設備欄位 `org.properties.equipment`（jsonb） | `0003:101`；守門 `0091:167-221`、`0101:472-481`；`0100:24`、`0108:14`（複製與傳播時排除設備） | ADR-0092 決議 9 把設備改成動產。守門觸發器 `properties_build_guard` 裡「equipment 不是空陣列就擋」的分支一併改寫。種子的 `equipment: []`（`src/lib/demo-seed/seed.ts:89`）要拿掉 |
| C2 | 確定 | 過渡表 `org.contract_practitioner_assignments` | `0005:12`；被 `0070:80` 的函式讀；搬移段 `0084:274-331` | 0084:274 自己寫「MIL-203 移除」。`src/lib/practitioner-assignment/repository.ts` 與 13 個檔仍引用（含測試），要同步改 |
| C3 | 確定 | `org.cases.kind` 與 `(kind, state)` 檢查，以及觸發器 `cases_default_case_kind` | 欄位 `0045:19`、檢查 `0045:46-50`；函式與觸發器 `0077:31-48`（0093 換過函式本體） | `case_kind`（0077:27）是新欄位，舊欄位 `kind` 只為舊呼叫端存在。拿掉後 `case_kind` 要承接狀態檢查 |
| C4 | 確定 | 一次性搬移與回填段落 | `0032:28-36`（持有計數回填）、`0077:50-82`（案件種類回填）、`0084:268-336`（指派搬成案件成員）、`0089` 整檔 118 行（登錄申請轉換）、`0093:49-111`（業務類型回填）、`0116` 整檔 16 行（移除 `legacy_id`） | 空資料庫沒有資料可搬。`0089` 的 NOTICE 輸出被 `src/lib/pg/migrate-notice.pg.test.ts:78-79` 當期望值 |
| C5 | 確定 | 建後即刪或改簽名的物件 | `legacy_id` 欄位 7 處：`0003:103、129`、`0004:25、58`、`0006:18、50、77`（0116 刪）；2 張表（見 1.1）；`DROP FUNCTION` 26 行：0072×3、0073×1、0076×3、0087×2、0088×5、0092×2、0096×3、0097×1、0098×3、0106×1、0113×1、0117×1 | 基準檔只留最終形狀 |
| C6 | 確定 | TypeScript 端的舊資料程式 | `src/lib/case-store/legacy-migration.ts`（把無案件的合約遷成案件）；`src/lib/jobs/jobs.ts:190` 的 `migrate-contracts-to-cases` 任務；`src/app/api/contracts/legacy-path.ts`；`src/lib/signature-routing/legacy-routing-snapshot.ts`（讀 2026-11-28 前的舊合約快照）及兩個守門測試 | 清庫後沒有舊合約。`docs/deployment.md:608-612` 已寫 demo 不需要呼叫它 |
| P1 | 待決 | `control.orgs.kind`（owner、practice、platform）加 `org_form` 的推導 | `0002:8`；`0203:40-43`（`org_form` 允許空值）、`0203:66-80`（`org_form_of` 在欄位空時由 `kind` 推導）、`0203:28` | ADR-0095 決議 3 規定 `kind` 保留到每日比對達標。#845 說 dev 可清，兩階段遷移失去理由。拿掉 `kind` 要改 156 處 TypeScript 與 54 處 SQL，例如 `src/lib/listings/display.ts:108` 以 `orgKind !== 'owner'` 擋業者刊登 |
| P2 | 待決 | 種子組織「預設組織」（id 結尾 `...02`，kind owner） | `0002:18-26`；`src/lib/auth/config.ts:34`；`src/lib/audit/audit-test-kit.ts:12`；`src/lib/audit/anchor/verify-audit.test.ts:12`；`src/lib/pg/schema-skeleton.test.ts:194-223`；`docs/deployment.md:171`（`SEED_OWNER_EMAIL`） | 註解寫「既有 demo 資料全掛在這裡（MIL-90）」，MIL-90 已取消。平台組織（id 結尾 `...01`）必須保留，稽核鏈用它 |
| P3 | 待決 | 刊登上的設備欄位 | `0270:31`（`org.listings.equipment`）、`0270:75`（`control.published_listings.equipment`）、複製邏輯 `0270:104-116`、`0276:82-93` | 前台顯示用的快照欄位。改成由動產帶入或拿掉，屬產品決定 |
| P4 | 待決 | `control.deposit_holder_rules.business_type` 與 `case_kind` 並存 | `0081:15`、`0093`（值域改為自管與代管） | 規則表有兩個維度欄位。是否合成一個要看押金規則怎麼對應案件種類 |
| P5 | 待決 | `org.equipment_vocabulary` 改名 | `0003:124`；`0230:2`、`0231:31` | 它現在是動產種類字典，名稱是舊的。改名要連動 `org.movables` 的外鍵與 `src/lib/properties/vocabulary.ts`。只是名稱，沒有舊資料問題 |
| P6 | 待決 | 所有權部相關兩套結構並存 | 舊：`org.ownership_nodes`（0079:88）、`registry.ownership_roster_*`（0092:64-110）；新：`registry.titleholders` 四張（0200:71-106） | 我沒有找到名為「舊所有權部名單」的物件。ADR-0095 決議 4 打算新增一張名單對應表並雙寫，repo 裡沒有這支 migration。#845 的「舊所有權部名單」要不要指這一組，請主控確認 |

沒有找到的項目：
- 「搬移指紋」：`db`、`src`、`scripts`、`docs/adr` 內 grep `fingerprint`、`指紋` 沒有任何與資料搬移相關的結果（`src/lib/audit/anchor/freetsa-root.ts` 的是憑證指紋，無關）。
- 「每日比對」：只在 ADR-0095 決議 3、5 出現。`src`、`db`、`scripts`、`.github`、`docs/agents` 沒有對應的任務、函式或排程。`docs/deployment.md` 的排程只有 5 個：`drain-inbox`、`drain-outbox`、`scan-timers`、`anchor-audit`、`verify-audit`。

## 2. 必須保留的規則

依據欄的 ADR 編號與法條，是從 migration 檔頭與 ADR 讀到的原文，沒有另外查法條。「缺口」欄寫沒有測試或守門不完整的地方。

| 規則 | 依據 | 實作位置 | 守住的測試檔 | 缺口 |
|---|---|---|---|---|
| 組織隔離：每張 org 表 ENABLE 加 FORCE RLS、`org_id` 非空、複合外鍵、唯一鍵含 `org_id` | ADR-0012 決議 1、6 | 每張 org 表的 `org_isolation` 政策（例 `0004:43`）；`0001:87-88` 預設權限 | `src/lib/pg/rls-catalog.test.ts` 與 `.pg.test.ts`（從系統目錄自動列表）、`rls-penetration.test.ts` 與 `.pg.test.ts`、`case-rls.test.ts`；登記在 `src/lib/pg/rls-cases/*.ts` | 無。唯一例外：`pending:primary-leasing-authority` 見下列 |
| 案件成員自讀（沒有組織的承租人讀得到自己的案件） | ADR-0012 決議 7 | `0045:187`、`0049` 的 `self_read` 與 `member_read` | `case-rls.test.ts` | 無 |
| 稽核鏈：每組織一條鏈、雜湊算在存下的文字、只增不改 | ADR-0019 決議 2 到 6 | `audit.append`（0010）、觸發器 `0010:52-59`、錨定 `0011`、`0078:24-113`（錨定函式只准 control 脈絡） | `src/lib/audit/audit.pg.test.ts`、`append.test.ts`、`verify.test.ts`、`operator-access.test.ts`、`src/lib/audit/anchor/*.test.ts`；系統目錄 `auditTableViolations` | 無 |
| 不洩漏存在：登錄回應一律相同、衝突方輸出相同、非共有人讀不到名單 | ADR-0028 決議 1、2、6；ADR-0012 決議 8 | `0076`（補建號函式）、`0085`、`0092`（`get_ownership_roster` 無權限回 0 列）、`0096`、`0097` | `src/lib/pg/registry-disclosure.test.ts`、`exclusivity-disclosure.test.ts`、`ownership-conflict*.test.ts`、`ownership-roster.pg.test.ts`、`anchor-key-schema.test.ts` | 無 |
| 定義者函式規範：固定 `search_path`、PUBLIC 不能執行、擁有者無 BYPASSRLS | ADR-0012 決議 8 | 全部 SECURITY DEFINER 函式 | `rls-catalog-kit.ts:247-271`（`definerFunctionViolations`） | 無 |
| 已簽合約快照不改寫 | #845 的明文要求；ADR-0006（合約不可變） | 應用層：`src/lib/contracts/repository.ts:183-221` 的 `WHERE status = 'draft'`。資料庫層：簽章紀錄觸發器 `0009:73-77`、`0103:84`，委託標的清單與案件目前合約凍結 `0106:157`、`0112:241` | `src/lib/contracts/repository.test.ts:132`（只有草稿能寫入）、`src/lib/signature-records/repository.test.ts` | 缺口：`org.contracts` 沒有資料庫觸發器擋 `fields` 在送簽後被改，`app_rw` 有 UPDATE 權限。守門只在 repository |
| 合約審閱期三日 | 契約公告，檔頭 `0121:1-8` | 資料庫：`org.contracts_review_delivery_guard` `0121:35-82`；閘門在 TypeScript（合約訂閱者 `beforeSend`） | `contracts.pg.test.ts`、`contracts.route.test.ts`、`jobs.pg.test.ts`（grep 命中，沒有逐條核對） | 資料庫只管交付日欄位，三日的判斷在 TypeScript |
| 點交鎖定：送出後內容不得修改，不得刪除 | ADR-0051 決議 3；條例第 12 條（檔頭 `0110:5`） | `0102:192-196`、`0110:111`、`0111:150-156`、`0124:152-154` | `inspection-schema.test.ts:149`、`inspection-rls.pg.test.ts`、`inspection-certificate-schema.test.ts:244`、`inspection-external-completion.test.ts`、`inspection-certificate-upgrade.test.ts` | 無 |
| 修繕紀錄不可刪（至少保存 5 年） | 施行細則第 28 條第 2 項（檔頭 `0109:15`） | 觸發器 `0109:239`、權限 | `repair-schema.test.ts:343-352`、`repair-rls.pg.test.ts` | 無 |
| 轉租後通知屋主留存（30 日內書面通知） | 條例第 29 條第 3 項（檔頭 `0114:1-7`） | `0114` 觸發器守門收件人；`0125` | `rls-cases/sublease-owner-notice.ts` 登記；表的行為測試名稱沒有逐一核對 | 我沒有找到「30 日」期限本身在哪裡檢查，資料表只留存通知 |
| 帳務：分錄平衡、只增不改、押金台帳不可重開 | 帳務設計（0050 檔頭） | `0050:200-216`、`0055:144-148`、`0075:127-166` | `ledger-schema.test.ts`、`case-ledger-schema.test.ts:128-188`、`ledger.pg.test.ts`、`receipts-schema.test.ts` | 無 |
| 押金保管人規則（含社宅旗標） | ADR-0030 決議 9 | `control.deposit_holder_rules` 與種子資料 `0051:24`；`0081`、`0093` | `payment-accounts/holder-rules-store.test.ts`、`holder-conflicts.test.ts`、`payment-accounts-holder-fk.test.ts` | 無 |
| 刊登資格與下架：Phase 1 只有屋主能刊登；一個租賃單位同時一筆刊登中；押金不超過兩個月租金；租賃案件送簽自動下架 | ADR-0101 決議 1、6、7 | 資料庫：`0270:40`（`listings_deposit_cap`）、`0270:48`（部分唯一索引）、`0270:128-145`（守門與同步）、`0272:5-23`（下架觸發器）。應用層：`src/lib/listings/display.ts:108`、`route-helpers.ts:21` | `src/app/api/listings/listings.route.test.ts:61、69-71`、`inquiries.route.test.ts:165`、`display.test.ts:150-156`、`listing-location.pg.test.ts` | 缺口：兩個月上限、一筆刊登中的唯一索引、`listings_guard` 沒有資料庫層的直接測試，只有 route 層。屋主限定靠 `control.orgs.kind`，拿掉 `kind` 時必須改 |
| 物件成立前擋分租單位與設備 | ADR-0028、ADR-0031；MIL-222 | `0091`、`0101:86-92、472-481` | `property-build-gate.test.ts`、`property-build-gate.pg.test.ts`、`practice-gate.test.ts` | 無，但設備分支（C1）要跟著改 |
| 持有計數與租賃單位 retired | ADR-0013 決議 8、ADR-0025 決議 14 | `0032:38-70`（`track_unit_holders`） | `sublet-units-schema.test.ts` | 無 |
| 共有人同意門檻（民法第 820 條第 1 項）與同意書 | ADR-0031 決議 8；檔頭 `0105:1` | `0099`、`0105`、`0113`、`0129`、`0130`、`0261` | `co-owner-consent*.test.ts`（8 個檔）、`consent-sign-requests.test.ts` | 無 |
| 專任管理人員專任規則（同一證號只能一筆已驗證專任任職） | ADR-0017 | `0047`、`0071`、`0072`、`0117` | `practitioners/exclusivity.pg.test.ts`、`exclusivity-in-writes.pg.test.ts`、`exclusivity-disclosure.test.ts` | 無 |
| 個資：特種個資放 vault、個資告知同意只增、遮罩姓名檢查 | ADR-0031；個資法 | `0044`、`0048`、`0020:62`、`holder_masked_acceptable`（`0085`） | `consent.pg.test.ts`、`rls-cases/vault-credentials.ts`、`titleholders.test.ts` | 無 |
| 委託管理期間凍結（`valid_until` 離開草稿後不得改） | ADR-0029 決議 9 | `0119:43` | `case-valid-until-freeze.test.ts` | 無 |
| 動產規則：不得刪除、不再使用即唯讀、服務類數量固定 1 | ADR-0092 決議 9；#508、#509 | `0230`、`0231:50-117`、`0235` | `movables.test.ts`、`movables.pg.test.ts`、`movable-photos.test.ts` | 無 |
| 所有權人只增、名稱遮罩 | ADR-0095 決議 1、2 | `0200:31-179` | `titleholders.test.ts`、`titleholders.pg.test.ts` | 無 |
| 主要出租權源：同一租賃單位同一時間只有一筆有效，跨組織成立 | ADR-0013 決議 10 | 沒有實作。`src/lib/pg/rls-cases.ts:245-248` 仍把它登記為 `pending` | 無 | 缺口：規則在 ADR 裡，沒有部分唯一索引。目前只有 `org.ownership_nodes` 的同組織唯一索引（`0079:117`）與 `registry.verified_ownership_keys` |

沒有測試守住或只有部分守住的規則：4 條。
1. 已簽合約快照（資料庫層無守門，只有 repository 層測試）。
2. 刊登的資料庫約束（兩個月上限、一筆刊登中、守門觸發器：只有 route 層測試）。
3. 主要出租權源唯一（沒有實作，沒有測試）。
4. 轉租通知屋主 30 日期限（找不到檢查位置，測試名稱沒有逐一核對）。

## 3. 誰讀 migration

### 3.1 讀者清單

| 讀者 | 怎麼讀 | 合併後 |
|---|---|---|
| 測試：PGlite 套件 | `src/lib/pg/test-harness.ts:21、47`（`createTestDb`）：每個測試檔建一個 PGlite 並套完整目錄。用 `createTestDb`／`createPgTestDatabase` 的檔有 127 個，加上輔助檔 | 不用改程式。啟動時間與記憶體跟著檔案內容走，`vitest.config.ts:15-16` 註解提到 `0031` 的 17,878 列是最重的一段 |
| 測試：真實 PostgreSQL | `src/lib/pg/pg-database-kit.ts:91`，每個測試建新資料庫、套完整目錄、再設 `app_rw` 密碼 | 不用改程式 |
| 測試：綁特定檔名的 18 個檔 | 見下表 | 必須改寫或刪除 |
| CI：`test` 工作 | 8 片、每片一個 `postgres:18` service，`TEST_DATABASE_URL`（`ci-deploy.yml:116-158`） | 不用改。`check` 用 `--min 100` 與 `--expect-reports 8`（`ci-deploy.yml:256`），刪測試後要確認 pg 測試數還在 100 以上 |
| CI：`image` 工作 | `deploy/smoke-test.sh:93-102` 在乾淨的 PostgreSQL 容器先以管理者執行、再以 `app_owner` 重跑，要求第二次輸出「沒有待執行的 migration」；再連跑兩次種子 | 新基準的第一個檔必須仍由管理者建角色，其餘由 `app_owner` 跑完。種子必須連跑兩次不建新資料 |
| CI：`deploy` 工作 | `ci-deploy.yml:343-368`：Auth Proxy 加 `app_owner` 執行 `npm run db:migrate`，在換流量之前 | 見 3.2。對舊資料庫會失敗 |
| 部署精靈 | `deploy/cloudsql-cutover-wizard.sh:492-510`：階段 7 用 `postgres` 跑 migration，失敗再改設 `app_owner` 密碼重跑，最後確認重跑輸出「沒有待執行的 migration」 | 不用改，前提是第一個檔仍建角色 |
| 本機冒煙與 e2e | `scripts/smoke/pg-socket-server.mjs:14-19` 用 PGlite 套完整目錄；`scripts/e2e/run-e2e.sh` 與 `e2e/baseline/seed.ts` 在 grep 命中資料庫與種子（內容沒有逐行讀） | 不用改程式 |
| 種子 | `scripts/seed.mjs`、`scripts/seed-owner.mjs`：以 `app_rw` 連線，經應用程式的函式建資料，不直接寫表 | 結構改變時函式要跟著改，見第 6 節 |
| 文件 | `docs/deployment.md`（migration 一節與清空 demo 資料一節）、`docs/agents/implementing.md:274`（「不改已存在的 migration 檔」與「編號區段」）、`docs/known-simplifications.md`、`README.md` | 要更新 |
| 段碼產生器 | `scripts/registry/seed-to-migration.mjs:5、16` 預設輸出 `db/migrations/0031_section_code_data.sql`；`src/lib/registry/section-code/seed-sql.test.ts:59-60` 比對該檔等於 seed 輸出 | 基準檔若改名，兩處要改 |
| PR 審查 | `scripts/ci/pr-review-core.mjs:79-85`：`.sql` 檔優先序最高（最先送給模型）。`.github/pr-review-prompt.md:95` 動到 `db/migrations/` 才做安全面檢查 | 一個三萬行的基準檔會讓審查截斷。建議分成多檔，單檔不超過約 2,000 行，並把 `0031` 資料檔獨立 |

綁特定 migration 檔名的 18 個測試檔：

| 測試檔 | 綁的 migration | 性質 |
|---|---|---|
| `src/lib/case-store/case-kind-migration.test.ts`、`case-kind-migration.pg.test.ts` | 0077 | 升級測試：套到 0077 之前、塞舊資料、再套 0077 |
| `src/lib/case-store/business-type-migration.test.ts`、`.pg.test.ts` | 0093 | 升級測試 |
| `src/lib/practitioner-assignment/assignment-migration.test.ts` | 0084 | 升級測試 |
| `src/lib/pg/inspection-certificate-upgrade.test.ts` | 0111 | 升級測試 |
| `src/lib/pg/signing-subject-generalization.test.ts` | 0103 | 升級測試 |
| `src/lib/pg/file-store-schema.test.ts` | 0008 | 升級測試 |
| `src/lib/pg/registration-application-convert.test.ts` | 0088、0089 | 升級測試 |
| `src/lib/pg/migrate-notice.pg.test.ts` | 0089 | 期望輸出裡有 0089 的 NOTICE 行 |
| `src/lib/pg/ops-rbac-schema.test.ts`、`ops-rbac.pg.test.ts` | 0137 | 讀 SQL 原文，與 `src/lib/ops-rbac/defaults.ts` 逐格比對 |
| `src/lib/pg/ownership-roster-registration.test.ts` | 0097 | 讀 SQL 原文 |
| `src/lib/pg/payment-accounts-holder-fk.test.ts` | 0074 | 讀 SQL 原文 |
| `src/lib/co-owner-consent/review.test.ts` | 0113 | 讀 SQL 原文 |
| `src/lib/inspection-records/reminders.test.ts` | 0110 | 讀 SQL 原文 |
| `src/app/api/properties/anchor-rekey.route.test.ts` | 0127 | 讀 SQL 原文 |
| `src/lib/registry/section-code/seed-sql.test.ts` | 0031 | 比對資料檔 |

升級測試（9 個檔）在空資料庫基準下失去意義，建議刪除。讀 SQL 原文的 7 個檔要改成讀新檔或改成查系統目錄。

另外，依賴 `0002` 種子組織固定 id 的程式：`src/lib/auth/config.ts:34`、`src/lib/audit/audit-test-kit.ts:12`、`src/lib/audit/anchor/verify-audit.test.ts:12`、`src/lib/pg/schema-skeleton.test.ts:194-234`。

### 3.2 已套用舊 migration 的資料庫（demo 的 Cloud SQL）遇到新基準檔

事實，依 `src/lib/pg/migrate.ts`：
1. 執行器取得 advisory lock 後，讀 `control.schema_migrations` 的全部列（第 60-63 行）。
2. 對每個已記錄的檔名，目錄裡找不到就丟 `已執行的 migration X 在目錄中不存在`；找得到但 SHA-256 不同就丟 `已被修改`（第 71-75 行）。
3. 這兩項檢查都在第 77 行開始套用新檔之前。所以資料庫完全不變，錯誤退出。
4. `ci-deploy.yml:365-368` 的 `deploy` 工作因此失敗在「執行 migration」，Cloud Run 沒有換版，舊版繼續服務。

結論：不可能在舊資料庫上直接套新基準。必須重建資料庫。

重建步驟（只查，沒有執行）。現成流程在 `docs/deployment.md:475-509`，文件自己註明「尚未在真實環境實測（MIL-92）」：
1. 暫停 Cloud Scheduler 的 5 個任務（`drain-inbox`、`drain-outbox`、`scan-timers`、`anchor-audit`、`verify-audit`），等 2 分鐘讓連線池閒置連線關閉。
2. `gcloud sql databases delete rentpoc`，再 `gcloud sql databases create rentpoc`（執行個體 `rent-poc-demo-pg`）。
3. 啟動 Auth Proxy，用 `postgres` 身分跑 `npm run db:migrate`（第一個檔建立角色與 schema，`0001:9-48、71-74`），再用 `app_rw` 跑 `npm run db:seed`。
4. 恢復 5 個任務。
5. 用 `app_owner` 再跑一次 `db:migrate`，確認輸出「沒有待執行的 migration」，之後 CI 的 `deploy` 才能照常運作。

補充事實與風險：
- 角色是叢集層級，刪資料庫不會刪角色。`0001` 對已存在的角色用 `IF NOT EXISTS`（`0001:11-25`）跳過，並檢查沒有多餘權力（`0001:35-46`），所以重跑安全，密碼維持不變。我沒有在真實 Cloud SQL 驗證。
- 刪資料庫會永久刪除稽核鏈與錨定紀錄（文件第 477 行的警告）。Cloud Storage 的檔案 bucket 不會被清（文件第 509 行），會留下孤兒檔案。
- 重建與新版部署之間，舊版 Cloud Run 對新 schema 不相容，`docs/deployment.md:147` 的「新 migration 必須讓舊版本能繼續運作」原則在這一次不成立。需要先暫停服務或在同一個時段重建與部署。
- 資料庫自動備份仍在，刪除前可以保留一份（文件第 449-456 行的還原指令）。
- 依 AGENTS.md，永久刪除資料要等使用者說「刪」。這一步屬於停下來問使用者的情況。

## 4. 角色、權限與 migration 編號

### 4.1 規則與檢查

| 項目 | 現況 | 位置 |
|---|---|---|
| 檔名格式 | `^\d{4}_[a-z0-9_]+\.sql$`，依檔名排序，只往前，沒有 down | `src/lib/pg/migrate.ts:26、94-100` |
| 內容檢查 | 每檔一個交易，檔案不得自己寫 `BEGIN`、`COMMIT`、`ROLLBACK`（最佳努力的正規式） | `migrate.ts:28、80` |
| 完整性 | 已執行的檔記 SHA-256，內容被改就報錯。換行統一成 LF | `migrate.ts:68-75` |
| 執行身分 | 第一個檔以連線者身分（管理者）執行，其餘檔交易開頭 `SET LOCAL ROLE app_owner`。audit 與 vault 的物件在檔內再 `SET LOCAL ROLE audit_owner` 或 `vault_owner`（10 個檔有 `SET LOCAL ROLE`：0001、0010、0011、0044、0048、0076、0078、0079、0085、0088、0096） | `migrate.ts:82、105-108`；`0001:59-100` |
| 角色 | `app_owner`（可登入，跑 migration）、`app_rw`（可登入，應用程式）、`audit_owner`、`vault_owner`（NOLOGIN）、`break_glass`（NOLOGIN，超級使用者建立時才有 BYPASSRLS）。前四個不得有 SUPERUSER、BYPASSRLS、CREATEROLE、CREATEDB | `0001:9-48` |
| 預設權限 | `org` 的新表自動給 `app_rw` SELECT、INSERT、UPDATE、DELETE；`control`、`registry`、`audit`、`vault` 的新表沒有預設權限，逐表 GRANT；函式預設不給 PUBLIC | `0001:82-100` |
| 編號區段 | 只在派工單指定，程式不檢查：`docs/agents/implementing.md:3、274`（「新的 migration：用派工單指定的編號區段，不改已存在的 migration 檔」）。實際用過的區段：0001-0013、0020、0030-0032、0040-0056、0070-0137（有空號 0094、0107、0132、0134）、0200-0203、0230-0235、0260-0261、0270-0276 | 從檔名清單歸納，沒有登記檔 |
| NOTICE 規則 | `RAISE NOTICE` 只印筆數與類別，部署紀錄是公開的 | `scripts/migrate.mjs:4`；`implementing.md:275` |
| 系統目錄檢查 | 自動列出所有表、view、函式，檢查 RLS、FORCE、角色、外鍵含 `org_id`、唯一鍵含 `org_id`、定義者函式 | `src/lib/pg/rls-catalog-kit.ts`（`APP_ROLES` 在第 22 行） |

### 4.2 合併時要改的檢查

| 要改的檢查 | 為什麼 |
|---|---|
| `src/lib/pg/rls-cases/*.ts` 的表與函式登記 | 登記裡有但資料庫沒有的表會被判違規（`rls-catalog-kit.ts:52-57`）。拿掉 `org.contract_practitioner_assignments`（C2）等表要同步刪登記。`registryFunctions` 登記要和最終函式清單一致 |
| `CROSS_ORG_UNIQUE_KEY_EXCEPTIONS` 的 `pending` 項（`rls-cases.ts:245`） | 要嘛建索引並改成 `index`，要嘛改 ADR 並刪這一項 |
| `schema-skeleton.test.ts` 的種子斷言（第 194-234 行） | 預設組織與 `kind` 欄位的斷言隨 P1、P2 的決定改 |
| 18 個綁檔名的測試 | 見 3.1 |
| `scripts/registry/seed-to-migration.mjs` 與 `seed-sql.test.ts` | 資料檔名稱或位置改變時 |
| `implementing.md:274` 的「不改已存在的 migration 檔」 | 這次是明確例外：新基準之後，已部署的基準檔同樣受 SHA 保護，改它會讓 demo 與 pilot 的執行器丟錯。必須在 ADR 寫明基準之後的規則 |
| 編號區段慣例 | 新基準的編號怎麼分，要在 ADR 定。建議依領域分段，例如 0001 角色與 schema、0010 稽核與 vault、0100 登錄與所有權……，保留空號給後續 |
| `docs/deployment.md` | migration 一節、清空 demo 資料一節與第 608-612 行的 `migrate-contracts-to-cases` |

## 5. 合併做法比較

先給事實：

| 事實 | 數字或位置 |
|---|---|
| 檔案與行數 | 111 檔、49,015 行；`0031` 18,287 行；最大的非資料檔：0098（1,435）、0129（1,213）、0113（1,096）、0047（1,029）、0088（999） |
| 函式 | 459 個 `CREATE FUNCTION` 敘述、其中 104 個 `CREATE OR REPLACE`；26 行 `DROP FUNCTION`；跨 85 個檔 |
| 觸發器 | 至少 145 個建立敘述（單行宣告 135 個加跨行宣告 10 個，之後有被換掉的） |
| 靜態資料 | `0002` 兩個組織、`0031` 段碼（19 個 INSERT 敘述）、`0051` 押金保管人規則、`0137` 營運端角色與部門、`0276:28` 隨機祕密。動產類別與設備詞彙的平台預設不在 migration，由 `src/lib/properties/vocabulary.ts` 在交易內補齊 |
| 物件擁有者 | org、registry、control 歸 `app_owner`；audit 歸 `audit_owner`；vault 歸 `vault_owner` |

### 做法 A：套完舊檔後匯出 schema 再整理

| 項目 | 內容 |
|---|---|
| 做法 | 在乾淨資料庫套完 111 個檔，用 `pg_dump --schema-only` 匯出，去掉歷史，再補資料 |
| 風險 | 1. 擁有者與權限。`--no-owner` 會丟掉 audit_owner、vault_owner 的擁有關係；不加 `--no-owner` 則匯出的 `ALTER ... OWNER TO` 在 Cloud SQL 非超級使用者身分下可能失敗。預設權限（`ALTER DEFAULT PRIVILEGES`）、角色建立、`SET LOCAL ROLE` 的檔內結構全部要手補。 2. 匯出不含資料，`0002`、`0031`、`0051`、`0137`、`0276` 的資料要另外保留。 3. 函式本體與註解的原因說明消失。現有檔頭記了「為什麼」與不洩漏分析，PR 審查（`.github/pr-review-prompt.md:95`）依賴它們。 4. PGlite 的版本與 CI 的 `postgres:18` 輸出格式可能不同 |
| 工作量 | 最小，約 1 單位（我的估計，沒有實測） |
| 證明等價 | 匯出本身就是系統目錄的快照，容易比對 |

### 做法 B：依領域手寫成數個檔

| 項目 | 內容 |
|---|---|
| 做法 | 照 ADR 與現況，依領域（角色與 schema、稽核、組織與帳號、物件與登錄、所有權、案件與合約、簽署、帳務、點交與修繕、動產、刊登、營運端）寫約 10 個檔，每個檔保留「為什麼」 |
| 風險 | 1. 459 個函式敘述要人工決定「最後版本」，漏掉一次 `CREATE OR REPLACE` 的後續改動就是靜默的規則遺失。 2. 同一個函式被多個檔改過（例如 `decide_ownership_check` 經 0079、0085、0092、0096、0098），依賴順序容易錯。 3. 新設計（持有關係、委託租賃、設備改動產）混進合併，等價性無法證明 |
| 工作量 | 最大，約 5 到 8 單位（估計） |
| 證明等價 | 必須靠系統目錄比對，否則無法證明 |

### 建議：先匯出做驗收基準，再依領域整理成約 10 個檔，並把合併與新設計分兩步

1. 步驟 0：在舊目錄（現在的 commit）套完 111 個檔，匯出「系統目錄快照」存成檔案：`pg_class`、`pg_attribute`、`pg_constraint`、`pg_index`、`pg_policy`、`pg_trigger`（含 `pg_get_triggerdef`）、`pg_proc`（含 `pg_get_functiondef`）、`pg_default_acl`、各物件的 ACL 與擁有者、`pg_roles` 屬性、種子資料列。這份快照是之後所有等價比對的標準，必須先做，因為合併後舊目錄就不存在了。
2. 步驟 1（純合併，不改行為）：依領域重寫成約 10 個檔，保留檔頭「為什麼」。拿掉的東西只限第 1.2 節「確定」那 6 組，並列成一份白名單。
3. 步驟 2（新設計）：持有關係、委託租賃第五種案件、動產銜接、P1 到 P6 的決定，各用新檔加在基準之後。

等價證明，依強度排序：
1. 系統目錄差異比對：新基準的快照與步驟 0 的快照逐項比對，差異必須完全落在白名單內。表、欄位型別與預設、約束定義、索引定義、觸發器定義、函式定義與 `proconfig`、政策、ACL、擁有者都要比。
2. 沿用既有的自動檢查：`rls-catalog.test.ts` 與 `.pg.test.ts`（自己從系統目錄找表與函式，不靠手寫清單）、`rls-penetration.test.ts` 與 `.pg.test.ts`。這些在新基準上必須全部通過。
3. 沿用既有 pg 測試：127 個用資料庫的測試檔，扣掉第 3.1 節 9 個升級測試與 7 個讀 SQL 原文的測試後，其餘必須全部通過，不改測試內容。
4. 靜態資料：`control.orgs` 的平台組織、`control.deposit_holder_rules`、`control.ops_*`、段碼筆數（17,878 列）與內容雜湊。
5. 兩次執行：管理者執行一次、`app_owner` 重跑輸出「沒有待執行的 migration」（`deploy/smoke-test.sh:93-102` 已有）。

## 6. 示範資料現況

`npm run db:seed` 經 `src/lib/demo-seed/seed.ts` 建立（讀全文）：

| 類別 | 現有 | 來源 |
|---|---|---|
| 帳號 | 8 個：屋主、第二位屋主、代管業者、代管專任管理人員、包租業者、包租專任管理人員、承租人（只有帳號）、平台營運者 | `seed.ts:40-65` |
| 組織 | 4 個：示範屋主、示範屋主乙、示範代管股份有限公司、示範包租股份有限公司，加 migration 內建的平台組織與預設組織 | `seed.ts:74-79`、`0002:23-26` |
| 不動產 | 4 筆物件：單獨所有 3 筆（其中 2 筆有刊登）、共有 1 筆（兩位屋主各二分之一）。全部通過謄本核對 | `seed.ts:82-170` |
| 刊登與詢問 | 2 筆刊登中的刊登、1 筆詢問 | `seed.ts:123-178、665-717` |
| 業者資格 | 2 家業者的業別已核對、2 位專任管理人員的證書與任職已核對 | `seed.ts:198-224、453-580` |
| 動產 | 無。物件的 `equipment` 都是空陣列 | `seed.ts:89、113、132、155` |
| 案件、合約、申請 | 無。檔頭明寫「種子不建案件、合約與申請，使用者自己在畫面上走」 | `seed.ts:589`；`docs/deployment.md:253` |

離目標（不動產與動產、五種業務、各案件狀態、多個組織與身分）還缺：

| 缺的項目 | 說明 |
|---|---|
| 動產 | 動產類別、種類、動產紀錄、照片、與租賃單位的位置都沒有種子。平台預設類別由 `vocabulary.ts` 在交易內補齊，種子要經它建立 |
| 五種業務的案件 | 租賃、委託管理、包租、轉租、委託租賃。前四種資料庫現有；第五種（ADR-0106）資料庫沒有，`case_kind` 的 CHECK 只有四個值（`0077:87-88`）。種子完全沒有案件 |
| 案件狀態 | 租賃案件有 7 個狀態（draft、signing、active、move_out、settling、closed、aborted），委託管理案件有 6 個（draft、signing、active、terminated、expired、aborted，`0045:47-50`）。種子沒有任何案件，各狀態都缺。要到達 signing 之後的狀態需要簽署：部署文件提到有 mock 簽署路徑（`docs/deployment.md:132`），種子要走同一條 |
| 合約與簽署 | 無合約、簽署任務、簽章紀錄、紙本簽署 |
| 案件周邊資料 | 點交（入住與退租）、修繕、押金台帳、收款確認、系統外結算、轉租通知屋主、共有人同意書皆無 |
| 申請 | 委託管理申請與住宅包租申請、代辦帳號（proxy）都無 |
| 組織型態與身分 | 種子只呼叫 `createOwnerOrg` 與 `createPracticeOrg`，沒有個人、家族、法人三種型態的示範，也沒有所有權人（titleholders）與持有關係；組織型態函式在非測試程式沒有呼叫端 |
| 多組織與多身分 | 沒有同一人多身分、承租人以案件成員出現的資料（承租人身分要有案件才出現） |
| 刊登的其他狀態 | 沒有草稿與已下架（含 `case_signing`、`property_changed`）的刊登 |
| 保持「不直接寫表」的原則 | 檔頭 `seed.ts:30-33` 與 `docs/deployment.md:249` 明訂種子只走既有函式，RLS 與稽核照常生效。這個原則決定了種子必須等應用程式函式（建案件、簽署、點交等）都能在 node 外執行；`seed.ts:17` 的註解已說明不得 import 帶進 `next/headers` 的模組 |

## 7. 來源與讀取範圍

| 來源 | 讀取範圍 |
|---|---|
| 地圖 #845（`gh` 無法使用，經 WebFetch 讀 GitHub 頁面） | 摘要。WebFetch 回傳的是模型摘要，不是逐字全文，兩次查詢；沒有看到留言（頁面顯示沒有留言） |
| `docs/domain-model.md` | 全文 |
| ADR 0012、0013、0019、0027、0030、0092、0093、0094 | 全文 |
| ADR 0095 | 全文（地圖提到的 0092 到 0094 之外，依「每日比對」的線索補讀） |
| `db/migrations` 111 檔 | 部分。全部檔案做過 grep（`CREATE TABLE`、`ALTER TABLE`、`CREATE FUNCTION`、`CREATE TRIGGER`、`DROP`、`ENABLE ROW LEVEL SECURITY`、`INSERT INTO`、`SET LOCAL ROLE`、「legacy、搬移、回填、過渡」等詞）與行數統計。檔頭全文只讀了 0001、0002、0003、0004、0032（前 80 行）、0045（前 100 行）、0077、0078、0079 檔頭、0085 檔頭、0091 檔頭、0092 檔頭、0093（前 48 行）、0096 與 0097 與 0098 檔頭、0102（前 60 行）、0105 檔頭、0109（前 40 行）、0110 檔頭、0114（前 28 行）、0116、0118（前 30 行）、0121、0137（前 30 行）、0200（前 70 行）、0203（前 120 行）、0231（前 60 行）、0270、0272、0276 的標示行。其餘檔案只讀 grep 命中的行 |
| `src/lib/pg/migrate.ts` | 全文 |
| `scripts/migrate.mjs`、`scripts/seed.mjs`、`scripts/seed-owner.mjs` | 全文 |
| `src/lib/demo-seed/seed.ts` | 全文 |
| `src/lib/pg/test-harness.ts`、`schema-skeleton.test.ts`、`rls-catalog-kit.ts`、`rls-cases.ts`、`rls-catalog.test.ts` | 全文 |
| `src/lib/pg/pg-database-kit.ts` | 前 110 行（含全部相關部分） |
| `src/lib/pg/rls-catalog-suite.ts` | 前 80 行 |
| `.github/workflows/ci-deploy.yml` | 第 255-426 行，其餘用 grep |
| `docs/deployment.md` | 第 228-297、440-514 行，其餘用 grep |
| `deploy/*.sh`、`deploy/smoke-flow.mjs` | grep，沒有逐行讀 |
| `docs/agents/implementing.md`、`pr-review.md` | grep 命中的段落 |
| `src/lib/contracts/repository.ts` | 第 175-225 行；`repository.test.ts` 只讀測試名稱清單 |
| `src/lib/case-store/legacy-migration.ts`、`src/app/api/contracts/legacy-path.ts`、`src/lib/signature-routing/legacy-routing-snapshot.ts` | 檔頭 12 到 30 行 |
| 各測試檔（`inspection-schema.test.ts`、`repair-schema.test.ts`、`case-ledger-schema.test.ts`、`listings.route.test.ts`、`inquiries.route.test.ts` 等） | 只讀 grep 命中的行，用來確認「有測試」，沒有確認測試涵蓋每一條約束 |

沒有查到或無法確認的項目：
- 「搬移指紋」「每日比對」：repo 內沒有實作（見 1.2）。
- 「舊所有權部名單」：沒有同名物件，P6 是我的推測，請主控確認。
- 第 1.1 節標「?」的欄位。
- 「轉租通知屋主 30 日」的期限檢查位置。
- 實際執行後的表與函式數量。這份盤點是靜態的，沒有跑 PGlite。
- `docs/deployment.md` 的清空步驟在真實 Cloud SQL 上是否可行（文件自述未實測）。
