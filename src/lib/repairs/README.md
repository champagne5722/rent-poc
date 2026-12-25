<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 與 migration 的對照，句長規則不適用 -->
# `src/lib/repairs/`：修繕紀錄（資料段）

MIL-133，依據 ADR-0051 決議 10、PRD P0-16。狀態轉移的純函式在 `src/lib/tenancy-records/repair.ts`（`decideRepairTransition`），這個模組是它的資料層。
**平台只記錄**：不判斷期限是否相當，不判斷費用該由誰負擔，不計算租金扣除，費用不寫鏡像帳，不做月報表的函式。

## 法律依據

| 依據 | 用在哪裡 |
| -- | -- |
| 住宅租賃定型化契約應記載及不得記載事項第 9 點（114.4.18 台內地字第 1140113583 號） | 欄位：報修、催告、所定期限、完成、費用、墊付人、費用由誰負擔、影響居住範圍與期間、入內修繕通知日、承租人終止租賃契約 |
| 民法第 429、430 條 | 同上。民法與定型化契約都用「相當期限」，沒有天數，所以平台不寫死天數，也不判斷 |
| 租賃住宅委託管理定型化契約應記載事項第 9 點第 5 款 | 委託範圍含修繕時，修繕紀錄就是代管業的執行紀錄，委託人（屋主）能查閱 |
| 租賃住宅市場發展及管理條例施行細則第 28 條第 2 項 | 紀錄至少保存 5 年：資料庫的觸發器擋刪除與清空 |

欄位對照在 `docs/research/repair-inspection-registry-law.md` 第 1 題 1.5、第 2 題 2.3。

## 表（migration 0110_inspections_and_repairs）

| 表 | 內容 | 寫入 |
| -- | -- | -- |
| `org.repair_records` | 修繕紀錄（`record_kind = 'repair'`）與「已轉知屋主」（`'forwarded_to_owner'`） | 主辦組織，與承租人報修（`withCaseMemberTx`） |
| `org.repair_photos` | 照片（key 與 SHA-256） | 只增不改。紀錄未完成時才能新增 |
| `org.repair_internal_notes` | 內部備註 | 只增不改。只有出租方讀得到 |

- 紀錄掛案件（決定 T2），並記建立時的租賃單位（`rental_unit_id`）。租期結束後紀錄仍屬於那個案件。
- 適用租賃、包租、轉租案件。委託管理案件不適用（觸發器擋）。
- 狀態：`reported`、`in_progress`、`completed`、`cancelled`，只能往前。完成與取消之後整列不得修改（觸發器）。紀錄不得刪除。
- 完成時必須有費用（整數新台幣元，得為 0）、付款方與完成日（CHECK 與純函式都擋）。
- 設備附件列：`annex_row_no` 是合約凍結的 `equipmentAnnex` 陣列的 0 起算索引，`annex_row` 是建立時快照的那一列（含修繕責任、動產編號與提供者）。`movable_id` 取自那一列，不接受另填，寫入後不得改。之後不再讀合約。由動產查修繕用 `listRepairsOfMovable`。
- 讀取：`org_isolation` 加 `member_read`。紀錄與照片的關係是 `lessor`、`lessee`、`co_lessee`。內部備註只有 `lessor`。轉租案件的 `owner` 都讀不到。
- 讀取的過濾在伺服器（`RepairAudience`，畫面段 MIL-133 補）：內部備註只給主辦組織（`lessor`）。別組織的屋主（`lessor_external`）是 null。承租人（`lessee`）的費用、付款方、墊付人、償還方式與日期被濾掉，付款方或墊付人是承租人時例外（民法第 430 條，費用是承租人請求償還的依據）。
- `GET /api/cases/[id]/repairs` 的回應多 `annexRows`（合約凍結的設備附件列）與 `meta: { canManage, canForward, canOwnerHandle }`。畫面只靠 `meta` 決定顯示哪些寫入的控制項。`canOwnerHandle` 只有案件的出租人（屋主）可能是 true（見下一節「屋主處理修繕」）。
- 不得修改的欄位：案件、種類、報修人、報修內容、損壞部位、報修日、管道、租賃單位、設備附件列、建立者。

### 「已轉知屋主」（決定 7）

委託範圍不含修繕時，代管業者不能處理修繕，但收到報修後能記一筆「已轉知屋主」。這筆紀錄的種類是 `forwarded_to_owner`：

- 必須有轉知日（`lessor_notified_on`），選填轉知方式、屋主回覆日與回覆內容。
- 可以指向同一個案件的修繕紀錄（`related_record_id`）。
- 狀態固定是已報修，寫入後整列不得修改，沒有照片，不得刪除。承租人讀得到。
- 不算未完成修繕數：它是業者的轉知紀錄，不是一件待處理的修繕。

## 動作

- `repair.read`：讀。主辦組織全部角色與 `lessor`、`lessee`、`co_lessee`。所有案件狀態。
- `repair.manage`（既有）：建立、改處理過程、狀態轉移、照片、內部備註。主辦組織的寫入角色與 `lessor` 關係。代管案件是代操作，範圍 `repair`。屋主寫入別的組織的資料走 `withCaseMemberTx`，只開狀態轉移，條件見「屋主處理修繕」。動作表對代管案件的 `lessor` 關係不查委託範圍，所以「業者不能處理時才能寫」由 repository 的 `canOwnerHandleRepairs` 檢查，不靠動作表。
- `repair.forward`：記「已轉知屋主」。只有代管案件的主辦組織寫入角色，不查委託範圍。
- `repair.report`（既有）：承租人與共同承租人報修。任何案件變體、任何委託範圍。

誰處理（決定 4）：自管由出租人。包租與轉租由主辦的包租業者。代管由屋主負責，委託範圍含修繕時由代管業者處理。
代管業者的路徑看 `onBehalf`（`src/lib/authorize/load-facts.ts`，MIL-212 資料段二）：委託範圍含修繕才通過，不含時 `repair.manage` 回 `scope_not_covered`，業者只能讀與記「已轉知屋主」。規則在 `decide-access.test.ts` 的「修繕的處理者」證明。

## 主辦組織的 API（`/api/cases/[id]/...`）

| 方法與路徑 | 動作 | 用途 |
| -- | -- | -- |
| `GET /repairs` | `repair.read` | 列出（新的在前，含轉知紀錄與照片清單）。主辦組織與屋主看內部備註，承租人看不到 |
| `POST /repairs` | `repair.manage` | 登錄一筆修繕紀錄。body `{ description, location?, annexRowNo?, channel?, reportedOn?, reporterPartyId? }` |
| `GET /repairs/[repairId]` | `repair.read` | 讀一筆 |
| `PATCH /repairs/[repairId]` | `repair.manage` | 改處理過程的欄位（通知、催告、期限、回應、影響範圍、終止日）。完成與取消後 409 |
| `POST /repairs/[repairId]/transition` | `repair.manage` | `{ type: 'start' }`、`{ type: 'complete', cost, payer, ... }`、`{ type: 'cancel', reason? }` |
| `POST /repairs/[repairId]/photos` | `repair.manage` | multipart：`photo`、`caption?`。每筆最多 20 張。完成後 409 |
| `GET /repairs/[repairId]/photos/[photoId]` | `repair.read` | 下載。先 `authorize()`，再驗成員，再核對 SHA-256 |
| `POST /repairs/[repairId]/notes` | `repair.manage` | 內部備註 `{ body }` |
| `POST /repair-forwards` | `repair.forward` | 記「已轉知屋主」 |
| `GET /repairs/export` | `repair.read` | 轉租案件：下載修繕紀錄 PDF（承租人看得到的版本）。不寄信、不寫稽核（#1036） |
| `POST /repairs/export` | `repair.manage` | 轉租案件：把同一份 PDF 以附件寄給每位有效的承租人，寫稽核 `repair.export_send`。回 201 `{ data: { recordCount, sent, failed, fileName, sha256 } }`（#1036） |

### 轉租的修繕紀錄匯出（#1036，ADR-0100 決議 5）

- 只有轉租案件適用，其他案件回 409 `not_applicable`。沒有修繕紀錄回 409 `no_records`。寄信時沒有能收信的承租人（沒有 email 或是保留網域）回 409 `no_recipient`。
- PDF 內容照承租人的讀取規則：沒有內部備註，沒有「已轉知屋主」，費用與付款方只在付款方或墊付人是承租人時出現。畫法在 `src/lib/pdf-repair-record.ts`，資料與寄送在 `export.ts`。
- 寄信不經 outbox：通知 email 的列沒有附件欄位。`Mailer.send` 多一個選填的 `attachments`（`src/lib/mailer/types.ts`，內容類型有允許清單，目前只有 `application/pdf`）。寄件紀錄只留附件的檔名、類型與大小，不留內容。
- POST 的順序：產生 PDF；超過附件上限回 413 `attachment_too_large`（請改用下載）；交易內檢查重複並寫 `repair.export_prepare`（SHA-256、收件人數）；同一案件、同一份 PDF 5 分鐘內已準備過（且那次不是全部失敗）回 409 `duplicate_export`；寄信（交易外，ADR-0012 決議 10）；寫結果 `repair.export_send`。
- 結果稽核寫入失敗時仍回 201 並帶 `auditWarning: true`（信已寄出，準備稽核已留下）。全部寄失敗回 502 `send_failed`，結果稽核 `sent` 為 0，防重複放行重試。
- 同一天、同樣內容的 PDF 位元組相同（PDF 的建立與修改時間固定為匯出日），防重複靠 SHA-256 比對。
- 稽核 payload 只放 `attemptId`、案件 ID、筆數、人數、SHA-256 與位元組數，不放收件地址。代操作時多 `onBehalf: true`（轉租案件沒有代操作，現在不會出現）。
- 收件人與報修人檢查共用 `repository.ts` 的 `activeLesseeContacts`，「有效承租人」的定義只寫在那裡。
- 案件不在營運中（`closed`）時 `repair.manage` 被拒，所以結案後不能寄。要結案後寄，需要新增動作並登記動作表。

## 承租人的 API（`/api/tenant/cases/[id]/...`，MIL-141）

party 脈絡，經 `withCaseMemberTx`。回應經白名單 mapper `toTenantRepairView`（`src/lib/tenant/views.ts`）：沒有別人的 party ID、內部備註與租賃單位，費用與付款方只在付款方或墊付人是承租人時有值。`reportedByMe` 標示是不是自己報的。

| 方法與路徑 | 動作 | 用途 |
| -- | -- | -- |
| `GET /repairs` | `repair.read` | 列出，新的在前。結案後仍可讀。回應 `{ data: TenantRepairView[] }` |
| `GET /repairs/[repairId]` | `repair.read` | 讀一筆。回應 `{ data: TenantRepairView }` |
| `POST /repairs` | `repair.report` | 報修。JSON `{ description, location? }`，或 multipart（`description`、`location`、最多 3 張 `photo`，每張 10 MB 以內）。不認得的欄位回 400，包含報修人、管道、報修日與 `annexRowNo`。回 201 |
| `GET /repairs/[repairId]/photos/[photoId]` | `repair.read` | 下載。先查成員與動作，再核對 SHA-256 |

- 報修後不能補照片（承租人沒有 `addRepairPhoto`），所以照片在報修同一次請求送出。
- 報修的順序：先過成員、動作與案件狀態檢查，再讀請求本文。非成員的回應與案件不存在逐位元相同，不管請求本文對不對。
- 通知不放報修內容與承租人聯絡方式。代管案件由屋主處理時，通知寫進屋主所屬的組織（#1080），主辦組織不收；其餘情形寫進主辦組織（見「屋主處理修繕」）。

## Repository（`repository.ts`）

主辦組織的方法收 `OrgTx`，route 在 `authorize()` 之後呼叫，每個查詢都帶 `caseId` 與 `org_id`：
`listRepairs`、`getRepair`、`findRepairPhotoFile`、`createRepair`、`createForwardRecord`、`updateRepairDetails`、`transitionRepair`、`checkCanAddRepairPhoto`、`addRepairPhoto`、`addInternalNote`、`countOpenRepairsByUnit`。

承租人的方法收 `CaseMemberTx`，查詢一律用 `tx.caseId` 過濾，承租人的 party ID 讀自資料庫的 `app.party_id`：
`prepareLesseeRepairReport`、`reportRepairByLessee`、`listRepairsForLessee`、`getRepairForLessee`、`findRepairPhotoFileForLessee`。
承租人只有一個寫入方法（報修）。不能改狀態，不能改紀錄，讀不到內部備註（view 的 `internalNotes` 是 `null`，方法不查那張表）。

`reportRepairByLessee` 的規則：

- 報修人固定是本人，管道固定是平台，報修日是今天。輸入裡的管道、報修日與報修人一律忽略。
- 通知（站內，不放報修內容）：代管案件由屋主處理時，通知寫進屋主所屬的組織，主辦組織不收；其餘照舊只寫進主辦組織（細節見「屋主處理修繕」）。屋主另靠總覽的未完成修繕數看到（決定 10）。
- 照片：route 先呼叫 `prepareLesseeRepairReport` 取得 `orgId`，用先產生的紀錄 ID 組 key（`storePhoto(store, orgId, 'repair', recordId, upload)`），寫進 `FileStore`，再把 `id` 與 `StoredPhoto` 傳進 `reportRepairByLessee`。交易內沒有 I/O。交易失敗時 route 用 `discardPhoto` 刪檔。

## 屋主處理修繕（代管案件，#1080）

依據 ADR-0100 的 2026-12-12 修訂、ADR-0051 決議 10、ADR-0023 決議 7、民法第 429 條第 1 項（租賃物的修繕除契約另有訂定外由出租人負擔）。業者不能代為處理修繕時，由屋主（出租人）處理，報修的通知送屋主，屋主在同一筆修繕紀錄上往前推進。

- 誰處理（`repairHandlerOf`，`src/lib/access/repair-handler.ts`，與業者的 `repair.manage` 共用 `checkOnBehalf`，範圍與代操作條件只寫在那一處）：
  - 業者：委託有效、範圍含修繕、業者的代管業別已驗證而且有可簽章的專任管理人員，四個條件都成立。
  - 屋主：其餘。包含範圍不含修繕、委託無效（到期、終止、未生效）、範圍含修繕但業者不符代操作條件。
  - 自管、包租、轉租案件的出租人就是主辦組織，沒有這條路徑。
- 屋主的處理資格（`canOwnerHandleRepairs`）：目前身分是案件的出租人（`lessor`，`authorize()` 已載入），而且處理者是屋主。事實由 `loadOnBehalfFacts(tx, caseId, now, 'case_member')` 載入：委託範圍來自 `registry.on_behalf_mandate`（完成時的快照，業者與屋主都寫不到），任職清單來自 `registry.on_behalf_employments`（屋主不是業者組織的成員，不能用 `registry.org_employments`，函式只回判定用的欄位，沒有姓名與證號）。
- 屋主只能做狀態轉移（`transitionRepairByOwner`，收 `CaseMemberTx`）：開始處理、完成、取消。規則同主辦組織：只能往前，完成必填費用與付款方，費用得為 0。不能改處理過程的欄位、加照片與內部備註。
- 稽核動作同主辦組織（`repair.start`、`complete`、`cancel`），payload 多 `byOwner: true`，執行者是屋主本人（party）。屋主不是代操作，沒有 `onBehalf`。承租人報修的 `repair.create` payload 多 `notifiedTo`：`owner` 或 `host`。
- 屋主讀到的 view 沒有內部備註（`lessor_external`）。

### 報修通知屋主

處理者是屋主時，`reportRepairByLessee` 呼叫 `registry.notify_repair_to_owner(案件, 紀錄)`（migration 0370）：

- 函式只核對伺服器端事實，不判斷誰處理：案件是呼叫者組織的代管租賃案件、紀錄是這個案件已報修的修繕紀錄。收件人從案件目前有效的 `lessor` 成員推出，通知寫進他所屬的每個組織，收件人是他本人，連結 `/owner/cases/[id]?repair=[紀錄 ID]`，內容固定「承租人報修，請查看。」，不含報修內容與個資。
- 同一筆紀錄只通知一次（`already_notified`）。
- 找不到收件人（出租人沒有任何組織成員資格）時退回通知主辦組織，報修不會沒人收到。
- 處理者是業者時照舊只通知主辦組織。

| 方法與路徑 | 動作 | 用途 |
| -- | -- | -- |
| `GET /api/cases/[id]/repairs` | `repair.read` | 屋主讀列表（既有）。`meta.canOwnerHandle` 為真代表屋主能處理（屋主端畫面的處理按鈕還沒做，由後台那條接） |
| `POST /api/owner/cases/[id]/repairs/[repairId]/transition` | `repair.manage` | body 同主辦組織的 transition：`{ type: 'start' }`、`{ type: 'complete', cost, payer, ... }`、`{ type: 'cancel', reason? }`。回 200 `{ data: RepairView }`。不能處理、不是成員、案件或紀錄不存在一律 404（逐位元相同）。紀錄是「已轉知屋主」或狀態不能這樣轉 409，完成缺費用或付款方 422 |

## 未完成修繕數（給屋主總覽，MIL-99 的接點）

`countOpenRepairsByUnit(tx, unitIds?)` 回 `Record<租賃單位 ID, 數量>`。未完成是 `state IN ('reported', 'in_progress')`，只算修繕紀錄，不算「已轉知屋主」，沒有租賃單位的紀錄不列。
範圍完全由資料庫的政策決定，函式沒有 `org_id` 或案件參數：主辦組織脈絡數自己組織的紀錄，屋主組織脈絡加 `partyId` 時再數到自己是出租人（`lessor`）的案件。總覽已接（MIL-102 資料段），但沒有呼叫這個函式：`owner-overview-pg-source.ts` 在案件查詢裡用子查詢數同一個條件，才能分辨「讀不到修繕」（null）與「沒有未完成修繕」（0）。

## 給畫面用的檔（#1541 從 `src/components/repairs/` 搬來）

`form-state.ts`（各表單的檢查與送出內容）、`repair-api.ts`（呼叫 API）、`photo-upload.ts`（逐張上傳照片）。這三個檔不碰資料庫，畫面直接匯入檔案，不從 `index.ts` 匯入。

## 規則

- 權限拒絕、不是成員、案件或紀錄不存在，對外是同一個 404。
- 稽核動作：`repair.create`、`update`、`start`、`complete`、`cancel`、`forward`、`photo_add`、`note_add`、`export_prepare`、`export_send`。payload 只放 ID、欄位名稱、費用與付款方，不放內容與檔名。代操作時多一個 `onBehalf: true`。
- 沒有案件事件（決定 T3），只寫稽核。
