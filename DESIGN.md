---
name: 不動產資產管理平台 後台
description: 官方 shadcn/ui 設定 b27GcrRo（Rhea 樣式、中性灰階、主色黑）的後台介面，亮色、桌機。
colors:
  background: "oklch(1 0 0)"
  foreground: "oklch(0.145 0 0)"
  card: "oklch(1 0 0)"
  card-foreground: "oklch(0.145 0 0)"
  popover: "oklch(1 0 0)"
  popover-foreground: "oklch(0.145 0 0)"
  primary: "oklch(0.205 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  secondary: "oklch(0.97 0 0)"
  secondary-foreground: "oklch(0.205 0 0)"
  muted: "oklch(0.97 0 0)"
  muted-foreground: "oklch(0.53 0 0)"
  accent: "oklch(0.97 0 0)"
  accent-foreground: "oklch(0.205 0 0)"
  destructive: "oklch(0.52 0.22 27.325)"
  border: "oklch(0.922 0 0)"
  input: "oklch(0.922 0 0)"
  checkbox-border: "oklch(0.64 0 0)"
  ring: "oklch(0.708 0 0)"
  sidebar: "oklch(0.985 0 0)"
  sidebar-foreground: "oklch(0.145 0 0)"
  sidebar-primary: "oklch(0.205 0 0)"
  sidebar-primary-foreground: "oklch(0.985 0 0)"
  sidebar-accent: "oklch(0.97 0 0)"
  sidebar-accent-foreground: "oklch(0.205 0 0)"
  sidebar-border: "oklch(0.922 0 0)"
  sidebar-ring: "oklch(0.708 0 0)"
typography:
  page-title:
    fontFamily: "'Inter Variable', 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif"
    fontSize: 1.5rem
    fontWeight: 600
    lineHeight: 2rem
  section-title:
    fontSize: 1rem
    fontWeight: 500
    lineHeight: 1.5rem
  body:
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.25rem
  label:
    fontSize: 0.75rem
    fontWeight: 500
    lineHeight: 1rem
rounded:
  base: 0.625rem
  xl: 0.875rem
  2xl: 1.125rem
  3xl: 1.375rem
  4xl: 1.625rem
spacing:
  unit: 0.25rem
  control-height: 2rem
  header-height: 4rem
components:
  button-default:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.2xl}"
    height: "{spacing.control-height}"
    padding: 0 0.75rem
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.2xl}"
    height: "{spacing.control-height}"
  badge-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.secondary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.2xl}"
    height: 1.25rem
---

# 後台設計系統

這份文件寫後台新畫面的外觀，讀完就能做出一頁。前台（`/rent`）不適用，照 `front-site-ui` skill。

值的正本是程式：`src/components/reui/theme-official.css`。上面的 front matter 由測試 `src/lib/ui-structure/design-doc.guard.test.ts` 比對，兩邊不同時測試失敗，以程式為準改這份。

| 要知道的事 | 正本 |
| -- | -- |
| 哪些頁與元件是現行的，還沒刪的舊頁怎麼處理 | `docs/agents/ui.md` 的「現行與舊的」 |
| 找、安裝與升級官方元件 | `docs/agents/ui.md` 的「使用官方元件」 |
| 每種頁面由上而下放什麼、動作放哪 | `backoffice-ui` skill 的 `references/page-types.md`「官方外觀的版型」 |
| 對比、點擊目標、鍵盤、回饋 | `usability-baseline` skill |
| 為什麼是這套外觀 | `docs/adr/0119-*.md` |

## Overview

外觀就是官方 shadcn/ui 的 `b27GcrRo` 設定，不另外設計。使用者整天用它處理案件與物件，所以畫面安靜：白底、黑字、灰階，只有狀態與不能復原的動作有顏色。看起來像官方的 [Tasks 範例](https://ui.shadcn.com/examples/tasks) 加 [sidebar-07](https://ui.shadcn.com/blocks/sidebar)，就是對的。官方原樣的截圖在 `e2e/references/shadcn-b27GcrRo/`。

每一頁都符合下列事項：

- **固定骨架**：外框、頁首列、標題的位置每頁相同，由版型提供。
- **一頁一個主角**：至多一顆黑色主要按鈕，最大的字只有頁面標題。
- **同類的東西長得一樣**：同一種狀態、欄位、動作，在每一頁用同一個元件。
- **由粗到細**：先標題與一行說明，再下一步或工具列，最後才是細節。

## Colors

用語意類別，例如 `bg-background`、`text-muted-foreground`、`border-border`。

| 代號 | 用在哪裡 |
| -- | -- |
| `background`、`foreground` | 頁面底色與主要文字。列表、詳情、表單的內容直接放在上面 |
| `primary` | 主要按鈕的底色，黑色。每個畫面至多一處 |
| `secondary` | 中性標籤的底色 |
| `muted`、`muted-foreground` | 淡灰底；說明、欄位名稱等次要文字 |
| `accent` | 選單項目滑過與聚焦的底色 |
| `destructive` | 不能復原的動作與錯誤文字 |
| `border`、`input`、`ring` | 分隔線、輸入框、焦點框 |
| `checkbox-border` | 沒有勾選與部分選取的核取方塊的邊框，只給核取方塊用 |
| `card`、`popover` | Card 與浮層的底色 |
| `sidebar-*` | 側欄，由外框使用，頁面不直接用 |

`muted-foreground` 與 `destructive` 比官方值深一點，讓文字對比達到 4.5:1。

`checkbox-border` 是官方沒有的代號：沒有勾選與部分選取（列表表頭勾一列之後）的核取方塊的邊框，只給核取方塊用。官方的方塊只有淺灰底，對白底 1.23:1，手機上看不出要勾哪裡；這個值對白底 3.36:1，對淺灰底（`muted` 3.08:1、`sidebar` 更高）至少 3:1（操作元件的基準，#1635）。`input` 不改，輸入框、下拉選單與文字區仍用它。

業務狀態的顏色只由 `StatusTag`（`src/components/reui/blocks/tasks/status-tag.tsx`）畫，頁面只給名稱與色調。名稱與色調取自 `src/lib/status-presentation.ts`。那裡還沒有的狀態，原型先在自己的資料檔照下表選色調，接真實資料時再加進去。

| 色調 | 意思 | 樣子 |
| -- | -- | -- |
| `neutral` | 草稿、已結束 | 淡灰底 |
| `progress` | 進行中 | 白底、黑字、灰邊 |
| `success` | 生效、已完成 | 淡綠底、深綠字 |
| `warning` | 待處理、快到期、待補件 | 淡橙底、深橙字 |
| `error` | 逾期、不符 | 淡紅底、紅字 |

## Typography

英文與數字是 Inter，中文是系統字型（蘋方、思源黑體、微軟正黑體）。

| 用途 | 類別 |
| -- | -- |
| 頁面標題（`h1`，每頁一個） | `text-2xl font-semibold tracking-tight` |
| 分區標題（`h2`）、「下一步」的標題 | `text-base font-medium` |
| 內文、表格、表單、按鈕 | `text-sm` |
| 狀態標籤、選單分組標題 | `text-xs` |

標題下的一行說明用 `text-muted-foreground`，字級不寫，是預設的 `1rem`。次要的字靠顏色變淡，不靠縮小。金額與數量加 `tabular-nums`，表格裡靠右對齊，日期寫 YYYY-MM-DD。詳情的值是空的寫「—」，表格的空值留白。

## Layout

每一頁都在同一個外框 `PageShell`（`src/components/reui/blocks/sidebar-07/page-shell.tsx`）裡：左邊側欄，右邊由上而下是頁首列（側欄開關與麵包屑）與內容區。只有內容區捲動。外框的樣子看展示站的「外框」，那一頁內容區的卡片與右欄不照抄，內容照下表的版型排。版型已經包好外框，所以做頁時選版型並傳資料，不自己排外框。

| 頁面的主任務 | 版型（`src/components/reui/templates/`） | 內容寬度 |
| -- | -- | -- |
| 找、篩、比較一群東西 | `DashboardListTemplate` | 滿版 |
| 看一件東西並做下一步 | `DashboardDetailTemplate` | `max-w-5xl` |
| 填很多欄位並送出 | `DashboardFormTemplate` | `max-w-3xl` |
| 在列表直接建立，只有幾欄 | `FormDialogTemplate` | 對話框預設 |
| 還沒接資料的原型（任何一種） | `PrototypeTemplate`，傳 `list`、`detail`、`form` 或 `content`；簽署人看的、沒有側欄的頁傳 `standalone` | 照上面各列 |

登入等沒有側欄的頁用 `src/components/auth/AuthPanel.tsx`。

- 一頁一欄，沒有右欄。內容靠標題與間距分組。
- 間距是 `0.25rem` 的倍數：按鈕之間 `gap-2`，表單的欄位之間、詳情與表單的區塊之間 `gap-6`，列表的區塊之間、詳情的分區之間 `gap-8`。版型已經排好。
- 1280 與 1440 寬都沒有橫向捲動。表格只截短 `title` 欄，滑過或聚焦時看得到全文；其他欄照文字的長度撐開，所以長度不固定的內容（使用者寫的問題描述、備註）放在詳情，不做成表格的欄，否則狀態欄會被擠出畫面。連同標題共 6 欄、其他欄都是短內容時，1280 寬放得下。

官方外觀靠外框根節點的 `data-official` 生效，版型與 `AuthPanel` 已經加上。畫面出現別的字型或彩色按鈕時，先查這一頁的外層有沒有它。

## Elevation & Depth

頁面是平的，內容直接放在白底上。陰影由官方元件自帶，頁面不另外加：Card 是 `shadow-sm`，選單與 Popover 是 `shadow-lg`，Dialog 與 Sheet 是 `shadow-xl`。區塊之間要分開時，用間距，其次用 `Separator`。

## Shapes

圓角偏大，全部由 `--radius` 換算，元件已經寫好：選單項目 `xl`，按鈕、輸入框、標籤、Alert `2xl`，Popover `3xl`，Card 與 Dialog `4xl`（上限 24px）。

圖示用 `lucide-react`，大小由元件決定，跟在文字前面。只有圖示的按鈕必須有 `aria-label`。

## Components

元件只從下列位置匯入：

| 要什麼 | 從哪裡 |
| -- | -- |
| 按鈕、輸入框、對話框等基礎元件 | `@/components/reui/official/ui/*` |
| 外框、資料表、狀態標籤 | `@/components/reui/blocks/*` |
| 版型 | `@/components/reui/templates/` 裡「Layout」列出的版型 |

清單裡沒有的基礎元件用 `npx --no-install shadcn add <名稱>` 安裝，步驟照 `docs/agents/ui.md`。官方元件檔原樣使用，尺寸與外觀用它的 `variant` 與 `size`。

- **按鈕**：主要動作 `default`，次要 `outline`，表格列上的動作 `ghost`，不能復原 `destructive`。都用預設大小。按鈕寫動作的名稱，例如「送出申請」。
- **確認**：不能復原的動作先開 `AlertDialog`，確認鍵寫動作的名稱。
- **表格**：欄位用 `ListTableData` 定義（`templates/list-table.ts`），寫名稱與種類，對齊與格式由資料表決定。整列連到詳情，所以列表和詳情一起做。建立動作在工具列右端，由版型排好。
- **表單**：欄位用 `FormGroupDef` 定義（`templates/form-fields.ts`）。標籤在上方，錯誤寫在欄位下方。欄位有文字、數字、多行文字、下拉四種。在列表直接建立時，原型用 `PrototypeTemplate` 的 `listDialog`（正式頁用 `DashboardListTemplate` 的 `actionNode`）接上對話框，送出後前往新資料的詳情。
- **提示**：影響整頁的限制或錯誤用一個 `Alert`。
- **沒有資料**：用 `Empty`，寫原因與接下來做什麼。
- **載入中**：用 `Skeleton`，形狀和載入後相同；送出中的按鈕放 `Spinner` 並停用。

每一頁都做完這些狀況：正常、沒有資料、資料很長、載入中、載入失敗、沒有權限。表單與對話框另外做：欄位錯誤、送出中、送出失敗。

### 做一頁原型

照認可的案件列表抄結構，換掉資料：

1. 資料：`src/lib/design-system/prototype-cases.ts`。假資料用正式資料的型別；正式資料還沒有的，型別寫在原型的資料檔。同一個檔提供 `PROTOTYPE_MARK`（原型標示）、`prototypeShell`（側欄，參數是目前所在的選單項；還沒有選單項的新頁傳空字串）、`prototypeHref`（連到別的原型頁）。
2. 主元件：`src/components/design-system-settings/CasesPrototype.tsx`，只選版型並傳資料。沒有權限時傳 `notice`，文字用 `FORBIDDEN_NOTICE`。
3. 頁面：`src/app/settings/design-system/prototypes/cases/page.tsx`，用 `openDesignSystem` 檢查身分，並把網址的 `state` 傳給主元件。
4. 狀況：網址用 `state=empty`、`long`、`loading`、`error` 切換，頁面上方放切換鈕（`situations`）。載入中與載入失敗傳 `list.status`，沒有資料寫在 `emptyText`。平常的假資料就放一筆很長的文字；`long` 放很多筆（案件列表是 200 筆）。
5. 登記：路由寫進 `src/lib/ui-structure/route-registry.mjs`，這一頁的主角寫進 `src/lib/ui-structure/page-subjects.mjs`，並加進 `src/lib/design-system/catalog.ts` 的 `PROTOTYPES`，展示站的總覽才看得到。畫面文字的檢查在 `src/lib/ui-copy/pages.ts` 的 `RENDERERS` 加一筆，假資料檔加進同一個檔的 `SHOWCASE_DATA`。

詳情與表單的範本是 `prototype-case-detail.ts`、`prototype-property-new.ts`、`prototype-case-create.ts`。

給使用者看的樣本，必須從上面的原型頁產生，不得另外手寫單檔網頁。依據：使用者 2026-12-29「先這樣之後再迭代，確保都還在 ui 框架中，且有正確使用框架的風格檔，禁止自己改樣式」（#1709）。

## Do's and Don'ts

- Do：先選版型，再傳資料。版型做不到時，用官方元件組成另一個元件檔，放進 `PrototypeTemplate` 的 `content`，並在 `eslint.config.mjs` 放行主元件匯入這個檔（照 `SignatureEditorPrototype` 的寫法）。
- Do：做完和 `e2e/references/shadcn-b27GcrRo/` 並排看，再看 1280 與 1440 寬。
- Do：需要的顏色或尺寸不在這份文件時，回到官方元件的 `variant`、`size` 找。
- Don't：不寫色碼、任意值（例如 `text-[13px]`）與 inline style。
- Don't：不用顏色、漸層、圖示或插圖做裝飾。
- Don't：不用卡片包住整頁內容，卡片不放在卡片裡。
