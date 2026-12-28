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

## 續約的押金移轉：鎖與寫入的順序（#1557）

`deposit-transfer.ts` 只寫帳，不自己鎖案件。唯一的呼叫端是 `src/lib/case-store/renewal-settlement.ts`，鎖與寫入的順序由它固定：

1. 鎖：上一件案件（`lockCase`）、上一件的押金台帳（`lockDepositLedger`）、續約案件、續約案件的押金台帳、收款帳戶、稽核鏈。每一件都是先案件、再押金台帳；兩件之間固定先上一件。
2. 讀：全部條件在鎖住之後才讀。
3. 寫：上一件的轉出分錄、上一件的押金台帳結清、上一件結案、續約案件的轉入分錄、通知、稽核。全部在同一個交易。

轉出的分錄寫在上一件結案**之前**，轉入寫在還在生效中的續約案件，所以沒有任何一筆分錄寫進已經結束的案件。續約簽完的當下，`lockSourceBeforeActivation` 在案件生效（會寫稽核）之前先鎖上一件與它的台帳。

同時在做的三張帳務修正都還沒併入 `dev`。下表是讀它們的分支之後確認的，「先併入的是它」與「先併入的是 #1557」兩種順序都試併過：

| 票（分支） | 它的規則 | 這裡為什麼成立 | 後併入的那一張要改什麼 |
|---|---|---|---|
| #1781（`claude/split-closed-case-ledger`） | 已結束的案件不得新增分錄（migration `0625` 的觸發器，寫分錄前鎖案件列再看狀態；同一個交易內結案並寫分錄不擋） | 兩筆分錄寫入時案件都還在生效中，而且案件列已經被這個交易鎖住，觸發器不會多等 | `lock-order.guard.test.ts` 的 `JOURNAL_WRITERS` 與 `DEPOSIT_LEDGER_LOCKERS` 各加一列 `'lib/ledger/deposit-transfer.ts': { by: 'caller', callers: ['lib/case-store/renewal-settlement.ts'] }`；照它的規定在 `case-closed-ledger.pg.test.ts` 加一項並行測試，或指到 `src/app/api/cases/case-renewal-settlement.pg.test.ts` |
| #1784（`claude/split-prepaid-termination-lh8uzh`） | 寫案件的帳一律先 `lockCase` 再鎖押金台帳；入帳確認也先鎖案件 | 順序相同。入帳確認改成先鎖案件之後，和這裡在案件列就排隊，不會一個拿著台帳等案件 | 同一份 `lock-order.guard.test.ts` 的同兩列登記（#1781 與 #1784 各有一份這個檔，它們之間要先合成一份） |
| #1721（`claude/split-receipt-limits`） | 入帳日與押金上限只管入帳確認；續約轉入的押金只有分錄，不受上限限制 | 轉入不是入帳確認，不經過它的觸發器。轉入後餘額已達約定金額時，不得再登錄押金，和它的說明一致 | 只有測試資料：登錄入帳的案件要先有簽完的合約。`renewal-settlement-suite.ts` 的 `pair()` 與 `renewAgain()`、`case-renewal-settlement-test-kit.ts` 的 `seed()`，在開帳務之前各呼叫一次 `signCaseContract()` |

雙方同意提前終止（#1786，`claude/mutual-early-termination-gkqz4w`）在發起退租時登記，案件當下進退租中；這裡看到上一件不是生效中就不處理，兩邊都不用改。

## 業務函式：入帳確認（MIL-125）

入口是 `src/lib/ledger/receipts.ts`，不從 `index.ts` 匯出，因為 `index.ts` 只放不碰資料庫的純函式。

| 函式 | 用途 |
|---|---|
| `confirmReceipt(tx, candidate)` | 入帳確認的唯一入口。人工、對帳檔、推送都轉成 `ReceiptCandidate`，`source` 與 `externalId` 決定去重 |
| `lockDepositLedger`、`recordDepositTransfer`、`settleDepositLedger` | 續約時的押金移轉（#1557）。一件案件寫一邊，兩邊用同一個編號連起來。只給 `case-store/renewal-settlement.ts` 呼叫 |
| `findConfirmationByKey`、`listReceipts`、`listAllocations`、`listPeriodViews`、`getPrepaidBalance`、`getDepositCollected` | 讀取：入帳確認、配置、含入帳狀態與差額的期別、預收租金餘額、押金累計已收 |

- `confirmReceipt` 同交易寫入：入帳確認、分錄、配置、持有人確認紀錄（押金規則為 warn 時）、通知、稽核事件。任一步失敗整筆回滾。
- 先鎖案件的押金台帳列，同一案件的入帳一次一筆。去重鍵已存在時，內容相同回傳原本那筆（`duplicate: true`），內容不同回 `idempotency_conflict`。去重鍵各組織各算各的：案件換過手時，別的組織在別件案件用過的不算，同一件案件裡任何組織用過的都算（#1593）。
- 租金：`allocateReceipt()` 預設配給最舊的未足額期別，超額寫 `liability.prepaid_rent.{case}`。押金不進應收期別。
- 押金：`evaluateHolderRule()` 判定。`block` 回 `holder_blocked`，`warn` 與 `warn_fix_mandate` 沒有 `acknowledgeHolderWarning` 時回 `holder_ack_required`，兩者都帶 `notice`。委託範圍是否含押金案件上還沒有資料，先當 false。
- 業務失敗回傳 `{ ok: false, failure }`，什麼都不寫。權限由呼叫端先 `authorize()`（動作 `ledger.record_payment`）。
- 通知的 email 在交易提交後，用 `result.notices` 呼叫 `dispatchNotificationEmail`。
- 表在 `0060_ledger.sql`：`receipt_confirmations`（只增不改）、`receipt_allocations`（只有 `active` 能由 true 改 false）、`deposit_holder_acknowledgments`（只增不改）。
- 沖銷（MIL-126）、預收抵充與改配置（MIL-127）、押金扣抵與返還（MIL-128）放在本目錄，從 `receipts.ts` 匯出。對帳檔匯入（MIL-129）組好 `ReceiptCandidate` 呼叫 `confirmReceipt`，不另寫分錄。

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

續約時另有兩個事件（#1557，ADR-0123），用 `extendLedgerRegistry` 登錄，不在 E1 的註冊表。同一個組織時錢沒有離開收款帳戶，兩件案件的帳戶與押金合計都不變。不同組織時，轉入記在續約案件那個組織自己的帳戶，兩個組織加起來的合計不變：

| 事件 | payload | 借方 | 貸方 |
|---|---|---|---|
| `deposit_transferred_out`（`deposit-transfer-events.ts`） | `accounts`：每個收款帳戶與金額 | `liability.deposit.{案件}` | 各收款帳戶 |
| `deposit_transferred_in`（`deposit-transfer-events.ts`） | `accounts`：每個收款帳戶與金額 | 各收款帳戶 | `liability.deposit.{案件}` |

一筆入帳含押金與租金時，只寫一筆 `receipt_confirmed` 分錄，同一案件。一筆匯款付兩個案件時，呼叫端拆成兩筆（ADR-0015 決議 4）。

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
- `src/lib/pg/ledger-schema.test.ts`：ADR-0015 實測結果的 15 個情境加欄位約束。
