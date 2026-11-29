<!-- ste-lint: off -->
<!-- 給 agent 讀的模組說明，句長規則不適用 -->
# 簽署中失效（MIL-75）

依據：ADR-0018 決議 11 情況 B，ADR-0021 決議 6、7。執業人員的簽署事件到達時，用事件時間判定可簽章，結果已由 MIL-70 寫進 `signature_records.snapshot_at_sign.result`。這個模組處理「判定為不可簽章」之後的事。

## 行為

| 情況 | 簽署進度 | 合約 | 失效紀錄狀態 | 歷程 |
|---|---|---|---|---|
| 任務未結束 | 照常推進 | 交易提交後自動撤回，成功後變已撤回 | `void_pending` → `voided` | `credential_lapsed`、`voided`（行為者系統） |
| 任務未結束，自動撤回失敗 | 照常推進 | 維持簽署中，詳情頁顯示警示與撤回按鈕 | `void_failed` | `credential_lapsed`、`auto_void_failed` |
| 任務已全員完成 | 照常推進 | 維持已完成，詳情頁顯示警示 | `completed_lapsed` | `completed`、`credential_lapsed` |
| 執業人員是最後一位簽署人 | 照常推進 | 不撤回，等完成事件 | `completed_lapsed` | `credential_lapsed` |
| 自動撤回失敗後才收到完成事件 | 照常推進 | 維持已完成 | `void_failed` → `completed_lapsed` | 再寫一筆 `credential_lapsed` |
| 失敗後使用者手動撤回 | 照常推進 | 已撤回 | `void_failed` → `voided` | `voided`（行為者出租人） |
| 其他原因結束（拒簽） | 照常推進 | 已拒簽 | → `task_ended` | 無 |

查不到登錄資料的快照（`unavailable`）無法判定，不當作失效。

## 流程

1. 簽署模組的 `prepareOutcome`（MIL-70）在交易前用事件時間重新判定，結果進快照。
2. `onOutcome` 在交易內補快照後，讀這次新補的快照。結果不可簽章就呼叫 `recordLapse` 寫失效紀錄與歷程。沿用快照的判定，不重查登錄。
3. 任務結束的事件（完成、撤回、拒簽）在同一個交易內結清先前沒處理完的紀錄。
4. 交易提交後，簽署模組呼叫選填的 `afterOutcome`。合約訂閱者在這裡自動撤回，外部 API 不在交易內。撤回走 `tools.voidTask()`，與手動撤回同一條路徑。
5. 撤回失敗只記 log 與狀態，不往外拋，webhook 仍回 2xx。

## 重複事件

簽署模組的 email 守門（ADR-0010 決議 9）拒絕重複的 `signed`，所以 `onOutcome` 不會再被呼叫。資料層另有兩道保險：`snapshot_at_sign` 只能補一次，`UNIQUE (org_id, contract_id, rule_id)` 讓同一席位只有一列。

## 已知限制

- 程序在提交後、撤回前中斷時，紀錄停在 `void_pending`。email 守門會擋掉重送的同一事件，所以不會自動補撤回。詳情頁仍顯示警示與撤回按鈕，由使用者手動撤回。
- 完成事件比執業人員的 `signed` 事件先到時，判定時點是完成事件的時間（MIL-70 的決定），不是實際簽署時間。
- `autoVoiding` 是行程內的記憶體集合，鍵是合約的 ULID。服務商的 `voided` webhook 搶在自動撤回的回應之前到達時，撤回事件的行為者會記出租人。
- 同一位執業人員佔多個席位時，每個席位各記一筆失效紀錄與歷程。
- 同一人兼任合併後（MIL-76），一位簽署人對應多個席位，但失效紀錄只為執業人員席位寫，所以仍是一筆，以執業人員席位的 `rule_id` 為鍵。居間加包租時兩位執業人員各一筆。`onOutcome` 用 email 找席位，合併後仍成立。

## 簽署模組介面的改動

`SigningSubscriber` 新增一個選填方法，既有訂閱者與測試不受影響：

```ts
afterOutcome?(subject: SigningSubject, outcome: ProgressOutcome, tools: AfterOutcomeTools): Promise<void>;

interface AfterOutcomeTools {
  voidTask(): Promise<void>;
  inOrg<R>(fn: (tx: OrgTx) => Promise<R>): Promise<R>;
}
```

模組在每個被接受的事件提交後呼叫它（全員完成時在 `afterCompleted` 之後），例外只記 log。呼叫處是 `finishAfterCommit`，webhook 的 inbox 處理、模擬事件與撤回派送三處共用。沒有 `tx`，能呼叫外部 API。

- `voidTask` 與使用者手動撤回走同一條路徑（`voidTaskIn`），用事件所屬的組織，不靠請求脈絡。webhook 沒有請求脈絡，所以不能用 `module.voidTask`。
- `inOrg` 在事件所屬的組織開一個獨立的短交易。訂閱者要讀寫資料庫時用它，不要自己呼叫 `withTx`：afterOutcome 不知道事件屬於哪個組織。`inOrg` 是第二次同步 main 時加的，原本的簽名只有 `voidTask`。

## 檔案

| 檔案 | 內容 |
|---|---|
| `types.ts` | `SigningLapseState`、`SigningLapseDetail`（id 是 ULID 文字） |
| `repository.ts` | 吃 `tx`：`recordLapse`、`hasVoidPendingLapse`、`markVoidFailed`、`settleOpenLapses`、`listSigningLapses`。表 `org.signing_lapses` 在 `db/migrations/0012_signing_lapses.sql` |
| `view.ts` | `lapseAlerts`：詳情頁警示，純函式 |
| `lapse.integration.test.ts` | 走簽署模組介面，配 Mock adapter，資料庫是 PGlite |

## PostgreSQL 的做法

- 表在 `org` schema，有 `org_id`、ENABLE 與 FORCE RLS、複合外鍵。`signer_id` 參照 `org.signers.id`。
- `reasons` 是 jsonb 陣列，`event_at` 是 `timestamptz`。
- `recordLapse` 用 `INSERT ... ON CONFLICT (org_id, subject_type, subject_id, rule_id) DO NOTHING`。
- 失效紀錄以簽署標的（種類加 ID）為鍵（MIL-138 段一，migration 0103）。欄位與接法同簽章紀錄的 README：段一只放行合約。段二（migration 0111）起放行點交證明，外鍵 `signing_lapses_other_subject_fkey` 指向 `org.inspection_certificates`，押金結算單與退還證明仍被形狀 CHECK `signing_lapses_subject_shape` 擋下。點交證明的失效紀錄由 `src/lib/inspection-certificates/subscriber.ts` 寫入。
- 舊的 `UNIQUE (org_id, contract_id, rule_id)` 保留不動。
- 同一支 migration 把 `credential_lapsed`、`auto_void_failed`（MIL-75）與 `signers_merged`（MIL-76）加進 `org.contract_events` 的 type CHECK。
- 沒有 `ON DELETE CASCADE`：失效紀錄只在送簽後才有，送簽後的合約不能刪。
- 沒有 `legacy_id`：MIL-90 搬資料時靠合約與簽署人的 `legacy_id` 對應。

## 過渡做法（上線前必須替換）

ADR-0021 決議 6：A 線稽核紀錄完成前，失效事實寫合約歷程並在詳情頁警示。合約歷程沒有防竄改保護，上線前必須改寫稽核事件並通知平台營運者與執業主體（P0-23）。
