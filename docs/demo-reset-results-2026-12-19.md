# 示範站清空換新版：真站執行結果（2026-12-19，#860）

操作步驟在 `docs/demo-reset-runbook.md`。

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

清空後的第一次部署失敗：`migrate.ts` 核對 SHA-256，「已執行的 migration 0001_roles_and_schemas.sql 已被修改」。清空是用還沒併入 `dev` 的分支執行的，當時分支的 0001 是修改過的版本，示範站資料庫的紀錄是那個版本的 SHA-256。已執行的 migration 不得修改，所以這個修改已從 PR 931 移除；紀錄怎麼對回 `dev`，見 `docs/demo-reset-runbook.md` 的「示範站的 migration 紀錄對回 dev」。

「已知限制」表的項目，第 6 次實測通過的有：`app_rw` 停用並結束連線、連線端核對（標記資料庫）、`gcloud sql databases delete` 與 `create`、排程暫停與恢復。沒有驗證的有：在同一個執行個體還原（受限身分的路徑略過）、Cloud Run 連線池閒置連線關閉所需的等待時間（用預設 120 秒，沒有看到殘留連線）。

## 部署後的實際結果（2026-12-20，主控執行）

| 項目 | 結果 |
|---|---|
| 0001 紀錄對回 dev | 2026-12-20 00:05 左右，主控照 runbook 的「示範站的 migration 紀錄對回 dev」，以 `app_owner` 在單一交易內更正，結果 `UPDATE 1`，已 COMMIT。使用者在開發機核准這一步 |
| 部署 | 重跑 workflow run 50485298292 的失敗工作，deploy 成功；Cloud Run revision `rent-poc-demo-00098-kmt` 接全部流量，映像 `6936e67d8` |
| 健康檢查 | `/api/health` 回 200；首頁回 401（Basic Auth，帳密由使用者保管，主控不讀） |
| 排程 | 5 個 job 都是 ENABLED；手動觸發 `verify-audit`，服務回 200（2026-12-19T16:08:21Z） |
| 檔案儲存區 | signed bucket 25 個物件（約 100.6 MiB，種子 2026-12-19 寫入），general bucket 88 個物件。已簽 PDF 存在 Cloud Storage，重啟不會遺失 |
| `app_rw` 密碼 | 已換：`database-url` 版本 2 啟用，版本 1 停用沒有刪除；部署讀 latest，已帶上版本 2（#860 有留言） |

還沒驗證：用瀏覽器登入看畫面、五種業務的頁面、已簽 PDF 從網站下載、租屋頁的地圖。這幾項要通過 Basic Auth，由使用者驗收。

bucket 裡的匯出檔與整台備份、備份目錄都保留，等使用者說「刪」。
