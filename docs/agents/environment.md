# 環境文件

這份文件只收開發機與雲端的環境事實。決定與工作規則不放這裡。

這個 repo 是公開的。網址、帳密、token、固定網域與成品的識別碼不寫進來，只寫「這個值從哪裡取得」。事實已經寫在其他文件時，這裡只放指標。

## 開發環境

Node 與 npm 的事實：

- Node 要用 Homebrew 安裝的 v26，路徑是 `/opt/homebrew/bin/node`。`/usr/local/bin/node` 是殘留的 v18，低於 Next.js 的需求。
- 執行 `node --version` 看到的版本過舊時，檢查 `PATH` 的順序，`/opt/homebrew/bin` 必須在 `/usr/local/bin` 之前。
- 雲端容器（Claude 雲端執行）：`/usr/local/bin/node` 是 Node 22，沒有 `/opt/homebrew/bin`。`scripts/verify.sh` 會把這兩個目錄排到 `PATH` 最前面，所以只把 Node 26 加到 `PATH` 前面沒有用，`npm run verify` 仍會用 Node 22，node 測試那一步不會啟動（`bad option: --test-global-setup`）。跑之前先在 `/opt/homebrew/bin` 放指到 Node 26 的 `node`、`npm`、`npx` 連結。`npm run verify` 開跑前會比對 Node 的主版本和 CI，不同就擋下（`scripts/ci/node-version.mjs`，#1721）；紀錄的第一行印出實際的版本（`changes/error-history.json` 的 PE-RENT-009、PE-RENT-016）。
- `~/.npm` 的權限已損壞（早期用 sudo 執行 npm 造成），`npm install` 會失敗。不要改它的權限，改用 `npm_config_cache` 指到暫存目錄：

```bash
export npm_config_cache=<暫存目錄>/npm-cache
```

- npm 12 的 allow-scripts 機制會擋下 install scripts。`better-sqlite3` 用預先編譯的檔案，不受影響。
- 開發機只有 16 GB 記憶體。重命令的排程規則在 `docs/agents/implementing.md`。

## 試還沒開放的範本版本

新草稿綁的版本有上限（`src/lib/template-registry.ts` 的 `NEW_DRAFT_VERSION_CAP`）。要在本機試上限以上的版本時：

1. 在 `.env.local` 加一行 `NEW_DRAFT_TEMPLATE_VERSIONS=lease:7`。多個類型用逗號分隔。包租與轉租用 `master_lease:6,sublease:5`（#1316）。
2. 重新啟動 `npm run dev`。
3. 建立一份新草稿。這份草稿綁指定的版本，已建立的草稿不變。

vitest 用 `vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7')`，在建立草稿之前設定。E2E 預設跑正式建置，這個變數無效；要用時加 `E2E_SERVER=dev`。

示範站與正式環境設定了也無效（`src/lib/contracts/unopened-template.ts`）。存草稿時帶 `fields.templateVersion` 不能換版本：伺服器仍回 200，並用 `data.template_binding_ignored` 寫明沒有採用。

## demo

- 服務是 Cloud Run 的 `rent-poc-demo`，區域是 `asia-east1`。部署的設定與流程在 `docs/deployment.md`。
- 網址不寫進 repo。用 `gcloud` 查：

```bash
gcloud run services describe rent-poc-demo --region asia-east1 --format='value(status.url)'
```

- 專案 ID 從 `gcloud config get-value project` 或 `gcloud projects list` 取得。
- demo 有 Basic Auth。帳密由使用者保管，主控與工人不讀也不寫。
- 部署來源是 `demo` 分支。目前部署的版本用 `gh run list --branch demo --limit 1` 看。
- 所有畫面一律讀資料庫，沒有示範代號的網址，也沒有 `?account=` 參數（#986）。示範資料只剩登入頁的示範帳號清單，只在示範與測試環境出現（#955）。判斷在 `src/lib/demo-seed/login-accounts.ts` 的 `demoAccountsEnabled`：`NODE_ENV` 不是 `production`（本機、vitest、`next dev` 的 e2e），或 `K_SERVICE` 是 `rent-poc-demo`（示範站），或正式建置的 e2e 設了 `E2E_DEMO_DATA=1` 且不在 Cloud Run。其他環境不列帳號。目前只有示範站一個部署；日後新增正式站時，服務名稱必須不同於 `rent-poc-demo`。

## 圖的匯出環境

畫圖與匯出的規則、命令在 `docs/agents/manual-diagrams.md`，匯出命令看它的「檢查與匯出」一節。這裡只寫那份文件沒有的環境事實：

- 外掛是 `diagram-design@diagram-design`，安裝在使用者層級，來源是 GitHub 上的 `cathrynlavery/diagram-design`。
- 匯出用專用的 Python 3.14 venv，位置是 `~/.diagram-design/venv`。裡面有 Playwright 與 Chromium headless shell。
- `~/.local/bin/python` 是包裝腳本，會執行這個 venv 的 python。外掛的腳本一律用 `python` 執行。
- `python3` 仍是系統的 3.9，沒有 Playwright。不要把 `python3` 改指到 3.14，其他工具可能依賴系統 Python。
- 品牌設定檔以 repo 的 `docs/agents/diagram-design/rent-cloud-admin.md` 為準。`~/.diagram-design/profiles/` 是安裝後的副本。

注意：執行 `playwright install` 時，Playwright 會刪除 `~/Library/Caches/ms-playwright` 裡沒有登記的瀏覽器版本。曾經因此刪掉 `node_modules` 快取需要的 Chromium。

1. 升級或重裝 Playwright 之前，執行 `ls ~/Library/Caches/ms-playwright/.links/`，看有哪些安裝已登記。
2. 安裝後，確認其他專案需要的瀏覽器版本還在。被刪掉時，在該專案的目錄執行 `node node_modules/playwright-core/cli.js install chromium` 還原並登記。

## 點點簽 webhook 的本機通道

webhook 接收端是 `/api/webhooks/dottedsign`。簽署流程與 Quick Sign 代簽步驟在 `docs/dottedsign-integration.md`。這裡只寫本機通道的事實：

- dev server 必須跑在 port 3000。
- 通道用 ngrok 的固定網域，指到 port 3000。固定網域已設定在點點簽開發者後台，不要改。這個值從點點簽開發者後台的 webhook 設定，或 ngrok 帳號的固定網域設定取得，不寫進 repo。
- ngrok 要請使用者在自己的終端機開：`ngrok http --url=<固定網域> 3000`。agent 啟動 ngrok 會被權限機制擋下。不要改用 cloudflared，也不要叫其他對話代跑。
- 通道沒開時，不要建立任務或發起簽署。單日 10 次投遞失敗會暫停整個 Application 的 webhook。
- ngrok 的檢查介面在 port 4040。`GET /api/requests/http` 能讀 webhook 的原始請求，含 `Signature` header。
- worktree 沒有 `.env.local`。要用 live 模式時，從 repo 根目錄複製過來，用完刪除。

## 查執行中的程式

先用 `pgrep -f <字串>` 取行程編號，再用 `ps -o pid,etime,comm -p <編號>` 看時間與名稱。

原因：在這台 Mac 上，改過標題的行程（例如 `npm exec`）啟動參數後面接著環境變數。凡是印出啟動參數的寫法都會連環境變數一起印出，金鑰會留在對話紀錄裡（#1591、#1646，2026-12-26 逐一只數次數查證）。下列寫法在執行前被擋下，判斷在 `scripts/hooks/guard-process-list.mjs`：

- `pgrep` 同時用 `-f` 與 `-l`。
- `ps` 沒有用 `-o` 指定欄位，例如 `ps aux`、`ps -ef`、`ps -p <編號>`、`ps -E`、`ps eww`。
- `ps` 的欄位含 `command` 或 `args`。

只要看行程還在不在時，把輸出導到 `/dev/null`，不會被擋。

## 停共用的 PostgreSQL 容器之前

容器 `rentpoc-pg-verify`（port 54329）是驗證者共用的。啟動方式與用途在 `docs/agents/implementing.md` 的「真實 PostgreSQL 測試」。

停它之前必須做三項檢查：

1. 執行 `ls ~/.local/state/rent-poc/heavy/slots/`，確認沒有別人的名額檔。
2. 執行 `pgrep -f verify.sh`，確認沒有結果。
3. 確認容器是自己啟動的。不是自己啟動的就不停。

原因：曾經有主控停容器時，名額目錄看起來是空的，但另一個主控的 verify 正在跑，那一輪驗證因此作廢。子對話不要停這個容器。

## 派工單要填的值

派工單有兩個值要從這份文件取得。實作子對話的開工步驟在 `docs/agents/implementing.md`。

| 值 | 內容 |
|---|---|
| `node_modules` 快取目錄 | `${XDG_CACHE_HOME:-$HOME/.cache}/rent-poc`。裡面的 `node_modules` 是 worktree 複製用的完整副本。 |
| `npm_config_cache` | 工人自己的暫存目錄下的 `npm-cache`，例如 `<暫存目錄>/npm-cache`。 |

快取目錄的規則：

- 它在共用筆記以外的固定位置，共用筆記刪除後工人仍能開工。
- worktree 缺套件時，執行 `cp -Rc ${XDG_CACHE_HOME:-$HOME/.cache}/rent-poc/node_modules ./node_modules`。`-c` 在 macOS 的 APFS 上用 clone，不佔用額外空間。
- 複製後執行 `ls node_modules/@electric-sql/pglite`，確認目錄存在。
- `package.json` 的依賴有變動時，由主控更新快取。工人不要改寫快取目錄。

## 舊評估題資料（已隨 2026-12-27 切換四關流程退役）

原本的本機流程評估題與比對腳本已於 2026-12-27 切換四關引擎時退役，`${XDG_DATA_HOME:-$HOME/.local/share}/rent-poc/skill-eval` 僅留作歷史資料備份，工人不要改寫該目錄。

## 點點簽 API 文件

從 `AGENTS.md` 搬來。

查點點簽 API 規格一律用 `dottedsign-api` MCP server（已設定在 `.mcp.json`）：先 `search-endpoints` 或 `list-endpoints` 找目標，再用 `get-endpoint` 取得完整定義。API 呼叫一律照這裡查到的定義寫。`execute-request` 只用來查文件範例，不帶真實 token 呼叫正式 API。
