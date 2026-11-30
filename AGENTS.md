<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## 語言

在此 repo 中，一律使用**繁體中文**：包括對使用者的回覆、commit 訊息、issue 內容，以及所有文件撰寫。程式碼識別字、工具名稱、標籤字串（如 `needs-triage`）維持英文。

### 需求文字的用詞

Spec、ticket 與需求描述的義務詞固定：義務用「必須」，禁止用「不得」，許可用「得」，建議用「建議」並附條件。「應」只用在合約條文。領域詞以 `GLOSSARY.md` 為準：用定義欄的詞，避開 `_Avoid_` 欄的詞。

## Agent skills

### Issue tracker

Issue 追蹤在 Linear（team **Miles-rent-poc**，前綴 `MIL`，此 repo 專用），透過 Linear MCP 工具操作。詳見 `docs/agents/issue-tracker.md`。

### Triage labels

使用預設詞彙：五個標準標籤原樣使用。詳見 `docs/agents/triage-labels.md`。

### Domain docs

單一 context：repo 根目錄放一份 `GLOSSARY.md` 與 `docs/adr/`。詳見 `docs/agents/domain.md`。

### UI/UX skills

實作或修改任何前端畫面（頁面、元件、表單、空狀態、PDF 以外的視覺）時，必須先用 Skill tool 載入專案 `.claude/skills/impeccable`，照它的流程做，並以 `DESIGN.md` 為 token 單一來源（ADR-0009）。需要查設計決策（配色、字體配對、UX 準則、圖表類型）時用 `ui-ux-pro-max`。`design-taste-frontend` 只用於行銷網站，後台不用。純後端、資料層、測試的工作不受此限。

### 操作手冊的圖

畫或修改操作手冊（`docs/manual/`）的圖前，先讀 `docs/agents/manual-diagrams.md`：用 `diagram-design` skill 畫，套用品牌設定檔 `rent-cloud-admin`，匯出 GitBook 用的 SVG。

### DottedSign API 文件

查點點簽 API 規格一律用 `dottedsign-api` MCP server（已設定在 `.mcp.json`）：先 `search-endpoints` 或 `list-endpoints` 找目標，再用 `get-endpoint` 取得完整定義。不要憑記憶或舊文件寫 API 呼叫。`execute-request` 只用來查文件範例，不要帶真實 token 呼叫正式 API。
