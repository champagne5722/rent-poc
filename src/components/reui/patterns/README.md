# 組合元件目錄（#1130、#1128）

做新頁面前先查這裡。目錄靠測試守住（`src/lib/ui-structure/patterns.guard.test.ts`）：目錄少列一個元件、或有元件只被一處用到，測試失敗。

規則（每條都有自動檢查，不靠這份文字）：

| 規則 | 檢查 |
| -- | -- |
| 只匯入基礎元件與語意類別，不匯入 antd、業務模組、資料讀取、別的組合元件 | G4：`rent/ds-layer-imports` |
| 不寫色碼、px、Tailwind 任意值，只用主題檔的代號 | G1：`rent/ds-no-raw-values`；G2：`token-whitelist.guard.test.ts` |
| 至少被兩個版型或頁面匯入 | G15：`patterns.guard.test.ts` |
| 基礎元件（`ui/`、`filters/`、`cascader/`、`hooks/`）的原始碼不改 | G3：`base-components.guard.test.ts` |

新增組合元件前，先確認同一種區塊已在兩處出現，並在本表加一列。

| 元件 | 用途 | 用在 |
| -- | -- | -- |
| `FilterBar` | 列表的篩選列，列表裡唯一允許可填元素的區域 | `ListTemplate`、`ListTable`、`ListSkeleton` |
| `RowGroup` | 列的清單，固定清單語意與名稱 | `ListTemplate`、`ListSkeleton` |
| `ListRow` | 列表的一列，整列連到詳情；`loading` 時是骨架。另匯出狀態標籤 `StatusBadge`（五種語意色調） | `ListTemplate`、`ListSkeleton`；`StatusBadge` 另用在 `InfoTemplate` 的標題列與 `ListTable` 的狀態欄 |
