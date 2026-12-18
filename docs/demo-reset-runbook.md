# 示範站清空並換成新版：操作步驟（#860）

這份文件寫給執行清空的人。依據是 ADR-0111 決議 6 與 #860。腳本在 `scripts/demo-reset/`。

## 授權範圍

- 使用者 2026-12-17 23:17（台北時間）授權清空示範站資料庫，含稽核紀錄，只用一次，只涵蓋示範站。
- 授權只提到資料庫。檔案儲存區（Cloud Storage 的兩個 bucket）的舊檔不在授權內。腳本只列清單，不刪任何檔。要刪舊檔，執行前必須先問使用者。
- 腳本不推送分支、不部署。部署新版是這份文件的步驟 6，由有權限的人執行。

## 腳本做什麼

| 階段 | 做什麼 | 失敗時 |
|---|---|---|
| `preflight` | 確認連線身分讀得到全部有 RLS 的資料表、工具與依賴都在 | 停下，資料不動 |
| `pause` | 暫停 Cloud Scheduler 的 5 個 job，等 120 秒 | 自動恢復排程 |
| `backup` | `pg_dump` 自訂格式、每表筆數、檔案儲存區清單，並建一份 Cloud SQL 整台備份 | 自動恢復排程 |
| `verify` | 把備份還原到另一個本機資料庫，逐表比對筆數與物件數（政策、索引、函式、觸發器、檢視表） | 自動恢復排程，不清空 |
| `wipe` | 刪除並重建資料庫。只有帶 `--confirm-wipe <資料庫名稱>` 才執行 | 印出還原方法，排程維持暫停 |
| `migrate` | 套用新的基準 migration，核對紀錄筆數等於檔案數，用 `app_owner` 重跑確認沒有待執行項目 | 同上 |
| `seeder` | 建 `demo_seeder` 角色。`scripts/db/create-demo-seeder.mjs` 不存在時略過並提醒（依賴 PR 907） | 同上 |
| `seed` | 跑示範資料（`npm run db:seed-mock`）。有 `demo_seeder` 時用它登入，跑完立刻收回登入能力與密碼 | 同上 |
| `smoke` | 資料庫層冒煙：組織、五種業務各有案件、每條稽核鏈的本地驗證；有 `SMOKE_BASE_URL` 時加打 `/api/health` | 同上 |
| `resume` | 恢復排程 | 只需手動恢復排程 |

沒有 `--confirm-wipe` 時，腳本做完 `verify` 就停，結束碼 0，資料庫沒動。這是回報「備份的位置、大小與還原驗證的結果」用的第一輪。

## 前提

1. #855、#856、#857 都已併入 `dev`，五種業務的端到端測試全部通過（#860 的順序第 1 點）。
2. PR 907 已併入。沒有它時，`seeder` 階段略過，種子改用 `app_rw`，而且種子會留下「做不到的項目」（見「已知限制」）。
3. 使用者已看過步驟 2 的回報，並說可以清空。
4. 本機有 PostgreSQL 18 的 `pg_dump`、`pg_restore`，或 Docker 已啟動（腳本自動改用 `postgres:18` 映像）。本機另有一個 PostgreSQL 18 伺服器，專門放還原驗證用的暫存資料庫。
5. `node_modules` 已安裝：`npm install --prefer-offline --ignore-scripts --no-audit --no-fund`。

## 環境變數

連線字串只放環境變數，不寫進檔案，不貼進 issue 或對話。變數的完整清單在 `reset-demo.sh` 檔頭。必填的三個：

| 變數 | 內容 | 從哪裡取得 |
|---|---|---|
| `DEMO_ADMIN_URL` | 示範站資料庫的管理者連線，資料庫名稱 `rentpoc` | Secret Manager `cloudsql-postgres-password` 組出，主機改成 `127.0.0.1:54320`（Auth Proxy） |
| `APP_RW_URL` | 同一個資料庫的 `app_rw` 連線 | Secret Manager `database-url`，主機改成 `127.0.0.1:54320` |
| `VERIFY_ADMIN_URL` | 本機驗證用伺服器的管理者連線 | 自己的本機 PostgreSQL 18 |

真示範站另外設 `RESET_MODE=cloudsql` 與 `PROJECT`。`APP_OWNER_URL` 取自 `migrate-database-url`，主機改成 `127.0.0.1:54320`，設了才會做「重跑沒有待執行項目」的檢查。`DEMO_SEEDER_PASSWORD` 自己產生，不得重複使用其他密碼。

## 步驟

### 1. 演練

在自己的電腦上先跑本機演練。它起兩個一次性容器，不碰任何真實環境：

```bash
scripts/demo-reset/rehearse-local.sh
```

最後一行必須是「演練全部完成」。失敗時不得進行步驟 2。

### 2. 備份與驗證（不清空）

1. 啟動 Auth Proxy（見 `docs/deployment.md` 的「連到 Cloud SQL」）。
2. 設好環境變數，執行：

   ```bash
   RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/reset-demo.sh
   ```

3. 看到「備份已驗證能還原，筆數與物件數相符」才算通過。備份在 `.scratch/demo-reset/<時間>/`（不進版本控管，目錄權限 700）：

   | 檔案 | 內容 |
   |---|---|
   | `rentpoc.dump`、`rentpoc.dump.sha256` | 邏輯備份與雜湊 |
   | `row-counts-source.tsv`、`row-counts-restored.tsv` | 示範站與還原後的每表筆數 |
   | `files-manifest.txt` | 兩個 bucket 的檔案清單（舊檔沒有刪） |
   | `cloudsql-backup.txt` | Cloud SQL 整台備份的識別碼 |
   | `restore.log` | 還原的訊息 |

4. 把備份位置、大小、筆數比對結果、檔案清單的檔數與大小回報給使用者。
5. 問使用者兩件事：可以清空嗎；bucket 的舊檔要不要刪（預設不刪）。

### 3. 清空並換新版

使用者說可以清空之後，執行：

```bash
RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/reset-demo.sh --confirm-wipe rentpoc
```

腳本會重新備份一次（步驟 2 之後資料可能又變動），再清空。排程在 `pause` 階段暫停，直到 `resume`。

從 `wipe` 到部署新版完成之間，舊的 Cloud Run 版本連著新結構的資料庫，示範站不可用。這段時間要盡量短，所以步驟 4 在腳本結束後立刻做。

### 4. 部署新版

1. 把新版併入的 `demo` 分支部署（`docs/deployment.md` 的 CI/CD 一節）。部署工作的 migration 這時沒有待執行項目，直接通過。
2. 確認 `/api/health` 回 200。

### 5. 驗收

對應 #860 的驗收條件：

1. 備份的位置、大小與還原驗證結果：步驟 2 的回報。
2. 示範站能登入，看得到新的示範資料，五種業務各有案件：用 `/demo/otp` 取驗證碼登入，逐一看五種業務。腳本的 `smoke` 階段已在資料庫層檢查五種業務各有案件。
3. 排程已恢復：`gcloud scheduler jobs list --location asia-east1`，5 個 job 都是 `ENABLED`。稽核鏈檢查通過：手動觸發 `verify-audit`，log 的 `failed` 為 0。
4. 本文件與 `docs/deployment.md` 的「清空 demo 資料」照實際結果更正。

### 恢復排程

腳本中途失敗，或手動操作時，用下列指令恢復：

```bash
for JOB in drain-inbox drain-outbox scan-timers anchor-audit verify-audit; do
  gcloud scheduler jobs resume "rent-poc-$JOB" --location asia-east1 --project "$PROJECT"
done
```

## 回復

回復只在 `wipe` 之後失敗，或新版驗收不通過、使用者要求退回時使用。腳本失敗時會印出這一節的內容與備份路徑。

1. 排程維持暫停。
2. 還原邏輯備份。這會永久刪除目前的資料庫，必須先得到使用者同意：

   ```bash
   RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/restore-backup.sh \
     --backup-dir .scratch/demo-reset/<時間> --confirm-wipe rentpoc
   ```

   腳本先核對 SHA-256，還原後逐表比對筆數。角色屬於整個執行個體，清空資料庫時不會被刪，所以不用重建。
3. 邏輯備份不能用時，用 Cloud SQL 整台備份。這會覆蓋整個執行個體，使用者同意後才做：

   ```bash
   gcloud sql backups restore <BACKUP_ID> --restore-instance rent-poc-demo-pg --project "$PROJECT"
   ```

4. 把 Cloud Run 切回舊版 revision（`docs/deployment.md` 的「回滾」），恢復排程。
5. 還原後的資料庫是舊結構。`dev` 的新版不能直接部署到它，必須再走一次這份文件。

## 已知限制：只有在真示範站才驗得到

本機演練驗證了流程、腳本的停止與還原行為、備份的完整性。下列項目本機沒有等價環境：

| 項目 | 為什麼本機驗不到 | 腳本的因應 |
|---|---|---|
| Cloud SQL 的 `postgres` 讀得到全部資料 | Cloud SQL 的 `postgres` 不是 superuser，也沒有 `BYPASSRLS`（`docs/deployment.md` 的 break-glass 一節）。所有組織表設了 `FORCE ROW LEVEL SECURITY`。預期 `pg_dump` 會被 RLS 擋下或漏資料，但沒有在 Cloud SQL 實測 | `preflight` 逐表試讀，讀不到就停下，資料不動。此時只能用 Cloud SQL 整台備份，並與使用者重新討論驗證方式，不得硬往下做 |
| `gcloud sql databases delete` 與 `create` | 本機用 SQL 的 `DROP DATABASE` 取代 | 指令與 `docs/deployment.md` 原有的相同 |
| Cloud Scheduler 暫停與恢復 | 本機沒有排程 | 指令與原文件相同；失敗時印出手動指令 |
| Auth Proxy 的連線穩定度、`db-f1-micro` 的備份耗時 | 本機是容器 | 沒有因應，以真實耗時為準 |
| bucket 的清單與大小 | 本機只有目錄 | `gcloud storage ls -l -r` |
| 新版部署後的登入與畫面 | 本機演練沒有起 Cloud Run | 步驟 5 人工驗收 |

## 本機演練結果（2026-12-18）

演練環境：兩個 `postgres:18` 容器（Docker），資料用 `db:seed-mock` 在本機產生，分支基於 `dev` 的 `2a75b8d28`。

| 項目 | 結果 |
|---|---|
| 舊結構（基準重整前的 114 個 migration）被新執行器拒絕 | 通過，資料不變 |
| 備份大小與筆數 | 1,794,544 bytes（約 1.7 MiB），130 張資料表，21,272 列 |
| 還原驗證 | 筆數與物件數全部相符，耗時約 6 到 8 秒 |
| 未帶 `--confirm-wipe` | 停在 `verify`，資料庫沒動 |
| 確認名稱打錯 | 拒絕，資料庫沒動 |
| 完整清空換新版 | 全部階段通過，合計 22 秒（備份 2、還原驗證 8、migration 1、種子 10） |
| 種子故意失敗 | 腳本停下並印出還原方法；用 `restore-backup.sh` 還原後筆數與失敗前相同，耗時 7 秒 |
| 檔案儲存區 | 清空前後都是 5 個檔案，沒有刪除 |

演練當下 `dev` 的種子還不完整：轉租案件沒有建出來，簽署之後的資料（點交、修繕、帳務）列在「做不到的項目」。所以演練把冒煙的要求縮小成四種業務。真示範站不縮小，五種業務都必須有案件，否則 `smoke` 階段失敗。
