# 組合元件用法

適用範圍：只適用還沒刪的舊後台頁。`src/components/page/` 是舊的，和舊後台頁一起刪除，不得用它做新頁（ADR-0121，見 `docs/agents/ui.md` 的「現行與舊的」）。

本文說明後台列表頁與詳情頁的組合元件（MIL-174、MIL-175，ADR-0090）。修舊頁的錯時沿用這些元件，不另寫頁首、篩選列、空狀態、骨架畫面與「下一步」區塊。

本文只說明元件的 props 與檔案怎麼放。頁面該由哪些區塊組成、標題怎麼命名、動作放哪，規則在 `.claude/skills/backoffice-ui`，與本文不一致時以 skill 為準。

組合元件只組合 antd 元件，不覆寫外觀。顏色、字級、列高來自 `src/lib/legacy-antd-theme.yaml`。元件放在 `src/components/page/`。

`src/components/page/` 的每個元件都標記為 client component。原因是 antd 的靜態成員（`Skeleton.Input`、`Empty.PRESENTED_IMAGE_SIMPLE`）與 `@ant-design/icons` 在 server component 取不到。server component 照常 import 並渲染它們，只是不能傳事件處理函式當 prop。

## 一頁怎麼組成

列表頁分成三個檔案。

| 檔案 | 類型 | 負責 |
|---|---|---|
| `page.tsx` | server component | 載入資料，處理未登入與沒有權限 |
| `loading.tsx` | server component | 載入中顯示 `ListPageSkeleton` |
| 列表元件，例如 `src/components/case-list/CaseListPage.tsx` | client component | 篩選狀態、欄位定義、列上操作 |

案件列表是現行的範例（舊的合約列表 `ContractList` 與 `contract-list-load.ts` 的畫面在 #903 移除，`/contracts` 導到 `/cases`）：

- `src/app/cases/(list)/page.tsx`
- `src/app/cases/(list)/loading.tsx`
- `src/components/case-list/CaseListPage.tsx`（#1392 換成官方外觀，表格資料在 `src/lib/case-list/tables.ts`）
- 資料載入函式在 `src/lib/case-list/load.ts`

### 為什麼放在路由群組

`loading.tsx` 會套用到同資料夾底下的所有路由。案件列表放進 `(list)` 群組，骨架畫面就只出現在列表，不會出現在 `/cases/[id]`。`(list)` 不會出現在網址。

### 頂部列與頁首的名稱

- 選單名稱、頂部列的區域名稱、列表頁的標題用同一個詞，例如「合約」。不加「列表」「管理」後綴。
- 詳情頁的標題寫物件的識別，例如「合約 #A1B2C3」。頂部列左側顯示上層的選單名稱。
- 完整的規則在 `backoffice-ui` skill 的 `references/navigation.md`。

### 資料載入

- server component 載入資料，用 `redirect()` 處理 `Unauthenticated`。
- 載入函式不丟 `Forbidden`。它回傳 `{ kind: 'forbidden' }`，由頁面決定畫面。
- 列上操作成功後，client component 呼叫 `router.refresh()`，server component 重新載入。
- 操作欄放最右並固定，用文字連結（`Button type="link" size="small"`），不用有邊框的按鈕群。最常用的動作放第一個，危險動作加 `danger`。
- 不在 client component 用 `useEffect` 加 `fetch` 載入首屏資料。

## PageHeader

頁首。檔案：`src/components/page/PageHeader.tsx`。標記為 client component，server component 仍然能渲染它。傳入的 `tag` 與 `extra` 若含事件處理函式，必須來自 client component。

| prop | 型別 | 說明 |
|---|---|---|
| `title` | `string` | 這一頁自己的標題，必填 |
| `tag` | `ReactNode` | 標題右側的狀態標籤，用 `StatusTag` |
| `extra` | `ReactNode` | 右側的動作。每個畫面至多一顆 primary Button |
| `back` | `{ href: string; label: string }` | 返回連結。`label` 必填，沒有預設文字。寫「返回」加選單名稱，用 `backTo(NAV_LABEL.contracts)`（`src/lib/nav/labels.ts`），例如「返回合約」 |

```tsx
<PageHeader
  title="合約 #A1B2C3"
  tag={<StatusTag kind="contract" value="signing" />}
  extra={<Button type="primary">送簽</Button>}
  back={{ href: '/contracts', label: backTo(NAV_LABEL.contracts) }}
/>
```

一級頁面（選單項目本身）的 `title` 取自 `NAV_LABEL`，例如 `title={NAV_LABEL.contracts}`，不在各頁另寫字串。

何時不用：登入頁、建約精靈這類沒有「標題加動作」結構的畫面。

## FilterBar

篩選列。檔案：`src/components/page/FilterBar.tsx`。client component。

| prop | 型別 | 說明 |
|---|---|---|
| `status` | `{ value, options, onChange }` | 狀態篩選。`options` 的每項有 `value`、`label`、`count` |
| `statusAs` | `'segmented' \| 'select'` | 狀態篩選的呈現方式。預設 `segmented`。頁面已有頁籤時必須用 `select`，一頁只留一層切換 |
| `children` | `ReactNode` | 其他篩選控制項，例如 `Select`、`DatePicker.RangePicker` |
| `active` | `boolean` | 有任何篩選條件時為 `true`，顯示「清除篩選」 |
| `onClear` | `() => void` | 按下「清除篩選」時呼叫，必須把所有條件還原 |

篩選的狀態由頁面持有。`FilterBar` 只畫畫面。

```tsx
<FilterBar
  status={{ value: status, onChange: setStatus, options: [{ value: 'all', label: '全部', count: 12 }] }}
  active={status !== 'all'}
  onClear={() => setStatus('all')}
>
  <Select placeholder="物件" options={propertyOptions} />
</FilterBar>
```

何時不用：只有一個搜尋框的頁面，直接用 antd `Input.Search`。通常不需要單獨用 `FilterBar`，用 `ListPage` 即可。

## EmptyState

空狀態。檔案：`src/components/page/EmptyState.tsx`。標記為 client component，server component 仍然能渲染它。

| prop | 型別 | 說明 |
|---|---|---|
| `description` | `ReactNode` | 說明為什麼是空的，以及下一步 |
| `action` | `ReactNode` | 唯一的主要動作，通常是一顆 Button |

```tsx
<EmptyState
  description="尚無合約。建立第一份合約，開始電子簽約。"
  action={<Button type="primary">建立合約</Button>}
/>
```

規則：

- 完全沒有資料時，動作是「建立」。
- 篩選後沒有結果時，動作是「清除篩選」。`ListPage` 會自動切換，頁面不必處理。
- 沒有權限時，不給動作，說明寫下一步。

何時不用：表格內載入失敗。失敗用 `Alert` 或 `Result`，並寫出下一步。

## ListPageSkeleton

列表頁的骨架畫面。檔案：`src/components/page/ListPageSkeleton.tsx`。標記為 client component，server component 與 `loading.tsx` 仍然能渲染它。

```tsx
// src/app/<區域>/(list)/loading.tsx
import ListPageSkeleton from '@/components/page/ListPageSkeleton';

export default function Loading() {
  return <ListPageSkeleton />;
}
```

| prop | 型別 | 說明 |
|---|---|---|
| `withAction` | `boolean` | 頁首右側有沒有主要動作。預設 `true`。沒有動作的頁面傳 `false` |

規則：

- 載入中必須顯示骨架畫面，不整頁轉圈。
- 骨架的版面與 `ListPage` 對齊：頁首在容器外，容器（Card）內是篩選列與八列表格。

何時不用：詳情頁。詳情頁用 `DetailPageSkeleton`。

## ListPage

列表頁版型。檔案：`src/components/page/ListPage.tsx`。client component。

| prop | 型別 | 說明 |
|---|---|---|
| `header` | `PageHeaderProps` | 傳給 `PageHeader` |
| `filter` | `FilterBarProps` | 傳給 `FilterBar`。省略時沒有篩選列 |
| `table` | antd `TableProps` | 欄位、資料、`rowKey`。`size`、`pagination`、`locale`、`title`、`footer` 由版型決定，不接受 |
| `empty` | `EmptyStateProps` | 完全沒有資料時的空狀態 |

版型固定的行為：

- 頁首在容器外。工具列（篩選與搜尋）、表格、空狀態、分頁在同一張不加標題的 `Card` 內。頁面層不再自己包卡片。
- 沒有 `intro` 欄位，不放常駐說明。說明只放空狀態的 `description`、欄位旁的一句提示，或動作前必須知道的限制（用 `Alert`）。
- 空狀態的動作與頁首的 primary 相同時，呼叫端把空狀態那顆改成 default。「清除篩選」一律是 default。
- 頁面有頁籤時，每個頁籤各放一個 `ListPage`（省略 `header`），巢狀的展開列表格留在同一個容器內。
- 表格 `size="middle"`。
- 操作欄放最右，用文字連結（`Button type="link" size="small"`），不用有邊框的按鈕群。1440 寬、側欄展開時，欄位不必橫向捲動；窄於表格最小寬度時，操作欄固定在右側。
- 分頁每頁 `LIST_PAGE_SIZE` 筆（20），不顯示筆數切換，只有一頁時隱藏，並顯示「共 N 筆」。
- 表格沒有資料時：`filter.active` 為 `true` 顯示「沒有符合篩選條件的資料」加「清除篩選」，否則顯示 `empty`。

```tsx
<ListPage<Contract, ContractStatus | 'all'>
  header={{ title: '合約列表' }}
  filter={{ status, active, onClear, children }}
  empty={{ description: '尚無合約。', action: <Button type="primary">建立合約</Button> }}
  table={{ rowKey: 'id', dataSource: rows, columns }}
/>
```

何時不用：

- 詳情頁或表單頁。
- 資料不是「一列一筆」的畫面，例如工作台的摘要卡。

## 詳情頁

詳情頁分成四個檔案，結構與列表頁相同。合約詳情是第一個範例。

| 檔案 | 類型 | 負責 |
|---|---|---|
| `(detail)/page.tsx` | server component | 載入資料，處理未登入、找不到與沒有權限 |
| `(detail)/loading.tsx` | server component | 載入中顯示 `DetailPageSkeleton` |
| `(detail)/not-found.tsx` | server component | 找不到時的畫面，含返回列表的連結 |
| 詳情元件，例如 `src/components/case-detail/CaseDetailNext.tsx` | client component | 版面、操作、optimistic update |

- `src/app/cases/[id]/(detail)/`
- 資料載入函式在 `src/lib/case-detail/server.ts`
- 「下一步」的文字由 `src/lib/case-detail/load.ts` 的 `nextStepOf` 推導
- 舊的 `ContractDetail`、`contract-detail-load.ts`、`contract-next-step.ts` 在 #903 移除

路由群組 `(detail)` 的用意與列表相同：骨架只套用在詳情，不套用到其他路由。舊的建約精靈在 #903 移除。新版草稿續編在 `/contracts/[id]/edit`（#949，填寫欄位；簽署區與預覽是 #950，確認送簽是 #951）。

### 資料載入與操作

- 載入函式回傳 `{ kind: 'not_found' }` 與 `{ kind: 'forbidden' }`。格式錯誤的 ID、別的組織的 ID、不存在的 ID 與沒有查看權限，必須是同一個畫面（P0-02 AC1）。
- 時間與金額在 server component 先渲染一次，必須與瀏覽器一致。時間固定換成台灣時間，金額固定用 `en-US` 分組。不用本機時區與語系。
- 狀態變更用 optimistic update：按下就先顯示新狀態，失敗時還原，並顯示原因與下一步。送出期間，會改變狀態的按鈕必須停用。
- 狀態變更成功後呼叫 `router.refresh()`。資料會變動的頁面，例如簽署中，用計時器定期呼叫 `router.refresh()`，不在 client component 重打 API。

## DetailPage

詳情頁版型。檔案：`src/components/page/DetailPage.tsx`。標記為 client component，server component 仍然能渲染它。

版面由上而下：返回連結與頁首、提醒、「下一步」區塊，其下是內容。內容有兩種寫法，只能選一種：

- 單欄或兩欄：左側是主要內容，右側是屬性側欄。窄於 xl 時側欄排到主要內容下方。
- 頂層頁籤（`tabs`）：頁籤列在「下一步」之下，橫跨全寬，沒有底色。用頁籤時不畫側欄，型別不接受 `children`、`aside` 與 `wide`，`nextStep` 必填。

| prop | 型別 | 說明 |
|---|---|---|
| `header` | `PageHeaderProps` | 傳給 `PageHeader`。必須給 `back` |
| `nextStep` | `ReactNode` | 「下一步」區塊，用 `NextStep`。用頁籤時必填 |
| `notices` | `ReactNode` | 「下一步」上方的提醒，至多一個 Alert，多個原因合併在同一個 Alert 裡逐項列出 |
| `tabs` | `{ items: { key, label, children }[] }` | 頂層頁籤，2 到 6 個。網址的 `tab` 參數對得上 `key` 就開那個，否則開第一個 |
| `children` | `ReactNode` | 沒有 `tabs` 時的主要內容，由上而下依重要性排列的區段 |
| `aside` | `ReactNode` | 沒有 `tabs` 時的屬性側欄，沒有屬性時傳 `null` |
| `wide` | `ReactNode` | 沒有 `tabs` 時，兩欄下方、橫跨全寬的區段，放本身很高的內容 |

頁籤的行為：

- 切換頁籤時，用 `window.history.replaceState` 改網址的 `tab` 參數，不重新載入伺服器資料。重新整理會停在同一個頁籤。
- 網址在頁內換頁時（例如提醒裡的連結帶了 `?tab=sign`），頁籤跟著網址走。
- 未開過的頁籤不渲染，頁籤內的重內容（例如 PDF 預覽）到使用者開啟時才載入。
- 每個頁籤的卡片至多 5 張，每張有標題。頁籤沒有底色，內容必須在卡片裡。

```tsx
<DetailPage
  header={{ title: '合約 #A1B2C3', tag: <StatusTag kind="contract" value="draft" />, back: { href: '/contracts', label: backTo(NAV_LABEL.contracts) } }}
  nextStep={<NextStep headline="等待乙方簽署" owner="乙方 王租客" tone="progress" />}
  tabs={{
    items: [
      { key: 'sign', label: '簽署', children: <Card size="small" title="簽署進度">…</Card> },
      { key: 'content', label: '合約內容', children: <Card size="small" title="合約屬性">…</Card> },
    ],
  }}
/>
```

規則：

- 區段用 `Card size="small"` 加標題。卡片裡不再放卡片。
- `DetailPage` 是還沒換成官方外觀的 antd 詳情頁的元件。新頁與換過的頁不用它，版面照 `backoffice-ui` 的 `references/page-types.md`「官方外觀的版型」，主要動作在頁首右端。
- 還沒換的頁：`header.extra` 只放次要動作，例如下載（lint K4），主要動作在 `NextStep` 的 `actions`，每個畫面至多一顆 primary Button。
- 沒有內容的區段不顯示，不放空狀態。
- 不用頁籤時，本身很高的內容放 `wide`。放進主要內容欄會讓它比側欄高出一截，impeccable 會報 `first-viewport-column-overflow`。
- 舊的合約詳情（`ContractDetail`）曾是唯一用頁籤的頁面，已在 #903 移除。案件、申請、審核項目的詳情頁用 `children` 加 `aside`；屋主端的案件詳情（`CaseDetail`）仍用頁籤。

何時不用：列表頁、表單頁、建約精靈。

## NextStep

「下一步」區塊。檔案：`src/components/page/NextStep.tsx`。標記為 client component。

| prop | 型別 | 說明 |
|---|---|---|
| `headline` | `string` | 下一步要做的事，一句話 |
| `owner` | `string` | 負責人。簽署中寫角色加姓名 |
| `detail` | `string \| null` | 補充說明，例如拒簽原因 |
| `tone` | `StatusTone` | 狀態呈現表的 5 種色調，顯示成狀態點 |
| `actions` | `ReactNode` | 處理動作，例如繼續編輯、撤回、複製為新草稿。詳情頁的主要動作只在這裡 |
| `children` | `ReactNode` | 動作下方的補充內容，例如簽署連結 |

規則：

- 每個狀態都必須有 `headline` 與 `owner`。舊的合約對照 `contractNextStep()` 在 #903 移除；現行的對照在 `src/lib/case-detail/load.ts`，由 `CaseDetailNext.test.ts` 與案件詳情的測試檢查。
- 文案不得暗示平台歷程具法律效力（ADR-0007）。
- 稱謂來自標籤對照表與 `signerRoleTitle`，不另寫字串。

## DetailPageSkeleton

詳情頁的骨架畫面。檔案：`src/components/page/DetailPageSkeleton.tsx`。標記為 client component，server component 與 `loading.tsx` 仍然能渲染它。

```tsx
// src/app/<區域>/[id]/(detail)/loading.tsx
import DetailPageSkeleton from '@/components/page/DetailPageSkeleton';

export default function Loading() {
  return <DetailPageSkeleton />;
}
```

| prop | 型別 | 說明 |
|---|---|---|
| `withAction` | `boolean` | 頁首右側有沒有動作。預設 `true` |
| `withTabs` | `boolean` | 詳情頁用頂層頁籤時傳 `true`：畫頁籤列加全寬內容，不畫側欄。預設 `false` |

骨架的版面與 `DetailPage` 對齊：返回連結與頁首、「下一步」區塊，其下是主要內容加屬性側欄，用頁籤時是頁籤列加全寬內容。

## 不寫 inline style

lint 規則 `rent/no-inline-style` 擋下所有 JSX 的 `style` 屬性（規則在 `eslint-rules/no-inline-style.mjs`）。

替代做法：

| 需求 | 做法 |
|---|---|
| 版面間距、對齊 | antd 的 `Flex`、`Space`、`Row`，用 `gap` 屬性 |
| 字級與字重 | class `type-page-title`、`type-section-title`、`type-caption`，或 antd 元件的 `size` |
| 顏色 | antd 元件的 `type`、`color` 屬性，或 CSS Modules 引用 `var(--color-*)` |
| 寬度、尺寸 | CSS Modules，數值引用 `var(--space-*)` |
| 動態的值 | 用 class 名稱切換狀態，不在 `style` 內計算 |

範圍內的 inline style 已清到 0（MIL-185），規則是錯誤等級：

- 任何 `style` 屬性都讓 `npm run lint` 失敗，沒有基準額度。
- 承租人端（`src/app/tenant/**`、`src/components/Tenant*.tsx`）不在重構範圍，例外清單在 `eslint.config.mjs` 的 `inlineStyleExempt`。
- 新增頁面不得加入例外清單。

## 設定類頁面（MIL-181）

組織成員、執業主體、我的證書這類「幾個區段各管一件事」的頁面，用 `SettingsPage` 加 `SettingsSection`。收款帳戶只有一張表，用 `ListPage`。

| 元件 | 檔案 | 用途 |
|---|---|---|
| `SettingsPage` | `src/components/page/SettingsPage.tsx` | 頁首、提醒（`notices`）、由上而下的區段 |
| `SettingsSection` | `src/components/page/SettingsSection.tsx` | 一張 `Card size="small"`：標題、說明（`description`）、右側動作（`extra`） |
| `SettingsPageSkeleton` | `src/components/page/SettingsPageSkeleton.tsx` | `loading.tsx` 用的骨架畫面，頁首加兩個區段 |
| `ListTable` | `src/components/page/ListTable.tsx` | 區段內的表格。分頁與空狀態與 `ListPage` 相同 |
| `NoAccess` | `src/components/page/NoAccess.tsx` | 目前的身分看不到這一頁時的畫面。頁首加空狀態，沒有動作 |

規則：

- 頁首標題寫這一頁自己的名稱，不與頂部列的區域名稱重複。
- 區段內的清單用 `ListTable`，沒有資料時用 `EmptyState`，說明寫下一步。
- 操作欄放最右並固定，用文字連結。
- 資料在 server component 載入。載入函式回傳 `{ kind: 'forbidden' }`，頁面顯示 `NoAccess`。
- `ListPage` 的 `intro` 放頁首下方的一句說明，例如清單的範圍或限制。
- 執業主體端與證書端的送件進度共用「尚未送件」這個詞，定義在 `src/lib/status-presentation.ts` 的 `licensePhase` 與 `practitionerPhase`。

## 表單頁（#273、#274）

使用者填一組資料、一次送出的頁面（登錄物件、產生申請連結），用 `PageHeader` 加一張 `Card size="small"`，不用 `SettingsPage`。

| 元件 | 檔案 | 用途 |
|---|---|---|
| `FormPageSkeleton` | `src/components/page/FormPageSkeleton.tsx` | `loading.tsx` 用的骨架畫面，頁首加一張卡片 |
| `FormPageFields` | `src/components/page/FormPageFields.tsx` | 卡片內的 `Form` 包裝：欄位間距（留出錯誤訊息的位置）加欄位區寬度上限並靠左，卡片維持全寬。其餘屬性交給 antd 的 `Form` |
| `FormGroupTitle` | `src/components/page/FormGroupTitle.tsx` | 卡片內的小標題：h2 加 `type-section-title`，收 `id`（給單選群組的 `aria-labelledby`）與 `spaced`（在欄位群組裡面時與之後的欄位拉開距離） |
| `ContractNotice` | `src/components/ContractNotice.tsx` | 頁首下的提示框。多個原因合併成一個，取最嚴重的類型，逐項列出。一項時標題就是那一項，`body` 給 `null` 時不渲染內文區。多於一項時的標題預設「有 N 件事需要處理」，項目是提醒時用 `mergedTitle` 改成「有 N 件事要注意」 |

規則：

- 卡片內用 h2 加 `type-section-title` 當小標題，卡片本身不放標題。
- 說明放在欄位的 `extra`，一句為限。常駐說明段落不用。
- 送出鈕與「取消」在卡片底部靠左。「取消」是連結樣式，用 `<Button href>`，不用 `Link` 包 `Button`。
- 送出成功後要在換頁後仍顯示的訊息，用後台殼層 `AppShell` 的 `AntApp`，頁面自己不包 `AntApp`。
- 表單的畫面部分拆成只由屬性決定輸出的元件（例如 `RequestFormView`），勾選與失敗狀態由屬性帶入，測試用 `renderToStaticMarkup` 渲染各種狀態。

## 申請詳情（業者版，#275）

`PracticeRequestDetail` 用 `DetailPage`，不用頁籤。同時至多一個提示框、至多一顆主要按鈕。

- 提示框：剛重新產生連結的警告在頁首下（`notices`）。沒有管理人員、擬約停用的原因、擬約失敗放在「下一步」內：沒有管理人員單獨出現，後兩者合併進同一個 `ContractNotice`，用 `draftNoticeItems` 組項目，兩項以上時標題用 `ContractNotice` 預設的「有 N 件事需要處理」（兩項都擋住擬約，是待辦）。警告只在待屋主確認出現，其餘三者只在其他狀態出現，兩組不同時出現。
- 新連結放在內容區最上面的一張 `Card size="small"`，標題「給屋主的新連結」，緊接在「下一步」之後。
- 主要按鈕：待屋主確認時是「重新產生連結」。剛重新產生時，「取得屋主的申請連結」是唯一的主要按鈕，「重新產生連結」改 default。管理員的「接受」與「不接受」是決策，兩顆都 default，「接受」在前，主要按鈕 0 顆。已接受時是擬約按鈕，「結束申請」是 danger。
- 卡片標題下沒有常駐說明。含隱私與法律效果的說明（代填資料不算登錄、不佔建號，受託租賃單位只列委託人自己的部分）移到卡片內容之後，用一行次要文字，原文不改。
- 擬約失敗後，用 `FocusOnShow`（`src/components/page/FocusOnShow.tsx`）讓提示框取得焦點並捲進可視範圍。容器只有 `tabIndex={-1}`，不加 `role`，播報靠提示框自己的 `role="alert"`。產生申請連結頁用同一個元件。
- 剛重新產生的連結只在待屋主確認時畫（新連結卡片與頁首下的警告），申請離開這個狀態就忽略。
- `initialIssued` 與 `initialDraftFailure` 是元件內狀態的初始值，給測試與預覽用。測試在 `request-detail-notices.test.ts`。
