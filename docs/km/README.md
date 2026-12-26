# rent-poc 知識庫（KM）維護說明

知識庫是一個 Vite + React + TypeScript 的單頁程式，發布成 Claude 成品「rent-poc 知識庫」。

## 只有一種單元：設計

一個設計就是一篇長報告。同一個設計的圖、相關報告與待畫的圖都整理在那一篇，之後要看某個設計，只有一個地方可以看。依據是使用者 2026-12-18 的原話：「一個設計就是一則長報告……不是把設計、長報告拆成兩個單元」、「相同設計的內容可以整理在一起」。

- 設計清單與每個設計收哪些內容，只在 `src/designs.json` 改：`atlas` 是圖冊的主題（h2 的 id，主題底下的圖跟著進來）、`reports` 是報告（`src/reports.json` 的 id）、`gaps` 是待畫的圖（`src/data.ts` 的 `gaps`）。
- 每個設計頁的段落固定：重點、圖冊的每個主題（每張圖一段：標題、回答的問題、可放大的圖、定案日、支撐的功能、依據）、相關報告（可在段落裡展開讀全文）、還沒畫的圖、舊版參考。
- 設計圖冊只在知識庫看（#1688），沒有另外的圖冊頁。「設計圖冊」頁放全貌圖、依編號排的目錄、圖和使用者的想法不同時怎麼辦，以及全部的更新紀錄。
- 專案進度、Sheets 與交付狀態不是設計，列在 `designs.json` 的 `progress`，出現在總覽的「專案進度」。
- 知識庫是使用者看的成品，不是正本。圖的正本是 repo 的 `docs/design-atlas/`，決策紀錄的正本是 `docs/adr/`，報告的正本是各自的成品。圖的清單、問題、定案日、依據、匯出檔、全貌圖與更新紀錄，建置時由 `scripts/sync.mjs` 從圖冊產生，不存副本。

## 介面：照長報告的範本

外框、側邊選單、文章與本頁目錄都照共用 skill `html-effectiveness` 的 `templates/long-report.html`，class 名稱相同（`.sb-wrap`、`.sb`、`.sb-inset`、`.reader`、`.doc`、`.otp`、`.card`、`.item`、`.badge`、`.table`）。色、字、圓角的正本是範本的 `long-report.css`：

- 建置時 `scripts/sync.mjs` 把它複製到 `src/generated/long-report.css`。找檔順序：環境變數 `HTML_EFFECTIVENESS_DIR`、`~/.claude/skills/html-effectiveness`、旁邊的 pm-agent-playbook。找不到時建置失敗。
- `src/index.css` 以 `report` 層引入它，層的順序是 theme、base、report、components、utilities，所以 Tailwind 的 utilities 能蓋過範本的元素樣式。`:root` 只把 shadcn 元件用的名稱對到範本的值，不另訂顏色。範本只有淺色，知識庫也只有淺色。
- 讀的頁（總覽、設計、圖種對照）用 `src/kit/reader.tsx` 的 `Reader`：文章加右側本頁目錄，目錄由 h2、h3 產生，每個 h2、h3 要有唯一的 id。寫法照長報告：頁首兩句帶路、「重點」、每段第一句是結論、頁尾寫資料來源。
- 找的頁（搜尋、需求）用 ReUI 的元件與 `src/kit/explorer.tsx` 的 `Explorer`。

## 檔案地圖

| 要改的東西 | 改這個檔 |
|---|---|
| 設計清單、每個設計收哪些主題、報告、待畫的圖 | `src/designs.json` |
| 報告的標題、種類、日期、現行或舊版 | `src/reports.json`（網址在發佈時帶入） |
| 待畫的圖、圖種對照 | `src/data.ts` |
| 設計頁的段落 | `src/pages/Design.tsx` |
| 設計圖冊頁的段落 | `src/pages/Atlas.tsx` |
| 文章、本頁目錄、圖的放大 | `src/kit/reader.tsx` |
| 外框與側邊選單 | `src/App.tsx` |
| 導覽項目、網址解析、舊網址轉址 | `src/nav.ts` |
| 總覽、圖種對照 | `src/pages/Home.tsx` |
| 搜尋 | `src/pages/Search.tsx` |
| 需求頁的列表設定、KPI、功能詳情 | `src/pages/Features.tsx`，列表本身在 `src/kit/explorer.tsx` |
| 功能與圖、ADR 的對應 | `src/trace.json` |
| 讀 Sheets 的方式 | `src/sheet.ts` |
| 嵌入另一份成品 | `src/kit/LiveEmbed.tsx` |
| 從圖冊產生資料、建置前的檢查 | `scripts/sync.mjs`，產出在 `src/generated/`、`public/img/` 與 `public/atlas-source.json`，不進版本控管 |

## 網址

- 設計：`#design/<設計>`；段落 `#design/<設計>/<錨點>`，錨點是圖冊主題的 id、圖（`d-24`）或報告（`r-<id>`）。
- 設計圖冊：`#atlas`；段落 `#atlas/toc`、`#atlas/next`、`#atlas/log`。
- 需求：`#req/progress`、`#req/trace`；功能：`#feature/<編號>`。搜尋：`#search`。圖種對照：`#guide`。
- 舊網址自動轉址，規則在 `src/nav.ts` 的 `redirect`：`#d-24` 轉到圖所在的設計那一段；`#report/<id>` 轉到報告所在的設計，`#report/atlas` 轉到設計圖冊；六區 `#s1`～`#s6`、`#gaps`、`#reports` 轉到總覽。

## 常見的改法

- **圖冊加了一個主題**：在 `src/designs.json` 把主題的 id 放進一個設計的 `atlas`。沒放的話 `npm run build` 會失敗並列出缺的主題。
- **圖冊在既有主題加了圖、換了圖或改了文字**：知識庫不用改，重新建置與發佈即可。
- **加一份報告**：在 `src/reports.json` 加一筆，放進一個設計的 `reports`（或 `progress`），並在 `links.local.json` 加上它的網址。
- **待畫的圖畫好了**：放進圖冊後，從 `src/data.ts` 的 `gaps` 與 `designs.json` 拿掉。
- **改色、字、圓角**：改共用 skill 的 `long-report.css`（照範本的流程），不在知識庫另訂。

## 建置與發佈

成品的網址與識別碼不寫進 repo（repo 是公開的）。發佈時在本資料夾放 `links.local.json`（已列入 `.gitignore`），格式：

```json
{ "progress": "<專案進度儀表板的網址>", "sheet": "<Sheets「rent-poc 專案管理」的識別碼>", "reports": { "<報告標題>": "<網址>" } }
```

網址用 `mcp__claude-artifacts__list_artifacts` 依標題查。

1. `npm ci`，再 `npm run build`。`scripts/sync.mjs` 會先檢查：分類說明、換圖的規則、全貌圖（每張圖都在）、「下一步」與每一筆更新紀錄都讀得到；圖冊的每張圖都在圖冊頁面、都有匯出檔；每個主題與每份報告都剛好在一個設計；帶入網址時，每份報告都有網址。有一項沒過，建置失敗。
2. 用 `mcp__claude-artifacts__publish_files` 發佈 `dist/` 的全部檔案，`mode` 用 `replace`，`contract` 用目前的版本（嵌入需要）。頁面是公開的，`shared_live` 填 `public`，發佈前先取得使用者同意。
3. 圖冊的改動併入 `dev` 之後，重新建置並發佈知識庫。發佈前的檢查（S2-02）比對成品裡的 `atlas-source.json` 和目前的圖冊，不是用目前的圖冊建的會擋下。圖冊和 `origin/dev` 不同時也會擋下，所以在更新到最新 `dev` 的工作資料夾建置。

不在 Claude 裡開的時候（本機預覽、沒有權限的人），嵌入不會出現，改顯示建置時的圖與連結。

## 新抓 ReUI 元件

ReUI 的原始碼在 `github.com/keenthemes/reui` 的 `registry/bases/radix/ui/`。抓下來後要改三種 import：

- `@/registry/bases/radix/ui/` 改成 `@/components/ui/`
- `from "cn"` 改成 `from "@/lib/utils"`
- `@/app/(create)/components/icon-placeholder` 改成 `@/components/ui/icon-placeholder`

元件裡如果出現新的 `lucide="..."` 名稱，要把它加進 `src/components/ui/icon-placeholder.tsx`。元件的樣式來自 `src/reui-style-nova.css`，這個檔不要手改。

## 對 ReUI 原始碼的唯一改動

`src/components/reui/filters/filters.tsx` 改了一處：欄位有 `defaultOperator` 時，選完欄位會直接打開值的選單，不用先選條件（Linear 的操作方式）。改動的地方有中文註解。更新 ReUI 時要把這段補回去。
