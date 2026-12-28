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

## 鎖的順序（#1721）

寫案件的帳，上鎖順序固定：**經手紀錄（授權時）、合約、案件、押金台帳、收款帳戶、稽核鏈**。前三項是 `lockCase`（`src/lib/case-store/case-lock.ts`）與 `authorize()` 原本的順序，這裡規定押金台帳排在案件之後。

- 會寫分錄，或會改變「這件案件還能不能寫帳」的流程，必須先 `lockCase(tx, caseId)`，再讀案件狀態，再做其他事。現在有：入帳確認、取消應收期別、系統外結算。
- 要鎖押金台帳列（`SELECT … FROM org.deposit_ledgers … FOR UPDATE`）時，必須已經鎖住案件。
- 案件狀態必須在鎖住案件之後讀。在鎖之前讀到的狀態（例如 route 的權限檢查）不能拿來決定要不要寫帳。
- 一個交易鎖兩件案件時（續約結束），順序由那個流程自己固定，並寫在流程的檔頭。

理由：

1. 結案、取消應收期別都先鎖案件列。寫分錄的流程不鎖案件時，案件狀態在鎖外讀，同時送出的結案先成立，款項就寫進已結案的案件。
2. 第二階段的分錄觸發器會鎖案件列（`db/staged/ledger_guards_phase2.sql`）。先鎖押金台帳、之後才等案件的交易，會和照順序的交易互等，資料庫中止其中一個。

怎麼守：

- `lock-order.guard.test.ts` 掃原始碼。新的寫分錄入口（呼叫 `postJournal`、`reverseJournal` 的檔）與新的押金台帳鎖必須在它的登記表登記「案件由誰鎖」，沒登記就失敗；登記成自己鎖的檔，鎖案件的呼叫必須出現在鎖押金台帳之前。
- `receipt-settlement-race.pg.test.ts`「上鎖順序：案件被別的交易鎖住時…」在真實 PostgreSQL 驗證入帳確認的執行順序。新的入口照這個寫法加一項。

## 業務函式：入帳確認（MIL-125）

入口是 `src/lib/ledger/receipts.ts`，不從 `index.ts` 匯出，因為 `index.ts` 只放不碰資料庫的純函式。

| 函式 | 用途 |
|---|---|
| `confirmReceipt(tx, candidate)` | 入帳確認的唯一入口。人工、對帳檔、推送都轉成 `ReceiptCandidate`，`source` 與 `externalId` 決定去重 |
| `findConfirmationByKey`、`listReceipts`、`listAllocations`、`listPeriodViews`、`getPrepaidBalance`、`getDepositCollected` | 讀取：入帳確認、配置、含入帳狀態與差額的期別、預收租金餘額、押金累計已收 |

- `confirmReceipt` 同交易寫入：入帳確認、分錄、配置、持有人確認紀錄（押金規則為 warn 時）、通知、稽核事件。任一步失敗整筆回滾。
- 先鎖案件的押金台帳列，同一案件的入帳一次一筆。去重鍵已存在時，內容相同回傳原本那筆（`duplicate: true`），內容不同回 `idempotency_conflict`。去重鍵各組織各算各的：案件換過手時，別的組織在別件案件用過的不算，同一件案件裡任何組織用過的都算（#1593）。
- 租金：`allocateReceipt()` 預設配給最舊的未足額期別，超額寫 `liability.prepaid_rent.{case}`。押金不進應收期別。
- 押金：`evaluateHolderRule()` 判定。`block` 回 `holder_blocked`，`warn` 與 `warn_fix_mandate` 沒有 `acknowledgeHolderWarning` 時回 `holder_ack_required`，兩者都帶 `notice`。委託範圍是否含押金案件上還沒有資料，先當 false。
- 業務失敗回傳 `{ ok: false, failure }`，什麼都不寫。權限由呼叫端先 `authorize()`（動作 `ledger.record_payment`）。
- 通知的 email 在交易提交後，用 `result.notices` 呼叫 `dispatchNotificationEmail`。
- 表在 `0060_ledger.sql`：`receipt_confirmations`（只增不改）、`receipt_allocations`（只有 `active` 能由 true 改 false）、`deposit_holder_acknowledgments`（只增不改）。
- 沖銷（MIL-126）、預收抵充與改配置（MIL-127）、押金扣抵與返還（MIL-128）放在本目錄，從 `receipts.ts` 匯出。對帳檔匯入（MIL-129）組好 `ReceiptCandidate` 呼叫 `confirmReceipt`，不另寫分錄。
- 鎖的順序（#1721）：先鎖案件列（`lockCase`，和結案、取消應收期別、續約結束同一把鎖），再鎖押金台帳列。案件狀態在鎖內重讀，所以入帳與結案同時送出時只會有一個先成立，另一個照最新的狀態判斷。
- 鎖內的三項檢查在 `receipt-guards.ts`（#1721），重送已成功的入帳不受影響（先回原本那筆）：
  - 案件必須在動作表允許入帳的狀態，否則回 `wrong_state`。
  - 入帳日必須在範圍內，否則回 `value_date_out_of_range`（帶 `earliest`、`latest`）。最後一天是今天（台北，`control.clock_now()`）；第一天是租期開始日往前 366 天，案件沒有租期也沒有應收期別時是今天往前 10 年。兩個數字是 `receipt-guards.ts` 的常數，規格沒有寫，待使用者決定。
  - 押金餘額加上這一筆不得超過約定金額，否則回 `deposit_exceeds_expected`（帶 `expectedAmount`、`balance`、`acceptable`），不提供確認後放行。用押金餘額（`liability.deposit.{case}`）而不是累計已收：扣抵或返還之後補收差額仍能登錄；續約時從上一件轉入的押金也算在餘額裡，調高押金的續約只能再收差額。這一項只在這裡檢查，資料庫沒有對應的規則（續約轉入的押金得大於新約的約定金額）。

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

#1721 的資料庫防線分兩階段，都是 BEFORE 觸發器，只擋之後的寫入，不改既有的列。分階段的原因：migration 在流量切換之前執行，舊版程式還在服務（`docs/deployment.md`），會讓舊版正常操作失敗或互等的規則必須等新版全面上線後的下一次部署。

第一階段，migration `0621_ledger_guards.sql`（舊版程式仍能運作）：

- 已結束的案件不得新增分錄。終態是 `closed`、`aborted`、`terminated`、`expired`，和動作表的 `TERMINAL_CASE_STATES` 相同（`ledger-guards-schema.test.ts` 逐一比對）。這一階段只讀案件的狀態、不鎖案件列，所以擋的是結案提交之後才開始的寫入；「分錄與結案同時送出」靠應用程式的案件鎖。
- 同一個交易內結束案件並寫分錄不擋，先後都可以（續約結束在結案的同一個交易轉出押金）。案件進入終態時，觸發器在交易內的設定 `app.ledger_ending` 記下「交易編號:案件編號」，分錄的觸發器比對它。設定隨交易結束或 `ROLLBACK TO SAVEPOINT` 消失。這個記號擋的是程式的錯：它帶交易編號，別的交易留下或誤設的值對不上；應用程式刻意照格式寫出自己的交易編號就能繞過，所以它不是對惡意寫入的防線（`app.org_id` 等設定也是同樣的性質）。
- 配置寫入時期別必須生效，而且每一期的有效配置合計不得超過應收金額。觸發器先鎖住期別列，同一期的配置依序寫入。
- 入帳確認的入帳日不得晚於今天（台北）。下限要看案件的租期，由 `confirmReceipt` 檢查。

第二階段，`db/staged/ledger_guards_phase2.sql`（還不是 migration，搬的步驟在 `db/staged/README.md`）：

- 分錄寫入前用 `FOR NO KEY UPDATE` 鎖住案件列。有了它，應用程式忘了鎖案件時，結案與分錄仍然依序。舊版的入帳確認先鎖押金台帳、到這裡才鎖案件，和先鎖案件的交易會互等，所以不能和舊版並存。
- 期別還有有效配置時不得取消。加上第一階段的「配置寫入時期別必須生效」，合起來就是有效的配置不會指向已取消的期別。舊版的取消應收期別不會先讓配置失效，會被擋下，所以不能和舊版並存。
- 測試現在就跑：`ledger-guards-phase2.test.ts` 與 `ledger-guards.pg.test.ts` 先跑完 `db/migrations/`，再套暫存檔。

共同的前提與盤點：

- 寫分錄的流程必須先鎖案件、再鎖押金台帳。
- 這些檢查以 READ COMMITTED 為前提（`withTx` 的預設）。交易改用 REPEATABLE READ 以上時，並行的檢查不成立。
- 既有資料的盤點是 `org.ledger_guard_violations()`（migration `0620_ledger_guard_inventory.sql`，先於規則執行），部署時印出筆數，不改寫任何資料。每一類標明數得準（`exact`）或只能估計（`estimate`）：分錄的登錄時間是交易開始的時間，和結案的交易重疊時分不出誰先提交，所以「案件結束前後 60 秒內登錄的分錄」只能當上限。押金看餘額，和入帳確認的檢查同一個算法。示範種子跑完，數得準的五類必須都是 0（`seed.ledger-guards.test.ts`）。
- `ledger-guards-migrate.test.ts` 演練第二個 migration 失敗後的狀態與重跑。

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

一筆入帳含押金與租金時，只寫一筆 `receipt_confirmed` 分錄，同一案件。一筆匯款付兩個案件時，呼叫端拆成兩筆（ADR-0015 決議 4）。

## 沖銷

- `buildReversal(journal, input)`：`input` 帶新的 `journalId`、新的 `eventId`、`reason`、`postedAt`、`effectiveDate`。
- 原因去掉前後空白後不得為空。
- 輸入型別是 `OriginalJournal`。`ReversalJournal` 傳進去編譯不過。繞過型別時，執行時以 `reversesJournalId !== null` 拒絕。
- 沖銷分錄的 `reason` 是新欄位。MIL-117 的 `ledger_journals` 必須有對應欄位。

## 已取消期別的租金轉回預收（#1721）

`period-release.ts` 的 `releasePeriodAllocations(tx, caseId, periodIds, effectiveDate)`，不從 `receipts.ts` 匯出，唯一的呼叫端是 `case-ledger` 的取消應收期別。

- 事件 `rent_released_to_prepaid`（用 `extendLedgerRegistry` 登錄，不在 E1 的登錄表）：借 `income.rent.{案件}`，貸 `liability.prepaid_rent.{案件}`，金額是被取消期別上有效配置的合計。
- 同一個交易把這些配置標成失效，之後這筆錢和入帳時超額的預收沒有差別，預收租金餘額就是多收的金額。
- 為什麼需要：入帳時租金配到期別、貸記租金收入；期別後來因提前終止而取消，那筆錢不再是租金。不轉回去，「先入帳再取消」與「先取消再入帳」會得到兩種帳，該退的金額也看不到。`terminate-order.property.test.ts` 用隨機的金額與終止日驗證兩種順序的帳相同。
- 只處理這次取消的期別。修正前就已取消、上面還留著有效配置的期別不動，筆數由 `org.ledger_guard_violations()` 的 `allocation_on_cancelled_period` 列出，要不要補正由使用者決定。
- 系統外結算（`src/lib/case-settlement/record.ts`）不代為取消：終止日之後還有沒取消的期別時（不論上面有沒有配租金；`case-ledger` 的 `pendingCancellation`），它回 `periods_pending_cancellation`，請使用者先取消應收期別。結案後不能再取消，放行的話多繳的租金會留在租金收入，沒有配置的也會留成生效未入帳的期別。只擋自己能取消的人：屋主路徑與委託範圍不含收租的業者不擋，否則案件結不了。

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
- `confirm-receipt-limits.pglite.test.ts`、`receipt-settlement-race.pg.test.ts`（#1721）：入帳確認的案件狀態、入帳日範圍、押金上限；入帳與系統外結算同時送出（真實 PostgreSQL）。
- `src/lib/pg/ledger-guards-schema.test.ts`、`ledger-guards-phase2.test.ts`、`ledger-guards.pg.test.ts`、`ledger-guards-migrate.test.ts`（#1721）：盤點、兩個階段的規則、並行、migration 的失敗與重跑。
- `src/lib/pg/ledger-schema.test.ts`：ADR-0015 實測結果的 15 個情境加欄位約束。
