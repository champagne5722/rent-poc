# 交付前檢查清單

## 目錄

- 怎麼用
- 每一頁都要答
- 列表頁
- 詳情頁
- 表單與精靈
- 官方外觀的版型
- 還沒換的 WorkspaceFrame 頁
- 殼與選單
- 要看渲染後的畫面（R1 到 R17）

## 怎麼用

1. 回答「每一頁都要答」的條目。
2. 再回答本頁類型對應的那一組與「官方外觀的版型」。寫了 antd 元件名稱、`PageHeader`、`ListPage`、`DetailPage` 或 `src/components/page/` 的條目只用於還沒刪的舊頁，新頁寫「不適用」。改殼或選單時，回答「殼與選單」。
3. 每條回答「是」「否」或「不適用」。有「否」就回頭改，改完把同一組重答一次。
4. R 開頭的條目必須看渲染後的畫面。看不到畫面時逐條寫「未驗證」，不得答「是」。

編號是固定的，分組後不連續。「自動化」欄有兩種寫法：

- 寫了機制：已經實作，由 `npm run lint`、守門測試或型別檢查。機制是規則名稱（`rent/` 開頭，在 `eslint-rules/`）、守門測試的檔名（在 `src/lib/ui-structure/` 或 `src/lib/nav.test.ts`），或「型別」。機制寫的範圍之外要人工看（例如「同檔」「跨檔要渲染測試」）。
- 只寫「可」或「部分」：這條能不能寫成程式的標註，沒有實作。「可」是能用 ESLint 規則、腳本或測試判斷。「部分」是能抓到多數，條件式或跨檔案的情況要人工。

SKILL.md 流程第 7 步要先跑 lint 與守門測試，再回答這份清單。

## 每一頁都要答

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K1 | 頁面最外層是共用版型（列表、詳情、設定、精靈、公開頁外框），或是以 `PageHeader` 開頭的表單頁 | 守門測試 `page-shell.guard.test.ts`（後台頁面與主元件的明列清單）。只保證主元件有用共用版型，「在最外層」仍要人看 |
| K2 | 沒有常駐說明段落：`ListPage` 沒有常駐說明（已無 `intro` 欄位），`SettingsSection` 沒有 `description` 欄位（傳入時型別檢查失敗），卡片內沒有整句的次要文字說明。例外：含隱私、金流或法律效果的事實，得照原文放在相關控制項旁（欄位提示），或卡片內容之後。資格規則、後果、生效條件屬於「法律效果的事實」 | 部分：前兩項靠型別與欄位，卡片內文字要人工 |
| K3 | 同一個畫面同時可見的主要按鈕至多一顆（antd 的 `type="primary"`，或 ReUI 沒寫 `variant` 的 `Button`） | 規則 `rent/ui-one-primary`（同檔；條件互斥的兩顆仍算兩顆，跨元件同時可見要人工） |
| K7 | Card 內沒有 Card | 規則 `rent/ui-no-nested-card`（同檔）；跨檔要渲染測試 |
| K8 | 多卡片頁的每張 Card 有 `title`（列表容器與「下一步」區除外） | 規則 `rent/ui-card-needs-title`（同檔 `Card` 多於一張時，每張要有 `title`；列表容器與「下一步」在共用版型的檔，不會被誤抓） |
| K9 | 頁面層沒有用 `Collapse` 當結構 | 規則 `rent/ui-no-collapse`（範圍內所有的 `Collapse` 都報錯，不分用途）。規範允許的用法（長、互不相關、不常看的唯讀內容，且不放表單與主要動作）用基準記下並寫原因 |
| K12 | 同一頁至多一種切換檢視的控制（Tabs 或 Segmented） | 部分 |
| K13 | 同一頁同時可見的 Alert 至多一個 | 部分：條件式要人工 |
| K19 | `Tabs` 有 2 到 6 項，每個標籤 2 到 6 個中文字 | 守門測試 `tabs.guard.test.ts`（案件詳情只剩 1 個頁籤時不畫頁籤列，算合規） |
| K28 | 舊的 antd 頁：卡片之間的 `gap` 是 `large` | 部分 |
| K29 | 頁面程式碼沒有 `boxShadow` 與寫死的色碼 | 規則 `rent/ui-no-hardcoded-style`（tsx）；守門測試 `css-style.guard.test.ts`（`*.module.css`） |
| K30 | 新增與編輯的容器是對話框或獨立頁，沒有抽屜（`page-types.md` 的「新增與編輯的容器」） | 部分：搜尋 `Drawer` |

## 列表頁

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K6 | 建立動作在 `header.extra` | 規則 `rent/ui-list-create-in-header`（只抓 `table`、`empty` 裡的 primary，抓不到「沒放」） |
| K20 | `PageHeader.title` 等於選單名稱 | 可：標題改用選單常數 |
| K27 | 表格操作欄的按鈕是 `type="link"`、`size="small"` | 規則 `rent/ui-table-action-link`（欄位物件的 `render` 內的 `Button`；按鈕包在別的元件裡要人工） |
| K32 | 表格固定欄寬的總和（或 `scroll.x`）不超過 1118 | 部分：腳本讀欄寬，`max-content` 的表格要看畫面 |
| K33 | 空狀態的動作一律是次要按鈕（新頁 `variant="outline"`，舊的 antd 頁 `type="default"`）；沒有權限時空狀態不放動作 | 規則 `rent/ui-empty-action-default`（`EmptyState` 的 `action` 與 `ListPage` 的 `empty`）；沒有權限時不放動作要人工 |

## 詳情頁

K4、K10、K11 只答還沒換的 antd 詳情頁（`DetailPage`）。

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K4 | `header.extra` 沒有 primary | 規則 `rent/ui-detail-header-no-primary`（只抓 `header` 裡直接寫的 primary；extra 是變數時要人工） |
| K5 | 有傳 `nextStep` | 型別：`DetailPage` 的 `nextStep` 必填 |
| K10 | 用頁籤時沒有 `aside`，頁籤在「下一步」區之下 | 規則 `rent/ui-detail-tabs-via-prop`（`DetailPage` 的 children 與 `aside` 內任何層級都不得有 `Tabs`，包在條件式、Card 或其他元素裡也算）；型別：`tabs` 屬性不接受 `aside`、`wide` 與 `children` |
| K11 | `aside` 至多一張卡片 | 部分 |
| K21 | 返回連結文字等於「返回」加選單名稱 | 可 |
| K31 | 同一個頁籤的分區至多 5 個（舊頁是同一個主欄的卡片至多 5 張） | 部分：條件式要人工 |

## 表單與精靈

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K14 | `Form` 有 `layout="vertical"` | 規則 `rent/ui-form-vertical`（`component={false}` 的分組容器略過） |
| K15 | `Form` 內沒有用 `Col` 排成多欄（短且相關的欄位例外並加註解） | 規則 `rent/ui-form-no-columns`（同檔；例外寫 `// ui-exempt K15: <原因>`，原因至少 4 個字，沒有原因的註解不算） |
| K16 | `Form.Item` 多於 18 個的頁面有分卡片，18 個以下沒有分 | 部分：腳本估算 |
| K17 | 步驟條至多 5 步，每步標籤至多 12 個字元 | 守門測試 `steps.guard.test.ts`（讀步驟常數；合約詳情的簽署進度是動態標籤，不檢查） |
| K18 | 精靈每一步的卡片至多 5 張 | 部分：腳本估算 |
| K21 | 新增頁的返回連結文字等於「返回」加選單名稱 | 可 |

## 官方外觀的版型

新頁與換成官方外觀的頁才答。版型規則在 `page-types.md` 的「官方外觀的版型」。

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K41 | 只用官方元件，沒有右欄，內容沒有卡片外框 | 部分：`official-components.guard.test.ts` 守官方元件檔；版面要看畫面 |
| K42 | 列表的建立動作在工具列右端 | 部分：`DashboardListTemplate` 只有這一個位置 |
| K43 | 詳情的主要動作在頁首右端，至多一個 | 型別：`DashboardDetailTemplate` 的 `action` 只收一個 |
| K44 | 詳情的屬性在「下一步」之下、頁籤之外 | 部分：`DashboardDetailTemplate` 的順序固定 |
| K45 | 建立是整頁表單或對話框，按鈕順序照 `page-types.md` | 部分：`DashboardFormTemplate`、`FormDialogTemplate` 的順序固定 |
| K46 | 正式頁和原型的差別照 ADR-0119 決議 8 | 否：要人判斷 |

## 還沒換的 WorkspaceFrame 頁

只在修改還沒換成官方外觀、用 `WorkspaceFrame` 的頁時答（`legacy-patterns.md` 的「WorkspaceFrame」）。新頁不答這一組。這一組取代 K4、K5、K8、K10、K11、K28 與 R2、R9。

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K34 | 由上而下是標題、屬於誰與進度、清單、內容；頁首只有一列 | 單元測試 `WorkspaceFrame.test.ts` |
| K35 | 右欄的屬性只有標籤加值 | 型別：`aside.facts` 只收 `AsideFact`，不收 React 內容 |
| K36 | 清單與送出阻擋用同一個函式 | 單元測試 `src/lib/workspace-aside.test.ts`（建約）；其他頁面要各自寫同樣的比對 |
| K37 | 每一條沒過的檢核有跳轉目標 | 型別：`AsideCheck.target` 必填 |
| K38 | 步驟是清單，沒有水平步驟條，沒有底部按鈕列 | 型別：`WorkspaceFrame` 沒有這兩種屬性 |
| K39 | 會改變後續步驟的決定在第 1 步 | 否：要人判斷 |
| K40 | 「還差 n 項」在 `role="status"` 區域；換項目後焦點移到工作區 | 部分：`WorkspaceFrame` 內建 |

## 殼與選單

| 編號 | 檢查 | 自動化 |
| --- | --- | --- |
| K22 | 側邊選單由 `type: 'group'` 組成，每個有標題的群組 1 到 5 項，設定收成一列、點開才看到項目 | 守門測試 `src/lib/nav.test.ts`（每個身分的群組項數） |
| K23 | 側邊選單之前沒有 `Button` | 可 |
| K24 | 選單項目不含 `/design` | 可 |
| K25 | 同一個目的地在殼層只有一個常駐入口 | 守門測試 `src/lib/nav.test.ts`（每個身分的 `href` 不重複） |
| K26 | 頂部列右側只有帳號工具，沒有導覽目的地 | 部分 |

## 要看渲染後的畫面

每一頁都要答。看不到畫面時寫「未驗證」。

| 編號 | 檢查 |
| --- | --- |
| R1 | 這一頁只屬於一種頁面類型，沒有混頁 |
| R2 | 新頁：內容直接放在白底上，沒有外層卡片。舊頁：內容都在白底容器內 |
| R3 | 頁籤列、表頭、分區標題都能一眼分開 |
| R4 | 同一屏同一個名稱至多出現兩次 |
| R5 | 每個分區只有一個主題，且任兩個分區不能合成一個主題 |
| R6 | 頁籤之間是並列關係，使用者一次只做其中一件 |
| R7 | 首屏看得到頁首、主要動作與「下一步」區 |
| R8 | 頁面沒有常駐的說明段落（標題下的一行說明、空狀態、欄位提示、限制 Alert 除外） |
| R9 | 分區之間的距離大於分區內小組之間的距離 |
| R10 | 畫面上最突出的按鈕至多一顆 |
| R11 | 空狀態寫出原因與下一步 |
| R12 | 同一個東西全頁用同一個詞，且符合 `GLOSSARY.md` |
| R13 | 同一個動作沒有同時出現在父列與子列 |
| R14 | 危險動作排在動作區最後。不能復原的要確認（新頁用 `AlertDialog`，舊的 antd 頁就地確認）；系統能復原的（例如封存後可還原）改提供復原，不另跳確認 |
| R15 | 視窗寬 1440 時，表格沒有水平捲軸，欄位標題沒有被固定欄蓋住 |
| R16 | 用頁籤的詳情頁：切換頁籤後等 10 秒，網址的 `tab` 參數仍在，重新整理後停在同一個頁籤 |
| R17 | 同一個事實在同一頁只出現一次，提醒合併的筆數與欄位錯誤的數目相同 |
