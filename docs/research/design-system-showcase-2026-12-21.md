# 設計系統展示站調研（#1132）

調研日期：2026-12-21。方法：用 WebFetch 讀六個一手來源的網頁，加上讀 repo 的指定檔案。WebFetch 會把網頁轉成摘要，所以每個來源都標「讀了部分」（頁面經摘要，不是逐字全文）。

## 結論

1. 六個來源的資訊架構都是同一個形狀：先講原則與入門，再講代號（色、字、間距），再講元件，最後講頁面與版型範例。rent-poc 展示站照這個順序排。
2. 一個元件頁的固定段落，各家只有三段是共通的：實際可操作的範例、屬性表（API）、使用指引。Atlassian 與 ReUI 把「使用時機與禁止事項」寫成獨立段，shadcn/ui 與 Ant Design 沒有獨立的無障礙段。rent-poc 要的「說明、範例、變體、尺寸、狀態、API、使用時機與禁止事項、無障礙」八段，是這些做法的聯集。
3. 版型示範有兩種做法：shadcn/ui 與 Shopify 把整頁當成一個有名稱的項目（可預覽、可複製）；Ant Design 把版型寫成「範本文件」（列表頁、詳情頁、表單頁、工作台）。rent-poc 已有 `ListTemplate`、`SingleTemplate`，展示站用真實的版型元件渲染整頁。
4. 避免過期的唯一明確機制是「從程式產生」：Storybook 從元件原始碼推導屬性表，Atlassian 的屬性表看起來也是由型別產生（網頁沒明說，是推論）。rent-poc 要用「展示頁讀 repo 現有的來源」：代號從 `theme-linear.css` 讀，元件清單與路由從登記表與測試讀。
5. 沒查到：Storybook 文件沒有「kitchen sink」一詞；它的做法是每個元件一組 stories，不是一頁渲染全部。

## 各來源記錄

### 1. shadcn/ui（讀了部分）

出處：https://ui.shadcn.com/docs/components/button、https://ui.shadcn.com/docs/components/tabs、https://ui.shadcn.com/blocks。

- 資訊架構（側欄由上而下）：Introduction、Components、AI Elements、Installation、Theming、CLI、Typeset、Skills、Registry、Changelog。後面還有 Get Started、Forms、Utilities、Registry 等區段。Components 區是依字母排序的平面清單（Accordion 到 Typography），沒有再分類。
- 元件頁固定段落（button 頁）：Installation、Usage、Cursor、Size、各變體（Default、Outline、Secondary、Ghost、Destructive、Link）、Icon、With Icon、Rounded、Spinner、Button Group、As Link、RTL、API Reference。tabs 頁：Installation、Usage、Composition、Line、Vertical、Disabled、Icons、RTL、API Reference。
- 範例呈現：每個變體有標題、即時預覽、程式碼面板（有 Copy 與 View Code）。API 是 Prop、Type、Default 三欄表；tabs 頁的 API 只連到 Base UI 文件，沒有自己的表。
- 狀態：沒有獨立的「狀態」段。載入狀態在 Spinner 段，停用狀態只在 Cursor 的 CSS 片段提到。
- 無障礙：沒有獨立段。button 頁只有一句提醒（連結要用一般的 a 標籤）。
- 代號：Theming 與 Typeset 是獨立文件頁；這次沒有逐頁讀，所以色票與字級怎麼呈現，沒查到。
- 版型範例：blocks 頁每個 block 有標題與說明、Preview 與 Code 切換、檔案樹、複製用的 CLI 指令（例：`npx shadcn add dashboard-01`）。分類頁籤可見 Featured、Sidebar、Login、Signup，內容被截斷，可能更多。沒看到切換裝置寬度的控制。examples 頁（https://ui.shadcn.com/examples）讀取失敗（404），沒查到。
- 避免過期：頁面沒有說明。提供 llms.txt 連結。沒查到產生機制。

### 2. ReUI（讀了部分）

出處：https://reui.io/components、https://reui.io/docs/button。

- 資訊架構：頂部列是 Products、Resources、Docs、Support、Pricing、Roadmap。元件索引頁先放精選列（Data Grid、Event Calendar、Gantt、Cascader、Filters、Kanban、File Upload、Chart），再是依字母排序的元件格。blocks 與 templates 是獨立頁（/blocks、/templates）；blocks 分類有 Application、Data Grid、Charts、AI & Agents、Solutions、Templates、eCommerce、Marketing。
- 元件頁（button）：說明、變體（default、secondary、outline、ghost、destructive、link）、尺寸（extra small、small、default、large，註明手機觸控目標至少 44px）、狀態（載入、停用、無效、圖示左右）、61 個範例、使用時機與禁止事項（不要用在並排的分段控制，改用 Button Group；開關用 Toggle；欄位內動作用 Input Group）、實作備註（type="button" 預設值、連結寫法）、安裝指令、建議搭配的元件。另提供 Markdown 版、MCP 與 llms.txt。
- 代號頁：沒查到。
- 範例與版型：沒有獨立的 patterns 頁；範例寫在元件頁內，整頁範例在 blocks 與 templates。
- 避免過期：沒查到。

### 3. Shopify Polaris（讀了部分）

出處：https://shopify.dev/docs/api/app-home/polaris-web-components/actions/button、https://shopify.dev/docs/api/app-home/patterns。舊網址 polaris-react.shopify.com 轉址 301 到 shopify.dev，所以讀的是現行網站。

- 元件頁段落（button）：Use cases、Properties（含 Events、Slots）、Examples（11 個，各有標題、一段用途說明、程式碼）、Best practices、Limitations。屬性是列表：名稱、型別、預設值、說明。
- patterns：分兩種。Templates（整頁版型）：Homepage、Index、Details、Settings。Compositions（小組合）：Account connection、App card、Callout card、Footer help、Index table、Interstitial nav、Media card、Metrics card、Resource list、Setup guide。每個 pattern 在清單上有截圖、名稱連結與一行說明。單一 pattern 頁的內容沒讀到。
- 資訊架構（側欄分類與順序）與 tokens 頁：沒查到。第一次抓到的 shopify.dev 入口頁只列出 App Home、其他介面的擴充與分析三個頂層區段，不能確定是側欄。
- 避免過期：沒查到。

### 4. Atlassian Design System（讀了部分）

出處：https://atlassian.design/components、/components/button/examples、/components/button/usage、/components/button/code、/foundations/color、/foundations/typography、/foundations/spacing、/components/tokens/all-tokens。patterns 頁（/patterns）讀取回傳空內容，沒查到。

- 資訊架構（左側欄）：Get started、Foundations、Components、Rovo UI、Tools、AMP Patterns、Release phases、Contact us。Components 內分類：Forms and input、Images and icons、Labels、Layout and structure、Loading、Messaging、Navigation、Overlays and layering、Primitives、Status indicators、Text and data display、Libraries、Tooling（含已棄用）。元件上有 Beta、Caution、Early access、Deprecated 標籤。
- 元件頁：固定四個分頁，順序是 Examples、Code、Usage、Changelog。
  - Examples（button）：Default、Appearance、States（Disabled、Selected、Loading）、Spacing、Full width、帶圖示、Truncation、Custom buttons，結尾有「這頁有幫助嗎」。
  - Usage（button）：Parts（組成）、一個區域只放一個主要按鈕、依情境選尺寸、動作用按鈕而導覽用連結、Accessibility（避免停用按鈕、停用按鈕不放提示）、Best practices（對齊與位置）、Content guidelines（句首大寫、標籤要短、標籤要具體）。
  - Code：安裝指令、Props（每個屬性一個標題，表有說明與型別，必填有標記）。
- 代號頁：
  - 色彩：色階（飽和色、中性色、透明色）、命名規則 `color.[屬性].[修飾]`、色彩角色表、強調層級、互動狀態、無障礙對比（WCAG AA：3:1 與 4.5:1）、深色模式。
  - 字級：標題、內文、數字（metric）、程式碼各一張表，欄位含樣本、粗細、字級、行高，並寫各級的使用建議。
  - 間距：`space.0` 到 `space.1000` 的表，欄位含代號、倍數、rem、px，並分小、中、大三段寫用途。
  - 所有 token：分頁 All tokens、Code、Examples、Changelog；有篩選、搜尋；每筆有名稱、用途說明、引入版本、值（色彩有亮色與暗色兩欄）。
- 避免過期：代號表與屬性表看起來由資料產生（有引入版本、型別），但網頁沒有明說，是推論。

### 5. Storybook 文件（讀了部分）

出處：https://storybook.js.org/docs/writing-docs/autodocs、/docs/writing-docs/doc-blocks、/docs/writing-docs、/docs/writing-stories、/docs/api/arg-types、/docs/writing-tests/visual-testing、/docs/get-started/why-storybook。

- 做法：autodocs 是從 stories 與元件資料自動產生的文件頁，可再用 MDX 與 Doc Blocks 客製。
- 自動產生的頁面段落：標題與說明（Title、Subtitle、Description）、第一個 story（Primary）、可操作的參數表（Controls）、其他 stories（Stories）；可選目錄。
- 避免過期的機制，原文有的：
  - argTypes 由元件原始碼推導；React 用 TypeScript 原始碼，退而用 react-docgen。手寫的 argTypes 會蓋過推導值（arg-types 頁）。
  - 變體與狀態各寫成一個 story；story 可以重用另一個 story 的 args，改子元件的 story 時，父元件的 story 跟著更新（writing-stories 頁）。
  - 開啟視覺測試後，每個 story 自動變成測試，比對像素基準，PR 檢查可設為必過才能合併（visual-testing 頁）。
- 代號頁用的 Doc Blocks：ColorPalette（色票）、Typeset（字體）、IconGallery（圖示格）。這些只能在 MDX 檔使用。
- 原文沒有的：頁面沒有明說「保證文件不過期」，也沒有「kitchen sink」一詞。

### 6. Ant Design（讀了部分）

出處：https://ant.design/components/overview、/components/button、/docs/spec/introduce。

- 元件總覽頁分類，依序：General（4）、Layout（7）、Navigation（7）、Data Entry（18）、Data Display（21）、Feedback（11）、Other（5）、ProComponents（連到另一個網站）。每個元件是圖加名稱的連結；有版本標籤與 Deprecated 標籤；摘要中沒看到搜尋與篩選。
- 元件頁（button）：When To Use、Examples、API、Semantic DOM、Design Token、FAQ，結尾有 Design Guide。每個範例有簡短說明與「在新分頁開啟」的連結；是否內嵌程式碼，沒查到。
- 設計規格側欄：Ant Design（簡介、設計價值、案例）、Global Styles（色彩、版面、字體、圖示、深色模式、陰影）、Design Patterns（全域規則、原則、範本文件：視覺化頁、詳情頁）、Design Patterns（研究）的範本文件（表單頁、工作台、列表頁、結果頁、例外頁）與全域規則（導覽、訊息與回饋、空狀態）、Visualization、Motion、Illustrations。
- 避免過期：沒查到。「Semantic DOM」與「Design Token」是元件頁的固定段，內容的產生方式沒查到。

## 給 rent-poc 展示站的建議

### 一、資訊架構（大類與順序）

建議順序，依據是 Atlassian 的「Foundations 在 Components 之前」（出處 4）、Ant Design 的「Global Styles 在 Design Patterns 之前」（出處 6）、Polaris 把整頁範本放在 patterns（出處 3）：

| 順序 | 大類 | 內容 | 出處 |
| -- | -- | -- | -- |
| 1 | 入門 | 後台設計系統是什麼、怎麼用組合的方式做新頁面、規則清單 | shadcn/ui Introduction（1）、Atlassian Get started（4） |
| 2 | 代號 | 色票、字級、間距、圓角、尺寸 | Atlassian color、typography、spacing（4）；Storybook ColorPalette、Typeset（5）；Ant Design Global Styles（6） |
| 3 | 基礎元件 | 對應 `src/components/reui/ui/`，依功能分組，不要平面字母排序 | Atlassian 與 Ant Design 的分類（4、6）；shadcn/ui 是平面字母排序（1），元件超過 40 個時不好找 |
| 4 | 組合元件 | 對應 `src/components/reui/patterns/` | Polaris Compositions（3） |
| 5 | 版型 | 對應 `src/components/reui/templates/`，整頁示範 | Polaris Templates（3）；Ant Design 範本文件（6）；shadcn/ui blocks（1） |
| 6 | 規則 | 路由與版型對照、守門檢查清單 | rent-poc 自有（登記表） |

基礎元件的分組，可套 Atlassian 的名稱（出處 4）。現有 `ui/` 的元件可分到：表單與輸入（button、input、textarea、select、native-select、checkbox、radio-group、switch、slider、toggle、toggle-group、field、input-group、label）、版面與結構（card、separator、scroll-area、aspect-ratio、sidebar、table、item）、導覽（breadcrumb、tabs、pagination、navigation-menu、menubar、dropdown-menu、context-menu）、疊層（dialog、alert-dialog、sheet、popover、tooltip、hover-card）、回饋與載入（alert、progress、skeleton、spinner、empty、badge）、顯示（avatar、accordion、collapsible、kbd）。分組是本報告的建議，不是來源的原文。

### 二、元件頁的固定段落

建議每頁用同一組段落、同一順序。各段的出處：

| 順序 | 段落 | 內容 | 出處 |
| -- | -- | -- | -- |
| 1 | 說明 | 一句話講用途，加上對應的檔案位置 | shadcn/ui 開頭一句說明（1）；ReUI（2） |
| 2 | 使用時機與禁止事項 | 何時用、何時改用別的元件；一個區域只放一個主要按鈕之類的規則 | ReUI 的 Don't use 清單（2）；Atlassian Usage（4）；Polaris Best practices 與 Limitations（3） |
| 3 | 範例 | 即時預覽，旁邊顯示用到的元件與代號，不顯示原始碼貼上 | shadcn/ui 預覽加程式碼（1）；Atlassian Examples（4） |
| 4 | 變體 | 每種變體一個標題 | shadcn/ui（1）；Atlassian Appearance（4） |
| 5 | 尺寸 | 一排並列 | shadcn/ui Size（1）；ReUI（2） |
| 6 | 狀態 | 停用、載入、選取、無效，獨立一段 | Atlassian States（4）；shadcn/ui 沒有獨立段，是缺點（1） |
| 7 | 屬性（API） | 名稱、型別、預設值、說明 | shadcn/ui API Reference（1）；Atlassian Props（4）；Polaris Properties（3） |
| 8 | 無障礙 | 鍵盤操作、標籤要求、點擊目標大小 | Atlassian Usage 內的 Accessibility（4）；ReUI 的 44px 提醒（2）；shadcn/ui 沒有獨立段（1） |
| 9 | 相關元件 | 連到組合元件與版型 | ReUI 的建議搭配（2） |

說明：第 3 到 6 段，各家的順序不同；順序是本報告的建議。

### 三、版型示範的呈現方式

- 每個版型一頁，用真實的版型元件渲染整頁（`ListTemplate`、`SingleTemplate`），資料用範例資料。出處：shadcn/ui blocks 是可預覽的整頁（1）；Polaris Templates 列 Homepage、Index、Details、Settings（3）。
- 每頁固定附：版型名稱與用途、用到的組合元件（連到組合元件頁）、哪些路由用了這個版型。出處：shadcn/ui blocks 的檔案樹（1）；Polaris 的 pattern 清單有一行說明（3）。
- 版型頁上要有「列表版型、單欄版型、資訊頁版型」各自的狀態變體：載入（骨架）、空狀態、錯誤。出處：Ant Design 把空狀態、例外頁列為獨立的範本文件（6）；repo 已有 `ListSkeleton`（現況見下節）。

### 四、讓展示站不過期的機制

| 機制 | 做法 | 出處 |
| -- | -- | -- |
| 代號從來源檔讀 | 色票、字級、間距由 `theme-linear.css` 解析產生，不手抄 | Storybook 的屬性表由原始碼推導（5）；Atlassian 的代號表（4） |
| 元件清單由檔案自動列出 | 展示站的元件頁清單與 `ui/` 目錄比對，少一頁測試失敗 | 本 repo 的 `patterns.guard.test.ts` 已用同一手法（現況見下節） |
| 屬性表由型別產生 | 用 TypeScript 型別產生，不手寫 | Storybook argTypes 推導（5） |
| 範例即真實元件 | 展示頁直接 import 真實元件，不複製原始碼 | Storybook stories 重用 args，改子元件時父元件跟著更新（5） |
| 展示頁納入既有檢查 | 範例頁的渲染與無障礙量測放進 CI | Storybook 視覺測試可設為必過檢查（5） |
| 手寫文字最少 | 使用時機與禁止事項是唯一必須手寫的段落，放在元件旁的檔案，改元件時一起改 | Storybook 的 MDX 是手寫，可能過期（5，推論） |

## 對到 repo 現有檔案

以下為 #1132 的 worktree（`/Users/miles_jian/Side-project/GitHub/rent-poc-wt-1132`）的現況；目前這個對話所在的目錄沒有這些檔。

- `src/components/reui/ui/`：45 個基礎元件（accordion 到 tooltip），對應「基礎元件」大類。另有 `filters/`、`cascader/`、`hooks/` 屬基礎元件。
- `src/components/reui/patterns/`：`FilterBar`、`RowGroup`、`ListRow` 三個組合元件，`README.md` 有目錄表，並由 `patterns.guard.test.ts` 守住（目錄少列一個元件、或有元件只被一處用到，測試失敗）。對應「組合元件」大類。
- `src/components/reui/templates/`：`ListTemplate`、`SingleTemplate`、`ListSkeleton`、`PageFrame`，各有渲染測試。檔案列表中沒有 `InfoTemplate`，但 `route-registry.mjs` 的 `TEMPLATE_TAGS` 已列 `InfoTemplate`；是否尚未實作，沒查。對應「版型」大類。
- `src/components/reui/theme-linear.css`：72 個代號，涵蓋品牌色、底色、文字色、狀態色、圓角、字級、外框尺寸、內容欄寬度與間距。檔頭寫明「原始值與語意代號只放在這個檔案」，且 `DESIGN.md` 的色票與它由測試 G13 綁定。對應「代號」大類，色票與字級頁可由這個檔解析產生。
- `src/lib/ui-structure/route-registry.mjs`：每個後台路由登記版型（`list`、`info`、`single`、`n/a`）與狀態（`migrated`、`pending`）。其中 `/settings/design-system` 已登記為 `single`、`migrated`，主元件是 `src/components/design-system-settings/DesignSystemSettings.tsx`（目前功能是看顏色並調整品牌色）。對應「規則」大類，也可用來產生「某版型被哪些路由使用」。
- 守門規則：頁面與版型不寫色碼、px、Tailwind 任意值（G1、G2），基礎元件原始碼不改（G3），頁面只組合（G5）。展示站頁面自己也要遵守，所以示範用的畫面不得手寫樣式。

## 不確定與沒查到

- Shopify Polaris 的側欄分類與 tokens 頁、Atlassian 的 patterns 頁、shadcn/ui 的 examples 頁、shadcn/ui 的 Theming 與 Typeset 頁：沒讀到或內容不足，不能寫成事實。
- 所有網頁是經 WebFetch 摘要，細節（例如 Ant Design 範例是否內嵌程式碼）可能被省略。
- 「元件頁的固定段落」的順序與「基礎元件分組」是本報告的建議，來源只支持其中各段的存在。
