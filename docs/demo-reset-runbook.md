# 示範站清空並換成新版：操作步驟（#860）

這份文件寫給執行清空的人。依據是 ADR-0111 決議 6 與 #860。腳本在 `scripts/demo-reset/`。

## 授權範圍

- 使用者 2026-12-17 23:17（台北時間）授權清空示範站資料庫，含稽核紀錄，只用一次，只涵蓋示範站。
- 授權只提到資料庫。檔案儲存區（Cloud Storage 的兩個 bucket）的舊檔不在授權內。腳本只列清單，不刪任何檔。要刪舊檔，執行前必須先問使用者。
- 備份目錄（`~/rent-poc-backups/demo-reset/<時間>/`）與 Cloud SQL 整台備份，在使用者同意之前不得刪除。使用者說「刪」才刪。腳本不刪它們。
- 腳本不推送分支、不部署。部署新版是這份文件的步驟 6，由有權限的人執行。

## 腳本做什麼

| 階段 | 做什麼 | 失敗時 |
|---|---|---|
| `preflight` | `RESET_MODE` 必填（沒有預設值）。偵測連線端是不是 Cloud SQL（有 `cloudsqlsuperuser` 角色），與模式不符就停。cloudsql 模式再核對連線端就是 `PROJECT`、`SQL_INSTANCE` 指定的執行個體：主機必須是本機的 Auth Proxy；用 `gcloud sql databases create` 在指定的執行個體建一個隨機名稱的標記資料庫，從連線端看得到才算同一個，然後刪掉標記。確認連線身分讀得到全部有 RLS 的資料表 | 停下，資料不動 |
| `pause` | 暫停 Cloud Scheduler 的 5 個 job，等 120 秒。停止網站寫入：`ALTER ROLE app_rw NOLOGIN` 並結束它的既有連線，原本能不能登入記在 `app_rw-login-before.txt` | 自動恢復排程與 `app_rw` 登入 |
| `backup` | cloudsql 模式先建 Cloud SQL 整台備份：用唯一的描述取回備份編號，`describe` 確認 `SUCCESSFUL`，寫入 `cloudsql-backup.txt`，否則停。再 `pg_dump` 自訂格式（`LC_ALL=C`）、每表筆數、每個物件的擁有者與權限雜湊、sequence 目前值、`pg_restore -l` 項目數、檔案儲存區清單 | 自動恢復排程與 `app_rw` 登入 |
| `verify` | 把備份還原到另一個本機伺服器的資料庫，比對筆數與物件數（政策、索引、函式、觸發器、檢視表）、擁有者與權限、sequence 值，以及還原後重新備份的 `pg_restore -l` 項目數 | 自動恢復，不清空 |
| `verify-instance` | 只在 cloudsql 模式：在同一個執行個體用 `gcloud sql databases create` 建暫存資料庫（與回復的建庫方式相同），用同一個還原函式還原並比對，再刪掉暫存資料庫。Cloud SQL 的管理者不是超級使用者，本機驗證代表不了它 | 自動恢復，不清空 |
| `wipe` | 先在備份根目錄寫 `WIPE-IN-PROGRESS.txt`（記清空前那一次的備份目錄），再刪除並重建資料庫。只有帶 `--confirm-wipe <確認字串>` 才執行 | 刪庫指令失敗但資料庫還在：視為沒清空，撤掉標記，自動恢復 `app_rw` 與排程。刪庫之後失敗：印出還原方法，排程與 `app_rw` 維持停止，標記留著擋下重跑 |
| `migrate` | 套用新的基準 migration，核對紀錄筆數等於檔案數，用 `app_owner` 重跑確認沒有待執行項目 | 同上 |
| `seeder` | 建 `demo_seeder` 角色。`scripts/db/create-demo-seeder.mjs` 不存在時略過（cloudsql 模式必須有） | 同上；`demo_seeder` 登入一律收回 |
| `seed` | 跑示範資料（`npm run db:seed`）。有 `demo_seeder` 時用它登入，跑完立刻收回登入能力與密碼。cloudsql 模式把已簽 PDF、謄本與照片寫進 Cloud Storage（`<專案 ID>-files-signed`、`<專案 ID>-files-general`），寫入用這台電腦的應用程式預設憑證，前置檢查確認憑證存在（#934）。輸出有「保存失敗」就停下。種子完成後恢復 `app_rw` 登入 | 同上；失敗與中斷（含 Ctrl-C）都收回 `demo_seeder` 登入，失敗時印出手動指令 |
| `smoke` | 資料庫層冒煙：組織、五種業務各有案件、每條稽核鏈的本地驗證；有 `SMOKE_BASE_URL` 時加打 `/api/health` | 同上 |
| `resume` | 恢復排程 | 只需手動恢復排程 |

確認字串：cloudsql 模式是 `<專案>/<執行個體>/<資料庫>`，sql 模式是 `<主機>/<資料庫>`。只打資料庫名稱會被拒絕。

沒有 `--confirm-wipe` 時，腳本做完 `verify` 就停，結束碼 0，資料庫沒動。這是回報「備份的位置、大小與還原驗證的結果」用的第一輪。

## 前提

1. #855、#856、#857 都已併入 `dev`，五種業務的端到端測試全部通過（#860 的順序第 1 點）。
2. `scripts/db/create-demo-seeder.mjs` 已在 `dev`，並設好 `DEMO_SEEDER_PASSWORD`。cloudsql 模式缺任一項就在前置檢查停下，因為種子用 `app_rw` 寫不了過去的時間，清空後會停在半成品。
3. 使用者已看過步驟 2 的回報，並說可以清空。
4. 本機有 PostgreSQL 18 的 `pg_dump`、`pg_restore`，或 Docker 已啟動（腳本自動改用 `postgres:18` 映像）。本機另有一個 PostgreSQL 18 伺服器，專門放還原驗證用的暫存資料庫。
5. `node_modules` 已安裝：`npm install --prefer-offline --ignore-scripts --no-audit --no-fund`。

## 環境變數

連線字串只放環境變數，不寫進檔案，不貼進 issue 或對話。變數的完整清單在 `reset-demo.sh` 檔頭。必填的三個：

| 變數 | 內容 | 從哪裡取得 |
|---|---|---|
| `DEMO_ADMIN_URL` | 示範站資料庫的管理者連線，資料庫名稱 `rentpoc` | Secret Manager `cloudsql-postgres-password` 組出，主機改成 `127.0.0.1:54320`（Auth Proxy） |
| `APP_RW_URL` | 同一個資料庫的 `app_rw` 連線 | Secret Manager `database-url`，主機改成 `127.0.0.1:54320` |
| `VERIFY_ADMIN_URL` | 本機驗證用伺服器的管理者連線，不得和示範站是同一個伺服器，也不得是 Cloud SQL | 自己的本機 PostgreSQL 18 |

`APP_OWNER_URL` 在受限身分清空時必填。`EXPORT_BUCKET` 在真示範站必填（preflight 偵測到管理者讀不到全部資料時，匯出寫進這個 bucket，見「Cloud SQL 的管理者身分」）。`RESET_MODE` 也是必填，沒有預設值：本機演練設 `sql`，真示範站設 `cloudsql` 並設 `PROJECT`。忘了設就停。`BACKUP_ROOT` 預設是 repo 之外的 `~/rent-poc-backups/demo-reset/`；在 worktree 內執行時必須明確指定，否則腳本停下（worktree 清掉時備份會一起不見）。`ALLOW_RESTORE_ERRORS` 已刪除，還原只看 `pg_restore` 的結束碼。`APP_OWNER_URL` 取自 `migrate-database-url`，主機改成 `127.0.0.1:54320`，設了才會做「重跑沒有待執行項目」的檢查。`DEMO_SEEDER_PASSWORD` 自己產生，不得重複使用其他密碼。密碼只經環境變數傳給子行程，不進命令列。

## 步驟

### 1. 演練

在自己的電腦上先跑本機演練。它起兩個一次性容器，不碰任何真實環境：

```bash
scripts/demo-reset/rehearse-local.sh
```

最後一行必須是「演練全部完成」。失敗時不得進行步驟 2。

### 2. 備份與驗證（不清空）

1. 啟動 Auth Proxy（見 `docs/deployment.md` 的「連到 Cloud SQL」）。確認這台電腦有應用程式預設憑證（`gcloud auth application-default print-access-token` 成功）；沒有就執行 `gcloud auth application-default login`。
2. 設好環境變數，執行：

   ```bash
   RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/reset-demo.sh
   ```

   停機時段：從 `pause` 階段開始到腳本結束（或 `resume`）。這段時間 `app_rw` 不能登入，網站的寫入會失敗。通知示範站的使用者。Cloud Run 不用另外縮到 0：`app_rw` 不能登入就是寫入的停止點（Cloud Run 能否把執行個體上限設為 0 尚未查證，所以不用這個做法）。只備份驗證的這一輪也有同樣的停機時段，腳本結束時自動恢復。

3. 看到「備份已驗證能還原，筆數與物件數相符」才算通過。備份在 `~/rent-poc-backups/demo-reset/<時間>-<行程編號>/`（repo 之外，目錄權限 700，使用者同意前不得刪除）。目錄已存在而且不是空的，或指到 repo 之內，腳本就停，不覆蓋舊備份：

   | 檔案 | 內容 |
   |---|---|
   | `rentpoc.dump`、`rentpoc.dump.sha256` | 邏輯備份與雜湊 |
   | `row-counts-source.tsv`、`row-counts-local.tsv`、`row-counts-instance.tsv` | 示範站、本機還原後、同一執行個體還原後的每表筆數 |
   | `fingerprint-*.tsv`、`toc-count-*.txt` | 擁有者與權限雜湊與 sequence 值、`pg_restore -l` 項目數，同樣三份 |
   | `files-manifest.txt` | 兩個 bucket 的檔案清單（舊檔沒有刪） |
   | `cloudsql-backup.txt` | Cloud SQL 整台備份的編號與狀態（`SUCCESSFUL`）。這份備份保留作為退路，刪除要等使用者說「刪」 |
   | `restore-local.log`、`restore-instance.log` | 還原的訊息 |
   | `target.txt` | 這份備份屬於哪個目標（確認字串）。`restore-backup.sh` 核對，不符就停，不能把 A 的備份還原到 B |
   | `app_rw-login-before.txt` | `app_rw` 原本能不能登入，恢復時照它還原 |

4. 把備份位置、大小、筆數比對結果、檔案清單的檔數與大小回報給使用者。
5. 問使用者兩件事：可以清空嗎；bucket 的舊檔要不要刪（預設不刪）。

### 3. 清空並換新版

使用者說可以清空之後，執行：

```bash
RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/reset-demo.sh --confirm-wipe <專案 ID>/rent-poc-demo-pg/rentpoc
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
4. 本文件與 `docs/deployment.md` 的「清空 demo 資料」照實際結果更正（2026-12-19 已更正，見「真示範站執行結果」）。

### 恢復網站寫入與排程

腳本中途失敗，或手動操作時，用下列指令恢復。先恢復 `app_rw` 登入（只在資料庫已是完整的舊資料或完整的新版時）：

```bash
# 用管理者身分連線，在 postgres 資料庫執行（app_rw 原本能登入時）
ALTER ROLE app_rw LOGIN;
```

再恢復排程：

```bash
for JOB in drain-inbox drain-outbox scan-timers anchor-audit verify-audit; do
  gcloud scheduler jobs resume "rent-poc-$JOB" --location asia-east1 --project "$PROJECT"
done
```

## Cloud SQL 的管理者身分

真示範站的連線身分 `postgres` 不是 superuser，也沒有 `BYPASSRLS`。2026-12-19 在真示範站唯讀查詢的事實（#860）：

| 項目 | 值 |
|---|---|
| `postgres` 的屬性 | superuser=false、bypassrls=false、createrole=true |
| `postgres` 的角色成員 | `app_owner`、`audit_owner`、`vault_owner`：inherit=false、set=true、admin=false；`cloudsqlsuperuser`：inherit=true |
| 設了 FORCE RLS 的表 | `app_owner` 的 52 張、`audit_owner` 的 5 張；政策是組織脈絡、案件關係與當事人脈絡，沒有一條放行管理者 |

結果：`postgres` 讀不到 `audit` 結構描述（權限被拒），也讀不到 `org` 的列（FORCE RLS 連擁有者都管）。`pg_dump` 與逐表筆數比對都做不到，`control` 結構描述的 `schema_migrations` 也讀不到。要讓它讀得到，只有兩種做法：調整角色或 RLS 設定（Cloud SQL 的管理者沒有權限授予 `BYPASSRLS`；改 `NO FORCE` 要讓 `postgres` 取得擁有者的 `INHERIT`，但它沒有 ADMIN 選項），或不經 RLS 的路。腳本選後者，不動資料庫的任何權限。

preflight 偵測到這個身分（逐表試讀失敗，結束碼 2）且模式是 `cloudsql` 時，備份改走 Cloud SQL 自己的匯出：

1. `gcloud sql backups create`，確認 SUCCESSFUL（整台備份，和原本相同）。
2. 暫時授權這台執行個體的服務帳戶寫入 `EXPORT_BUCKET`（`roles/storage.objectCreator` 與 `roles/storage.legacyBucketReader`，原本就有的不加也不撤），執行 `gcloud sql export sql` 到 `gs://<EXPORT_BUCKET>/reset-860/<備份目錄名稱>.sql`，下載到備份目錄，立刻撤掉授權並用 `get-iam-policy` 核對沒有殘留。授權與撤掉的時間記在備份目錄的 `export-iam.txt`。失敗或中斷時，結束處理也會撤掉。
3. 還原到本機驗證庫（`psql`，單一交易，遇錯就停），比對：資料表清單（原庫目錄對匯出檔）、每表列數（匯出檔對還原後）、物件數（政策、索引、函式、觸發器、檢視表：原庫目錄對還原後）、非擁有者的權限（擁有者與授權者不比，因為匯出檔沒有擁有者）。匯出檔沒有結尾標記（被截斷）就停。
4. 沒帶 `--confirm-wipe` 時，成功就印出「備份已驗證能還原，筆數與物件數相符。」，恢復網站寫入與排程，結束碼 0。
5. 帶 `--confirm-wipe` 時（主控定案，#860）：清空的退路是第 1 步這一輪新建的整台備份（這台執行個體只放示範站資料庫，整台還原就是完整退路，擁有者與 RLS 都在）；匯出檔加 `owners-source.tsv` 是第二份，用來抽查。`wipe` 之前，腳本必須同時確認「這一輪的整台備份是 SUCCESSFUL」與「這一輪的匯出已驗證能還原」，缺任一項就停，資料不動。之後 `migrate`、`seeder`、`seed`、`smoke` 照原流程；清空後管理者讀不到 `control`，所以 migration 筆數改由 `APP_OWNER_URL`（`app_owner`）讀，受限身分清空時 `APP_OWNER_URL` 必填。

限制：

- 原庫的每表列數讀不到，所以列數比對的是「匯出檔的資料完整還原」，不是「匯出檔等於原庫」。匯出檔等於原庫，靠 Cloud SQL 的匯出本身與整台備份。
- 匯出檔沒有擁有者。原庫的擁有者與權限原貌存在備份目錄的 `owners-source.tsv`。
- 受限身分清空時沒有 `pg_dump` 備份，所以 `restore-backup.sh` 不能用：它發現備份目錄沒有 `.dump`、只有整台備份與匯出檔時，會印出整台備份的還原方法並停下。回復一律走下面「回復」的整台備份。
- `EXPORT_BUCKET` 裡的匯出檔不刪（備份的第二份，內含全部資料，包含稽核紀錄）。刪除等使用者說「刪」。`miles-rent-poc-demo-demo-db` 是舊 Litestream 複寫用的 bucket，本來就只有執行期帳戶能讀寫。

## 回復

回復只在 `wipe` 之後失敗，或新版驗收不通過、使用者要求退回時使用。腳本失敗時會印出這一節的內容與備份路徑。

1. 排程維持暫停。
2. 還原邏輯備份。**必須用「清空前那一次」的備份目錄**：失敗提示與備份根目錄的 `WIPE-IN-PROGRESS.txt` 第一行都寫著它。不得重跑 `reset-demo.sh` 另建備份（重跑的備份是清空後的半成品；有 `WIPE-IN-PROGRESS.txt` 時腳本也會擋下）。目標庫不存在（刪庫之後、建庫之前失敗）也能還原，腳本會先建立空庫。這會永久刪除目前的資料庫，必須先得到使用者同意：

   ```bash
   RESET_MODE=cloudsql PROJECT=<專案 ID> scripts/demo-reset/restore-backup.sh \
     --backup-dir ~/rent-poc-backups/demo-reset/<時間> --confirm-wipe <專案 ID>/rent-poc-demo-pg/rentpoc
   ```

   腳本先核對 SHA-256，用和驗證相同的還原函式還原，比對筆數、擁有者與權限、sequence 值與 `pg_restore -l` 項目數，全部相符才恢復 `app_rw` 登入，並撤掉 `WIPE-IN-PROGRESS.txt`。連線端偵測與標記資料庫核對都連 `postgres` 維護庫，不要求目標庫存在。角色屬於整個執行個體，清空資料庫時不會被刪，所以不用重建。
3. **受限身分（Cloud SQL 的 `postgres`）清空後失敗：回復只有這一條**，沒有邏輯備份。`restore-backup.sh` 不能用（見「Cloud SQL 的管理者身分」）。必須用「清空前那一次」的備份目錄，整台備份編號在它的 `cloudsql-backup.txt`。這會覆蓋整個執行個體，使用者同意後才做：

   ```bash
   gcloud sql backups restore <BACKUP_ID> --restore-instance rent-poc-demo-pg --project "$PROJECT"
   ```

   還原後依序做：
   1. 角色屬於整個執行個體，整台還原把 `app_rw` 還原成備份當時的狀態。備份在停止網站寫入之後才做，所以還原後 `app_rw` 是 `NOLOGIN`。看備份目錄的 `app_rw-login-before.txt`：寫 `login` 就用管理者身分執行 `ALTER ROLE app_rw LOGIN`（做法見「恢復網站寫入與排程」）。
   2. 撤掉備份根目錄的 `WIPE-IN-PROGRESS.txt`（確認資料已回來之後），否則腳本擋下重跑。
   3. 抽查：用備份目錄的 `owners-source.tsv`（擁有者與權限原貌）與 `rentpoc.export.sql`（匯出檔，不含擁有者）對照還原後的資料庫；擁有者與權限用 `db-check.mjs fingerprint` 重新取一份比對。
   4. 恢復排程，把 Cloud Run 切回舊版 revision（下一步）。
4. 一般身分的邏輯備份不能用時，用 Cloud SQL 整台備份（腳本不刪它，刪除要等使用者說「刪」）。這會覆蓋整個執行個體，使用者同意後才做：

   ```bash
   gcloud sql backups restore <BACKUP_ID> --restore-instance rent-poc-demo-pg --project "$PROJECT"
   # <BACKUP_ID> 在備份目錄的 cloudsql-backup.txt
   ```

5. 把 Cloud Run 切回舊版 revision（`docs/deployment.md` 的「回滾」），恢復排程。
6. 還原後的資料庫是舊結構。`dev` 的新版不能直接部署到它，必須再走一次這份文件。

## 已知限制：只有在真示範站才驗得到

本機演練驗證了流程、腳本的停止與還原行為、備份的完整性。下列項目本機沒有等價環境：

| 項目 | 為什麼本機驗不到 | 腳本的因應 |
|---|---|---|
| 還原到非超級使用者（Cloud SQL 的 `postgres`） | **只驗證過還原到本機超級使用者，Cloud SQL 非超級使用者還原未驗證。** 還原用 `--role`，不加 `--no-owner`：資料庫有 `app_owner`、`audit_owner`、`vault_owner` 三種擁有者，`--no-owner` 會讓全部物件變成同一個擁有者（本機實測 556 項裡 545 項的擁有者或權限與原庫不同） | `verify-instance` 在清空前，先在同一個執行個體建暫存資料庫還原一次並比對，失敗就不清空。`pg_restore --exit-on-error` 遇到第一個錯誤就停 |
| `app_rw` 能被 `postgres` 停用並結束連線 | Cloud SQL 的 `postgres` 不是超級使用者，`ALTER ROLE` 與 `pg_terminate_backend` 對 `app_rw` 是否有權限沒在 Cloud SQL 實測 | `pause` 階段做完還要確認 `app_rw` 沒有連線，做不到就停，資料不動 |
| 連線端核對 | 標記資料庫的建立與刪除（`gcloud sql databases create/delete`）沒有在真 Cloud SQL 跑過；建立後連線端要馬上看得到，延遲時會誤停（停是安全的方向） | 誤停時回報，不繞過 |
| Cloud SQL 的 `postgres` 讀得到全部資料 | 讀不到（2026-12-19 在真示範站實測，#860）。`postgres` 不是 superuser、沒有 `BYPASSRLS`，所有組織表與稽核表 `FORCE ROW LEVEL SECURITY`。本機演練原本用真的 superuser，所以沒有碰到 | `preflight` 逐表試讀，讀不到且模式是 `cloudsql` 時改走 Cloud SQL 匯出加整台備份（見「Cloud SQL 的管理者身分」）；清空前兩者都要確認。本機演練的 P 情境用同樣屬性的角色涵蓋它 |
| `gcloud sql databases delete` 與 `create` | 本機用 SQL 的 `DROP DATABASE` 取代 | 指令與 `docs/deployment.md` 原有的相同 |
| Cloud Scheduler 暫停與恢復 | 本機沒有排程 | 指令與原文件相同；失敗時印出手動指令 |
| Auth Proxy 的連線穩定度、`db-f1-micro` 的備份耗時 | 本機是容器 | 沒有因應，以真實耗時為準 |
| bucket 的清單與大小 | 本機只有目錄 | `gcloud storage ls -l -r` |
| 新版部署後的登入與畫面 | 本機演練沒有起 Cloud Run | 步驟 5 人工驗收 |

## 真示範站執行結果（2026-12-19）

執行紀錄不進版本控管，位置在操作者的電腦：`/private/tmp/claude-501/s/459387725758/scratchpad/real/`（`backuponly*.log`、`wipe.log`、`wipe2.log`），備份目錄在 `~/rent-poc-backups/demo-reset/`。

| 次序 | 內容 | 結果 |
|---|---|---|
| 1 | 只備份（原腳本） | preflight 停下：`postgres` 讀不到 `audit.anchor_batches`，資料沒動 |
| 2 | 只備份（改走 Cloud SQL 匯出） | 匯出成功，本機驗證時停在 `schema:public` 的權限差一個 Cloud SQL 內建角色（`cloudsqlsuperuser`），資料沒動；已修正 |
| 3 | 只備份（`20261219T-860-backuponly-export2`） | 結束碼 0，「備份已驗證能還原，筆數與物件數相符」：匯出檔 112 張資料表 18712 列，還原後 117 項（含 5 項物件數）相符，461 項非擁有者權限相符 |
| 4 | 只備份（`20261219T-860-backuponly-export3`） | 結束碼 0，同上 |
| 5 | 清空換新版（`20261219T111938Z-wipe`） | 整台備份 SUCCESSFUL 之後，匯出收到 412（授權剛加 8 秒，IAM 還沒傳到），停在 backup 階段，資料沒動，授權已撤、`app_rw` 與排程已恢復；已改成對 412 重試 |
| 6 | 清空換新版（`20261219T115429Z-wipe2`，整台備份編號在其 `cloudsql-backup.txt`） | 結束碼 0，全部階段通過 |

第 6 次各階段秒數：preflight 7、pause 125、backup 126、verify 2、verify-instance 0（受限身分略過）、wipe 4、migrate 6（紀錄 34 筆與檔案數相同，`app_owner` 重跑沒有待執行項目）、seeder 0、seed 394、smoke 3、resume 5。冒煙：12 個組織；`lease` 4、`management` 6、`master_lease` 6、`sublease` 7、`letting_mandate` 6 件案件（單一組織可見）；稽核鏈 12 條，本地驗證 12/12 通過；排程已恢復。沒有設 `SMOKE_BASE_URL`，所以 `/api/health` 要部署後另外確認。

清空後的第一次部署失敗：`migrate.ts` 核對 SHA-256，「已執行的 migration 0001_roles_and_schemas.sql 已被修改」。清空是用還沒併入 `dev` 的分支執行的，當時分支的 0001 是修改過的版本，示範站資料庫的紀錄是那個版本的 SHA-256。已執行的 migration 不得修改，所以這個修改已從 PR 931 移除；紀錄怎麼對回 `dev`，見下一節。

「已知限制」表的項目，第 6 次實測通過的有：`app_rw` 停用並結束連線、連線端核對（標記資料庫）、`gcloud sql databases delete` 與 `create`、排程暫停與恢復。沒有驗證的有：在同一個執行個體還原（受限身分的路徑略過）、Cloud Run 連線池閒置連線關閉所需的等待時間（用預設 120 秒，沒有看到殘留連線）。

尚未做：部署新版與部署後驗收（登入、`/api/health`、畫面）由主控補；`app_rw` 的密碼還沒換（等使用者核准）；bucket 裡的匯出檔與整台備份、備份目錄都保留，等使用者說「刪」。

## 示範站的 migration 紀錄對回 dev

2026-12-19 唯讀查詢（以 `app_owner` 連線，連線設定為唯讀）：`control.schema_migrations` 有 34 筆，`dev` 有 34 個 migration 檔。33 筆與 `dev` 的 SHA-256 相同，只有 `0001_roles_and_schemas.sql` 不同：

| | SHA-256 |
|---|---|
| 示範站的紀錄（清空當時分支的修改版） | `e48ca9cdccc5bc37c5516cc94494906bc99696f32b3ee89bae1bc59aa87d7b07` |
| `dev` 的 0001 | `9d5039d733c2825e04a2948836c6417c5a087fdc9c0e6f4cd1c41ab4f9e1ea38` |

紀錄表 `control.schema_migrations`（欄位 `filename`、`sha256`、`applied_at`）屬於 `app_owner`，沒有觸發器，沒有 RLS，`app_owner` 有 UPDATE。清空只做一次，不得用再清空一次來對齊。

對回的做法是只改這一筆紀錄，不改核對程式，也不跳過核對。0001 修改版與 `dev` 版的差別只在兩段角色授權（已是成員就不再授權），資料庫裡角色與權限的結果相同。需要使用者或協調者同意後，由主控執行：

1. 重新算 `dev` 的 0001 的 SHA-256（換行統一成 LF），確認等於上表；不等於就以重新算的值為準。
2. 用 `app_owner` 連線，在一個交易內執行，結果必須是 `UPDATE 1`，不是 1 就 `ROLLBACK`：

   ```sql
   BEGIN;
   UPDATE control.schema_migrations
      SET sha256 = '9d5039d733c2825e04a2948836c6417c5a087fdc9c0e6f4cd1c41ab4f9e1ea38'
    WHERE filename = '0001_roles_and_schemas.sql'
      AND sha256 = 'e48ca9cdccc5bc37c5516cc94494906bc99696f32b3ee89bae1bc59aa87d7b07';
   COMMIT;
   ```

3. 驗證：`DATABASE_URL=<app_owner 連線> npm run db:migrate` 印出「沒有待執行的 migration」。核對本身沒有被改動或跳過。
4. 反悔：把 `sha256` 改回 `e48ca9cd…`（同一句 UPDATE 對調）。
5. 把執行時間與結果寫進 #860。

## 本機演練結果（2026-12-18，獨立審查後修正版）

演練環境：兩個 `postgres:18` 容器（Docker），資料用 `db:seed` 在本機產生，種子寫檔用本機（`SEED_FILE_STORE=local`），不碰 Cloud Storage。`rehearse-local.sh` 必須經 `scripts/heavy.sh rehearse` 執行（兩個容器加種子，吃記憶體），一次跑完下列情境，最後一行「演練全部完成」。cloudsql 模式用 gcloud 替身（動作落在本機容器），驗證的是腳本的流程，不是 Cloud SQL 本身。

| 情境 | 結果 |
|---|---|
| A 舊結構被新執行器拒絕 | 通過，資料不變 |
| C 沒有 `--confirm-wipe` | 備份與驗證通過（筆數、物件數、擁有者與權限、sequence 值、`pg_restore -l` 項目數 2253 全部相符），資料庫沒動，`app_rw` 登入已恢復 |
| D 確認字串打錯 | 拒絕，資料庫沒動 |
| E 完整清空換新版 | 全部階段通過 |
| F 種子失敗 | 停下並印出還原方法；清空後失敗時 `app_rw` 維持不能登入；`restore-backup.sh` 還原後全部比對相符，`app_rw` 恢復登入 |
| G 忘了設 `RESET_MODE` | `reset-demo.sh` 與 `restore-backup.sh` 都在連線之前停下；在 worktree 內沒設 `BACKUP_ROOT` 也停下 |
| H 連線指向與目標不符 | 模式 cloudsql 連到一般 PostgreSQL、模式 sql 連到 Cloud SQL（用 `cloudsqlsuperuser` 角色假扮）、舊的確認字串：全部停下，資料庫沒動 |
| K 備份目錄保護 | 指到非空的舊備份目錄、repo 內的 `--backup-dir`、repo 內的 `BACKUP_ROOT` 都停下，舊備份的檔案雜湊沒變 |
| L 刪庫指令失敗（資料庫還在） | 提示不說「已清空」，`app_rw` 與排程自動恢復（暫停 5、恢復 5），沒有留下 `WIPE-IN-PROGRESS.txt`，筆數不變 |
| M 刪庫之後、建庫之前失敗 | 提示印出清空前那一次的備份目錄；標記擋下重跑；`restore-backup.sh` 在目標庫不存在時一鍵還原成功，標記撤掉，筆數與清空前相同 |
| N sql 模式手動刪庫後還原 | 目標庫不存在時一鍵還原成功，全部比對相符 |
| O 目標不符 | sql 備份還原到另一個資料庫、sql 備份還原到 cloudsql 目標、cloudsql 備份還原到 sql 目標，三種都在連線之前被擋 |
| I1、I2 seeder 階段失敗與 Ctrl-C | 兩種情況 `demo_seeder` 都被收回登入，`app_rw` 維持停止；用備份還原後筆數相符。`demo_seeder` 建立腳本用 `dev` 上真的 `create-demo-seeder.mjs` |
| J cloudsql 模式（gcloud 替身） | gcloud 資料庫清單與連線端不同時停下；整台備份取回編號並確認 `SUCCESSFUL`；同一執行個體的暫存資料庫還原比對通過並刪除；完整清空換新版通過，排程暫停與恢復各 5 次 |

演練當下 `dev` 的種子還不完整：轉租案件沒有建出來。所以演練把冒煙的要求縮小成四種業務。真示範站不縮小，五種業務都必須有案件，否則 `smoke` 階段失敗。
