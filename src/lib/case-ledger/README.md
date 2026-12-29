<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 的對照，句長規則不適用 -->
# `src/lib/case-ledger/`：接上案件的帳務設定

票是 MIL-123。依據：ADR-0015 決議 6、11、12，ADR-0050 決議 2、4、5、6、10。表在 migration `0060_ledger.sql` 與 `0060_ledger.sql`。

所有函式收呼叫端的組織交易 `tx`，不開交易，稽核事件與寫入同一個交易。權限由呼叫端先 `authorize()`，函式不判斷。

## 函式

| 檔案 | 函式 | 作用 |
|---|---|---|
| `open.ts` | `openCaseLedger(tx, caseId, terms)` | 合約全員完成時建立押金台帳與全部應收期別。已存在回 `already_open`。欄位不足以切期別時台帳照建、期別跳過並回報原因，不丟錯 |
| `open.ts` | `cancelPeriodsAfterTermination(tx, caseId, terminationDate)` | 提前終止：終止日之後才開始的期別改 `cancelled`，回傳期別鍵與轉成預收租金的金額。配在被取消期別上的租金先轉回預收租金（`ledger/period-release.ts`，#1784），再取消期別。呼叫端是 `terminateCasePeriods` |
| `terminate.ts` | `terminateCasePeriods(tx, caseId, terminationDate, caller)` | R14（#1037）：先鎖住這件案件依據的委託管理案件與案件（和入帳確認、結案同一把鎖，#1784），鎖到之後再判斷一次現在輪不輪到呼叫者，不輪到回 `not_found`。終止日必須在租期內，而且等於案件的終止日（`readTermination`）；案件沒有終止日時不能取消。狀態：結算中都可以，退租中只有屋主（含代屋主取消的管理員）、而且屋主有「結束此案件」的出口。通過後呼叫 `cancelPeriodsAfterTermination`。route 是 `POST /api/cases/[id]/ledger/cancel-periods`，動作 `ledger.cancel_periods` |
| `terminate.ts` | `hostCancelCaller(tx, caseId)`、`hostCancelStatus(tx, caseId)` | 主辦組織的人員走哪一條路取消、現在能不能取消（#1784）：以業者自己的授權（`ledger.cancel_periods`），或由管理員代使用代辦帳號的屋主（`ledger.cancel_periods_for_owner`）。route 與畫面的旗標共用 |
| `terminate.ts` | `readTermination(tx, caseId)`、`getTerminationDate(tx, caseId)` | 案件終止日在程式這一側唯一的入口（#1784）。哪一筆發起退租有效，由資料庫函式 `org.case_move_out` 判斷（migration 0631，規則寫在檔頭）：有寫入序號 `org.case_events.seq` 的看序號，不看事件編號與時間；上線序號之前的舊事件能確定先後的照實判斷，確定不了的回 `unconfirmed`，待人確認、不動帳、不結案。結案事件的來源（`org.case_move_out_end_source`）與租賃單位履歷（`registry.write_back_on_case_end`）呼叫同一個函式，所以不論從哪個出口結案，終止日、結束原因、結案來源、履歷都採同一筆事件。`termination-date-source.guard.test.ts` 守住：別的程式與資料庫函式不得自己讀發起退租事件。終止通知（#1603）要接在 `org.case_move_out` 裡 |
| `cancel-authority.ts` | `periodCancellers(tx, caseId, caller)`、`cancelStateAllowed(state, caller)`、`lessorSignIn(tx, caseId)` | 這件案件的應收期別現在誰能取消（#1784）：主辦組織、屋主，或業者的管理員代不能登入的屋主（`host_admin_for_owner`）。代管租賃在業者不能代收租金時（委託範圍不含收租、委託已失效）由屋主取消；包租在屋主能結束案件時屋主也能。代管租賃的出租人全部使用代辦帳號時，屋主那一格改由管理員代為取消，稽核 payload 寫 `on_behalf_of: 'proxy_owner'`。規則寫在檔頭 屋主能不能自己登入操作只有一個判斷：`lessorSignIn`（資料庫函式 `registry.case_lessor_sign_in`，0630），回 `ready`（有帳號、案件關係有效、帳號已加入組織）、`proxy_only`（全部是代辦帳號，才由管理員代屋主取消）、`not_ready`（其餘：仍由屋主取消，不擴大業者的權限，擋下的訊息照實寫屋主要先做什麼） |
| `pending-cancellation.ts` | `pendingCancellation(tx, caseId)`、`periodsCloseBlocker(tx, caseId, caller)`、`periodsCloseBlockerText(blocker, then)` | 終止日之後還沒取消的期別（#1784）。系統外結算（`case-settlement/record.ts`）與結束此案件（`case-store/case-release.ts`）遇到它一律擋下，不看是誰按的，不代為取消。訊息寫出哪幾期、收了多少（沒收寫「尚未收款」）、誰可以取消、去哪裡按。終止日用不了的既有異常（舊事件先後確定不了 `unconfirmed`、終止日不合法 `missing`、終止日不在租期內 `out_of_term`），不論有沒有期別要取消都擋下並說明，回 `termination_date_unusable` |
| `reads.ts` | `getDepositLedger`、`getDepositBalance`、`listPeriods` | 讀取。餘額由 view `org.deposit_balances` 加總 |
| `remitters.ts` | `addRemitterId`、`listRemitterIds`、`removeRemitterId` | 匯款識別。戶名與末五碼先正規化再存（`remitter-input.ts`） |
| `default-accounts.ts` | `getDefaultAccounts`、`setDefaultAccounts` | 租金與押金的預設收款帳戶。帳戶必須屬於本組織且啟用中 |
| `social-housing.ts` | `changeSocialHousing`、`listSocialHousingChanges`、`resolveSocialHousingDefault` | 社宅旗標。修改必須填原因，同交易寫紀錄、稽核並用 `notify()` 通知委託人 |
| `mandator.ts` | `notifyMandators(tx, mandateCaseId, notice)`、`mandatorEmails`、`linkedMandateCaseId` | 通知委託人：第一則帶站內通知，每位委託人另寄一封 email，寄件名義是主辦組織。社宅旗標修改與押金持有人確認（MIL-125）共用 |
| `holder-conflicts.ts` | `listHolderConflicts(tx, caseId)` | 押金所在的收款帳戶中，押金帳戶規則不是 allow 的那些 |

## 接線

- 完成事件：`src/lib/case-store/contract-subscription.ts` 的 `onContractOutcomeForCase`，案件接受 `contract_completed`（`dispatch` 回 `ok`）才呼叫 `openCaseLedger`。簽署模組的合約訂閱者原本就在同一個交易呼叫它，沒有另開路徑。
- 為了避免循環匯入，`contract-subscription.ts` 直接匯入 `./open`，不經 `index.ts`。

## 規則與假設

- 首末期不足一個月時依日數比例計算，四捨五入到元。按比例是假設，待訪談驗證。
- 約定金額取合約的押金，沒填記 0。
- 通知委託人：案件連到的委託管理案件中，有效的 `mandator` 成員。每位寄一封 email，寄件名義是主辦組織。站內通知寫進主辦組織。委託人若有自己的組織，跨組織的站內通知還沒有，現在只有 email。
- 修改原因存在 `org.case_social_housing_changes`，稽核事件只放 ID 與旗標值（原因是自由文字，可能含個資）。
- 持有人的判定看分錄：同一筆分錄同時動到 `liability.deposit.{case}` 與一個收款帳戶，押金的增減記在那個帳戶上。扣抵不經收款帳戶，不計入。
- 委託範圍是否含押金，案件上沒有資料，先當 false。

## 測試

`*.test.ts` 與原始檔同目錄，連線是 PGlite 的 `app_rw`。期別切分的表格測試在 `src/lib/receivables`。migration 的約束測試在 `src/lib/pg/case-ledger-schema.test.ts`，讀取矩陣在 `src/lib/pg/case-rls.test.ts`。
