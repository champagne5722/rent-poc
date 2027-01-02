<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 的對照，句長規則不適用 -->
# `src/lib/access/`：權限判斷與動作表

純函式模組，沒有 I/O。只匯出純函式、常數與型別，不 import `src/lib/db.ts`，不呼叫 `Date.now()`。ID 參數一律 `string`。型別與常數沿用 `src/lib/cases/`（業務類型、案件狀態、成員關係），不重複定義。

依據：ADR-0023 決議 6、7，ADR-0016 決議 6、15、16，PRD P0-09 權限表，P0-23 AC6。票是 MIL-108 不碰資料層的部分。

## 檔案

| 檔案 | 內容 |
|---|---|
| `actions.ts` | 動作表彙總檔：組合 `actions/` 底下各模組的動作成 `ACTIONS`，再匯出 `ORG_ROLES`、`MANDATE_SCOPES`、`TERMINAL_CASE_STATES`、規則型別 |
| `actions/<模組>.ts` | 一個模組一個檔，放該模組的動作。共用的規則型別與狀態、角色常數在 `actions/rules.ts` |
| `facts.ts` | `AccessFacts` 與子型別、`AccessDecision`、`ACCESS_DENY_REASONS` |
| `decide-access.ts` | `decideAccess(facts, action)` |
| `decide-access.test.ts` | 全矩陣表格測試 |

## 新模組怎麼登記動作

1. 新增 `actions/<模組>.ts`，匯出 `<模組>Actions`，格式為 `{ ... } as const satisfies Record<string, ActionRule>`。型別與常數從 `actions/rules.ts` 取。
2. 在 `actions.ts` 加一行 import，再在 `ACTIONS` 加一行 `...<模組>Actions`。兩處都依檔名字母順序排列，不要加在檔尾，這樣兩張票各自加模組時 git 能自動合併。
3. 在 `decide-access.test.ts` 的預期表加對應列。

動作 ID 必須在所有模組間唯一。已有模組的動作改自己模組的檔，不用動 `actions.ts`。

## `decideAccess(facts, action)`

回傳 `{ allowed: true, via, onBehalf }` 或 `{ allowed: false, reason }`。`via` 是 `org_role`、`host_org`、`case_relation` 之一，`onBehalf` 標示這次允許是不是代操作，稽核必須記錄。

### 兩條路徑

| 路徑 | 誰 | 怎麼判斷 |
|---|---|---|
| 主辦組織（`host_org`） | 案件今天經手方的成員（ADR-0122） | `isHandlerOrgMember` 為真，且 `orgRole` 在該列 `hostRoles[變體]` 內 |
| 案件成員 | 在 `case_members` 有關係的 party | `relations` 其中之一在該列 `relations[變體]` 內 |

任一條通過就允許。都不通過時回傳第一條路徑的原因。變體由案件種類推出（MIL-198，`src/lib/cases/rule-variant.ts`）：`lease_self_managed`、`lease_managed`、`master_lease`（包租案件）、`sublease`（轉租案件）、`management`（委託管理案件）。租賃案件再依業務類型分自管與代管。包租案件的主辦組織角色沿用租賃自管的規則（待法務確認）。同一個關係在不同變體意義不同：`lessor` 在租賃自管是出租人，在租賃代管是屋主，在包租案件是屋主（由申請帶入，MIL-211），在轉租是包租業者。包租案件的案件成員關係比照租賃代管案件：屋主能讀，沒有擬約、送簽、撤回、取得簽署連結與記帳的寫入權（撤回與取得簽署連結只檢查動作表就進簽署服務。現在的 route 以合約為授權物件，非主辦組織解析不到合約，所以先被擋，動作表是第二道）。`decide-access.test.ts` 的全矩陣逐格檢查五種變體，並確認包租案件的主辦組織角色與租賃自管案件相同，案件成員關係與租賃代管案件相同。

### 檢查順序與原因碼

| 順序 | 檢查 | 原因碼 |
|---|---|---|
| 1 | 動作存在 | `unknown_action` |
| 2 | 組織層動作：有組織脈絡、非 viewer 寫入、角色在列內 | `no_org_context`、`viewer_read_only`、`role_not_allowed` |
| 3 | 案件層動作：有案件事實 | `no_case` |
| 4 | 是主辦組織成員或有案件關係 | `not_a_member` |
| 5 | 動作授予這個成員 | `not_granted` |
| 6 | 寫入動作且 `orgRole` 是 `viewer` | `viewer_read_only` |
| 7 | 主辦組織路徑：組織角色在列內 | `role_not_allowed` |
| 8 | 寫入動作且案件在終態（`closed`、`aborted`、`terminated`、`expired`） | `case_closed_read_only` |
| 9 | 代管租賃案件的主辦組織路徑、寫入動作、不在例外清單：委託有效 | `no_mandate_link`、`mandate_not_active` |
| 10 | 代操作的四個條件 | 見下表 |
| 11 | 案件狀態在該列的允許狀態內 | `state_not_allowed` |

第 9 項與第 10 項必須排在第 11 項之前：`authorizeIgnoringState` 與回 409 的 route 把 `state_not_allowed` 當成「身分已通過」，先回它，委託結束後（#1676），或委託範圍不含這個動作、業者資格失效時（#1693），寫入就會放行。

對外，所有拒絕與「資料不存在」是同一個回應（P0-02 AC1）。原因碼只給內部與稽核使用，response body 必須不含原因碼。

### 代操作四個條件（ADR-0023 決議 7）

只適用代管案件（`managed`）的主辦組織路徑，且該列的 `onBehalfScope` 非 `null`。屋主（`lessor` 關係）是本人，不查。

| 條件 | 事實欄位 | 拒絕原因 |
|---|---|---|
| 連結的委託管理案件存在 | `onBehalf` 為 `null` | `no_mandate_link` |
| 1 委託管理案件是 `active` | `mandateCaseActive` | `mandate_not_active` |
| 2 租賃單位在委託標的清單上 | `rentalUnitInMandate` | `unit_not_in_mandate` |
| 3 委託範圍含這個動作 | `mandateScopes` 含該列的 `onBehalfScope` | `scope_not_covered` |
| 4 業別是 `verified` | `practiceEntityVerified` | `practice_not_verified` |
| 4 至少一位可簽章的專任管理人員 | `hasSignableManager` | `no_signable_manager` |

委託範圍對應：`rent_collection`（入帳確認、逾期提醒）、`deposit_management`（押金分錄）、`repair`（修繕）、`inspection`（確認點交、發起退租）。

### 已知的取捨，載入事實時要注意

- **委託終止後凍結（MIL-245）。** 委託無效（`registry.on_behalf_mandate` 回零列，事實的 `onBehalf` 是 `null`）時，主辦組織對代管租賃案件的寫入動作全部拒絕（`no_mandate_link`），包含不查委託範圍的 `case_member.manage`、`contract.draft_send`、`repair.forward`。例外是 `src/lib/access/mandate-freeze.ts` 的 `MANDATE_FREEZE_EXEMPT_ACTIONS`：`case.close` 與 `case.release`（MIL-246），`ledger.cancel_periods_for_owner`（#1784，屋主使用代辦帳號、不能登入時，管理員代為取消應收期別，否則結不了案），以及 `case.abandon` 與 `contract.void`（MIL-253，草稿與簽署中的案件才有出口：有合約在簽署中時先撤回送簽，再放棄）。只有這五個，送簽、複製為新草稿、重寄與簽署連結在委託無效時仍然被拒，案件在什麼狀態都一樣（#1676）。讀取不受影響，案件成員（屋主、承租人）的寫入不受影響。不在案件上存旗標，續約生效後自動恢復。下一條是凍結之前的舊說明，保留作對照。
- **（舊說明）委託終止後、移交生效前。** 受託人組織仍是主辦組織成員。非代操作的動作（讀取、`contract.draft_send`、`case_member.manage`）原本不查委託，會通過。十個代操作動作（ADR-0023 決議 7 的六個，加 MIL-135 的 `inspection.record`，加 MIL-136 的 `inspection.demand_notice`、`inspection.deem_complete`、`move_out.cancel`）由 `mandateCaseActive` 擋下。ADR-0023 決議 4 規定這段期間關閉受託人在連結案件的成員 `valid_period`：MIL-212 資料段二在 `dispatch()` 處理 `close_mandatary_valid_period`（`src/lib/case-store/mandate-end.ts`），並通知屋主。載入者沒有把 `isHandlerOrgMember` 設為 `false`：委託管理案件不在生效中時，`registry.on_behalf_mandate` 回零列，`onBehalf` 是 `null`，代操作動作一律回 `no_mandate_link`。
- **`case_member.manage` 在代管案件。** 只有主辦組織（受託人）得更新，屋主（`lessor` 關係）無此權限。ADR-0023 決議 5 的「出租人或受託人」在代管案件對應主辦組織。屋主若要更新承租人 email，必須另開動作。
- **允許狀態是推論。** P0-09 與 ADR 沒有逐動作寫案件狀態。`ledger.*`、`repair.*` 在 `active`、`move_out`、`settling`，`inspection.confirm` 在 `active`、`move_out`，`inspection.supplement` 在 `active`、`move_out`、`settling`，`move_out.start` 只在 `active`，`deposit.dispute` 在 `move_out`、`settling`，是依 ADR-0016 決議 3、6、7 推出。E 線 spec 若不同，改 `ACTIONS` 該列與測試預期表。

### 時間

`decideAccess` 沒有時間參數。依時間而定的事實由載入者以 `now` 算好再放進 facts：

- `relations` 只放查詢時點 `valid_period` 有效的列。靠在職身分才有的列（自管租賃與轉租的出租人、受託人、包租案件的承租人、簽章席位、沒有來源申請的包租案件的出租人），當事人離開所靠的組織之後不放（migration 0610，`org.case_member_live`，和資料庫的讀取政策同一個判斷）。
- `mandateCaseActive` 已含委託是否到期。
- `practiceEntityVerified`、`hasSignableManager` 用查詢時點的可簽章判定（`credentialStatusAt()`）。

結案後只允許讀取由案件狀態判斷，不結束 `valid_period`（ADR-0016 決議 15）。

## 動作表

`ACTIONS` 一列一個動作，欄位是 `scope`、`effect`、`states`、`hostRoles`、`relations`、`onBehalfScope`（案件層），或 `scope`、`effect`、`orgRoles`（組織層）。

| 動作 | 對應 P0-09 列或 ADR |
|---|---|
| `case.read_summary` | 讀租期與狀態，轉租案件的所有權人只有這一項（AC5）。主辦組織從自己的案件讀出租履歷也用它（`GET /api/cases/[id]/case-history`，#1576）：route 另外要求 `via` 是 `host_org`，其他有組織脈絡的案件成員（例如屋主）回 404；承租人用個人身分登入，沒有組織脈絡，回 403 |
| `contract.read`、`ledger.read` | 讀合約與帳務 |
| `contract.void`、`contract.copy`、`contract.resend`、`contract.sign_link`、`contract.refetch_files`、`contract.simulate_signing` | 合約生命週期（MIL-108 剩餘範圍）：與擬約送簽同一批人，差別在允許的案件狀態。`contract.void` 在案件是草稿或簽署中時能用：簽署中的合約不是案件目前的那一份時，案件停在草稿（#1664）。合約自己必須在簽署中，由簽署模組檢查 |
| `report.read_owner` | 讀屋主報表。轉租案件的所有權人否（MIL-211 資料段二甲）：屋主在轉租案件只讀得到租期與狀態 |
| `contract.draft_send` | 擬約與送簽 |
| `contract.paper_status`、`contract.paper_upload`、`contract.paper_link` | 紙本簽署業者端（MIL-249）：讀每位對方席位的確認狀態、上傳掃描檔、重發或作廢確認連結。只有主辦組織的 `admin` 與 `staff`，沒有案件關係（出租人、屋主、承租人與其他成員都不能），`viewer` 連讀狀態也不行。讀狀態所有案件狀態可用，上傳與連結管理只在簽署中。紙本送出走 `contract.draft_send`，撤回走 `contract.void`。route 用 `authorizeIgnoringState`，案件不在簽署中時自己回 409 與固定的碼 |
| `ledger.record_payment`、`ledger.record_deposit` | 登錄入帳確認與押金分錄 |
| `ledger.cancel_periods` | 取消終止日之後的應收期別（#1037、#1784）。代管租賃與包租的屋主也列在表上，現在輪到誰由 `src/lib/case-ledger/cancel-authority.ts` 判定 |
| `ledger.cancel_periods_for_owner` | 代使用代辦帳號、沒有人能登入的屋主取消應收期別（#1784）。只有代管租賃的 `admin`，案件在 `move_out`、`settling`。不是代操作，在凍結的例外清單。通過這個動作還不能取消：必須再由 `periodCancellers` 確認現在輪到屋主，而且出租人全部不能登入 |
| `ledger.send_overdue_reminder` | ADR-0023 決議 7 收租範圍，P0-09 沒有這一列 |
| `repair.manage`、`repair.report` | 建立與處理修繕紀錄，承租人限報修 |
| `repair.read`、`repair.forward` | 讀修繕紀錄（主辦組織全部角色與出租人、承租人、共同承租人，轉租的所有權人否），與代管業者記「已轉知屋主」（MIL-133）。`repair.forward` 只開給代管案件的主辦組織寫入角色，不查委託範圍：委託範圍不含修繕時，業者不能處理修繕（`repair.manage` 被拒），但能記轉知 |
| `inspection.confirm` | 確認點交 |
| `inspection.supplement` | 承租人新增補充紀錄，含標示不同意（MIL-141）。只有承租人與共同承租人，主辦組織沒有。案件在 `active`、`move_out`、`settling`，結案後拒絕 |
| `inspection.read`、`inspection.record` | 讀點交紀錄，與建立、改草稿、送出、出租方補充（MIL-135，事實檔 F1）。承租人沒有 `inspection.record`，只有確認與補充。`inspection.record` 是 `inspection` 範圍的代操作 |
| `move_out.start` | 發起退租，ADR-0016 決議 7 與 ADR-0023 決議 7 |
| `move_out.cancel` | 取消退租（MIL-136）。案件在 `move_out`。與發起退租同一批人，承租人沒有。`inspection` 範圍的代操作 |
| `before_start_cancellation.manage`、`before_start_cancellation.read` | 起租前解除（#1561，ADR-0125）：送出、上傳紙本同意、登記不同意、收回，與讀取。只有主辦組織：寫入是 `admin`、`staff`，案件在 `active`；讀取所有角色、任何狀態。承租人沒有，他的同意是紙本。包租案件沿用自管的主辦組織角色，送出時由資料庫函式擋下，回 409 `not_applicable`。代管與轉租沒有這兩個動作（#1564） |
| `inspection.demand_notice`、`inspection.deem_complete` | 退租點交的記催告與標記視為完成（MIL-136，條例第 12 條第 1 項）。案件在 `move_out`。與 `inspection.record` 同一批人，承租人沒有。`inspection` 範圍的代操作。所定期限與催告由 repository 與觸發器檢查 |
| `sublease_consent_delivery.read`、`sublease_consent_delivery.send` | 把附件二交給轉租案件的承租人與共同承租人的狀態、重寄與取得連結（#1053，條例第 29 條第 2 項）。只有轉租案件的主辦組織：讀取所有角色，重寄與取得連結 `admin`、`staff`，案件在送簽之後（含簽署中）、結案之前。次承租人經免登入連結下載，不經這兩個動作 |
| `sublease_owner_notice.read`、`sublease_owner_notice.send`、`sublease_owner_notice.record` | 轉租簽約後通知屋主的狀態、補寄與記錄系統外的書面通知（MIL-211、MIL-259，條例第 29 條第 3 項）。只有轉租案件的主辦組織：讀取所有角色，補寄與記錄 `admin`、`staff`，案件在簽完之後、結案之前。屋主與承租人一律沒有，因為通知內文有次承租人的姓名與通訊地址。屋主只經案件詳情看到「業者已記錄書面通知」與通知日期，讀不到備註與憑證 |
| `case.close`、`case.read_settlement` | 記錄系統外結算並結案，與讀紀錄、下載證明檔（MIL-243）。記錄是主辦組織的 `admin`、`staff`，案件在 `settling`，不是代操作。讀取只有主辦組織，含 `viewer`。承租人與別的組織一律沒有。`case.close` 的 `hostRoles` 含委託管理，只為了讓 route 回 409 `not_applicable`：委託管理沒有 `settling`，永遠不放行。MIL-246 起 `case.close` 在代管租賃案件加 `lessor` 關係（屋主）：委託已無效時屋主也能結案。「委託已無效」不在動作表，由資料函式在案件所在的組織內判定（見下一列） |
| `case.release` | 結束此案件（MIL-246、MIL-257）。代管租賃案件：主辦組織只有 `admin`，屋主是 `lessor`。包租案件：只有屋主（`lessor`），主辦組織的角色不列。`states` 是 `active`、`move_out`、`settling`，多出來的結算中是給包租案件用的，代管租賃案件在結算中由 `releaseCase` 回 `wrong_state`。不是代操作，在凍結的例外清單。包租案件的條件（租期已過、沒有進行中的轉租、案件有來源申請）也不在 `decideAccess`，由 `releaseCase` 呼叫 `masterLeaseReleasable` 在案件所在的組織內判定，失敗時回 409 `master_lease_term_not_ended` 或 `sublease_in_progress`，什麼都不寫。**「委託已無效」的條件不在 `decideAccess`**：屋主的交易在授權當下還沒有組織脈絡，`registry.on_behalf_mandate` 在那時回零列，條件放進 `decideAccess` 會在委託有效時也被當成無效（失敗方向是放行）。條件由 `releaseCase` 與屋主路徑的 `recordSettlement` 在切到案件所在的組織之後判定，委託仍然有效時回 409 `mandate_still_valid`，什麼都不寫 |
| `inspection_certificate.record_external`、`inspection_certificate.read_external` | 記錄點交證明在系統外完成，與讀記錄全文、下載掃描檔（MIL-254）。記錄是主辦組織的 `admin`、`staff`，案件在 `move_out`，不是代操作。讀取只有主辦組織，含 `viewer`，任何案件狀態。沒有案件關係：屋主、承租人與別的組織一律沒有，他們在點交 API 的 `certificateExternalCompletion` 只看到完成日期與記錄時間。`hostRoles` 含租賃自管，只為了讓 route 回 409 `not_applicable`。不在凍結的例外清單：委託已無效的代管租賃案件，主辦組織不能再記錄 |
| `case.abandon` | 放棄草稿與簽署中的案件（MIL-253、#855）。五種案件變體的主辦組織 `admin`、`staff`，案件在 `draft` 或 `signing`，轉已放棄（`aborted`）。沒有案件關係：屋主、承租人與別的組織都不能。不是代操作，在凍結的例外清單。有合約在簽署中時不能放棄，要先撤回送簽（`contract.void`），案件是草稿時也一樣（#1664）。route 是 `POST /api/cases/[id]/abandon`，沒有權限的人一律回案件不存在。放棄不刪合約，案件進終態後合約唯讀 |
| `deposit.dispute` | 對押金扣抵標示異議 |
| `case_member.manage` | 案件成員管理（ADR-0023 決議 5） |
| `mandate.terminate` | 終止委託管理（MIL-245）。委託管理案件在 `active`。主辦組織只有 `admin`，案件成員是 `mandator`（走 `withCaseMemberTx`）。終止立刻生效，沒有終止日。路由是 `POST /api/cases/[id]/terminate` |
| `org_member.manage` | 組織成員管理，只限 `admin` |
| `org_member.read` | 組織成員列表，所有角色 |
| `property.read`、`property.manage` | 物件（組織層，沒有案件）：讀取所有角色，寫入 `admin`、`staff` |
| `uncased_contract.read`、`uncased_contract.write` | 還沒歸屬案件的合約。案件動作的 `uncased` 欄位指向這兩列，MIL-115 遷移後不再用到 |
| `payment_account.read`、`payment_account.manage` | 收款帳戶（MIL-118）：組織層，讀取所有角色，寫入 `admin`、`staff` |
| `notification.read`、`notification.mark_read`、`notification.demo_send` | 站內通知（MIL-120）：看與標已讀所有角色（標已讀只改自己的已讀狀態，effect 為 read），demo 送測試通知 `admin`、`staff` |
| `audit.export` | 稽核紀錄匯出，只限 `admin`（P0-23 AC6） |

P0-09 表與 ADR-0023 決議 7 衝突的地方以 ADR 為準：代管業者的確認點交是點交範圍的代操作。

加新動作：在 `ACTIONS` 加一列，在 `decide-access.test.ts` 的預期表加一列。測試會檢查動作清單與預期表一一對應。E 線的動作加入時，必須標示 `onBehalfScope`。

這次不做的動作：案件放棄、結案等生命週期動作，由用到它們的票自己加列（結案是 MIL-243，結束此案件是 MIL-246，放棄案件是 MIL-253）。撤回合約、複製為新草稿等合約動作已在 MIL-108 剩餘範圍補上。

沒有案件的物件用 `actionForUncasedObject(action)` 找對應的組織層動作，沒有對應回 `null`，載入者必須拒絕。

## `authorize()` 已完成

`authorize()`、事實載入與 route 接線在 `src/lib/authorize/`，見該目錄的 README。以下是原本的設計草稿，保留作對照。細節以 `src/lib/authorize/` 為準：脈絡綁在 tx 上而不是呼叫 `requestContext()`，拒絕不寫稽核，有 ID 的物件拒絕一律回 404，組織層動作回 403。

## 原本的設計草稿

### `authorize(t, action, object)`

```ts
// 示意，非本模組的程式碼
async function authorize(t: Tx, action: ActionId, object: AuthObject): Promise<void> {
  const ctx = requestContext();                       // org、party 或 operator
  const facts = await loadAccessFacts(t, ctx, object, new Date());
  const decision = decideAccess(facts, action);
  if (!decision.allowed) {
    await audit.append(/* 拒絕原因碼 */);
    throw new Forbidden();                             // 與「資料不存在」同一個回應
  }
}
```

`loadAccessFacts` 負責：

| 事實 | 來源 |
|---|---|
| `orgRole` | `ctx.kind === 'org'` 時取 `ctx.role`，其他脈絡是 `null` |
| `caseFacts.kind`、`state`、`businessType` | `cases` |
| `isHandlerOrgMember` | `org.handled_case_org(ctx.orgId, 案件)` 有值：組織是案件今天的經手方，也就是還沒有迄日的那一筆（ADR-0122）。不看 `cases.org_id`。接下來要寫入時改用 `org.lock_handled_case`，同時鎖住那一筆 |
| `relations` | `case_members` 以 `ctx.partyId` 查，只取 `valid_period` 含 `now`、而且現在算數的列（`src/lib/cases/member-live-sql.ts` 的 `LIVE_RELATIONS_OF_PARTY_SQL`） |
| `onBehalf` | 只在代管租賃案件、主辦組織成員、動作標了 `onBehalfScope` 時載入（MIL-212 資料段二，`src/lib/authorize/on-behalf-facts.ts`）。委託事實來自資料庫函式 `registry.on_behalf_mandate`（申請已完成且仍有效、委託管理案件生效中、合約已完成、單位在清單上），業者資格來自 `registry.my_registration()` 與任職。沒有有效的委託是 `null`。清單存的範圍字串 `handover` 對應動作表的 `inspection` |

物件不存在時，`authorize()` 直接丟 `Forbidden`，不呼叫 `decideAccess`。物件層級的過濾（例如 `report.read_owner` 只回自己的報表、承租人限自己的案件）由載入事實與查詢條件負責，`decideAccess` 只回答「這個身分能不能對這個案件做這個動作」。

### `withCaseMemberTx`（MIL-115）

ADR-0016 決議 16 的四個步驟，第 2 步呼叫同一個 `authorize()`：

1. 以 `app.party_id` 經 `self_read` 查成員資格。
2. `authorize(t, action, caseObject)`，內部載入事實並呼叫 `decideAccess`。承租人這類 party 脈絡的 `orgRole` 是 `null`。
3. 以案件的 `org_id` 執行 `set_config`，並由 `org.act_for_current_handler` 帶入今天的經手方：換手之後，成員的動作記在經手方的稽核鏈（#1593）。
4. 執行固定的 repository 方法，同交易寫稽核紀錄。

`withCaseMemberTx` 只接受 `ACTIONS` 內 `relations` 列有案件成員路徑的動作（例如 `deposit.dispute`、`repair.report`、`inspection.confirm`）。傳入沒有案件成員路徑的動作時，`decideAccess` 回 `not_granted`。

### `withCaseHandlerTx`（#1592，ADR-0122）

接手的組織寫入放在別的組織的案件，只走這個入口（`src/lib/case-store/handler-tx.ts`）：

1. `org.lock_handled_case` 查今天是不是經手方，並鎖住經手紀錄到交易結束。不是就丟 `object_not_found`。
2. 切到案件所在的組織，並記下代表哪個組織、處理哪件案件，給稽核用。
3. `authorize(t, action, caseObject)`。沒過就整個交易回滾。
4. 執行固定的 repository 方法。稽核寫在經手的組織自己的鏈，資料庫自動補案件編號。

### 前一手讀紀錄（#1593，ADR-0122 決議 4）

以前經手、今天不再經手的組織讀不到案件，`authorize()` 對案件物件回 `object_not_found`。它改讀迄日那一刻的紀錄，動作是組織層的 `case.read_handed_over`，所有角色都有。是不是經手過、讀到哪一刻，由資料庫函式 `org.handled_case_record` 判定，不在 `decideAccess`。

### 既有 route 改走 `authorize()`

route 一律先 `authorize()` 再執行。route 測試必須涵蓋 `viewer` 寫入被拒、拒絕與不存在的 response 一致。
