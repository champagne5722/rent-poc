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

3. **種子每一筆帶入時間的寫入都記在稽核鏈。**

   - 動作是 `demo_seed.write`，寫在該組織的鏈（沒有組織脈絡時寫平台的鏈）。payload 記寫入的種類、帶入的時間（`injected_at`）與實際寫入的時間（`written_at`，資料庫的 `clock_timestamp()`），不放個資。
   - 會寫入的資料庫函式呼叫 `control.require_clock_w`；觸發器與 lib 函式的進場呼叫同一個函式。唯讀函式不記，因為沒有寫入。

4. **沒有時間參數、讀取當下判定的規則，種子在交易內撥時鐘。**

   - 申請接受 30 天後失效這類規則讀 `control.clock_now()`。種子呼叫 `setSeedClock(tx, at)`，其他身分永遠讀到資料庫的 `now()`。

## 獨立審查後的補充（PR 907）

1. **正式路徑不帶時間。** route 不傳時間（建案三條 route、送簽 route、發布刊登 route）。lib 函式的時間參數是選填，沒傳時由資料庫在寫入當下取（`control.clock_now()`，網站的身分永遠是資料庫時間）。送簽的簽署任務與送簽歷程在「產出 PDF、呼叫點點簽」之後才寫入，時間在那一刻才取，不用請求一開始的時間，否則外部呼叫超過 300 秒時點點簽任務已建、平台寫入失敗，留下孤兒任務。只有種子傳回溯的時間。
2. **服務商事件的時間改有界線，不再完全放行。** 簽署、完成、拒簽、撤回的歷程（`org.contract_events`）、簽署人的簽署時間（`org.signers.signed_at`）與失效紀錄的事件時間（`org.signing_lapses.event_at`）：不得早於該簽署任務的 `created_at`，不得晚於資料庫時間 300 秒（`control.require_provider_time`）。複製、建立、送簽、簽署人合併、失效與自動撤回失敗的歷程，以及沒有簽署任務的舊合約手動撤回，照 5 分鐘規則。`org.sign_tasks.created_at` 的觸發器也涵蓋 UPDATE。
3. **webhook 收件匣（`control.inbox_messages`）網站不能直接寫。** `app_rw` 只有 SELECT。寫入經 `control.inbox_insert`（只收驗簽後的欄位，`occurred_at` 存服務商原值，`received_at` 由資料庫寫 `now()`），狀態轉移經 `control.inbox_transition`（不收任何時間）。
4. **刊登的時間。** `org.listings` 的 `published_at`、`broker_confirmed_at`、`unlisted_at` 有觸發器檢查；`publishListing` 進場呼叫 `assertClock`。自動下架用的 `registry.case_terms.changed_at` 改用 `control.clock_now()`，不再抄 `org.cases.updated_at`。
5. **日期參數。** `registry.link_brokering_case` 與 `registry.case_prerequisites` 的 `p_today`：網站的身分必須是資料庫的今天（台北時間，現在前後 300 秒落在的日期，`control.require_today`），種子不受限，寫入的函式另記稽核。
6. **檢查範圍用型別，不用名稱。** `src/lib/pg/clock-window.test.ts` 的系統目錄檢查涵蓋所有授權給 `app_rw`、參數型別是 `date`、`timestamp`、`timestamptz` 的函式。白名單每一項寫理由：文件上載明的日期（證書核發日、任職起迄日、授權期間、謄本取得日）不是系統時間。
7. **種子的稽核補齊。** 種子建案呼叫 `src/lib/contracts/create-draft.ts` 的核心，不再複製建案邏輯；`setSeedClock` 撥到某個時間時記一筆 `demo_seed.write`（kind 是 `seed.clock`）。`db/demo-seeder.sql` 建立後檢查成員關係：`app_rw` 不得是 `demo_seeder` 的成員，`demo_seeder` 只能是 `app_rw` 的成員，不符時丟例外。

## 例外

- **`registry.record_ownership_contact` 的 `p_contacted_at`** 是營運者事後補登的聯絡時間，不適用「現在前後 5 分鐘」。界線：不得早於衝突個案建立，不得晚於資料庫時間 300 秒。函式內檢查，種子的身分也適用並記稽核。
- **稽核錨定（`audit.record_anchor`、`audit.record_anchor_failure`）不受限。** 只在沒有組織脈絡的排程呼叫，時間是錨定當下，外部時間戳服務可能晚到。
- **`control.inbox_insert` 的 `p_occurred_at`** 存服務商原值，不限制；事件進合約歷程與簽署人時套用第 2 點的界線。

## 已知範圍

下列欄位由 `app_rw` 直接寫，只在 lib 函式進場檢查（`assertClock`），資料庫沒有觸發器：`org.cases` 的 `created_at`、`updated_at`，`org.case_events.occurred_at`，`org.contracts.created_at`，`control.ops_*` 的 `created_at`。後續工作在 #909。

## 考慮過的替代做法

- **用交易設定值（例如 `app.seed_mode`）開關。** 任何連線都能自己設，等於沒有擋。
- **角色由 migration 建立。** 正式環境也會有這個角色，只差沒人登入。環境的差別應該是「角色存在與否」，不是「有沒有人知道密碼」。
- **種子用資料庫擁有者（`app_owner`）直接寫表。** 繞過所有函式與觸發器的規則，也不留稽核紀錄。
