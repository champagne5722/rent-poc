# rent-poc 知識庫（KM）維護說明

知識庫是一個 Vite + React + TypeScript 的單頁程式，發布成 Claude 成品「rent-poc 知識庫」。
版面照 Linear：左側是側邊欄，頂部列放麵包屑、星號和頁面說明，頁面本身從工具列開始，沒有大標題。

知識庫是找東西的入口，不是正本。圖的正本是設計圖冊（`docs/design-atlas/`），決策紀錄的正本是 `docs/adr/`，報告的正本是各自的成品。知識庫只負責分類、搜尋與跳轉：

- 圖的清單、問題、定案日、依據與匯出檔，建置時由 `scripts/sync.mjs` 從圖冊的 README 目錄與 `diagrams/` 產生，知識庫不存副本。
- 圖的完整頁即時嵌入圖冊的那一段（`#d-xx`），內容永遠是圖冊的現行版本。
- 搜尋（側邊欄第一項，或在任何頁按 `/`、⌘K）一次找圖、圖冊的主題、需求、決策紀錄與報告。
- 報告頁收集散在各處的長報告與圖解。2026-12-12 以前的列為「舊版參考」，以圖冊與決策紀錄為準。

## 原則

1. **元件只有一套。** 基礎元件全部取自 ReUI 的 nova 風格（shadcn 相容），放在 `src/components/ui`。篩選列用 ReUI 的 filters，放在 `src/components/reui`。不另外手寫按鈕、標籤、卡片、彈出框或面板。
2. **頁面只用共用元件。** 頁面檔（`src/pages`）只能從 `@/kit` 和 `@/components/ui` 取元件，不自己定義外框、標籤或狀態圖示的樣式。
3. **顏色只在一個地方定。** 主題色是 shadcn 的變數，語意色是 `--tone-*` 和 `--status-*`，兩者都在 `src/index.css`。哪個目標、Phase 或角色用哪個顏色，對照表在 `src/kit/tokens.ts`。

## 檔案地圖

| 要改的東西 | 改這個檔 |
|---|---|
| 新增頁面、側邊欄項目、麵包屑 | `src/nav.ts`（`NAV` 和 `resolve`），再到 `src/App.tsx` 的 `view` 加一行對應 |
| 列表的規格：視角、篩選、顯示面板、列表／看板／圖庫、列的結構、子項目、側邊詳情、存成視角 | `src/kit/explorer.tsx`（全站唯一的列表元件 `Explorer`） |
| 頁面內容 | `src/pages/Home.tsx`（總覽、圖種對照）、`src/pages/DiagramReport.tsx`（六區與待畫的圖的長報告）、`src/pages/Diagrams.tsx`（圖的完整頁）、`src/pages/Features.tsx`（需求頁的列表設定、KPI、功能詳情）、`src/pages/Reports.tsx`（報告清單） |
| 長報告的版面：文章、本頁目錄、圖、補充資訊 | `src/kit/report.tsx`（`ReportLayout`、`ReportFigure`、`Notes`） |
| 頁面骨架：頂部說明、工具列、視角切換、顯示面板外框、側邊詳情、屬性欄、KPI 卡、卡片區塊、空狀態、進度條 | `src/kit/layout.tsx` |
| 標籤的樣式（目標、Phase、圖種、規格進度、票號、ADR 全部用它） | `src/kit/Tag.tsx` |
| 狀態圖示（Backlog、待辦、進行中、完成；圖的定案與待畫也用它） | `src/kit/StatusIcon.tsx` |
| 篩選列的中文字、欄位定義、比對方式 | `src/kit/filters.tsx` |
| 狀態、目標、Phase、角色的文字與顏色對照 | `src/kit/tokens.ts` |
| 顏色的實際值、字型、圓角 | `src/index.css` |
| 圖放在六區的哪一區、算哪一種圖 | `src/placement.json`（圖的其他資料都來自圖冊，不在這裡改） |
| 從圖冊產生資料、建置前的檢查 | `scripts/sync.mjs`，產出在 `src/generated/` 與 `public/img/`，不進版本控管 |
| 待畫的圖、六區的定義 | `src/data.ts` |
| 報告清單 | `src/reports.json`（只寫標題，網址在發佈時帶入） |
| 搜尋 | `src/pages/Search.tsx` |
| 嵌入另一份成品 | `src/kit/LiveEmbed.tsx` |
| 功能與圖、ADR 的對應 | `src/trace.json` |
| 讀 Sheets 的方式 | `src/sheet.ts` |

## 讀的頁用長報告，找的頁用列表

六區與待畫的圖是讀的頁，用 `src/kit/report.tsx` 的 `ReportLayout`，寫法照共用 skill `html-effectiveness` 的長報告：頁首兩句帶路、「重點」、每張圖一段（標題是結論句、回答的問題、圖、補充資訊）、最後是還沒畫的圖、頁尾寫資料來源。新增讀的頁一律用它，不做卡片圖庫。依據是使用者 2026-12-18 的原話：「既有的圖庫都改成報告的形式，讓後續的東西都統一」。

需求與報告兩種列表都用 `src/kit/explorer.tsx` 的 `Explorer`。頁面只交一份 `ListSchema`（資料長什麼樣），不自己排版：

| `ListSchema` 欄位 | 說明 |
|---|---|
| `scope` | 網址開頭與 localStorage 的鍵，例如 `req`、`reports` |
| `views` | 內建視角（`builtin: true`）；可帶 `display`（檢視方式、分組…）與 `query`（預設篩選，用 `presetQuery` 建） |
| `modes` | 這個列表提供哪些檢視：`list`、`board`、`gallery`（圖庫要給 `thumb`） |
| `defaults` | 顯示設定的預設值 |
| `fields`、`groups`、`orders` | 顯示面板裡的欄位開關、分組方式、排序方式 |
| `filters`、`get` | 篩選欄位與取值 |
| `id`、`code`、`status`、`title`、`desc` | 每一列的固定結構：編號、狀態圖示、標題；`desc` 只出現在卡片 |
| `labels`、`meta` | 列右側的標籤（Tag）與最右側的次要資訊（數量、日期） |
| `children` | 子項目（例如功能底下的規格票），顯示面板會多一個開關 |
| `peek` | 側邊詳情的標題、完整頁網址與內容 |
| `summary` | 視角的 `summary` 為真時顯示在工具列下方（需求頁的 KPI） |

每一列的結構固定是：編號、狀態圖示、標題，右側是標籤，最右側是數量或日期。列的樣子、看板卡片、圖庫卡片、分組標題列都只在 `explorer.tsx` 改，兩個列表一起變。

網址一律是 `#<scope>/<視角>/<選到的項目>`：

- 需求：`#req/progress`（看板加 KPI）、`#req/trace`（依目標分組的列表）。
- 報告：`#reports/current`（現行）、`#reports/all`；單一報告的完整頁 `#report/<id>`。
- 六區：`#s1` 到 `#s6`；待畫的圖：`#gaps`；搜尋：`#search`。這幾頁是長報告，沒有視角。
- 舊網址自動轉址，規則在 `src/nav.ts` 的 `redirect`：`#progress`、`#trace/F05` 轉到 `#req/...`；`#s3/d-01`、`#s3/all/d-01` 轉到圖的完整頁 `#d-01`。

預存視角：

- 「存成視角」會存下目前的檢視方式、篩選、分組、排序、欄位，存在瀏覽器的 `km-<scope>-views`（例如 `km-req-views`、`km-reports-views`）。自訂視角可以改名或刪除，內建的不能刪。
- 每個視角目前的調整存在 `km-<scope>/<視角>`，「顯示」面板最下面的「回到這個視角的預設」會清掉。
- 內建視角的定義：需求頁在 `src/pages/Features.tsx` 的 `VIEWS`，報告在 `src/pages/Reports.tsx` 的 `VIEWS`。

## 常見的改法

- **圖冊加了一張圖**：在 `src/placement.json` 加一行（哪一區、哪一種圖），重新建置。沒加的話 `npm run build` 會失敗並列出缺的編號。如果它支撐某個功能，在 `src/trace.json` 那個功能的 `diagrams` 加上編號。
- **圖冊換了圖或改了文字**：知識庫不用改，重新建置與發佈即可。圖的完整頁本來就即時嵌入圖冊。
- **加一份報告**：在 `src/reports.json` 加一筆，並在 `links.local.json` 加上它的網址。
- **加一個列表頁**：在 `src/nav.ts` 加導覽項目，頁面寫一份 `ListSchema` 交給 `Explorer`，頂部說明用 `PageChrome`。照 `DiagramList` 或 `RequirementsPage` 的寫法即可，不要自己組工具列或列。
- **列表加一種檢視、改列的樣子、改顯示面板**：只改 `src/kit/explorer.tsx`，所有列表一起變。
- **改標籤樣式**：只改 `src/kit/Tag.tsx`，全站一起變。
- **改某個目標的顏色**：只改 `src/kit/tokens.ts` 的 `GOAL_TONE`。
- **換主題色**：只改 `src/index.css` 的 `:root` 和 `.dark`。

## 建置與發佈

成品的網址與識別碼不寫進 repo（repo 是公開的）。發佈時在本資料夾放 `links.local.json`（已列入 `.gitignore`），格式：

```json
{ "atlas": "<圖冊的網址>", "progress": "<專案進度儀表板的網址>", "sheet": "<Sheets「rent-poc 專案管理」的識別碼>", "reports": { "<報告標題>": "<網址>" } }
```

網址用 `mcp__claude-artifacts__list_artifacts` 依標題查。

1. `npm ci`，再 `npm run build`。`scripts/sync.mjs` 會先檢查：圖冊目錄的每張圖都有分區、都在圖冊頁面、都有匯出檔；帶入網址時，報告清單的每個標題都有網址。有一項沒過，建置失敗。
2. 用 `mcp__claude-artifacts__publish_files` 發佈 `dist/` 的全部檔案，`mode` 用 `replace`，`contract` 用目前的版本（嵌入需要）。頁面是公開的，`shared_live` 填 `public`。
3. 圖冊重新發佈之後，也重新發佈知識庫，讓列表的縮圖跟上。圖的完整頁是即時嵌入，不受影響。

不在 Claude 裡開的時候（本機預覽、沒有權限的人），嵌入不會出現，改顯示建置時的圖與連結。

## 新抓 ReUI 元件

ReUI 的原始碼在 `github.com/keenthemes/reui` 的 `registry/bases/radix/ui/`。抓下來後要改三種 import：

- `@/registry/bases/radix/ui/` 改成 `@/components/ui/`
- `from "cn"` 改成 `from "@/lib/utils"`
- `@/app/(create)/components/icon-placeholder` 改成 `@/components/ui/icon-placeholder`

元件裡如果出現新的 `lucide="..."` 名稱，要把它加進 `src/components/ui/icon-placeholder.tsx`。元件的樣式來自 `src/reui-style-nova.css`，這個檔不要手改。

## 對 ReUI 原始碼的唯一改動

`src/components/reui/filters/filters.tsx` 改了一處：欄位有 `defaultOperator` 時，選完欄位會直接打開值的選單，不用先選條件（Linear 的操作方式）。改動的地方有中文註解。更新 ReUI 時要把這段補回去。

## 建置與發布

```
npm install
npm run build        # 產出 dist/
```

發布時用 `dist/index.html`、`dist/assets/*` 和 `dist/img/*` 更新 Claude 成品，舊的 `assets` 檔要一起移除。
