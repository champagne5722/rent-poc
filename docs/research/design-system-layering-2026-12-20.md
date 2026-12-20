# 設計系統分層：業界做法與單一產品小團隊的建議（#778）

查詢日期：2026-12-20。所有網址都是這天查的。

## 結論

建議分四層，不再多分。前三層是 token 與元件，第四層是頁面版型：

1. 原始值（primitive）：Tailwind 的 `@theme` 與 shadcn 的 `:root` 色值。
2. 語意（semantic）：shadcn 的 `--primary`、`--background`，以及 `@theme inline` 的 `--color-primary`。
3. 元件（component）：shadcn／ReUI 元件，用 variants（cva）把語意名稱組成樣式。不另立「元件 token」層。
4. 頁面版型（page template）：自己訂固定的少數版型。業界有固定版型數的只有兩家：Material Design 3 是 3 種，Shopify 是 4 種。

查證狀態：Material Design 3 官方頁面是 JavaScript 渲染，抓不到本文，M3 的部分用 Material Web 官方文件與 Android 官方文件代替，見「查不到或有疑義」。

## 一、各家分層對照表

「讀法」欄：全文＝讀到整頁可見內容；節錄＝只讀到抓取工具回傳的摘要；搜尋摘要＝只看到搜尋結果的說明。

| 來源 | 分層名稱 | 每層放什麼 | 不放什麼或限制 | 網址 | 讀法 |
|------|----------|------------|----------------|------|------|
| Material Design 3（Material Web 文件） | reference、system、component 三層 | reference：具體值（色碼、像素、字型名）。system：決定與角色。component：指派給元件的屬性，可指向 system token 或具體值 | 「每個 component token 對應一個 system token，system token 有具體的 reference 值」 | https://unpkg.com/@material/web@1.0.1/docs/theming/README.md | 節錄（引文逐字） |
| IBM Carbon | 核心（core）token、layer token、元件 token；分四類：Color、Spacing、Typography、Global | core：跨元件共用色，依套用的 UI 元素命名。layer：疊在彼此上的容器色（`$layer-01`、`-02`、`-03`）。元件 token：單一元件專用 | 元件 token「不是全域 token，只能用在它自己的元件」；「token 在不同主題間不變，變的是值」 | https://carbondesignsystem.com/elements/color/tokens/ ；https://carbondesignsystem.com/elements/themes/overview/ | 節錄 |
| Shopify Polaris | 新版文件分 Templates 與 Compositions 兩類 pattern；元件為 web components | Templates：整頁 pattern。Compositions：較小的元件組合（如 Index table、Setup guide） | 新版入口頁沒有列 token 分層 | https://shopify.dev/docs/api/app-home/patterns | 節錄 |
| Atlassian Design System | foundations（color、space、elevation 等）、tokens、components；token 名稱由 foundation、property、modifier 組成 | token 是「名稱與值的配對」，代表小而可重複的設計決定；theme 是一組 token 值 | 「依意義選 token，不依顏色看起來像不像」；官方頁面沒有用「base」「semantic」兩詞 | https://atlassian.design/foundations/tokens/design-tokens/ | 節錄 |
| GitHub Primer | base、functional、component／pattern 三層 | base：最低層，直接對應原始值（`base-size-4`）。functional：代表全域 UI 模式（`bgColor-inset`）。component／pattern：特定元件（`button-primary-bgColor-hover`） | 「component／pattern token 只該用在元件的 CSS」 | https://primer.style/product/primitives/token-names/ | 節錄 |
| W3C Design Tokens 格式模組 | 規格沒有定義「層」。只有群組（group）、別名（alias）、型別（type） | 型別含 color、dimension、fontFamily、fontWeight、duration、cubicBezier、number，以及複合型 strokeStyle、border、transition、shadow 等 | 群組是任意的，工具「SHOULD NOT」從群組推斷 token 的型別或用途；別名不可循環 | https://www.designtokens.org/tr/drafts/format/ | 讀到約 100000 字元，約 15000 字元沒讀 |
| Atomic Design（Brad Frost） | atoms、molecules、organisms、templates、pages | 原子：不可再拆的基本元素。分子：一組原子當一個單位。有機體：由分子、原子或其他有機體組成的複雜區塊。版型：把元件放進頁面級配置。頁面：版型填入真實內容 | 這套講元件與頁面，不講 token | https://atomicdesign.bradfrost.com/chapter-2/ | 節錄（引文逐字） |
| shadcn/ui 與 Tailwind v4 | 見下節「實際落點」 | 見下節 | 見下節 | https://ui.shadcn.com/docs/theming ；https://tailwindcss.com/docs/theme | 節錄 |

## 二、shadcn/ui 與 Tailwind v4：三層實際落在哪

| 層 | 落點 | 證據 |
|----|------|------|
| 原始值 | `@theme` 內的 `--color-*`、`--spacing` 等「theme variable」，會產生 utility class。shadcn 的色值本身寫在 `:root` 與 `.dark` | Tailwind：「theme variable 是用 `@theme` 定義的特殊 CSS 變數，會影響有哪些 utility class 存在」。shadcn：「這些 token 放在 CSS 檔的 `:root` 與 `.dark` 底下」。網址同上 |
| 語意 | `:root` 的 `--primary`、`--background`，以 `@theme inline` 對到 `--color-primary: var(--primary)`，產生 `bg-primary` 等 class | shadcn theming 頁：`--color-primary: var(--primary);`；`inline` 的作用是 class 直接使用變數的值（Tailwind theme 頁）。shadcn Tailwind v4 頁說明 `:root`、`.dark` 放原始色值，`@theme inline` 對到 `--color-*` 命名空間：https://ui.shadcn.com/docs/tailwind-v4 |
| 元件 | 元件原始碼用 `cva` 的 variants，class 直接寫語意名。例：`default: "bg-primary text-primary-foreground hover:bg-primary/90"` | https://raw.githubusercontent.com/shadcn-ui/ui/main/apps/v4/registry/new-york-v4/ui/button.tsx |

觀察：shadcn 沒有獨立的「元件 token」層。元件直接引用語意 class。這與 Carbon、Primer 的元件 token 層做法不同。

ReUI 的自我說明：它是 shadcn registry，「Everything is styled with Tailwind CSS v4」，目錄依抽象層級排列：Components（27 個免費）、Examples（1,265 個）、Blocks（687 個，付費）、Templates（多頁版型，付費）。網址：https://reui.io/docs 。讀法：節錄。

本專案現況（本機檔案，非外部來源）：`/Users/miles_jian/Side-project/GitHub/rent-poc/src/components/reui/reui.css` 已用同一做法。第 29 行 `@theme { --color-*: initial; ... }` 清掉 Tailwind 預設色票；第 46 行起 `@theme inline` 把 `--color-primary` 對到 `var(--primary)`。前台 `/Users/miles_jian/Side-project/GitHub/rent-poc/src/app/rent/rent.css` 第 43 行起用 `--front-*` 同樣做。

## 三、共同點與差異

| 項目 | 結論 | 依據 |
|------|------|------|
| 三層 token 都有（原始、語意、元件） | M3 與 Primer 明確分三層。Carbon 有核心、layer、元件三類。Atlassian 有 token 但官方頁面沒用層的詞。shadcn 只有原始與語意兩層加元件原始碼 | 第一節表 |
| 只是命名不同 | M3 reference、Primer base、Tailwind `@theme` 的原始色，都是「直接放值」的層。M3 system、Primer functional、shadcn `--primary` 都是「放角色」的層 | 第一、二節 |
| 元件 token 層是否必要 | 不是共識。M3 允許元件 token 直接放具體值；Carbon 與 Primer 把元件 token 限制在自己的元件；shadcn 沒有這層 | 第一、二節 |
| 頁面版型層 | 不是共識，見下節 | 下節 |

## 四、頁面版型（templates／page layouts）的數量

| 來源 | 有固定數量的版型嗎 | 數量與名稱 | 網址 | 讀法 |
|------|--------------------|------------|------|------|
| Material Design 3 | 有 | 3 種 canonical layouts：list-detail、supporting pane、feed | https://developer.android.com/develop/adaptive-apps/guides/canonical-layouts （內文說明「derived from Material Design guidance」） | 全文（Android 頁面）；M3 官方頁未讀到 |
| Shopify Polaris（新版 App Home patterns） | 有 | 4 種 Templates：Homepage、Index、Details、Settings。另有 10 種 Compositions | https://shopify.dev/docs/api/app-home/patterns ；Settings 範本內容：https://shopify.dev/docs/api/app-home/patterns/templates/settings | 節錄 |
| Shopify Polaris（舊版文件） | 有（舊名） | 「Resource index layout」「Resource details layout」兩頁出現在搜尋結果，URL 為 https://polaris.shopify.com/patterns/resource-details-layout 與 https://polaris-react.shopify.com/patterns/resource-index-layout ；舊版是否另有 Settings 沒查到 | 搜尋結果 | 只看到搜尋摘要，沒開頁面 |
| GitHub Primer | 沒有命名的版型；有版面元件 | `PageLayout`（header、content、pane、footer 四個區域，另有 Sidebar 子元件）與 `SplitPageLayout`（兩欄：主內容加側欄，狀態 ready，非廢棄）。共 2 個元件 | https://primer.style/product/components/page-layout/ ；https://primer.style/product/components/split-page-layout/ | 節錄 |
| IBM Carbon | 公開站沒查到 | patterns 頁定義 pattern 為「元件、版型（templates）、流程、序列的可重用組合」，但列出的 14 項（如 Forms、Empty states、Global header）裡沒有頁面版型。2x Grid 頁說 Carbon React 沒有程式化的 layout module，「Carbon for IBM Products」有，且僅限 IBM 員工 | https://carbondesignsystem.com/patterns/overview/ ；https://carbondesignsystem.com/elements/2x-grid/usage/ | patterns 頁節錄；2x Grid 句子來自搜尋摘要 |
| Atlassian | 沒查到 | 官方 foundations 頁列出 Tokens、Accessibility、Content、Spacing、Grid 等，導覽有 Components 與「AMP Patterns」，沒有頁面版型 | https://atlassian.design/foundations | 節錄 |
| Atomic Design | 概念上有 templates 層，沒有固定數量 | templates 定義為「把元件放進版面、呈現內容結構的頁面級物件」，不限數量 | https://atomicdesign.bradfrost.com/chapter-2/ | 節錄 |
| ReUI | 有 Templates 類別，數量未查 | 「多頁版型，由 blocks 組成」，付費 | https://reui.io/docs | 節錄 |
| W3C Design Tokens | 不適用 | token 格式規格，不談版型 | https://www.designtokens.org/tr/drafts/format/ | 見上 |

## 五、各家如何強制不越層

| 來源 | 機制 | 內容 | 網址 |
|------|------|------|------|
| Atlassian | ESLint 規則 | `ensure-design-token-usage`（error，涵蓋 color 與 spacing）、`no-unsafe-design-token-usage`（error，要求 token 用法可靜態分析；建議 `fallbackUsage: 'none'` 禁止新增 fallback）、`no-deprecated-design-token-usage`（warn）、`use-tokens-space`（禁止寫死間距值）。CSS-in-JS 用 ESLint；一般 CSS、Less、Sass 用 Stylelint（規則細節沒讀到） | https://atlassian.design/foundations/tokens/use-tokens-in-code ；規則說明來自搜尋摘要：https://www.npmjs.com/package/@atlaskit/eslint-plugin-design-system |
| Primer | Stylelint 規則 | `primer/colors`、`primer/spacing`、`primer/typography`、`primer/borders`、`primer/box-shadow` 要求用 Primer 變數；`primer/responsive-widths` 擋小於 320px 的寬度。文件範例是 SCSS 變數（`$spacer-3`），該版本文件可能早於 CSS 變數時期，沒確認現行版 | https://cdn.jsdelivr.net/npm/@primer/stylelint-config@13.6.0/plugins/README.md |
| Primer | 文件規則（非 lint） | 「component／pattern token 只該用在元件的 CSS」 | https://primer.style/product/primitives/token-names/ |
| Carbon | 文件規則（非 lint） | 元件 token「不是全域 token，不該用在自己元件以外的地方」 | https://carbondesignsystem.com/elements/color/tokens/ |
| W3C Design Tokens | 格式規則 | 每個 token 必須使用規格定義的型別；別名「不得循環」；大括號別名只能指向完整 token | https://www.designtokens.org/tr/drafts/format/ |
| Tailwind v4 | 命名空間機制 | 設 `--color-*: initial` 會移除預設色票的 utility，只剩自訂值可用（例如 `bg-midnight`）。這能讓專案只留語意色，不是 lint | https://tailwindcss.com/docs/theme |
| Material Design 3、Polaris、shadcn/ui | 沒查到 | 查到的頁面都沒有 lint 規則或 API 限制的說明 | 不適用 |

## 六、建議（單一產品、小團隊）

| 建議 | 理由（可查證事實） |
|------|--------------------|
| 保留「原始值、語意」兩層 token | 本專案採用的 shadcn 與 Tailwind v4 本來就這樣分（第二節）。M3、Primer 也都把「放值」與「放角色」分成兩層（第一節） |
| 不另立元件 token 層 | shadcn 元件直接寫語意 class（button.tsx 的 `bg-primary`）。M3 說元件 token 可以是 system token 或具體值，與語意 token 沒有硬性區隔。Carbon 與 Primer 把元件 token 限在自己的元件內，即多一層要維護。三者都沒有要求單一產品必須有 |
| 元件層用 shadcn／ReUI 的 variants | 它們已是業界做法的一種，且 ReUI 的 Components、Examples、Blocks、Templates 已替元件層與版型層提供現成階梯（第二節） |
| 版型層固定少數幾種，名稱自己訂 | 有固定數量的兩家是 3 種與 4 種（第四節）。後台已有的頁面類型在本專案的 `backoffice-ui` skill，本報告沒比對，另案處理 |
| 用 `--color-*: initial` 清掉預設色票，作為「不越層」的第一道防線 | 本專案 reui.css 已這樣做（第二節）。業界強制越層靠 lint（Atlassian、Primer）；本專案的 lint 是否有對應規則，本報告沒查 |

## 七、查不到或有疑義

| 項目 | 狀況 |
|------|------|
| Material Design 3 官方 token 頁與 canonical layouts 頁 | `m3.material.io` 的兩個頁面抓回來只有標題，沒有本文；`/foundations/layout/canonical-layouts/overview` 回 404。M3 的 reference、system、component 說法改用 Material Web 官方文件逐字引文；3 種版型改用 Android 官方文件（內文自稱衍生自 M3） |
| M3 的 token 層級細節 | 官方頁沒讀到，只有 Material Web 一段引文；第三方文章不採用 |
| Polaris token | 舊站 `polaris.shopify.com` 現在會轉址到 shopify.dev，新站入口頁沒列 token 分層，Polaris 的 token 層沒查到 |
| Polaris 版型數 | 新版 4 種（Homepage、Index、Details、Settings）；舊版文件出現 Resource index／details layout，舊版總數沒查到。兩版名稱不同，不能直接合併 |
| Carbon 版型 | 公開站沒有版型頁；patterns 頁定義提到「templates」但清單沒有。IBM 內部版型庫不公開，沒查 |
| Carbon token 分層 | 沒有單頁講完整層級。themes 頁說 token 分 Color、Spacing、Typography、Global；color tokens 頁有 core 與元件 token；layer 的說明來自搜尋摘要（usage 頁），沒開頁 |
| Atlassian token 分層 | 官方頁沒有「base」「semantic」兩詞；搜尋摘要有人用這兩個詞描述，不是官方頁面逐字，不採用 |
| Atlassian 版型 | foundations 與導覽沒有頁面版型；沒查 Atlassian 的其他區塊 |
| Primer token 層級細節 | `DESIGN_TOKENS_GUIDE.md` 與 `DESIGN_TOKENS_SPEC.md`（版本 11.10.0）都沒有講三層與參照規則，只有 token-names 頁講；「哪一層可以參照哪一層」沒查到 |
| Primer stylelint | 文件版本 13.6.0 的範例是 SCSS 變數，與現行 CSS 變數是否一致沒確認 |
| W3C 規格 | 頁面自稱 2025.10 版、Draft Community Group Report，日期顯示 2026-09-08，並寫明「不要實作」；本報告只讀到約 100000 字元，Gradient 與 Typography 兩節內容與後續章節沒讀。規格沒有「層」的說法，所以各家的分層名詞不是 W3C 的定義 |
| shadcn lint | 沒查到 shadcn 或 ReUI 有強制語意用法的 lint 規則 |
| Atomic Design | 只讀 chapter 2，沒讀全書；它不談 token，因此與 token 分層不能對照 |
| 其他來源之間的矛盾 | 沒發現直接矛盾；差異主要是命名（第三節）與元件 token 層要不要有 |
