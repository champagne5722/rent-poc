# 前端指引

這份清單是實作與審查前端畫面（`.tsx`、`.css`、`.module.css`）時的檢查表。每一條都能對著 diff 判斷。

## 來源與範圍

- 來源：Google Chrome 團隊的 Modern Web Guidance 1.0，官方指南 1.0.2 版。
- 發佈日是 2026-11-10。網址是 `https://developer.chrome.com/docs/modern-web-guidance`。
- 讀取日期：2026-11-28。專案的清單是從官方指南 1.0.2 整理的，用自己的話改寫，並對應到本專案的技術。
- 讀過的指南：`css`、`html`、`forms`、`accessibility`、`performance`、`interactions-in-complex-layouts`、`ime-safe-enter-submit`、`validate-input-after-interaction`、`accessible-error-announcement`、`dark-mode`、`form-factor-adaptation`、`respect-os-text-scale`、`natural-interactions`、`motion`、`dialog`、`sortable-table`、`tabs`。
- 技術：Next.js 16、React 19、TypeScript、CSS Modules、Ant Design 6（antd）。
- 設計 token 以 `DESIGN.md` 為準。
- 上面兩行與清單裡提到 antd、`DESIGN.md` 的寫法，只適用還沒刪的舊後台頁（ADR-0121）。用官方元件的頁，條目的要求不變，做法改用官方元件的對應寫法，色與字取 `theme-official.css`（`docs/agents/ui.md` 的「現行與舊的」）。
- 範圍：新增或修改的畫面。既有畫面的差距由 MIL-230 盤點，不在每張票補齊。
- 本專案已有的規則不在這裡重寫。
- inline style 是 lint 錯誤（MIL-185）。
- token 以 `DESIGN.md` 為單一來源（ADR-0009）。
- 畫面流程用 `impeccable`。

## 怎麼讀這份清單

- 「必須」與「不得」：不符合算退回項。
- 「建議」：不符合不退回，附條件。
- antd 元件的內建行為視為已符合。審查只查自寫的元素、傳給 antd 的 props 與 CSS。
- 原生元素的建議在 React 裡照樣適用。`onClick` 不算 inline event handler，不受限。
- 兩份來源或本專案規則衝突時，以 `DESIGN.md` 為準。差異列在檔尾。
- 實作時如果有 `modern-web-guidance:modern-web-guidance` skill，先載入它查對應的指南。沒有時讀這份清單。

## 瀏覽器支援門檻

- 目標是 Baseline Widely available。意思是已在主要瀏覽器互通至少 30 個月。
- 這個等級的功能直接使用，不需要後備。
- Newly available 或更新的功能只能當漸進增強，並且必須有後備。
- 使用前到 `webstatus.dev` 查該功能的 Baseline 狀態。
- 2026-11-28 時，下列功能不是 Widely available。
- 使用它們時必須有後備：`@scope`、`corner-shape`、`content-visibility`、`text-wrap: balance` 與 `pretty`、`scheduler.yield()`、Invoker Commands（`command`、`commandfor`）、`closedby`、`focusgroup`、`moveBefore()`、`field-sizing`、`interpolate-size`。

## HTML 與語意

- **H1** 必須：每個路由頁面有一個 `<h1>`，標題層級不跳級。antd 用 `Typography.Title level={1}`。
- **H2** 必須：動作用 `<button>`（antd `Button`），導覽用 `<a href>`（`next/link` 的 `Link`）。
- **H3** 不得：用 `<div onClick>`、`<span onClick>` 或 `role="button"` 取代按鈕或連結。
- **H4** 必須：每頁只有一個 `main`、`banner`、`contentinfo`。外框已由 `AppShell` 提供，頁面元件不得再加 `<main>`。
- **H5** 必須：同一頁有多個 `nav` 時，各有不同的 `aria-label`。
- **H6** 必須：清單用 `ul`、`ol`、`dl`，表格資料用 `table`（antd `Table`）。不得用 `table` 排版。
- **H7** 必須：每個 `<img>` 有 `alt`，並有 `width` 與 `height`。裝飾圖的 `alt` 是空字串。
- **H8** 必須：裝飾圖示加 `aria-hidden="true"`。只有圖示的按鈕必須有 `aria-label`。antd 圖示不會替按鈕命名。
- **H9** 不得：用正數 `tabindex`。`tabindex="0"` 只給有互動角色但不能聚焦的自寫元素。
- **H10** 不得：把 `aria-hidden` 或 `role="presentation"` 放在可聚焦元素或它的祖先。
- **H11** 不得：在原生元素上加多餘的 ARIA，例如 `<button role="button">`。也不得用 ARIA 改掉原生語意。
- **H12** 必須：每個路由有唯一的 title，用 Next 的 `metadata` 或 `generateMetadata`。格式是「頁面主題 | 站名」。
- **H13** 不得：停用頁面縮放（viewport 的 `maximumScale: 1`、`userScalable: false`）。
- **H14** 必須：自寫的模態浮層用 `<dialog>` 加 `showModal()`，非模態面板用 `popover`。antd 的 `Modal`、`Drawer`、`Popover`、`Dropdown` 沿用，不要求改寫。
- **H15** 必須：每個浮層（含 antd）有標題或 `aria-label`。浮層有看得見的關閉鈕，Esc 能關閉。
- **H16** 不得：在自寫的 `<dialog>` 加 focus trap、Esc handler 或 `role="dialog"`。
- **H17** 不得：鎖 `body` 的 `overflow`。擋背景捲動用 `overscroll-behavior: contain`。
- **H18** 不得：用 `title` 屬性當提示。提示用 antd `Tooltip`，而且不得是唯一的操作資訊。
- **H19** 建議：自寫的展開區用 `<details>` 與 `<summary>`。`<summary>` 內不放按鈕、連結或標題。antd `Collapse` 沿用。
- **H20** 建議：搜尋與篩選控制項用 `<search>` 包起來。

## CSS

- **C1** 必須：樣式寫在 CSS Modules 或 `design-system.css`。動態值用 class 或 `data-*` 屬性切換，不用 `style`。
- **C2** 必須：顏色、字級、間距、圓角用 `DESIGN.md` 的 token，寫成 `var(--...)` 或 antd token。不得新增寫死的非瑣碎值。`0`、`transparent`、`100%` 除外。
- **C3** 不得：用 `!important`。需要覆寫時用 antd token 或 `components` 設定。
- **C4** 不得：選取 antd 內部 class（`.ant-*`）。`DESIGN.md` 已禁止。
- **C5** 不得：用全域 `*` reset。reset 只套在指定元素。
- **C6** 不得：用 BEM 命名管理優先順序。CSS Modules 用單一 class 選擇器。需要降低優先順序時用 `:where()`。
- **C7** 必須：新增的動畫遵守 `DESIGN.md` 的 Motion，不回彈。動畫放在 `@media (prefers-reduced-motion: no-preference)` 內。
- **C8** 不得：用全域 `animation-duration: 0.01ms` 關閉動畫。依動畫逐一處理。
- **C9** 必須：含文字的容器不得設固定 `height` 或 `block-size`。需要下限時用 `min-block-size`。
- **C10** 必須：屋主端與手機使用的頁面，在 320 CSS px 寬度下不出現水平捲動。
- **C11** 不得：在 `:root` 或 `html` 設 `font-size`。這會擋住瀏覽器的文字縮放。
- **C12** 建議：依子元素狀態改父層樣式時用 `:has()`，不在 JS 手動加 class。條件：有互動狀態要同步時。
- **C13** 建議：動畫只改 `transform` 與 `opacity`。

## 表單

- **F1** 必須：每個控制項有看得見的 label（antd `Form.Item label`）。不得只用 `placeholder` 當標籤。
- **F2** 必須：自寫（非 antd `Form.Item`）的欄位有 `name`，並用 `<label for>` 與 `id` 關聯。
- **F3** 必須：個人資料欄位設具體的 `autocomplete`，例如 `name`、`email`、`tel`、`street-address`、`current-password`、`new-password`、`one-time-code`。
- **F4** 不得：對帳號、密碼、地址、聯絡欄位設 `autocomplete="off"`。
- **F5** 必須：email 與電話用對應的 `type` 與 `inputMode`。驗證碼、郵遞區號、帳號用 `type="text"` 加 `inputMode="numeric"`，不得用 `type="number"`。
- **F6** 不得：阻擋貼上，尤其是密碼與驗證碼欄位。
- **F7** 不得：把單一值拆成會自動跳格的多個框。驗證碼用單一輸入框。
- **F8** 必須：欄位錯誤在使用者離開欄位（blur）或送出後才顯示。antd 設 `validateTrigger="onBlur"`。輸入中只清除已出現的錯誤。
- **F9** 必須：送出失敗時，焦點移到第一個錯誤欄位。antd `Form` 設 `scrollToFirstError={{ focus: true }}`。長表單另加錯誤摘要。
- **F10** 不得：用 `disabled` 擋住送出按鈕來代替驗證。送出中用 `loading` 防重複送出。
- **F11** 必須：錯誤用文字說明並寫出修正方法，不得只靠紅色。
- **F12** 必須：自寫欄位的錯誤用 `aria-describedby` 關聯，並讓 `aria-invalid` 與錯誤狀態同步。只在欄位無效時才引用錯誤文字。
- **F13** 必須：自訂的 Enter 送出處理先檢查輸入法組字。例如搜尋框、重新命名與對話框輸入。`event.nativeEvent.isComposing` 為 true 時直接 return。Safari 另外在 `key === 'Enter'` 內檢查 `keyCode === 229`。
- **F14** 必須：送出動作保留原生的送出按鈕（antd `htmlType="submit"`）。快捷鍵不得取代它。
- **F15** 不得：在 `select`、radio、checkbox 變更時自動送出或跳頁。
- **F16** 必須：多步驟表單換步後，焦點移到新步驟的標題（`tabindex="-1"`）或第一個欄位。看不到的步驟不得留在 Tab 順序。
- **F17** 不得：把姓名強制拆成姓與名，或限制只能輸入拉丁字元。

## 無障礙

- **A1** 必須：優先用原生元素，少用 ARIA。自寫控制項必須實作它宣告的角色該有的鍵盤行為。
- **A2** 不得：移除焦點外框（`outline: none`）而沒有替代。替代的對比至少 3:1，並寫在 `:focus-visible`。
- **A3** 必須：互動目標至少 24 乘 24 CSS px。用 `min-block-size`、`min-inline-size` 或 padding 達成，不用固定 `width` 與 `height`。
- **A4** 必須：屋主用手機的頁面，主要按鈕至少 44 px 高。後台維持 `DESIGN.md` 的密度，只要求 24 乘 24 CSS px。
- **A5** 必須：同一畫面有多個同名按鈕（表格每列的「編輯」）時，加上對象，例如 `aria-label="編輯王小明"`。
- **A6** 必須：可存取名稱包含畫面上看得見的文字（WCAG 2.5.3）。
- **A7** 不得：用 `title` 或 `placeholder` 當可存取名稱。
- **A8** 必須：動態結果訊息用 live region。「已儲存」用 `polite` 或 `role="status"`，逾時或資料遺失用 `role="alert"`。每頁集中一個 `polite` 區，不讓每則訊息各自是 live region。
- **A9** 不得：用 live region 播報載入中。載入用 `<progress>` 或 `role="progressbar"`。
- **A10** 不得：只用顏色傳達狀態。狀態標籤必須有文字，選中的分頁必須有形狀（例如底線）。
- **A11** 必須：自寫浮層開啟時，焦點移入，關閉時還給觸發的按鈕，背景用 `inert`。antd 浮層已處理。
- **A12** 必須：只在 hover 出現的操作，也必須能用鍵盤聚焦後出現。
- **A13** 必須：自寫表格有 `<caption>` 或 `aria-label`，`<th>` 有 `scope`。antd `Table` 沿用。
- **A14** 必須：自寫的分頁籤、排序表頭、展開鈕用原生 `<button>`。狀態用 `aria-selected`、`aria-sort`、`aria-pressed`、`aria-expanded` 表達。antd `Tabs` 與 `Table` 沿用。
- **A15** 建議：重複的導覽區前提供「跳到主要內容」連結，目標是 `<main>`。外框只實作一次。
- **A16** 建議：圖表提供等效的文字或資料表。
- **A17** 建議：字級用 `rem` 或 `em`，文字放大到 200% 時不遺失內容。目前的 `DESIGN.md` 用 px，見差異。

## 效能

- **P1** 必須：首屏最大的圖片不得延遲載入。`next/image` 用 `preload`。Next 16 已棄用 `priority`。
- **P2** 必須：`next/image` 用 `width` 與 `height`，或 `fill` 加 `sizes`。沒有 `sizes` 時瀏覽器會下載最大的圖。
- **P3** 不得：濫用 `fetchPriority="high"`。只給首屏最大的元素。
- **P4** 必須：字型用 `next/font`。不得手寫外部字型連結，不得預載所有字型。
- **P5** 不得：在 CSS 用 `@import`。
- **P6** 必須：`scroll`、`resize` 與連續 `input` 的 handler 做 debounce 或 throttle。
- **P7** 不得：在同一個迴圈交錯讀寫版面（先讀 `offsetHeight` 又改 `style`）。先讀完再寫。
- **P8** 不得：在主執行緒做高頻 `setInterval` 輪詢。頁面不可見時必須暫停。
- **P9** 必須：第三方腳本用 `next/script`，策略是 `afterInteractive` 或 `lazyOnload`。不得放進阻塞的 `<head>`。
- **P10** 建議：單次處理超過 50 ms 的工作拆開，並讓出主執行緒。`scheduler.yield()` 必須有 `setTimeout` 後備。超過 250 ms 時移到 Web Worker。
- **P11** 建議：首屏用不到的重套件，用 `next/dynamic` 或動態 `import()` 切開。例如 PDF、圖表與編輯器。
- **P12** 建議：數百列以上的長列表，用 antd `Table` 的 `virtual`。也能用 `content-visibility: auto` 加 `contain-intrinsic-size`，並提供 `contain` 後備。

## 與既有規則的差異

下列是兩邊說法不同的地方。清單目前以右欄的建議處理，沒有改 `DESIGN.md`。

| 項目 | 指南的說法 | 專案的現行規則 | 建議 |
|---|---|---|---|
| 頁面標題 | 每頁一個 `<h1>`，層級不跳級 | `DESIGN.md` 的頁面標題用 `Typography.Title level={4}` | 改用 `level={1}` 搭配 `type-page-title` class。level 決定語意，class 決定外觀。 |
| 動態值 | 可用 `style` 屬性傳 CSS 自訂屬性 | eslint 禁止所有 `style` 屬性（MIL-185） | 以 lint 為準。用 class 或 `data-*` 切換。 |
| 版面 gap | 靜態值不寫在 `style` | `DESIGN.md` 的 Don't 允許 `style` 引用 spacing 值 | 以 lint 為準。`DESIGN.md` 該句建議刪除。 |
| 字級單位 | 用 `rem`，尊重系統文字縮放 | `DESIGN.md` 的字階用 px | 先保留 px。要不要改 rem 另開票評估，因為會動到整個 token 系統。 |
| 深色模式 | 支援 `color-scheme` 與 `light-dark()` | `DESIGN.md` 只有亮色，`Sider theme="light"` | 目前不要求。`DESIGN.md` 定義深色 token 之前，不新增深色樣式。 |
| 觸控目標 | 兩份指南寫 44 與 48 px，另一份寫 24 px | 無明確數字，antd `Button` 預設 32 px | 採 24 乘 24 CSS px 為底線。屋主用手機的頁面，主要按鈕 44 px 高。 |
| 模態浮層 | 用原生 `<dialog>` | 後台用 antd `Modal` 與 `Drawer` | 沿用 antd。自寫浮層才套用 H14 到 H17。 |
| 欄位錯誤時機 | blur 才顯示，輸入只清除 | antd `Form` 預設在 change 時驗證 | 新表單設 `validateTrigger="onBlur"`。既有表單由 MIL-230 盤點。 |

## 建議之後加的 lint 規則

這張票不改 eslint 設定。下列規則適合之後另開票加：

- `jsx-a11y` 的 `alt-text`、`label-has-associated-control`、`no-positive-tabindex`、`no-noninteractive-element-interactions`、`click-events-have-key-events`。
- 禁止 `autoComplete="off"` 用在帳號、密碼與聯絡欄位。
- 禁止 `Input` 使用 `type="number"`。
- Stylelint 的 `declaration-no-important` 與 `selector-max-universal`。
- 檢查 `onKeyDown` 內判斷 `Enter` 時有 `isComposing`。
