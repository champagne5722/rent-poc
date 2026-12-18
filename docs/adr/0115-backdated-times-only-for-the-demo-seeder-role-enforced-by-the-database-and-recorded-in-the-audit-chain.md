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
   - 直接寫表的路徑沒有函式把關：合約的建立與送簽歷程、簽署任務的建立由觸發器檢查；案件、簽署事件的模擬與營運端員工的寫入，lib 函式進場呼叫 `control.require_clock_w`。

2. **`demo_seeder` 不由 migration 建立。**

   - migration 在每個環境都會跑，建在那裡正式環境也會有。角色由開發、測試與示範站的建置步驟建立：`db/demo-seeder.sql`，由 `scripts/db/create-demo-seeder.mjs` 與測試的 `createTestDb` 執行。
   - 正式環境的部署不執行它。`src/lib/pg/demo-seeder-absent.test.ts` 掃描確認：migration 與部署設定（`deploy/`、`.github/workflows`、`Dockerfile`、正式環境用的腳本）沒有建立或呼叫它，並且在只跑 migration 的資料庫確認角色不存在、時間規則對所有身分一視同仁。
   - `demo_seeder` 是 `app_rw` 的成員（繼承，不可 `SET ROLE`）。`app_rw` 不是它的成員，也不得取得它的權限。它沒有 `SUPERUSER`、`BYPASSRLS`、`CREATEROLE`、`CREATEDB`。

3. **種子每一筆帶入時間的寫入都記在稽核鏈。**

   - 動作是 `demo_seed.write`，寫在該組織的鏈（沒有組織脈絡時寫平台的鏈）。payload 記寫入的種類、帶入的時間（`injected_at`）與實際寫入的時間（`written_at`，資料庫的 `clock_timestamp()`），不放個資。
   - 會寫入的資料庫函式呼叫 `control.require_clock_w`；觸發器與 lib 函式的進場呼叫同一個函式。唯讀函式不記，因為沒有寫入。

4. **沒有時間參數、讀取當下判定的規則，種子在交易內撥時鐘。**

   - 申請接受 30 天後失效這類規則讀 `control.clock_now()`。種子呼叫 `setSeedClock(tx, at)`，其他身分永遠讀到資料庫的 `now()`。

## 沒有納入的部分

- **簽署服務商 webhook 帶來的事件時間（簽署、完成、拒簽、撤回）不受 5 分鐘限制。** 服務商重送時事件時間可能比現在早很多，webhook 有驗簽，所以不是網站的請求。模擬簽署（mock 模式，由請求觸發）會檢查。
- **稽核錨定（`audit.record_anchor`、`audit.record_anchor_failure`）不受限。** 只在沒有組織脈絡的排程呼叫，時間是錨定當下，外部時間戳服務可能晚到。

## 考慮過的替代做法

- **用交易設定值（例如 `app.seed_mode`）開關。** 任何連線都能自己設，等於沒有擋。
- **角色由 migration 建立。** 正式環境也會有這個角色，只差沒人登入。環境的差別應該是「角色存在與否」，不是「有沒有人知道密碼」。
- **種子用資料庫擁有者（`app_owner`）直接寫表。** 繞過所有函式與觸發器的規則，也不留稽核紀錄。
