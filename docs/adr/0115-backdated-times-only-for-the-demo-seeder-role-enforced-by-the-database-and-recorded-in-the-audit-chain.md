---
status: accepted
---

# 只有示範資料的種子角色能寫回溯的時間，由資料庫把關，每一筆記在稽核鏈

示範站要有一組完整的示範資料，案件、簽署與申請都得發生在過去，所以種子必須能寫過去的時間。資料庫函式收呼叫端傳的時間（`p_now`）。簽署、申請失效與刊登的時間有法律效果，網站的請求如果也能傳過去的時間，已失效的申請能復活，申請的期限能被延長，送簽與簽署的先後能被改寫。決議：網站的身分只收資料庫時間前後 5 分鐘內的值，只有種子的專用角色不受限，而且種子的每一筆帶入時間的寫入都記在稽核鏈。規格是 #856，所屬地圖是 #845。

## 決議內容

1. **擋法是資料庫的權限，不靠應用程式的參數。**

   - 資料庫函式用 `control.clock_ok` 判斷：`p_now` 與資料庫時間相差不超過 300 秒，或呼叫者的登入身分（`session_user`）是 `demo_seeder`。
   - 用 `session_user`，不用 `current_user`、設定值或 `pg_has_role`。`SET ROLE`、`SET LOCAL`、`set_config` 與定義者函式都改不了 `session_user`。`pg_has_role` 對超級使用者永遠為真，會把維運身分誤判成種子。
   - 每個收 `p_now` 或 `p_at`、`app_rw` 能執行的函式都呼叫它。`src/lib/pg/clock-window.test.ts` 用系統目錄逐一檢查，新增函式漏了會失敗。
   - 直接寫表的路徑沒有函式把關：合約的建立與送簽歷程、簽署任務的建立、刊登的時間、簽署人與失效紀錄由觸發器檢查；案件、簽署事件的模擬與營運端員工的寫入，lib 函式進場呼叫 `control.require_clock_w`（資料庫層的缺口見「已知範圍」）。

2. **`demo_seeder` 不由 migration 建立。**

   - migration 在每個環境都會跑，建在那裡正式環境也會有。角色由開發、測試與示範站的建置步驟建立：`db/demo-seeder.sql`，由 `scripts/db/create-demo-seeder.mjs` 與測試的 `createTestDb` 執行。
   - 正式環境的部署不執行它。`src/lib/pg/demo-seeder-absent.test.ts` 掃描確認：migration 與部署設定（`deploy/`、`.github/workflows`、`Dockerfile`、正式環境用的腳本）沒有建立或呼叫它，並且在只跑 migration 的資料庫確認角色不存在、時間規則對所有身分一視同仁。
   - `demo_seeder` 是 `app_rw` 的成員（繼承，不可 `SET ROLE`）。`app_rw` 不是它的成員，也不得取得它的權限。它沒有 `SUPERUSER`、`BYPASSRLS`、`CREATEROLE`、`CREATEDB`。
   - **種子的權限不得大於網站。** 它的 `current_user` 是 `demo_seeder`，不是 `app_rw`。migration 裡用 `current_user = 'app_rw'` 判斷「這是應用程式的寫入」並擋下特定寫法的觸發器（物件來源 `0085`、物件的租賃單位 `0030`、組織型態 `0120`、仲介成交的前提關係 `0310`），一律寫 `current_user IN ('app_rw', 'demo_seeder')`，種子與網站被擋的方式相同。新增這類判斷時照同一個寫法。`src/lib/pg/seeder-parity.test.ts` 用兩個身分各做一次，確認結果相同。
   - 種子的連線方式：`scripts/seed-mock.mjs` 的 `DATABASE_URL` 必須是 `demo_seeder` 的登入連線（`db/demo-seeder.sql` 建角色，`scripts/db/create-demo-seeder.mjs` 設密碼）。

3. **種子每一筆帶入時間的寫入都記在稽核鏈。**

   - 動作是 `demo_seed.write`，寫在該組織的鏈（沒有組織脈絡時寫平台的鏈）。payload 記寫入的種類、帶入的時間（`injected_at`）與實際寫入的時間（`written_at`，資料庫的 `clock_timestamp()`），不放個資。
   - 會寫入的資料庫函式呼叫 `control.require_clock_w`；觸發器與 lib 函式的進場呼叫同一個函式。唯讀函式不記，因為沒有寫入。

4. **沒有時間參數、讀取當下判定的規則，種子在交易內撥時鐘。**

   - 申請接受 30 天後失效這類規則讀 `control.clock_now()`。種子呼叫 `setSeedClock(tx, at)`，其他身分永遠讀到資料庫的 `now()`。

## 獨立審查後的補充（PR 907）

1. **正式路徑不帶時間。** route 不傳時間（建案三條 route、送簽 route、發布刊登 route）。lib 函式的時間參數是選填，沒傳時由資料庫在寫入當下取（`control.clock_now()`，網站的身分永遠是資料庫時間），不用應用伺服器的時鐘：簽署模組（`createSigningModule` 與合約、文件的訂閱者）的 `now` 選項只有測試傳，沒傳時用 `dbNow(tx)`；案件對合約結果的訂閱（`onContractSentForCase`、`onContractOutcomeForCase`）沒傳時間時同樣由資料庫取。需要「請求當下」而沒有交易的 route 用 `requestNow()`（`src/lib/pg/request-now.ts`）。送簽的簽署任務與送簽歷程在「產出 PDF、呼叫點點簽」之後才寫入，時間在那一刻才取，不用請求一開始的時間，否則外部呼叫超過 300 秒時點點簽任務已建、平台寫入失敗，留下孤兒任務。只有種子傳回溯的時間。
2. **服務商事件的時間改有界線，不再完全放行。** 簽署、完成、拒簽、撤回的歷程（`org.contract_events`）、簽署人的簽署時間（`org.signers.signed_at`）與失效紀錄的事件時間（`org.signing_lapses.event_at`）：不得早於該簽署任務的 `created_at`，不得晚於資料庫時間 300 秒（`control.require_provider_time`）。複製、建立、送簽、簽署人合併、失效與自動撤回失敗的歷程，以及沒有簽署任務的舊合約手動撤回，照 5 分鐘規則。`org.sign_tasks.created_at` 的觸發器也涵蓋 UPDATE。
3. **webhook 收件匣（`control.inbox_messages`）網站不能直接寫。** `app_rw` 只有 SELECT。寫入經 `control.inbox_insert`（只收驗簽後的欄位，`occurred_at` 存服務商原值，`received_at` 由資料庫寫 `now()`），狀態轉移經 `control.inbox_transition`（不收任何時間）。
4. **刊登的時間。** `org.listings` 的 `published_at`、`broker_confirmed_at`、`unlisted_at` 有觸發器檢查；`publishListing` 進場呼叫 `assertClock`。自動下架用的 `registry.case_terms.changed_at` 改用 `control.clock_now()`，不再抄 `org.cases.updated_at`。
5. **日期參數。** `registry.link_brokering_case` 與 `registry.case_prerequisites` 的 `p_today`：網站的身分必須是資料庫的今天（台北時間，現在前後 300 秒落在的日期，`control.require_today`），種子不受限，寫入的函式另記稽核。
6. **檢查範圍用型別，不用名稱。** `src/lib/pg/clock-window.test.ts` 的系統目錄檢查涵蓋所有授權給 `app_rw`、參數型別是 `date`、`timestamp`、`timestamptz` 的函式。白名單每一項寫理由：文件上載明的日期（證書核發日、任職起迄日、授權期間、謄本取得日）不是系統時間。
7. **種子的稽核補齊。** 種子建案呼叫 `src/lib/contracts/create-draft.ts` 的核心，不再複製建案邏輯；`setSeedClock` 撥到某個時間時記一筆 `demo_seed.write`（kind 是 `seed.clock`）。`db/demo-seeder.sql` 建立後檢查成員關係：`app_rw` 不得是 `demo_seeder` 的成員，`demo_seeder` 只能是 `app_rw` 的成員，不符時丟例外。

8. **服務商事件的下界不得借用別的資料的建立時間（第三次獨立審查）。**

   - 下界改成簽署任務、合約或文件、案件三者建立時間中最晚的（`org.sign_task_floor`），再留 60 秒容差給服務商與平台的時鐘誤差。三者的建立時間各有 5 分鐘規則，網站不能回溯。
   - 簽署任務的組織、標的種類與標的建立後不得修改（`org.sign_tasks_subject_freeze`）。否則網站能把舊任務改指向新的標的，借用舊任務的建立時間。
   - 合約有簽署任務之後，案件編號不得修改（`org.contracts_content_freeze` 第 4 條），不分合約狀態。否則網站能把合約改掛到較早建立的案件。正式程式碼只在新增合約時寫案件編號。
   - 文件（`org.documents`）的 `created_at`、`updated_at` 用 5 分鐘規則；`completed_at` 用服務商事件的界線，下界取文件的簽署任務、文件、案件三者最晚的建立時間，沒有自己簽署任務的文件（紙本附件二）取文件與案件中較晚的（`org.guard_document_time`）。種子帶入的時間記稽核。
   - `clock-window.test.ts` 的系統目錄檢查逐一比對每個時間參數的位置，沒有掃到任何函式時判定失敗。

## 補示範資料的登入（#1252）

種子的角色在示範站平常不能登入，也沒有長期密碼。決議：每次補資料時，專用的 service account 用 IAM 身分登入資料庫，呼叫 `demo_backfill.open_seeder_login()` 換一組 3 小時失效的密碼，結束時呼叫 `demo_backfill.close_seeder_login()`。

- 時間規則不變：仍只認 `session_user = 'demo_seeder'`。專用 service account 的資料庫使用者沒有回溯時間的能力，也沒有業務資料的權限。
- 不讓 service account 直接當種子。Cloud SQL 的 IAM 登入名稱必須是 service account 的名稱，不能是 `demo_seeder`。要直接用，時間規則就得認第二個名稱，而且用 `current_user` 判斷的觸發器也要逐一改。
- 不讓 workflow 用 Cloud SQL 的管理功能重設密碼。那個權限也能改管理者的密碼。
- 兩個函式放在 `postgres` 資料庫的 `demo_backfill`，由 `scripts/demo-backfill/setup-access.mjs` 安裝。migration 不建立它，正式環境沒有它。`src/lib/pg/demo-seeder-absent.test.ts` 掃描確認。

## 例外

- **`registry.record_ownership_contact` 的 `p_contacted_at`** 是營運者事後補登的聯絡時間，不適用「現在前後 5 分鐘」。界線：不得早於衝突個案建立，不得晚於資料庫時間 300 秒。函式內檢查，種子的身分也適用並記稽核。
- **稽核錨定（`audit.record_anchor`、`audit.record_anchor_failure`）不受限。** 只在沒有組織脈絡的排程呼叫，時間是錨定當下，外部時間戳服務可能晚到。
- **`control.inbox_insert` 的 `p_occurred_at`** 存服務商原值，不限制；事件進合約歷程與簽署人時套用第 2 點的界線。

## 已知範圍

原本只有 lib 函式進場檢查（`assertClock`）的欄位，#909 補上資料庫觸發器，網站直接寫表也擋得住：

| 欄位 | 規則 |
| -- | -- |
| `org.cases.created_at`、`updated_at` | 5 分鐘規則（`control.guard_row_cols`，新增與值有變的更新）。`updated_at` 是這一列被改的時間，不是事件時間：案件對服務商事件的轉移，事件時間傳 `dispatch` 的 `now`，這一列的更新時間傳 `recordedAt`（處理當下）。 |
| `org.case_events.occurred_at` | 一般事件 5 分鐘規則。服務商回報的結果（`contract_completed`、`contract_declined`、`contract_voided`、`document_completed`、`document_declined`、`document_voided`，與案件拒絕這些輸入時寫的 `input_rejected`）用補充 2 與補充 8 的界線：不早於該簽署任務、合約或文件、案件三者建立時間中最晚的前 60 秒（任務從 payload 的 `contractId` 或 `documentId` 找，必須屬於這個案件）。沒有自己簽署任務的文件（紙本附件二，跟著契約書簽）屬於這個案件時，下界取文件與案件建立時間中較晚的前 60 秒，與 `org.documents.completed_at` 相同，業者延遲補送的結果才不會被擋，不晚於資料庫時間 300 秒；找不到簽署任務時退回 5 分鐘規則。 |
| `org.contracts.created_at` | 5 分鐘規則（新增與值有變的更新）。 |
| `org.documents.created_at`、`updated_at`、`completed_at` | `created_at` 與 `updated_at` 用 5 分鐘規則（新增與值有變的更新）。`completed_at` 用補充 8 的服務商事件界線。 |
| `control.ops_roles`、`ops_departments`、`ops_staff`、`ops_invitations` 的 `created_at` | 5 分鐘規則（新增與值有變的更新）。 |
| `org.contracts.review_delivered_at`（契約交付日的填寫時間，#856 追加） | 觸發器 `org.contracts_review_delivery_guard` 一律寫 `control.clock_now()`，呼叫端傳的值不讀：網站的身分是資料庫時間，種子撥了時鐘時是撥好的時間，並記一筆 `demo_seed.write`（kind 是 `org.contracts.review_delivered_at`）。交付日（`review_delivered_on`）不得晚於同一個「現在」的台北日期。正式函式是 `setReviewDelivery`，種子與網站用同一個。 |

種子的身分不受限，每個欄位記一筆 `demo_seed.write`。`src/lib/pg/clock-window.test.ts` 逐表驗證。

沒有納入的部分：`org.contracts.updated_at`、營運端資料的 `disabled_at`、`accepted_at`、`expires_at` 與其他業務事實日期。它們不是請求當下的寫入時間，或沒有法律效果。

## 考慮過的替代做法

- **用交易設定值（例如 `app.seed_mode`）開關。** 任何連線都能自己設，等於沒有擋。
- **角色由 migration 建立。** 正式環境也會有這個角色，只差沒人登入。環境的差別應該是「角色存在與否」，不是「有沒有人知道密碼」。
- **種子用資料庫擁有者（`app_owner`）直接寫表。** 繞過所有函式與觸發器的規則，也不留稽核紀錄。
