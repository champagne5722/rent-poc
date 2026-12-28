# 票 #1142 盤點 A 組（12 頁）：刪頁前會消失的業務規則與缺 API 的動作

> **歷史資料（2026-12-28 標記）**：這是 2026-12-25 的舊頁盤點，內容反映當時的規劃與程式。現行的決定看 `docs/adr/` 與 `GLOSSARY.md`。文中若寫承租人登入或承租人端，那是舊做法：承租人不登入的決定見 ADR-0100，改用免登入連結已定、還沒做（#1588、#1630）。以下原文保留。

盤點範圍：repo 的 `src/`、`e2e/`、`scripts/`、`docs/manual/`、`.github/`。只讀，未改任何檔。
路徑一律相對於 repo 根目錄。行號是 2026-12-25 讀到的版本。

## 0 結論

1. 沒找到「畫面做得到、但沒有 API 可以做到」的動作。12 頁的元件沒有 `'use server'`（`src/` 全域 grep 無檔案），`src/components/` 沒有 `withTx(`、`inOrgTx(`、`.query(`、`@/lib/pg` 資料庫匯入（只有 `shortUlid` 匯入）。每個寫入動作都打 `src/app/api/**/route.ts`（對照表在第 3 節）。
2. 只有一個頁面檔直接開資料庫交易：`src/app/owner/(overview)/page.tsx:30-35`（`withTx` 加兩次 `authorize`）。載入函式 `loadAssetOverviewSource` 在 `src/lib/asset-overview/load.ts:118`，會保留；page.tsx 裡的「交易加兩個授權」組合會隨頁消失，而且資產總覽沒有對應的 GET API。
3. 「只有畫面有、伺服器不檢查」的規則：確認 1 條（有疑慮、風險低），另有 2 條不確定，見第 2 節 F1 到 F3。其餘畫面驗證在伺服器都有同一條（附錄 A）。
4. 「畫面自己算、`src/lib/` 沒有同等函式」共 16 處（第 2 節 G1 到 G16）。這些是刪頁後新畫面要自己重寫的判斷：什麼狀態顯示哪個動作、金額加總、可見性。伺服器端大多另有檢查，但新畫面拿不到可呼叫的函式。
5. 刪頁會連帶弄壞保留程式的有 4 處 lib 反向匯入元件檔（第 4 節 X1 到 X4），以及大量通知連結、導向、選單、E2E、示範站驗收腳本（第 4 節）。
6. 不確定處與未讀範圍見第 6 節。大量純排版元件只用 Grep 看規則寫法，沒有讀全文。

## 1 摘要表

欄位定義：
- 只有畫面有：伺服器不檢查（含存檔時不檢查）的規則條數。
- 畫面自己算：G 類處數（畫面裡比對狀態字串、加總、可見性組合，`src/lib/` 沒有同等函式）。
- 沒有 API 的動作：畫面做得到但沒有 API 的動作個數。
- 要搬的讀取：邏輯寫在 page.tsx 或元件、刪頁就消失的讀取處數。
- 連到這頁的保留程式：第 4 節列出的保留程式（不含頁面自己的元件與檔案）處數，是列出的行數合計，會有重複計入同一個檔的不同行。

| 頁 | 只有畫面有 | 畫面自己算 | 沒有 API 的動作 | 要搬的讀取 | 連到這頁的保留程式 |
| -- | -- | -- | -- | -- | -- |
| `/`（我的待辦） | 0 | 0 | 0 | 0（載入函式保留，但沒有 GET API） | 7 |
| `/cases/[id]` | 0 | 11（G1 到 G9、G14、G16） | 0 | 0（載入函式保留；`GET /api/cases/[id]` 回的是另一種形狀） | 約 30 |
| `/owner`（資產總覽） | 0 | 0 | 0 | 1（page.tsx 的交易加授權） | 約 16 |
| `/owner/cases/[id]` | 1（F1）加 2 條不確定（F2、F3） | 5（G10 到 G13、G15 的一部分） | 0 | 0 | 約 14 |
| `/contracts/[id]` | 0 | 2（G8 的 paper-signing 視圖、page.tsx 的 notice 對照 G17） | 0 | 0 | 約 40 |
| `/contracts/[id]/attachments/[annex]` | 0 | 0 | 0 | 0 | 約 10 |
| `/contracts/[id]/edit` | 0 | 0 | 0 | 0 | 約 14 |
| `/properties` | 0 | 1（G14 的列表部分） | 0 | 0 | 約 30 |
| `/properties/[id]` | 0 | 3（G14、G18、G19） | 0 | 0 | 約 30 |
| `/properties/new` | 0 | 0 | 0 | 0 | 約 10 |
| `/registrations/[id]` | 0 | 1（G18 的導向規則） | 0 | 0 | 約 8 |
| `/notifications` | 0 | 0 | 0 | 0 | 約 6 |

注：`/cases/[id]` 與 `/owner/cases/[id]` 共用大量元件，G 類項目只算在主要出現的那一頁。「約」代表我用 Grep 計到的行數，沒有逐筆去重。

## 2 要修的清單

### 2.1 只有畫面有（伺服器不檢查）

#### F1 委託人「電子通知」必選，存檔時只有畫面要求（有疑慮，風險低）
- 規則（白話）：委託管理案件，委託人填聯絡資料時，兩項電子通知的選擇（email、平台）必須都選了才能存檔。
- 畫面：`src/components/mandator-contact/MandatorContactPanel.tsx:65-67`（`applicable && !notice` 就顯示錯誤、不送出）。
- API：`PUT /api/cases/[id]/mandator-contact`，`src/app/api/cases/[id]/mandator-contact/route.ts:52-59`。沒帶 `electronicNotice` 時 `notice` 是 null，聯絡資料照寫，不回錯誤。
- 確認過程：讀了 route.ts 的 47-59 行與標頭註解（16-20 行）；`src/lib/mandator-notice-choice.ts:79-91` 只在「有帶」時檢查格式。
- 補強：送簽前伺服器會擋。`src/lib/management-notice-fields.ts:126` 與 `src/lib/contract-draft/spec.ts:160` 以 `mandatorNoticeState(f) === 'pending'` 把缺項列入送簽阻擋。所以資料不會被送出，但「存檔當下」只有畫面要求。

#### F2 修繕「完成日不能早於報修日」的畫面檢查與 transition API 的關係（不確定）
- 畫面：`src/components/repairs/form-state.ts:213`。伺服器：`src/lib/repairs/repository.ts:703`（回 `completed_before_reported`，`route-support.ts:165-166`）。兩邊都有，列在附錄 A。這裡列入「不確定」的原因：`/api/owner/cases/[id]/repairs/[repairId]/transition`（屋主處理）的 route 是否走同一個 `repository.ts:703`，我只讀了 route 清單，沒讀 route 內容。

#### F3 謄本檔案類型與欄位長度（不確定）
- 畫面：`src/components/ownership/TranscriptFields.tsx:59-60`（副檔名限 PDF、PNG、JPG，大小 `TRANSCRIPT_MAX_BYTES`），`:101`、`:129`（`CLAIMED_OWNER_MAX`、`TRUST_FIELD_MAX`）。`src/components/OwnershipPanel.tsx:311-326`、`:352-354` 同樣的規則。
- 這些上限常數從 lib 匯入（`@/lib/ownership/...`），伺服器是否用同一組常數與是否看檔頭，我沒有打開 `POST /api/properties/[id]/ownership` 與 `/api/mandate-requests/[id]/transcript` 的 route 與 lib 確認。刪頁前需要補查。

### 2.2 畫面自己算，`src/lib/` 沒有同等函式

每條寫：檔與行號、規則白話、伺服器對應處（若有）。

| 編號 | 位置 | 白話 | 伺服器端 |
| -- | -- | -- | -- |
| G1 | `src/components/case-detail/ledger/CaseLedger.tsx:80-83` | 未收合計 = 沒有取消的應收期別的 `outstanding` 加總；逾期期數 = `overdue` 為真的期別數。 | `src/lib` 只有 `src/lib/owner-report/rent.ts:46`（屋主報表用的逾期加總，用途不同）。GET `/api/cases/[id]/ledger` 回的是每期資料，不含合計。 |
| G2 | `src/components/case-detail/handover/CaseMoveOutCancel.tsx:20-23`（`canCancelMoveOut`） | 案件在 `move_out`，且退租點交紀錄不存在、是草稿或待承租人確認，才顯示「取消退租」。 | `src/lib/inspection-records/move-out.ts:134`（`inspection_submitted`），`src/app/api/cases/[id]/move-out/cancel/route.ts:14-16`。伺服器有檢查，但沒有可給新畫面呼叫的函式。 |
| G3 | `src/components/inspection/certificate-view.ts:12`（`ISSUE_CASE_STATES`）與 `:83-137`（`certificateViewOf`） | 點交證明：什麼狀態（未產出、已產出、簽署中、已完成、已失效）出現哪些按鈕、哪些停用與原因；案件須在 `active` 或 `move_out` 才能產出與送簽；內容雜湊不符時停用送簽與下載。 | 授權規則在 `src/lib/access/actions/inspection-certificate.ts:23-30`（`states: ['active','move_out']`）。內容完整性（`contentIntact`）由伺服器算。按鈕可用性的判斷只在這個檔。 |
| G4 | `src/components/inspection/move-out-view.ts:15-45` | `hasCertificate`／`awaitsCertificate`（呼叫 `src/lib/tenancy-records/settling` 的 `moveOutAwaitsCertificate`，規則在 lib）；`deemState` 依 `demand.canDeemCompleted` 與是否有催告、期限是否到期決定停用原因文字。 | 判斷核心在 lib 與伺服器旗標；這個檔只組文字。`isCancelBlocked`（:31-32）與伺服器 `move-out.ts:134` 對應。 |
| G5 | `src/components/case-detail/CaseBrokering.tsx:127-128,146` | 經紀人案件：可編輯 = `canEdit && t.draft`；說明書已簽署中或已完成（`signing`、`completed`）就不顯示「換一份」。 | `src/app/api/cases/[id]/brokering/[leaseCaseId]/disclosure/route.ts:29,50`（`wrong_state` 409）。 |
| G6 | `src/components/case-detail/handover/HandoverNotes.tsx:189` | 補充紀錄入口只在紀錄狀態是 `pending_lessee_confirmation` 或 `confirmed` 時出現。 | `src/lib/inspection-records/repository.ts:845`（`checkCanSupplement` 只擋 `record_is_draft`）。`deemed_completed` 狀態時畫面不給、伺服器是否擋，不確定（沒有讀 845 行之後的內容）。 |
| G7 | `src/components/case-detail/handover/CaseHandover.tsx:116,120,143,145` | `record.state==='confirmed' && hasCertificate` 才顯示證明區；`caseState==='active' && kinds.length>0 && canWrite` 才顯示「發起退租」；草稿且 `canWrite` 才顯示編輯表單。 | 發起退租：`src/app/api/cases/[id]/move-out/route.ts:28`（`move_out.start` 授權）。其餘為顯示條件。 |
| G8 | `src/components/contract-doc/paper-signing-view.ts:15-26,93-95` | 紙本簽署每個席位狀態可做的動作：待確認可重發或作廢；無連結、已過期只能重發；已確認、已否認不能動；階段不是 `awaiting_scan`、`awaiting_confirmation` 時唯讀。 | `src/app/api/contracts/[id]/paper-signing/seats/[signerId]/link/route.ts:16`（`seat_already_answered` 409）。作廢 route 的狀態檢查沒有讀。 |
| G9 | `src/components/case-detail/CaseDetailNext.tsx:178-215` 與 `src/components/case-detail/case-panes.tsx:20` | 只有 `scope === 'host'` 才顯示文件操作、轉租同意交付、通知出租人、經紀、終止委託、放棄案件、主要動作與所有頁籤內容。 | 各動作 API 各自授權：放棄 `abandon/route.ts:64`（`case.abandon`）、終止 `terminate/route.ts`、經紀 `disclosure/route.ts:25`（`mandate.broker_lease`）。畫面不顯示是提早隱藏。 |
| G10 | `src/components/CaseDetail.tsx:81,82,179,191,196,333-339,395` | 屋主與業者共用案件頁：`canEdit = !readOnly && isHost && canManageMembers`；`showLedger = isHost \|\| readOnly`；`showSettlement`；`readOnly && management` 才顯示委託人聯絡資料；`isHost && sublease` 才顯示通知出租人；點交、退租、修繕的 `canWrite = !readOnly && isHost`。 | 載入旗標 `canManageMembers` 來自 `src/lib/case-detail-load.ts` 與 `GET /api/cases/[id]`（`route.ts:47`）。其餘為顯示組合。 |
| G11 | `src/components/sublease-notice/owner-notice-view.ts:33-44`（`ownerNoticeView`） | 通知屋主區塊：`hidden`、`recorded`、`notified`、`no_owner`、`queued`、`overdue`、`pending` 的判斷；`overdue = today > dueOn`；`canResend = canSend && ownerCanReceiveEmail`；`canRecord = canRecord && 還沒有外部記錄`。 | 新版案件詳情用 `src/lib/case-detail/lessor-notice.ts:36`（同一條 overdue 規則在 lib），舊的屋主頁仍用這個檔，兩份規則重複。補寄 route 另有授權與限流（`sublease-owner-notice/route.ts`）。 |
| G12 | `src/components/mandate-end/CaseReleasePanel.tsx:66-74` | 結束案件按鈕：屋主可按；包租時要 `blocked === null`；其他看 `canRelease`；`term_not_ended`、`sublease_in_progress` 對應說明文字。 | `src/app/api/cases/[id]/release/route.ts:30-31,37-38,48-50`（`master_lease_term_not_ended`、`sublease_in_progress`）。 |
| G13 | `src/components/settlement/CaseSettlementPanel.tsx`、`src/components/case-detail/settlement/CaseSettlement.tsx:82-95` | 結算區：`canClose`、`canCancelPeriods` 加終止日才顯示；沒有權限時依案件狀態（`settling`、`closed`）選說明文字。 | `src/app/api/cases/[id]/settlement/route.ts:155`（GET 回 meta）。`cancelPeriodsTerminationDate`（`settlement/cancel-periods.ts:12-15`）要求 `canCancelPeriods === true` 且有終止日，這個組合只在畫面檔。 |
| G14 | `src/components/asset-list/AssetListNext.tsx:61,69-70`、`src/components/asset-detail/AssetDetailNext.tsx:62,127-128,184`、`ListingSection.tsx:85`、`HostedListings.tsx:18` | 列表：待轉租篩選選項只在有資料時出現；未成立的登錄申請沒有詳情連結。詳情：新增分租按鈕要 `canManage && !archived`；動產件數排除服務類；刊登需要經紀人選擇要 `canPublish && publish 動作 && brokers`；只顯示 `published` 的託管刊登。 | `POST /api/properties/[id]/sublet-units` 與 `DELETE /api/properties/[id]` 各自授權（route 清單，內容未讀）。`listingActions`、`publishBlockedReason` 在 `src/lib/listings/display`（lib，會保留）。 |
| G15 | `src/components/case-detail/handover/move-out-start.ts:39,41-56` | 發起退租表單：只有包租案件問「是否屋主提前終止」；提前終止必填終止日、原因（1 到上限字）；屋主提前終止必填知悉日且不得晚於今天。 | `src/lib/inspection-records/move-out.ts:90-95`（`out_of_term`、`terminated_by_required`、`known_on_required`、`known_on_in_future`）。畫面驗證在元件檔。 |
| G16 | `src/components/case-detail/settlement/settlement-close.ts:27-34` | 結案表單：押金餘額不是 0 時必填未結原因，最多 `UNSETTLED_REASON_MAX` 字（要不要填由 `meta.unsettledReasonRequired` 決定）。 | `src/app/api/cases/[id]/settlement/route.ts`（`unsettled_reason_required`，`CaseSettlement.tsx:335` 對應）。畫面規則在元件檔。 |
| G17 | `src/app/contracts/[id]/(detail)/page.tsx:12,46` | `?notice=` 只認 `copied`、`voided`、`sent`、`sent_paper` 四個值，對應四句固定文字。 | 沒有伺服器對應，純顯示。 |
| G18 | `src/app/properties/[id]/(detail)/page.tsx:57-61`、`src/app/registrations/[id]/page.tsx:29-30`、`src/app/cases/[id]/(detail)/page.tsx:24-43`、`src/app/contracts/[id]/edit/page.tsx:16,27`、`src/app/contracts/[id]/attachments/[annex]/page.tsx:18-28` | 頁面層的導向規則：資產詳情找不到時，若這筆是登錄申請就導到 `/registrations/[id]`，反向亦然；非 ULID 的編號未登入導登入、已登入回 404；草稿續編頁沒寫入權限導回文件頁；附件頁只認 `condition`、`repair`。 | 載入函式回 `not_found`／`property`／`registration` 種類（`src/lib/registration-detail-load.ts`、`src/lib/property-detail-load.ts`），導向決定寫在 page.tsx，會隨頁消失。 |
| G19 | `src/app/properties/[id]/(detail)/page.tsx:29-33` | `?tab=cases` 才開案件分頁；`?create=<種類>` 開建立對話框；`?request=<ID>` 只在「來源申請類」種類且是 ULID 時才帶入。 | `isNewCaseKind`、`isRequestSourcedKind` 在 `src/lib/property-case-entry.ts`（lib，會保留）；組合規則（何時帶 `requestId`）在 page.tsx。 |

### 2.3 沒有 API 的動作與需要搬的讀取

- 沒有 API 的動作：0 個（見結論 1）。
- page.tsx 直接開交易：只有 `src/app/owner/(overview)/page.tsx:30-35`。讀取內容：組織身分是否有 `property.read`、`case.list`（兩次 `authorize`），然後 `loadAssetOverviewSource(tx, new Date())`（`src/lib/asset-overview/load.ts:118`，讀物件群組與登錄申請，lib 內，保留）。要搬的是「交易加兩次授權」這段組合；新畫面若走 server component 要重寫，若走 API 則要新增 GET。目前沒有資產總覽的 GET API（`src/app/api` 清單無）。
- 只有讀取、沒有對應 GET API 的頁（頁面在 server component 直接載入，載入函式在 lib，標「載入函式保留」）：

| 頁 | 載入函式（位置） | 標記 | 備註 |
| -- | -- | -- | -- |
| `/` | `loadMyTodo`，`src/lib/my-todo/load.ts:173` | 載入函式保留 | 沒有 `/api/my-todo`。排序與分組在 `src/lib/my-todo/sort`（lib）。 |
| `/cases/[id]` | `loadCaseDetailNext`，`src/lib/case-detail/server.ts:15` | 載入函式保留 | `GET /api/cases/[id]`（`route.ts:19`）回案件、成員、合約、事件、文件，不含 `nextStep`、`deadlines`、`documentActions`、`mainAction`、`coOwnerConsent`、`consentDelivery`、`lessorNotice`、`brokering`、`mandateEnd`、`abandon`。這些區塊的資料只有 server component 載入函式能取得。 |
| `/owner` | `loadAssetOverviewSource`，`src/lib/asset-overview/load.ts:118` | 載入函式保留；交易組合要搬 | 同上。 |
| `/owner/cases/[id]` | `loadCaseDetail`，`src/lib/case-detail-load.ts:86` | 載入函式保留 | `GET /api/cases/[id]` 與它同源（`publicCaseDetail`，`route.ts:34`）。 |
| `/contracts/[id]` | `loadContractDoc`，`src/lib/contract-doc/load.ts:50` | 載入函式保留 | `GET /api/contracts/[id]`（`route.ts:42`）存在；回傳是否等於文件頁的視圖，我沒有讀，不確定。 |
| `/contracts/[id]/attachments/[annex]` | `loadContractAnnex`，`src/lib/contract-annex/load.ts:18` | 載入函式保留 | 寫入走 `PUT /api/contracts/[id]`（`ContractAnnexNext.tsx:36`）。沒有專用的讀取 API。 |
| `/contracts/[id]/edit` | `loadDraftEdit`，`src/lib/contract-draft/load.ts:72` | 載入函式保留 | 讀回走 `GET /api/contracts/[id]`、`GET .../send-check`、`GET .../practitioners`。 |
| `/properties` | `loadAssetList`，`src/lib/asset-list/live-load.ts:214`；`loadPropertyList`，`src/lib/property-list-load.ts:22`；`loadCanRegisterProperty`，`src/lib/property-register-load.ts:32` | 載入函式保留 | `GET /api/properties?group=object` 與 `GET /api/registrations` 存在，回傳形狀與列表視圖是否一致，沒有讀，不確定。 |
| `/properties/[id]` | `loadAssetDetail`，`src/lib/asset-detail/load.ts:215`；`loadPropertyDetail`，`src/lib/property-detail-load.ts:65` | 載入函式保留 | `GET /api/properties/[id]` 存在（`route.ts:20`）。 |
| `/properties/new` | `loadPropertyRegisterAccess`，`src/lib/property-register-load.ts:13` | 載入函式保留 | 只檢查 `property.manage`。提交走 `POST /api/properties`（`src/lib/properties/register-submit`）。 |
| `/registrations/[id]` | `loadRegistrationDetail`，`src/lib/registration-detail-load.ts:27` | 載入函式保留 | `GET /api/registrations/[id]` 存在。 |
| `/notifications` | `loadNotificationList`，`src/lib/notifications/load.ts:17` | 載入函式保留 | `GET /api/notifications` 存在。 |

- `src/app` 的 page.tsx 只匯入 `@/lib/pg/ulid` 的 `isUlid`（純函式）：`cases/[id]/(detail)/page.tsx:7`、`contracts/[id]/(detail)/page.tsx:7`、`attachments/[annex]/page.tsx:6`、`edit/page.tsx:5`、`properties/[id]/(detail)/page.tsx:7`。

## 3 每頁的動作與 API 對照

寫法：動作 → 方法與網址 → 元件位置。網址中的 `[id]` 等於路由參數。

### 3.1 `/`（我的待辦）
- 點一列（案件類）→ 換頁到 `/cases/{caseId}#{錨點}`（`src/components/my-todo/MyTodo.tsx:68`）。其他類開右側摘要，不呼叫 API。
- 篩選、分組、顯示欄位 → 純前端，顯示設定存 `localStorage`（`src/components/list-workspace/ListWorkspace.tsx:74,109`）。
- 沒有寫入動作。

### 3.2 `/cases/[id]`
| 動作 | API | 元件 |
| -- | -- | -- |
| 放棄案件 | `POST /api/cases/[id]/abandon` | `case-abandon/case-abandon-api.ts:20`、`CaseAbandon.tsx:115` |
| 指派經紀人 | `PUT /api/cases/[id]/brokering/[leaseCaseId]/broker` | `case-detail/brokering-api.ts:23` |
| 上傳不動產說明書 | `POST /api/cases/[id]/brokering/[leaseCaseId]/disclosure` | `brokering-api.ts:51` |
| 共有人同意：讀清單 | `GET /api/contracts/[id]/co-owner-consents` | `co-owner-consent-api.ts:15` |
| 讀所有權部名單 | `GET /api/properties/[id]/ownership-roster` | `co-owner-consent-api.ts:28` |
| 告知表態 | `POST /api/contracts/[id]/co-owner-consents/notice` | `co-owner-consent-api.ts:40` |
| 上傳同意書 | `POST /api/contracts/[id]/co-owner-consents` | `co-owner-consent-api.ts:55` |
| 撤下同意書 | `POST /api/contracts/[id]/co-owner-consents/[consentId]/withdraw` | `co-owner-consent-api.ts:70` |
| 轉租同意重寄 | `POST /api/cases/[id]/sublease-consent-delivery` | `consent-delivery-api.ts:38` |
| 取得轉租同意連結 | `POST /api/cases/[id]/sublease-consent-delivery/link` | `consent-delivery-api.ts:21` |
| 附件二、不動產說明書送簽 | `POST /api/cases/[id]/documents/{sublease-consent,property-disclosure}/send` | `case-documents-api.ts:15` |
| 下載已簽附件 | `GET /api/cases/[id]/documents/[documentId]/file` | `case-documents-api.ts:34`、`CaseDocumentActions.tsx:255` |
| 撤回送簽（附件） | `POST /api/cases/[id]/documents/[documentId]/void` | `case-documents-api.ts:49` |
| 合約送簽、複製、撤回 | `POST /api/contracts/[id]/send`、`/copy`、`/void` | `contract-doc/doc-actions-api.ts:46,28,13` |
| 加入共同承租人 | `POST /api/cases/[id]/members` | `members-api.ts:11` |
| 更正承租人 Email | `PATCH /api/cases/[id]/members/[memberId]` | `members-api.ts:30` |
| 通知出租人重寄 | `POST /api/cases/[id]/sublease-owner-notice` | `sublease-notice/sublease-notice-api.ts:37` |
| 記錄書面通知 | `POST /api/cases/[id]/sublease-owner-notice/record` | `sublease-notice-api.ts:55` |
| 下載書面通知憑證 | `GET /api/cases/[id]/sublease-owner-notice/evidence` | `CaseLessorNotice.tsx:362`（連結） |
| 終止委託 | `POST /api/cases/[id]/terminate` | `mandate-end/mandate-end-api.ts:35` |
| 結束案件 | `POST /api/cases/[id]/release` | `mandate-end-api.ts:38` |
| 帳務：讀取 | `GET /api/cases/[id]/ledger`、`GET /api/payment-accounts` | `ledger/ledger-api.ts:45` |
| 登錄收租 | `POST /api/cases/[id]/receipts` | `ledger-api.ts:81` |
| 點交：列表、建立、儲存草稿、送出 | `GET/POST /api/cases/[id]/inspections`、`PATCH .../[inspectionId]`、`POST .../submit` | `inspection/inspection-api.ts:36,38,86,89` |
| 點交照片上傳、刪除 | `POST .../photos`、`DELETE .../photos/[photoId]` | `inspection-api.ts:104,108` |
| 補充紀錄 | `POST .../supplements` | `inspection-api.ts:118` |
| 現場確認 | `POST .../on-site-confirm` | `inspection-api.ts:93` |
| 記催告、視為完成 | `POST .../demand-notices`、`.../deem-complete` | `inspection-api.ts:70,78` |
| 發起、取消退租 | `POST /api/cases/[id]/move-out`、`.../move-out/cancel` | `inspection-api.ts:58,66` |
| 點交證明：產出、檢查、送簽、作廢、候選人、簽署進度、連結 | `/api/cases/[id]/inspections/[inspectionId]/certificates` 下的 `POST`、`/check`、`/send`、`/void`、`GET /practitioner-options`、`/signing`、`/sign-link`、`/pdf`、`/signed-pdf` | `inspection/certificate-api.ts:66-105` |
| 證明在系統外完成 | `GET/POST .../external-completion`、`GET .../external-completion/scan` | `inspection/external-completion-api.ts:28,45` |
| 修繕：列表、登錄、更新、狀態轉換、照片、備註 | `GET/POST /api/cases/[id]/repairs`、`PATCH .../[repairId]`、`POST .../transition`、`.../photos`、`.../notes` | `repairs/repair-api.ts:42-87` |
| 已轉知屋主 | `POST /api/cases/[id]/repair-forwards` | `repair-api.ts:92` |
| 修繕紀錄匯出下載、寄送 | `GET`、`POST /api/cases/[id]/repairs/export` | `repair-api.ts:108,126` |
| 結算：讀取、結案 | `GET`、`POST /api/cases/[id]/settlement` | `settlement/settlement-api.ts:38,65` |
| 取消終止日後應收期別 | `POST /api/cases/[id]/ledger/cancel-periods` | `case-detail/settlement/cancel-periods-api.ts:13` |
| 頁籤切換 | 無（寫 URL 的 `tab`） | `CaseDetailTabs.tsx:30-34` |
| 建立案件對話框（資產頁用） | `GET /api/properties?group=object`、`GET /api/mandate-requests`、`GET /api/properties/[id]`、建立 `POST /api/contracts`（`src/lib/case-create/submit.ts:36`） | `case-create/use-create-case-data.ts:27,52,73` |

沒有 API 的動作：無。

### 3.3 `/owner`
- 點一列 → 換頁 `/properties/{id}`（`src/lib/asset-overview/load.ts:40`）。沒有寫入動作。

### 3.4 `/owner/cases/[id]`
共用 3.2 的許多 API，另有（舊版元件）：
| 動作 | API | 元件 |
| -- | -- | -- |
| 加入共同承租人、更正 Email | `POST /api/cases/[id]/members`、`PATCH .../members/[memberId]` | `CaseDetail.tsx:123,146` |
| 讀帳務、收款帳戶 | `GET /api/cases/[id]/ledger`、`GET /api/payment-accounts` | `CaseLedgerPanel.tsx:48,62` |
| 設社會住宅 | `PUT /api/cases/[id]/social-housing` | `CaseLedgerPanel.tsx:116` |
| 新增、刪除匯款人識別 | `POST /api/cases/[id]/remitter-ids`、`DELETE .../remitter-ids/[remitterId]` | `CaseLedgerPanel.tsx:216,234` |
| 設預設收款帳戶 | `PUT /api/cases/[id]/default-accounts` | `CaseLedgerPanel.tsx:338` |
| 登錄收租 | `POST /api/cases/[id]/receipts` | `CaseReceiptsPanel.tsx:189` |
| 委託人填聯絡資料 | `GET`、`PUT /api/cases/[id]/mandator-contact` | `mandator-contact/mandator-contact-api.ts:16` |
| 屋主處理修繕 | `POST /api/owner/cases/[id]/repairs/[repairId]/transition` | `repairs/repair-api.ts:77` |
| 指派執業人員 | `PUT /api/contracts/[id]/practitioners`（`PractitionerAssignmentPanel.tsx`，只用 Grep 看，未確認呼叫位置） | 不確定 |
| 簽署連結 | `SignLinkControl.tsx`，用 `src/lib/contract-doc/sign-actions.ts`（`GET /api/contracts/[id]/sign-link`） | 讀了部分 |
其餘（點交、修繕、結算、終止、結束、通知出租人）同 3.2，由 `inspection/*`、`repairs/*`、`settlement/CaseSettlementPanel.tsx`、`sublease-notice/*`、`mandate-end/*` 的 API 模組呼叫。

沒有 API 的動作：無。

### 3.5 `/contracts/[id]`
| 動作 | API | 元件 |
| -- | -- | -- |
| 送簽（線上、紙本） | `POST /api/contracts/[id]/send` | `doc-actions-api.ts:46` |
| 複製為新草稿 | `POST /api/contracts/[id]/copy` | `doc-actions-api.ts:28` |
| 撤回（附原因） | `POST /api/contracts/[id]/void` | `doc-actions-api.ts:13` |
| 補抓簽署服務商文件 | `POST /api/contracts/[id]/files` | `doc-actions-api.ts:75` |
| 預覽、下載已簽 PDF、簽署紀錄 | `GET /api/contracts/[id]/pdf`、`/signed-pdf`、`/audit-trail` | `doc-actions-api.ts:94,136`、`ContractDocNext.tsx:62-66` |
| 重寄簽署通知、取得簽署連結 | `POST /api/contracts/[id]/resend`、`GET /api/contracts/[id]/sign-link` | `SignActions.tsx:46,60`（經 `src/lib/contract-doc/sign-actions.ts:43`） |
| 紙本簽署：讀狀態、上傳掃描檔、重發連結、作廢連結 | `GET`、`POST /api/contracts/[id]/paper-signing`；`POST .../paper-signing/seats/[signerId]/link`；`POST .../paper-signing/confirmations/[confirmationId]/revoke` | `paper-signing-api.ts:46,57,69,74` |
沒有 API 的動作：無。

### 3.6 `/contracts/[id]/attachments/[annex]`
| 動作 | API | 元件 |
| -- | -- | -- |
| 儲存附件一、附件三內容 | `PUT /api/contracts/[id]`（body `fields.conditionAnnex` 或 `fields.repairAnnex`） | `ContractAnnexNext.tsx:36` |
沒有 API 的動作：無。

### 3.7 `/contracts/[id]/edit`
| 動作 | API | 元件 |
| -- | -- | -- |
| 自動存欄位 | `PUT /api/contracts/[id]`（`{fields}`） | `draft-api.ts:35` |
| 存簽名框 | `PUT /api/contracts/[id]`（`{signature_fields}`） | `draft-api.ts:48` |
| 存簽署方式 | `PUT /api/contracts/[id]`（`{signing_method}`） | `draft-api.ts:60` |
| 存委託範圍 | `PUT /api/contracts/[id]/mandate-items` | `draft-api.ts:72` |
| 記錄審閱期交付日 | `POST /api/contracts/[id]/review-delivery` | `draft-api.ts:85` |
| 存檔後讀回 | `GET /api/contracts/[id]` | `draft-api.ts:121` |
| 送簽前檢查 | `GET /api/contracts/[id]/send-check?method=` | `draft-api.ts:137` |
| 指派執業人員、讀候選 | `PUT`、`GET /api/contracts/[id]/practitioners` | `draft-api.ts:151,162` |
| 請委託人處理 | `POST /api/contracts/[id]/mandator-reminder` | `draft-api.ts:185` |
| 設備附件讀取 | `GET /api/contracts/[id]/equipment` | `DraftFields.tsx:231` |
| 預覽 PDF（簽名框定位） | `GET /api/contracts/[id]/pdf?v=` | `SignatureArea.tsx:107` |
| 送簽（完成後） | `POST /api/contracts/[id]/send`（經 `SendButton`） | `doc-actions-api.ts:46` |
沒有 API 的動作：無。

### 3.8 `/properties`
| 動作 | API | 元件 |
| -- | -- | -- |
| 新增物件 | 連到 `/properties/new` | `AssetListNext.tsx:153` |
| 發起流動（建立案件） | `GET /api/properties/[id]`、`GET /api/properties?group=object`、`GET /api/mandate-requests`、`POST /api/contracts`、`POST /api/cases`（`src/lib/case-create/submit.ts`，建立入口細節沒有逐行讀） | `case-create/use-create-case-data.ts:27,52,73` |
| 登錄申請列表的「新增」 | 連到 `/properties/new` | `RegistrationList.tsx`、`RegistrationsPage.tsx` |
沒有 API 的動作：無。

### 3.9 `/properties/[id]`
| 動作 | API | 元件 |
| -- | -- | -- |
| 讀出租履歷 | `GET /api/properties/[id]/case-history` | `CaseHistorySection.tsx:73` |
| 新增分租單位 | `POST /api/properties/[id]/sublet-units`（`src/lib/asset-detail/sublet-submit.ts:33`） | `AddSubletUnitDialog.tsx` |
| 封存資產 | `DELETE /api/properties/[id]`（`ArchiveAssetButton.tsx`，細節只用 Grep 看，不確定呼叫位置） | 讀了部分 |
| 刊登：建立、更新 | `POST /api/properties/[id]/listing`、`PUT /api/listings/[id]` | `ListingForm.tsx:79`（經 `src/lib/listings/display`） |
| 刊登：上架、下架 | `POST /api/listings/[id]/publish`、`POST /api/listings/[id]/unlist` | `ListingSection.tsx`（經 `lib/listings/display` 的 `publishListingRequest`、`unlistListingRequest`） |
| 刊登照片：上傳、刪除、設封面 | `POST /api/listings/[id]/photos`、`DELETE .../photos/[photoId]`、`POST .../photos/[photoId]/cover` | `ListingPhotos.tsx`（經 `src/lib/listings/photo-request`） |
| 建立案件對話框 | 同 3.8 | `case-create/*` |
| 讀所有權名單 | 載入時由伺服器載入，無額外呼叫 | `OwnershipRosterSection.tsx` |
沒有 API 的動作：無。

### 3.10 `/properties/new`
| 動作 | API | 元件 |
| -- | -- | -- |
| 讀縣市、鄉鎮、段小段 | `GET /api/registry/areas`、`GET /api/registry/sections?city=&town=` | `AnchorFields.tsx:25,67` |
| 送出登錄 | `POST /api/properties`（`src/lib/properties/register-submit`，`PropertyNewPage.tsx:13`） | `PropertyNewPage.tsx:38-41` |
沒有 API 的動作：無。

### 3.11 `/registrations/[id]`
| 動作 | API | 元件 |
| -- | -- | -- |
| 收回申請 | `POST /api/registrations/[id]/withdraw`（`src/lib/properties/registration-display` 的 `requestWithdraw`） | `registration/WithdrawRegistrationButton.tsx` |
| 修改物件資料 | `PUT /api/properties/[id]` | `PropertyEditorModal.tsx:52` |
| 建號：提交、重新設定 | `POST /api/properties/[id]/anchor-key`、`/anchor-key/transcript` | `property/AnchorPanel.tsx:70`、`AnchorRekeyStatus.tsx`（用 `fetcher`，讀了部分） |
| 所有權謄本：讀、上傳、共有人同意 | `GET`、`POST /api/properties/[id]/ownership`、`POST .../ownership/consent` | `OwnershipPanel.tsx:180,189,257` |
沒有 API 的動作：無。

### 3.12 `/notifications`
| 動作 | API | 元件 |
| -- | -- | -- |
| 標單筆已讀 | `POST /api/notifications/[id]/read` | `NotificationList.tsx:120` |
| 全部標已讀 | `POST /api/notifications/read-all` | `NotificationList.tsx:54` |
| 篩選未讀 | 純前端（`NotificationList.tsx:32-33`） | 同上 |
沒有 API 的動作：無。

## 4 每頁的失效清單（刪頁會一起失效的東西）

### 4.0 共用與反向相依（先看）

| 編號 | 位置 | 內容 |
| -- | -- | -- |
| X1 | `src/lib/case-detail/handover-photos.ts:1` | 匯入 `@/components/inspection/photo-check`（`checkPhotoFile`）。lib 反向依賴 A 組元件檔。 |
| X2 | `src/lib/case-detail/handover-external.ts:1` | 型別匯入 `@/components/inspection/external-completion-api`。 |
| X3 | `src/lib/case-detail/repairs-load.ts:1` | 型別匯入 `@/components/repairs/repair-api`。 |
| X4 | `src/lib/design-system/prototype-case-detail.ts:3` | 匯入 `@/components/contract-doc/SendActions`（`SEND_TEXT`）。原型頁（保留）依賴它。 |
| X5 | `src/components/tenant/TenantRepairReportForm.tsx:7`、`tenant/tenant-repair-form.ts:5` | 承租人頁（保留）匯入 `repairs/form-state`、`inspection/photo-check`。 |
| X6 | `src/components/case-list/CaseListPage.tsx:3` | 案件列表（保留）匯入 `case-create/CaseCreateFormDialog`。 |
| X7 | `src/components/asset-detail/ListingPhotos.tsx:13` | 用 `inspection/photo-check`（同屬 A 組）。 |
| X8 | `src/lib/ui-structure/route-registry.mjs:32,34-37,44,48-51,97,99` 與 `page-subjects.mjs:47-52,59,63-66,87-89,114` | 路由登記表列了這些頁與它們的主元件；刪頁後登記與依它檢查的測試要同步改（是否有測試會因此失敗，沒有執行確認）。 |
| X9 | `scripts/ci/plan.mjs:79,81` | UI 元件目錄清單含 `asset-list`、`asset-overview`、`list-workspace`、`my-todo`、`workspace`、`case-list` 等。刪目錄會影響 CI 計畫；沒有執行確認。 |
| X10 | `.github/workflows/listing-photos.yml:25`、`map-shots.yml:33` | 路徑觸發 `src/app/properties/**`。`scripts/ci/workflows-listing-photos.test.mjs:50-62`、`workflows-map-shots.test.mjs:144` 列了 `asset-detail` 元件檔與 `src/app/properties/**`。 |

### 4.1 `/`
- 登入後落地：`src/app/login/page.tsx:33`（`redirect(list ? landingPath(...) : '/')`）。
- 選單：`src/lib/nav/workbench.ts:7`、`src/lib/nav.ts:256`（`pathname === '/'` 對應 `workbench`）、`src/lib/design-system/official-sidebar.ts:39`（`home.href: '/'`）。
- E2E：`e2e/baseline/baseline.baseline.ts:86`、`e2e/baseline/mil-185.baseline.ts:107`、`e2e/setup/auth.setup.ts:10`（`AFTER_LOGIN_PATHS`）。
- 其他保留程式引用元件：`src/components/case-detail/CaseDetailNext.tsx:7`（匯入 `my-todo/DeadlineBasis`）；`scripts/ci/plan.mjs:81`（`UI_EXCEPT` 列 `my-todo/DeadlineBasis.tsx`、`MyTodoPeek.tsx`）。
- 通知信與簡訊範本：沒查到連到 `/` 的。
- docs/manual：`getting-started/navigation.md` 等提到「我的待辦」，行號未逐筆列（見 4.13）。

### 4.2 `/cases/[id]`
src 內（保留程式）：
- 案件列表：`src/components/case-list/CaseListPage.tsx:18`（`hrefOf`）。
- 申請：`src/components/mandate-requests/DraftContractEntry.tsx:62`、`RequestUnitsSection.tsx:60`。
- 資產頁：`src/components/asset-detail/AssetDetailNext.tsx:219`、`CaseHistorySection.tsx:44`、`src/components/asset-list/WholeCases.tsx:15`（這幾個也在 A 組內）。
- 結算：`src/components/settlement/CaseSettlementPanel.tsx:225`、`case-detail/settlement/CaseSettlement.tsx:192`。
- 契約文件：`contract-doc/ContractDocNext.tsx:134,257`、`contract-annex/ContractAnnexNext.tsx:96`、`contract-draft/ContractDraftForm.tsx:513`。
- 登入導向：`src/app/cases/[id]/(detail)/page.tsx:30,40`。
- 通知連結（`linkPath`，會寫進站內通知）：`src/lib/case-ledger/social-housing.ts:89`、`src/lib/inspection-records/move-out.ts:115`、`src/lib/inspection-records/repository.ts:669`、`src/lib/jobs/timers/inspection-reminders.ts:67,81`、`src/lib/jobs/timers/master-lease-expiry.ts:111`、`src/lib/jobs/timers/sublease-owner-notice-reminders.ts:86`、`src/lib/ledger/confirm-receipt.ts:276`、`src/lib/repairs/repository.ts:856`、`src/lib/sublease-owner-notice/queue.ts:129`。
- 簽署服務商的簽署後返回網址：`src/lib/case-documents/signing-actions.ts:57`、`src/app/api/cases/[id]/inspections/[inspectionId]/certificates/[certId]/sign-link/route.ts:21`。
- 其他：`src/lib/contract-doc/send-plan.ts:128`（送簽阻擋原因的連結）、`src/lib/owner-case-operate-link.ts:17`（屋主端「到案件頁操作」連結）、`src/lib/case-create/businesses.ts:130`（連到資產頁，不是案件頁）。
- 待辦：`src/components/my-todo/MyTodo.tsx:68`。
- 選單：`src/lib/nav.ts:260`（`CONTRACTS_ROOT_HREF` 對應 `cases`）。
- 簡訊與 email 範本：`src/lib/inspection-records/repository.ts:480` 的連結是 `/tenant/cases/{id}`（承租人頁，非本頁）。沒查到範本直接連 `/cases/`。
- API 回應的 `redirectTo`、`href`：沒有指到 `/cases/` 的。
- E2E：`e2e/baseline/mil-184-audit.baseline.ts:47`、`mil-185.baseline.ts:141`、`pages.ts:66`、`flows/five-businesses.e2e.ts:106,179,190`、`flows/usability.e2e.ts:178-232`（多筆，含 `:181,184,191,232`）、`walkthrough/five-businesses.walk.ts:153`、`walkthrough/self-rental.walk.ts:703`、`setup/auth.setup.ts:10`（`/cases`）。
- 示範站驗收：`scripts/ci/demo-acceptance-lifecycle.mjs:97`、`demo-acceptance-mandate.mjs:86`（及對應 `.test.mjs`）、`demo-acceptance-links.test.mjs:37,41`、`scripts/ci/demo-walkthrough-core.mjs:30-36`（列了資產與案件畫面的截圖 id，不是網址）。
- 路由登記：`src/lib/ui-structure/route-registry.mjs:32`。

### 4.3 `/owner`
- 登入落地：`src/lib/orgs/onboarding-rules.ts:75,82`、`src/lib/orgs/onboarding.ts:72`、`src/app/api/auth/identity/route.ts:13`、`verify/route.ts:19`、`onboarding/response.ts:9`（回 `redirectTo: landing`，`landing` 可為 `/owner`）。
- 選單：`src/lib/nav/shared.ts:40`、`src/lib/nav/owner-overview.ts:8-9`、`src/lib/nav.ts:148,165-172`、`src/components/OwnerShell.tsx:6,27`、`src/app/owner/not-found.tsx:4,11`。
- 其他頁連到：`src/components/contract-doc/ContractDocMember.tsx:32`、`src/components/mandate-requests/OwnerRequestFlow.tsx:437`（經 `ownerCaseHref`）。
- E2E：`e2e/baseline/mil-185.baseline.ts:143`、`pages.ts:70`、`flows/usability.e2e.ts:216`、`setup/auth.setup.ts:13`。
- 路由登記：`route-registry.mjs:97`、`page-subjects.mjs:87`。

### 4.4 `/owner/cases/[id]`
- 組網址函式：`src/lib/owner-overview-messages.ts:52`（`ownerCaseHref`），被 `src/lib/owner-overview.ts:342,411` 與 `src/components/mandate-requests/OwnerRequestFlow.tsx:437` 使用。
- 通知連結：`src/lib/repairs/notify-owner-suite.ts:61`（`/owner/cases/{id}?repair={紀錄}`，屋主報修通知）。
- 契約文件頁：`src/components/contract-doc/ContractDocMember.tsx:33`。
- 說明文字：`src/components/mandator-contact/MandatorContactPanel.tsx:25`（註解）、`src/lib/nav.ts:164-165`、`src/lib/nav/cases.ts:9`、`src/lib/owner-case-operate-link.ts:2`。
- E2E：`e2e/baseline/mil-184-audit.baseline.ts:48`、`mil-185.baseline.ts:142`、`pages.ts:71`、`flows/five-businesses.e2e.ts:181`、`walkthrough/five-businesses.walk.ts:353`。
- 示範站驗收：`scripts/ci/demo-acceptance-mandate.mjs:134`、`demo-acceptance-mandate.test.mjs:90`。
- 路由登記：`route-registry.mjs:99`、`page-subjects.mjs:89,114`（註明「屋主舊的案件頁，退場後移除」#1426）。
- `src/app/owner/cases/[id]/not-found.tsx:10`（同資料夾，隨頁）。

### 4.5 `/contracts/[id]`
- 組網址：`src/lib/contract-doc/send-plan.ts:96`；`src/lib/contract-detail.ts:282`；`src/lib/inquiries/display.ts:145`（`draftPageHref`）；`src/lib/case-create/submit.ts:36`（建立完導向合約文件頁）；`src/lib/property-case-entry.ts:16`（`/contracts/new` 轉址入口）。
- 其他頁連到：`src/components/CaseDetail.tsx:289,404`、`src/components/InquiryDetail.tsx:81`、`src/components/case-detail/CaseDetailNext.tsx:81,105`。
- 簽署返回網址：`src/app/api/contracts/[id]/sign-link/route.ts:17`。
- 文件頁內部導向：`DocActionButtons.tsx:46,101`、`SendActions.tsx:116`、`ContractDraftForm.tsx:478,505`。
- 通知連結：`e2e` 測試用 `/contracts/1`（`src/lib/notifications/notifications.pglite.test.ts:133`），正式通知碼沒查到連 `/contracts/`。
- E2E：`e2e/baseline/baseline.baseline.ts:549,570`、`pages.ts:33,42,51,60,85`、`flows/usability.e2e.ts:198,204`、`visual/baseline.e2e.ts:89`、`walkthrough/draft-ui.ts:299`、`self-rental.walk.ts:561,601,618,676,701`、`five-businesses.walk.ts:211`、`target-demo.ts:89`。
- 示範站驗收：`scripts/ci/demo-acceptance.mjs:178`（`a[href^="/contracts/"]`）。
- 路由登記：`route-registry.mjs:34`、`page-subjects.mjs:49`。

### 4.6 `/contracts/[id]/attachments/[annex]`
- 送簽阻擋原因的連結：`src/lib/contract-doc/send-plan.ts:110`。
- 文件頁連到：`src/components/contract-doc/ContractDocNext.tsx:230`。
- 附件頁互連：`ContractAnnexNext.tsx:86-87`（同頁內）。
- E2E：`e2e/flows/usability.e2e.ts:199-202`。
- 路由登記：`route-registry.mjs:35`、`page-subjects.mjs:50`。
- `src/lib/contract-doc/view.ts:55`（註解說明附件連到這個路徑）。

### 4.7 `/contracts/[id]/edit`
- 送簽前缺項的「繼續編輯」連結：`src/lib/contract-draft/send-blockers.ts:167`（`/contracts/{id}/edit` 加 `#欄位錨點`）。
- 文件頁「編輯」按鈕：`src/components/contract-doc/ContractDocNext.tsx:60`。
- 站內導向：`src/app/contracts/[id]/edit/page.tsx:16,27`（導回文件頁）。
- E2E：`e2e/flows/usability.e2e.ts:206,208`、`e2e/setup/auth.setup.ts:13`（`/contracts/warmup/edit`）、`e2e/walkthrough/draft-ui.ts:39`。
- 示範站驗收腳本：`scripts/ci/walkthrough-fields.mjs:2`（欄位錨點規則與 `src/lib/contract-draft/spec.ts` 的 `anchorId` 對齊；引用 spec，不是頁面）。
- 路由登記：`route-registry.mjs:36`、`page-subjects.mjs:51`。

### 4.8 `/properties`
- 選單：`src/lib/nav/properties.ts:5,7`、`src/lib/nav.ts:125`（`CREATE_CONTRACT_HREF`）。
- 組網址：`src/lib/owner-overview-messages.ts:43`、`src/lib/properties/registration-display.ts:23`（`REGISTRATIONS_TAB_HREF`）、`src/lib/property-case-entry.ts:18`、`src/lib/case-create/submit.ts:40`。
- 其他頁連到：`src/components/InquiryList.tsx:68`、`src/components/mandate-requests/OwnerRequestFlow.tsx:537`、`src/components/PropertyNewPage.tsx:46,67`、`RegistrationsPage.tsx:28`（A 組內）。
- E2E：`e2e/baseline/pages.ts:63`、`flows/mandate-request.e2e.ts:272`、`flows/usability.e2e.ts:210,214`、`visual/baseline.e2e.ts:95`、`walkthrough/five-businesses.walk.ts:178,539,623`、`self-rental.walk.ts:337`、`e2e/setup/auth.setup.ts:10`。
- 示範站驗收：`scripts/ci/demo-acceptance.mjs:148,164`（`collectDetailLinks(..., '/properties', ...)`）、`demo-acceptance-links.test.mjs:41-56`。
- CI 路徑觸發：同 X10。
- 路由登記：`route-registry.mjs:48`、`page-subjects.mjs:63`。

### 4.9 `/properties/[id]`
- 通知連結：`src/lib/listings/repository.ts:118`、`src/lib/ownership/desk.ts:308`、`src/lib/ownership/rekey.ts:263`。
- 組網址：`src/lib/asset-overview/load.ts:40`、`src/lib/contract-doc/send-plan.ts:131`、`src/lib/case-create/businesses.ts:130`（`?tab=cases`）、`src/lib/properties/registration-display.ts:21`（`propertyHref`，被 `registrations/[id]/page.tsx:30`、`property/AnchorPanel.tsx:85` 使用）。
- 其他頁連到：`src/components/CaseDetail.tsx:410`、`src/components/InquiryDetail.tsx:113`、`InquiryList.tsx:25`、`src/components/asset-list/AssetListNext.tsx:70`。
- E2E：`e2e/baseline/pages.ts:64`、`flows/five-businesses.e2e.ts:480`、`flows/listing-photos.e2e.ts:262`、`flows/ownership-review.e2e.ts:33`、`flows/usability.e2e.ts:212,213`、`map-shots/listing-photos.shot.ts:122`、`walkthrough/five-businesses.walk.ts:187,604`、`self-rental.walk.ts:440-441`。
- 示範站驗收：`scripts/ci/demo-acceptance.mjs:148,164`、`demo-acceptance-links.test.mjs`。
- 路由登記：`route-registry.mjs:49`、`page-subjects.mjs:64`。

### 4.10 `/properties/new`
- 連結：`src/lib/properties/registration-display.ts:40`（`REGISTER_PROPERTY_HREF`）、`src/components/asset-list/AssetListNext.tsx:153,158`、`src/components/RegistrationList.tsx`／`RegistrationsPage.tsx:8`。
- 原型：`src/lib/design-system/prototype-pending.ts:10`、`prototype-property-new.ts:17,193`（原型頁自己的網址，用 `prototypeHref('/properties/new')`，指向的是原型路徑，不是正式頁）；`src/app/settings/design-system/prototypes/properties/new/page.tsx:8,12`（註解「對應正式頁 /properties/new」）。
- E2E：`e2e/flows/usability.e2e.ts:217`。
- 路由登記：`route-registry.mjs:50`、`page-subjects.mjs:65`。

### 4.11 `/registrations/[id]`
- 組網址：`src/lib/properties/registration-display.ts:19`（`registrationHref`），被 `src/app/properties/[id]/(detail)/page.tsx:60`、`src/components/RegistrationList.tsx:51,65` 使用；`src/components/mandate-requests/OwnerRequestFlow.tsx:152`（`/registrations/{propertyId}`）。
- 選單高亮：`src/lib/nav.ts:128,258`（`/registrations` 對應 `properties`）。
- E2E：沒查到直接連 `/registrations/` 的 E2E 行。
- 路由登記：`route-registry.mjs:51`、`page-subjects.mjs:66`。

### 4.12 `/notifications`
- 選單：`src/lib/nav/notifications.ts:7,10`；`src/lib/nav.ts:215`（`TOP_KEYS`）。
- 外殼：`src/components/shell/shell-data.ts:112`（呼叫 `GET /api/notifications/unread-count`，API 保留）。
- E2E：`e2e/flows/design-system-reui.e2e.ts:1370`、`flows/mandate-request-decision.e2e.ts:61,118,146,173,212`、`flows/mandate-request.e2e.ts:41,144,168`、`flows/notification-read.e2e.ts:21`、`e2e/baseline/pages.ts:68`、`flows/usability.e2e.ts:224`、`e2e/setup/auth.setup.ts:13`。
- 路由登記：`route-registry.mjs:44`、`page-subjects.mjs:59`。

### 4.13 docs/manual（所有頁共用）
`docs/manual` 有 54 個檔提到上述網址，共 268 處（Grep 計數）。每個檔的處數：`reference/troubleshooting.md` 31、`getting-started/navigation.md` 13、`nodes/notifications.md` 14、`roles/owner.md` 12、`reference/notifications.md` 10、`reference/status.md` 9、`modules/notifications.md` 8，其餘 47 個檔各 1 到 6 處。我沒有逐行列出；刪頁後手冊要改的是這些檔。
手冊的圖與截圖若來自這些頁，另需檢查（沒有查）。

### 4.14 E2E 基準檔
`e2e/flows/usability-baseline.json` 有 16 處是這幾頁的頁名（新版案件詳情、新版文件頁、新版草稿續編、新版資產列表等）。刪頁後 `npm run e2e -- e2e/flows/usability.e2e.ts` 會對不存在的頁失敗，基準檔要同步。

## 5 附錄 A：伺服器也有的規則（畫面只是提早提示）

格式：畫面（檔:行）→ 伺服器（檔:行）。

1. 放棄案件：已簽完的契約要勾選雙方同意終止並填原因：`CaseAbandon.tsx:29-38` → `src/lib/case-store/case-abandon.ts:25-27`、`src/app/api/cases/[id]/abandon/route.ts:17,35-36,71`。
2. 放棄案件：還有文件在簽時不能放棄：`CaseAbandon.tsx:126` → `case-abandon.ts:25`、`route.ts:33-34`。
3. 不動產說明書只收 PDF、10 MB：`brokering-api.ts:10,36-43` → `disclosure/route.ts:13,21,33`。
4. 說明書簽署中或完成不能換檔：`CaseBrokering.tsx:128,146` → `disclosure/route.ts:50`。
5. 發起退租（提前終止）的終止日、原因、屋主提前終止、知悉日：`move-out-start.ts:41-56` → `src/lib/inspection-records/move-out.ts:90-95`、`route-support.ts:137-144`。
6. 取消退租不能在退租點交已確認或視為完成時：`CaseMoveOutCancel.tsx:20-23`、`move-out-view.ts:31-32` → `move-out.ts:134`、`route-support.ts:135-136`。
7. 點交證明只能在 `active`、`move_out` 產出與送簽：`certificate-view.ts:12,84` → `src/lib/access/actions/inspection-certificate.ts:26`。
8. 點交度數：非負、不超過上限、最多 3 位小數：`inspection/form-state.ts:61-69` → `src/lib/inspection-records/content.ts:59-63`。
9. 點交日期要是存在的日期：`form-state.ts:76` → `content.ts:79`。
10. 送出點交必填日期、電表、瓦斯、每列狀態：`form-state.ts:101-110` → `content.ts:163`（`missingForSubmit`）、`repository.ts:505`。
11. 補充說明長度、照片張數：`HandoverNotes.tsx:77,97` → `content.ts:14,203`、`repository.ts:649`、`route-support.ts:219,243`。
12. 點交照片 JPEG、PNG，10 MB，每筆 40 張：`photo-check.ts:4-12`、`HandoverDraftPhotos.tsx:52` → `src/lib/file-store/photo-upload.ts:17-28,52`、`content.ts:9`、`repository.ts:567`。
13. 催告日不得晚於今天、期限須在今天之後與催告日之後：`demand-form.ts:45-52` → `content.ts:233`、`move-out.ts:178-179`。
14. 修繕：日期、字數、期限不得早於催告日、迄日不得早於起日：`repairs/form-state.ts:27-33,150-163` → `src/lib/repairs/content.ts:262-265`。
15. 修繕完成日不得早於報修日：`repairs/form-state.ts:213` → `src/lib/repairs/repository.ts:703`、`route-support.ts:165-166`。
16. 修繕費用必填、整數：`form-state.ts:197-204` → `src/lib/repairs/content.ts`（`cost_required` 由 `decideRepairTransition` 回報，`content.test.ts:172`）。
17. 系統外結算日不得晚於今天、備註必填、證明檔類型大小：`settlement-form.ts:51-63` → `src/app/api/cases/[id]/settlement/route.ts:32-38`（`settled_on_in_future`）。
18. 記錄書面通知：通知日不得晚於今天、憑證只收 PDF 10 MB：`notice-record-form.ts:52-64` → `src/app/api/cases/[id]/sublease-owner-notice/record/route.ts:28-31,42-43,77-82`。
19. 證明在系統外完成：完成日不得晚於今天、掃描檔 PDF 10 MB：`external-completion-form.ts:50-62` → `src/lib/inspection-external-completion/route-support.ts:42`、`.../external-completion/route.ts:83-88`。
20. 紙本簽署上傳：簽署日不得晚於今天、三項聲明全勾、PDF 與大小：`paper-signing-view.ts:107-118` → `src/app/api/contracts/[id]/paper-signing/route.ts:63-66,94-108`。
21. 紙本簽署：已確認或已否認的席位不能重發：`paper-signing-view.ts:15-26` → `.../seats/[signerId]/link/route.ts:16`。
22. 設備附件數量 1 到 9999 的整數：`DraftFields.tsx:279,358` → `src/lib/equipment.ts:62,78`。
23. 刊登：標題 60 字、說明 2000 字、租金 1 到 1000 萬、押金不為負、屋齡 0 到 200、法定用途 40 字：`ListingForm.tsx:99-127` → `src/lib/listings/input.ts:55-70`（另有畫面沒有的「押金不得超過兩個月租金」`:62` 與禁用詞 `:74`）。
24. 建號格式與座標成對：`AnchorFields.tsx:132-145,180-190` → `src/lib/properties/anchor.ts:20-36,55-57`。
25. 終止委託原因 1 到 200 字：`CaseMandateEnd.tsx:25-27` 用 `parseTerminateReason`（`src/lib/mandate-terminate-rules`，lib 與伺服器共用，同一份）。
26. 撤回合約附原因：`DocActionButtons.tsx:10,147` 用 `parseVoidReason`（`src/lib/contracts/void-reason`，lib 共用）。
27. 轉租同意交付：同一位收件人 24 小時內最多重寄 3 次：畫面只寫文字（`CaseConsentDelivery.tsx:39`），伺服器在 `sublease-consent-delivery/route.ts:15`（429）。
28. 共有人同意區：送簽之後不能告知、上傳、撤下（`view.draft && evaluated`）：`CaseCoOwnerConsent.tsx:212` → 由 `GET`、`POST /api/contracts/[id]/co-owner-consents` 授權（`co-owner-consent-api.ts:15-70` 打的 route；route 內的狀態檢查未讀，標記為不確定）。
29. 刊登照片 JPEG、PNG、10 MB、張數上限：`ListingPhotos.tsx:34-44`（`MAX_PHOTOS_PER_LISTING`、`checkPhotoFile`）→ `POST /api/listings/[id]/photos`（route 內容未讀，不確定）。

## 6 查證狀態

### 6.1 讀了全文
- 12 個 page.tsx。
- `src/components/my-todo/MyTodo.tsx`、`DeadlineBasis.tsx`、`MyTodoPeek.tsx`。
- `src/components/list-workspace/ListWorkspace.tsx`、`DateRangeEditor.tsx`。
- `src/components/case-detail/`：`CaseDetailNext.tsx`、`case-panes.tsx`、`CaseDetailTabs.tsx`、`CaseMainActions.tsx`、`CaseAbandon.tsx`、`CaseBrokering.tsx`、`brokering-api.ts`、`CaseCoOwnerConsent.tsx`、`co-owner-consent-api.ts`、`CaseConsentDelivery.tsx`、`consent-delivery-api.ts`、`consent-link-flow.ts`、`CaseDocumentActions.tsx`、`case-documents-api.ts`、`CaseLessorNotice.tsx`、`members-api.ts`、`correct-email-flow.ts`、`roster-reread.ts`、`handover/move-out-start.ts`、`settlement/cancel-periods.ts`、`settlement/settlement-close.ts`、`settlement/cancel-periods-api.ts`、`ledger/ledger-api.ts`。
- `src/components/case-abandon/case-abandon-api.ts`、`mandate-end/mandate-end-api.ts`。
- `src/components/inspection/`：`form-state.ts`、`certificate-view.ts`、`photo-check.ts`、`move-out-view.ts`、`inspection-api.ts`、`certificate-api.ts`、`demand-form.ts`、`confirmation-status.ts`、`confirm-outcome.ts`、`external-completion-form.ts`。
- `src/components/repairs/form-state.ts`、`repair-api.ts`、`photo-upload.ts`。
- `src/components/settlement/settlement-form.ts`、`settlement-api.ts`。
- `src/components/sublease-notice/notice-record-form.ts`、`owner-notice-view.ts`。
- `src/components/contract-doc/doc-actions-api.ts`、`paper-signing-view.ts`、`paper-signing-api.ts`。
- `src/components/contract-annex/ContractAnnexNext.tsx`。
- `src/components/contract-draft/draft-api.ts`、`draft-saver.ts`、`practitioner-assigner.ts`。
- `src/components/asset-overview/AssetOverviewNext.tsx`、`src/components/asset-list/AssetListNext.tsx`。

### 6.2 讀了部分（行段或 Grep 命中段）
- `case-detail/CaseMandateEnd.tsx`（1-80 行）、`CaseMembers.tsx`、`CorrectEmailDialog.tsx`、`UploadDisclosureForm.tsx`、`section-parts.tsx`（只 Grep 條件式）。
- `case-detail/ledger/CaseLedger.tsx`（1-130 行）、`ledger/ReceiptDialog.tsx`（Grep）。
- `case-detail/handover/*.tsx`（`CaseHandover`、`CaseMoveOutCancel`、`CaseMoveOutStart`、`HandoverCertificate`、`HandoverComparison`、`HandoverDraft`、`HandoverDraftPhotos`、`HandoverExternal`、`HandoverNotes`、`HandoverPractitioner`、`HandoverRecord`：Grep 條件式與規則寫法）。
- `case-detail/repairs/*.tsx`、`case-detail/settlement/CaseSettlement.tsx`、`CaseCancelPeriods.tsx`（Grep）。
- `contract-doc/ContractDocNext.tsx`、`ContractDocMember.tsx`、`DocActionButtons.tsx`、`SendActions.tsx`、`SignActions.tsx`、`PaperSigning.tsx`、`usePaperSigning.ts`、`LegalReviewNotice.tsx`（Grep）。
- `contract-draft/ContractDraftForm.tsx`、`DraftFields.tsx`（Grep 加 100-170、615-703 行）、`SignatureArea.tsx`、`PractitionerArea.tsx`、`LeaveNotice.tsx`（Grep 或未讀）。
- `contract-annex/ConditionAnnexForm.tsx`、`RepairAnnexForm.tsx`（Grep）。
- `asset-detail/*`（`ListingForm.tsx` 18-93 行讀了；其餘 Grep）、`asset-list/AssetListPeek.tsx`、`WholeCases.tsx`（Grep）、`case-create/*`（Grep）。
- `src/components/CaseDetail.tsx`、`CaseLedgerPanel.tsx`、`CaseReceiptsPanel.tsx`、`PractitionerAssignmentPanel.tsx`、`SignLinkControl.tsx`、`NotificationList.tsx`、`RegistrationList.tsx`、`RegistrationsPage.tsx`、`RegistrationDetail.tsx`、`PropertyNewPage.tsx`、`PropertyBasicFields.tsx`、`AnchorFields.tsx`、`PropertyEditorModal.tsx`、`OwnershipPanel.tsx`（Grep 規則與呼叫寫法）。
- `inspection/*.tsx`（`CaseInspectionPanel`、`CaseMoveOutPanel`、`CertificateSendPanel`、`DemandNoticeForm`（160-208 行讀了）、`InspectionDraftForm` 等：Grep）。
- `mandate-end/CaseReleasePanel.tsx`、`MandateTerminatePanel.tsx`、`mandator-contact/MandatorContactPanel.tsx`（56-91 行讀了）、`mandator-contact-api.ts`（Grep）。
- `repairs/*.tsx`（舊版元件，Grep）、`settlement/CaseSettlementPanel.tsx`、`sublease-notice/NoticeRecordAction.tsx`、`SubleaseOwnerNoticePanel.tsx`、`sublease-notice-api.ts`（Grep 與 Grep 命中段）。
- `property/AnchorPanel.tsx`、`AnchorRekeyStatus.tsx`、`registration/WithdrawRegistrationButton.tsx`、`ownership/TranscriptFields.tsx`、`ownership/trust.ts`（Grep）。

### 6.3 未讀（只在 `page-components.md` 清單內，沒有個別打開）
- `src/components/workspace/WorkspaceFrame.tsx`、`FlatSections.tsx`、`NextStepLine.tsx`、`RecordPager.tsx`、`danger-trigger.ts`、`src/components/field-error.ts`、`case-documents/document-labels.ts`、`StatusTag.tsx`、`asset-detail/shared.tsx`、`asset-detail/listing-error.ts`、`asset-detail/OwnershipRosterSection.tsx` 之外的純排版元件、`asset-detail/LocationPicker.tsx`（只看 Grep 命中）。
- `src/components/inspection/` 的 `InspectionPhotoGrid.tsx`、`InspectionReadView.tsx`、`MoveOutComparison.tsx`、`MoveOutDemandActions.tsx`、`ExternalCompletion.tsx`、`InspectionCertificateSection.tsx`、`InspectionSupplementForm.tsx`、`CertificateSigningAid.tsx`、`ConfirmButton.tsx`、`DeemCompleteButton.tsx`、`DemandNoticeList.tsx` 只靠 Grep，沒有個別讀。
- 每頁資料夾內的 `ForbiddenDetail.tsx`、`ForbiddenList.tsx`、`ForbiddenRegistration.tsx`、`loading.tsx`、`not-found.tsx`、`layout.tsx` 沒有讀。

### 6.4 伺服器端查證範圍
- 讀了全文：`src/app/api/cases/[id]/abandon/route.ts`、`brokering/[leaseCaseId]/disclosure/route.ts`、`move-out/route.ts`、`move-out/cancel/route.ts`、`cases/[id]/route.ts`、`src/lib/access/actions/inspection-certificate.ts`（15-55 行）、`src/lib/equipment.ts`（58-92 行）、`src/lib/listings/input.ts`（40-80 行）、`src/lib/properties/anchor.ts`（17-61 行）。
- 讀了 Grep 命中行：`move-out.ts`、`route-support.ts`、`content.ts`（inspection-records）、`repairs/content.ts`、`repairs/repository.ts`、`file-store/photo-upload.ts`、`settlement/route.ts`、`sublease-owner-notice/record/route.ts`、`external-completion/route.ts`、`paper-signing/route.ts` 與 `seats/[signerId]/link/route.ts`、`release/route.ts`、`mandator-contact/route.ts`、`lib/mandator-notice-choice.ts`。
- 沒有打開、只憑 route 清單或標頭註解：`terminate/route.ts`、`co-owner-consents` 各 route、`listings/*` route、`properties/[id]/*` 各 route、`mandate-requests/[id]/transcript`、`properties/[id]/ownership`、`registrations/[id]/withdraw`、`contracts/[id]/route.ts`（GET 回傳形狀）、`contracts/[id]/paper-signing/confirmations/.../revoke`。附錄 A 第 28、29 項因此標「不確定」。
- 沒有執行任何測試或指令；第 4 節 X8、X9 的「是否因刪頁而失敗」是推論，沒有驗證。

### 6.5 不確定與沒做的事
- 「連到這頁的保留程式」的處數是我用 Grep 的行數估計，沒有去重。
- docs/manual 的 268 處沒有逐行列出。
- G6（補充紀錄在 `deemed_completed`）與 F3（謄本）是未解的疑問，刪頁前需要補查。
- 沒有檢查是否有其他 worktree 或其他分支的程式依賴這些頁（依指示不掃其他工作資料夾）。
