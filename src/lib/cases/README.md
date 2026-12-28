<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 的對照，句長規則不適用 -->
# `src/lib/cases/`：案件狀態機與案件建立

純函式模組，沒有 I/O。只匯出純函式、常數與型別，不 import `src/lib/db.ts`，不呼叫 `Date.now()`，時間一律由參數傳入。ID 參數一律 `string`。

依據：ADR-0016（案件七態、委託管理案件六態、八種成員關係）、ADR-0023（案件從建約流程長出）、ADR-0024（跨組織移交與後繼案件）。票是 MIL-115 與 MIL-119 不碰資料庫的部分。

## 檔案

| 檔案 | 內容 |
|---|---|
| `transitions.ts` | 常數與型別、`decideCaseTransition()` |
| `creation.ts` | `decideCaseCreation()` 與它的輸入、輸出型別 |
| `case-kind.ts` | 案件種類四個值、舊欄位推出種類的 `caseKindOf()`、各種案件的主辦組織（MIL-195） |
| `rule-variant.ts` | 帳務、押金與權限規則的分類 `caseRuleVariantOf()`（MIL-198） |
| `index.ts` | 各檔案的匯出 |

## 規則分類（MIL-198，ADR-0030 決議 2、3）

帳務、押金帳戶規則、退租、移交與權限矩陣看案件種類。`caseRuleVariantOf({ caseKind, businessType })` 推出六種分類：`lease_self_managed`、`lease_managed`、`master_lease`、`sublease`、`management`、`letting_mandate`。租賃案件的自管與代管規則不同，所以租賃案件再依業務類型分兩種，其他案件種類沒有業務類型。

- 包租案件沿用自管的規則，這個假設待法務確認。轉租案件走轉租案件自己的規則。
- `isManagerOperated(variant)`：租賃代管與轉租案件是。它們有管理人員簽章的點交證明與退還證明，社宅旗標適用。退租要不要等點交證明另看 `moveOutAwaitsCertificate`（包租案件也要等）。
- 租賃案件沒有業務類型時丟 `RangeError`，資料不一致時不猜。包租、轉租與委託管理案件不讀業務類型。

## 案件種類（MIL-195，ADR-0030）

案件在資料上有五個種類，欄位是 `org.cases.case_kind`（migration 0040_contracts_and_cases）：`lease`（租賃案件）、`management`（委託管理案件）、`master_lease`（包租案件）、`sublease`（轉租案件）、`letting_mandate`（委託租賃案件）。

| 案件種類 | 程式的類別 `kind` | `business_type` | 說明 |
|---|---|---|---|
| `lease` | `lease` | `self_managed` 或 `managed` | 租賃案件 |
| `management` | `management` | NULL | 委託管理案件 |
| `letting_mandate` | `management` | NULL | 委託租賃案件。狀態與委託管理相同 |
| `master_lease` | `lease` | NULL | 包租案件，屋主租給包租業者那一份。承租人是包租業者 |
| `sublease` | `lease` | NULL | 轉租案件，包租業者轉租給承租人那一份 |

- 業務類型只留給租賃案件，值只有自管與代管（migration 0040_contracts_and_cases）。判斷包租或轉租一律看 `case_kind`。
- 讀 2026-11-28 之前的 ADR 時，舊的業務類型值 `master_lease` 指轉租案件。現在的程式碼與資料庫沒有這個值。
- 資料庫只存 `case_kind`，呼叫端必須明寫。程式的類別 `kind` 由 repository 從它推出：委託管理與委託租賃是 `management`，其餘是 `lease`。
- 資料庫的 CHECK 擋下 `case_kind` 與 `business_type` 的矛盾組合，也擋下業務類型寫入 `master_lease`。

| 案件種類 | 主辦組織 | 建立前的檢查（`decideCaseCreation`） |
|---|---|---|
| `lease` 自管 | 屋主組織 | 無 |
| `lease` 代管 | 代管業者 | 業別已驗證、有可簽章的專任管理人員、有效的委託管理案件涵蓋這個單位 |
| `management` | 代管業者 | 業別已驗證、有可簽章的專任管理人員 |
| `letting_mandate` | 經紀業者 | 業別已驗證、有可簽章的不動產經紀人 |
| `master_lease` | 包租業者 | 同上，業別是包租 |
| `sublease` | 包租業者 | 業別已驗證、有可簽章的專任管理人員、同組織有效（`active`）的包租案件涵蓋這個單位 |

- 轉租案件的連結存在 `org.case_links`（`kind` 是 `sublet_under`），限同一個組織。資料庫不要求必填，必填由判定函式負責。
- 包租案件的事實由 `createLeaseCase` 自己用 `findCoveringMasterLeaseCase` 查，呼叫端不能傳入。查詢限目前組織主辦的案件。拒絕訊息不分「沒有」「別的組織的」「沒涵蓋」「不是生效中」，不洩漏別的組織有沒有包租案件。有沒有效由 `src/lib/case-model/` 的 `isCaseInForce` 判斷：必要的文件全部完成，案件才會生效（ADR-0112 決議 4），所以不另看合約的狀態。
- 物件通過核對才能建立案件（MIL-205，ADR-0028 決議 5）：`createLeaseCase` 開頭呼叫 `getOwnershipGate`，這個組織對這個租賃單位沒有已驗證的所有權節點時丟 `CaseCreationBlocked`（原因碼 `property_not_verified`，文字「物件尚未通過平台的文件核對」）。結果由函式自己查，呼叫端不能傳入。每一種案件種類都檢查，檢查在 `decideCaseCreation` 之前，被擋下時什麼都沒寫。
- 舊建約路徑（`POST /api/contracts` 不帶 `case_kind`）已全部關閉：包租與轉租在 MIL-211 資料段二乙，自管租賃在 MIL-235。一律回 400 與 `case_kind_required`。屋主組織不能主辦包租案件，過渡旗標 `transitionalOwnerHosted` 已刪除。

## `decideCaseTransition(snapshot, input, now)`

回傳 `{ state, event, outbox }`，不接受時回傳 `null`，寫法沿用 `src/lib/transitions.ts` 的 `decideTransition()`。snapshot 依 `kind` 分派（`lease` 或 `management`）。

### 租賃案件

| 狀態 | 輸入 → 下一狀態 |
|---|---|
| `draft` | `contract_sent` → `signing`；`abandon` → `aborted`，案件有合約或附件二在簽署中時不接受（見 `abandonBlocker`） |
| `signing` | 必要的文件全部完成 → `active`。一份被拒簽或撤回時，其他文件還在簽或已完成就留在 `signing`，否則回 `draft`。`abandon` → `aborted`，條件見 `abandonBlocker` |
| `active` | `start_move_out` → `move_out`；`handover_effective`、`release_master_lease`、`renewal_effective` → `closed` |
| `move_out` | `cancel_move_out` → `active`；`complete_move_out_inspection`、`complete_move_out_certificate_external`、`advance_after_notice` → `settling`；`handover_effective`、`release_master_lease` → `closed` |
| `settling` | `close` → `closed`；`handover_effective`、`release_master_lease` → `closed` |
| `closed`、`aborted` | 無 |

### 委託管理案件

| 狀態 | 輸入 → 下一狀態 |
|---|---|
| `draft` | `contract_sent` → `signing`；`abandon` → `aborted`，案件有合約在簽署中時不接受（見 `abandonBlocker`） |
| `signing` | `contract_completed` → `active`；`contract_declined`、`contract_voided` → `draft` |
| `active` | `terminate_mandate`、`handover_effective` → `terminated`；`mandate_expired` → `expired` |
| `terminated`、`expired`、`aborted` | 無 |

### 規則

- 合約輸入（`contract_*`）的 `contractId` 必須等於 `snapshot.currentContractId`，否則回傳 `null`。呼叫端拒絕後寫 `input_rejected` 事件（ADR-0016 決議 11），這個事件不由本函式產生。
- `close`：押金餘額不為 0、押金結算單未完成、退還證明未完成任一項成立時，必須有未結原因，並產生 `audit_unsettled_close` 任務。自管案件沒有退還證明，不列入。
- `advance_after_notice`：催告紀錄不得空白。
- `complete_move_out_certificate_external`（MIL-254）：業者記錄點交證明在系統外完成。與 `complete_move_out_inspection` 同一個轉移（`move_out` → `settling`），事件類型相同（`move_out_inspection_completed`），payload 只有固定的 `via: 'certificate_external'`。前提（租賃代管、包租與轉租案件，已記錄）由 `canAdvanceToSettling` 判斷，不在這個函式。
- `mandate_expired`：`validUntil` 是最後一天（含），以台灣日期判斷，隔天起才轉 `expired`。`validUntil` 是 `null` 時不會到期。
- `handover_effective`：租賃案件只在業務類型是 `managed`，且狀態是 `active`、`move_out`、`settling` 時轉 `closed`（ADR-0024 決議 3）。事件是 `handed_over`，未結原因填移交包 ID。委託管理案件只從 `active` 轉 `terminated`，不再通知屋主，因為屋主已在移交流程中。
- `renewal_effective`（#1557，ADR-0123）：續約的新約起租日到了，上一件案件從 `active` 直接轉 `closed`，其他狀態不接受。今天（台灣日期）早於 `effectiveDate` 時不接受。事件沿用 `closed`，內容是 `endSource: renewal` 與 `endedOn`。只由 `src/lib/case-store/renewal-settlement.ts` 送出，欠租與續約關係在那裡判斷。
- `release_master_lease`（MIL-257）：屋主記錄包租案件已結束。只有包租案件（`caseKind` 是 `master_lease`），狀態在 `active`、`move_out`、`settling` 時轉 `closed`。事件類型沿用 `closed`（資料庫的事件類型 CHECK 不動），payload 只有固定的 `via: 'owner_release'`，不沿用 `handed_over`（畫面標籤是「移交生效」）。沒有 outbox：包租案件的押金與結算不在平台內，無法判定有沒有未結事項。租期已過、沒有進行中的轉租等條件由資料函式 `masterLeaseReleasable` 判定（`src/lib/case-store/master-lease-release.ts`），不在這個函式。
- 委託管理案件的 `handover_effective`、`terminate_mandate`、`mandate_expired` 都產生 `close_mandatary_valid_period` 任務。`terminate_mandate` 與 `mandate_expired` 另外產生 `notify_mandator_handover`（P0-11 AC5）。
- `handover_effective` 只在台灣日期大於等於 `effectiveDate` 時接受。
- `contract_completed` 在委託管理案件產生 `link_managed_lease_cases` 任務（P0-11 AC3）。

## `decideCaseCreation(input, now)`

回傳 `{ ok: true, case, members, event }` 或 `{ ok: false, reasons }`。被擋下時回傳全部原因。新案件的 `stateVersion` 是 0，`currentContractId` 是 `null`。

| `input.type` | 用途 | 初始狀態 | 事件 |
|---|---|---|---|
| `new_lease` | 建約 wizard 第一步（ADR-0023 決議 1） | `draft` | `created` |
| `new_management` | 建立委託管理案件（ADR-0016 決議 9） | `draft` | `created` |

### `new_lease` 的檢查

- 輸入可傳 `caseKind`（`lease`、`master_lease`、`sublease`）。不傳時當租賃案件。
- 租賃案件：屋主組織只能建 `self_managed`，執業主體組織只能建 `managed`（`business_type_not_allowed`）。包租與轉租案件只有執業主體組織能建（`host_org_not_allowed`），包租與轉租案件沒有業務類型，`businessType` 必須是 `null`（`business_type_not_allowed`）。
- 轉租案件必須連到同組織、`active`、目前的合約已簽完、涵蓋這個租賃單位、租期還沒屆滿的包租案件（`no_valid_master_lease`，ADR-0030 決議 5，MIL-211）。到期用台北日期判定：小於或等於包租的 `lease_end` 仍有效，隔天起擋下，今天由傳入的 `now` 算出。包租沒有 `lease_end` 視為已到期（用 `masterLeaseExpired`，與送簽前檢查同一份規則）。
- 包租案件必須來自已接受的住宅包租申請：沒有來源申請擋下（`source_request_invalid`），申請讀不到委託人擋下（`request_principal_unavailable`）。出租人是申請的委託人（屋主）。
- 執業主體組織建代管、包租或轉租案件：對應業別必須是 `verified`（`practice_entity_not_verified`），且至少一位可簽章的專任管理人員（`no_signable_manager`）。業別對照在 `PRACTICE_CATEGORY_FOR_CASE_KIND`，由呼叫端查好狀態傳入。
- 代管案件必須連到 `active` 且涵蓋這個租賃單位的委託管理案件（`no_valid_mandate`，P0-09 AC3）。
- 成員：`lessor`、轉租案件的 `owner`（取自包租案件的出租人，呼叫端不能指定。包租案件沒有來源申請的舊資料，出租人是業者自己的人員，不是屋主，這時沒有 owner）、居間時的 `broker`。`lessee` 在送簽時才加，`practitioner` 由 wizard 指派，都不在建立時處理。出租人：租賃案件是建約的人，代管案件是屋主，包租案件是申請的委託人（屋主），轉租案件是包租業者（建約的人）。包租案件建案的業者人員不是成員，只記在 `created` 事件的行為者。

### `new_management` 的檢查

檢查 `mandator` 與 `mandatary` 非空且不相同，`validUntil` 是有效的 `YYYY-MM-DD` 或 `null`。主辦組織必須是執業主體組織（`host_org_not_allowed`），對應業別必須已驗證且有可簽章的專任管理人員（ADR-0030 決議 1）。屋主不上線時走代辦申請，主辦組織仍是業者（ADR-0029 決議 7，2026-11-30 修訂）。

## 移交包程式已刪除（MIL-255）

`src/lib/handover/`（移交包的狀態機、擋下條件、示範資料）與它的頁面、選單、動作 `handover.initiate` 已在 2026-11-30 刪除。ADR-0024 決議 1、2、4 到 9 不實作（MIL-246）。案件側保留：

1. 舊租賃案件轉 `closed`：`decideCaseTransition(..., { type: 'handover_effective', ... })`。入口是「結束此案件」（`case.release`，`src/lib/case-store/case-release.ts`）。
2. 舊委託管理案件轉 `terminated`：同一個輸入。
3. 後繼案件不再建立，`successor_lease` 的輸入型別、檢查與測試已在 MIL-235 刪除。要在系統內繼續時，從物件開新的租賃案件。

## 資料層：`src/lib/case-store/`（MIL-115）

本模組仍是純函式。帶 I/O 的部分在 `src/lib/case-store/`，表在 migration `0040_contracts_and_cases.sql`。

| 檔案 | 內容 |
|---|---|
| `dispatch.ts` | `dispatch(tx, caseId, input, options)`：呼叫 `decideCaseTransition`，同交易寫狀態與案件事件，以 `state_version` 樂觀鎖 |
| `commands.ts` | `createLeaseCase`、`attachContract`、`addCaseMember`：建案件、掛合約、加成員，各自寫事件與稽核。`replaceTenantMemberEmail` 更正同一位承租人的 email，`settleContractLessee` 在送簽時換承租人（#1268） |
| `case-lock.ts` | `lockCase`：鎖住案件列。上鎖順序固定是經手紀錄、合約、案件、稽核鏈，經手紀錄在授權時就鎖了（ADR-0122） |
| `current-contract.ts` | 同一件案件同時只有一份進行中的合約（#1276）：這份草稿能不能送簽、能不能從舊合約複製、刪掉目前的草稿後由哪一份接替。只讀 |
| `current-lessee.ts` | 合約上的乙方是案件現在的哪一位承租人（`findCurrentLessee`），與有效的承租人、共同承租人（`listActiveTenants`）。只讀 |
| `repository.ts` | 讀寫三張表的 SQL，`findOrCreateParty` |
| `contract-subscription.ts` | 案件訂閱合約的送簽、完成、拒簽、撤回。由 `contract-signing.ts` 的合約訂閱者呼叫 |
| `member-tx.ts` | `withCaseMemberTx`：成員寫入別的組織資料的唯一入口 |
| `handler-tx.ts` | `withCaseHandlerTx`：接手的組織寫入別的組織的案件的唯一入口（ADR-0122） |

### 規則

- 狀態轉移一律走 `dispatch()`，不直接 `UPDATE org.cases SET state`。
- 案件拒絕某個輸入時，`dispatch()` 不丟錯，寫 `input_rejected` 事件並回 `{ ok: false }`。合約的轉移照常提交（ADR-0016 決議 11）。
- `state_version` 衝突丟 `CaseVersionConflict`，呼叫端讓交易回滾，由 inbox 重試。
- 純函式回傳的 outbox 任務：`audit_unsettled_close` 由 `dispatch()` 寫成稽核事件。`close_mandatary_valid_period` 與 `notify_mandator_handover` 由 `dispatch()` 呼叫 `endMandate` 處理（MIL-212 資料段二）：關閉受託人在連結的租賃案件的成員有效期，站內通知屋主。委託到期由計時器 `mandate_expiry` 呼叫 `expireMandateCase`。`link_managed_lease_cases` 由 `dispatch()` 呼叫 `linkManagedLeaseCases` 處理（MIL-246）：同一家業者續約生效時，舊的代管租賃案件改連到新的委託管理案件，任務原樣留在回傳值。
- 成員讀取依關係過濾，矩陣是 `src/lib/pg/rls-cases.ts` 匯出的 `CASE_SCOPED_READS`，內容登記在 `src/lib/pg/rls-cases/<模組>.ts` 的 `caseScopedReads`。新增案件範圍表時必須在自己模組的檔加一列，並在 migration 補政策。登記步驟見 `rls-cases.ts` 的檔頭。

### 給 E 線與 B 線：用 `withCaseMemberTx` 寫入別的組織的資料

承租人確認點交、標示異議、報修，以及屋主確認點交，寫入的是別的組織的資料表。案件成員的入口只有 `withCaseMemberTx`：

```ts
// repository 方法收 CaseMemberTx，內部查詢一律用 tx.caseId 過濾，不接受呼叫端傳別的案件。
export async function reportRepair(tx: CaseMemberTx, input: RepairInput): Promise<string> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.repairs (id, org_id, case_id, reporter_party_id, body)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, tx.orgId, tx.caseId, input.reporterPartyId, input.body],
  );
  await appendAudit(tx, { action: 'repair.report', object: { type: 'case', id: tx.caseId } });
  return id;
}

// route：把 Forbidden 轉成與「案件不存在」相同的回應
try {
  const id = await withCaseMemberTx(rc, { caseId, action: 'repair.report' }, (tx) => reportRepair(tx, input));
  return jsonOk({ data: { id } }, { status: 201 });
} catch (error) {
  if (error instanceof Forbidden) return forbiddenResponse(error);
  throw error;
}
```

- `rc` 是 `requestContext()` 的結果，`org` 或 `party` 脈絡都可以。屋主以自己的組織身分操作時也走這裡。
- `action` 必須是動作表（`src/lib/access/actions.ts` 匯出的 `ACTIONS`）裡的動作。沒有就先在 `src/lib/access/actions/<模組>.ts` 加一列，步驟見 `src/lib/access/README.md`。
- `tx.grant.onBehalf` 為真時，稽核事件的 payload 必須帶它。
- 排程與系統工作的交易寫 `system: true`，寫入之前呼叫 `actForCurrentHandler`（`src/lib/case-store/acting-handler.ts`）。沒寫 `system` 時讀不到已換手的案件；沒呼叫時動作會記在前一手的稽核鏈（#1593，ADR-0122 決議 6）。
- 第 3 步之後，這個交易看得到整個組織的資料。callback 內不得直接寫 SQL，只呼叫收 `CaseMemberTx` 的 repository 方法。
- 新的案件範圍表必須在 `CASE_SCOPED_READS` 登記可讀的關係。

## 續約（#1473，規格 #1471）

屋主對生效中的租賃自管案件續約：開一件新的租賃自管案件與一份租賃契約草稿，新案件記下續約自哪一件案件。

- 入口：`POST /api/cases/[id]/renewal`（`src/app/api/cases/[id]/renewal/route.ts`），不讀請求內容。成功回 201 `{ data: { case_id, contract_id, source_case_id } }`。
- 核心：`createRenewalCaseDraft`（`src/lib/contracts/create-draft.ts`）呼叫 `createCaseDraftFromProperty` 的同一個核心，續約是它的另一種來源（`input.renewal`），不另寫建立路徑。草稿以新草稿為底，再帶入上一份契約（#1474，見下一條）。
- 續約的事實在 `src/lib/case-store/renewal.ts`：`lockRenewalSource` 寫入前鎖住來源案件（`FOR NO KEY UPDATE`），同一件來源案件的兩個請求同時到達時第二個排隊，之後回 `renewal_exists`。`renewalBlock` 判斷能不能續約：生效中而且目前的合約是已簽完的租賃契約（`case_not_in_force`），沒有進行中的續約案件，即狀態不是已放棄也不是已結案（`renewal_exists`）。租期是否屆滿不是條件，生效中的任何時點都得續約。`linkRenewal` 記關係、新舊案件各寫一筆案件事件（`renewal_started`、`renewed_from`）、稽核鏈記 `case.renew`。
- 別的組織的、不存在的、不是租賃自管的（代管、包租、轉租、委託）案件，與沒有權限的呼叫者，回應都與「案件不存在」相同。權限是讀得到來源案件（`case.read_summary`），加上和「從物件建立契約草稿」同一個動作（`contract.draft_send`，對象是來源案件的物件）。
- 物件已封存或沒有通過文件核對時，沿用建立案件既有的擋下與原因碼。被擋下時沒有任何寫入。來源案件與來源契約都不改寫。
- 帶入上一份契約（#1474，`src/lib/contracts/renewal-draft.ts`）：每個鍵取新草稿的值或上一份的值只寫在 `RENEWAL_KEY_SOURCE`（#1475），`RENEWAL_NOT_CARRIED_KEYS` 由它推出；只存在上一份契約、表上沒有的鍵照帶。新草稿多了沒分類的鍵時，`case-renewal-carry-over.route.test.ts` 失敗並寫出鍵名。承租人沿用複製草稿的規則（`fieldsForCopy`）。出租人、房子的標示、權利範圍、設備附件、分流條件、範本版本、審閱交付日不帶入，留新草稿的值；選用條款只帶入勾了哪幾條，條文取平台最新的。租期預設接在上一份之後（`renewalDefaultTerm`：整月數取相同月數，否則取相同天數；整月與末日照民法第 121 條第 2 項，8 月 31 日到隔年 2 月 28 日是 6 個月，新約是 3 月 1 日到 8 月 31 日）。起日的鎖看存檔當天，不看草稿的建立日：存檔當天（資料庫的現在，台灣日期）不晚於來源案件租期迄日時，起日固定為迄日的次日，存檔時 `PUT /api/contracts/[id]` 一律改回（`lockedRenewalStart`）；存檔當天已超過迄日時起日得改。請求帶的起日被改回時，存檔的回應 `start_date_reverted_to` 寫改回哪一天。登記標示（`premises`，#1481）由 `withPremisesMark` 在 `createCaseDraftFromProperty` 產生新草稿的那一步從物件帶入，列在不帶入的清單：續約草稿是物件現在的那一份，物件沒有登記標示時草稿沒有這個鍵，不取上一份契約的值。
- 送簽前檢查（#1475，`src/lib/contracts/send-check.ts`）：起日由 `renewalStartIssue` 判斷，用起日鎖的同一個 `renewalStartLocked` 與同一個「現在」（資料庫的現在換成台灣日期）。起日不晚於來源案件迄日回 `renewal_term_overlaps`；到期前送簽、起日晚於迄日的次日回 `renewal_term_gap`；到期後送簽、起日晚於送簽後的上限回 `renewal_start_too_late`。上限與「簽署中起租日已過只提醒」是使用者的定案（#1471 留言 8055585459），只寫在 `RENEWAL_START_RULES`。承租人的人數或身分和來源案件不同回 `renewal_lessee_changed`；來源案件的有效承租人不是剛好一位回 `renewal_source_lessee_unclear`（`renewalLesseeCheck`，只更正 Email 不算不同）。
- 承租人與更正 Email（#1475）：
  - 共同承租人在續約契約送簽時才帶入續約案件（`carryRenewalCoLessees`，在 `contract-subscription.ts` 的 `settleContractLessee` 之後），和承租人本人同一個時點，草稿階段承租人端看不到續約案件。帶入的是續約案件從來沒有過同一人成員列的那些（`pendingRenewalCoLessees`），屋主拿掉的不會再帶回來。
  - 更正紀錄怎麼走只寫在 `src/lib/case-store/corrections.ts`：`followCorrections`（照時間順序走，最後一次更正為準）與 `samePerson`（更正紀錄連得起來就是同一人）。續約草稿的乙方 Email（`withCorrectedTenantEmail`）把續約案件與來源案件的更正合在一條時間線上走；「承租人相同」的判斷用同一份紀錄。
  - 在來源案件更正承租人或共同承租人的 Email（`replaceTenantMemberEmail`）時，還沒結束（不是已放棄、已結案）的續約案件裡的同一位成員做同一個更正，事件與稽核照正式操作。反方向不帶：在續約案件更正時不改來源案件，舊約的成員由屋主在舊約那一件自己更正。
- 退租（#1475）：來源案件有草稿或簽署中的續約案件時，`startMoveOut` 先鎖來源案件再判斷，回 `renewal_in_progress`。
- 案件詳情（#1475，`src/lib/case-detail/renewal.ts`）：主辦組織讀得到 `renewal`（能不能續約與原因碼、快到期、進行中的續約案件、續約自哪一件、等起租或新租期中、舊約延續到哪一天、簽署中起租日已過）。
- 關係存在 `org.case_renewals`（migration 0480），不存在 `org.case_links`。這是「接續」，不是前提：`org.case_links` 的每一列都被當成前提，來源案件沒生效時後面的案件會被擋住（`registry.case_prerequisites`）。接續不參與這個判斷，來源案件結束後，續約案件照常進行。資料庫擋下跨組織（外鍵含 `org_id`）、指向自己、種類不符（兩邊都必須是租賃自管）、同一件來源案件同時兩件進行中的續約案件，寫入後不得修改。讀取政策：主辦組織與現任出租人。測試在 `src/lib/case-store/case-renewals-suite.ts`（PGlite 與真實 PostgreSQL 共用）。
- 新約起租日到了（#1557，ADR-0123，`src/lib/case-store/renewal-settlement.ts`）：`settleRenewal` 結束上一件案件並轉入押金，全部在同一個交易。兩個入口是每日排程（`src/lib/jobs/timers/renewal-settlement.ts`）與續約案件生效的當下（`activation.ts`）。條件不符時不寫案件與帳，回原因碼 `RenewalHold`；需要屋主核對的原因由每日排程發一則站內通知（`case.renewal_on_hold`），同一個原因只發一次。保守的條件：上一件還有欠款或預收租金、續約案件自己走不下去（已在退租中、結算中或已結案）時，都先不結束、押金不動，並通知原因；通知分成等條件好了會自動結束的，與屋主必須在上一件發起退租的。上一件在退租中（含雙方同意提前終止，#1786）不處理。「已有終止而案件還在生效中」的接點在 `src/lib/case-store/renewal-pending-termination.ts`，現在一律回沒有，#1603 併入時改它。簽完的交易在案件生效之前先呼叫 `lockSourceBeforeActivation`，和入帳確認照同一個上鎖順序。押金的分錄與 `org.deposit_transfers`（migration 0560）由 `src/lib/ledger/deposit-transfer.ts` 寫。測試在 `src/lib/case-store/renewal-settlement-suite.ts`（PGlite 與真實 PostgreSQL 共用）、`src/app/api/cases/case-renewal-settlement.route.test.ts`，與走正式入口的並行測試 `src/app/api/cases/case-renewal-settlement.pg.test.ts`（真實 PostgreSQL）。和並行的帳務修正怎麼並存，見 `src/lib/ledger/README.md` 的「續約的押金移轉：鎖與寫入的順序」。

## 承租人端（MIL-121）

承租人登入、我的案件、已簽 PDF 下載與承租人換 email，見 `src/lib/tenant/README.md`。成員異動的案件事件有下列幾種，payload 只放關係與 party 編號：

| 事件 | 何時寫 | 由誰寫 |
|---|---|---|
| `member_added` | 加入成員 | `addCaseMember` |
| `member_replaced` | 更正同一位承租人或共同承租人的 email | `replaceTenantMemberEmail` |
| `member_ended` | 合約被拒簽或撤回後換了承租人再送簽，前一位的成員列關閉（#1268） | `settleContractLessee` |

`member_replaced` 代表同一個人，`findCurrentLessee` 會沿著它找現在的人。換人不得寫成 `member_replaced`。

複製前一位承租人的合約時，新草稿的乙方姓名與 email 換成現在的承租人，並清掉前一位的聯絡資料。姓名取自案件的合約，不取帳號的顯示名稱。更正同一位承租人的 Email 不算換人，聯絡資料保留（讀取、存檔、送簽、複製、續約都一樣）；草稿存檔時 Email 換成另一個才逐項和存著的比對（`src/lib/lease-party-contact/README.md`）。做法在 `src/lib/contracts/tenant-email.ts` 的 `fieldsForCopy`，規則見 ADR-0023 的 2026-12-22 修訂。

## 從物件建立案件的入口（MIL-209）

- 純函式在 `creation.ts`：`availableCaseKinds`（這個物件能建哪些案件，用 `decideCaseCreation` 逐種試算，規則只有一份）、`businessTypeForNewCase`、`practiceFactsFor`。
- 帶 I/O 的部分在 `src/lib/case-store/property-entry.ts`：載入事實（只看目前組織自己的節點與案件）、`createCaseFromProperty`、`contractTypeForNewCase`（由案件種類決定合約類型，集中在一處）。
- 入口：`POST /api/contracts` 帶 `case_kind`、`GET /api/properties/[id]` 的 `available_case_kinds`、`GET /api/cases?property_id=`。委託管理案件不綁單一物件，不在這條路。

## 這個階段不做

代管與轉租案件的建立檢查接線（MIL-116）、退租與結案的操作入口（E 線）。委託管理案件的建立、`onBehalf` 事實載入、`close_mandatary_valid_period` 的處理與到期計時器已在 MIL-212 完成。

四個純函式模組（`cases`、`access`、`registry-rules`、`labels`）各自定義型別，併 main 後再開一張小票抽共用型別，由本模組當來源。
