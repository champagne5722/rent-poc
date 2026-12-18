# 基準結構與比對

ADR-0111 第一步（#855）把 114 個 migration 合併成 `db/migrations` 的領域檔。這個資料夾放證明「結構等價」的資料。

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

## 第一步拿掉的程式與測試

盤點代號見 `docs/research/rebuild-845/schema-inventory-2026-12-17.md` 第 1.2 節。

| 拿掉的檔案或內容 | 理由 |
| -- | -- |
| `practitioner-assignment` 讀寫舊指派表的分支與 `copyAssignments` | C2：表已移除，指派只存案件成員 |
| `case-store/legacy-migration`、任務 `migrate-contracts-to-cases`，與它們的測試 | C6：只把沒有案件的舊合約遷成案件 |
| `signature-routing/legacy-routing-snapshot` 與兩個測試 | C6：只讀 2026-11-28 以前的快照形狀。現行形狀的測試移到 `facts.test.ts` |
| `case-store/case-kind-migration`、`business-type-migration` 的測試（含 `.pg`） | 測升級過程。現行約束的規則移到 `pg/case-kind-schema.test.ts` |
| `practitioner-assignment/assignment-migration.test.ts`、`pg/registration-application-convert.test.ts` | 測一次性的資料搬移 |
| `request-case-link.pg`、`case-members`、`ownership-roster-registration`、`payment-accounts-holder-fk` 裡測升級過程或舊表的幾條 | 同上。其餘斷言留在原檔 |
| `pg/inspection-certificate-upgrade.test.ts` | 改名為 `pg/signature-subject-certificate.test.ts`，只留現行規則 |
| `demo-seed/seed.test.ts` 測 `0278` 的一條 | 回填檔不進基準 |

斷言因欄位或任務已移除而更新的測試：`contracts.case-kind.route`、`contracts.management.route`、`audit-jobs`、`signing-lapse/lapse.integration`、`contracts/[id]/practitioners/route`、`pg/signing-subject-generalization`。

`src/app/api/contracts/legacy-path.ts` 保留：盤點把它列進 C6，但它是現行的 `case_kind_required` 檢查。

## 第二步開工前要知道

- 第二步直接修改基準檔後，`compare` 會出現名單外的差異，這是正常的。這份快照只證明第一步。
- 第一步保留、由第二步處理：設備欄位（乙段已拿掉）、`control.orgs.kind`、預設組織的固定 id（丙段已拿掉）。
- `org.contracts.case_id` 仍可為空。建約路徑建立的合約都有案件，沒有案件的合約不能指派執業人員。
- `ledger_journals_case_fk` 與 `contract_mandate_items_unit_required` 在丙段改成已驗證，測試會檢查。
- 審核台仍有 `anchor_collision` 類型，但登錄不再建立這種項目。
- 丁段（#855）移除 `registry.ownership_roster_links`，加上 `registry.holdings`、`registry.holding_endings`、`registry.live_holdings`（0072）與 `case_terms_lease_master_overlap`（0326）。`compare` 會出現這些名單外的差異，這是預期的。
