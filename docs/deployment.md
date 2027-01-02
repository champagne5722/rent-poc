# demo 環境部署

demo 環境跑在 GCP Cloud Run（asia-east1），服務名稱 `rent-poc-demo`，資料庫是 Cloud SQL for PostgreSQL。決策見 [ADR-0011](adr/0011-cloud-run-with-litestream-for-demo.md)（Cloud Run 部分）與 [ADR-0012](adr/0012-postgresql-rls-organization-isolation.md)（資料庫部分），評估見 [hosting-evaluation.md](research/hosting-evaluation.md)。

**警告：** 不得在 demo 環境輸入真實個資。Basic Auth 強度低，寄信 adapter 是 `log`，demo 沒有真實寄信服務。

## 分支模型

| 分支 | 用途 | 觸發 |
|---|---|---|
| `dev` | 開發主幹。所有功能分支從這裡開，PR 合併到這裡 | push 與 PR 只跑 `check` 與 `image`，不部署。自動更新打開時，push 的檢查通過後更新 `demo` |
| `demo` | demo 環境的部署來源 | push 或在 `demo` 手動啟動 `ci-deploy` 才跑 `deploy` |
| `main` | 留給未來的正式環境 | 不觸發任何事 |

- 更新 `demo` 有兩種方式，由 repo 變數 `AUTO_DEPLOY_DEMO` 決定，預設關閉：
  - 關閉時：主控在功能做到一個斷點時，把 `dev` 快轉推到 `demo`，並回報使用者。子對話不推 `demo`。
  - 打開時：`dev` 的檢查通過後，`auto-deploy-demo` 自動快轉 `demo`、部署並驗收，沒有人需要手動推。見「自動更新示範站」。
- `demo` 只接受 `dev` 的快轉。不在 `demo` 上直接提交。
- Workload Identity 的條件只接受 `refs/heads/demo`。其他分支即使改了 workflow，也拿不到 GCP 權限。

## 切換到 Cloud SQL

用 wizard 帶著每一步。在 repo 根目錄的終端機執行：

```bash
deploy/cloudsql-cutover-wizard.sh
```

wizard 有 16 個階段，設定值存在 `.env.deploy`（不進版控，不含機密）。中斷後能重跑，已建立的資源會略過。

| 階段 | 內容 |
|---|---|
| 1 | 須知與工具（gcloud、gh、cloud-sql-proxy） |
| 2 | 切換前檢查清單 |
| 3 | 啟用 API、授權、Workload Identity 條件改成 `demo` |
| 4 | 建立 Cloud SQL 執行個體。這一步開始計費，每月約 US$9.81，必須逐字輸入確認 |
| 5 | 確認 PostgreSQL 主版本與 CI 相同 |
| 6 | 產生資料庫密碼，存進 Secret Manager |
| 7 | 建立角色，執行 migration |
| 8 | 建立檔案用的 Cloud Storage bucket |
| 9 | 輸入五個示範帳號的 email |
| 10 | 執行示範資料種子 |
| 11 | 驗證角色、連線池隔離與 `max_connections` |
| 12 | 寫入 GitHub repo variables |
| 13 | 請主控推 `demo`，等部署結束 |
| 14 | 建立 Cloud Scheduler 的 6 個 job |
| 15 | 冒煙測試與驗收 |
| 16 | 記錄與回滾說明 |

wizard 不建立 `dev` 與 `demo` 分支，也不推 `demo`。階段 13 會停下來，等主控推。wizard 的命令第一次在真實環境執行是 MIL-92，寫成之前只用 `bash -n` 與替身工具空跑檢查過。

### 切換前檢查清單

demo 得先切換，條件是不放真實個資。開放給真實使用者或 pilot 之前，下列項目必須全部完成。

| 項目 | demo 切換 | pilot 前 |
|---|---|---|
| `PRACTICE_REGISTRY`（MIL-113） | 沒設時一律讀真實登錄。審核台沒有資料時，包租與居間合約送不出去 | 登錄資料齊全。不得設 `PRACTICE_REGISTRY=seed` |
| PostgreSQL 版本 | 18，與 CI 相同。wizard 階段 5 檢查 | 同左 |
| `/demo/mail`（MIL-120） | 沒有真實個資時可先接受 | 收掉或限營運者 |
| `AUDIT_ANCHOR_PROVIDER` 與兩個稽核排程（MIL-88） | workflow 寫入 `freetsa`，排程在階段 14 建立 | 換 TWCA 或中華電信 |
| 個資揭露矩陣測試（MIL-165） | 沒有真實個資時可先接受 | 必須通過 |
| 簽章人員只從自家指派居間（MIL-200） | 可先接受 | 必須完成 |

## CI/CD

`.github/workflows/ci-deploy.yml` 的 job：`plan`、`static`、`test (N/12)`、`test-related`、`usability`、`slop`、`check`、`image`、`deploy`、`acceptance`，另有只在沿用時出現的 `reuse`。`plan` 先決定這次要跑哪些工作（見下一節）。`check` 是彙整工作，上游是 `static`、`test`、`test-related`、`usability` 與 `slop`：

| Job | 觸發時機 | 內容 |
|---|---|---|
| `plan` | 每次 | 前置判斷。輸出 `static`、`test`、`related`、`usability`、`slop`、`image`、`reuse`，步驟摘要寫出類別、各工作的決定與理由。程式在 `scripts/ci/plan.mjs` |
| `static` | 依 `plan`：draft 的 PR 與沿用時略過，其餘都跑。推 `dev` 補跑畫面的部分時也跑 | `tsc` 與 ESLint，只跑一次 |
| `test (N/12)` | 依 `plan`：後台程式的 PR（只改畫面的除外）、base 不是 dev 的 PR、沒有依據的 push 與手動重跑才跑 | vitest 分 12 片平行跑，每片有自己的 PostgreSQL 18（含真實 PostgreSQL 的測試），輸出一份 JSON 報告 |
| `test-related` | 依 `plan`：只改畫面、base 是 `dev` 的 PR，與推 `dev` 補跑畫面的部分（見「依風險分級」） | vitest 只跑和改動有關的測試，加上所有會讀原始檔的守門測試。也有 PostgreSQL 18 |
| `usability` | 依 `plan`：後台程式的 PR 與推 `dev` 補跑時量受影響的畫面。沒有依據的 push，與沒有全站通過紀錄的 push `demo`，量全站 | 正式建置加瀏覽器，量可用性基準與設計系統的版型（#792、#1130） |
| `slop` | 後台程式的 PR（含只改畫面）、推 `dev` 補跑畫面的部分與沒有依據的 push 才跑 | impeccable detect 的 slop 類 31 條，和 `scripts/ci/impeccable-slop-baseline.json` 比對，新增違規失敗（#800）。不需要 npm 套件，說明見 `docs/agents/usability.md` |
| `check` | 每次 | 彙整。`plan` 決定略過的工作視為通過。決定要跑的工作都成功才成功。有跑 `test` 時，`scripts/ci/check-pg-tests-ran.mjs` 合併 12 份報告後也要通過。名稱固定，`deploy` 與 `gh pr checks` 都用它 |
| `image` | 依 `plan` 的 `image` 輸出。只有 PR 會略過（draft、只改文件、base 是 dev 且只改工作習慣環境）。push `dev`、push `demo`、手動與 `plan` 失敗時一律跑 | 建置映像，執行 `deploy/smoke-test.sh` |
| `deploy` | push `demo`、手動（選 `demo` 分支）。`check` 與 `image` 通過，且已設定 `GCP_PROJECT_ID` | 推送映像，用 `app_owner` 跑 migration，部署 Cloud Run，檢查 `/api/health` |
| `acceptance` | `deploy` 成功之後 | 部署後驗收（#1009，見「部署後驗收」）。失敗時 workflow 失敗，不回滾 |

如果沒有設定 `GCP_PROJECT_ID`，`deploy` 會略過，`demo` 不會失敗。

### 自動更新示範站（#1245）

`.github/workflows/auto-deploy-demo.yml` 在 `dev` 的 `ci-deploy` 每次跑完時觸發。程式在 `scripts/ci/auto-deploy-demo.mjs`。

**開關：** repo 變數 `AUTO_DEPLOY_DEMO`，預設沒有設定，也就是關閉。只有值是 `true` 才執行。關閉時三個工作都略過，`demo` 不變，合併後的行為和沒有這個 workflow 時相同。

**警告：** 打開開關等於開始對示範站持續部署。打開之前必須先有使用者本人的同意，並把同意的訊息 id 與原文記錄在 #1245。沒有這筆記錄時不得打開。截至 2026-12-21，還沒有取得使用者本人的同意。

觸發方式 `workflow_run` 只在 workflow 檔位於預設分支時有效（[GitHub 文件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)）。目前的預設分支是 `dev`。改預設分支時，自動更新會停止。

打開的步驟：

1. 確認 #1245 有使用者本人同意的訊息 id 與原文。
2. 確認 `demo` 沒有 `dev` 沒有的 commit。下面的指令必須印出 `0`：

   ```bash
   gh api repos/{owner}/{repo}/compare/demo...dev --jq .behind_by
   ```

3. 確認 `demo` 沒有擋下 GitHub Actions 推送的分支規則（2026-12-21 查過，`demo` 沒有分支保護）。
4. 打開：

   ```bash
   gh variable set AUTO_DEPLOY_DEMO --body true
   ```

打開的當下不會部署。下一次合併到 `dev` 而且檢查跑完時，第一次更新。第一次會把 `demo` 落後的合併一次帶上去，看著它跑完。

關閉：

```bash
gh variable set AUTO_DEPLOY_DEMO --body false
```

關閉後不再開始新的更新。已經在跑的那一次會跑完；要立刻停，在 Actions 頁籤取消 `auto-deploy-demo` 與 `demo` 上的 `ci-deploy`。

流程：

| 工作 | 做什麼 | 權限與理由 |
|---|---|---|
| `promote` | 從新到舊看 `dev` 的 push 執行，挑出最新而且通過的版本：執行的結論、`check` 與 `image` 都成功，而且真的跑過測試或有沿用的依據。`demo` 能快轉到它才推送 | `contents: write` 推 `demo`，`actions: read` 查檢查結果 |
| `deploy` | 在 `demo` 啟動 `ci-deploy`，等檢查、部署與部署後驗收全部跑完 | `actions: write` 啟動並查結果，`contents: read` 取出程式 |
| `report` | 前兩個工作有問題時才執行。開票，或在已開的票留言，附執行紀錄的連結 | `issues: write` 開票與留言，`contents: read` 取出程式 |

- 內建 token 只有這些權限，沒有新增 GitHub secret 或長期金鑰。這個 workflow 不登入 GCP，部署仍由 `demo` 分支上的 `ci-deploy` 用 Workload Identity 執行。
- 只快轉。`demo` 已是同一版或更新時不推送。`demo` 有 `dev` 沒有的 commit 時停下並開票，不強制推送。
- 一次只更新一個版本。更新期間又有合併時，等這一次驗收完，再部署當時最新而且通過的版本，中間的版本不單獨部署。
- 最新的合併檢查失敗時，部署前一個通過的版本。
- 不回滾，不動資料，不補示範資料。補資料照「補示範資料」手動觸發。
- 失敗之後不會自己停下來，下一次合併會再部署。要停就關閉開關。
- 票用固定的句子、版本與連結，不含錯誤原文。同一種問題同時最多一張開著的票，關閉後再發生會開新的票。
- 手動推 `demo` 或手動啟動 `ci-deploy` 仍然可以做，但它們失敗時不會開票。

推送含 workflow 改動的版本：內建 token 沒有修改 workflow 檔的權限。GitHub 文件寫明，同一個檔（路徑與內容都相同）已在同一個 repo 的另一個分支時，沒有這個權限也能推送，但那段文字寫的是 OAuth 的 `workflow` 範圍，沒有寫明內建 token 是否相同（[OAuth 範圍](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)）。這一點還沒有實測。GitHub 拒絕時，`demo` 不變，並開一張「GitHub 拒絕內建 token 推送含 workflow 改動的版本」的票。這時由主控用自己的登入身分快轉推送，推送會觸發 `ci-deploy`：

```bash
git fetch origin && git push origin <票上寫的版本>:refs/heads/demo
```

不得為了這件事新增個人存取金鑰。

### 依改動類別略過測試與映像（#713、#714）

`plan` 把改到的檔分成三類。一個 PR 的類別取所有路徑中最高的一類，順序是後台程式、工作習慣環境、文件。

| 類別 | 內容 |
|---|---|
| 後台程式 | 會改變後台行為、vitest 結果或映像內容的檔。工作習慣環境與文件的規則都沒登記的路徑一律算後台程式，所以新增目錄時忘了登記只會多跑，不會漏跑 |
| 工作習慣環境 | `.claude/`、`scripts/hooks/`、`scripts/ci/` 的 `pr-review` 相關檔與 `review-deps/`、`docs/agents/`、根目錄的 `AGENTS.md`、`CLAUDE.md`、`.mcp.json`、`.diagram-design`，以及 `skill-flow-check.yml`、`pr-review.yml`、`.github/pr-review-prompt.md`。它們的測試是 `npm run test:scripts`，由 `skill-flow` workflow 的 `skill-flow-tests` 負責 |
| 文件 | `docs/`（`docs/agents/` 與條款原文除外）、後台程式目錄以外的 Markdown、`reports/`、`assets/`、`.out-of-scope/`、`.gitbook.yaml` |

PR 的決定：

| 情況 | static | test | image |
|---|---|---|---|
| draft | 略過 | 略過 | 略過 |
| 後台程式（含混合） | 跑 | 跑（只改畫面時改跑 `test-related`） | 跑 |
| 工作習慣環境，base 是 `dev` | 跑 | 略過 | 略過 |
| 工作習慣環境，base 不是 `dev` | 跑 | 跑 | 跑 |
| 文件 | 跑 | 略過 | 略過 |

- base 不是 `dev` 時，`skill-flow-tests` 不會執行，所以工作習慣環境的 PR 照常跑全部。
- push `dev`、push `demo` 與手動重跑：`image` 一律跑。`static` 與 `test` 找得到依據就沿用（依據是 tree 相同而且 `check` 成功的 commit，見 `plan.mjs`）。
- PR 的 head 落後 `dev` 時，PR 的 run 測的合併結果和 head 的 tree 不同（#1360）。所以 PR 的 run 標題（`run-name`，`ci-deploy.yml` 最上面）開頭寫它測的合併 commit：`[merge:<40 碼小寫十六進位>] <PR 標題>`，只有 `pull_request` 事件這樣寫，其他事件的 `run-name` 是空字串，GitHub 用預設標題（推 `dev` 是 commit 訊息，手動重跑是 workflow 名稱）。推 `dev` 時 `plan` 多查一個依據：合併 commit 的第二個 parent（PR 的 head）的 `pull_request` run，讀標題裡的合併 commit，同時成立才沿用：
  - 那次 run 來自本 repo（fork 不算），事件是 `pull_request`，標題開頭符合上面的格式（解析只看開頭，PR 標題在前綴之後，不參與解析）。
  - 合併 commit 讀得到，它的 parents 含這次的第二個 parent，它的 tree 和這次的 tree 完全相同。`dev` 在 PR 檢查之後又前進、tree 不同時，跑全部。
  - 那次 run 照 `judgeRunJobs` 算得上依據（`check` 成功，而且真的跑過測試或本身是沿用）。draft、只改文件的 run 不算。
  只改畫面的判斷（`isUiRun`）用同一個比法，另外要求測過的合併 commit 的第一個 parent 等於這次的第一個 parent：它只跑 `test-related`，範圍來自 `git diff HEAD^1 HEAD`，第一個 parent 不同時跑過的測試不同，這時補跑畫面的部分。推 `demo` 的全站畫面紀錄量整份內容，用同一個比法，不加第一個 parent 的條件。查不到、格式不符或 API 失敗時跑全部，`judgeRunJobs`、`isUiRun`、必要檢查與測試項目都不放寬。標題改版前的舊 run 沒有這個標題，不會被沿用。
- push `dev` 找不到上述依據時，`plan` 取這個 commit 的第一個 parent，用 GitHub 的比較 API 列出兩者之間改的檔。全部是工作習慣環境或文件，而且第一個 parent 有依據，就沿用。只改畫面的條件見「依風險分級」。檔案清單被截斷（300 個檔）、查詢失敗或含其他後台程式時，跑全部。
- 判斷失敗時一律跑全部，`image` 也是 `true`。
- `deploy` 的條件不變：`check` 與 `image` 都必須是 success。

### 依風險分級（#1239）

目的是縮短等待，高風險改動的檢查不減少。規則在 `scripts/ci/plan.mjs`（`isUiPath`）與 `scripts/ci/affected.mjs`，這裡只寫結果。

| 改動 | 業務規則測試 | 畫面 |
|---|---|---|
| 只改畫面（正面清單，base 是 `dev`） | `test-related`：和改動有關的測試，加上會讀原始檔的守門測試 | 受影響的畫面 |
| 其他後台程式：合約、金額、資料、法規、伺服器端、沒登記的路徑 | `test`：全部 | 受影響的畫面 |
| push `dev` | 沿用 PR 的結果。沒有依據時跑全部 | 沿用。沒有依據時量全站 |
| push `demo` | 同上 | 相同內容沒有全站通過的紀錄時量全站，失敗不部署 |

- 受影響的畫面從匯入關係算出。改到 API、設定、migration、量測工具或算不出來的檔時，量全站。改動不影響任何有量測的畫面時，`usability` 不啟動瀏覽器，直接成功。
- 只改畫面的 PR 併入 `dev` 時，沿用的條件有兩個：合併前的 `dev` 有依據，而且相同內容的 PR 結果通過。缺第二個時，push `dev` 補跑畫面的部分。只改畫面的結果自己不算依據。
- 正面清單新增目錄時改 `plan.mjs` 的 `UI_PATHS`。`plan.test.mjs` 會擋下含寫入請求、資料庫或伺服器動作的檔。
- push `dev` 不量全站：跨頁的影響在 push `demo` 部署前擋下。要找出是哪一次合併造成的，看那段期間的合併。
- 同一個 PR 推了新的 commit 時，舊的執行會取消，不佔同時執行的名額。
- push `dev` 仍然重建映像，不沿用 PR 建好的：GitHub 的建置快取依分支隔離，PR 建的快取 `dev` 與 `demo` 讀不到。`dev` 不建，部署時的建置與之後每個 PR 的建置就沒有新的快取可用，反而變慢。這個工作不擋 `check`，下一個合併與推 `demo` 都不必等它。

### 測試分片（MIL-228）

分片前，`check` 一個工作要 22.7 分鐘（2026-11-12 量測，上限 30 分鐘）。分成 8 片後約 5 到 6 分鐘（2 次量測：4.9 與 5.8 分鐘）。2026-12-21 最慢的一片到 11.9 分鐘，照下面的規則加到 12 片（#1239）。

- `test` 工作用 matrix 加 vitest 的 `--shard=N/12`。vitest 依檔案路徑分片，每片的檔案數相同，執行時間不同。
- 12 片各自輸出 `vitest-report-N.json`，上傳成 artifact。`check` 下載全部報告，交給 `scripts/ci/check-pg-tests-ran.mjs` 合併檢查。
- 檢查腳本的 `--expect-reports 12` 確認剛好有 12 份報告。少一份代表某一片沒有跑完，`check` 失敗。
- 改片數時，必須同時改三個地方：matrix 的 `shard` 清單、matrix 的 `total`、`check` 工作的 `--expect-reports`。
- 每一片的 `timeout-minutes` 是 20。

什麼時候要加片數：

1. 看最慢的一片。在 Actions 的 run 頁面，比較 12 個 `test (N/12)` 工作的時間。
2. 最慢的一片超過 8 分鐘，就把片數加 4，也就是改成 16 片。先看最慢的測試檔：同時執行的上限是 20 個工作，片數太多時排隊會抵銷縮短的時間。
3. 單一測試檔自己就超過 4 分鐘時，加片數沒有用。把那個檔案拆成兩個。
4. `static`（型別檢查與 ESLint）超過 5 分鐘時，它會變成瓶頸。分片幫不上它。

每一個工作都要重跑 `npm ci`（約 1 分鐘），所以片數越多，總工作分鐘數越多。這個 repo 是公開的，Actions 分鐘數不計費。同時執行的工作數有上限（免費方案 20 個）。一次完整的 CI 用 17 個工作（`plan`、`static`、12 片、`usability`、`slop`、`image`），所以同時有兩個以上的 PR 在跑時，後面的工作會排隊。只改畫面的 PR 用 6 個。

PR 的自動審查在另一個檔 `.github/workflows/pr-review.yml`，不屬於上表的 job，也不是必要檢查。審查只在加標籤 `ready-to-merge` 時執行；沒審時檢查清單的 `ai-review` 顯示略過，合併前另由檢查點閘門 S2-10 要求有審查紀錄（#1364）。金鑰名稱、停用方式與額度用完後的行為見 [`docs/agents/pr-review.md`](agents/pr-review.md)。

### 映像冒煙測試

`deploy/smoke-test.sh <映像>` 在宿主機起一個 PostgreSQL 18 容器，依序檢查：

1. 管理者執行 migration，再用 `app_owner` 重跑，必須沒有待執行的項目。
2. 建立種子角色 `demo_seeder`，用它連跑兩次 `npm run db:seed`，第二次不得建立資料。
3. 啟動映像（live 模式、假金鑰）：`/api/health` 回 200、Basic Auth、webhook 驗簽。
4. 重啟映像（mock 模式）：用種子屋主登入，建立物件、建立合約、補欄位、送簽、mock 簽署到完成、下載已簽文件，每一步檢查 response body。
5. 再換一個新實例：session 與上一輪建立的物件仍在 PostgreSQL。

本機執行需要 Docker、Node.js 與 `npm ci` 過的 `node_modules`：

```bash
docker build -t rent-poc:smoke .
deploy/smoke-test.sh rent-poc:smoke
```

### migration 的執行

- 只在 `deploy` 工作跑，在部署新 revision 之前。連線身分是 `app_owner`，經 Cloud SQL Auth Proxy。
- 連線字串在 Secret Manager 的 `migrate-database-url`。只有部署用 service account 讀得到。Cloud Run 的環境變數不含這組憑證。
- 沒有新的 migration 時什麼都不做，所以重新部署與手動重跑都安全。
- migration 先於流量切換，舊 revision 在這段時間仍在服務。新 migration 必須讓舊版本能繼續運作：先加欄位、後移除，不得在同一次部署做破壞性的改動。
- migration 只往前，沒有 down。
- `db/migrations/` 是一份基準結構（ADR-0111）：依領域分檔，加上獨立的段碼資料檔。套過 2026-12-17 以前舊檔的資料庫不能直接套用：執行器找不到已記錄的舊檔名，會在套用任何檔之前停下，資料不變。要更新只能重建資料庫，步驟見「清空 demo 資料」，做之前必須先得到使用者同意。

### 案件成員的姓名（0611）

組織替案件成員填的姓名改存在主辦組織自己的表（`org.case_member_names`，只有主辦組織自己開的交易讀得到），當事人的名稱一律是 email 的 @ 前段。這一節寫部署時要知道的事。

只有示範站，不支援前一版程式配新的資料庫：migration 套用後就切換流量，切換期間不處理案件。

部署前已送簽的點交證明：

- 前一版送簽時，承租人那一位簽署人的姓名取自不分組織的當事人名稱，有可能是別的組織填的。
- migration 不改任何已送簽或已簽的證明、簽署人與檔案，只在部署紀錄印一行：已送簽幾筆，其中承租人姓名可能不是主辦組織自己填的有幾筆。判準是簽署人的 email 與姓名在同一件案件的合約乙方欄位找不到相同的一組，所以上線前更正過 email 的也會算進來，寧可多算。印出來的只有筆數，沒有姓名、email 與編號。
- 第二個數字不是 0 時，部署後由主辦組織在案件頁核對那幾份證明。還沒簽完的得作廢重送；已經簽完的不改檔，要更正時重新產生一份。
- 包租案件（出租人把房子租給包租業者的那一段）的證明不計入。
- 這兩個數字只用來找出要人工核對的範圍，不能證明每一份都正確，0 筆也不代表所有歷史檔案都沒有問題：
  - 不計入：送簽後已經失效（撤回、作廢、逾期）的證明。簽署人當時也收到過檔案。
  - 可能少算：別的組織先填的姓名剛好和合約上的相同。
  - 可能多算：主辦組織在簽約之後合法更正過姓名或 email。
- 已經送出、簽完的文件收不回來：資料列能逐筆還原，不代表已揭露的姓名能還原。部署前後各自發出的證明要分開看。

既有資料：

- 判準只有一條：當事人的名稱不是 email 的 @ 前段，而且不是代辦帳號（`registry.proxy_owners` 沒有他），就當成查不出來源。這些名稱搬到 `control.party_unverified_names`，當事人的名稱改回 email 的 @ 前段。不推定是哪個組織填的，也不寫進任何成員列。
- 既有的成員列一列都不改。既有承租人與出租人（含代管的屋主）的姓名在讀取時取自同一件案件主辦組織自己的合約欄位，上線前更正過 email 的也找得回來；既有共同承租人顯示「未填姓名」，由主辦組織在案件成員區重新填。
- 共同承租人還沒有姓名時會卡住的地方，與走到補填的路：
  - 點交證明送簽：送簽前檢查擋下，原因附「到案件成員填寫姓名」的連結。
  - 收款帳戶持有人的選單：沒有姓名的人不在選單，選單下方列出要去補填的案件與連結。已經登錄的帳戶照常使用，持有人顯示「未填姓名」，補填之後跟著顯示。
  - 附件二的收件人清單：照常交付，姓名欄顯示空白。
  - 已結案或已放棄的案件不能改成員，目前沒有補填的入口（另案處理）。
- 部署後要看的數字（由有權限的人連進資料庫查，不寫進公開的紀錄）：進行中的案件裡沒有姓名的共同承租人人數（就是送簽與選單會被擋下的人數）；有合約姓名卻顯示未填的承租人人數，預期是 0，不是 0 時先停止使用點交送簽並回報。
- 既有的收款帳戶：從選單挑的持有人，姓名是當時從當事人名稱抄進帳戶的，可能是別的組織先填的，而且和目前的姓名相同也不能證明是自己填的。所以持有人是當事人的帳戶一律不再存姓名，改成讀取時問主辦組織自己的資料：
  - 原來的持有人姓名與帳戶名稱搬到 `control.payment_account_unverified_names`，網站的連線讀不到。自動補的現金帳戶名稱（「姓名 現金收取」）一起換成目前的姓名，沒有姓名時是「現金收取」。
  - 帳戶編號、持有人是誰、銀行代碼、末四碼、停用時間、鎖定與分錄都不動。持有人是「其他」的帳戶是自己打的，整筆不動。
  - 自己組織的人當持有人時，顯示的姓名變成帳號名稱，和持有人選單相同。
  - 銀行帳戶的名稱是使用者自己打的自由文字，不改；裡面若寫了舊的姓名，由主辦組織自己改名稱。
  - 這一段執行時暫停帳戶的修改守門（`payment_account_before_update`），同一個交易內開回。
  - 部署後核對：`control.payment_account_unverified_names` 的筆數等於部署紀錄印的筆數；`org.payment_accounts` 裡有當事人卻有 `holder_name` 的是 0 筆（資料庫的限制也擋）。
  - 還原：持有人姓名不得寫回帳戶。要還原某個現金帳戶的名稱時，由 `app_owner` 把 `account_name` 的那一筆寫回 `org.payment_accounts.name`，或由主辦組織在畫面上改名稱。
- 部署紀錄只印搬了幾筆。部署後用 `app_owner` 核對：`control.party_unverified_names` 的筆數等於部署紀錄印的筆數；`control.parties` 裡名稱不是 email 的 @ 前段的，只剩代辦帳號。
- 還原：只有確認某一筆名稱是本人自己設定的，才由 `app_owner` 把 `control.party_unverified_names` 的那一筆寫回 `control.parties.display_name`。目前的程式沒有讓本人設定名稱的功能，所以正常情況沒有要還原的。整批還原等於回到修正前，不得做。
- `control.party_unverified_names` 與 `control.payment_account_unverified_names` 是個資，沒有程式讀它們。刪除是永久刪除資料，必須等使用者說刪才刪。

還沒做到的：

- 組織讀得到的回應仍帶當事人編號，只有成員新增與更正換成案件內的成員編號。其餘由 #1818 處理。當事人編號是跨組織共用的，拿得到編號就對得出同一個人；「有當事人列」和「有登入帳號」是兩件事，前者在被組織用 email 加成成員時就有。新建的當事人編號不帶建立時間，舊的編號仍看得出建立時間。
- 案件換手之後，接手的組織讀不到前一手填的姓名，目前也沒有替成員填姓名的入口。
- 結案後補填姓名。
- 本人設定自己帳號名稱的功能還沒有。

## 環境變數與 secrets

Cloud Run 的環境變數：

| 名稱 | 來源 | 用途 |
|---|---|---|
| `APP_ORIGIN` | workflow 組出 | 簽署完成導回網址的 origin |
| `DEMO_BASIC_AUTH_USER` | workflow 寫死 `demo` | Basic Auth 帳號 |
| `DEMO_BASIC_AUTH_PASSWORD` | Secret Manager `demo-basic-auth-password` | Basic Auth 密碼 |
| `DEMO_VERIFY_AUTH_USER` | workflow 寫死 `verify` | 第二組 Basic Auth（驗證用）的帳號 |
| `DEMO_VERIFY_AUTH_PASSWORD` | Secret Manager `demo-verify-auth-password` | 第二組 Basic Auth 的密碼。沒有設定時，第二組不存在，行為與只有第一組相同 |
| `DATABASE_URL` | Secret Manager `database-url` | `app_rw` 的連線字串，主機是 Unix socket `/cloudsql/<專案>:asia-east1:<執行個體>`。必須是 `app_rw`，不得是 `app_owner` |
| `PG_POOL_MAX` | workflow 寫死 `5` | 每個實例的連線池上限。見「連線數」 |
| `DOTTEDSIGN_CLIENT_ID` | Secret Manager `dottedsign-client-id` | 點點簽 demo Application。只在 `DOTTEDSIGN_ENABLED=true` 時掛載 |
| `DOTTEDSIGN_CLIENT_SECRET` | Secret Manager `dottedsign-client-secret` | 同上 |
| `DOTTEDSIGN_VERIFY_SIGNERS` | 目前 workflow 不注入，正式環境上線前手動設定 | 設為 `1` 時，簽署人驗證設定（下一列 `SIGNER_VERIFICATION`）的驗證方式才會送給點點簽。未設定時不送。sandbox 停用驗證，帶了會回 400428，所以 demo 必須維持未設定。正式環境的驗證尚未實測（前置驗證，見 `docs/dottedsign-integration.md`）。這個變數同時是「正式環境」的判定：設為 `1` 時，執業人員登錄一律用真實 adapter（MIL-113），不接受 `PRACTICE_REGISTRY=seed`：兩者並用時，要求執業人員簽章的合約（包租、承租人是包租業者、居間）一律無法送簽（ADR-0021）。設為 `1` 時，綁定未經法務審閱範本的合約也一律無法送簽（MIL-73、P0-10 AC5）。現有的租賃範本 v2 是未審閱，所以上線前要先完成範本審閱（MIL-48）並把範本登錄的 `legalReviewed` 改為 `true`，否則正式環境任何合約都送不出去 |
| `SIGNER_VERIFICATION` | 不注入，預設空清單 | 簽署人驗證設定（ADR-0098）。值是驗證方式的清單，用逗號分隔，元素是 `email` 或 `sms`。沒設或空字串代表不驗證。同意書與四種合約的線上簽署共用這一份設定。寫錯（不認得的值或重複）時伺服器啟動失敗，不會退回不驗證。設定含 `sms` 時，會送驗證的服務商要求每位簽署人有手機號碼，缺了送簽失敗。「會送驗證」是點點簽且 `DOTTEDSIGN_VERIFY_SIGNERS=1`，或 mock。示範站接點點簽 sandbox 時必須是空清單。**前置驗證完成之前，電子簽署的部署設定必須保持關閉**：不得在正式環境設成 `sms` 或 `email`。預設值由 #540 切成 `sms` |
| `PRACTICE_REGISTRY` | 不注入 | 執業人員登錄的來源（MIL-113）。未設定時讀真實登錄資料。設為 `seed` 改用假資料，只給本機或 mock 示範，正式環境不得設定。說明見 `src/lib/practice-registry/README.md` |
| `NEW_DRAFT_TEMPLATE_VERSIONS` | 不注入 | 開發與測試環境用來指定還沒開放給新草稿的範本版本（#1492），例如 `lease:7`。部署環境的 `NODE_ENV` 是 `production`，而且有 `K_SERVICE`，設定了也無效。說明見 `src/lib/contracts/unopened-template.ts` |
| `FILE_STORE` | workflow 寫死 `gcs` | `gcs` 時文件存進 Cloud Storage。未設定時存實例的本機磁碟（`data/files/`），換實例就會遺失 |
| `GCS_BUCKET_SIGNED` | workflow 組出 `<專案 ID>-files-signed` | 已簽 PDF 與 Audit Trail File 的 bucket。`FILE_STORE=gcs` 時必須設定 |
| `GCS_BUCKET_GENERAL` | workflow 組出 `<專案 ID>-files-general` | 其他檔案的 bucket，例如謄本上傳、帳單匯入。`FILE_STORE=gcs` 時必須設定 |
| `K_SERVICE` | Cloud Run 自動注入 | `src/proxy.ts` 用來判斷是否必須要求密碼 |
| `AUTH_SECRET` | Secret Manager `auth-secret` | 登入驗證碼雜湊用的 HMAC 金鑰（MIL-103）。正式環境沒設定時，登入功能拒絕啟動，驗證碼寄不出去也驗不了。換金鑰會讓尚未使用的驗證碼全部失效，已建立的 session 不受影響 |
| `SEED_OWNER_EMAIL` | workflow 不注入，需要時手動設定 | 預設組織（既有資料所在的屋主組織）的 `admin`。這個 email 的帳號必須先明確建立：設定後執行 `npm run db:seed-owner`（`DATABASE_URL` 用 `app_rw`），它建立帳號並加入預設組織，能重複執行。這個帳號必須在登入關閉自動建帳號之前就存在，目前登入第一次通過驗證碼時仍會建帳號並補成員資格，但帳號已存在後才設這個變數，不會補成員資格（admin 移除成員的結果也因此不會被蓋回來）。沒設定時沒有人能進入既有資料 |
| `PLATFORM_OPERATOR_EMAILS` | repo variable | 平台營運者的 email。workflow 的 `env_vars` 以逗號分隔，所以這個 variable 只放一個 email（多個時手動用 `gcloud run services update --update-env-vars "^;^…"`）。第一次通過驗證碼時建帳號並加入平台組織，同樣必須在帳號第一次登入前設定。沒有自助註冊 |
| `MAILER_ADAPTER` | workflow 寫死 `log` | 寄信 adapter。目前只有 `log`：驗證碼寫進 server log，並顯示在 `/demo/otp`（Basic Auth 之後，不需登入）。正式環境（`NODE_ENV=production`）沒設定時拒絕寄信，且 `/demo/otp` 回 404，避免忘了設定就把驗證碼公開。真實寄信服務在 pilot 前由使用者選定，選定前不得放真實個資。通知 email 另有 `/demo/mail`（Mock 模式才存在，需要登入）：它列出所有組織的信，含登入驗證碼，**上線前必須收掉或加權限** |
| `SMS_CHANNEL_ENABLED` | 不注入。非正式環境預設 `true`，正式環境（`NODE_ENV=production`）預設 `false` | 簡訊通道是否啟用（#534）。值只能是 `true` 或 `false`，寫錯時傳簡訊會丟例外，不會默默當成啟用。停用時，傳簡訊回「失敗」加原因碼「通道停用」。目前只有記錄用 adapter：簡訊內容放在伺服器記憶體，不寫資料庫與日誌，重啟後消失，並顯示在 `/demo/sms`（Basic Auth 之後，不需登入）。通道停用時 `/demo/sms` 回 404。示範站要走完整流程時，必須明確設成 `true`，且只能放測試資料與假號碼。真實簡訊服務商還沒選定，選定前正式環境必須保持停用 |
| `JOBS_OIDC_AUDIENCE` | workflow 寫入 `APP_ORIGIN` | 內部 job route 驗證 OIDC token 的 `aud`，值是服務網址。見「內部 job 與 Cloud Scheduler」 |
| `JOBS_OIDC_SERVICE_ACCOUNT` | workflow 組出 `rent-poc-scheduler@<專案 ID>.iam.gserviceaccount.com`。 Cloud Scheduler 的 service account email。token 的 `email` 必須等於它 |
| `AUDIT_ANCHOR_PROVIDER` | workflow 寫死 `freetsa` | 稽核鏈錨定用的服務。demo 設 `freetsa`。正式環境（`NODE_ENV=production`）沒有設定時，`anchor-audit` 與 `verify-audit` 回 500。設成 `mock` 也會被拒絕。見「稽核鏈錨定與每日驗證」 |

登入（MIL-103）與 Basic Auth 並存：先過 Basic Auth，再用 email 驗證碼登入。`/demo/otp` 只在 `log` adapter 下存在。信件清單存在各實例自己的記憶體，所以多於一個實例時，驗證碼可能出現在另一個實例的 `/demo/otp`。demo 流量低，通常只有一個實例。找不到驗證碼時重新整理幾次，或重寄。這是已知限制，真實寄信服務選定後消失。

GitHub repo variables：

| 名稱 | 內容 |
|---|---|
| `AUTO_DEPLOY_DEMO` | `true` 時自動更新示範站。沒有設定或其他值都是關閉。打開前的條件見「自動更新示範站」 |
| `GCP_PROJECT_ID` | GCP 專案 ID |
| `GCP_PROJECT_NUMBER` | GCP 專案編號 |
| `WIF_PROVIDER` | Workload Identity provider 的完整名稱 |
| `DEPLOY_SA` | 部署用 service account |
| `RUNTIME_SA` | Cloud Run 執行用 service account |
| `BACKFILL_WIF_PROVIDER` | 補示範資料專用的 Workload Identity provider 完整名稱。由設定腳本寫入，見「補示範資料的權限設定」 |
| `BACKFILL_SA_ID` | 補示範資料專用 service account 的數字編號，不是 email（email 含專案 ID，repo 變數不會被 Actions 遮蔽）。同上 |
| `CLOUDSQL_INSTANCE` | Cloud SQL 的連線名稱，格式 `<專案 ID>:asia-east1:rent-poc-demo-pg` |
| `PLATFORM_OPERATOR_EMAILS` | 平台營運者的 email（單一個） |
| `DOTTEDSIGN_ENABLED` | `true` 時掛載點點簽 secrets，否則是 mock 模式 |

repo 只剩 `ANTHROPIC_API_KEY` 一個 GitHub secret（供 PR 審查用，與部署無關）。舊的 `DEMO_VERIFY_AUTH_PASSWORD` 已在 2026-12-20 刪除（#1020、#1147；使用者說「刪」，刪除前確認沒有任何 workflow 引用），驗證用密碼只存在 Secret Manager。Secret Manager 的名稱：

| 名稱 | 內容 | 誰讀得到 |
|---|---|---|
| `database-url` | `app_rw` 的連線字串（Unix socket） | 執行用 service account |
| `migrate-database-url` | `app_owner` 的連線字串（經 Auth Proxy，`127.0.0.1:5432`） | 部署用 service account |
| `auth-secret` | 登入驗證碼雜湊的金鑰 | 執行用 service account |
| `cloudsql-postgres-password` | `postgres` 管理者密碼。用途有三個：break-glass、清空資料，以及補示範資料的設定腳本 `scripts/demo-backfill/setup-access.mjs`（查核與安裝種子登入的開關函式，不帶參數與 `--verify` 也會讀） | 只有操作者本人。設定腳本用操作者自己的 `gcloud` 登入讀它，workflow 與 service account 都讀不到 |
| `demo-basic-auth-password` | Basic Auth 密碼（使用者保管的那一組） | 執行用 service account |
| `demo-verify-auth-password` | 第二組 Basic Auth 密碼（驗證用，#1009）。隨機產生，使用者不需要知道 | 執行用 service account 與部署用 service account（讀）；部署用 service account 另可新增版本（#1020） |
| `dottedsign-client-id`、`dottedsign-client-secret` | 點點簽 demo Application | 執行用 service account 與補示範資料專用的 service account |
| `demo-backfill-project-id` | 專案 ID。放在這裡是為了讓 `demo-backfill` 的公開執行紀錄自動遮蔽它 | 補示範資料專用的 service account |

## 資料庫

Cloud SQL for PostgreSQL 18，Enterprise 版，`db-f1-micro`，SSD 10 GiB，單區，公開 IP，每日自動備份。執行個體名稱 `rent-poc-demo-pg`，資料庫 `rentpoc`。每月約 US$9.81。shared core 機型沒有 SLA，demo 接受，pilot 前升規格。

- 應用程式用 `app_rw`，migration 用 `app_owner`，兩個角色都沒有 `BYPASSRLS`。第一個 migration（`0001_roles_and_schemas.sql`）建立角色，必須由 `postgres` 執行，由 wizard 階段 7 處理。
- 公開 IP 沒有授權網路。連線只走 Cloud SQL Auth Proxy 與 Cloud Run 的 Unix socket。

### 連到 Cloud SQL

1. 啟動 Auth Proxy：

   ```bash
   cloud-sql-proxy --gcloud-auth --port 54320 "$PROJECT:asia-east1:rent-poc-demo-pg"
   ```

2. 另開終端機，取得 `app_owner` 的連線字串，把 port 換成 54320，再用它查資料：

   ```bash
   gcloud secrets versions access latest --secret migrate-database-url --project "$PROJECT"
   ```

3. 用完關掉 Auth Proxy。

### 連線數

`max_connections` 必須大於 Cloud Run 的 `max-instances` 乘以 `PG_POOL_MAX`，並保留餘裕給管理連線與 Cloud Scheduler 的 job。目前 `max-instances` 是 3，`PG_POOL_MAX` 是 5，乘積 15。wizard 階段 11 查 `max_connections` 並檢查這個條件。提高任一個數字前先重查。

## 示範資料

`npm run db:seed` 建立示範資料（#856，規格 `docs/research/rebuild-845/mock-data-spec-2026-12-17.md`）。能重複執行，成功時以 0 結束。

連線身分必須是 `demo_seeder`，不是 `app_rw`。示範資料有過去的案件、簽署、點交、修繕與帳務，時間要寫在過去；資料庫只對這個角色收過去的時間，而且每一筆帶入時間的寫入都記在稽核鏈（動作 `demo_seed.write`，ADR-0115）。`demo_seeder` 的權限等同 `app_rw`，RLS 照常生效。

角色由建置步驟建立，migration 不建，正式環境的部署不得執行：

```bash
ADMIN_DATABASE_URL=postgres://postgres:<密碼>@127.0.0.1:5432/rentpoc DEMO_SEEDER_PASSWORD=<隨機密碼> node scripts/db/create-demo-seeder.mjs
DATABASE_URL=postgres://demo_seeder:<隨機密碼>@127.0.0.1:5432/rentpoc npm run db:seed
```

示範站的切換 wizard（`deploy/cloudsql-cutover-wizard.sh`）與映像冒煙測試（`deploy/smoke-test.sh`）都先建角色再跑種子。wizard 的密碼只存在那次執行的記憶體，種子跑完把角色改成不能登入。

資料的內容（27 個可登入帳號、11 個示範組織、不動產、動產、申請、各狀態的案件、合約、刊登、點交、修繕、帳務與資產健康度的訊號）以規格為準。帳號的 email 都是保留網域 `example.com`，登入驗證碼顯示在 `/demo/otp`。

部署時用環境變數指定自己的登入帳號，各自加入一個示範組織當管理員，真實的 email 不進 repo：

| 環境變數 | 加入的組織 |
|---|---|
| `DEMO_SEED_OWNER_EMAIL` | 屋主「林小姐」 |
| `DEMO_SEED_MANAGER_EMAIL` | 代管業者「安家租賃管理股份有限公司」 |
| `DEMO_SEED_MASTER_LESSOR_EMAIL` | 包租業者「好室包租股份有限公司」 |

- 平台營運者由 `PLATFORM_OPERATOR_EMAILS` 決定（Cloud Run 的環境變數）。種子另建四個 example.com 的營運端帳號（審核部、客服部、資訊部）。
- 種子不建承租人帳號。承租人不登入（ADR-0100）已定、還沒做（#1630）：現在的程式仍讓承租人用合約上的 email 登入。
- 日期以執行日平移：任何一天執行，都有已逾期與將到期的資料。
- 兩次執行的結果相同：第二次只印「已存在」。
- 正式的寫入路徑做不到的項目不會被繞過，執行結束時列出項目與原因。
- 沒設 `FILE_STORE=gcs` 時，種子把謄本、證書、刊登照片與已簽 PDF 寫在本機磁碟，示範站讀不到。在示範站跑種子時，必須設定 `FILE_STORE=gcs`、`GCS_BUCKET_GENERAL`、`GCS_BUCKET_SIGNED` 與 Cloud Storage 的存取憑證。切換 wizard 已帶這三個變數。沒有應用程式預設憑證時，wizard 請你登入（`gcloud auth application-default login`）。
- 種子在簽署完成時把已簽 PDF 存進 `GCS_BUCKET_SIGNED`（#934）。網站下載時從那裡讀，所以示範站重新啟動後照樣下載得到。模擬簽署服務商送簽時收到的 PDF 只留在種子執行期間的記憶體，不寫進本機檔案。

### 在 demo 上走租賃（代管）的骨幹

每一步的畫面文字、系統擋下的情況與選單位置，見[操作手冊](manual/README.md)。這一節只列骨幹的順序。

前提：種子已執行，業者的業別與專任管理人員都已核對。驗證碼在 `/demo/otp`。

需要五個帳號：

| 角色 | 帳號 | 用途 |
|---|---|---|
| 屋主 | `DEMO_SEED_OWNER_EMAIL` | 簽委託管理合約與租賃合約，簽點交證明 |
| 代管業者管理員 | `DEMO_SEED_MANAGER_EMAIL` | 接受申請、建立案件、送簽 |
| 專任管理人員 | `a.pm1@example.com`（種子建立的固定帳號，驗證碼在 `/demo/otp`） | 簽委託管理合約與點交證明的執業人員席位 |
| 承租人 | 沒有種子帳號：建合約時填一個你能收驗證碼的位址 | 簽租賃合約 |
| 平台營運者 | `DEMO_SEED_OPERATOR_EMAIL` | 只在核對時用。種子已核對完，骨幹不需要 |

簽署方式：

- Mock 模式：畫面沒有模擬簽署按鈕（#982），簽署區與正式環境相同。要推進簽署狀態，用 API：合約打 `POST /api/mock/advance`（body 是 `{ contract_id, event }`），附件二與不動產說明書打 `POST /api/cases/[id]/documents/[documentId]/advance`（body 是 `{ event }`）。不需要信箱。
- 點點簽沙盒模式：沙盒不寄邀請信。業者在合約詳情頁按「取得簽署連結」，把連結轉交簽署人。簽署人不需要登入平台。示範帳號的 `example.com` 沒有信箱，不影響這個做法。

步驟：

1. 代管業者管理員登入，開啟 `/requests`，按「產生申請連結」。申請的種類選「委託管理申請」，再按「產生申請連結」，複製連結。
2. 屋主開啟連結，按「登入並繼續」登入。勾選租賃單位，同意「申請送出者資料告知」，按「送出申請」。
3. 代管業者管理員開啟 `/requests`，按該列的「查看」。按「接受」，選專任管理人員，再按「接受申請」。
4. 代管業者管理員按「擬定委託管理合約」，進入合約編輯頁。填欄位，勾選委託範圍。
5. 屋主開啟 `/owner`，在區塊「委託管理」找到該列，按「查看案件」。在卡片「委託人資料」填戶籍地址、通訊地址與聯絡電話，按「儲存」。沒填時，送簽回 400 `mandator_contact_required`。
6. 代管業者管理員在確認頁記錄交付日，再送簽委託管理合約。簽署序列是屋主、專任管理人員、代管業者。三人各簽一次。
7. 全員簽完後，委託管理案件變成「生效中」，申請變成「已完成」。
8. 代管業者管理員開啟屋主的物件頁，在「案件」卡片按「建立租賃案件」，進精靈。在確認頁記錄交付日後送簽。簽署序列是承租人、屋主。兩人各簽一次。
9. 簽完後，租賃案件變成「生效中」。
10. 代管業者管理員開啟案件頁 `/cases/<案件 ID>`，在「入住點交」區段建立並送出入住點交。
11. 承租人登入（過渡做法，已定改用信裡的連結，ADR-0100、#1630），開啟 `/tenant/cases/<案件 ID>`，在「點交」分頁按「確認入住點交紀錄」。
12. 代管業者管理員在「退租點交」區段按「發起退租」，建立並送出退租點交。
13. 承租人在「點交」分頁按「確認退租點交紀錄」。
14. 代管業者管理員產出點交證明，選專任管理人員並送簽。簽署序列是承租人、屋主、專任管理人員。三人各簽一次。
15. 簽完後，案件進「結算中」。代管業者管理員在「系統外結算」填結算日與備註，按「記錄並結案」。案件變成「已結案」。

要等的日數：

- 審閱期：不用等。業者在精靈的確認頁填交付日，能填過去的日期（實際交付的那一天）。交付日之後滿三日（交付日不算）才能線上送簽。示範時填 4 日以前的日期，送簽按鈕就能按。
- 催告：承租人沒有確認退租點交時，出租方才能走催告。催告的所定期限必須晚於今天，期限當天不算屆至。所以最快要等 2 個日曆日，才能標記視為完成。
- 申請的期限：申請連結 7 日內要開啟，送出後 7 日內要接受，接受後 30 日內要送出合約。逾期的申請變成 `expired`。

另一條短路徑，示範委託結束：

1. 代管業者管理員在 `/cases` 的委託管理案件頁，或屋主在 `/owner` 的「委託管理」區塊按「查看案件」，在案件頁按「終止委託」。
2. 代管業者管理員在租賃案件頁按「結束此案件」。

## 文件儲存（FileStore）

已簽 PDF、Audit Trail File 與其他上傳檔案存在 Cloud Storage。程式碼在 `src/lib/file-store/`，設計見 [ADR-0012](adr/0012-postgresql-rls-organization-isolation.md)。

兩個 bucket 對應兩種用途：

| 用途 | bucket 環境變數 | 放什麼 |
|---|---|---|
| `signed-document` | `GCS_BUCKET_SIGNED` | 已簽 PDF、Audit Trail File |
| `general` | `GCS_BUCKET_GENERAL` | 謄本上傳、帳單匯入等其他檔案 |

物件 key 格式是 `org/<org_id>/<area>/<檔名>`。文件表只存 key 與 SHA-256，不存路徑。

**警告：** 不得建立 service account 金鑰檔，也不得把金鑰放進 repo、映像或環境變數。Cloud Run 用執行身分（`RUNTIME_SA`）取得權限。

### 設定步驟（wizard 階段 8 已自動執行）

以下是手動做法，只在 wizard 失敗時參考。`$PROJECT` 是 GCP 專案 ID，`$RUNTIME_SA` 是 Cloud Run 的執行用 service account。bucket 名稱要全域唯一，下例用專案 ID 當前綴。

1. 建立兩個 bucket：

   ```bash
   for name in signed general; do
     gcloud storage buckets create "gs://$PROJECT-files-$name" \
       --project "$PROJECT" --location asia-east1 \
       --uniform-bucket-level-access --public-access-prevention
   done
   ```

2. 已簽文件的 bucket 開啟版本控制，誤覆蓋時救得回來：

   ```bash
   gcloud storage buckets update "gs://$PROJECT-files-signed" --versioning
   ```

3. 只在這兩個 bucket 上授權執行身分。不得授權在專案層級：

   ```bash
   for name in signed general; do
     gcloud storage buckets add-iam-policy-binding "gs://$PROJECT-files-$name" \
       --member "serviceAccount:$RUNTIME_SA" --role roles/storage.objectUser --condition=None
   done
   ```

   `roles/storage.objectUser` 可讀、寫、列出物件，不能改 bucket 設定。

4. 環境變數 `FILE_STORE`、`GCS_BUCKET_SIGNED`、`GCS_BUCKET_GENERAL` 由部署 workflow 寫入，不用手動設定。

5. 驗證（任一步失敗就停下來查）：

   1. mock 模式送簽一份合約，模擬簽署到完成。
   2. 開合約頁，下載已簽 PDF，確認能開。
   3. 執行 `gcloud storage ls "gs://$PROJECT-files-signed/org/**"`，確認有 `org/<org_id>/sign-tasks/…` 的物件。
   4. 重新部署一個 revision，再下載同一份 PDF，確認不需要向服務商補抓。

### 本機開發

不設 `FILE_STORE` 時，檔案存在 `data/files/<用途>/`。不需要 Google 帳號。

### 後續可加

- 已簽文件的 bucket 加保留期鎖（retention policy）。鎖定後無法縮短，上線前要先決定年限。

## 日常操作

指令內的 `$PROJECT` 是 GCP 專案 ID。

### demo 當天避免冷啟動

1. demo 開始前，讓實例保持開機：

   ```bash
   gcloud run services update rent-poc-demo --region asia-east1 --project "$PROJECT" --min=1
   ```

2. demo 結束後，改回去：

   ```bash
   gcloud run services update rent-poc-demo --region asia-east1 --project "$PROJECT" --min=default
   ```

`--min` 是 service 層級的設定，不會部署新 revision。

**注意：** 保持開機每天約 US$1.73。忘記改回去時，每月約 US$48。

### 量測冷啟動秒數

實例閒置 15 分鐘後會關閉。閒置超過 15 分鐘後執行：

```bash
curl -s -o /dev/null -w '%{time_total}s\n' "https://rent-poc-demo-<專案編號>.asia-east1.run.app/api/health"
```

### 回滾

1. 列出 revision：

   ```bash
   gcloud run revisions list --service rent-poc-demo --region asia-east1 --project "$PROJECT"
   ```

2. 把流量切到目標 revision：

   ```bash
   gcloud run services update-traffic rent-poc-demo --region asia-east1 --project "$PROJECT" --to-revisions REVISION=100
   ```

3. 問題修好後，把流量切回最新版。如果沒有做這一步，之後的部署都拿不到流量：

   ```bash
   gcloud run services update-traffic rent-poc-demo --region asia-east1 --project "$PROJECT" --to-latest
   ```

回滾不會回復資料，也不會回復 migration。舊 revision 必須能在新 schema 上運作，所以 migration 一律先加後移除。

需要回復資料時，從 Cloud SQL 的自動備份還原：

```bash
gcloud sql backups list --instance rent-poc-demo-pg --project "$PROJECT"
gcloud sql backups restore BACKUP_ID --restore-instance rent-poc-demo-pg --project "$PROJECT"
```

**警告：** 還原會覆蓋執行個體上的全部資料，備份之後寫入的資料會消失。還原前先通知使用者。

切換到 Cloud SQL 當天若冒煙失敗，回滾做法是把流量切回切換前的 revision（它仍在 Litestream 版本上），並在 `dev` revert 這次合併，避免下一次部署又換版。切換後寫入 Cloud SQL 的資料不會回到 SQLite。

### 換 Basic Auth 密碼

1. 產生新密碼，存入 Secret Manager，並顯示在畫面上：

   ```bash
   NEW_PASSWORD=$(openssl rand -base64 18); printf '%s' "$NEW_PASSWORD" | gcloud secrets versions add demo-basic-auth-password --data-file=- --project "$PROJECT"; echo "$NEW_PASSWORD"
   ```

2. 把新密碼存到你的密碼管理工具。
3. 重新部署，讓新實例讀到新密碼：

   ```bash
   gh workflow run ci-deploy.yml --ref demo
   ```

### 部署後驗收（#1009）

網站的第一層保護（Basic Auth，ADR-0011）接受兩組帳密，任一組通過就放行。兩組各有用途：

| | 使用者保管的那組 | 驗證用的那組 |
|---|---|---|
| 帳號 | `demo` | `verify` |
| 密碼存放 | Secret Manager `demo-basic-auth-password` | 只在 Secret Manager `demo-verify-auth-password`（#1020 起不再有 GitHub secret） |
| 誰用 | 使用者與示範對象 | CI 的 `acceptance` 工作（`demo-acceptance.yml`）與示範站走查（`demo-walkthrough.yml`，#1278），都用 Workload Identity Federation 登入後讀 `:latest` |

- 驗證用的密碼由程式隨機產生，不寫進 repo、issue、PR 與任何紀錄。沒有人需要看到它。
- `acceptance` 在 `deploy` 成功之後執行 `scripts/ci/demo-acceptance.mjs`：以 a.admin、haoju.admin、lin 三個示範帳號登入（驗證碼從 `/demo/otp` 取），檢查 a.admin 的案件列表與一件案件詳情、haoju.admin 的不動產詳情與刊登區、屋主 lin 的物件列表（#1091：必須看得到自己名下的示範物件，並能開啟一件物件的詳情）、前台 `/rent/search` 的地圖載入完成。
- 登入後的落點（#1547，ADR-0121 決議 4）：七個驗收帳號各一列「<帳號> 登入後的落點」，寫出登入後停留的頁（只有路徑，不印查詢字串與驗證碼）。登入離開登入頁後，等路徑連續兩次相同才記下。業者（a.admin、驗收專用代管業者）與屋主組織（haoju.admin、lin、驗收專用屋主組織、驗收專用委託人）必須停在案件列表，平台營運者必須停在簡單落點頁，而且頁面上有目前身分與「登出」。不符判失敗，訊息寫「落點不符：預期 /cases，實際 /home」；讀滿次數路徑仍在變，或這次沒有登入成功，同樣判失敗並寫出原因。預期的頁執行時從 `src/lib/orgs/onboarding-rules.ts` 的 `CASE_LIST_PATH` 與 `SIMPLE_HOME_PATH` 讀，不另抄；「哪種身分用哪一個」寫在 `scripts/ci/demo-acceptance-landing.mjs`，`src/lib/orgs/demo-acceptance-landing.test.ts` 對照 `landingPathFor` 與 `landingPath`，規則改了而驗收沒跟著改時先失敗。落點失敗不影響其他項目：其他項目的前置條件仍是「登入」。
- 結果寫在 workflow 的步驟摘要，每一項列通過或失敗與原因。有任何一項失敗時 workflow 失敗，摘要列出失敗項目。不回滾部署：要不要回滾由人看摘要決定（做法見「回滾」）。
- 點點簽沙盒項目（#1026）：`acceptance` 另外檢查示範站連到點點簽沙盒。`/api/meta` 的 `mock` 必須是 `false`（repo variable `DOTTEDSIGN_ENABLED` 是 `true`）；從三個帳號各找簽署中的合約，`GET /api/contracts/<id>/sign-link` 必須回 200 且連結是點點簽的網址（證明種子送簽時任務真的建在沙盒），`POST /api/contracts/<id>/resend` 必須回 200 並帶 `resent_to`；回 429 或沙盒寄不出信的 `mail_failed` 時記為略過並寫明原因（#1104），403、`stage_not_found` 等其他錯誤仍判失敗。這一項只呼叫示範站自己的 API，CI 不需要點點簽金鑰，也不改任何合約。
- 簽完到生效（#1059）：兩項。第二項最多等 30 分鐘（#1126，原本 4 分鐘；任務 848 的點點簽自己的狀態停在 `waiting` 超過 18 分鐘），定時輪詢，逾時才判失敗，摘要寫出實際等了幾秒；`demo-acceptance.yml` 的工作逾時因此是 50 分鐘。網站收不到完成通知時，由 `reconcile-signing` 補償（見「內部 job 與 Cloud Scheduler」與 `docs/dottedsign-integration.md`）。「簽署連結讀得到任務編號」只解析「簽署連結與重寄」那一項取得的連結（不呼叫點點簽）。連結一取得就保留，重寄略過（429 或沙盒寄不出信的 `mail_failed`）或失敗都不丟掉，這兩項照常執行（#1104）；它沒通過時下一項不執行，不會送簽、不會用掉驗收合約。「點點簽沙盒：簽完到合約生效」以驗收專用組織（`chou@example.com`，一般屋主，示範帳號看不到，營運端看得到）的管理員登入，先接著簽簽署中的合約，沒有才從種子備好、審閱期已滿的待送簽合約取一份：在合約頁按送簽、以簽署連結在點點簽沙盒完成每位簽署人的簽署（Quick Sign）、等網站收到完成通知，合約必須已完成、案件必須生效中。每次驗收用掉一份；待送簽的合約用完，或驗收帳號還不存在（示範站還沒補驗收組織），都判失敗（#1188），訊息寫出補法，不略過。**驗收組織要靠補示範資料或清空重建才有**：示範站不想清空時，執行 `demo-backfill`（見「補示範資料」）；補完之前這一項判失敗。合約剩下不到下限時會自動補，不用人記得（#1340，見下面的「驗收資料不會用完」）：補示範資料看「還剩幾份可以送簽」，補到 `src/lib/demo-seed/mock-data/seed/acceptance.ts` 的 `ACCEPTANCE_CONTRACT_COUNT`（目前 20）份為止，補的是後面的新租賃單位與新合約，已用掉的不動。簽署連結不印出，CI 不需要點點簽金鑰。做法、官方依據與假設見 `docs/dottedsign-integration.md` 的「簽完到合約生效」。
- 租期中與結束的每一步（#1045、#1772）：「簽完到合約生效」之後接下面各項，經畫面操作，案件就是那一項剛生效的驗收案件（驗收專用組織，租賃自管，不是示範代號的案件，也不碰使用者自己建立的資料）。金額依種子合約的租金與押金計算，不寫死：
  - 下載已簽 PDF：屋主在合約頁看到已完成，按下載，下載到的檔必須是 PDF。
  - 生效後自動建立押金與應收：案件是生效中；帳務頁的應收期別必須按單一曆月切分、首尾相接蓋滿租期、整月的期別等於月租、不足月的首末期照日數比例核對、全部未入帳；押金約定金額必須等於合約押金、累計已收 0。
  - 入住點交：「點交與修繕」頁籤建立入住點交、填點交日期與電表、瓦斯表度數、送出，記錄承租人的現場確認；點交列表的入住點交必須是已確認。
  - 承租人自己報修：承租人登入（過渡做法，已定改用信裡的報修連結，#1627、#1630，還沒做）自己的案件頁（`/tenant`）送出「冷氣不冷、主臥」，屋主從站內通知進案件，看到已報修並按開始處理。承租人送出當下看得到「已送出報修」另列一項（#1777 曾讓這一項失敗）。
  - 報修處理：屋主代承租人登錄電話報修（報修人是那位承租人），開始處理後完成；缺費用或付款方必須送不出去，費用 0 可以；完成後沒有退回或修改的按鈕。
  - 收租登錄：驗收組織沒有可用的收款帳戶時，先用 API 備一個現金收取的帳戶（只備一次）；登錄押金，必須顯示已收足且租金期別仍是未入帳；入帳日填未來日期必須被擋下；租金分兩筆登錄，逐次讀回哪幾期沒收足。
  - 退租取消後再發起：固定走「提前終止」（同一次驗收只有一件案件）。終止日填在租期外必須被擋下；發起、存退租點交草稿、取消退租後回到生效中、草稿保留；再發起一次。
  - 取消終止日之後的應收：送出退租點交並記錄現場確認（案件進結算中），取消終止日之後的應收期別；終止日之後才開始的期別已取消，保留期別的狀態與金額不變。
  - 超收記預收租金：登錄超過剩下應收的金額，各期收足、多的顯示為預收租金。
  - 退租到結案：在「結算」頁籤填結清日期與備註後結案，讀回紀錄；案件狀態必須是已結案。
  - 這次沒涵蓋或只驗一部分的例子（共 8 個：做好了、這次沒驗 3 個；產品還沒做 5 個。驗收摘要另印這兩個數量，全部通過不代表下面例子都做得到）：
    - 做好了、這次沒驗（3 個）：
      - `F05-C04 E03`（承租人按「沒簽過」，合約變拒簽不生效）：做好了、這次沒驗 — 後端（`POST /api/paper-confirm/[code]/decline`）與紙本確認頁已做好，這次沒從畫面走（還沒開票；#1774 僅涵蓋 `F05-C03` 紙本確認，未涵蓋拒簽）。
      - `F06-C04 E04`（押金登錄超過約定金額被擋下）：做好了、這次沒驗 — 產品已擋下，這次沒從畫面驗（#1746；程式已於 PR #1802 併入，見 `docs/decisions/register.json` I25）。
      - `F06-C03 E02`（提前終止後取消之後的應收，帳只算一次）：做好了、這次沒驗（只驗一部分）— 預收釋出已做好（#1784），這次只驗未入帳期別取消與保留期別金額狀態不變，尚未從畫面驗預繳租金後提前終止釋出預收租金。
    - 產品還沒做（5 個）：
      - `F06-C04 E03`（過了寬限期才把這一期標成逾期）：產品還沒做 — 逾期判定與寬限天數尚未實作（#223；國定假日寬限順延見 #1795，見 `docs/decisions/register.json` I27、I40）。
      - `F06-C04 E06`（逾期時屋主能記催告，紀錄不能改）：產品還沒做 — 欠租催告紀錄尚未實作（#223，見 `docs/decisions/register.json` I27、I28）。
      - `F06-C05 E04`（點交送出後取消退租要每個人同意）：產品還沒做 — 點交送出後目前仍允許出租方自行取消（#1602，見 `docs/decisions/register.json` S03、I30）。
      - `F06-C03 E03`（提早搬走時租金與押金結清算得對）：產品還沒做 — 押金與當月租金結清算式與畫面尚未實作（#1769，見 `docs/decisions/register.json` I22、I23、I42）。
      - `F06-C03 E04`（沒先通知就任意終止最多賠一個月）：產品還沒做 — 依約任意終止通知不足一個月與賠償上限提醒尚未併入（以 #1603 為主，結清計算另見 #1769，見 `docs/decisions/register.json` S26、I31）。
  - 每次驗收用掉一份驗收合約（與「簽完到生效」同一份），所以重跑不衝突；前一項失敗（合約用完、驗收帳號還沒建立）時，這些項目跟著判失敗，不算通過。合約用完時自動補（見「驗收資料不會用完」），下一次部署後驗收就有合約。入住點交沒有通過時，退租的各項不執行（同樣算失敗）。
  - 畫面用字寫死在 `scripts/ci/demo-acceptance-lifecycle.mjs` 的 `UI`，`demo-acceptance-lifecycle.test.mjs` 對照 `src/` 的原始檔：畫面改字時測試先失敗，同步改 `UI`。
  - 委託終止與屋主推進修繕（#1188）：兩項用種子備好的驗收專用組織（`src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts`），經畫面操作，讀回結果；步驟在 `scripts/ci/demo-acceptance-mandate.mjs`，畫面用字同樣有對照測試。組織是一家代管業者（管理員 `xu.manager@example.com`）與一位委託人（屋主，`su@example.com`），一般的名字，示範帳號看不到，也不碰示範代號的案件與使用者自己建立的資料。
    - 委託終止：業者管理員開自己名下生效中的委託管理案件，在概況按「終止委託」、填原因、確認；案件狀態讀回必須是 `terminated`。終止不能復原，每次驗收用掉一件，種子預設備 30 件。
    - 屋主推進修繕：業者名下一件已終止委託之下的代管租賃案件，有 30 筆「已報修」的修繕。委託已經無效，業者不能代為處理，由屋主處理（修繕是委託管理合約的固定項目，正式路徑做不出「委託範圍不含修繕」，所以用「委託已經無效」這一種正式情形）。屋主登入，開自己的案件頁「點交與修繕」頁籤，開一筆修繕按「開始處理」並確認；屋主端與業者端讀到的同一筆修繕必須都是處理中。每次驗收用掉一筆。修繕清單一頁 20 筆、已處理的紀錄留在清單裡，目標可能落在後面的頁：找不到目標那一筆的「查看」按鈕時按「下一頁」，到最後一頁為止（#1419）；清單的排序、每頁筆數與篩選不為驗收調整。
    - 備好的資料用完，或驗收帳號還沒建（示範站還沒補），這兩項判失敗，不略過；失敗訊息寫出補資料的做法。補法：執行 `demo-backfill`（見「補示範資料」）。剩下不到下限時會自動補（#1340，見「驗收資料不會用完」）：補示範資料看「還能用的有幾件」（生效中的委託管理案件、狀態還是已報修的修繕），補到 `ACCEPTANCE_TERMINATION_COUNT` 與 `ACCEPTANCE_REPAIR_COUNT`（各 30）為止，不用先改數字；已用掉的案件不會補回，補的是新的租賃單位與新的報修。
  - 要先備好起點的幾件事（#1774）：共有人同意書（F01-C05）、租約到期房子沒點交歸還（F06-C08）、房子換屋主（F01-C07）、紙本簽署（F05-C03）。步驟在 `scripts/ci/demo-acceptance-prepared.mjs`，起點由種子備好（`src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts`：屋主 `hu@example.com`、`kang@example.com`，包租業者 `fang@example.com`，換屋主的兩位屋主 `shih@example.com`、`yao@example.com`，示範帳號都看不到）。全部經畫面按，不呼叫點點簽：需要送簽的兩件走紙本簽署，不用簽署沙盒的份數。會用掉的起點（待上傳同意書的草稿、到期沒點交的租約與下一份草稿、紙本草稿）每次取最舊的一件，備 10 件，用完判失敗，不略過；換屋主每次從畫面登錄一間新的建號，由平台營運者核對，所以審核台每次多兩筆已核對的謄本。合併前的紀錄在本機伺服器取得：`scripts/e2e/run-e2e.sh acceptance`（只灌起點資料），`PREPARED_BROKEN=1` 時每一項少做讓它成立的那一步，用來證明檢查抓得到；workflow 是 `.github/workflows/acceptance-prepared.yml`。
- 設計系統展示站（#1132、#1516）：`acceptance` 在點點簽項目之前，另外以示範站的平台營運者 `admin@example.com` 登入（和其他帳號一樣走 email 驗證碼，帳號由 `PLATFORM_OPERATOR_EMAILS` 指定），只看 `/settings/design-system`。逐頁開總覽、品牌色設定、應用組合與原型，每頁一項，清單是 `scripts/ci/demo-acceptance-design-system.mjs` 的 `PAGES`。每頁必須回應成功、沒被導向登入、有官方外觀的主題（品牌色設定除外）、有 h1 或麵包屑、沒有「沒有權限」的提示。
  - 只看，不寫入：不按任何動作，品牌色不儲存。
  - 證據是上線後量到的值，不存截圖、不上傳成品（這個 repo 是公開的，驗收流程不得上傳成品，#1020）：官方外觀的頁量頁首高、頁面標題（內容區 `page-heading` 的 h1；麵包屑頁沒有）的字級與字重、內文字級、可見的預設按鈕高（不含頁首與 inert 預覽）與文字主色，和樣式檔的值比對。預期值在執行時從 `src/components/reui/theme-reui.css` 與疊在上面的 `src/components/reui/theme-official.css` 讀，數字不抄進這份文件；不符就判失敗。量到的值寫在步驟摘要那一列，只有數字與色值。
  - 品牌色設定（`PAGES` 標 `legacy` 的頁）是還沒換成官方外觀的舊頁，只確認打得開，不量尺寸。
- 前台地圖只在有標了位置的已發布租屋時才出現。示範站沒有這種租屋時，這一項會失敗並寫出原因。
- 找租屋頁的公開租屋都標在地圖上（#1303，依據 #818、規格 #819）：不登入，只讀前台公開頁 `/rent/search` 與公開的 `/api/rent/listings`；程式在 `scripts/ci/demo-acceptance-map.mjs`。
  - 「前台租屋頁：公開租屋都標在地圖上」接在「前台租屋頁的地圖載入完成」之後（那一項照舊；它失敗時這一項跟著判失敗）。判定四條：示範組織的公開刊登有任何一間沒標在地圖上，判失敗並寫出幾間；頁面寫的「另有 N 間沒有標在地圖上」必須等於資料裡沒有位置的間數；地圖標示的間數（分開的標籤加上群組標籤「這裡有 N 間租屋」的數字）必須等於列表間數扣掉沒標位置的間數；頁面沒有任何公開租屋也判失敗。標籤畫出來要時間：每 0.25 秒數一次，數量符合就判定，最多等 10 秒，逾時的訊息寫出實際數到幾間。
  - 分辨示範組織與使用者自己建立的刊登：示範種子的刊登說明都以「示範資料，不是真實租屋。」開頭，使用者自己建立的刊登沒有這句。使用者自己建立的刊登沒標位置時不判失敗，只在摘要寫出間數。程式的常數 `DEMO_DESCRIPTION` 與種子的原始檔由 `demo-acceptance-map.test.mjs` 對照，種子改字時測試先失敗。
- 第二組不影響第一組：服務沒有設定環境變數 `DEMO_VERIFY_AUTH_PASSWORD` 時，第二組不存在。

示範站走查（#1278）：`demo-walkthrough.yml` 對示範站走一次屋主自租，從登錄物件到雙方簽完；再走第二條「規則與紙本簽」：擋得住的輸入、加分租單位、紙本簽到承租人確認（#1767）。每一步留截圖。它不是部署後驗收，部署不會啟動它。

- 啟動方式只有手動，而且只在 `demo` 分支：在 GitHub 的 Actions 頁籤執行 `demo-walkthrough`，分支選 `demo`，再選這次走到哪裡。不在本機下指令。在其他分支啟動，或 `demo` 分支缺 `GCP_PROJECT_ID` 時，workflow 明確失敗，不登入 GCP、不讀密碼。兩種走法：

  | 選項 | 做什麼 | 指令 |
  |---|---|---|
  | 走到送簽前（第 1 到 6 步，不用點點簽額度）（預設） | 登錄物件到填完草稿並下架刊登，不送簽；第二條走查照跑（紙本簽，不用額度）。不對點點簽發任何請求。第 7 到 9 步在摘要標成「這次沒有執行」 | `gh workflow run demo-walkthrough.yml --ref demo` |
  | 九步全走（用 1 份點點簽額度） | 送簽一次，在點點簽沙盒簽完，走到案件生效 | `gh workflow run demo-walkthrough.yml --ref demo -f "until=九步全走（用 1 份點點簽額度）"` |

- 點點簽沙盒的上限是往回算 24 小時 20 份，部署後驗收也用同一份額度。示範站只在送簽時建立點點簽的任務。一次執行最多送簽一次，任何失敗都不重送；額度用完時（點點簽回 403 `over_task_usage`，網站轉成 502），摘要把第 7 步標成「點點簽沙盒額度用完，不是產品的問題」，後面的步驟標成「這次沒有執行」，請等額度恢復後再跑。額度用完時這支 workflow 會顯示失敗（九步沒有走完），先看步驟摘要上的原因，不要當成產品壞了。
- 登入 GCP 與讀驗證用密碼的做法和 `acceptance` 相同（部署用 service account）；另用同一個身分讀 Cloud Run 服務的映像標籤，記下每一步當時的版本。沒有新增 secret 或權限。
- 每次新登錄一間名稱帶「測試」的物件與一位假承租人，email 只用 example.com。交付契約全文的日期填 4 天前，只限這次自己建的假資料，審閱期的規則不變。簽署在點點簽沙盒用 Quick Sign；地圖用真的圖資。結束前（含中途失敗）把這次建的刊登下架；收拾沒跑完時，步驟摘要提醒人工到找租屋頁確認。
- 成品（截圖與摘要）由這支 workflow 自己上傳，保存 3 天；`demo-acceptance.yml` 照舊不上傳成品（#1020）。審核台與找租屋頁是共用清單，截圖只拍自己那一列或那張卡。程式在 `e2e/walkthrough/self-rental.walk.ts`、`self-rental-rules.ts` 與 `target-demo.ts`，檢查在 `scripts/ci/workflows-demo-walkthrough.test.mjs`。
- 摘要的「例子對照」列出每個例子的結果。「缺口」是畫面還做不到的例子，附票號：不算通過，也不讓整條走查變紅；畫面補上之後那一步會失敗，提醒把缺口改成一般的檢查。看板（`scripts/workbench/`）取示範站最近一次已結束且印得出「例子對照」表的走查（不論成功失敗，最多往前看 10 次），直接讀這張表（證據 `type` 為 `demo_walk`、`check` 寫「… › 例子 <編號>」）：「通過」算走過，「失敗」算沒過，「只做到一部分」算做一部分並顯示第三欄原因，「沒有執行」不算通過；同編號重複或出現多張表時取較差結果；舊的步驟寫法照舊可用。
- 上限 85 分鐘。

輪換驗證用的密碼（#1020）：在 GitHub 的 Actions 頁籤執行 `rotate-verify-password`，分支選 `demo`；或執行 `gh workflow run rotate-verify-password.yml --ref demo`。不在本機下指令。它依序做：

1. 產生隨機密碼（`openssl rand -hex 24`），先用 `::add-mask::` 遮蔽，再用 stdin 寫成 `demo-verify-auth-password` 的新版本。值不印出、不寫檔、不進摘要與輸出。
2. 重新部署 Cloud Run（`gcloud run services update`，建新 revision，讀 `:latest`）。這一步同時設定環境變數 `VERIFY_AUTH_ROTATED_AT`（目前時間）：它的值沒有任何程式讀取，用途只是讓服務設定有變動，強制建出新 revision。這個變數會留在服務上，每次輪換更新它的值，不必手動清除。
3. 呼叫 `demo-acceptance.yml` 跑部署後驗收。全部通過代表新密碼已生效。

失敗時的狀態：

| 失敗在 | 結果 | 處理 |
|---|---|---|
| 第 1 步寫入前 | 舊密碼仍有效，示範站照常 | 看紀錄修正後重跑 |
| 第 2 步 | 新版本已存在。Cloud Run 的 secret 環境變數在實例啟動時才解析，新舊實例可能並存，密碼可能是新也可能是舊 | workflow 的「退回舊密碼」步驟自動執行，把服務改成讀指定的舊版本號；它也失敗時，照下方「輪換失敗的回復步驟」。或重跑輪換，重跑後兩邊一致（密碼是新的） |
| 第 3 步 | 示範站已換新密碼，驗收沒過 | 看 `acceptance` 的摘要；問題修好後執行 `gh workflow run ci-deploy.yml --ref demo` |

輪換 workflow 與 `ci-deploy` 的 deploy 共用併發群組 `deploy-demo`。群組只保留一個執行中與一個排隊中的工作，新工作進來時，已在排隊的工作會被取消。被取消的工作不會自動補跑，必須在前一個工作結束後重跑。

輪換失敗的回復步驟（#1147）。原理：Secret Manager 的舊版本一直留著，Cloud Run 可以改讀指定版本號，不讀 `:latest`。

1. 查舊版本號：`gcloud secrets versions list demo-verify-auth-password --project <專案 ID> --filter="state=ENABLED" --sort-by=~createTime --format='value(name)'`。第 1 個是新版本，第 2 個是舊版本。輪換 workflow 第 1 步的紀錄也有寫。
2. 退回：`gcloud run services update rent-poc-demo --region asia-east1 --project <專案 ID> --update-secrets DEMO_VERIFY_AUTH_PASSWORD=demo-verify-auth-password:<舊版本號>`。新 revision 全部讀舊密碼，Cloud Run 把流量切過去。
3. 確認：舊密碼可以登入，新密碼不行（`curl -u verify:<密碼> <示範站>/api/health` 回 200）。
4. 回復後的狀態：服務固定讀舊版本號，`:latest` 指向新版本，兩邊不一致。驗收（`acceptance`）讀 `:latest`，所以此時跑驗收會用新密碼而失敗。找出重新部署失敗的原因後重跑輪換，或執行 `ci-deploy`（部署會把服務改回讀 `:latest`）。

回復不停用、不刪除任何版本。要停用舊版本，必須使用者說「刪」。舊的 GitHub secret 已刪除，不再有這一項。

輪換使用者保管的那組，照上一節「換 Basic Auth 密碼」。兩組互不影響。

### 驗證用密碼的權限設定（#1020，一次性）

**必須在 #1020 合併後、第一次推 demo 之前完成。** 沒做時，部署本身成功，但 `acceptance` 讀不到 secret 而失敗（不回滾部署）。

`acceptance`、示範站走查（`demo-walkthrough.yml`）與輪換 workflow 都用部署用 service account（`DEPLOY_SA`，`rent-poc-deployer@<專案 ID>.iam.gserviceaccount.com`）登入。它對 `demo-verify-auth-password` 需要兩個權限，只限這個 secret，不給整個專案：

| 角色 | 用途 |
|---|---|
| `roles/secretmanager.secretAccessor` | `acceptance` 讀 `:latest` |
| `roles/secretmanager.secretVersionAdder` | 輪換 workflow 新增版本 |

由有權限的操作者執行一次（需要 `secretmanager.secrets.setIamPolicy`）：

```bash
PROJECT=<專案 ID>
DEPLOY_SA="rent-poc-deployer@${PROJECT}.iam.gserviceaccount.com"
gcloud secrets add-iam-policy-binding demo-verify-auth-password --project "$PROJECT" \
  --member="serviceAccount:${DEPLOY_SA}" --role=roles/secretmanager.secretAccessor
gcloud secrets add-iam-policy-binding demo-verify-auth-password --project "$PROJECT" \
  --member="serviceAccount:${DEPLOY_SA}" --role=roles/secretmanager.secretVersionAdder
```

沒設定時，`acceptance` 在讀 secret 那一步失敗，錯誤是權限不足。輪換 workflow 另需要部署用 service account 能更新 Cloud Run 服務；部署本來就需要，不用另設。

#### 點點簽沙盒的任務額度（#1445）

點點簽沙盒每 24 小時只能建立 20 個簽署任務（官方文件 Sandbox 頁的 Usage Limitation）。上限往回算 24 小時，不是每天歸零。額度用完之後，示範站上任何人按送簽都失敗。部署後驗收每部署一次送 1 份，所以自動流程必須保留額度給人用。

- **門檻：** 自動流程的門檻是 12（`src/lib/signing-module/task-quota.ts` 的 `AUTOMATION_TASK_THRESHOLD`），保留至少 8 份給人在示範站自己走與一次自租實走。往回 24 小時已建立的任務達到 12 份時，自動流程不送簽。
- **查額度：** 驗收沒有點點簽的金鑰，所以由示範站回答。`GET /api/signing-quota` 要登入才讀得到，回應只有數字與時間：`used`（往回 24 小時已建立幾份）、`limit`（20）、`automation_threshold`（12）、`next_release_at`（最早什麼時候釋出下一份，還沒用完時是 `null`）、`release_times`（每一份的釋出時間，由舊到新）。數字以點點簽的任務清單（`GET /v1/sign_tasks/list`）的建立時間為準，因為同一個沙盒帳號也可能被本機開發用到。模擬簽署與正式環境回 `applicable: false`。
- **「這次沒驗」：** 「點點簽沙盒：簽完到合約生效」要建新任務之前先查額度。達到門檻或查不到額度時，不送簽，這一項標成「這次沒驗」，說明欄寫已用幾份、門檻幾份與最早可以再驗的時間（台北時間）。依賴它的下載與租期各項同樣是「這次沒驗」。送簽時被點點簽以 `over_task_usage` 擋下時也是「這次沒驗」；其他原因的送簽失敗照舊判失敗。接著簽上一次中斷的「簽署中」合約時不建新任務，所以不查額度。
- **「這次沒驗」不是通過，也不是失敗。** 摘要的總結句分開寫通過幾項、失敗幾項、這次沒驗幾項；有「這次沒驗」時不寫「全部通過」。只有「這次沒驗」而沒有失敗時，驗收的結束碼是 0，`acceptance` 工作成功，示範站自動部署不回報失敗。沒送簽的那一次不數可送簽的合約份數，所以也不因此啟動補示範資料。
- **補示範資料遵守同一個門檻：** 改送沙盒之前先查額度。往回 24 小時已用的份數加上這次要改送的份數超過門檻，或查不到額度時，不撤回、不改送，記成略過並寫原因，不算失敗。下一次執行再試。查額度時還夠、送簽時才被點點簽以 `over_task_usage` 擋下時（同一個沙盒帳號另有人在用），已撤回的合約留在草稿，記成略過，不算失敗，下一次執行接著送。門檻的界線和驗收相同：送出之後往回 24 小時的份數不超過 12。

### 驗收資料不會用完（#1340）

部署後驗收每次用掉幾樣東西：一份待送簽的合約、一件生效中的委託管理案件（委託終止）、一筆已報修的修繕（屋主推進修繕），以及「要先備好起點」的幾件事各一件（#1774）。2026-12-23 驗收因「驗收合約已用完」失敗：種子備 20 份，打開自動更新（#1245）之後每次合併都用掉 1 份，單日最多部署 13 次。

做法分兩段，都不需要人記得：

1. **補示範資料補到目標數，不看總數。** 種子先數還能用的（合約：沒有案件、案件還沒有合約，或合約還是草稿，沒有交付日的草稿也算，數完會補記交付日；委託管理案件：草稿、簽署中或生效中，簽署中的委託也算；報修：狀態是已報修），不夠才新增租賃單位與案件，補到目標數為止。已用掉的合約、案件、報修與租賃單位不改、不刪；沒有缺少時不寫入任何資料。補的合約交付日記在 9 天前，補完立刻能送簽。
2. **驗收數剩幾份，低於下限時自動啟動一次補示範資料。** `scripts/ci/demo-acceptance.mjs` 在用掉之前先數，把份數（只有數字）寫進步驟摘要的「驗收資料還剩幾份」，並輸出 `refill=true` 或 `false`。`ci-deploy.yml` 的 `refill` 工作在 `acceptance` 之後讀它；是 `true` 時執行 `scripts/ci/demo-refill.mjs`，用 `workflow_dispatch` 啟動 `demo-backfill.yml`（ref 是 `demo`），做法和自動更新示範站啟動 `ci-deploy` 相同（`scripts/ci/auto-deploy-demo.mjs`）。

| 項目 | 目標 | 下限 | 每次部署用掉 |
|---|---|---|---|
| 待送簽的合約（`ACCEPTANCE_CONTRACT_COUNT`） | 20 份 | 10 份 | 1 份 |
| 委託終止用的委託管理案件（`ACCEPTANCE_TERMINATION_COUNT`） | 30 件 | 10 件 | 1 件 |
| 屋主推進修繕用的報修（`ACCEPTANCE_REPAIR_COUNT`） | 30 筆 | 10 筆 | 1 筆 |
| 要先備起點的驗收資料（`PREPARED_COUNT`，取最少的一類，#1774） | 10 件 | 5 件 | 1 件 |

- **數字的依據：** 目標沿用種子原本的數量。部署紀錄（`gh run list --workflow ci-deploy.yml --branch demo`，2026-12-23 查）：單日最多 13 次（12-20），12-23 到查詢時 6 次；每次部署後驗收各用 1 份，所以每次部署消耗 1 份。下限 10：驗收前剩下不到 10 份才啟動，啟動時至少還有 9 份。補資料與部署共用併發群組（`deploy-demo`）。群組設在整個 `demo-backfill.yml`，涵蓋到補資料之後接著跑的驗收結束（#1340）：補資料與它的驗收執行時，新的部署在群組裡排隊，所以兩次驗收不會重疊搶同一份驗收合約。補資料執行時新的部署在群組裡排隊，排隊中的部署被更新的取代，所以補資料最長 150 分鐘內能用掉的份數遠少於 9。目標與下限的差（合約 10 份）等於一天 13 次部署的大部分，補一次可以撐過一個忙碌的日子。
- **用完時仍判失敗，不略過。** 數到 0 份也會先記下份數再失敗，所以用完的那一次驗收照樣啟動補資料，下一次部署後驗收就有資料。
- **一次部署最多啟動一次，不會循環。** 只有 `ci-deploy.yml` 的 `refill` 工作會啟動補資料，而且只有一個步驟。`demo-backfill.yml` 補完後接著跑的驗收，以及密碼輪換之後的驗收，都沒有 `refill` 工作，驗收腳本也因為 `DEMO_REFILL_ALLOWED` 不是 `true` 而不輸出 `refill=true`。啟動前先查有沒有一次補資料在排隊或執行，有就不重複啟動。查的狀態有五種：`queued`、`in_progress`，以及被併發群組擋住的 `pending`、`waiting`、`requested`。
- **不增加雲端權限。** `refill` 工作只有 GitHub 的 `contents: read` 與 `actions: write`，沒有 `id-token`、不登入 GCP。補資料專用的 service account、它的身分條件（`demo` 分支加 `workflow_dispatch`）、授權清單與 `demo-backfill.yml` 的觸發方式都沒改。啟動失敗時 `refill` 工作失敗，不影響部署與驗收的結果。
- **輸出只有筆數與類別。** repo 是公開的：摘要只有份數，啟動的結果只有 `started`、`running`、`not-demo`、`failed`，GitHub 的錯誤原文不印出。
- **補多久：** 用本機 PGlite 數資料庫往返（`query` 與 `exec` 的次數；本機的測試資料庫，不是示範站的資料庫）：每份合約約 40 次，每件委託終止約 445 次（要走完申請、領取、送出、接受、案件、合約簽署到生效），每筆報修約 8 次；不補時各段分別是 144、81 次。補到目標數最多：合約從 0 補到 20 份約 950 次、委託終止從 0 補到 30 件約 13,400 次、報修 30 筆約 250 次，合計約 14,600 次。照「補示範資料的權限設定」的往返時間 141 到 205 毫秒，最壞情形約 34 到 50 分鐘；平常只有一種掉到下限（例如委託終止補 21 件，約 9,400 次，約 22 到 32 分鐘）。加上補資料其餘部分不補時的往返（上限是第一次補的 19,530 次，46 到 67 分鐘），總共最壞約 116 分鐘，低於步驟上限 150 分鐘。這是推估，最壞情形的 116 分鐘還沒有在示範站實測。已有一次實測：2026-12-24（台灣時間）示範站的補資料執行 51423809799，補資料步驟從 19:53:50Z 到 20:12:20Z，約 19 分鐘；這次換 5 筆刊登的照片、合約從 0 補到 20 份、委託終止與報修各補約 10 份，比最壞情形少很多。
- **自動更新等待的上限（#1340）：** 新一版的部署要等前面一次補資料（工作上限 180 分鐘）加它接著跑的驗收（50 分鐘），再加自己的檢查 30、部署 20、驗收 50、啟動補資料 5 分鐘，最壞 335 分鐘。`scripts/ci/auto-deploy-demo.mjs` 的 `MAX_WAIT_MINUTES` 是 340，`auto-deploy-demo.yml` 的 `deploy` 工作逾時是 350 分鐘，低於 GitHub 的單一工作上限 360 分鐘。
- **手動補：** 想現在就補，照舊執行 `gh workflow run demo-backfill.yml --ref demo`。不用先改任何常數；要多備一些時才加大常數。

### 補示範資料（#1091）

示範站上有使用者自己建的帳號與組織時，不得清空。這時用 `demo-backfill` workflow 補資料：只新增缺少的資料，已存在的資料不改、不刪。唯一的例外是示範刊登的照片與說明（#1327，見下面「示範刊登的照片與說明怎麼補」）。

什麼時候用哪一個：

| 情況 | 做法 |
|---|---|
| 種子新增了項目（例如驗收專用組織），示範站要補上；示範站上有使用者自己建的資料 | 補示範資料 |
| 簽署中的示範合約或附件二掛在模擬的簽署服務商，按「取得簽署連結」回 409 | 補示範資料 |
| 資料庫結構換了基準（migration 被拒絕執行），或資料已壞到不能補 | 清空重建（見「清空 demo 資料」）。必須先得到使用者同意，使用者說「刪」才刪 |
| 示範站完全沒有使用者自己的資料，而且要整份換成新版種子 | 兩者皆可。清空重建會連歷史案件一起換成新日期 |

補資料做兩件事：

1. 補上新版種子有、示範站沒有的項目。不整份重跑種子：案件與申請的日期依執行日平移，換一天重跑會讓申請送出失敗（租賃單位已被占用）。目前有兩類：
   - 驗收專用的資料：驗收專用組織與它的待送簽合約（#1059），以及委託終止與屋主推進修繕用的代管業者、屋主與案件（#1188；每件委託案件走完申請、案件、合約簽署到生效，約數十秒）。
   - 示範案件的資料（#1214）：入住點交、押金與租金的入帳、仲介成交的租約走到生效、承租人回報的修繕、代辦申請、待核對的共有人同意書與合夥人。規則見下面的「示範案件怎麼補」。

   之後種子再新增項目，要能補進既有示範站：和示範案件有關的加在 `src/lib/demo-seed/backfill/history.ts`，其他的加在 `run.ts` 的 `backfillSeed`，並在 `backfill.history.test.ts` 或 `backfill.test.ts` 加對照。
2. 簽署中、掛在模擬服務商的示範合約與附件二，照產品的正常規則改送點點簽沙盒：附件二先撤回，合約撤回後複製為新草稿、沿用交付日、重新送簽到沙盒（包租契約書重送時一併送出新的附件二）。全部走正式的函式，不直接改資料庫的狀態，撤回與重送都有合約歷程與稽核事件，稽核鏈連續。簽署進度會回到第一位簽署人（沙盒無法替前面的人簽，與種子的 live 模式相同）。

只處理示範組織。使用者自己建的帳號與組織不碰。能重複執行：第二次輸出「沒有要補的項目」，不寫入任何資料，也不向沙盒建任務；沒有處理的項目每次都照樣列出。撤回之後重送失敗而停在草稿的合約，下一次執行會接著重送。

示範案件怎麼補（#1214）：

- **日期**：依示範站的建置日，不依執行日。建置日由既有案件的建立時間反推，所以點交日、簽署日與入帳日都落在既有案件的租期裡，哪一天執行結果都相同。租金補到建置日為止到期的期別，`L-05e` 留最後一期不入帳；建置日之後才到期的期別不補。例外是 `RQ-07`：它的確認連結 7 天有效，送出日是第一次補資料的執行日往前 2 天，所以補完約 5 天後顯示已失效。
- **使用者改動過的案件**：整件略過，回報件數與類別，不算失敗。略過的案件連簽署中的合約也不撤回、不改送沙盒。判斷方式（`src/lib/demo-seed/backfill/case-facts.ts`）：
  - 狀態和示範資料不同。
  - 主辦組織的稽核鏈有這件案件的寫入，而且不是種子寫的（種子的每筆寫入在同一個資料庫交易有 `demo_seed.write`）。例如社宅旗標、預設收款帳戶、匯款識別、成員、點交、結算、報修的備註與照片。只讀與寄出修繕 PDF 的紀錄不算。
  - 沒有稽核紀錄的寫入：建置之後改過合約內容、執業人員、案件歷程、點交或文件；有取消的應收期別；有不是種子寫的報修或入帳；重寄或補記過轉租通知；同一個租賃單位另建了案件。
  - 仲介成交的租約另看經紀業者：指派過經紀人、上傳過說明書，或改過同一個租賃單位公開中的刊登。
- **`L-05c`、`L-05d` 要在居間的委託租賃到期之前補。** 委託租賃到期後（示範資料的 12 月 31 日加上建置日的位移），經紀業者不能再補說明書，這兩件和它們的點交、入帳與修繕都補不上。說明書已經送簽的不受影響，到期後執行仍會簽完。`L-05c` 另外要委託管理（`M-05c`）還在進行中，租約才送得出去。
- **執行時間**：第一次補約 2 萬次資料庫往返（2026-12-21 本機量測 19,530 次、19 秒）。從 GitHub 的執行機推估 46 到 67 分鐘，上限 150 分鐘；2026-12-24 實測補資料步驟約 19 分鐘（執行 51423809799），依據見「補示範資料的權限設定」的「執行位置與時間」。
- **中途中斷**（含超過時間上限）：重跑會接著做。種子的登入由收尾步驟收回；連收尾步驟都沒跑到時，密碼在開門後 3 小時失效。送簽的 PDF 暫存一份在 signed bucket 的 `demo-seed-sent`，已簽 PDF 存好後刪掉；中斷留下的，重跑會蓋掉或刪掉。清不到的只有一種：租約之後沒有走到完成（使用者改動過、委託已結束，或送簽 PDF 補不回來），暫存會留著，每份文件最多一個檔。內容是示範資料，得手動刪除，但案件還停在簽署中時不得刪。下列情況補不回來，會記失敗或略過：

| 情況 | 結果與處理 |
|---|---|
| 仲介成交的租約或說明書停在簽署中，送簽的 PDF 拿不回來 | 記失敗「SignedPdfMissing」，不推到完成。中斷本身不會造成這個情況，只有暫存的檔案被刪才會。把檔案還原到 signed bucket 再重跑。還原不了時案件停在簽署中：它掛在模擬服務商，網站也不能撤回，要開票處理 |
| `L-05c` 的說明書送簽後、租約送簽前中斷，之後委託管理 `M-05c` 結束 | 說明書會簽完，租約不送簽，每次執行都記失敗「委託管理已結束」。要在網站上放棄這件案件；之後補資料會當成使用者改動過而略過 |
| `RQ-03` 停在屋主確認之後、謄本轉給屋主組織之前 | 記「代辦申請（正式流程擋下）」。正式流程沒有重轉謄本的函式，`M-01` 因此不會建立。要補只能清空重建，或在網站另建一筆代辦申請 |

- **補不到的項目**（正式流程不收，不繞過）：

| 項目 | 原因 |
|---|---|
| `L-05b` 走到生效，與它的點交、入帳、`RP-03` | 居間的委託租賃 `R-06b` 已到期，權限檢查擋下經紀業者的寫入 |
| `L-06a`、`L-06c`、`L-06d`、`L-06e`、`S-06a`、`S-06b` 的入住點交 | 案件已過生效中，入住點交只收生效中的案件 |
| `L-06a`、`L-06c`、`S-06a`、`S-06b` 的入帳 | 案件已結案，只能讀 |
| #1231 改內容的項目：`L-04` 的拒簽與重送、`L-04` 與 `S-04` 停在哪一位簽署人、`L-03`、`P-03`、`R-03` 的草稿內容、`M-06b` 的迄日、`L-06a` 退租點交的內容與設備附件、`L-05a` 的建立日、刊登標題、詢問者的 email、`RP-03` 的代操作標示 | 要改已存在的列，補資料只補不改 |

示範刊登的照片與說明怎麼補（#1327，是「只補不改不刪」唯一的例外）：

- **換什麼**：公開的 `LS-01` 到 `LS-05` 原本放程式產生的平面示意圖，現在放 Pexels 的室內實景照片（來源清單與授權在 `assets/demo-listing-photos/sources.json`）。下架的 `LS-06` 到 `LS-08` 沒有備照片，維持示意圖。種子只看張數，所以示範站上已有的示意圖不會自己換掉，由補資料換。這是「只補不改不刪」的例外，範圍只有照片與說明（`src/lib/demo-seed/backfill/listings.ts`）。
- **哪些圖會換**：確定是種子產生的平面示意圖，而且這一筆刊登的照片沒有被使用者動過（沒新增、沒移除、沒換封面）。判斷不只比檔案雜湊：把存下的小圖縮成 24 x 16 的縮圖，和程式重新畫出的示意圖比像素，平均每色頻差 3 以內才算（編碼設定或套件版本不同時雜湊會不同，像素仍相同）。量測（2026-12-23，25 張示意圖）：正式設定（WebP 品質 76）重新產生差 0；改用 WebP 品質 60、40、20 重新編碼最大差 0.35、0.42、0.91；不同的示意圖之間最小差 5.93，所以 3 夠大又夠小。把 WebP 轉存成 JPEG 或 PNG 會差到 5.3 以上，不在範圍內（正式站不會這樣存）。無法確定的，視為使用者的照片，保留，整筆不動，計入「示範刊登的照片：使用者已改動」。
- **順序**：新照片全部放好之後才移除舊的示意圖，前台不會沒有照片。中途失敗時舊圖還在，下一次執行接著做。
- **移除舊圖在同一個交易裡**：先鎖刊登列，重讀照片的編號與順序，和預期（分類時的照片加上這次放的）完全相同，才移除舊圖並換說明。不同代表使用者在空檔裡動過，那一筆不移除、不換說明，計入「使用者已改動」，並把這次放的新照片收回（它們是補資料放的，收回不會讓使用者的內容消失；留著會多出一組重複的照片，下一次執行也只會判成已改動而略過，不會卡住）。
- **還有兩個邊界**：（1）使用者在中斷之後把剛放的新照片移除，重跑會看到「示意圖加不完整的新照片」，把缺的再放回來。（2）使用者在中斷期間上傳了自己的照片，那一筆之後都判成已改動而略過，舊示意圖會留著。
- **回報的類別**：「示範刊登的照片：使用者已改動」「讀不到檔案，沒有處理」「認不出來，沒有處理」（沒有示意圖也不是新照片的圖；已經是新照片的不算）「處理中斷，下次執行接著做」，以及「示範刊登：找不到，沒有處理」。都在沒有處理的項目裡，不影響「沒有要補的項目」。
- **舊檔案**：補資料的身分對一般檔案的 bucket 只能讀與新增，不能刪除。移除舊示意圖只刪資料列，舊檔案留在 bucket，沒有紀錄指到它，內容是程式產生的示意圖。刪檔失敗不算補資料失敗，也不為了刪檔擴大權限。
- **說明**：只在刊登的說明和舊種子完全相同（「示範資料，不是真實租屋。照片是程式產生的平面示意圖。」）時，才換成新說明。開頭「示範資料，不是真實租屋。」不得改，示範站驗收用它分辨示範刊登。
- **示範刊登的狀態**：每次輸出最後一段「示範刊登的狀態」，只印公開幾筆、不在前台幾筆與原因類別（手動下架、合約送簽自動下架、包租或委託租賃結束自動下架、物件地址讀不到縣市與鄉鎮市區自動下架、草稿沒有公開過、已下架但沒記原因）。讀資料庫真正的狀態；找不到的（比規格的 8 筆少的部分，可能已刪除或條件與說明都被改過）另列「認不出來」，不併入「不在前台」，不印 ID、姓名、email 或地址。只讀，不重新公開任何刊登，不影響「沒有要補的項目」的判斷。
- **不進映像檔**：照片放在 `assets/demo-listing-photos/`。它不在 `public/`，`Dockerfile` 的執行階段不複製 `assets/`，`.dockerignore` 也排除它，所以正式站不會因此變大。`seed.test.ts` 有測試把關。
- **驗收**：`demo-acceptance` 的「前台租屋頁：示範照片都載得到」只讀：列表與租屋頁的示範照片都要由瀏覽器真的解碼出圖。換照片前後都要通過，因為部署會早於補資料。

執行：到 GitHub 的 Actions 頁籤執行 `demo-backfill`，分支選 `demo`；或 `gh workflow run demo-backfill.yml --ref demo`。不在本機下指令。它只在 `demo` 分支、而且 repo 變數 `DOTTEDSIGN_ENABLED` 是 `true` 時執行，與部署共用併發群組。補完之後接著跑部署後驗收。

輸出只有筆數與類別（寫在步驟摘要），不含 ID、姓名、email 或地址。有項目失敗時 workflow 失敗，摘要列出失敗的類別與筆數。

步驟失敗時，執行紀錄與摘要仍會印出輸出，含失敗的例外類別與錯誤碼（#1414）。印出前先檢查：含連線字串、這個步驟的金鑰值或 email 時，不印原文，只印「輸出含連線資訊，已隱藏」，步驟算失敗。看到這句不代表沒有寫入：補資料可能已經寫入一部分資料。被隱藏的原文不保留，所以查不到原因：必須在本機演練重現，或查程式新增了什麼輸出。原因沒修之前，重跑仍可能再被隱藏。重跑會接著做，已補的不會重複補（見上面的「中途中斷」）。

一次性的權限設定見下面的「補示範資料的權限設定」。

本機演練（不連任何真實環境，兩個一次性元件：PostgreSQL 18 容器、假的點點簽沙盒）：

```bash
scripts/demo-backfill/rehearse-local.sh
```

最後一行必須是「演練全部完成」。演練用 `git archive` 取出舊版 commit（`OLD_SEED_REF`，預設是 2026-12-20 重建時的版本）的 migration 與種子建前一天的示範站，套用現在的 migration，再加一組使用者自己的帳號與組織，並由網站的身分改動一件示範案件。簽署中的文件掛在模擬服務商與已是點點簽任務兩種情境各跑兩次補資料，檢查：簽署中的文件都是點點簽任務且取得得到沙盒連結、驗收專用組織存在、示範案件的資料件數和預期相同且日期在租期內、每份已完成的文件都有已簽 PDF、既有的列沒有被改或刪、使用者自己的組織完全不變、稽核鏈驗證通過、第二次沒有任何寫入。`OLD_SEED_DAYS_AGO` 改建置日。自動化測試是 `src/lib/demo-seed/backfill/backfill.test.ts`、`backfill.history.test.ts`（PGlite）與 `scripts/ci/workflows-backfill.test.mjs`。

#### 補示範資料的權限設定（#1252，一次性）

**警告：** 這一節的指令會改真實環境的權限。必須先有使用者本人的同意才能執行。使用者本人已在 2026-12-22 同意（#1252 的留言「使用者本人同意的紀錄（2026-12-22）」），同日已在真實環境設定並實測（#1252 的留言「真實環境的設定與實測結果（2026-12-22）」）。

設定只做一次。之後每次補資料不用開權限，也不用收權限。設定沒做完時，repo 沒有兩個 `BACKFILL_` 變數，`demo-backfill` 整個略過。

**身分：** `rent-poc-backfill`，補資料專用的 service account。部署用的 service account 不增加任何權限，也不參與補資料。

##### 讀金鑰的步驟需要 `GOOGLE_CLOUD_PROJECT`（#1188）

`demo-backfill.yml` 的「從 Secret Manager 讀金鑰與專案 ID」步驟設了環境變數 `GOOGLE_CLOUD_PROJECT`，值是 `vars.GCP_PROJECT_NUMBER`（專案編號）。原因：取得權杖的函式庫沒有專案 ID 時，會先向 Cloud Resource Manager 查專案資料，專用 service account 沒有這個權限，所以在讀金鑰之前就失敗。不放寬任何權限。只設在這個步驟，後面的步驟要用真正的專案 ID。

拿掉時的錯誤：該步驟失敗，訊息是 `the caller does not have permission`，看起來像金鑰的權限不足。實際上 Secret Manager 沒有收到呼叫，專案的 API 呼叫統計（Cloud Monitoring 的 `serviceruntime.googleapis.com/api/request_count`）看得到專用 service account 的 `Projects.GetProject` 回 403。

##### 授權清單

「執行期間」指 `demo-backfill` 執行時。授權本身一直存在，但只有這個 workflow 能取得專用 service account 的短期憑證，沒有執行時沒有人在使用它。

| 給誰 | 單一資源 | 角色 | 為什麼需要 | 什麼時候有效 |
|---|---|---|---|---|
| `demo` 分支上手動啟動的 `demo-backfill.yml` | service account `rent-poc-backfill` | `roles/iam.workloadIdentityUser` | 換取短期憑證，每份最長 1 小時 | 執行期間 |
| `rent-poc-backfill` | secret `dottedsign-client-id` | `roles/secretmanager.secretAccessor` | 向點點簽沙盒送簽 | 執行期間 |
| `rent-poc-backfill` | secret `dottedsign-client-secret` | `roles/secretmanager.secretAccessor` | 同上 | 執行期間 |
| `rent-poc-backfill` | secret `demo-backfill-project-id` | `roles/secretmanager.secretAccessor` | 組出 bucket 與執行個體的名稱，並在公開紀錄遮蔽專案 ID | 執行期間 |
| `rent-poc-backfill` | bucket `<專案 ID>-files-general` | `roles/storage.objectViewer` | 讀謄本等檔案，並分辨「不存在」與「沒有權限」 | 執行期間 |
| `rent-poc-backfill` | bucket `<專案 ID>-files-general` | `roles/storage.objectCreator` | 新增謄本、入帳證明、同意書與不動產說明書的附件。不能覆寫或刪除；登記沒成功的檔案因此會留下，沒有紀錄指到它 | 執行期間 |
| `rent-poc-backfill` | bucket `<專案 ID>-files-signed` | `roles/storage.objectViewer` | 讀暫存的送簽 PDF，確認已簽 PDF 存在 | 執行期間 |
| `rent-poc-backfill` | bucket `<專案 ID>-files-signed` | `roles/storage.objectCreator` | 新增送簽 PDF 的暫存與已簽 PDF。不能覆寫或刪除 | 執行期間 |
| `rent-poc-backfill` | bucket `<專案 ID>-files-signed`，條件：只限 `org/<組織>/demo-seed-sent/` | `roles/storage.objectUser` | 已簽 PDF 存好後刪掉暫存，中斷後重跑會覆寫暫存。Cloud Storage 的覆寫需要刪除權限 | 執行期間 |
| `rent-poc-backfill` | 執行個體 `rent-poc-demo-pg`（授權寫在專案，條件只限這一個執行個體） | `roles/cloudsql.client` | 經 Cloud SQL Auth Proxy 連線 | 執行期間 |
| `rent-poc-backfill` | 執行個體 `rent-poc-demo-pg`（同上） | `roles/cloudsql.instanceUser` | 用 service account 的身分登入資料庫，不用密碼。**條件對這個角色是否生效還沒有實測**，見「第一次執行：確認登得進資料庫」 | 執行期間 |
| 資料庫使用者 `rent-poc-backfill@<專案 ID>.iam` | `postgres` 資料庫的 `demo_backfill` 的兩個函式 | `EXECUTE` | 開放與收回種子的登入。沒有任何業務資料的權限 | 執行期間 |
| 種子的角色（`demo_seeder`） | 業務資料庫 `rentpoc` | 等同 `app_rw`，另能寫回溯的時間（ADR-0115） | 寫示範資料 | 開門到關門。每次開門的密碼 3 小時後失效；身分被盜用時沒有這個上限，見「剩下的風險」 |

workflow 沒有任何修改權限設定的能力：專用 service account 不能改 IAM、不能管理資料庫使用者、不能部署。它唯一能改的是種子角色「現在能不能登入」，而且只能經固定內容的兩個函式。

##### 誰拿得到這個身分

專用的身分池只有一個提供者。下列條件全部成立才發憑證，條件寫在提供者的設定裡（`scripts/demo-backfill/setup-access.mjs` 的 `condition`）：

- repo 與擁有者的編號相符。用編號，不用名稱：名稱在刪除後能被別人註冊。
- 分支是 `demo`，觸發方式是手動啟動。
- 執行的 workflow 檔是 `demo` 分支上的 `demo-backfill.yml`（`workflow_ref`）。
- 工作不是由別的可重用 workflow 執行（`job_workflow_ref`）。所以 `demo-backfill` 呼叫的驗收 workflow 也拿不到這個身分。

service account 的授權對象另外限定同一個 `workflow_ref`。部署用的身分池不改。

官方文件：[部署流程的 Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)、[提供者的條件欄位](https://docs.cloud.google.com/iam/docs/reference/rest/v1/projects.locations.workloadIdentityPools.providers)、[GitHub OIDC 的欄位](https://docs.github.com/en/actions/reference/security/oidc)、[可重用 workflow 的 `job_workflow_ref`](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-with-reusable-workflows)。

##### 種子的資料庫登入

種子不使用長期密碼。平常 `demo_seeder` 不能登入、沒有密碼。開關它的是資料庫的兩個函式 `demo_backfill.open_seeder_login()` 與 `demo_backfill.close_seeder_login()`，這一節與腳本稱為「種子登入的閘門」，和流程檢查的閘門無關。每次補資料時：

1. 補資料的程式用專用 service account 的身分登入資料庫（IAM 登入，沒有密碼），呼叫 `demo_backfill.open_seeder_login()`。資料庫產生一組隨機密碼，3 小時後失效。
2. 程式用這組密碼以 `demo_seeder` 連線，寫資料。密碼只在程式的記憶體。
3. 結束時呼叫 `demo_backfill.close_seeder_login()`。workflow 的收尾步驟不論成敗再呼叫一次。

為什麼不讓 service account 直接當種子：時間規則只認登入身分 `demo_seeder`（ADR-0115），而 Cloud SQL 的 IAM 登入名稱必須是 service account 的名稱（[官方文件](https://docs.cloud.google.com/sql/docs/postgres/add-manage-iam-users)）。要直接用就得放寬時間規則，影響比兩個固定的函式大。

剩下的風險：

| 情況 | 影響 | 現在的限制 |
|---|---|---|
| 有 `demo` 推送權限的人改掉 `demo-backfill.yml` 或補資料的程式，再手動啟動 | 能用種子的身分寫示範站的資料，也能讀兩個 bucket。能做多久和下一列相同 | 只有示範站。每一筆帶入時間的寫入都記在稽核鏈。`demo` 沒有分支保護（2026-12-21） |
| 執行機在執行中被入侵，例如安裝的套件或下載的工具有惡意內容 | 攻擊者能用種子的身分登入，**不只 3 小時**。拿到專用 service account 憑證的人能重複開門，每次換一組密碼並重新計算 3 小時；收尾步驟關門之後也能再開。已建立的資料庫連線不會因為密碼失效或關門而中斷，包含能開門的那條連線 | 從執行機建立的連線，在執行機結束時中斷。攻擊者把憑證帶到別處時，新的連線要到憑證過期後才建不起來（每份最長 1 小時，工作執行期間能換新的），已建立的連線沒有固定的結束時間。種子能改自己的密碼，改不了失效時間。要立刻切斷，照「懷疑身分被盜用」做 |
| 專案的擁有者或管理者 | 本來就能改任何設定 | 不在這份設定的範圍 |

##### 執行位置與時間

在 GitHub 的執行機執行，加長時間上限，用能自動更新的憑證。

| 做法 | 好處 | 壞處 | 結論 |
|---|---|---|---|
| GitHub 執行機，加長上限 | 沒有新的雲端資源。身分只綁一個 workflow | 每次資料庫往返要跨太平洋，第一次補要約 1 小時，這段時間部署會排隊 | 採用 |
| 在資料庫同一個區域執行（Cloud Run job） | 推估數分鐘內跑完 | 要多一個映像與一個 job。更新 job 的身分必須能使用專用 service account，部署用的 service account 因此要增加權限，和這次的目的相反 | 不採用 |

- **預估時間：** 46 到 67 分鐘。算法是 19,530 次往返乘以 141 到 205 毫秒。這是 Azure 公布的美國各區到東亞（香港）的往返時間中位數（[2026-12-16 版](https://learn.microsoft.com/en-us/azure/networking/azure-network-latency)），用來代替 GitHub 執行機到台灣的時間。GitHub 沒有公布執行機的位置，所以這是推估。實測見「執行時間」：2026-12-24 補資料步驟約 19 分鐘（執行 51423809799，補的量比最壞情形少）。第二次以後要補的少，時間短得多。
- **時間上限：** 補資料步驟 150 分鐘，種子密碼 180 分鐘，整個工作 180 分鐘。每次往返平均到 460 毫秒才會超過 150 分鐘。GitHub 的單一工作上限是 6 小時（[官方文件](https://docs.github.com/en/actions/reference/limits)）。
- **憑證時效：** service account 的短期憑證是 1 小時。workflow 用憑證檔登入，Google 的函式庫與 Auth Proxy 需要新憑證時，會再向 GitHub 取一次身分證明（[官方文件](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-providers)）。GitHub 沒有寫明工作執行超過 1 小時後能否繼續取得身分證明，這一點還沒有實測。
- **取不到新憑證時：** 補資料失敗，重跑會接著做。種子的登入在 3 小時內失效。

`demo-backfill` 與部署共用併發群組。執行期間的部署會排隊，同時只保留一個排隊中的工作。

##### 設定步驟

由有專案管理權限的人在自己的電腦執行，不在 workflow 裡執行。

1. 確認已有使用者本人的同意，並把同意的訊息 id 與原文記錄在 #1252。
2. 確認沒有正在執行的 `demo-backfill`、清空重建與切換 wizard。安裝種子登入的閘門會收回種子的登入。
3. 用自己的帳號登入 `gcloud` 與 `gh`，並安裝 `cloud-sql-proxy`。
4. 列出會做的變更。這一步不改任何東西：

   ```bash
   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs
   ```

5. 逐項看過，再執行：

   ```bash
   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs --apply
   ```

   腳本只新增，不刪除資源，也不收回任何身分的權限。它最後才寫 repo 變數，所以中途失敗時 workflow 保持略過。修正原因後重跑同一個指令，已完成的項目不會重做。
6. 最後一行必須是「查核通過」。有「不符」時照那一行處理。有「注意」時由人判斷。通過只代表設定相符：腳本沒有實際登入資料庫，也沒有實測身分條件。
7. 之後任何時候都能只查核：

   ```bash
   PROJECT=<專案 ID> node scripts/demo-backfill/setup-access.mjs --verify
   ```

8. 第一次設定完成後，做下面的「實測拒絕情境」，再做「第一次執行：確認登得進資料庫」。

##### 實測拒絕情境

自動化測試把提供者的條件轉成 JavaScript 執行，不是由 Google 判斷。所以首次設定後，或 `condition` 改過之後，要用真的身分證明測一次。這個測試不增加任何權限：暫時分支上的 workflow 只向 GitHub 取自己的身分證明，拿去換憑證，預期被拒絕。

1. 另外取出一份 `demo` 分支，建立暫時分支：

   ```bash
   REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
   git clone --depth 1 --branch demo "https://github.com/$REPO.git" ../rent-poc-identity-probe
   cd ../rent-poc-identity-probe
   git switch -c probe/backfill-identity
   ```

2. 把 `.github/workflows/demo-backfill.yml` 的內容整個換成下面這一段。檔名不能改：手動啟動只認預設分支上已有的 workflow 檔名。

   ```yaml
   name: demo-backfill
   on:
     workflow_dispatch:
   permissions:
     id-token: write
   jobs:
     probe:
       runs-on: ubuntu-latest
       timeout-minutes: 5
       steps:
         - name: 預期被拒絕
           env:
             PROVIDER: ${{ vars.BACKFILL_WIF_PROVIDER }}
           run: |
             set -euo pipefail
             jwt=$(curl -fsS -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://iam.googleapis.com/$PROVIDER" | jq -r .value)
             status=$(jq -n --arg jwt "$jwt" --arg audience "//iam.googleapis.com/$PROVIDER" '{audience: $audience, subjectToken: $jwt, grantType: "urn:ietf:params:oauth:grant-type:token-exchange", requestedTokenType: "urn:ietf:params:oauth:token-type:access_token", subjectTokenType: "urn:ietf:params:oauth:token-type:jwt", scope: "https://www.googleapis.com/auth/cloud-platform"}' \
               | curl -sS -o "$RUNNER_TEMP/answer.json" -w '%{http_code}' -H 'Content-Type: application/json' --data @- https://sts.googleapis.com/v1/token)
             if [ "$status" = 200 ]; then echo '::error::不符：暫時分支拿到了憑證'; exit 1; fi
             jq -r '.error_description' "$RUNNER_TEMP/answer.json"
             jq -e '.error_description | test("attribute condition")' "$RUNNER_TEMP/answer.json" > /dev/null
             echo '通過：被身分條件拒絕'
   ```

3. 推送暫時分支並啟動。推送被拒絕、訊息說缺少 `workflow` 範圍時，不要增加登入的範圍，改在 GitHub 網頁上建立同名的分支與內容，再執行最後一行：

   ```bash
   git commit -am '#1252 實測補示範資料的身分條件'
   git push origin probe/backfill-identity
   gh workflow run demo-backfill.yml --ref probe/backfill-identity
   ```

4. 看執行結果（`gh run list --branch probe/backfill-identity`，再用 `gh run view <編號> --log`）：

   | 結果 | 意思與處理 |
   |---|---|
   | 工作成功，寫「通過：被身分條件拒絕」 | 符合預期 |
   | 「不符：暫時分支拿到了憑證」 | 條件沒有擋住。立刻做「收回」的停用指令，並在 #1252 回報 |
   | 工作失敗，錯誤說明沒有提到 attribute condition | 被別的原因擋下（例如提供者的名稱不對，或設定還沒傳到），不算測過。等幾分鐘重跑；仍相同時查 repo 變數 |

5. 刪除暫時分支與那份目錄，並把結果與執行編號記在 #1252：

   ```bash
   git push origin --delete probe/backfill-identity
   cd - && rm -rf ../rent-poc-identity-probe
   ```

這個測試只證明「`demo` 以外的分支」會被拒絕，而且是整個條件一起判斷，分不出是哪一項擋下的。`demo` 分支上的其他 workflow，以及 `demo-backfill` 呼叫的驗收 workflow，沒有實測：要測就得改 `demo` 分支上的檔案。這兩種情況只有自動化測試的替代判斷，以及 `--verify` 比對設定的文字。`job_workflow_ref` 在一般工作的值也沒有實測；和預期不同時，結果是 `demo-backfill` 自己被拒絕，不會放行別人。

##### 第一次執行：確認登得進資料庫

`roles/cloudsql.instanceUser` 的授權帶了「只限這一個執行個體」的條件。官方文件只寫這種條件適用於連線的權限（`cloudsql.instances.connect`，在 `roles/cloudsql.client`），沒有寫是否適用於登入的權限（`cloudsql.instances.login`）（[官方文件](https://docs.cloud.google.com/sql/docs/postgres/iam-conditions)）。這一點還沒有實測。

`--verify` 驗不到這件事：真的登入要有專用 service account 的憑證，只有 `demo` 分支上的 workflow 拿得到。讓操作者也能取得，就得多給一項冒用它的權限，所以不做。第一次驗到的地方是第一次執行 `demo-backfill` 的「補示範資料」步驟。它的第一個動作就是登入並開門，登入失敗時還沒有寫入任何資料。

1. 確認已有使用者本人對補資料的同意，再照「補示範資料」的執行方式啟動。
2. 看「補示範資料」與「收回種子的登入」兩個步驟。「收回種子的登入」寫「種子的登入已收回」，代表登得進去，條件可用。
3. 兩個步驟都失敗，而且錯誤碼是 `28` 開頭（PostgreSQL 的登入失敗）時，先等 10 分鐘再重跑一次，排除權限還沒傳到。其他錯誤碼不是這個原因，不要用下面的退路。
4. 仍然相同時用退路，拿掉登入這一項的條件。這會放寬授權，必須先有使用者本人的同意：

   1. 開 PR：在 `scripts/demo-backfill/setup-access.mjs` 的 `GRANTS`，刪掉 `roles/cloudsql.instanceUser` 那一項的 `condition: instanceOnly`，並更新上面的授權清單與測試。
   2. 收回帶條件的授權。不先收回時，查核會把它列為清單以外的權限：

      ```bash
      gcloud projects remove-iam-policy-binding "$PROJECT" --member="serviceAccount:rent-poc-backfill@${PROJECT}.iam.gserviceaccount.com" --role=roles/cloudsql.instanceUser --all
      ```

   3. 用改過的腳本執行 `--apply`，再重跑 `demo-backfill`。

   退路的影響：登入的權限變成涵蓋專案內所有執行個體。`roles/cloudsql.client` 的條件仍在，所以它仍只能連到 `rent-poc-demo-pg`；別的執行個體也沒有它的資料庫使用者。

##### 設定的其他事實

腳本打開執行個體的 `cloudsql.iam_authentication` 旗標，並保留既有的旗標。官方文件的旗標表寫明這個旗標不需要重新啟動執行個體（[官方文件](https://docs.cloud.google.com/sql/docs/postgres/flags)）。

不會產生固定費用的常駐資源：service account、身分池與資料庫使用者都沒有執行中的機器。多一個 Secret Manager 的 secret。

種子登入的閘門裝在 `postgres` 資料庫，不在業務資料庫，所以清空重建不會刪掉它。`db/demo-backfill-gate.sql` 改過之後，要重跑設定腳本。

專案與兩個 bucket 的權限設定有了帶條件的授權之後，手動用 `gcloud ... add-iam-policy-binding` 加無條件的授權時，必須加 `--condition=None`。

##### 收回

先停用。停用能復原。IAM 的變更要幾分鐘才傳到所有服務，之後 workflow 拿不到新的憑證。已發出的憑證最長 1 小時失效。執行前確認沒有正在執行的 `demo-backfill`。

```bash
PROJECT=<專案 ID>
SA="rent-poc-backfill@${PROJECT}.iam.gserviceaccount.com"
gh variable delete BACKFILL_SA_ID
gh variable delete BACKFILL_WIF_PROVIDER
gcloud iam workload-identity-pools update rent-poc-backfill --location=global --project "$PROJECT" --disabled
gcloud iam service-accounts disable "$SA" --project "$PROJECT"
```

復原：重跑設定腳本。它會寫出啟用身分池與 service account 的指令並停下；執行那些指令後再加 `--apply` 重跑，repo 變數會寫回去。

###### 懷疑身分被盜用

停用之後，已建立的連線還在，已發出的憑證也還有最長 1 小時。要立刻切斷，在上面的停用指令之後接著做：

1. 用管理者身分連到 `postgres` 資料庫（連線方式見下面的完全移除第 1 步），先收回開門的權限，再關門：

   ```sql
   REVOKE EXECUTE ON FUNCTION demo_backfill.open_seeder_login() FROM "rent-poc-backfill@<專案 ID>.iam";
   SELECT demo_backfill.close_seeder_login();
   ```

2. 重新啟動執行個體，中斷所有連線。示範站會短暫不能用：

   ```bash
   gcloud sql instances restart rent-poc-demo-pg --project "$PROJECT"
   ```

3. 查稽核鏈的 `demo_seed.write`，確認停用前後寫了什麼。

復原方式和停用相同。設定腳本會發現開門的權限不見了，並重新安裝種子登入的閘門。

###### 完全移除

要完全移除時，依序做下列步驟。刪除不能全部復原，必須先有使用者說「刪」。

1. 用管理者身分連到 `postgres` 資料庫（身分是 `postgres`，密碼在 `cloudsql-postgres-password`，連線方式見「連到 Cloud SQL」），確認種子不能登入，並移除種子登入的閘門：

   ```sql
   ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL;
   DROP SCHEMA demo_backfill CASCADE;
   ```

2. 刪除資料庫使用者：

   ```bash
   gcloud sql users delete "rent-poc-backfill@${PROJECT}.iam" --instance=rent-poc-demo-pg --project "$PROJECT"
   ```

3. 收回授權。先刪 service account 會在權限設定裡留下失效的項目，所以先做這一步：

   ```bash
   for name in dottedsign-client-id dottedsign-client-secret demo-backfill-project-id; do
     gcloud secrets remove-iam-policy-binding "$name" --project "$PROJECT" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor --all
   done
   for bucket in general signed; do
     for role in objectViewer objectCreator; do
       gcloud storage buckets remove-iam-policy-binding "gs://${PROJECT}-files-${bucket}" --member="serviceAccount:$SA" --role="roles/storage.${role}" --all
     done
   done
   gcloud storage buckets remove-iam-policy-binding "gs://${PROJECT}-files-signed" --member="serviceAccount:$SA" --role=roles/storage.objectUser --all
   for role in client instanceUser; do
     gcloud projects remove-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role="roles/cloudsql.${role}" --all
   done
   ```

4. 刪除身分池、service account 與 secret。身分池刪除後 30 天內能還原，這段時間不能用同一個名稱重建（[官方文件](https://docs.cloud.google.com/iam/docs/manage-workload-identity-pools-providers)）：

   ```bash
   gcloud iam workload-identity-pools delete rent-poc-backfill --location=global --project "$PROJECT"
   gcloud iam service-accounts delete "$SA" --project "$PROJECT"
   gcloud secrets delete demo-backfill-project-id --project "$PROJECT"
   ```

5. 查核：不帶參數執行設定腳本。除了 `cloudsql.iam_authentication` 旗標，每一項都必須列在「會做的變更」；沒列出的就是還沒收回的。30 天內要重新設定時，腳本會寫出還原身分池的指令。旗標得留著，沒有 IAM 使用者時它沒有作用。

**舊做法（#1091）的設定：** 如果曾經把種子的長期密碼存進 `demo-seed-database-url`，或授權部署用 service account 讀點點簽的 secret、寫 general bucket，設定腳本會列出「注意」，但不會代為收回。種子登入的閘門安裝後，那組長期密碼已經失效。收回的指令是對部署用 service account 用 `remove-iam-policy-binding`，做之前先確認沒有別的用途。

### 清空 demo 資料

**警告：** 這個步驟會永久刪除 demo 的全部資料，包含稽核紀錄。做之前必須先得到使用者同意，而且必須先有已驗證能還原的備份。

步驟、環境變數、回復方法與只有真示範站驗得到的項目，都在 `docs/demo-reset-runbook.md`。腳本在 `scripts/demo-reset/`：

- `rehearse-local.sh`：本機演練，不連任何真實環境。
- `reset-demo.sh`：暫停排程、備份、還原驗證，帶 `--confirm-wipe <專案>/<執行個體>/<資料庫>` 時再清空、套用新基準、建示範資料、冒煙、恢復排程。
- `restore-backup.sh`：從備份還原。

重點：

- 備份存在 repo 之外的 `~/rent-poc-backups/demo-reset/`。使用者同意之前不得刪除。還原驗證不通過就不清空。
- 檔案 bucket 的內容不會被清掉。腳本只列清單，要刪舊檔另外問使用者。
- 真示範站已在 2026-12-19 清空並重建（#860）。實際結果：
  - Cloud SQL 的管理者 `postgres` 不是 superuser、沒有 `BYPASSRLS`，讀不到 FORCE RLS 的資料表，所以 `pg_dump` 與逐表筆數比對做不到。備份改走 Cloud SQL 匯出（`gcloud sql export sql`）加整台備份，清空的退路是這一輪新建的整台備份。做法、限制與回復在 `docs/demo-reset-runbook.md` 的「Cloud SQL 的管理者身分」與「回復」。
  - 執行時必須設 `EXPORT_BUCKET`（匯出寫進的 bucket）與 `APP_OWNER_URL`（清空後管理者讀不到 `control`，migration 筆數由 `app_owner` 讀）。
  - 匯出前暫時授權執行個體的服務帳戶寫入 `EXPORT_BUCKET`，授權要幾秒到幾分鐘才生效（IAM 最終一致），腳本遇到 412 會重試；結束時撤掉授權。
  - 清空換新版全程約 11 分鐘，其中暫停排程等 125 秒、整台備份與匯出 126 秒、種子 394 秒。
  - 部署新版時，`migrate.ts` 會核對已執行 migration 的 SHA-256。這次清空是用還沒併入 `dev` 的分支執行的，當時分支裡 `0001_roles_and_schemas.sql` 是修改過的版本（兩段角色授權改成已是成員就跳過），所以示範站資料庫的紀錄與 `dev` 的 0001 不同，部署會停在「已執行的 migration 0001_roles_and_schemas.sql 已被修改」。已執行的 migration 不得修改，這個修改已從 PR 931 移除，`dev` 的 0001 維持原樣。把紀錄對回 `dev` 的步驟在 `docs/demo-reset-runbook.md` 的「示範站的 migration 紀錄對回 dev」。
  - 部署後（2026-12-20）：示範站的 `control.schema_migrations` 裡 0001 的 SHA-256 已對回 `dev`（單一交易 `UPDATE 1`，使用者核准），重跑失敗的 deploy 工作成功，`/api/health` 回 200，5 個排程 ENABLED，`app_rw` 密碼已換（`database-url` 版本 2）。畫面、五種業務頁面、已簽 PDF 下載與租屋頁地圖要通過 Basic Auth，由使用者驗收。實際結果見 `docs/demo-reset-results-2026-12-19.md`。

### break-glass：維運事故時直接進資料庫

**警告：** break-glass 繞過組織隔離。每次使用都必須寫稽核紀錄，沒有例外。

平台營運者看組織資料，走審核台的 `operator` 脈絡。系統會自動留下存取紀錄。break-glass 只用於應用程式本身修不了的事故。

補示範資料的設定腳本（`scripts/demo-backfill/setup-access.mjs`）也用 `postgres` 管理者密碼，但不是 break-glass：它只連 `postgres` 資料庫，只查核與安裝種子登入的開關函式，不連業務資料庫 `rentpoc`，看不到組織資料，所以不寫 break-glass 紀錄。用同一組密碼連進 `rentpoc` 處理事故時，下面的規定全部適用。

資料庫無法強迫維運人員先寫紀錄，因為授權與切換角色都由管理者操作。所以第 8 步的對帳不能省。

**前提：**

- 事故有工單，工單號是字母數字開頭、64 字內。
- 理由寫在工單上，不放個資。紀錄一旦寫入就刪不掉。
- 平常沒有任何人是 `break_glass` 的成員。

**步驟：**

1. 確認這個資料庫的 `break_glass` 能做什麼：

   ```sql
   SELECT rolbypassrls FROM pg_roles WHERE rolname = 'break_glass';
   ```

   - `true`：本機、CI 與自架 PostgreSQL。角色能讀寫所有組織的列。
   - `false`：Cloud SQL。`postgres` 不是 superuser，建不出有 `BYPASSRLS` 的角色（MIL-79 留言）。此時 `break_glass` 看不到任何組織的列，只能呼叫第 4 步的紀錄函式。
   - Cloud SQL 上，單一組織的事故改用 `app_rw` 經 Auth Proxy 登入（見「連到 Cloud SQL」），在交易內設定 `SELECT set_config('app.org_id', '<組織 ID>', true)`。RLS 照常生效，一次只看得到一個組織。每個交易都要重設，不得用 session 層級的設定。
   - 無論哪一種，第 4 步與第 6 步的紀錄都要寫。

2. 管理者把角色授權給維運人員的資料庫帳號：

   ```sql
   GRANT break_glass TO "<維運帳號>" WITH INHERIT FALSE, SET TRUE;
   ```

3. 維運人員用自己的帳號連線，不共用帳號。紀錄會記下登入身分（`session_user`）。

4. 動手之前，先寫開始紀錄：

   ```sql
   SET ROLE break_glass;
   SELECT * FROM audit.record_break_glass('start', '<工單號>', '<理由>', '<組織 ID>');
   ```

   - 事故只涉及一個組織時，第四個參數填組織 ID。紀錄寫在該組織的鏈，組織匯出稽核紀錄時看得到。
   - 涉及多個組織或與組織無關時，省略第四個參數。紀錄寫在平台鏈。
   - 函式回傳 `chain_id`、`seq`、`hash`。把 `seq` 貼回工單。
   - 函式丟錯時不得繼續。修正工單號或理由後重做這一步。

5. 在工單範圍內作業。範圍外的列不得讀，也不得改。

6. 結束時寫結束紀錄，然後退回原本的角色：

   ```sql
   SELECT * FROM audit.record_break_glass('end', '<工單號>', '<結果摘要>', '<組織 ID>');
   RESET ROLE;
   ```

7. 管理者收回授權：

   ```sql
   REVOKE break_glass FROM "<維運帳號>";
   ```

8. 事後對帳，當天完成。

   - 確認沒有人還持有角色，結果必須是 0 列：

     ```sql
     SELECT member::regrole FROM pg_auth_members WHERE roleid = 'break_glass'::regrole;
     ```

   - 用 `app_rw` 登入，查平台鏈與涉及的組織鏈。每個工單號的 `start` 與 `end` 必須成對：

     ```sql
     BEGIN;
     SELECT set_config('app.org_id', '<組織 ID 或 00000000000000000000000001>', true);
     SELECT seq, occurred_at, actor_id, action, payload FROM audit.events WHERE split_part(action, '.', 1) = 'break_glass' ORDER BY seq;
     COMMIT;
     ```

   - 用 `verifyChain()` 驗證同一條鏈，結果必須通過。
   - 對不上時，當成資安事件處理。在工單記下缺漏，並補寫一筆說明原因的 `start` 或 `end` 紀錄。

## 內部 job 與 Cloud Scheduler

排程重試與每日工作走同一個服務內的內部 route，不開常駐程序。決策見 ADR-0020（`docs/adr/0020-worker-internal-routes-cloud-scheduler.md`）。這一節的步驟已寫進切換 wizard 的階段 14，以下是手動做法。

### job 一覽

入口只有一個：`POST /api/internal/jobs/:name`。Cloud Scheduler 帶 Google 簽發的 OIDC token 呼叫。

| job | 內容 | demo 週期 | pilot 週期 |
|---|---|---|---|
| `drain-inbox` | 重試還沒處理完的 webhook 事件 | 每 60 分鐘 | 每 5 分鐘 |
| `drain-outbox` | 重試未完成的撤回、重寄、文件保存，以及到期的通知 email | 每 60 分鐘 | 每 5 分鐘 |
| `reconcile-signing` | 簽署補償：所有簽署人都已簽、超過 10 分鐘還沒完成的任務，向點點簽查狀態，終局狀態經 inbox 套用（#1126） | 每 10 分鐘 | 每 5 分鐘 |
| `scan-timers` | 執行各線註冊的計時器 | 每日 00:10（台灣時間） | 每日 00:10（台灣時間） |
| `anchor-audit` | 把各組織稽核鏈的鏈頭送到外部時戳服務，保存回執 | 每日 00:30（台灣時間） | 每日 00:30（台灣時間） |
| `verify-audit` | 逐組織重算稽核鏈，並比對已存的回執 | 每日 01:00（台灣時間） | 每日 01:00（台灣時間） |

`anchor-audit` 與 `verify-audit` 的細節見「稽核鏈錨定與每日驗證」。

每次 job 的處理筆數有上限。`drain-inbox` 100 筆，`drain-outbox` 50 筆（簽署動作與通知 email 各 50 筆），`reconcile-signing` 20 個任務（每個任務一次點點簽呼叫，上限避免打爆頻率限制），`scan-timers` 500 項。回應的 `truncated` 為 `true` 時，剩下的留給下一次排程。

週期只是排程設定，不寫在程式碼。pilot 上線時改排程，不用部署。

### 呼叫者驗證

route 驗證三項。三項都通過才執行 job。

1. 簽章。用 Google 的公開金鑰驗證 RS256 簽章。
2. `aud`。必須等於 `JOBS_OIDC_AUDIENCE`。
3. service account。token 的 `email` 必須等於 `JOBS_OIDC_SERVICE_ACCOUNT`，而且 `email_verified` 為 `true`。

驗證失敗回 401，job 不執行。兩個環境變數缺少時回 503，job 也不執行。取不到 Google 金鑰時回 503，Cloud Scheduler 會依重試設定再試。

`src/proxy.ts` 的 Basic Auth 只放行 `/api/internal/jobs/:name` 這個形狀。其他內部路徑仍要求帳號密碼。

### 建立排程

1. 建立 Cloud Scheduler 專用的 service account：

   ```bash
   gcloud iam service-accounts create rent-poc-scheduler --project "$PROJECT" --display-name "rent-poc Cloud Scheduler"
   ```

2. 啟用 Cloud Scheduler API：

   ```bash
   gcloud services enable cloudscheduler.googleapis.com --project "$PROJECT"
   ```

3. 取得服務網址與 service account email，存成變數：

   ```bash
   URL=$(gcloud run services describe rent-poc-demo --region asia-east1 --project "$PROJECT" --format 'value(status.url)')
   SA="rent-poc-scheduler@$PROJECT.iam.gserviceaccount.com"
   ```

4. 兩個驗證設定（`JOBS_OIDC_AUDIENCE`、`JOBS_OIDC_SERVICE_ACCOUNT`）已由部署 workflow 寫進環境變數，這一步省略。wizard 用 `APP_ORIGIN` 當 `$URL`，與 workflow 的 `JOBS_OIDC_AUDIENCE` 一致。

5. 建立六個排程。demo 的 `drain-*` 用 `0 * * * *`（每小時），`reconcile-signing` 用 `*/10 * * * *`（每 10 分鐘，與 10 分鐘的門檻一致）：

   ```bash
   for JOB in drain-inbox drain-outbox; do
     gcloud scheduler jobs create http "rent-poc-$JOB" --location asia-east1 --project "$PROJECT" \
       --schedule "0 * * * *" --time-zone "Asia/Taipei" \
       --uri "$URL/api/internal/jobs/$JOB" --http-method POST \
       --oidc-service-account-email "$SA" --oidc-token-audience "$URL" \
       --attempt-deadline 300s --max-retry-attempts 3 --min-backoff 30s
   done
   gcloud scheduler jobs create http "rent-poc-reconcile-signing" --location asia-east1 --project "$PROJECT" \
     --schedule "*/10 * * * *" --time-zone "Asia/Taipei" \
     --uri "$URL/api/internal/jobs/reconcile-signing" --http-method POST \
     --oidc-service-account-email "$SA" --oidc-token-audience "$URL" \
     --attempt-deadline 300s --max-retry-attempts 0
   gcloud scheduler jobs create http "rent-poc-scan-timers" --location asia-east1 --project "$PROJECT" \
     --schedule "10 0 * * *" --time-zone "Asia/Taipei" \
     --uri "$URL/api/internal/jobs/scan-timers" --http-method POST \
     --oidc-service-account-email "$SA" --oidc-token-audience "$URL" \
     --attempt-deadline 300s --max-retry-attempts 3 --min-backoff 30s
   # 稽核鏈：先錨定，再驗證。錨定失敗時 job 仍回 200，不靠 Cloud Scheduler 重試，所以 --max-retry-attempts 0
   gcloud scheduler jobs create http "rent-poc-anchor-audit" --location asia-east1 --project "$PROJECT" \
     --schedule "30 0 * * *" --time-zone "Asia/Taipei" \
     --uri "$URL/api/internal/jobs/anchor-audit" --http-method POST \
     --oidc-service-account-email "$SA" --oidc-token-audience "$URL" \
     --attempt-deadline 120s --max-retry-attempts 0
   gcloud scheduler jobs create http "rent-poc-verify-audit" --location asia-east1 --project "$PROJECT" \
     --schedule "0 1 * * *" --time-zone "Asia/Taipei" \
     --uri "$URL/api/internal/jobs/verify-audit" --http-method POST \
     --oidc-service-account-email "$SA" --oidc-token-audience "$URL" \
     --attempt-deadline 300s --max-retry-attempts 0
   ```

6. 手動觸發一次，確認回 200：

   ```bash
   gcloud scheduler jobs run rent-poc-drain-inbox --location asia-east1 --project "$PROJECT"
   gcloud run services logs read rent-poc-demo --region asia-east1 --project "$PROJECT" --limit 20
   ```

7. 確認沒有 token 的請求被擋下。結果必須是 `401`：

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST "$URL/api/internal/jobs/drain-inbox"
   ```

   Basic Auth 擋不住這個路徑，所以 401 來自 route 自己的驗證。如果回 200，立刻停用排程並檢查環境變數。

### pilot 改成每 5 分鐘

```bash
for JOB in drain-inbox drain-outbox reconcile-signing; do
  gcloud scheduler jobs update http "rent-poc-$JOB" --location asia-east1 --project "$PROJECT" --schedule "*/5 * * * *"
done
```

### 人工處理清單

重試超過 5 次的列轉成 `dead`，不再自動重試。job 結果的 `dead` 欄位標出筆數，並寫一筆 error log：`轉人工處理清單`。維運用這筆 log 設告警。

- 查 inbox：用 `app_owner` 連線，執行 `SELECT id, provider_task_ref, event_type, attempts, last_error, received_at FROM control.inbox_messages WHERE status = 'dead' ORDER BY id;`
- 查 outbox：`org.outbox` 有組織 RLS。用 break-glass 步驟進入該組織，查 `status = 'dead'` 的列。
- 處理方式：確認原因後，手動把 `status` 改回 `pending` 並把 `attempts` 歸零。下一次排程會重試。`create_sign_task` 的列除外，用下一項的方式。
- `create_sign_task` 的列（#1589）：服務商的任務已建立，平台沒有記下，也沒有撤回成功。這種列不會自動重試，不得改回 `pending`。
  1. 用 `provider_task_ref` 查 `control.sign_task_routes`。查得到時，這個任務屬於別的簽署標的，是有效的任務，不得撤回。
  2. 查不到時，到服務商的後台撤回這個任務。簽署人可能已收到邀請。
  3. 處理完，把 `status` 改成 `failed`。
- log 寫「服務商任務已撤回（任務編號），但寫下這個結果時出錯，轉人工處理清單」時（#1639），任務已經撤回，只是 `dead` 的列還寫著「還沒確認撤回」。到服務商的後台確認已撤回，再做第 3 步。
- 平台撤回過的任務編號在 `control.sign_task_reclaims`。這些任務的撤回事件自動略過（inbox 是 `ignored`），不會進這份清單。撤回失敗的任務也在這張表，它的撤回事件一樣略過，所以要靠 `org.outbox` 的 `dead` 列找到它（上面 `create_sign_task` 的步驟）。這張表永久保留，不得清除（ADR-0020 補充 2）。
- 送簽寫回失敗，又查不到有沒有提交時，`org.outbox` 沒有 `dead` 的列。log 有任務編號與「無法確認服務商任務」。用任務編號查 `control.sign_task_routes`：查得到時送簽已成立，不得撤回；查不到時照上面的第 2 步處理。

### 稽核鏈錨定與每日驗證

決策見 ADR-0019。實作在 `src/lib/audit/anchor/`。

這兩個 job 的環境變數是 `AUDIT_ANCHOR_PROVIDER=freetsa`。FreeTSA 每個 IP 每秒限 1 次，沒有 SLA。demo 之後必須換成 TWCA 或中華電信，這是 pilot 的上線閘門。

**`anchor-audit`**

1. 讀出所有「鏈頭序號大於最後一片葉序號」的鏈。
2. 沒有這樣的鏈時，回 `{"status":"no_changes"}`，不呼叫外部服務。
3. 把這些鏈頭組成 Merkle 樹，只把 32 位元組的樹根送到 FreeTSA。
4. 回執通過簽章與信任鏈檢查後，連同葉與證明寫入 `audit.anchor_*`。

結果的 `status` 有四種。

| `status` | 意思 | 要做的事 |
|---|---|---|
| `no_changes` | 所有鏈都沒有新事件 | 無 |
| `anchored` | 已保存一批 | 無 |
| `superseded` | 另一個排程已涵蓋同樣的鏈頭 | 無 |
| `failed` | 外部服務失敗，什麼都沒保存 | 看下一則 log。稽核寫入不受影響 |

失敗時 job 仍回 200，不靠 Cloud Scheduler 重試。下一次排程會把未錨定的鏈頭，連同失敗期間的新事件一起送出。

**`verify-audit`**

1. 從 `control.orgs` 列出所有鏈，含平台組織。
2. 每條鏈開一個 org 交易，驗證本地雜湊鏈。
3. 比對已存的葉：事件雜湊必須與錨定當時相同，證明必須推回樹根，回執必須通過驗證。
4. 任何一項失敗，寫一筆 `CRITICAL` log，結果的 `failed` 列出該鏈。

驗證出問題時 job 仍回 200，因為重試不會改變結果。

**Log 與告警**

log 是一行 JSON，帶 `severity` 與 `component: "audit-anchor"`。Cloud Logging 依 `severity` 分級。

| `severity` | 條件 | 建議的告警 |
|---|---|---|
| `WARNING` | 錨定失敗 1 次 | 不告警 |
| `ERROR` | 錨定連續失敗 2 次以上，或某條鏈的驗證沒有完成 | 通知維運，查 FreeTSA 是否中斷 |
| `CRITICAL` | 稽核鏈驗證失敗 | 立即通知，當成資安事件處理 |

查看 `ERROR` 以上的 log：

```bash
gcloud logging read 'jsonPayload.component="audit-anchor" AND severity>=ERROR' --project "$PROJECT" --limit 20
```

**處理 `CRITICAL`**

1. 讀 log 的 `chainId`、`localIssues`、`anchorIssues`。
2. `anchored_hash_mismatch` 表示該鏈在錨定之後被重算過。
3. `anchored_event_missing` 表示被錨定的事件已不存在。
4. 用 break-glass 的對帳步驟，找出同一時段的資料庫存取紀錄。
5. 用資料庫備份對照該鏈被竄改前的內容。

**已知限制**

- 錨定之後才寫的事件，要等下一次 `anchor-audit` 才有回執。竄改這段事件，回執抓不到。
- 超級使用者也能刪除 `audit.anchor_*` 的列。刪除之後，回執就沒有可比對的對象。資料庫備份是唯一的保險。
- `app_rw` 能呼叫 `audit.record_anchor()`。函式檢查葉對得上目前的事件，但不檢查回執。偽造的批次會讓 `verify-audit` 回報 `anchor_receipt_invalid`，但也會佔掉該鏈那段序號。MIL-89 評估是否改用專用角色。
- `audit.unanchored_heads()` 不檢查呼叫脈絡。任何 `app_rw` 連線都讀得到所有組織的鏈編號、序號與鏈頭雜湊。函式只回傳雜湊，不回傳事件內容。
- `audit.record_anchor_failure()` 同樣不檢查呼叫脈絡。偽造的失敗紀錄只會讓連續失敗的告警提早或誤報，不影響稽核鏈。
- 兩個排程同時執行時，只要有一條鏈已被前一批涵蓋，後到的整批被拒絕（`superseded`）。其他新鏈等下一次排程。
- 拿到回執後保存失敗（資料庫錯誤）時，job 回 500，不計入連續失敗次數。回執沒有存下來，下一次排程重做。
- 回執只證明「這個雜湊在這個時間之前存在」。法律上的舉證力待法務確認（MIL-62）。

**重跑 FreeTSA 實測**

這個測試預設跳過。它只送一個 SHA-256 雜湊，不含業務資料。

```bash
FREETSA_LIVE=1 npx vitest run src/lib/audit/anchor/freetsa.live.test.ts
```

### 註冊計時器（給各線）

計時器註冊處是 `src/lib/jobs/timers/index.ts`。資料在組織內的計時器實作 `OrgTimer`。資料在 `registry` 的計時器實作 `GlobalTimer`。再加一行 `timerRegistry.register(...)`。介面與規則見 `src/lib/jobs/timers/registry.ts`。

冪等鍵是主體、事件、日期。同一把鍵只執行一次，效果與冪等紀錄在同一個交易。

## 資料保存規則

- 資料在 Cloud SQL，每日自動備份。換版與回滾不會遺失資料。
- 文件（已簽 PDF、Audit Trail File、其他上傳檔）在 Cloud Storage 的兩個 bucket。已簽文件的 bucket 開啟版本控制。
- 切換前的舊資料（Litestream 複寫在 `gs://<專案 ID>-demo-db`）不搬到 Cloud SQL，保留 2 週後刪除。到期日記在 MIL-92。
