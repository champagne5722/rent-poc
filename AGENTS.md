<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## 語言

在此 repo 中，一律使用**繁體中文**：包括對使用者的回覆、commit 訊息、issue 內容，以及所有文件撰寫。程式碼識別字、工具名稱、標籤字串（如 `needs-triage`）維持英文。

### 需求文字的用詞

Spec、ticket 與需求描述的義務詞固定：義務用「必須」，禁止用「不得」，許可用「得」，建議用「建議」並附條件。「應」只用在合約條文。領域詞以 `GLOSSARY.md` 為準：用定義欄的詞，避開 `_Avoid_` 欄的詞。

## 分工

使用者是產品經理，回答產品要做什麼。工程的事由主控決定：PR、分支、合併、CI、測試接縫、拆票。主控把技術的選擇列在交給使用者的證明裡。依據是 #698 與 #620 的【定案】留言。

主控只在三種情況停下來找使用者：

1. 缺一個需求的決定，而且地圖與定案留言裡都找不到。
2. 要付費、永久刪除資料或對外發佈之前。
3. 做完，交證明。

第 2 種的三類事：

- 付費：例如買一個服務的付費方案。
- 永久刪除資料：例如刪除共用筆記的資料夾。主控等使用者說「刪」才刪。
- 對外發佈：讓 repo 與 issue 以外的人看到東西。例如寄信、發訊息給別人、發佈公開網頁。

### 成果併入 `dev`

- 主控推送功能分支、開 PR，CI 全部通過後由主控合併。使用者不 push。
- 合併用 GitHub 的自動合併：主控開 PR 並補齊合併閘門要的內容後，執行 `gh pr merge <n> --auto --merge --subject "合併 #<票號>：<摘要>（PR <n>）"`。`dev` 的必要檢查含彙整全部測試的 `check`，GitHub 等 CI 全部通過才合併，不等使用者開口。
- 成果只經合併 PR 併入 `dev`。檢查點閘門擋下直接推送到 `dev`（#680）。
- CI 還沒全部跑完或有失敗時，閘門擋下一般合併。自動合併在必要檢查含 `check`、而且沒有檢查失敗時放行（#453）。
- 主控只用一般推送。強制推送、改分支保護、刪除還沒合併的遠端分支，主控一律不做。合併後刪除功能分支是例行清理，不在此限。

### 法律題

使用者不判斷法律。和法律有關的內容，主控照下面的順序處理（#620）：

1. 先查法律的一手來源。
2. 有明文時照做，不標「待法務確認」。
3. 沒有明文時，主控選最不會違法的做法並定案。
4. 回報時寫明「法律沒有明文」、選了什麼與理由。使用者看到後仍能改。

### 流程的說明

不確定誰啟動哪個 skill、主控何時停下、使用者得下什麼指令、畫圖要不要問、提問怎麼寫、提案與說明要多詳細，或要查 Linear 舊票與舊對話紀錄時，讀 `docs/agents/workflow.md`。

### 工作做法

主控與子代理開工前，必須讀 `docs/agents/practices.md`。這份文件涵蓋建議前先查證、提問與提案、worktree 與對話的封存、合併與 CI、審閱與結案。

### 證明登記表

向使用者說「做完」、交接，或要新增、更新、查找證明（專案進度、設計圖、demo、出錯紀錄、查核報告）時，讀 `docs/agents/proof-registry.md`：每種證明的成品位置與更新步驟位置都在表裡。改進度表與儀表板的步驟在 `docs/agents/pm-dashboard.md`。登記表由使用者核准才能改。

## Agent skills

### Issue tracker

Issue 追蹤在 GitHub Issues（`champagne5722/rent-poc`），用 `gh` CLI 操作。操作方式照 `docs/agents/issue-tracker.md`，那份是 Matt 的原版，不放此 repo 的規則。此 repo 的規則如下：

- 文字與 commit 訊息中，issue 一律以 `#<n>` 稱呼。
- 在 clone 以外的目錄執行 `gh` 時，加 `-R champagne5722/rent-poc`。
- 此 repo 是公開的。issue 內文與留言不得放密碼、金鑰、token、email 與個資。
- `MIL-<n>` 是 2026-12-01 之前的 Linear 編號。程式碼註解、ADR、handover 文件與 commit 裡的 `MIL-<n>` 不改寫。
- 還沒結案的舊票已搬到 GitHub，內文最上方寫「原 Linear 編號：MIL-<n>」。對照表在 `docs/agents/linear-to-github.md`，表裡沒有的編號是已結案的票。
- 新的 issue 一律開在 GitHub。查閱已結案的 Linear 票時，用 `.mcp.json` 的 `linear-rent-poc` 伺服器，工具是 `get_issue` 與 `list_comments`，只讀不寫。

### Triage labels

使用預設詞彙：五個標準標籤原樣使用，已建立在 GitHub。詳見 `docs/agents/triage-labels.md`。

### Domain docs

單一 context：repo 根目錄放一份 `GLOSSARY.md` 與 `docs/adr/`。詳見 `docs/agents/domain.md`。

### 接點表

共用正本（home repo，安裝在 `~/.claude/home-repo`）的流程只寫步驟，這個專案的每一步用下表的工具。範本在 `~/.claude/home-repo/docs/adapters.md`。skill 的位置與規則以 `scripts/hooks/skill-flow/skill-map.json` 為準，這張表不複製它。

新需求或痛點的順序：

1. 先照 `~/.claude/home-repo/docs/request-flow.md` 做第 1 到 2 步：目標講法、問「這樣對嗎」、查是否已在規劃中。使用者說對之後，才做下一步。
2. 第 2 步之後，照「流程第一步卡」與下表選 skill。拆票、決定查核沿用這個專案既有的做法。

| 步驟 | 做什麼 | 這個專案用 |
| -- | -- | -- |
| 目標講法 | 開需求流程第 1 步：翻成目標講法，用固定的表問「這樣對嗎」 | `~/.claude/home-repo/docs/request-flow.md` |
| 查既有規劃 | 開需求流程第 2 步：這件事是不是已在規劃中 | `wayfinder:map` 標籤的 issue，含 Notes、「還沒定」與 Out of scope 段 |
| 地圖 | 列出一大塊工作要定的決策票 | `wayfinder` |
| 提問釐清 | 一輪問多題，附建議 | `grilling`、`grill-with-docs` |
| 規劃單 | 把討論整理成規格 | `to-spec` |
| 拆票 | 把規劃單拆成可實作的票 | `to-tickets` |
| 術語表與決策紀錄 | 領域詞與決定的來源 | `domain-modeling`：`GLOSSARY.md`、`docs/adr/` |
| 回顧 | 出錯後找流程的洞 | `/retro` |
| 交接 | 換工具、換 repo 時的交接文件 | `handoff` |
| 記需求與進度 | 票、地圖、確認的原話 | GitHub Issues |
| 本機草稿區 | 草稿，不進版本控管 | `.scratch/` |

### Skill 對照表

主控選 skill、派工、檢查產出物前，先讀 `scripts/hooks/skill-flow/README.md`，再查 `scripts/hooks/skill-flow/skill-map.json`。對照表是唯一來源，這裡不複製它的內容。詞彙（主控、工作對話、子代理、工人、閘門等）的定義也在那份 README，不在 `GLOSSARY.md`。

- 派工指令必須寫明 skill 名稱與 SKILL.md 位置，只給輸入：skill 名稱、票號、檔案位置、完成條件。做法由 skill 決定，派工指令不重寫。
- 工人開工前必須先讀指定的 SKILL.md。
- 開場內容出現 `[skill-flow 警告]` 時，主控必須在第一則回覆轉述給使用者。
- 總開關 `enforce` 目前是 `true`：閘門與完成檢查會擋下不合規的操作，CI 的受保護檔案檢查會讓 PR 失敗。關閉方式在 README 的「打開與關閉」。
- 被擋下時，閘門回傳擋下與訊息。補上缺的項目後重做同一個操作；擋錯時回報主控，由使用者用 `[skip-flow]` 放行。細節在 README 的「被擋下時怎麼處理」。

## 實作

### 實作環境

實作前讀 `docs/agents/implementing.md`：worktree 設定、重命令必須經記憶體排程、冒煙、真實 PostgreSQL 測試、commit 前檢查。

### 環境事實

查開發機的 Node 與 npm、demo、圖的匯出環境、點點簽 webhook 的本機通道、共用 PostgreSQL 容器、派工單的快取目錄時，讀 `docs/agents/environment.md`。

### DottedSign API 文件

查點點簽 API 規格一律用 `dottedsign-api` MCP server（已設定在 `.mcp.json`）：先 `search-endpoints` 或 `list-endpoints` 找目標，再用 `get-endpoint` 取得完整定義。API 呼叫一律照這裡查到的定義寫。`execute-request` 只用來查文件範例，不帶真實 token 呼叫正式 API。

## 畫面

畫面分成後台與前台。前台是 `/rent` 底下的租屋網站，其餘都是後台（ADR-0107）。兩者的 skill 與設計來源不同，不得混用。

畫面的規則分三層。第 1 層是可用性基準，前台與後台共用，來源是 `.claude/skills/usability-baseline`。實作或審查畫面時，先套用它，再套用 `backoffice-ui` 或 `front-site-ui`。第 2 層的版型與第 3 層風格的值必須符合基準。風格的值讓畫面不合格時，改值，基準不放寬。

### 後台

實作或修改後台的畫面（頁面、元件、表單、空狀態、PDF 以外的視覺）時，必須先用 Skill tool 載入這兩個專案 skill，並照它們的流程做：

1. `.claude/skills/impeccable`：設計流程與稽核指令。
2. `.claude/skills/backoffice-ui`：頁面類型、區塊分組、容器、主要動作位置、說明文字、選單與標題。

每一類問題只有一個來源。不得從別處另找答案，也不得照抄既有頁面。

| 問題 | 唯一來源 |
| -- | -- |
| 回饋、防錯、對比、點擊目標、鍵盤等可用性基準 | `usability-baseline` skill |
| 頁面結構與佈局 | `backoffice-ui` skill |
| 色彩、字級、間距、圓角的值 | `DESIGN.md`（ADR-0009） |
| antd 元件的 props、semantic 欄位、token 名稱 | `antd` skill |
| HTML、CSS、瀏覽器支援 | `docs/agents/frontend-guidance.md` |

- 既有頁面與 `backoffice-ui` 不一致時，以 skill 為準。
- 來源之間衝突時，可用性基準以 `usability-baseline` 為準，頁面結構以 `backoffice-ui` 為準，外觀以 `DESIGN.md` 為準。
- `ui-ux-pro-max` 只用來選圖表類型。`design-taste-frontend` 只用於行銷網站，後台不用。
- 純後端、資料層、測試的工作不受此限。

### 前台

實作或修改 `/rent` 的畫面時，必須先載入 `.claude/skills/front-site-ui` 與 `.claude/skills/impeccable`，照 `front-site-ui` 的流程做。前台不套用 `backoffice-ui` 與 `DESIGN.md`。

| 問題 | 唯一來源 |
| -- | -- |
| 回饋、防錯、對比、點擊目標、鍵盤等可用性基準 | `usability-baseline` skill |
| 區塊順序、token 的值、租屋資料的寫法、刊登法規限制 | `front-site-ui` skill |
| 設計流程與稽核指令 | `impeccable` skill |
| 配色對比、字型的繁中子集、無障礙清單 | `ui-ux-pro-max` skill，只查資料 |
| HTML、CSS、瀏覽器支援 | `docs/agents/frontend-guidance.md` |

- 前台用 shadcn/ui 加 Tailwind v4，元件在 `src/components/front/ui/`。不用 antd。
- `design-taste-frontend` 只用於行銷官網。前台是找租屋的工具，不用它。
- `src/app/` 的畫面檔由 commit 前檢查歸給 `backoffice-ui`，所以 commit 前台的頁面時也要載入 `backoffice-ui`，只取得紀錄，不照它的規則做。

### 兩者共用

瀏覽器支援的目標是 Baseline Widely available，較新的功能必須有後備。Skill 清單裡有 `modern-web-guidance:modern-web-guidance` 時，實作畫面前先載入它查對應的指南。沒有時讀 `docs/agents/frontend-guidance.md`。PR 的自動審查會對照這份清單。

另外兩個 skill：

- `antd`：寫 antd 程式碼前，查 props、semantic 欄位與 token。改完後用 `antd lint` 掃已棄用的 API。CLI 由主控安裝，agent 不得自行安裝或升級。
- `react-best-practices`：資料改在 server component 載入，client component 只管互動。

## 操作手冊的文字

寫或修改操作手冊（`docs/manual/`）的文字前，必須先讀 `docs/agents/manual-writing.md`。手冊的圖另見下方「操作手冊的圖」。

## 圖

### 設計圖冊

設計、起草規格或畫架構圖與流程圖前，先讀 `docs/design-atlas/README.md`：目錄列出定案的圖與依據的決定，新設計不得和它們衝突。草案圖與不放圖冊的定案的圖的位置，也寫在那份說明檔。

### 操作手冊的圖

畫或修改操作手冊（`docs/manual/`）的圖前，先讀 `docs/agents/manual-diagrams.md`：用 `diagram-design` skill 畫，套用品牌設定檔 `rent-cloud-admin`，匯出 GitBook 用的 SVG。
