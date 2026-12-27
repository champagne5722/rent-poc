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
| 跨專案共用四關引擎 | 跨專案通用的四關自動把關（`.github/workflows/gates.yml` 鎖定 `champagne5722/four-gates-engine` 完整 SHA 執行） | `champagne5722/four-gates-engine` |
| 個人工作流程手冊 | 四項個人目標與記分板、專案清單、每週帳本、踩雷紀錄、正式報告與畫圖規範 | `champagne5722/ceo-workflow-playbook` |
| 這個專案 | 租屋業務規則、設計系統、領域詞與程式碼 | 本 repo 的 `project-gate.json`、`DESIGN.md`、`docs/agents/ui.md`、`GLOSSARY.md`、`changes/` |

三處說法衝突時：租屋業務與外觀以這個專案為準，跨專案自動把關以四關引擎為準，個人報告與目標記分以個人工作流程手冊為準。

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

## 四關把關與雲端執行（2026-12-27 統一版）

本專案統一採用跨專案共用的四關引擎（`champagne5722/four-gates-engine`，透過 `.github/workflows/gates.yml` 鎖定完整 SHA 執行）與專案設定 `project-gate.json`：

- **必讀知識正本（`must_cite`）**：大改動必須引用 `DESIGN.md`、`docs/agents/ui.md`、`GLOSSARY.md` 並記錄真實 SHA-256 指紋；知識檔一改，必須重新確認目標與方向。
- **交件位置**：依 `changes/templates/` 填寫 `changes/current/`（同一個 `change_id`，大改動須綁定開著的 `handoff_issue` 並更新頂樓 7 欄接力卡）。
- **跨模型盲審**：事前驗屍（第 1 段）與最終交付盲審（第 2 段）皆須由另一家模型獨立執行，不可自己審自己。
- **雲端實作預設**：個人軌道實作一律經雙軌守門員派進個人 Claude 雲端執行，避免消耗本機效能；原本的本機 `skill-flow` 與 `pm-core` 已退役。
- **30 萬內文換棒**：跨大階段、單棒讀寫達 15–20 檔、接近 25–30 萬內文或自動壓縮後，推送分支並覆蓋更新議題頂樓 7 欄接力卡後換棒。
