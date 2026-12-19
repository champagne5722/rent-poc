# 畫面的規則

改畫面前讀這份。這份從 `AGENTS.md` 的「畫面」搬來，第 1 層的來源改指共用正本。工具、裝置與基準照 `AGENTS.md` 接點表「畫面：」開頭的列。

畫面分成後台與前台。前台是 `/rent` 底下的租屋網站，其餘都是後台（ADR-0107）。兩者的 skill 與設計來源不同，不得混用。

畫面的規則分三層。第 1 層是可用性基準，前台與後台共用，來源是共用正本的 `usability-baseline` skill，工具、裝置與基準照接點表「畫面：」開頭的列。實作或審查畫面時，先套用它，再套用 `backoffice-ui` 或 `front-site-ui`。第 2 層的版型與第 3 層風格的值必須符合基準。風格的值讓畫面不合格時，改值，基準不放寬。

使用者定的五條 UI 規則（後台與前台都適用）：正本在 `.claude/skills/backoffice-ui/SKILL.md` 的「使用者定的 UI 規則」。

## 後台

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

## 前台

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

## 兩者共用

瀏覽器支援的目標是 Baseline Widely available，較新的功能必須有後備。Skill 清單裡有 `modern-web-guidance:modern-web-guidance` 時，實作畫面前先載入它查對應的指南。沒有時讀 `docs/agents/frontend-guidance.md`。PR 的自動審查會對照這份清單。

另外兩個 skill：

- `antd`：寫 antd 程式碼前，查 props、semantic 欄位與 token。改完後用 `antd lint` 掃已棄用的 API。CLI 由主控安裝，agent 不得自行安裝或升級。
- `react-best-practices`：資料改在 server component 載入，client component 只管互動。
