# 側邊選單分群與排序：shadcn、Linear、Ant Design 的做法

票號：MIL-271。日期：2026-11-30。本文只寫來源怎麼做與共同規則，不提 rent-poc 的分群方案。

標記說明：「原文」表示來源直接寫明。「歸納」表示從來源的結構或程式碼推出。

## 1. shadcn dashboard 範例

來源：shadcn-ui/ui 原始碼，路徑 `apps/v4/app/(app)/examples/dashboard/components/` 下的 `app-sidebar.tsx`、`nav-main.tsx`、`nav-documents.tsx`、`nav-secondary.tsx`。頁面 https://ui.shadcn.com/examples/dashboard 的選單內容未直接抓取，以原始碼為準。

結構由上到下如下。

| 區域 | 標題 | 項目 |
| --- | --- | --- |
| 頁首 | 無 | 品牌 Acme Inc.，下方有分隔線 |
| 群組一 | Home | Dashboard、Lifecycle、Analytics、Projects、Team |
| 群組二 | Documents | Data Library、Reports、Word Assistant |
| 次要群組 | 無標題 | Settings、Get Help、Search |
| 頁尾 | 無 | 使用者選單 |

觀察：

- 共 2 個有標題的群組，1 個無標題群組。每個群組 3 到 5 項。
- 無標題的次要群組用 `mt-auto` 貼到內容區最底部，位於頁尾使用者選單之上。
- 範例的原始碼另有 `navClouds` 資料（含二層子項），但 `AppSidebar` 沒有渲染它。
- Documents 群組每項有「更多」操作按鈕，Home 群組沒有。
- 設定與說明放在底部，不放在主要群組內。

元件文件（https://ui.shadcn.com/docs/components/sidebar）的結構指引：

- `SidebarHeader` 與 `SidebarFooter` 是固定區域。頁首適合放品牌或工作區切換，頁尾適合放使用者選單、設定或操作。
- 導覽項目放在 `SidebarContent`（可捲動區），用 `SidebarGroup` 分段，`SidebarGroupLabel` 當群組標題。
- 群組可用 `Collapsible` 包起來變成可收合。
- 圖示收合模式下，群組可用 `group-data-[collapsible=icon]:hidden` 隱藏。

## 2. Linear 側邊選單

來源只用 Linear 官方文件與 changelog。官方文件沒有專門的側邊選單頁，以下只寫文件有寫的部分。

已確認的事實：

- 工作區選單在左上角。點工作區名稱可切換工作區，也從這裡進設定。來源：https://linear.app/docs/workspaces.md 與 https://linear.app/docs/conceptual-model 。
- 已加入的團隊顯示在側邊選單，每個團隊可展開，內有該團隊的頁面。點團隊名稱進團隊首頁。來源：https://linear.app/docs/teams.md 。
- 團隊頁面可含 Triage、Issues、Cycles、Projects、Views。Triage 只在該團隊開啟時出現。來源：https://linear.app/docs/default-team-pages.md 。
- 逛過但沒加入的團隊，暫時出現在「Exploring」區。來源：https://linear.app/docs/teams.md 。
- 我的最愛出現在團隊清單上方，加入第一個最愛後才顯示。我的最愛可建資料夾，可拖曳進出資料夾。來源：https://linear.app/docs/favorites.md 。
- 2024-12-18 的更新讓使用者能拖曳重排項目、隱藏少用項目。隱藏的項目收進 More 選單。未讀通知可選顯示數字或圓點。來源：https://linear.app/changelog/2024-12-18-personalized-sidebar 。
- 同一則更新說，Workspace 區段新增 Teams 連結，啟用客戶請求時再加 Customers。
- 設定頁分為 Account、Features、Administration（僅管理員）、Your teams 四段。來源同上。
- Inbox 在側邊選單，鍵盤 `G` 再 `I` 可前往。官方文件沒有寫它在選單的位置。來源：https://linear.app/docs/inbox 。

官方文件沒有寫的事：

- 最上方各項（Inbox、My issues 等）的固定順序。
- 哪些區段可收合。文件只說明我的最愛與團隊可展開，沒有完整清單。
- 說明（Help）入口放在哪裡。
- 團隊頁面項目的預設順序，以及使用者能否重排團隊內的項目。

## 3. Ant Design 準則與 Menu 元件

來源：https://raw.githubusercontent.com/ant-design/ant-design/master/docs/spec/research-navigation.zh-CN.md 、同目錄的 `navigation.zh-CN.md` 、https://ant.design/components/menu-cn 。

準則的規則：

- 側邊導覽適合管理型應用，資訊層級多、常切換區塊。來源：navigation 準則（原文）。
- 項目數量多時使用，來源建議超過 6 項。層級可多層，建議 1 到 3 層。來源：research-navigation 準則（原文）。
- 側邊導覽的項目數不設上限，過長可捲動。標籤可比頂部導覽長。來源：navigation 準則（原文）。
- 側邊導覽中，項目順序對重要性的影響小於頂部導覽。頂部導覽的順序通常反映使用頻率。來源：research-navigation 準則（原文）。
- 層級以淺而寬為原則，依主題、對象或任務分類，並依使用者路徑設計。來源：research-navigation 準則（原文）。
- 帳號、說明、語言等工具類導覽放右上角。準則沒有寫側邊選單的設定位置。
- 兩份準則都沒有側邊選單的分群與排序專屬規則。

`Menu` 元件的做法：

- 群組用 `type: 'group'`，帶 `label` 與 `children`。群組是標題加一組子項，不能收合。
- `type: 'divider'` 分隔線文件標明只適用彈出選單，內嵌側邊欄避免使用。
- 子選單（SubMenu）可巢狀。文件沒有寫群組能否放進子選單，或群組能否巢狀。
- 可用 `inlineCollapsed` 收合側邊欄。文件沒有說明收合時群組標題怎麼顯示。
- 群組標題的顏色與字級可由主題 token 調整。

## 4. 共同規則

| # | 規則 | 依據 | 標記 |
| --- | --- | --- | --- |
| 1 | 用有標題的群組分段，群組是第一層的主要分群手段。 | shadcn 範例（Home、Documents）；Ant Menu `type: 'group'`；Linear 的 Workspace、團隊分區 | 歸納 |
| 2 | 群組依主題、對象或任務分，不依資料表或技術模組分。 | Ant research-navigation | 原文 |
| 3 | 每個群組 3 到 5 項。超過就拆群組或把少用項目收起。 | shadcn 範例（3、5、3）；Linear 的 More 選單 | 歸納 |
| 4 | 第一層保持淺，層級不超過 3，多數項目留在第一層。 | Ant research-navigation | 原文 |
| 5 | 最常用的群組放最上面。側邊順序的重要性影響較小，但仍由頻率與使用路徑決定。 | Ant research-navigation；Linear 把我的最愛放團隊清單上方 | 歸納 |
| 6 | 設定與說明這類工具項目放底部，用無標題的區塊與主要群組隔開。 | shadcn `NavSecondary` 與 `mt-auto`；Linear 從左上角工作區選單進設定 | 歸納 |
| 7 | 品牌、工作區或身分切換放頁首，使用者資訊放頁尾。 | shadcn 元件文件；Linear 的左上角工作區選單 | 歸納 |
| 8 | 管理員專用項目獨立成區，只對有權限的人顯示。 | Linear 設定頁的 Administration 段 | 歸納 |
| 9 | 少用項目允許隱藏或收進「更多」，不讓一個群組無限變長。 | Linear 2024-12-18 更新 | 原文 |
| 10 | 群組是否可收合，依群組用途決定。常駐的主要導覽不收合，個人化或長清單才收合。 | shadcn 的 Collapsible 範式；Linear 的團隊展開與最愛資料夾 | 歸納 |

## 5. 沒讀到或未驗證

- https://ui.shadcn.com/examples/dashboard 的渲染頁面沒有直接抓取。群組清單來自 main 分支原始碼，與線上頁面可能有時間差。
- Linear 沒有專門的側邊選單官方文件頁，上方「文件沒有寫」的項目沒有用記憶補。
- 規則 3 的「3 到 5 項」只來自 shadcn 範例的數字，Ant 與 Linear 沒有給數字。
- 第三方鏡像網站與部落格未採用。
