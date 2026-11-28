<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 與 migration 的對照，句長規則不適用 -->
# `src/lib/inspection-records/`：入住與退租點交紀錄（資料段）

MIL-135，依據 ADR-0051 決議 3、PRD P0-17。命名一律用 `inspection`：`handover` 是移交包（ADR-0024），兩者不得混用。
純函式（狀態轉移、多位承租人判定、逐列對照）在 `src/lib/tenancy-records/`，這個模組是它的資料層。

## 表（migration 0102）

| 表 | 內容 | 寫入 |
| -- | -- | -- |
| `org.inspection_records` | 點交紀錄。`kind`：`move_in`、`move_out`。同一個案件同一個種類只有一筆 | 主辦組織。送出後內容由觸發器擋修改，狀態只往前走 |
| `org.inspection_photos` | 照片（key 與 SHA-256）。`supplement_id` 是 NULL 屬於紀錄本身，只能在草稿增刪 | 主辦組織與承租人（補充紀錄的照片） |
| `org.inspection_supplements` | 補充紀錄。`author_side`、`stance`（`note`、`disagree`） | 只增不改。主辦組織與承租人 |
| `org.inspection_confirmations` | 承租人確認，每位承租人一列 | 只增不改。承租人經 `withCaseMemberTx` |

- 設備列 `equipment_rows` 是建立時從合約凍結的 `equipmentAnnex` 快照。`rowNo` 是 `contractEquipmentAnnex()` 回傳陣列的 0 起算索引（事實檔 F2）。出租方只能改每列的 `condition` 與 `note`。
- 讀取：`org_isolation` 加案件成員的 `member_read`。能讀的關係是 `lessor`、`lessee`、`co_lessee`。承租人看不到草稿。轉租案件的 `owner` 讀不到。
- 全部承租人確認後，紀錄才能標為已確認：觸發器檢查案件目前有效的承租人是否都有確認列。

## 動作

- `inspection.read`：讀。主辦組織全部角色與 `lessor`、`lessee`、`co_lessee`。所有案件狀態。
- `inspection.record`：建立、改草稿、送出、出租方補充。主辦組織的寫入角色與 `lessor` 關係。案件在 `active` 或 `move_out`。代管案件是代操作，範圍 `inspection`。
- `inspection.confirm`（既有）：承租人確認與補充。案件在 `active` 或 `move_out`。

## 出租方 API（`/api/cases/[id]/inspections`，主辦組織的脈絡）

| 方法與路徑 | 用途 |
| -- | -- |
| `GET /inspections` | 列出（入住在前） |
| `POST /inspections` | 建立入住點交草稿。body `{ kind?: 'move_in' }` |
| `GET /inspections/[inspectionId]` | 讀一筆 |
| `PATCH /inspections/[inspectionId]` | 改草稿 |
| `POST /inspections/[inspectionId]/submit` | 送出 |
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
- 退租點交（`move_out`）的表與純函式已備好，建立與畫面屬 MIL-136。`createInspection` 目前只接受 `move_in`。
