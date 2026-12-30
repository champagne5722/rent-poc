# ledger：鏡像帳

鏡像帳分兩層。純函式層（MIL-159）不碰資料庫：分錄檢查、沖銷建構、事件登錄、科目編碼。資料庫層（MIL-117）是 `post.ts` 與 `store.ts`，加上 `db/migrations/0060_ledger.sql` 的兩張表與觸發器。依據是 ADR-0015 決議 2 到 5、13，與 ADR-0050 決議 1 到 3。

`index.ts` 只匯出純函式與型別。`postJournal()` 與 `reverseJournal()` 不從 `index.ts` 匯出，只有本目錄內的業務函式能用（`post.guard.test.ts` 掃描原始碼把關）。純函式層不匯入 `src/lib/db.ts`，時間與 ID 都由參數傳入。

## 寫入入口（資料庫層）

| 函式 | 用途 |
|---|---|
| `postJournal(tx, input, registry = defaultLedgerRegistry)` | 依事件類型與 payload 建分錄並寫入。`org_id` 取自 `tx` 的組織脈絡。 |
| `reverseJournal(tx, input)` | 讀出原分錄，產生借貸互換的沖銷分錄並寫入。 |

- `tx` 是 `OrgTx`（`withTx` 的 org 或 operator 脈絡）。呼叫端的交易失敗時，分錄一起回滾。
- 失敗回傳 `LedgerResult` 的錯誤清單，不丟錯，什麼都不寫。資料庫約束與觸發器擋下時仍會丟錯，那代表程式有誤。
- 錯誤碼多四個：`duplicate_event`（業務事件鍵已寫過）、`journal_not_found`（含別的組織的分錄）、`already_reversed`、`case_mismatch`（`reverseJournal` 的選填 `caseId` 與原分錄不同）。
- 登錄時間（`posted_at`）一律取資料庫的交易時間，呼叫端不能指定，報表月份才不會被倒填。
- 科目類型 `asset`、`liability`、`income` 在資料庫的 CHECK 與 `ACCOUNT_KINDS` 各有一份。新增事件類型不受影響，但事件需要新的科目類型時，要同時改 migration 與 `accounts.ts`。
- 新增事件類型：寫事件定義，用 `extendLedgerRegistry` 擴充登錄表，當 `postJournal` 的第三個參數傳入。不改 `post.ts`，也不改 migration（資料庫的事件類型欄位是開放字串）。
- 業務函式（`confirmReceipt()` 等）放在本目錄，組好 payload 再呼叫 `postJournal()`。F 線的 `recordHandoverRelease`、`recordHandoverReceipt` 也放這裡（ADR-0024）。

## 鎖的順序（#1784）

寫案件的帳，上鎖順序固定：**（委託管理案件）、經手紀錄（授權時）、合約、案件、押金台帳、收款帳戶、稽核鏈**。經手紀錄、合約、案件是 `lockCase`（`src/lib/case-store/case-lock.ts`）與 `authorize()` 原本的順序，這裡規定押金台帳排在案件之後。

- 會寫分錄，或會改變「這件案件的期別還能不能配置」的流程，必須先 `lockCase(tx, caseId)`，再讀案件與期別，再做其他事。現在有：入帳確認、取消應收期別、系統外結算、結束此案件（它用 `FOR UPDATE` 鎖同一列）、取消退租。
- 要鎖押金台帳列時，必須已經鎖住案件。不論用哪一種寫法：`SELECT … FOR UPDATE`、`FOR NO KEY UPDATE`、`FOR SHARE`、`FOR KEY SHARE`、`UPDATE`、`DELETE`、`MERGE`、`LOCK TABLE`。
- 委託有沒有效會決定能不能寫、而且寫入不能復原的流程（現在只有取消應收期別），在授權之前先 `lockMandatesOf(tx, caseId)`。委託生效、終止、到期都是先持有委託管理案件、再動底下的租賃案件，所以委託必須排在最前面，順序反過來會互等。其他流程不必鎖。
- 期別與配置必須在鎖住案件之後讀。在鎖之前讀到的內容（例如 route 的權限檢查）不能拿來決定怎麼配置。
- 一個交易鎖兩件案件時（續約結束），順序由那個流程自己固定，並寫在流程的檔頭。

理由：取消應收期別、結案都先鎖案件列。入帳確認不鎖案件時，取消與入帳不會依序進行：入帳算好的配置可能落在正要取消的期別上，租金就留在已取消的期別。順序反過來（先鎖押金台帳、之後才等案件）的交易，會和照順序的交易互等，資料庫中止其中一個。

怎麼守：

- `lock-order.guard.test.ts` 掃原始碼（規則在 `lock-order-test-kit.ts`，讀 TypeScript 語法樹）。新的寫分錄入口（`src/lib/ledger/` 裡呼叫 `postJournal`、`reverseJournal` 的檔）與任何鎖押金台帳的檔，必須在它的登記表登記「案件由誰鎖」，沒登記就失敗。登記成自己鎖的檔，每個鎖押金台帳的函式都必須先鎖案件；登記成由呼叫端鎖的，每個呼叫端也要登記，一直到自己鎖的那一層。SQL 寫在函式外面、掃描判斷不了先後時也失敗。規則是粗的，寧可多登記：同一段 SQL 字串提到 `deposit_ledgers`，又有 `UPDATE`、`DELETE`、`SHARE`、`LOCK` 其中一個字，就要登記，其實只鎖別的表也一樣。「先鎖案件」只認呼叫 `lockCase` 或 `lockReceiptCase`，自己寫的 SQL 不算。這是防失手的輔助，不是證明：它只比原始碼的文字先後，看不到執行時走哪一條路（案件鎖寫在條件式裡而被略過時照樣通過），所以每個鎖押金台帳的入口必須在登記表登記一項真實 PostgreSQL 的執行測試，沒登記或那一項不存在就失敗。
- `src/app/api/cases/prepaid-termination-race.pg.test.ts`「上鎖順序：…」在真實 PostgreSQL 驗證入帳確認的執行順序。新的入口照這個寫法加一項。
- `src/app/api/cases/prepaid-termination-mandate-race.pg.test.ts` 在真實 PostgreSQL 驗證委託終止與取消應收期別的兩種先後，以及沒有互等。

## 取消應收期別時轉回預收（#1784）

`period-release.ts` 的 `releasePeriodAllocations(tx, caseId, periodIds, fallbackDate)`，不從 `receipts.ts` 匯出，唯一的呼叫端是 `case-ledger` 的取消應收期別。

- 事件 `rent_released_to_prepaid`（用 `extendLedgerRegistry` 登錄，不在 E1 的登錄表）：借 `income.rent.{案件}`，貸 `liability.prepaid_rent.{案件}`。
- 被取消期別上的有效配置標成失效，金額轉到預收租金。先轉、再取消期別：有效的配置不會有一刻指向已取消的期別。
- 分錄的生效日取原本那筆款項的入帳日，不取終止日。一次取消牽涉到入帳日不同的幾筆款項時，每個入帳日各一筆分錄。這樣「先入帳再取消」與「先取消再入帳」不只餘額相同，用任何一天截帳也相同；轉回預收也不會早於入帳本身。
- 只處理這次取消的期別。之前就已取消、上面還留著有效配置的期別（修正前留下的）不動。

## 續約的押金移轉：鎖與寫入的順序（#1557）

`deposit-transfer.ts` 只寫帳，不自己鎖案件。唯一的呼叫端是 `src/lib/case-store/renewal-settlement.ts`，鎖與寫入的順序由它固定：

1. 鎖：上一件案件（`lockCase`）、上一件的押金台帳（`lockDepositLedger`）、續約案件、續約案件的押金台帳、收款帳戶、稽核鏈。每一件都是先案件、再押金台帳；兩件之間固定先上一件。
2. 讀：全部條件在鎖住之後才讀。
3. 寫：上一件的轉出分錄、上一件的押金台帳結清、上一件結案、續約案件的轉入分錄、通知、稽核。全部在同一個交易。

轉出的分錄寫在上一件結案**之前**，轉入寫在還在生效中的續約案件，所以沒有任何一筆分錄寫進已經結束的案件。續約簽完的當下，`lockSourceBeforeActivation` 在案件生效（會寫稽核）之前先鎖上一件與它的台帳。

#1784（取消應收期別時轉回預收、鎖的順序）已經併入 `dev`，這一件是後併入的，照上面「鎖的順序」做了四件事：

- `lock-order.guard.test.ts` 登記 `lib/ledger/deposit-transfer.ts`：寫分錄的 `recordDepositTransfer` 與鎖押金台帳的 `lockDepositLedger`，呼叫端都是 `lib/case-store/renewal-settlement.ts`，自己先 `lockCase`。
- `settleRenewalPair` 開頭直接寫 `lockCase` 上一件、再 `lockDepositLedger`（原本包在 `assess` 呼叫的 `lockSource` 裡，執行順序相同）。守門掃原始碼，要在寫分錄的同一個函式看得到 `lockCase`。
- 登記的執行測試是 `src/app/api/cases/case-renewal-settlement.pg.test.ts` 的「上鎖順序：上一件案件被別的交易鎖住時，每日排程在案件這一關等，還沒有鎖兩件的押金台帳」。
- migration 從 `0560` 改成 `0640`：`0631`（#1784）也重寫 `registry.write_back_on_case_end`，這一件必須排在它之後，並以它的本體為底再加續約的結束日期。

守門的一個限制：它把每個檔當成 TSX 解析，`<T>(…) =>` 會被當成標籤，同一個檔後面的函式就全部算進前一個函式。泛型箭頭函式寫成 `<T,>(…) =>`。`settleDepositLedger`（把上一件的台帳記成結清）沒有登記得到，一個檔只能登記一個函式；它只在 `settleRenewalPair` 鎖完之後呼叫。

#1721（入帳日與押金上限）也已經併入 `dev`。它只管入帳確認：續約轉入的押金只有分錄，不經過它的觸發器，不受入帳日下限與押金上限限制；轉入後餘額已達約定金額時不得再登錄押金，和它的說明一致。這一件後併入時只改測試資料：登錄入帳的案件要先有簽完的合約，所以 `renewal-settlement-suite.ts` 的 `pair()` 與 `renewAgain()`、`case-renewal-settlement-test-kit.ts` 的 `seed()` 改用 `openSignedCaseLedger`（`src/lib/pg/signed-contract-test-kit.ts`）開帳。正式程式沒有改。

還有一張帳務修正沒有併入 `dev`。下表是讀它的分支之後確認的，兩種先後都試併過：

| 票（分支） | 它的規則 | 這裡為什麼成立 | 後併入的那一張要改什麼 |
|---|---|---|---|
| #1781（`claude/split-closed-case-ledger`） | 已結束的案件不得新增分錄（migration `0625` 的觸發器，寫分錄前鎖案件列再看狀態；同一個交易內結案並寫分錄不擋） | 兩筆分錄寫入時案件都還在生效中，而且案件列已經被這個交易鎖住，觸發器不會多等 | `lock-order.guard.test.ts` 已經有 `lib/ledger/deposit-transfer.ts` 的登記（見下面 #1784），它的分支若另有一份這個檔，合併時留 `dev` 這一份的這兩項；照它的規定在 `case-closed-ledger.pg.test.ts` 加一項並行測試，或指到 `src/app/api/cases/case-renewal-settlement.pg.test.ts` |

雙方同意提前終止（#1786，`claude/mutual-early-termination-gkqz4w`）在發起退租時登記，案件當下進退租中；這裡看到上一件不是生效中就不處理，兩邊都不用改。

## 業務函式：入帳確認（MIL-125）

入口是 `src/lib/ledger/receipts.ts`，不從 `index.ts` 匯出，因為 `index.ts` 只放不碰資料庫的純函式。

| 函式 | 用途 |
|---|---|
| `confirmReceipt(tx, candidate)` | 入帳確認的唯一入口。人工、對帳檔、推送都轉成 `ReceiptCandidate`，`source` 與 `externalId` 決定去重 |
| `lockDepositLedger`、`recordDepositTransfer`、`settleDepositLedger` | 續約時的押金移轉（#1557）。一件案件寫一邊，兩邊用同一個編號連起來。只給 `case-store/renewal-settlement.ts` 呼叫 |
| `findConfirmationByKey`、`listReceipts`、`listAllocations`、`listPeriodViews`、`getPrepaidBalance`、`getDepositCollected` | 讀取：入帳確認、配置、含入帳狀態與差額的期別、預收租金餘額、押金累計已收 |

- `confirmReceipt` 同交易寫入：入帳確認、分錄、配置、持有人確認紀錄（押金規則為 warn 時）、通知、稽核事件。任一步失敗整筆回滾。
- 先鎖案件列（`lockCase`，和取消應收期別、結案同一把鎖，#1784），再鎖案件的押金台帳列，同一案件的入帳一次一筆。期別與配置在鎖內讀，入帳與取消應收期別同時送出時依序進行。去重鍵已存在時，內容相同回傳原本那筆（`duplicate: true`），內容不同回 `idempotency_conflict`。去重鍵各組織各算各的：案件換過手時，別的組織在別件案件用過的不算，同一件案件裡任何組織用過的都算（#1593）。
- 租金：`allocateReceipt()` 預設配給最舊的未足額期別，超額寫 `liability.prepaid_rent.{case}`。押金不進應收期別。
- 押金：`evaluateHolderRule()` 判定。`block` 回 `holder_blocked`，`warn` 與 `warn_fix_mandate` 沒有 `acknowledgeHolderWarning` 時回 `holder_ack_required`，兩者都帶 `notice`。委託範圍是否含押金案件上還沒有資料，先當 false。
- 日期或押金金額填錯時擋下（`receipt-guards.ts`，見下一節）。
- 業務失敗回傳 `{ ok: false, failure }`，什麼都不寫。權限由呼叫端先 `authorize()`（動作 `ledger.record_payment`）。
- 通知的 email 在交易提交後，用 `result.notices` 呼叫 `dispatchNotificationEmail`。
- 表在 `0060_ledger.sql`：`receipt_confirmations`（只增不改）、`receipt_allocations`（只有 `active` 能由 true 改 false）、`deposit_holder_acknowledgments`（只增不改）。
- 沖銷（MIL-126）、預收抵充與改配置（MIL-127）、押金扣抵與返還（MIL-128）放在本目錄，從 `receipts.ts` 匯出。對帳檔匯入（MIL-129）組好 `ReceiptCandidate` 呼叫 `confirmReceipt`，不另寫分錄。

### 入帳日與押金金額的界線（#1721）

在押金台帳的鎖內、去重之後檢查，所以重送已成功的入帳不受影響。被擋下時什麼都不寫，同一張表單改好可以再送。

| 界線 | 失敗代碼 | 依據 |
|---|---|---|
| 入帳日不得晚於今天 | `value_date_in_future` | 入帳確認記的是已經收到的款項。今天是台北日期，取 `control.clock_now()` |
| 入帳日不得早於簽約日；租約先開始、之後才簽的，不得早於租約開始日 | `value_date_before_lease` | `org.case_receipt_floor(案件)` 的 `earliest`：簽約日與租約開始日較早的那一天。早於它的是什麼問題看同一列的 `before_problem`，應用程式、資料庫的規則與盤點都讀這兩欄 |
| 案件要有簽約日的紀錄 | `signing_date_missing` | 沒有時不猜日期，請人補簽約日 |
| 入帳日早於簽約日時，案件要有租約開始日的紀錄 | `term_start_missing` | 可能是先起租、後簽約的舊約，分不清是不是填錯，所以不說日期填錯，請人補租約開始日。簽約日當天或之後的入帳一定在界線內，照收 |
| 押金餘額加上這一筆不得超過約定金額 | `deposit_exceeds_expected` | 看 `org.deposit_balances` 的餘額，不看累計已收：扣抵、返還之後能補收差額，續約轉入的押金也算在內 |

簽約日的來源：

- 線上簽署：出租人與承租人都簽完的那一天（台北日期）。執業人員的簽署不算，兼任當事人的算那一方。和包租契約書印的簽約日同一個規則（#1315）。
  - 只採當事人自己的簽署時間。服務商的「全部完成」事件先到時，不拿完成時間頂替；之後收到個別的簽署事件時補上。任何一方拿不到，就是缺簽約日（`signing_date_missing`），請人補（#1793）。
  - 簽署時間一律是 `org.signers.signed_at`，寫入時資料庫檢查時間（不得早於送簽，也不得是未來）。可不可以採用只有一個判斷 `org.signer_own_signed_at`，入帳、盤點、文件頁與補記共用，不分服務商：必須在 `control.inbox_messages` 對得到同一個 Email、同一個時間的「已簽」事件。模擬簽署也一樣，事件由簽署模組的模擬功能寫進去；`/api/mock/advance` 收到「全部完成」時，先替還沒簽的人逐一簽完。更新之前的模擬合約沒有這些事件：migration 0622 替時間確定是本人簽的簽署人補一則（任務還沒結束，或時間早於完成時間），`last_error` 寫明是升級時補的；時間等於完成時間的分不出是不是代填，不補，仍缺簽約日。所以逐人簽完的舊合約照常登錄入帳，只收到「全部完成」的仍擋下（`contracts.legacy-signing.route.test.ts`，舊資料由基準程式建）。
  - Email 寫進資料庫時由觸發器去前後空白、轉小寫（`control.normalize_signing_email`），程式與資料庫都直接比相等。寫法有變時，原本的寫法留在 `event_email_original`、`email_original`。
  - 一份合約的簽約日由 `org.contract_signed_on` 算。包租文件頁的線上簽約日讀同一個函式，不自己推算。
  - 有可採用的時間之後，晚到或重送的其他事件不會改它。沒有可採用的時間（空值，或 #1793 之前的程式填的完成時間、處理時間）時，同一位簽署人的有效事件晚到就換成那則事件的時間，入帳與盤點隨即恢復。
  - 限制：個別事件在更新之前就收過、當時被略過的，重送會被去重，不會自動補，照下一段由平台人員補。
- 紙本簽署：業者在紙本簽署登記的簽署日（`org.paper_signings.signed_on`），不是上傳日，也不是對方按確認的那一天。
- 只看案件目前的合約，而且合約與簽署任務都已完成。租約開始日取案件的租期，沒有時取最早的應收期別起日。

缺簽約日或租約開始日時由誰補：正式流程簽完的案件兩個都有，缺的是舊資料。現在沒有自己補的畫面，錯誤訊息請使用者備妥雙方簽好的合約、聯絡平台。平台人員照合約核對後補：簽約日補簽署紀錄（點點簽先找那位簽署人自己的「已簽」事件，inbox 沒有就向服務商查並補進去，再把 `org.signers.signed_at` 改成那則事件的時間），租約開始日補 `org.cases.term_start`。這段人工處理還沒有實際演練過。補好之後同一張表單能再送（`confirm-receipt-limits.pglite.test.ts`）。合約和系統的日期對不起來時先不補，由平台人員向出租人與承租人確認。

補登的舊約現在沒有自己的入口（#1752 還沒做），只能用上面兩種方式簽，租約開始日會早於簽約日，下限就是原租約開始日。#1752 的租約沒有簽署紀錄，接上時必須在 `org.case_receipt_floor` 加它的來源，否則它的入帳會被 `signing_date_missing` 擋下。

定金（ADR-0015 的補充，#1793）：

- 付定金時租約還沒成立，不登入帳。簽約當天抵作押金或租金時才登，用途選押金或租金。
- 入帳日填抵作日。這是「入帳日等於銀行日」的唯一例外，其他款項的入帳日一律是銀行紀錄上的日期。
- 必須寫下實際收款日。入帳的表單沒有備註欄，所以附原匯款證明，檔名寫實際收款日，例如「定金 2026-10-15.pdf」。檔名存在 `org.receipt_confirmations.evidence_name`。程式分不出一筆入帳是不是定金，所以不檢查有沒有寫。
- 獨立的定金紀錄另外開票。

操作手冊（`docs/manual/cases/progress.md`「規則與限制」）、`GLOSSARY.md` 的「入帳日」「定金」與 ADR-0015 必須和這裡一致。

資料庫有同一組規則（migration `0622_receipt_limits.sql`），擋的是沒有經過 `confirmReceipt` 的寫入：

- 在交易提交時驗整筆入帳（延遲的約束觸發器 `receipt_confirmations_limits` 與 `ledger_journals_receipt_matches`），分錄的明細與入帳確認誰先寫都可以。分錄表頭必須最先寫，見下面的限制。正式程式不得使用 `SET CONSTRAINTS` 提前觸發（守門：`src/lib/pg/set-constraints.guard.test.ts`）。
- `receipt_confirmed` 分錄和入帳確認必須是同一筆（`org.receipt_journal_matches`），缺一邊就拒絕：
  - 分錄的銀行日（`effective_date`）等於入帳日（`value_date`）。
  - 借方是入帳確認的收款帳戶，合計等於金額。
  - 用途是押金的只能記押金；用途是租金的記租金收入，超額部分記預收租金。
  - 所以只驗分錄本身的測試不得寫 `receipt_confirmed`，用 `journal-test-kit.ts`。
- 登錄押金的交易必須是 READ COMMITTED（`withTx` 的預設）。更高的隔離等級讀不到最新的餘額，直接拒絕。
- 只管入帳：續約轉入、扣抵、返還、沖銷不是入帳的分錄，不驗。續約轉入的押金不受押金上限限制；轉入後餘額已達或超過約定金額時，不得再登錄押金。

已知限制（#1793，主控定，不另加規則）：

- **事件類型標錯**：資料庫只驗標成 `receipt_confirmed` 的分錄，以及有入帳確認的分錄。程式把收款標成別的事件類型、又沒寫入帳確認時，資料庫不會擋。這是寫帳程式的錯，由分錄模板的測試守（`events.test.ts`）。
- **寫入順序**：先寫分錄表頭，再寫明細與入帳確認。先寫入帳確認會當場被外鍵拒絕，不會記錯帳。
- **等鎖跨午夜**：「今天」是交易開始的時間。交易在午夜前開始、等鎖等到午夜後，填新的一天會被當成明天而拒絕。重新送出就會成功，不會記錯帳。

既有資料的筆數用 `org.receipt_limit_violations()` 數，部署時印出，不改寫。`verdict` 是 `unknown` 的三類是分不清，不是不符：缺簽約日的入帳、缺租約開始日的入帳，以及 `case_signing_date_missing`。最後一類數的是案件：已開帳（有押金台帳）但缺簽約日，之後登錄入帳會被擋，還沒有入帳的也算。示範種子跑完每一類都必須是 0（`seed.receipt-limits.test.ts`）。

## 資料庫的防線

migration `0060_ledger.sql` 建 `org.ledger_journals` 與 `org.ledger_entries`。純函式層的檢查不取代它們，資料庫是最後一道防線。

- 兩張表都 ENABLE 與 FORCE RLS，政策限 `app_rw`，只有 SELECT 與 INSERT。複合外鍵 `(org_id, case_id, journal_id)`。
- 延遲約束觸發器掛在兩張表：每筆至少 2 列、借貸相等、檢查時比對 `app.org_id`（提交前切換組織脈絡仍被擋）。
- `posted_txid` 由觸發器覆寫成目前交易，明細只准在建立分錄的同一個交易寫入。
- UPDATE、DELETE 由列層級觸發器擋，TRUNCATE 由語句層級觸發器擋。`app_rw` 本來就沒有這三種權限。
- 沖銷：`UNIQUE (org_id, reverses_journal_id)` 保證最多沖銷一次，觸發器雙向比對借貸、擋下沖銷分錄再被沖銷、要求案件相同。`reason` 欄位必填且不得空白。
- `UNIQUE (org_id, business_event_type, business_event_id)` 擋下用舊 ID 重寫。
- 金額 `bigint`，CHECK 限制在 0 到 2^53 - 1，恰好一欄大於 0。
- `case_id` 有到 `cases` 的複合外鍵 `(org_id, case_id)`（MIL-123）：案件必須存在且屬於同一個組織。寫分錄的測試必須先建案件，用 `src/lib/pg/test-cases.ts` 的 `seedCases()`。
- 案件成員的讀取政策：出租人（代管案件是屋主）、承租人、共同承租人，與動作表的 `ledger.read` 一致。view `org.deposit_balances` 設了 `security_invoker`。
- 收款帳戶是否屬於本組織由 MIL-118 處理，科目編碼目前只檢查格式。

## 規則

- ID 參數一律 `string`，只准英數、底線與連字號，長度 1 到 64。ULID 與 UUID 都符合。
- 金額一律整數新台幣元，必須是 `Number.isSafeInteger`。借貸合計用 `BigInt` 加總，不會因超過安全整數而失真。
- 每列明細恰好一欄大於 0。每筆分錄至少 2 列，借方合計等於貸方合計。
- 失敗時回傳錯誤清單，不丟錯。只有程式寫錯（例如科目 ID 不合法、事件類型重複）才丟 `RangeError`。

## 匯出

| 函式 | 用途 |
|---|---|
| `validateJournal({ lines })` | 檢查列數、科目編碼、金額、每列單邊、借貸平衡。回傳 `{ ok: true }` 或完整錯誤清單。 |
| `buildJournal(registry, input)` | 依事件類型查登錄表，解析 payload，套模板，再用 `validateJournal` 檢查。`eventType` 是開放字串。 |
| `buildReversal(journal, input)` | 產生借貸互換的沖銷分錄。必須帶原因。輸入只收 `OriginalJournal`。 |
| `defineLedgerEvent(input)` | 定義一個事件類型與它的分錄模板。 |
| `createLedgerRegistry(defs)`、`extendLedgerRegistry(base, defs)` | 建立或擴充登錄表。事件類型重複會丟錯。 |
| `defaultLedgerRegistry` | E1 的六個事件。 |
| `bankAccount`、`depositAccount`、`prepaidRentAccount`、`rentIncomeAccount`、`deductionIncomeAccount` | 產生科目編碼。 |
| `parseAccountCode`、`naturalBalance` | 解析科目編碼，算自然方向餘額。 |
| `accountTotals(journals)` | 加總各科目的借方與貸方。 |
| `readId`、`readAmount`、`asRecord` | 寫事件的 `parsePayload` 時用的欄位檢查工具。 |

## 科目編碼

格式固定三段：`{類型}.{名稱}.{ID}`。類型只有 `asset`、`liability`、`income`。

| 科目 | 編碼 |
|---|---|
| 收款帳戶 | `asset.bank.{payment_account_id}` |
| 押金負債 | `liability.deposit.{case}` |
| 預收租金負債 | `liability.prepaid_rent.{case}` |
| 租金收入 | `income.rent.{case}` |
| 扣抵收入 | `income.deduction.{case}` |

收款帳戶用 ID，不用遮罩識別，因為同銀行同末四碼的遮罩識別會撞（ADR-0015 決議 2）。

## E1 的六個事件

| 事件 | payload | 借方 | 貸方 |
|---|---|---|---|
| `receipt_confirmed` | `paymentAccountId`、`deposit`、`rent`、`prepaidRent`（後三項缺值視為 0，合計必須大於 0） | 收款帳戶，合計金額 | 押金、租金收入、預收租金，金額為 0 的不產生明細 |
| `prepaid_applied` | `amount` | 預收租金 | 租金收入 |
| `deposit_deducted` | `amount` | 押金 | 扣抵收入 |
| `deposit_returned` | `paymentAccountId`、`amount` | 押金 | 收款帳戶 |
| `funds_handed_over` | `fromPaymentAccountId`、`toPaymentAccountId`、`amount` | 收受方帳戶 | 交付方帳戶 |
| `reversal` | 不得直接寫入，由 `buildReversal` 產生 | 原分錄的貸方 | 原分錄的借方 |

續約時另有兩個事件（#1557，ADR-0123），用 `extendLedgerRegistry` 登錄，不在 E1 的註冊表。同一個組織時錢沒有離開收款帳戶，兩件案件的帳戶與押金合計都不變。兩件案件在不同組織時現在不處理（`cross_org_unsupported`，ADR-0123 決議 9）：兩個組織的帳要在同一個交易寫，就得提前觸發延後的帳務檢查，正式程式不得這樣做（#1793）。

| 事件 | payload | 借方 | 貸方 |
|---|---|---|---|
| `deposit_transferred_out`（`deposit-transfer-events.ts`） | `accounts`：每個收款帳戶與金額 | `liability.deposit.{案件}` | 各收款帳戶 |
| `deposit_transferred_in`（`deposit-transfer-events.ts`） | `accounts`：每個收款帳戶與金額 | 各收款帳戶 | `liability.deposit.{案件}` |

一筆入帳確認只有一個用途，對一筆 `receipt_confirmed` 分錄。一筆匯款同時付押金與租金時，拆成兩筆入帳確認，各寫一筆分錄；模板收得下押金與租金同時有值，但提交時會被資料庫拒絕（migration 0622）。一筆匯款付兩個案件時也拆成兩筆（ADR-0015 決議 4）。

## 沖銷

- `buildReversal(journal, input)`：`input` 帶新的 `journalId`、新的 `eventId`、`reason`、`postedAt`、`effectiveDate`。
- 原因去掉前後空白後不得為空。
- 輸入型別是 `OriginalJournal`。`ReversalJournal` 傳進去編譯不過。繞過型別時，執行時以 `reversesJournalId !== null` 拒絕。
- 沖銷分錄的 `reason` 是新欄位。MIL-117 的 `ledger_journals` 必須有對應欄位。

## 新增事件（給 F 線等其他線）

只加事件定義，不改本模組。

```ts
import { defineLedgerEvent, extendLedgerRegistry, defaultLedgerRegistry, readId, readAmount, asRecord } from '@/lib/ledger';

const handoverReleased = defineLedgerEvent({
  type: 'handover_released',
  label: '移交交出側',
  parsePayload: (raw) => { /* 用 asRecord、readId、readAmount 讀欄位 */ },
  template: (payload, { caseId }) => [ /* 借方兩列、貸方一列都可以 */ ],
});

const registry = extendLedgerRegistry(defaultLedgerRegistry, [handoverReleased, handoverReceived]);
```

- `template` 可回傳任意列數。ADR-0024 的移交分錄是「借方兩列（押金、預收），貸方一列」，介面裝得下。`extension.test.ts` 用同樣形狀證明。
- 登錄表由呼叫端組裝。`defaultLedgerRegistry` 只含 E1 的事件。
- 事件類型字串必須是小寫英文加底線，開頭是字母。

## 測試

- `validate.test.ts`、`accounts.test.ts`、`events.test.ts`、`journal.test.ts`、`reversal.test.ts`：表格測試，期望值是手寫字面值。
- `property.test.ts`：種子亂數（mulberry32）產生事件序列，驗證每筆分錄平衡，餘額等於另一套手算模型。
- `extension.test.ts`：測試用的擴充事件，證明核心函式沒有依事件類型分支。另有原始碼守門測試，核心檔案不得出現 E1 事件類型的字串常值，範圍含 `post.ts` 與 `store.ts`。
- `post.pglite.test.ts`：`postJournal`、`reverseJournal` 經 `withTx` 寫進 PGlite，含擴充事件。
- `post.property.test.ts`：隨機事件序列寫進資料庫，每筆平衡，餘額等於手算。
- `post.guard.test.ts`：寫入入口只有本目錄能用。
- `ledger.pg.test.ts`：真實 PostgreSQL（需 `TEST_DATABASE_URL`），含併發。
- 入帳日與押金的界線（#1721）：`confirm-receipt-limits.pglite.test.ts`（每一種邊界）、`src/app/api/contracts/contracts.receipt-date.route.test.ts`（從簽約走到登錄入帳）、`src/app/api/cases/case-receipts-limits.pg.test.ts`（同時登錄，真實 PostgreSQL）、`src/lib/pg/receipt-limits-schema.test.ts`（資料庫規則、既有資料的盤點、migration 失敗與重跑）。
- 測試要登錄入帳時，案件必須有簽完的合約：用 `src/lib/pg/signed-contract-test-kit.ts` 的 `signCaseContract()`。
- `src/lib/pg/ledger-schema.test.ts`：ADR-0015 實測結果的 15 個情境加欄位約束。
