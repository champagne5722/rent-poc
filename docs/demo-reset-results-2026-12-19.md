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

尚未做：部署新版與部署後驗收（登入、`/api/health`、畫面）由主控補；`app_rw` 的密碼還沒換（等使用者核准）；bucket 裡的匯出檔與整台備份、備份目錄都保留，等使用者說「刪」。
