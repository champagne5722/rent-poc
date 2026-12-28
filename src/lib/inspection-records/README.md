<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 與 migration 的對照，句長規則不適用 -->
# `src/lib/inspection-records/`：入住與退租點交紀錄（資料段）

MIL-135，依據 ADR-0051 決議 3、PRD P0-17。命名一律用 `inspection`：`handover` 是移交包（ADR-0024），兩者不得混用。
純函式（狀態轉移、多位承租人判定、逐列對照）在 `src/lib/tenancy-records/`，這個模組是它的資料層。

## 表（migration 0110_inspections_and_repairs）

| 表 | 內容 | 寫入 |
| -- | -- | -- |
| `org.inspection_records` | 點交紀錄。`kind`：`move_in`、`move_out`。同一個案件同一個種類只有一筆 | 主辦組織。送出後內容由觸發器擋修改，狀態只往前走 |
| `org.inspection_photos` | 照片（key 與 SHA-256）。`supplement_id` 是 NULL 屬於紀錄本身，只能在草稿增刪 | 主辦組織與承租人（補充紀錄的照片） |
| `org.inspection_supplements` | 補充紀錄。`author_side`、`stance`（`note`、`disagree`） | 只增不改。主辦組織與承租人 |
| `org.inspection_confirmations` | 承租人確認，每位承租人一列 | 只增不改。承租人經 `withCaseMemberTx` |

- 設備列 `equipment_rows` 是建立時從合約凍結的 `equipmentAnnex` 快照。`rowNo` 是 `contractEquipmentAnnex()` 回傳陣列的 0 起算索引（事實檔 F2），只用來排序與連結照片。每列有 `movableId` 與 `provider`，資料庫檢查它在合約的附件裡。出租方能改每列的 `condition` 與 `note`，退租清點另能改現在的那一件。
- 讀取：`org_isolation` 加案件成員的 `member_read`。能讀的關係是 `lessor`、`lessee`、`co_lessee`。承租人看不到草稿。轉租案件的 `owner` 讀不到。
- 全部承租人確認後，紀錄才能標為已確認：觸發器檢查案件目前有效的承租人是否都有確認列。
- 確認列記下方式（migration 0340）：`method` 是 `link`（承租人自己從點交確認連結確認）或 `on_site`（現場確認，出租方或主辦組織代為記錄，ADR-0100 決議 5）。`on_site` 必須有 `recorded_by_party_id`，`link` 不得有。確認的人仍必須是案件目前有效的承租人。稽核動作 `inspection.confirm_on_site`。視圖的 `confirmations[]` 多 `method` 與 `recordedByName`；承租人端的視圖不放這兩項。
- 寫入者檢查（migration 0341）：`link` 的寫入者必須是承租人本人，`on_site` 的 `recorded_by_party_id` 必須是寫入者本人，兩者都要有行為者。這取代 0110 的舊說明「這張表只有 withCaseMemberTx 的固定 repository 方法寫入」與觸發器內「出租方不得代為確認」：出租方現在能記錄 `on_site`，但確認的人仍是承租人。
- 代管案件的業者不能代辦點交時（委託無效、範圍不含點交、業別沒有驗證或沒有可簽章的管理人員），點交由屋主自己做（#1603，`lessor-path.ts`、`route-support.ts` 的 `inLessorSideTx`）：屋主能建立、改草稿、送出、記催告、標記視為完成與發起退租，走 `withCaseMemberTx`。業者能代辦時屋主被擋下（409 `handler_records`）。業者的委託範圍不因此改變。
- 已知限制：照片、出租方的補充紀錄與現場確認仍只開給主辦組織。代管案件由屋主自己點交時，屋主不能上傳照片、不能補充，也不能記錄現場確認；承租人從點交確認連結確認。

## 動作

- `inspection.read`：讀。主辦組織全部角色與 `lessor`、`lessee`、`co_lessee`。所有案件狀態。
- `inspection.record`：建立、改草稿、送出、出租方補充。主辦組織的寫入角色與 `lessor` 關係。案件在 `active` 或 `move_out`。代管案件是代操作，範圍 `inspection`。
- `inspection.confirm`（既有）：承租人確認。案件在 `active` 或 `move_out`。
- `inspection.supplement`（MIL-141）：承租人新增補充紀錄，含不同意。案件在 `active`、`move_out` 或 `settling`。主辦組織沒有這個動作。

## 出租方 API（`/api/cases/[id]/inspections`，主辦組織的脈絡）

| 方法與路徑 | 用途 |
| -- | -- |
| `GET /inspections` | 列出（入住在前） |
| `POST /inspections` | 建立入住點交草稿。body `{ kind?: 'move_in' }` |
| `GET /inspections/[inspectionId]` | 讀一筆 |
| `PATCH /inspections/[inspectionId]` | 改草稿 |
| `POST /inspections/[inspectionId]/submit` | 送出 |
| `POST /inspections/[inspectionId]/on-site-confirm` | 記錄現場確認（R6，#1035）。body `{ partyId? }`，有多位承租人時必須指定。權限 `inspection.record`，不限案件種類。200 `{ data: { view, alreadyConfirmed, completed, caseAdvanced } }`；400 `party_required`、`not_a_lessee`；409 `invalid_transition` |
| `POST /inspections/[inspectionId]/photos` | 草稿新增照片（multipart：`photo`、`rowNo?`、`caption?`） |
| `GET`、`DELETE /inspections/[inspectionId]/photos/[photoId]` | 下載、刪草稿照片 |
| `POST /inspections/[inspectionId]/supplements` | 出租方補充（JSON，或 multipart 加最多三張 `photo`） |

## 承租人 API（`/api/tenant/cases/[id]/inspections`，party 脈絡）

| 方法與路徑 | 用途 |
| -- | -- |
| `GET /inspections` | 讀已送出的點交紀錄 |
| `POST /inspections/[inspectionId]/confirm` | 確認。全部承租人確認才完成 |
| `POST /inspections/[inspectionId]/supplements` | 補充，含不同意（`stance: 'disagree'`） |
| `GET /inspections/[inspectionId]/photos/[photoId]` | 下載照片 |

## 規則

- 權限拒絕、不是成員、案件或紀錄不存在，對外是同一個 404。
- 承租人不上線時平台不代為確認。沒有「逾期視為確認」。
- 送出時通知承租人只寄 email（`inApp: false`），不放屋況細節。
- 照片：交易外寫 `FileStore`（`src/lib/file-store/photo-upload.ts`），交易內只存 key 與 SHA-256，下載時核對 SHA-256。
- 稽核動作：`inspection.create`、`update`、`submit`、`photo_add`、`photo_remove`、`confirm`、`complete`、`supplement`。payload 只放 ID、種類、數量與欄位名稱。
- 退租點交（`move_out`）見下一節（MIL-136 資料段）。

## 退租點交、催告與視為完成（MIL-136 資料段，migration 0110_inspections_and_repairs）

依據：租賃住宅市場發展及管理條例第 12 條第 1 項。租賃契約消滅時，返還由雙方共同完成點交。一方未會同，經他方定相當期限催告仍不會同者，視為完成點交。
**平台不判斷期限是否相當，也不判斷承租人是否仍不會同。** 平台只記錄出租方填的催告與所定期限，期限屆至之後讓出租方標記視為完成。
任何訊息、欄位名、通知都不得寫「幾天後視為完成」：7 天只是內部提醒的間隔（`REMINDER_INTERVAL_DAYS`），不是法定數字。`reminders.test.ts` 守住。

### 流程

1. `POST /api/cases/[id]/move-out`：發起退租（`move_out.start`）。案件 `active` 進 `move_out`，走 `dispatch()` 的 `start_move_out`。這個入口只留兩種結束（#1603）：租期到期（`expiry`，到期前 30 天起）與雙方同意提前終止（`mutual_termination`，要填雙方同意的日期）；一方通知終止要登記終止通知（`src/lib/termination-notices/`），送達後案件自動進 `move_out`。進 `move_out` 的條件只寫在 `startMoveOut` 一處：有終止通知而終止日還沒過時必須已經入住（`occupancy.ts` 的 `hasMovedIn`），沒有入住點交紀錄時由經手方聲明（`movedInWithoutRecord`）；到期與雙方同意不看入住。`POST .../move-out/cancel` 取消（`move_out.cancel`）：退租點交是草稿時保留；待承租人確認時撤回（`state` 是 `withdrawn`，migration 0400，R10），之後讀不到、不能確認，重新發起退租能建新的；已確認或視為完成時不能取消。
2. `POST /api/cases/[id]/inspections` 帶 `{ kind: 'move_out' }`：建立退租點交草稿。案件必須在 `move_out`，目前合約已完成。設備列從合約凍結的設備附件快照，與入住點交用動產編號對照。每列預填現在的那一件（`current`），找不到時標 `notInUnit`。草稿用 `rows[].currentMovableId` 改選，只收候選集合（`current-movables.ts`）。
3. 改草稿、送出、承租人確認與補充，與入住點交相同。送出時通知承租人的信，標題與本文寫「退租點交」。
4. 全部承租人確認（`confirmInspection`）：租賃自管案件的案件進 `settling`（`complete_move_out_inspection`）。租賃代管、包租與轉租案件要等點交證明完成（MIL-138，條例第 32 條第 1 項第 4 款），確認完成但案件仍在 `move_out`，回應的 `caseAdvanced` 是 `false`。例外（#1603）：租賃代管案件的退租點交由屋主自己送出時，沒有業者的點交證明，確認完成就進 `settling`。
5. 承租人不配合：`POST .../inspections/[id]/demand-notices` 記催告（`inspection.demand_notice`）。記催告不推進案件，也不標為完成。
6. 所定期限屆至（資料庫的台北日期晚於所定期限，期限當天不算）：`POST .../inspections/[id]/deem-complete` 標記視為完成（`inspection.deem_complete`）。紀錄的 `state` 是 `deemed_completed`，案件進 `settling`（`advance_after_notice`，催告路徑，任何案件種類都能走）。
7. 承租人確認了點交卻拒簽點交證明，或一直不簽（MIL-254）：`POST .../inspections/[id]/external-completion` 記錄點交證明在系統外完成（`inspection_certificate.record_external`，主辦組織的 `admin`、`staff`）。條件是案件在 `move_out`、退租點交已確認、線上的證明沒有簽署中也沒有簽完（簽署中要先撤回）。記錄與案件進 `settling`（`complete_move_out_certificate_external`）在同一個交易，還沒送簽的證明同時作廢。記錄只增不改，之後這筆點交紀錄不能再產出或送簽證明。模組在 `src/lib/inspection-external-completion/`，表是 `org.inspection_external_completions`（migration 0110_inspections_and_repairs）。承租人與出租人在點交資料的 `certificateExternalCompletion` 看到完成日期與記錄時間，沒有備註與掃描檔。

### 表與欄位

| 項目 | 內容 |
| -- | -- |
| `org.inspection_demand_notices` | 催告。`noticed_on` 催告日、`deadline_on` 所定期限（最後一天，含）、`method`（`registered_letter`、`email`、`sms`、`other`）、`content`、`recorded_by_party_id`、`created_at`（資料庫填）。只增不改。同一份點交可以記多筆 |
| `inspection_records.state` | 多一個值 `deemed_completed`，只有退租點交能有 |
| `inspection_records.deemed_completed_at`、`deemed_by_party_id`、`deemed_notice_id` | 視為完成的時間、標記的人、依據的催告。一起有值或一起沒有值 |
| `org.inspection_today()` | 台北日期。觸發器與提醒計時器共用。測試用 app_owner 覆寫它，不碰系統時鐘 |

### 資料庫守門（觸發器）

- 記催告：只有退租點交、必須在待承租人確認、催告日不得晚於今天、所定期限必須在今天之後。期限已過才記，等於事後補一筆沒有經過期間的催告。
- 標記視為完成：只有退租點交、待承租人確認、依據的催告屬於這份點交、所定期限已屆至、依據的是所定期限最晚的那一筆、全部承租人還沒有都確認。不符就丟例外，出租方的程式碼與別的模組都繞不過。
- 視為完成之後全部凍結，承租人不能再確認（確認與視為完成是兩條路），但仍能用補充紀錄表示不同意。
- 與承租人確認、新記催告同時發生時，觸發器對父列用 `FOR SHARE`，後到的交易等前一個提交後重新檢查。`inspection-demand-rls.pg.test.ts` 在真實 PostgreSQL 驗證。

### 給其他模組的接點

- **MIL-138 段二（點交證明）**：完成狀態用常數，不要手寫字串。`DEEMED_COMPLETED_STATE`（`'deemed_completed'`）、`COMPLETED_HANDOVER_RECORD_STATES`（`['confirmed', 'deemed_completed']`）、`isHandoverRecordCompleted(state)` 都在 `src/lib/tenancy-records/handover-record.ts`，`HandoverRecordState` 型別已含它。是否產出點交證明的規則由 138 決定。視為完成的紀錄沒有承租人確認（`confirmed_at` 是 `NULL`），依據的催告 ID 在 `deemed_notice_id`。
- 點交證明完成之後，呼叫 `advanceCaseAfterMoveOutInspection(tx, { caseId, certificateCompleted: true, actorPartyId })`（`case-advance.ts`），由它依 `canAdvanceToSettling` 決定是否 `dispatch`。案件不在 `move_out` 時回 `not_in_move_out`，不重複推進。
- **MIL-141**：承租人確認用既有的 `confirmInspection`，回應多 `caseAdvanced`。催告在承租人端的 `GET /api/tenant/cases/[id]/inspections` 的 `view.demand.notices`，承租人讀得到對自己的催告。
- **畫面段**：`InspectionView` 多兩個欄位。`demand`：`notices`、`latestDeadlineOn`、`deadlinePassed`、`canDeemCompleted`（按鈕是否可按，以它為準）。`comparison`（退租點交才有）：`baseline`（`move_in_record` 或 `contract_annex`）加 `compareHandoverRecords` 的輸出。
- **MIL-212（代管業者）**：三個新動作與 `move_out.start`、`inspection.record` 一樣是 `inspection` 範圍的代操作。載入器接上之前，業者被 `no_mandate_link` 擋下。規則用 `decide-access.test.ts` 證明。
- 結案的未結事實：`MOVE_OUT_CLOSE_FIXED_FACTS`（結算單與退還證明固定沒有）。目前沒有 close 的 route，之後的 close 呼叫端用它。**不做任何押金的結算、扣抵與返還。**

### 提醒計時器（`src/lib/jobs/timers/inspection-reminders.ts`）

組織層級，名稱 `inspection_reminders`，只通知主辦組織（站內，組織全體成員），不寄信給承租人，不改任何狀態。

| 事件 | 條件 | 冪等日期 |
| -- | -- | -- |
| `inspection_unconfirmed` | 點交送出滿 7 天（台北日期）、還在待承租人確認、沒有催告。入住與退租都適用，退租的文字多一句能記催告 | 送出日加 7 天 |
| `inspection_deadline_passed` | 退租點交在待承租人確認，所定期限最晚的那一筆已屆至。文字寫能標記視為完成，標記前請自行確認期限是否相當 | 所定期限的隔天 |
