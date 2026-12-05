# 交付檢查盤點 B：非 Matt 的 skill，與主控沒有 skill 的動作

票號：#606。日期：2026-12-05。讀取範圍都是本機檔案與 `gh` 的唯讀查詢。沒有改任何檔案，除了這份報告。沒有印出 `.claude/settings.local.json`。

判斷標準：找不到明確的程式判斷就寫「沒有」。「有，查做了什麼」表示程式看得到工人做過的事或產出物。「只查載入」表示只看 skill 有沒有被載入。

## 結論

1. 非 Matt 的 skill 裡，只有 `diagram-design` 在「手冊的圖，由派工的子代理畫」這一條路徑上有查做了什麼的檢查。其他路徑（主控自己畫、圖冊的圖、對話內送的圖）都沒有。
2. `backoffice-ui` 與 `impeccable` 只在 commit 時查載入。`antd` 與 `react-best-practices` 完全沒有檢查，也不在對照表 `skill-map.json` 裡。`eli5` 沒有檢查。
3. 主控自己做的動作，幾乎都沒有程式檢查。`land.sh` 查 CI 與分支，但不查審查、驗收條件、票的連結。進度試算表、設計圖冊、demo 推送、交接、記憶檔、ADR 與術語表更新，都靠主控記得做。
4. 所有 hook 只掛在 Bash、Edit、Write、Agent 這類工具。MCP 工具（`show_widget`、`publish_files`、Sheets 寫入、`start_session`）沒有任何 hook。`SendUserFile` 在 hook 設定裡也沒有出現。
5. 三種證明都沒有自動產生或自動比對。最明顯的例子：demo 比 `dev` 落後 54 個 commit，沒有任何東西提醒；「用 grilling 與 domain-modeling 把定案寫進 ADR 與術語表」查不到任何一條檢查會發現它沒做（`docs/adr` 最新仍是 0101，`GLOSSARY.md` 沒有「委託租賃」，#586、#587 仍開著）。

## 總表

| 動作或 skill | 有沒有檢查 | 漏做會不會被發現 | 最大的缺口 |
|---|---|---|---|
| diagram-design | 有，查做了什麼（只限派工的子代理畫 `docs/manual` 的圖） | 手冊的圖會；其他圖不會 | 圖冊與對話送的圖不在受保護路徑，主控自己畫的圖不受完成檢查 |
| eli5 | 沒有 | 不會 | 要求「給外行人看」時，沒有任何東西檢查它被用過 |
| impeccable | 只查載入（只限改 `DESIGN.md`、`PRODUCT.md`） | 改畫面時漏載入不會被發現 | AGENTS.md 要求改畫面必須載入，hook 只查 `backoffice-ui`；`detect` 指令不留紀錄 |
| backoffice-ui | 只查載入；程式碼結果有部分 ESLint 規則與守門測試 | 載入漏掉會在 commit 被擋；10 步流程與 checklist 回答不會 | 步驟 2 到 4、8 只在思考中，沒有證據 |
| antd | 沒有 | 不會 | `antd lint` 不在 CI 也不在 hook，skill 不在對照表 |
| react-best-practices | 沒有 | 不會 | server 與 client component 的分工沒有任何檢查 |
| 1 派工 | 有，查做了什麼（只限 Agent 與 Task 工具） | 格式錯會；用 `start_session` 開工作對話不會 | 派工閘門只查格式與前置，不查範圍與完成條件 |
| 2 核對並併入 PR | 有，查做了什麼（CI 狀態、分支、tree）；其餘沒有 | 審查結果、驗收條件、`Closes #` 漏看不會被發現 | `land.sh` 不查 AI 審查，也繞過 `gh pr merge` 的閘門 |
| 3 更新進度 | 沒有 | 不會 | GitHub 到 Sheets 全靠手動，沒有自動同步 |
| 4 更新設計圖冊 | 沒有 | 不會 | 「過期」沒有定義，三件事（README、index.html、發佈）沒有一致性檢查 |
| 5 推 demo | 有，查做了什麼（只有 `demo` 分支的 CI 與部署） | 沒有人推就不會被發現 | 什麼時候推沒有規則，`dev` 領先 `demo` 54 個 commit 沒有提醒 |
| 6 定案後改 ADR、術語表、規格、票 | 只查載入（改 ADR 或 `GLOSSARY.md` 時查 `domain-modeling`） | 沒做不會被發現 | 沒有東西檢查「定案之後有沒有做」 |
| 7 交接 | 沒有 | 不會；下一任靠自己讀 | 交接文件內容與 GitHub 現況沒有比對 |
| 8 記憶檔與共用筆記 | 沒有 | 不會 | 筆記資料夾不是 git 版本庫，沒有版本與稽核紀錄 |
| 9 直接給使用者的東西 | 沒有 | 不會 | MCP 工具與 `SendUserFile` 沒有 hook |
| 10 對話長度與壓縮後重載 | 沒有 | 不會 | SessionStart 的 matcher 不含 compact，長度只靠記憶檔的文字規則 |

## 第一部分：非 Matt 的 skill

通用背景（各節共用）：

- 對照表 `scripts/hooks/skill-flow/skill-map.json` 的 `skills` 列出 27 個 skill。其中有 `diagram-design`、`eli5`、`backoffice-ui`、`impeccable`。沒有 `antd`、`react-best-practices`、`design-system`、`ui-ux-pro-max`、`design-taste-frontend`。依據：用 python 列出 `skills[].name`，並對 `antd|react-best` 做 grep，在 `scripts/hooks/skill-flow/*.mjs` 與 `skill-map.json` 沒有命中。
- `enforce` 是 `true`（`skill-map.json` 最上方，README.md 第 24 行）。
- 載入紀錄只看發出者自己（README.md 第 329 行：「載入以發出者自己為準，子代理不能借主控的載入」）。
- 完成檢查在沒有 `agent_id` 時不記（README.md 第 169 行：「事件沒有 `agent_id`（例如主控自己的 Stop）時不記」），所以主控自己做的事不經完成檢查。
- 對照表以外的 skill 名稱，派工閘門的行為：README.md 第 55 行寫「skill 名稱不在對照表：列出最接近的名稱…」。我沒有實測，但從文字看，派工寫 `skill：antd` 可能被擋，只能寫 `skill：none，理由`。這一點沒有驗證。

### 1. diagram-design

必須用的情況：

- AGENTS.md 第 70 行：「畫或修改操作手冊（`docs/manual/`）的圖前，先讀 `docs/agents/manual-diagrams.md`：用 `diagram-design` skill 畫，套用品牌設定檔 `rent-cloud-admin`，匯出 GitBook 用的 SVG。」
- `skill-map.json` 的 `checkpoints.diagram.note`：「成品或解釋內容用到圖，必須用 diagram-design。」README.md 第 328 行同。
- 設計圖冊 README（共用筆記內，未收入 repo，第 18 行）：「圖用 `diagram-design` skill 畫。」

原檔主要步驟與留下的證據（SKILL.md 共 387 行，只列會留下證據的）：

| 步驟（原檔位置） | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| 第 0 節：檢查風格指南是否為預設，否則問使用者（SKILL.md 第 17 到 31 行）。專案用 repo 根目錄的 `.diagram-design` 標記略過（`manual-diagrams.md` 第 18 行） | 載入紀錄；品牌設定檔是否安裝在 `~/.diagram-design/profiles/` | 沒有（間接：只在 `docs/manual` 的圖，檢查來源檔含設定檔的 3 種顏色） | README.md 第 165 行：「這是間接判斷，程式查不到品牌設定檔是否已安裝，也查不到 skill 是否讀了它」 |
| 第 3 節：說明圖型、尺寸、刪掉的內容後才畫（SKILL.md 第 148 行「Confirm before drawing」）。專案改成「寫在回報的第一行」（`manual-diagrams.md` 第 20 行） | 回報第一行 | 沒有 | README.md 第 271 行：「繪圖前用一則短訊息說明：靠主控看，查不到」 |
| 第 10 節步驟 1 到 3：複製範本、改成單一 `.html` | 來源檔 `.html` | 有，查做了什麼 | README.md 第 164 行、第 272 行：報告必須寫出來源檔，檔案必須存在 |
| 第 10 節步驟 5：轉預覽 PNG 並看圖，找缺陷；跑 `verify_geometry.py` | `tool-run` 紀錄 | 有，查做了什麼（執行過，最後一次沒有問題）；「看圖」沒有 | README.md 第 163、273 行 |
| 第 9 節：品味檢查清單，跑 `self_check.py` | `tool-run` 紀錄 | 有，查做了什麼（執行過，最後一次沒有問題）；逐項勾選沒有 | README.md 第 163、274 行 |
| 第 12 節：匯出 SVG、PNG、PDF | 匯出檔 | 有，查做了什麼 | README.md 第 275 行：報告必須寫出匯出檔，檔案必須存在 |
| 專案規則：只看預覽圖，說得出每個角色與節點（`manual-diagrams.md` 第 79 行） | 回報文字 | 沒有 | 查過，沒有程式判斷 |
| 變更圖的來源檔或匯出檔（`docs/manual/assets/diagrams/*`）前先載入 | 載入紀錄 | 只查載入 | `skill-map.json` 的 `protectedFiles` 兩項「圖的來源檔」「圖的匯出檔」，owner 是 `diagram-design`；README.md 第 328 行 |

檢查適用範圍的限制（保守判斷）：

- 完成檢查只在派工指令的 `skill：` 含 `diagram-design` 的子代理回報時執行。主控自己畫圖不經過。
- 受保護路徑只有 `docs/manual/assets/diagrams/*`。設計圖冊的圖在共用筆記的圖資料夾，不在這個路徑，所以沒有載入檢查。對話內送給使用者的 PNG 也沒有（交接文件 v13（未收入 repo）第 13 行：「架構用 `diagram-design` 畫圖，`SendUserFile` 送 PNG」）。
- 手寫腳本產生圖時被擋下（README.md 第 166 行），這一項有。
- 交接文件 v13（未收入 repo）第 79 行記載：完成檢查把 `diagram-design` 的子代理當成實作票，要求測試與 PR。這代表完成檢查對非手冊的圖會誤判，我沒有查原因。

現在有沒有檢查：有，查做了什麼。限手冊的圖，且限派工的子代理。

### 2. eli5

必須用的情況：

- `skill-map.json` 的 `eli5.criteria`：「要用圖向外行人解釋一個主題時，用 `eli5`。」「同時要產出可保留的圖時，`eli5` 與 `diagram-design` 都選。」
- CLAUDE.md（全域）：「使用者要『用圖解釋』『ELI5』『給外行人看的說明』時，用 `eli5` skill。」
- 注意：交接文件 v13（未收入 repo）第 13 行記載使用者的原話：只是要說明時「不會做成品，會用 skill 畫圖和在對話中做介面」。

原檔主要步驟（`~/.claude/skills/eli5/SKILL.md` 共 10 行）：只有一步：「Explain like I'm someone who knows nothing about this topic, using a HTML artifact with big pictures and few words.」

| 步驟 | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| 產出一份大圖少字的 HTML 說明 | 一個 HTML 檔或 artifact | 沒有 | README.md 第 291 行：「靠主控看。圖用到時，檢查點閘門要求載入 `diagram-design`。說明是否淺白靠主控看」 |

補充：檢查點閘門要求載入 `diagram-design` 的條件是修改受保護路徑的圖檔。沒有任何東西在使用者要求「外行人看得懂」時檢查 `eli5` 被載入。

現在有沒有檢查：沒有。

### 3. impeccable

必須用的情況：

- AGENTS.md 第 42 到 45 行：「實作或修改任何前端畫面…時，必須先用 Skill tool 載入這兩個專案 skill，並照它們的流程做：1. `.claude/skills/impeccable`：設計流程與稽核指令。2. `.claude/skills/backoffice-ui`…」
- `skill-map.json` 的 `protectedFiles`：`DESIGN.md`、`PRODUCT.md` 的 owner 是 `impeccable`。

原檔主要步驟（SKILL.md 共 87 行，第 17 到 23 行 Setup）與證據：

| 步驟 | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| Setup 1：每個對話跑一次 `impeccable context` | 指令輸出（不記錄） | 沒有 | README.md 第 286 行：「指令不記錄」 |
| Setup 2：載入請求對應的 playbook，先看現有畫面 | 讀檔紀錄 | 沒有 | README.md 第 287 行：「查不到」 |
| Setup 3：改 UI 前讀 `reference/craft-floor.md` | 讀檔進載入紀錄，但不分是哪份 reference | 沒有 | README.md 第 288、289 行：「讀檔記載入紀錄，但不查是哪一份 reference」 |
| 被要求時跑 `pin`、`hooks`、`doctor`；改 `DESIGN.md` 或 `PRODUCT.md` | 載入紀錄 | 只查載入（限這兩個檔） | README.md 第 290 行；`protected-gate.mjs` 掛在 PreToolUse Bash |
| 稽核指令 `detect`（由 `backoffice-ui` 步驟 5 與 9 呼叫） | 指令輸出 | 沒有 | README.md 第 280、284 行：「指令不記錄」 |

關鍵缺口：AGENTS.md 要求改任何前端畫面都必須載入 `impeccable`，但受保護路徑「畫面檔」的 owner 只有 `backoffice-ui`（`skill-map.json` `protectedFiles` 第三項）。所以改畫面時，`impeccable` 沒有載入也不會被擋。

現在有沒有檢查：只查載入，且只限改 `DESIGN.md` 與 `PRODUCT.md`。畫面的部分沒有。

### 4. backoffice-ui

必須用的情況：

- AGENTS.md 第 42 到 47 行（同上），第 51 行：「頁面結構與佈局：唯一來源 `backoffice-ui` skill」。
- 受保護路徑「畫面檔」：`src/app/**/*.tsx`、`src/app/**/*.css`、`src/components/**/*.tsx`，owner `backoffice-ui`（`skill-map.json`）。

原檔主要步驟（SKILL.md 第 29 到 53 行，共 10 步）與證據：

| 步驟 | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| 1 載入 `impeccable`，跑 `context` | 載入紀錄 | 只記錄，不要求 | README.md 第 276 行：「查得到（只記錄）」 |
| 2 判定頁面類型，寫出「這一頁是〈類型〉」 | 回報文字 | 沒有 | README.md 第 277 行 |
| 3 列出區塊、關聯度、容器 | 回報文字 | 沒有 | README.md 第 278 行 |
| 4 套用核心規則，寫出改動清單 | 回報文字 | 沒有 | README.md 第 279 行 |
| 5 改之前跑 `detect` 記基準 | 指令輸出 | 沒有 | README.md 第 280 行 |
| 6 修改程式 | commit | 只查載入 | README.md 第 281 行：commit 前檢查，改畫面檔前必須載入 `backoffice-ui` |
| 7 跑 `npm run lint` 與守門測試 | `tool-run` 紀錄、CI | 部分有：被指派 `implement` 時，測試必須通過；lint 不記錄。CI 的 `static` 與 `test` 會跑 ESLint 規則與守門測試 | README.md 第 282 行；`.github/workflows/ci-deploy.yml` 第 90 到 97 行與第 136 到 138 行；`eslint-rules/ui-card-needs-title.mjs`、`ui-detail-header-no-primary.mjs`、`no-inline-style.mjs`，`src/lib/ui-structure/` 下的 `page-shell.guard.test.ts`、`steps.guard.test.ts`、`tabs.guard.test.ts`、`css-style.guard.test.ts` |
| 8 回答 `references/checklist.md` | 回報文字 | 沒有 | README.md 第 283 行 |
| 9 再跑 `detect` 比較 | 指令輸出 | 沒有 | README.md 第 284 行 |
| 10 `critique` 等收尾 | 無 | 沒有 | README.md 第 285 行 |

補充：

- 結構規則有一部分變成 ESLint 規則與守門測試，這是少數「查程式碼結果」的檢查。我只讀了檔名與 `eslint.config.mjs` 的註解（第 14 到 16 行：「條目編號對應 backoffice-ui 的 references/checklist.md」），沒有逐條對照 checklist 有多少條被機制涵蓋。
- 受保護路徑不含 `src/components/**/*.module.css`。畫面的 CSS Modules 在 `src/components` 時，載入檢查不涵蓋。這一點是從 `skill-map.json` 的 glob 推論，沒有實測。
- README.md 第 406 行：`backoffice-ui` 的 SKILL.md 超過 9,800 字元，程式不交付全文，只給位置要求先讀。這代表子代理有沒有讀全文，靠自己。

現在有沒有檢查：載入是「只查載入」（commit 時）。結果有一部分「有，查做了什麼」（CI 的 ESLint 規則與守門測試）。10 步流程本身沒有。

### 5. antd

必須用的情況：

- AGENTS.md 第 53 行：「antd 元件的 props、semantic 欄位、token 名稱：唯一來源 `antd` skill」。
- AGENTS.md 第 65 行：「`antd`：寫 antd 程式碼前，查 props、semantic 欄位與 token。改完後用 `antd lint` 掃已棄用的 API。CLI 由主控安裝，agent 不得自行安裝或升級。」

原檔主要步驟（`.claude/skills/antd/SKILL.md` 共 200 行）與證據：

| 步驟 | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| Setup：`which antd`，找不到就停下回報（第 40 到 46 行） | 無 | 沒有 | 查過，沒有 |
| 寫程式前 `antd info`、`antd demo`、`antd semantic`、`antd token`（第 62 到 83 行，Key Rules 1） | 指令輸出（不記錄） | 沒有 | `tool-run-recorder.mjs` 只記測試、型別檢查、`self_check.py`、`verify_geometry.py`、`gh pr create`（README.md 第 139 行） |
| 改完後 `antd lint <檔案> --only deprecated --format json`（第 57 行、Key Rules 5） | 指令輸出（不記錄） | 沒有 | `ci-deploy.yml` 的 `static` 只跑 `tsc --noEmit` 與 `npm run lint`（第 91、97 行）；grep `antd lint` 在 workflows 與 `package.json` 沒有命中 |
| 不得執行 `antd bug`、`antd upgrade` | 指令 | 沒有（只靠 SKILL.md 的 `allowed-tools` 清單） | 第 8 到 22 行 |

現在有沒有檢查：沒有。

### 6. react-best-practices

必須用的情況：AGENTS.md 第 66 行：「`react-best-practices`：資料改在 server component 載入，client component 只管互動。」SKILL.md 第 14 到 20 行的 When to Apply：寫 React 元件、資料抓取、審查、重構。

原檔主要步驟：沒有流程。是 70 條規則的參考（第 23 到 131 行分 8 類），第 132 行起 How to Use 說讀個別規則檔。

| 步驟 | 留下的證據 | 現在有沒有檢查 | 依據 |
|---|---|---|---|
| 寫或審查 React 與 Next.js 程式時對照規則 | 無 | 沒有 | 不在對照表；`.github/pr-review-prompt.md` 的依據只有 `AGENTS.md`、`implementing.md`、`frontend-guidance.md` 等（第 3、29 行），不含這個 skill |

現在有沒有檢查：沒有。

### 7. AGENTS.md「UI/UX skills」一節的其餘規定

| 規定（AGENTS.md 位置） | 現在有沒有檢查 | 依據 |
|---|---|---|
| 色彩、字級、間距、圓角的值只來自 `DESIGN.md`（第 52 行） | 部分：`no-inline-style` 的 ESLint 規則、`css-style.guard.test.ts`；PR 自動審查的清單與 `DESIGN.md` 衝突時以 `DESIGN.md` 為準（`pr-review-prompt.md` 第 56 行） | 檔名與註解；我沒有讀規則內容 |
| HTML、CSS、瀏覽器支援只來自 `docs/agents/frontend-guidance.md`（第 54、61 行） | 有，查做了什麼，但不是必要檢查：PR 自動審查對 `.tsx`、`.css` 的 diff 逐條對照（`pr-review-prompt.md` 第 44 行） | `pr-review.yml` 第 4 到 7 行：沒有金鑰或額度用完就略過，`continue-on-error`；標籤 `skip-ai-review` 略過（第 63 行） |
| `ui-ux-pro-max` 只選圖表類型、`design-taste-frontend` 不用於後台（第 58 行） | 沒有 | 兩者不在對照表 |
| 載入 `modern-web-guidance`（第 61 行） | 沒有 | 不在對照表 |
| 純後端、資料層、測試不受此限（第 59 行） | 不適用 | |

## 第二部分：主控自己做、沒有 skill 的動作

總覽事實（hook 掛在哪些工具上）：

依據 `.claude/settings.json` 的 hooks 區段：

| 事件 | matcher | 程式 |
|---|---|---|
| SessionStart | `startup|resume|clear` | `session-start-check.mjs` |
| PreToolUse | `Bash` | `guard-heavy.sh`；`protected-gate.mjs` |
| PreToolUse | `Agent|Task` | `dispatch-gate.mjs` |
| PreToolUse | `SubagentHandback` | `completion-gate.sh` |
| PreToolUse | `Bash|Edit|Write|MultiEdit|NotebookEdit` | `artifact-gate.mjs`；`checkpoint-gate.mjs` |
| PostToolUse | `Read|Skill`；`Bash` | `load-recorder.mjs`；`tool-run-recorder.mjs` |
| PostToolUseFailure | `Bash` | `tool-run-recorder.mjs` |
| Stop、SubagentStop | 無 matcher | `completion-gate.sh` |
| UserPromptSubmit | 無 matcher | `skip-flow.mjs` |
| SubagentStart | 無 matcher | `mark-worker.mjs` |

結論：沒有任何 matcher 含 `mcp__`、`SendUserFile`、`SendMessage`。用 grep 搜 `start_session|mcp__|SendMessage|show_widget|SendUserFile|publish_files`，在 `scripts/hooks/` 的非測試程式沒有命中。全域 `~/.claude/settings.json` 的 hook：只有 `mcp__linear.*__save_(issue|document)` 的 STE 檢查（PreToolUse）、`Write|Edit|MultiEdit` 的 STE 檢查（PostToolUse，範圍見 `~/.claude/ste100/lint-scope.txt`，排除 `*/memory/*`、`*/.claude/*`、`*/docs/research/*`），以及送往 `localhost:8765` 的 `curl` 事件轉送，沒有一條檢查流程內容。

### 動作表

| 動作 | 現在照哪份文件或腳本做 | 做完留下什麼證據 | 有沒有檢查 | 依據 | 漏做時現在怎麼被發現 |
|---|---|---|---|---|---|
| 1 派工給子代理或工作對話 | AGENTS.md 第 80、81 行；`scripts/hooks/skill-flow/dispatch-template.md`；派工共通規則 v10（共用筆記，未收入 repo）；交接文件 v13（未收入 repo）第 67 行（Agent 工具、`model: sonnet`、`isolation: worktree`） | `assignments.jsonl` 與判斷紀錄（`.claude/skill-flow-loads/`）；子代理回報；PR | 有，查做了什麼，但限 Agent 與 Task 工具 | README.md 第 132 行（`dispatch-gate.mjs`）、第 345 到 365 行（前置檢查：研究、原型、規格必須掛在地圖或規格底下）；settings.json 第一個 `Agent|Task` matcher | 派工指令缺 `skill：` 行、缺 SKILL.md 位置、缺報告位置、缺票號會被擋。用 `mcp__ccd_session__start_session` 開工作對話時沒有 hook（查過，沒有）。派工指令的範圍、完成條件、派工共通規則 v10 有沒有被附上，沒有檢查 |
| 2 核對 PR 並併入 | `land.sh`（共用筆記的腳本，未收入 repo），它呼叫 `pr-wait.sh` 與 `collect.sh`；交接文件 v13（未收入 repo）第 66 行 | 推到 `dev` 的合併 commit；終端輸出「LANDED」 | 部分有，查做了什麼：`land.sh` 的檢查如下。其餘靠主控 | 見下一段 | PR 沒有「驗收條件對照」、沒有 `Closes #`、AI 審查有退回項：不會被發現 |
| 3 併入之後更新進度 | `pm-dashboard/README.md` 第 51 到 88 行 | Sheets「功能」「規格」「在途」的儲存格與「最後更新日」；儀表板上「示範站停在…」那一行 | 沒有 | 見下一段 | 不會。只有人看 Sheets 才知道 |
| 4 更新設計圖冊 | 設計圖冊 README（共用筆記，未收入 repo） 第 13 到 20、42 到 48 行 | 設計圖冊 README（共用筆記，未收入 repo） 的目錄與更新紀錄、`index.html`、artifact 新版本 | 沒有 | 見下一段 | 不會 |
| 5 推 demo | `docs/deployment.md`（我沒有讀）；`.github/workflows/ci-deploy.yml` | `demo` 分支的 commit；GitHub Actions 的 run | 有，查做了什麼，限 `demo` 分支的 CI 與部署 | `ci-deploy.yml` 第 244 到 245 行 | 不會 |
| 6 定案後改 ADR、術語表、規格、票 | `docs/agents/domain.md`；交接文件 v13（未收入 repo）第 64 行；`domain-modeling` skill | `docs/adr/` 新檔、`GLOSSARY.md` 變更、票的留言與關閉、地圖 #583 的「Decisions so far」 | 只查載入（改 ADR 或 `GLOSSARY.md` 的 commit 前）；沒做這件事本身沒有檢查 | README.md 第 247 行；`skill-map.json` `protectedFiles` 的 `GLOSSARY.md`、`ADR` | 不會 |
| 7 交接 | `skill-flow/README.md` 第 41、42 行；交接文件 v13（未收入 repo）第 84 到 91 行；`pm-dashboard/README.md` 第 42 到 49 行 | 共用筆記的交接文件；Sheets「在途」 | 沒有 | 查過，hook 與 CI 都沒有 | 不會 |
| 8 寫記憶檔與共用筆記 | 記憶 `shared-notes-location`（`MEMORY.md` 索引） | `~/.claude/projects/.../memory/*.md`；共用筆記 | 沒有（STE 檢查排除 `*/memory/*`） | `lint-scope.txt`；共用筆記不是 git 版本庫（`git rev-parse` 回報不是版本庫） | 不會 |
| 9 直接給使用者的東西 | AGENTS.md「Skill 對照表」只管派工；交接文件 v13（未收入 repo）第 13 行（`SendUserFile` 送 PNG、`show_widget` 畫介面） | 對話內容、PNG、artifact | 沒有 | settings.json 沒有任何 `mcp__`、`SendUserFile` matcher | 不會 |
| 10 對話長度 | 記憶 `controller-handoff-line-400k`；交接文件 v13（未收入 repo）第 3 行 | 交接文件 | 沒有 | 見下一段 | 不會 |

#### 動作 2 的細節：`land.sh` 做了哪些檢查

`land.sh`（16 行）呼叫 `pr-wait.sh` 與 `collect.sh`。

程式會做的：

- `land.sh` 第 9 到 10 行：PR 的 head 不含最新 `origin/dev` 就 `gh pr update-branch`，最多追 3 輪。
- `pr-wait.sh` 第 8 行：PR 是 draft 就退出。第 10 行：head 變了就退出。第 11 到 15 行：等 `check`、`image`、`skill-flow-protected-files` 都有結論，三者必須 SUCCESS。第 6 行：最多等 240 次，每次 30 秒。
- `collect.sh` 第 9 行（非 draft）、第 11 行（base 是 `dev`）、第 12 行（分支名相符）、第 15 與 18 行（三個檢查必須 SUCCESS）、第 20 行（head 含最新 `origin/dev`）、第 26 行（合併結果的 tree 與 PR head 的 tree 相同）、第 27 行（推到 `dev`）。

程式不做的（查過，沒有）：

- 不查 `ai-review`（`pr-review.yml` 的審查結果；該 workflow 不是必要檢查）。
- 不查 PR 本文有沒有「驗收條件對照」、有沒有 `Closes #<n>`。這兩項只在 交接文件 v13（未收入 repo）第 66 行寫「主控自己核對」。
- 不查改動的檔案範圍。
- 不關票，不更新 Sheets，不更新圖冊，不刪 worktree 以外的東西。
- 繞過 `gh pr merge`：`land.sh` 直接 `git push origin $M:refs/heads/dev`。`checkpoint-gate` 的合併前檢查只認 `gh pr merge` 與 `gh api .../pulls/<n>/merge`（`merge-check.mjs` 第 20 行；README.md 第 342 行明寫：「在本機合併再直接推送到 `dev` 的做法不經過這個檢查」）。`collect.sh` 第 16 行註解承認直接推 `dev` 會繞過分支保護，所以自己查 `skill-flow-protected-files`。

#### 動作 3 的細節：併入之後更新進度

- GitHub 的票怎麼關：PR 本文寫 `Closes #<n>`，PR 併入後 GitHub 自動關。我查了 #537：PR 598 的 `closingIssuesReferences` 是 537，PR 併入時間 2026-12-03T20:43:41Z，票關閉時間 20:43:43Z，兩秒內。所以走 `land.sh` 的 PR 也會觸發自動關票。這依賴 PR 本文有 `Closes #<n>`，沒有檢查。
- 手動關票（`gh issue close`）會經過 `checkpoint-gate`：必須載入 `wayfinder`、`implement`、`implement-spec`、`code-review` 其中之一（README.md 第 326 行）。自動關票不經過。
- 子票的數字怎麼來：`gh api graphql` 查 `subIssuesSummary{total completed}`（`pm-dashboard/README.md` 第 59 行）。我查 #416 得到 `{"completed":11,"total":43}`，與 交接文件 v13（未收入 repo）第 49 行的「11/43」一致。GitHub 會自己算，不需要人算。
- 進度試算表（Sheets「rent-poc 專案管理」）：README 寫「三個分頁」不準確，實際有五個：功能、規格、定義、在途、已結束（`pm-dashboard/README.md` 第 27 到 35 行）。更新者是主控（第 48 行：「使用者不改 Sheets，改資料的人是主控」），用 Docs 連接器的 `update`（第 88 行）。更新時點是「規格發佈、拆票完成、成果併入 `dev`、主控交接」（第 55 行）。
- 儀表板怎麼讀：每次開啟，直接讀 Sheets 的「功能」「規格」（README 第 20、53 行）。不讀「在途」「已結束」。
- 有沒有自動同步：沒有。README 第 53 行：「進度只走一個方向：GitHub 的票，到 Sheets，再到儀表板」，第一段箭頭是人手。查過 `.github/workflows/`（三個檔）與 `scripts/hooks/`，沒有寫 Sheets 的程式。
- 儀表板上「示範站停在…」是固定文字，不在 Sheets（README 第 86 行），也是手動換。

#### 動作 4 的細節：設計圖冊

- 誰畫：主控派子代理或自己用 `diagram-design` 畫（README 第 18 行）。圖的來源檔在共用筆記的圖資料夾。
- 誰發佈：主控。步驟：複製 `index.html` 與 PNG 到暫存資料夾，`get_artifact` 取版本，`publish_files` 發佈（README 第 46 到 48 行）。
- 什麼情況算過期：README 沒有定義過期。規則 5（第 17 行）只要求「每次換圖、加圖、改狀態，都必須做三件事：改 README 的目錄與更新紀錄、改 `index.html`、重新發佈頁面」。「設計改了但圖沒換」沒有被定義，也沒有東西偵測。
- 有沒有檢查：沒有。圖冊的 artifact 版本號是 `1796463695-6b85`，換算約 2026-12-05 17:41:35，與 設計圖冊 README（共用筆記，未收入 repo） 與 `index.html` 的修改時間（Dec 5 17:41）一致。這是我查到的對應，不是程式檢查。
- 還有未解的事：交接文件 v13（未收入 repo）第 27 行寫「對話內的畫面示意把已委託物件的『委託業者』按鈕藏起來，這與 D-06 不符，要改」。這是主控自己記下的不一致，沒有檢查會偵測它。

#### 動作 5 的細節：推 demo

- 什麼時候推：沒有規則。記憶 `dev-demo-branch-model` 寫「斷點才推 demo 並回報」，我只讀了 `MEMORY.md` 索引那一行，沒有讀內文。
- 誰推：主控。`ci-deploy.yml` 只在 push `demo` 時部署（第 244 行：`github.ref == 'refs/heads/demo'`）。
- 正在跑的版本怎麼查：`git log -1 --format=%cI origin/demo`（`pm-dashboard/README.md` 第 77 行）。我用 `gh api` 查：`demo` 在 `151e66b1`（2026-12-03T07:22:14Z），`dev` 在 `1c676a74`（2026-12-03T20:43:37Z），`compare demo...dev` 的 `ahead_by` 是 54。
- 有沒有檢查：只有部署時的 CI（第 244 到 245 行：`check` 與 `image` 都必須 success）與部署後的健康檢查（第 374 到 375 行：`/api/health`）。沒有「demo 落後 `dev` 多少」的提醒，也沒有「Cloud Run 實際跑的版本等於 `demo` 分支」的檢查。

#### 動作 6 的細節：定案後改決策紀錄、術語表、規格與票

- 做法：交接文件 v13（未收入 repo）第 64 行：用 `wayfinder`，再用 `grilling` 與 `domain-modeling` 解 #586 與 #587，定案寫進 ADR（下一個編號 0102）與 `GLOSSARY.md`，派 Sonnet 開文件 PR，用 `land.sh` 併入，再關票，更新地圖 #583。
- 現況（2026-12-05 查）：`gh api` 回報 `dev` 的 `docs/adr` 最後一個檔是 `0101-listing-is-built-on-rental-unit-lister-by-legal-qualification.md`；`GLOSSARY.md` 對「委託租賃」的 grep 沒有命中；`docs/adr/` 只有 `0030` 與 `0101` 兩個檔含「委託租賃」；#585、#586、#587、#583 的狀態都是 OPEN（#585 最後更新 2026-12-05T09:15:49Z，#586 與 #587 最後更新 2026-12-03T17:18Z）。這證實「這件事沒有做」。
- 檢查：
  - 改 `GLOSSARY.md` 或 `docs/adr/*.md` 的 commit 前，必須載入 `domain-modeling`（README.md 第 247 行，`protectedFiles`）。這只有「改了才查」，「該改卻沒改」沒有任何東西查。
  - 使用者也說過（交接文件 v13（未收入 repo）第 19 行）「這些錯誤我不想要一直抓出來，都寫成檢查」，同一個交接檔第 26 行記載機制「還沒接上 hook」，我沒有讀定案簿說明檔，不確定現況。
  - `wayfinder` 的完成檢查（README.md 第 151 行）只查地圖 issue 的建立與 `grilling`、`domain-modeling` 的載入，不查 ADR 與術語表有沒有寫。
- 受影響的規格與票：沒有任何東西從 ADR 或術語表的變更反推要改哪些規格與票。

#### 動作 7 的細節：交接

- 交接文件寫了什麼：v13 有「進度的來源」「最重要的事」「補充」「這一任做完的事」「設計的重點」「接下來要做的事」「沒做完的事」「接手後的第一步」。
- 下一任怎麼核對：README.md 第 42 行：「接手時，先用 `gh` 讀回交接文件提到的每個 PR 與票的狀態，以 GitHub 為準」。v13 第 7 行：接手只讀「在途」。
- 有沒有檢查：沒有。README.md 第 41 行要求「交接文件提到未合併的 PR 時，必須寫分支名稱、最新 commit 的編號與 CI 狀態」，但 hook 沒有任何一個檢查交接文件的內容。`handoff` 在對照表中是產出物「交接文件」的 owner，但它是 `runIn` 主對話的 skill，我沒有查它的完成檢查是否存在；README.md 第 149 到 172 行的完成檢查表沒有列 `handoff`。
- 交接文件寫在共用筆記，不在 repo，沒有版本控制。
- 觀察到的實例：v13 第 64 行的待辦（grilling、ADR、術語表）在 v13 之後沒有被做，且沒有東西偵測。

#### 動作 8 的細節：記憶檔與共用筆記

- 記憶檔：`~/.claude/projects/<專案目錄>/memory/*.md`，索引 `MEMORY.md`。STE 檢查範圍排除 `*/memory/*`（`lint-scope.txt`）。
- 共用筆記：repo 外的本機資料夾。`git rev-parse --is-inside-work-tree` 回報「不是一個 git 版本庫」。所以沒有版本紀錄、沒有誰改了什麼的紀錄。
- 交接文件 v13（未收入 repo）第 25 行：59 個記憶檔逐句對照，18 處與原話矛盾，約 138 處是沒經確認的解讀。也就是記憶檔的內容品質沒有檢查，直到使用者要求才稽核。我讀的記憶檔 `controller-handoff-line-400k.md` 本身也有一行稽核註記「這一句是主控的解讀，使用者沒有確認」。
- 有沒有檢查：沒有。

#### 動作 9 的細節：直接給使用者的東西

| 工具 | 掛了 hook 嗎 | 依據 |
|---|---|---|
| 對話裡的說明（文字） | 沒有（STE 輸出風格是文字風格，不是流程檢查） | 全域 CLAUDE.md |
| `mcp__visualize__show_widget` | 沒有 | settings.json 的 PreToolUse matcher 沒有 `mcp__` |
| `SendUserFile` | 沒有 | 同上 |
| `mcp__claude-artifacts__publish_files` 與 `publish_version`、`edit_version` | 沒有 | 同上 |
| Sheets 寫入（`mcp__1a59c906-...__update`，Docs 連接器） | 沒有 | 同上 |

#### 動作 10 的細節：對話長度與壓縮後重載

- 長度規則：只有記憶 `controller-handoff-line-400k`（交接線 40 萬 token）與 交接文件 v13（未收入 repo）第 3 行描述的做法。我查過 `scripts/hooks/` 與 `.claude/settings.json`，用 grep 搜 `context_window|400000|PreCompact|PostCompact` 沒有命中。沒有程式限制或提醒長度。
- 摘要壓縮之後：repo 的 `SessionStart` matcher 是 `startup|resume|clear`（settings.json），不含 `compact`。所以 `session-start-check.mjs` 放進開場內容的「流程第一步卡」與 `[skill-flow 警告]`（README.md 第 451 行）在壓縮之後不會重新交付。全域設定的 SessionStart 沒有 matcher，會在所有來源觸發，但它只是 `curl` 到 `localhost:8765`，不交付內容。
- 補充：`UserPromptSubmit` 的 `skip-flow.mjs` 每則使用者提示都會放進一段提醒（README.md 第 452、455 行），所以壓縮之後，下一則使用者提示仍會收到提醒，但卡的全文不會。

## 第三部分：證明的現況

| 證明 | 來源是什麼 | 現在怎麼更新 | 誰更新 | 有沒有自動產生或自動檢查 | 上一次更新看得出來嗎 |
|---|---|---|---|---|---|
| 專案進度 | GitHub 的票（`subIssuesSummary`、規格票是否 CLOSED）。再抄到 Sheets「功能」「規格」。儀表板「rent-poc 專案進度」只讀 Sheets | 主控依 `pm-dashboard/README.md` 第 51 到 88 行的步驟，用 `gh` 查，再用 Docs 連接器寫 Sheets | 主控（使用者不改） | 沒有自動產生。唯一的檢查是寫入後主控自己用 `gh` 抽查「已完成」的列（第 81 到 85 行），這也是人做的 | 部分看得出來：Sheets「功能」每列有「最後更新日」。我讀到的最新是 2026-12-04（F02、F03、F11、F12），其餘是 2026-12-03，Sheets revision 82。看不出來的是「GitHub 在那之後有沒有變」，沒有比對。儀表板 artifact 的版本號換算約 2026-12-03 23:22:49，那只是頁面本身，資料是每次開啟即時讀 |
| 高層設計圖 | 共用筆記圖資料夾的 HTML 與 PNG，由設計圖冊 README 的目錄索引。頁面是 artifact「rent-poc 設計圖冊」 | 主控改 README、`index.html`，用 `publish_files` 重新發佈（README 第 17、42 到 48 行） | 主控 | 沒有。圖的內容與文字依據（`drafts/…audit…md`）、與 ADR、與實作之間沒有任何比對 | 部分看得出來：README 的「更新紀錄」有日期，目前最後一筆是 2026-12-05；artifact 版本號換算約 2026-12-05 17:41:35，與檔案修改時間一致。D-04 到 D-06 仍是「草案」，D-04 沒有照 P-243、P-304 修（交接文件 v13（未收入 repo）第 24 行）。看不出圖與目前設計是否一致 |
| 產品 demo | `demo` 分支。`ci-deploy.yml` 在 push `demo` 時建置、跑 migration、部署 Cloud Run 服務 `rent-poc-demo` | 主控把 `dev` 推到 `demo`（記憶 `dev-demo-branch-model` 的規則，我沒有讀內文）。儀表板上「示範站停在…」是固定文字，手動換 | 主控 | 部署與健康檢查是自動的（第 244 到 245、374 到 375 行）。「什麼時候該推」「落後多少」沒有自動 | 看得出來，但要自己查：`demo` 在 2026-12-03T15:22（+08:00），`dev` 在 2026-12-04T04:43（+08:00），`dev` 領先 54 個 commit。沒有東西主動顯示這個差距。儀表板上的固定文字是否還是 12-03 15:22，我沒有讀儀表板的 HTML，不確定 |

## 我沒讀到或沒驗證的項目

- `.claude/settings.local.json`：依指示沒有讀。
- `docs/deployment.md`、`docs/agents/frontend-guidance.md`、`docs/agents/domain.md`、`docs/agents/pr-review.md` 全文（只做 grep 與部分讀取）。
- `impeccable` 的 `reference/` 內各檔、`backoffice-ui` 的 `references/`（含 `checklist.md`）、`diagram-design` 的 `references/`（含 `export.md`、`profiles.md`）。
- `scripts/hooks/skill-flow/*.mjs` 的程式本體：我依 README.md 的描述與 `skill-map.json`，只對少數檔做 grep（`checkpoint-lib.mjs` 的關票判斷、`merge-check.mjs`）。
- `eslint-rules/ui-*.mjs` 與 `src/lib/ui-structure/*.guard.test.ts` 的內容：只讀檔名與 `eslint.config.mjs` 的註解。所以「結構規則被機制涵蓋多少條」沒有數。
- 共用筆記的定案簿說明檔、`decision-guard` 圖：交接文件 v13（未收入 repo）第 26 行說機制「還沒接上 hook」，我沒有確認現況。
- 除 `controller-handoff-line-400k.md` 外的記憶檔內文（包含 `dev-demo-branch-model`、`design-atlas-single-source`）。
- 儀表板 artifact 的頁面內容（HTML）與 Sheets「規格」「定義」「在途」「已結束」分頁，只讀了「功能」分頁與兩個 artifact 的版本資訊。
- 實測：沒有實際對 `dispatch-gate` 送 `skill：antd` 驗證是否被擋；沒有驗證 `src/components/**/*.module.css` 是否被畫面檔的 glob 排除。
- 派工共通規則 v10 第 9、65 行等長行因為截斷只讀到前 400 字元。
