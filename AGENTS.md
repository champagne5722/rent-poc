<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## 語言

commit 訊息、issue 內容與文件一律用繁體中文。程式碼識別字、工具名稱、標籤字串（如 `needs-triage`）維持英文。

### 需求文字的用詞

Spec、ticket 與需求描述的義務詞固定：義務用「必須」，禁止用「不得」，許可用「得」，建議用「建議」並附條件。「應」只用在合約條文。領域詞以 `GLOSSARY.md` 為準：用定義欄的詞，避開 `_Avoid_` 欄的詞。

## 規則來源的分工

開工前先分清楚三處來源，各管各的，不互相複製：

| 來源 | 放什麼 | 在哪裡 |
| -- | -- | -- |
| 跨專案共用核心 | 跨專案通用的核心工作法，以及 PR 的自動把關（`.github/workflows/pm-gate.yml` 鎖定 `champagne5722/pm-core` 的固定版本執行）。自動把關與通用規則以這裡為唯一正本 | 公開的 `champagne5722/pm-core`，說明在 `https://github.com/champagne5722/pm-core/blob/main/pm-gate/skills/pm-core/SKILL.md` |
| 個人工作手冊 | 個人目標底稿、個人憲法（三個 P、產品風險分級、跨 AI 交接）、長報告與畫圖規範、踩雷紀錄 | 私人的 `champagne5722/pm-agent-playbook`，本機安裝在 `~/.claude/home-repo` |
| 這個專案 | 租屋業務規則、領域詞、專案流程與程式碼，以及本專案自己的 skill-flow 檢查 | 本 repo 的 `project.yaml`、`docs/`、`GLOSSARY.md` 與 `scripts/hooks/skill-flow/` |

三處說法衝突時：租屋業務以這個專案為準，跨專案的自動把關以共用核心為準，個人報告格式以個人工作手冊為準。

## 分工

使用者是產品經理，回答產品要做什麼。工程的事由主控決定，技術的選擇列在交給使用者的證明裡。依據是 #698 與 #620 的【定案】留言。

主控只在三種情況停下來找使用者：

1. 缺一個需求的決定，而且地圖與定案留言裡都找不到。
2. 要付費、永久刪除資料或對外發佈之前。永久刪除資料要等使用者說「刪」才刪。對外發佈指讓 repo 與 issue 以外的人看到東西，例如寄信、發訊息給別人、發佈公開網頁。
3. 做完，交證明。

### 用到時才讀

- 合併、併入 `dev` 之前：`docs/agents/practices.md` 的「成果併入 `dev`」。
- 碰到和法律有關的內容：`docs/agents/practices.md` 的「法律題」。
- 改畫面（後台或前台）：`docs/agents/ui.md`。後台與前台的 skill 與設計來源不同，不得混用。
- 查點點簽 API：`docs/agents/environment.md` 的「點點簽 API 文件」。

### 流程的說明

不確定誰啟動哪個 skill、主控何時停下、使用者得下什麼指令、畫圖的答案由誰定與何時問使用者、提問怎麼寫、提案與說明要多詳細，或要查 Linear 舊票與舊對話紀錄時，讀 `docs/agents/workflow.md`。

### 工作做法

主控與子代理開工前，必須讀 `docs/agents/practices.md`。這份文件涵蓋建議前先查證、提問與提案、worktree 與對話的封存、合併與 CI、審閱與結案。

### 證明登記表

向使用者說「做完」、交接，或要新增、更新、查找證明（專案進度、設計圖、demo、出錯紀錄、查核報告）時，讀 `docs/agents/proof-registry.md`：每種證明的成品位置與更新步驟位置都在表裡。改進度表與儀表板的步驟在 `docs/agents/pm-dashboard.md`。登記表由使用者核准才能改。

## Agent skills

### Issue tracker

Issue 追蹤在 GitHub Issues（`champagne5722/rent-poc`），用 `gh` CLI 操作。開票、查票、改票前讀 `docs/agents/issues.md`。此 repo 是公開的，issue 內文與留言不得放密碼、金鑰、token、email 與個資。

### Triage labels

使用預設詞彙：五個標準標籤原樣使用，已建立在 GitHub。詳見 `docs/agents/triage-labels.md`。

### Domain docs

單一 context：repo 根目錄放一份 `GLOSSARY.md` 與 `docs/adr/`。詳見 `docs/agents/domain.md`。

### 接點表

個人工作手冊（`champagne5722/pm-agent-playbook`，本機安裝在 `~/.claude/home-repo`）的憲法是 `https://github.com/champagne5722/pm-agent-playbook/blob/main/AGENTS.md`，只寫跨專案的原則；這個專案的每一步用下表的工具。skill 的位置與規則以 `scripts/hooks/skill-flow/skill-map.json` 為準，這張表不複製它。

新需求或痛點的順序：

1. 先照 `https://github.com/champagne5722/pm-agent-playbook/blob/main/AGENTS.md` 的「三個 P」翻成目標講法，問「這樣對嗎」，並查是否已在規劃中。
2. 使用者說對之後，照「流程第一步卡」與下表選 skill。拆票、決定查核沿用這個專案既有的做法。

| 步驟 | 做什麼 | 這個專案用 |
| -- | -- | -- |
| 目標講法 | 翻成目標講法：主指標、護欄指標、止損條件、不做範圍與完工證據，問「這樣對嗎」 | `https://github.com/champagne5722/pm-agent-playbook/blob/main/AGENTS.md` 的「三個 P」 |
| 查既有規劃 | 這件事是不是已在規劃中 | `wayfinder:map` 標籤的 issue，含 Notes、「還沒定」與 Out of scope 段 |
| 地圖 | 列出一大塊工作要定的決策票 | `wayfinder` |
| 提問釐清 | 一輪問多題，附建議 | `grilling`、`grill-with-docs` |
| 規劃單 | 把討論整理成規格 | `to-spec` |
| 拆票 | 把規劃單拆成可實作的票 | `to-tickets` |
| 術語表與決策紀錄 | 領域詞與決定的來源 | `domain-modeling`：`GLOSSARY.md`、`docs/adr/` |
| 回顧 | 出錯後找流程的洞 | `/retro` |
| 交接 | 換工具、換 repo 時的交接文件 | `handoff` |
| 記需求與進度 | 票、地圖、確認的原話 | GitHub Issues |
| 本機草稿區 | 草稿，不進版本控管 | `.scratch/` |
| 畫面：先查的框架 | 動手前先查現成元件與範例的地方 | 後台：shadcn/ui 的 blocks 與元件；前台：shadcn/ui |
| 畫面：版型 | 頁面類型、分組、主要動作位置（第 2 層） | 後台 `backoffice-ui`；前台 `front-site-ui` |
| 畫面：風格的值 | 色、字、間距、圓角與元件的外觀（第 3 層） | 後台 `DESIGN.md`；前台 `front-site-ui` 的識別色 C（ADR-0102） |
| 畫面：主要裝置 | 點擊目標的下限：滑鼠 24px、觸控 44px | 後台滑鼠、前台觸控 |
| 畫面：自動檢查 | 靜態檢查與渲染後量測的指令、基準檔 | 靜態：`npm run lint`（jsx-a11y）；渲染：`npm run e2e -- e2e/flows/usability.e2e.ts`，基準 `e2e/flows/usability-baseline.json`；分工與已知缺口：`docs/agents/usability.md` |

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

## 操作手冊的文字

寫或修改操作手冊（`docs/manual/`）的文字前，必須先讀 `docs/agents/manual-writing.md`。手冊的圖另見下方「操作手冊的圖」。

## 圖

### 設計圖冊

設計、起草規格或畫架構圖與流程圖前，先讀 `docs/design-atlas/README.md`：目錄列出定案的圖與依據的決定，新設計不得和它們衝突。草案圖與不放圖冊的定案的圖的位置，也寫在那份說明檔。

### 操作手冊的圖

畫或修改操作手冊（`docs/manual/`）的圖前，先讀 `docs/agents/manual-diagrams.md`：用 `diagram-design` skill 畫，套用品牌設定檔 `rent-cloud-admin`，匯出 GitBook 用的 SVG。

## 雲端對話

這個專案的所有工作一律在使用者的 Mac 上跑，包含查資料、讀倉庫、對齊需求與整理草稿。原因：雲端對話沒有正確執行 skill（使用者 2026-12-23）。發現自己在雲端時，停下，請協調者改派到 Mac。

把關分兩處執行：

- 跨專案的硬閘門：每個 PR 由 GitHub Actions 的 `PM Gate`（`pm-core` v4）自動執行。
- 本專案的 `skill-flow`：受保護檔案只在 Mac 上修改，commit 前檢查在 Mac 上執行；PR 的 CI 再核對 commit 的載入紀錄。
