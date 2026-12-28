<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 與 migration 的對照，句長規則不適用 -->
# `src/lib/inspection-certificates/`：點交證明（產出與送簽）

MIL-138 段二，依據 ADR-0051 決議 1、2、4、5、11，租賃住宅市場發展及管理條例第 32 條第 1 項第 4 款（罰則第 38 條第 4 款）。命名用 `inspection`：`handover` 是移交包（ADR-0024），只有簽署標的種類沿用既有識別字 `handover_certificate`。

點交證明是獨立的簽署標的，不放進合約表。它的來源是已確認的點交紀錄（`src/lib/inspection-records/`），內容是產出當下的快照。

## 規則

- 適用：租賃代管、包租、轉租案件，入住與退租點交都能產出。租賃自管案件由雙方確認，不產出（規則表回 `not_required`）。委託管理案件沒有承租人。
- 簽署序列由簽章規則表決定（版本 3，見 `src/lib/signature-routing/README.md` 第 7、8、9、14 列）。租賃代管：承租人、出租人、專任管理人員。轉租：承租人、專任管理人員、出租人（包租業）。包租：出租人（屋主）、專任管理人員、乙方（包租業）。多位承租人全部是簽署人，緊接在承租人席位之後。
- 專任管理人員的資格檢查沿用 `checkSendPreconditions`（經 `evaluateSend`）。缺少可簽章的專任管理人員時不得送簽，原因一次列完。
- 一筆點交紀錄可以有多筆證明列。同一筆紀錄同時只有一列「有效」的證明（沒有失效的那一列），失效之後重新產出新的一列。一個簽署標的永遠只有一個簽署任務，所以重新產出不重用舊的 ID。
- 能產出證明的點交紀錄狀態集中在 `eligibility.ts` 的 `CERTIFIABLE_INSPECTION_STATES`，現在是 `confirmed`。MIL-136 新增「視為完成」的狀態之後，把它加進這個常數。資料庫的插入觸發器只擋草稿與待承租人確認，不必再改 migration。
- 「點交紀錄已有簽完的證明」不是點交紀錄上的欄位（觸發器凍結已確認的紀錄），由 `hasCompletedCertificate`、`listInspectionIdsWithCompletedCertificate` 推導。退租點交推進前提的 `certificateCompleted` 用它。

## 狀態

| 狀態 | 意義 | 進入 |
| -- | -- | -- |
| `generated` | 已產出，尚未送簽 | 產出 |
| `signing` | 簽署中，送簽時凍結規則列與規則表版本 | 送簽（訂閱者 `onSent`） |
| `completed` | 全員完成簽署 | 簽署事件 `completed` |
| `lapsed` | 失效，得重新產出。`lapse_reason`：`declined` 拒簽、`voided` 撤回或逾期（含簽署當下不可簽章的自動撤回）、`discarded` 送簽前作廢 | 簽署事件 `declined`、`voided`，或出租人作廢 |

只往前走，由觸發器保證。`completed` 與 `lapsed` 是終態。

## 檔案

| 檔案 | 內容 |
| -- | -- |
| `db/migrations/0110_inspections_and_repairs.sql` | 表、觸發器、政策，並替換簽章紀錄與失效紀錄的形狀 CHECK，加 `(org_id, other_subject_id)` 外鍵 |
| `eligibility.ts` | 哪些點交紀錄狀態能產出證明 |
| `content.ts` | 內容快照組裝、正規化 JSON、SHA-256。純函式 |
| `pdf.ts` | 證明的 PDF 與簽名框。簽署欄另起一頁排在最後，用法定稱謂 |
| `repository.ts` | 證明的讀寫。第一個參數是 `OrgTx` |
| `service.ts` | 產出（`generateCertificate`）與送簽前作廢（`discardCertificate`） |
| `send.ts` | 送簽前的準備：讀事實（交易內）、跑檢查與組簽署序列（交易外） |
| `send-flow.ts` | route 共用的準備流程（權限、讀事實、查登錄、檢查） |
| `subscriber.ts` | 簽署模組的訂閱者，註冊在 `src/lib/signing-module/index.ts` |
| `signed-file.ts` | 案件成員下載已簽 PDF 用的檔案紀錄查詢 |
| `route-support.ts` | route 的骨架與錯誤回應 |

## 資料

`org.inspection_certificates`：`content`（點交紀錄當下的快照）與 `content_sha256`（正規化 JSON 的 SHA-256）寫入後不得修改。讀取時 `contentIntact` 重算核對，不符代表資料被動過。

內容快照含：設備逐列（`rowNo`、名稱、數量、修繕責任、此刻狀態、備註）、三表度數、照片的 SHA-256 清單（含補充紀錄的照片）、補充紀錄（作者站在哪一方，不放姓名）、承租人確認（關係與時間）。缺任何一張照片的雜湊，整份產出失敗。

不放人名與 email：簽署人在送簽時才由案件成員與合約組出。未送簽的預覽 PDF 與送簽時的 PDF 版面相同，專任管理人員的姓名與執業主體在送簽時才有。

## 簽署與簽章紀錄

- 簽署人：乙方（承租人）取自案件目前有效的 `lessee`、`co_lessee` 成員，甲方取自現行合約。包租案件的乙方是包租業，取自合約（當事人簽署人已在合約核對）。
- 專任管理人員：送簽時由 body 指定 `{ entityId, practitionerId, partySignerId? }`。沒有指定時沿用合約上的專任管理人員指派。
- 簽章紀錄（`org.signature_records`）在送簽的同一個交易寫入，`subject_type` 是 `handover_certificate`，`other_subject_id` 是證明的 ID，`rule_version` 是 3。簽署事件時補 `snapshot_at_sign`。
- 簽署當下專任管理人員不可簽章：記失效事實（`org.signing_lapses`），任務未結束時交易提交後自動撤回。自動撤回失敗寫稽核事件，畫面要顯示警示與撤回按鈕。
- 訂閱者與合約的訂閱者（`src/lib/contract-signing.ts`）平行，不共用程式：合約的訂閱者由別的票修改中，寫歷程的地方也不同（這裡寫稽核事件）。日後可以抽出共用的簽章紀錄處理。

## 動作與權限

- `inspection_certificate.read`：主辦組織全部角色，與 `lessor`、`lessee`、`co_lessee`。轉租案件的 `owner` 讀不到。所有案件狀態。
- `inspection_certificate.issue`：產出、送簽、作廢、撤回。主辦組織的寫入角色與 `lessor` 關係，案件在 `active` 或 `move_out`。代管案件是代操作，範圍 `inspection`。撤回與作廢不看案件狀態，但委託必須有效：代管案件的委託結束之後，案件在什麼狀態都不能撤回（#1676）。委託範圍不含點交或業者資格失效時也一樣（#1693）。
- 承租人與共同承租人讀不到還沒送簽的證明（政策與查詢條件都擋）。送簽前作廢的證明承租人始終讀不到。
- 稽核動作：`inspection_certificate.generate`、`send`、`complete`、`lapse`、`discard`、`credential_lapsed`、`auto_void_failed`。payload 只放 ID、種類、規則列、雜湊與原因。

## 出租方 API（`/api/cases/[id]/inspections/[inspectionId]/certificates`，主辦組織的脈絡）

| 方法與路徑 | 用途 |
| -- | -- |
| `GET /certificates` | 列出這筆點交紀錄的證明，由新到舊 |
| `POST /certificates` | 產出一列新的證明。201 `{ data: InspectionCertificateView }` |
| `GET /certificates/[certId]` | 讀一列 |
| `GET /certificates/[certId]/pdf` | 尚未送簽的證明的 PDF 預覽 |
| `POST /certificates/[certId]/check` | 送簽前檢查，不送簽。200 `{ data: { ok, sendable, reasons, notices, signers } }` |
| `GET /certificates/[certId]/practitioner-options` | 專任管理人員的候選清單（MIL-138 畫面段）。200 `{ data: SeatOptions }`。只有主辦組織，只有尚未送簽的證明（其他狀態 409 `wrong_state`） |
| `POST /certificates/[certId]/send` | 送簽。body `{ practitioner?: { entityId, practitionerId, partySignerId? } }`。檢查不通過回 400 `{ error, reasons }` |
| `POST /certificates/[certId]/void` | 簽署中：撤回。尚未送簽：作廢。已完成或已失效：409 |
| `GET /certificates/[certId]/signed-pdf` | 已簽 PDF。主辦組織走簽署模組，別的組織的屋主走 FileStore 並核對 SHA-256 |

## 承租人 API（`/api/tenant/cases/[id]/inspection-certificates`，party 脈絡）

| 方法與路徑 | 用途 |
| -- | -- |
| `GET /` | 讀已送簽的證明 |
| `GET /[certId]/signed-pdf` | 下載已簽 PDF，核對 SHA-256，不補抓 |

錯誤碼：`not_certifiable`、`not_applicable`、`already_live`、`photo_hash_missing`、`wrong_state`、`no_contract`、`no_lessee`。權限拒絕、不是成員、不存在一律 404（承租人與主辦組織的寫入路徑被 party 脈絡擋下是 403）。

## 給畫面段與 MIL-141

- 畫面段：點交頁加「產出點交證明」「送簽」「撤回」「重新產出」。租賃自管案件不顯示按鈕。缺專任管理人員時用 `check` 列出原因。已簽 PDF 用 `signed-pdf`。
- MIL-141：承租人端用 `/api/tenant/cases/[id]/inspection-certificates` 看簽署進度與下載。簽署連結由簽署服務商寄 email。
- MIL-136：退租點交推進前提的 `certificateCompleted` 用 `hasCompletedCertificate(tx, caseId, inspectionId)`。`canAdvanceToSettling` 對包租案件也要求證明完成（`handoverCertificateRequired`）。

## 沒做的事

- 押金結算單與退還證明（ADR-0051 決議 6 到 9，這一階段不做）。
- 畫面（`.tsx`）。
- 專任管理人員的預設人選目前只有「合約上的指派」。租賃代管案件的合約沒有專任管理人員席位，畫面段要讓使用者選。
