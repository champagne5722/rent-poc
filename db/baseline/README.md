# 基準結構與比對

ADR-0111 第一步（#855）把 113 個 migration 合併成 `db/migrations` 的領域檔。這個資料夾放證明「結構等價」的資料。

| 檔案 | 內容 |
| -- | -- |
| `catalog-before-reset.json` | 合併前的系統目錄快照 |
| `catalog-before-reset.source.json` | 快照取自哪個 commit，含哪些 migration |
| `allowed-differences.json` | 允許的差異與理由。`omittedMigrations` 是基準不留的一次性回填 |

重跑：`npm run db:catalog -- compare`。`dev` 新增 migration 之後：`npm run db:catalog -- refresh --ref origin/dev`，步驟在 `scripts/db/catalog.mjs` 的檔頭。

## 比對不涵蓋的項目

- 比對在 PGlite 執行，不含 Cloud SQL 的資料庫層級設定。
- 只差函式本體的註解時，列為「只差註解」，不算差異。
- `control.listing_location_secret` 的密值由建庫時隨機產生，快照只記長度。

## 第二步開工前要知道

- 第二步直接修改基準檔後，`compare` 會出現名單外的差異，這是正常的。這份快照只證明第一步。
- 第一步保留、由第二步處理：設備欄位、`control.orgs.kind`、預設組織的固定 id。
- `org.contracts.case_id` 仍可為空。建約路徑建立的合約都有案件，沒有案件的合約不能指派執業人員。
- `ledger_journals_case_fk` 與 `contract_mandate_items_unit_required` 仍是 `NOT VALID`，與合併前相同，測試會檢查。第二步得改成已驗證。
- 審核台仍有 `anchor_collision` 類型，但登錄不再建立這種項目。
