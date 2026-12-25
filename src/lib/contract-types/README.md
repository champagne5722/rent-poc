<!-- ste-lint: off -->
<!-- 模組說明給開發者與 agent 讀，內容是介面與接點清單，句長規則不適用 -->
# 合約類型定義（`src/lib/contract-types/`）

MIL-73 的成果。欄位、範本與檢核由合約類型決定，共用流程（建約 wizard、送簽、清單）只經這個模組取用，不判斷具體類型。模組只有純資料與純函式，沒有 fs，client 端的 wizard 也能引用。

## 結構

| 檔案 | 內容 |
|---|---|
| `types.ts` | `ContractTypeDefinition<F>` 介面、`PartyIdentity`、`ContractListSummary` |
| `lease.ts` | 租賃合約的定義。必填欄位檢核、建立草稿欄位、當事人取值，從原本的 wizard 與 `POST /api/contracts` 搬來。加公告的檢查（#1335）：雙方約定事項（`leaseTerms`）沒選時擋下送簽，只有範本 v7 起才檢查；押金與租期超出限制時也擋下送簽，不分範本版本。v7 另檢查租賃標的（`premises` 與 `premisesTerms`，`src/lib/lease-premises/`，#1337）、租金支付、費用與稅費（`paymentTerms`，`src/lib/lease-payment-terms/`，#1336）與當事人的地址與電話（`partyA`、`partyB`，`src/lib/lease-party-contact/`，#1337）。缺漏的順序照公告的點次：租期與押金的限制、第二點、第四六七點、第十點以後的雙方約定事項、第二十三點，最後是附件一與附件三 |
| `management.ts` | 委託管理合約的定義（MIL-74）。兩方當事人、委託期間、報酬約定的必填檢核，`mergeManagementFields`，建立草稿時綁範本 v1。`sendSupported` 是 `false`，送簽屬 MIL-77 |
| `lease-family.ts` | 包租合約與轉租合約共用的檢核、當事人取值與建立草稿（MIL-199）。包租 v6 與轉租 v5 起，送簽前列出還沒選的租金支付、費用負擔與雙方約定事項（`agreedTermIssues`），每月繳款日不預填（#1316）；另列還沒填的租賃標的（`leaseFamilyPremisesIssues`）與當事人、管理人員的聯絡資料（`leaseFamilyPartyIssues`，#1317）。公告限制（`noticeLimitIssues`）：租期不得少於三十日，押金最高不得超過二個月租金。住宅租賃合約也用同一組，不分範本版本 |
| `master-lease.ts` | 包租合約的定義（MIL-199）。出租人與包租業，條文依住宅包租契約應約定事項。範本 v4 起附附件一「租賃標的現況確認書」（#862） |
| `sublease.ts` | 轉租合約的定義（MIL-199）。包租業與承租人，條文依住宅轉租契約應記載事項。現況確認附件跟著轉租合約，必附與否看簽章分流規則表 |
| `case-kind.ts` | `contractTypeForCaseKind`：建立合約的地方由案件種類決定合約類型（包租案件建包租合約，轉租案件建轉租合約）。反向的 `caseKindForContractType`，與包租合約、轉租合約的分流條件快照 `routingSnapshotFor` |
| `index.ts` | 登錄表 `DEFINITIONS` 與依類型取用的入口函式 |

## 介面

`ContractTypeDefinition<F>`：

| 成員 | 用途 |
|---|---|
| `type`、`documentName`、`labels` | 類型識別字、法定文件名（畫面、送簽檔名前綴與 PDF 標題，取自 `src/lib/labels` 的 `documentNameOf`）、甲乙方稱謂（取自 `src/lib/labels`） |
| `templates`、`optionalClauses` | 這個類型的範本與選用條款庫，取自 `src/lib/template-registry.ts` |
| `party(fields, role)`、`withParty(...)` | 取或寫甲方、乙方的姓名與 email |
| `partyFieldLabels(role)` | 當事人欄位的標籤，執業主體是該方時這兩欄由簽署人帶入 |
| `missingFields(fields, attachments?)` | 建約 wizard 第②步的必填檢核。`attachments` 帶欄位以外、另存子表的內容（委託標的清單），沒帶就不檢查那一項 |
| `missingFieldsForSend(fields, attachments?)` | 送簽 route 的必填檢核，回應文字沿用原本的 |
| `sendSupported` | 這個類型能不能送簽。送簽 route 與 wizard 第④步都看它，不判斷具體類型 |
| `initialFields({ property?, equipmentAnnex?, routing?, template? })` | 建立草稿的欄位快照。沒帶 `template` 時綁 `currentTemplate`。租賃合約必須帶物件，設備附件的列由 `annexMovables` 與 `annexRowOf` 帶入。委託管理合約都不帶 |
| `listSummary(fields)` | 清單與工作台一列的摘要：物件、租金、乙方、期間 |

依類型取用的入口（傳入 `{ contract_type, fields }`，`Contract` 符合這個形狀）。`missingFieldsOf`、`missingFieldsForSendOf` 有選填的第二個參數 `attachments`：
`partyOf`、`withParty`、`missingFieldsOf`、`missingFieldsForSendOf`、`initialFieldsFor`、`listSummaryOf`、`partyFieldLabels`、`partyOfFields`。

## 欄位型別

`Contract` 是以 `contract_type` 判別的聯集：`LeaseContract`、`ManagementContract`、`MasterLeaseContract`、`SubleaseContract`（MIL-199）。三種租賃類合約共用 `LeaseTermsFields`（兩方當事人、物件快照、租金、押金、租期），包租與轉租合約另有 `terms`（公告的選項型約定，沒填用 `lease-family-terms.ts` 的預設值；包租 v6 與轉租 v5 起，租金支付、費用負擔與雙方約定事項改存 `paymentTerms` 與 `leaseTerms`，沒有預設值，#1316；租賃標的改存 `premises`、`premisesTerms`、`propertyBuildingNo` 與 `rightsScope`，#1317）。`isLeaseFamilyContract` 判斷是不是租賃類合約。欄位物件本身不帶類型，既有合約沒有類型欄位前建立，讀入後 `contract_type` 是 `lease`。`ContractFields` 是兩種欄位的聯集。租賃專用程式（PDF、條款、詳情頁）收 `LeaseContractFields` 或 `LeaseContract`，要從 `Contract` 取得它，先檢查 `contract_type === 'lease'`。

## 周邊的接點

| 位置 | 內容 |
|---|---|
| `src/lib/template-registry.ts` | 範本登錄。`templatesFor`、`currentTemplate`、`boundTemplateOf`、`isLegalReviewed`。法務審閱旗標是 `ContractTemplate.legalReviewed` |
| `src/app/api/contracts/[id]/template-upgrade/route.ts` | `POST`。住宅租賃契約的草稿升到新草稿現在會綁的範本版本，回應與操作紀錄列出拿掉的選用條款；其他合約類型回 409 並寫明不提供（#1492） |
| `src/lib/contracts/template-lock.ts` | `keepBoundTemplate`。存草稿不採用請求帶的範本代號與版本，所有合約類型都適用；和現在綁的不同時，回應的 `data.template_binding_ignored` 寫明原因（#1492） |
| `src/lib/contracts/unopened-template.ts` | `unopenedTemplateFor`。開發與測試環境用環境變數 `NEW_DRAFT_TEMPLATE_VERSIONS`（例如 `lease:7`）指定還沒開放給新草稿的版本；沒有設定、示範站與正式環境都無效（#1492） |
| `src/lib/template-review.ts` | `templateReviewBlock`。正式金鑰（`DOTTEDSIGN_VERIFY_SIGNERS=1`）下，未審閱範本的送簽被擋下 |
| `src/lib/practitioner-assignment/send.ts` | `prepareContractSend` 在送簽前原因清單加上 `template_not_reviewed`、`review_not_delivered` 與 `review_period_open` |
| `src/lib/review-period.ts` | 審閱期（MIL-242）。純函式：`reviewSignableOn(交付日)` 是交付日加 4 日（台北，始日不算入），`reviewGate({ contractType, deliveredOn, now })` 是閘門的判定，租賃、轉租、委託管理受閘門管，包租不受管。「現在」由呼叫端傳入。交付日存在 `org.contracts.review_delivered_on`（不在 `fields`），由 `POST /api/contracts/[id]/review-delivery` 寫入，資料庫觸發器 `contracts_review_delivery_guard` 寫填寫的時間與人、草稿的契約內容（`fields`）改動時清空（只改簽名框不清空：審閱對象是條款內容，消費者保護法第 11 條之 1、住宅租賃定型化契約應記載事項第 1 點，#1071）、送簽後凍結。閘門在合約訂閱者的 `beforeSend`（`ReviewPeriodRefusal`），送簽預覽與送簽 route 用 `reviewPeriodSendReasons` 提早列原因 |
| `src/lib/contract-pdf.ts` | 依類型產出 PDF。`contractPdfRenderer(type)`，沒有 PDF 的類型回 `null`。`render(fields, practitioners, attachments?)`，委託管理合約的附件頁從 `attachments.mandateItems` 取清單 |
| `src/lib/management-clauses.ts` | 委託管理契約書條文，`buildManagementClauses(fields, mandateItems?)`，欄位進、條文出（MIL-74）。範本 v3 起分派到 `management-notice-clauses.ts` |
| `src/lib/management-notice*.ts` | 委託管理範本 v3（MIL-238）：公告的點次與項目代碼（`management-notice.ts`）、十五條條文（`management-notice-clauses.ts`）、欄位檢核與平台資料寫入（`management-notice-fields.ts`） |
| `src/lib/master-lease-clauses.ts`、`src/lib/sublease-clauses.ts` | 住宅包租契約與住宅轉租契約條文（MIL-199）。條號與公告點次一一對應，每條帶公告點次。公告原文在 `docs/research/asset-mgmt-platform/legal-sources/` |
| `src/lib/lease-notice/` | 住宅租賃契約範本 v7 的條文（#1335）。二十三條的條次就是公告的點次；雙方約定事項沒有預設值，沒選的印空白勾選框。和公告的差異（`deviations.ts`）、和轉租契約共用的段落（`shared.ts`）、雙方約定事項的規則（`terms.ts`）。範本是 `clause-library.ts` 的 `LEASE_TEMPLATE_V7`（`DEFAULT_TEMPLATE` 仍是 v6）。新草稿目前仍綁 v6：草稿頁還沒有 v7 的欄位，開關是 `src/lib/template-registry.ts` 的 `NEW_DRAFT_VERSION_CAP`，新的簽約頁串接完成後打開。公告原文在 `docs/research/asset-mgmt-platform/legal-sources/lease-notice-text.md` |
| `src/lib/lease-notice/repair-annex.ts`、`src/lib/master-lease-annex/lease.ts`、`src/lib/pdf-lease-annexes.ts` | 住宅租賃契約範本 v7 的附件一「租賃標的現況確認書」與附件三「承租人負責修繕項目及範圍確認書」（#1338）。附件一第 12 項由設備表產生，v7 不再另印附屬設備清單；附件三列的項目由承租人修繕，沒列的由出租人修繕，沒有任何一列不算缺漏，修繕聯絡方式必選。兩份附件都是出租人、承租人兩方簽章。畫面的介面是 `GET /api/contracts/[id]/condition-annex` 與 `GET /api/contracts/[id]/tenant-repair-annex` |
| `src/lib/pdf-lease-family.ts` | 包租合約與轉租合約的 PDF。文件上印法定稱謂，不印「甲方」「乙方」。現況確認附件只有轉租合約範本 v3 以下。附件一是包租與轉租合約範本 v4 起，附件三是包租合約範本 v4 起、轉租合約範本 v5 起 |
| `src/lib/mandate-schedule/` | 委託標的清單與委託範圍（MIL-74）：純函式、表 `contract_mandate_items`、repository，見該資料夾的 README |
| （已移除）`src/components/contract-wizard/`、`src/lib/contract-list.ts` | 舊建約 wizard 的類型畫面登錄與清單欄名，在 #903 移除。新版的建立畫面是 #946 到 #948。草稿續編的欄位畫面是 #949，欄位清單在 `src/lib/contract-draft/spec.ts`，簽署區與確認送簽是 #950、#951 |

## 新增合約類型要做的事

1. 在 `src/lib/labels` 的 `ContractType` 加值與稱謂。
2. 在 `src/lib/types.ts` 加欄位型別與 `Contract` 的成員。
3. 在這個資料夾寫一份定義，加進 `DEFINITIONS`。
4. 在 `template-registry.ts` 加範本與選用條款庫，旗標預設 `legalReviewed: false`。
5. 在 `contract-pdf.ts` 加產出函式。
6. 新版的建立與編輯畫面（issue #946 到 #951）完成後，在那裡加畫面。舊的 `contract-wizard/index.ts` 已在 #903 移除。

`DEFINITIONS`、`TEMPLATES` 與 `RENDERERS` 都是以 `ContractType` 為鍵的 `Record`，漏一個編譯不過。

## 四種合約類型（MIL-199）

| 合約類型 | 法定文件名 | 甲方 | 乙方 | 範本 |
|---|---|---|---|---|
| `lease` | 住宅租賃契約書 | 出租人 | 承租人 | `residential-lease` v7 已登錄（條文依公告逐點撰寫，#1335）；新草稿綁 v6，直到新的簽約頁串接完成 |
| `management` | 租賃住宅委託管理契約書 | 委託人 | 受託人 | `management-agreement` v4（v3 起條文逐點對應公告，MIL-238） |
| `master_lease` | 住宅包租契約書 | 出租人（屋主） | 包租業 | `master-lease-agreement` v6 已登錄（v4 起附件一與附件三在同一份文件，見下方；v6 起租金支付、費用負擔與雙方約定事項由雙方選，#1316，租賃標的與當事人、管理人員的聯絡資料照公告填寫，#1317）；新草稿綁 v5，直到新的簽約頁串接完成 |
| `sublease` | 住宅轉租契約書 | 包租業 | 承租人 | `sublease-agreement` v5 已登錄（v4 起附附件一，#1318；v5 起附附件三，第十一條第二項是公告原文，#1319，租金支付、費用負擔與雙方約定事項由雙方選，#1316，租賃標的與當事人、管理人員的聯絡資料照公告填寫，#1317）；新草稿綁 v3，直到新的簽約頁串接完成 |

- 文件改印法定稱謂與法定文件名（MIL-204）：租賃 v3、委託管理 v2、包租與轉租 v2 起，PDF 標題用法定文件名，當事人、條文與簽署欄用法定稱謂，不印「甲方」「乙方」。舊版範本的合約維持原文，已建立與已完成的合約不因平台改版而改變。判定在 `src/lib/labels` 的 `STATUTORY_TITLES_SINCE_VERSION` 與 `src/lib/contract-clauses.ts` 的 `documentUsesStatutoryTitles(contractType, binding)`，沒綁版本的早期合約視為 v1。
- 法定文件名依內政部範本更正（#586）：租賃、包租、轉租補「書」字，委託管理改字序為「租賃住宅委託管理契約書」。改名的範本版本是租賃 v6、委託管理 v4、包租與轉租 v3（`DOCUMENT_NAME_CURRENT_SINCE_VERSION`）。更早版本的 PDF 標題與範本名稱維持改名前的名稱（`PREVIOUS_DOCUMENT_NAMES`），由 `documentNameAtVersion` 與 `documentNameOfBound` 取用。畫面顯示合約類型時用現行名稱（`documentNameOf`）。
- 合約類型的值與案件種類同名同義。
- 既有合約不回填，仍是 `lease`。簽章分流規則表不動，`documentType` 維持 `lease`。
- 兩份新範本的 `legalReviewed` 是 `false`，正式金鑰下送簽被 `templateReviewBlock` 擋下。
- 範本的選項型約定：包租 v5 以下、轉租 v4 以下存在 `fields.terms`，沒填的印系統預設值。包租 v6、轉租 v5 起存在 `fields.paymentTerms` 與 `fields.leaseTerms`（#1316）：沒有預設值，沒選的印空白勾選框並在送簽前列為缺漏；不讀 `fields.terms` 的對應鍵。租賃範圍與標示同時改讀 `premisesTerms`、`premises`，不再讀 `terms.scope`、`terms.scopeNote`、`terms.titleNote`（`src/lib/lease-premises/`，#1317）。當事人與管理人員的聯絡資料仍在 `fields.terms`，新版本才檢查形狀與缺漏（`src/lib/lease-party-contact/`，#1317）。新版本的這些欄位目前沒有輸入畫面，見「還沒做」。
- 由雙方選的條文在 `src/lib/lease-family-agreed-clauses.ts`，逐字比對公告原文，差異登記在 `src/lib/lease-family-deviations.ts`。選項、缺漏與存檔檢查用 `src/lib/lease-payment-terms/` 與 `src/lib/lease-notice/terms.ts`，三份公告的差異寫成 profile。包租與轉租從哪個版本起適用，看 `src/lib/lease-notice/agreed-terms.ts` 的 `usesAgreedTerms`。
- 包租附件二的「得否提前終止」：契約書 v6 起讀 `fields.leaseTerms`，v5 以下讀 `fields.terms`（#1316）。

### 還沒做

- 包租 v6 與轉租 v5 的輸入畫面：租賃標的、位置格局示意圖、當事人與管理人員的聯絡資料、租金支付、費用負擔與雙方約定事項。草稿頁現有的聯絡資料欄位只有轉租承租人的通訊地址與包租業的代表人姓名。
- 包租與轉租的草稿頁（`src/lib/contract-draft/spec.ts` 的「租賃範圍」區塊）不分版本，仍顯示 `terms.scope` 與 `terms.scopeNote`。包租 v6 與轉租 v5 起不讀這兩個值：業者在那裡選「部分」，契約、附件二與轉租通知都不會照印。開放新版本給新草稿之前，這個區塊必須依範本版本隱藏。

## 委託租賃契約與包租契約的附件（#862、#855）

委託租賃契約是合約類型 `letting_mandate`。附件一與附件三在包租契約書同一份 PDF 裡，內容存在合約欄位。附件二是獨立的簽署標的，存在 `org.documents`，由 `src/lib/case-documents/sublease-consent.ts` 隨契約書送出。條文逐字比對官方原文，原文在各資料夾的 `official.fixture.ts`，條文文字和原文不同的地方登記在 `LETTING_MANDATE_DEVIATIONS`、`CONDITION_ANNEX_DEVIATIONS`、`SUBLEASE_CONSENT_DEVIATIONS`（附件二，#1315）與 `REPAIR_ANNEX_DEVIATIONS`，包租契約書 v4 在官方條文以外新增的文字登記在 `MASTER_LEASE_ADDITIONS`，沒有登記的文字差異會讓測試失敗。版面與立契約書人欄位的差異登記在 `LETTING_MANDATE_LAYOUT_DEVIATIONS`，測試不比對。

| 文件 | 位置 | 介面 |
|---|---|---|
| 房屋委託租賃契約書 | `src/lib/letting-mandate/` | `blankLettingMandate`、`LETTING_MANDATE_FIELDS`（標籤、範本位置、欄位旁說明）、`lettingMandateIssues`、`lettingMandateSendIssues`（加審閱期）、`buildLettingMandateClauses`、`generateLettingMandatePdf` |
| 附件二（轉租同意確認書） | `src/lib/sublease-consent/` | `subleaseConsentOfMasterLease`（包租契約帶入，依契約書的範本版本與簽署方式，#1315）、`subleaseConsentFromMasterLease`（只給範本 v4 以下的契約書用，印立約日）、`subleaseConsentIssues`、`renderSubleaseConsent`、`generateSubleaseConsentPdf` |
| 附件三（出租人負擔修繕費用的確認書） | `src/lib/master-lease-annex/repair.ts` | `fields.repairAnnex`、`repairAnnexFromScopeNote`、`repairAnnexIssues`、`renderRepairAnnex`。範本 v4 的包租合約 PDF 自動附上，只有出租人簽章，簽署欄在 `pages.repairAnnexPage`，落點用 `statusAnnexStampBaseline` |
| 轉租契約書的附件三（包租業負責修繕項目及範圍確認書，#1319） | `src/lib/master-lease-annex/operator-repair.ts`、`src/lib/pdf-operator-repair-annex.ts` | `fields.operatorRepairAnnex`、`operatorRepairAnnexIssueList`、`operatorRepairAnnexInputError`、`renderOperatorRepairAnnex`、`operatorRepairAnnexFromMaster`。範本 v5 的轉租合約 PDF 自動附上，只有包租業簽章，簽署欄在 `pages.repairAnnexPage`，落點用 `statusAnnexStampBaseline`。明細表的列和包租附件三共用 `repair-rows.ts`。畫面的介面是 `GET /api/contracts/[id]/operator-repair-annex`，存草稿走 `PUT /api/contracts/[id]` |
| 附件一（租賃標的現況確認書） | `src/lib/master-lease-annex/` | `fields.conditionAnnex`、`conditionAnnexFromEquipment`、`conditionAnnexIssues`、`renderConditionAnnex`。範本 v4 的包租合約 PDF 自動附上，簽署欄在 `pages.statusAnnexPage`，落點用 `signatureBlockLayout` |

做法：

- 轉租契約書的附件三（#1319）：建立範本 v5 的轉租草稿時，帶入包租契約附件三已填的設備、數量與點交狀態，業者能改；責任歸屬、費用負擔、備註與聯絡方式不帶入。和公告原文不同的文字登記在 `OPERATOR_REPAIR_DEVIATIONS`，包租與轉租兩份公告的差異登記在 `REPAIR_ANNEX_VARIANT_DIFFERENCES`。附件二沿用包租契約簽好的同意書（ADR-0112）。
- 附件三各區的「其他」（#1316，包租 v4 起與轉租 v5）：公告沒有名稱欄，設備名稱寫在備註。填了任何一格而備註空白時，送簽前列為缺漏「附件三「室外 其他」請在備註寫明是什麼設備或設施」，區名照那一區。最後三列自己加的設備用名稱欄，缺漏是「附件三「其他」第 1 列請填設備或設施」。檢查只看備註有沒有字，判斷不了寫的是不是設備名稱；選「修繕後點交」時，備註要同時寫設備名稱與修繕方式，填寫畫面必須說明。只在草稿送簽前檢查，不改條文、版面與已送簽的合約。
- 附件三的選項文字只有一份：點交狀態在 `repair-rows.ts` 的 `HANDOVER_OPTIONS`，轉租的修繕責任與聯絡方式在 `operator-repair.ts`，包租的責任歸屬與費用負擔在 `repair.ts` 的 `REPAIR_PAYER_OPTIONS`。契約 PDF 與畫面的介面都引用它們。包租的聯絡方式只寫在 `repair.ts` 的附註 4，畫面從附註取字。
- 轉租契約書的附件一第 4 項備註：範本 v4 印「住宅場所管理權人」，已凍結；v5 起印公告原文「住宅所有權人」（#1319）。
- 已登錄的範本版本，內容與版面由 `src/lib/pdf-frozen-versions.test.ts` 鎖住（ADR-0005）。已開放給新草稿或已凍結的版本要改條文、附件或版面時，登錄新版本。住宅租賃 v7、包租 v6 與轉租 v5 還沒開放給新草稿，開放前得直接改。
  - 範圍：五種合約類型每一個已登錄的版本。租賃 v4 起另有一組有權利範圍（應有部分）的樣本。
  - 指紋是每一段文字與位置，不含框線、底色與圖片。每個版本只鎖測試裡的那幾份樣本，其他填法由各自的條文測試看。
- 附件一、附件三與委託租賃契約封面的簽名框由平台放置（`src/lib/annex-signature-fields.ts`），落點取自 PDF 的版面。使用者只放契約本文的簽名框。
- 簽約日（#1315，`src/lib/master-lease-annex/contract-date.ts`）：範本 v5 起依簽署方式。
  - 線上簽署：簽約日是租賃雙方完成電子簽署之日。第二十二條、契約書的簽署欄、附件一、附件二、附件三都寫「租賃雙方完成電子簽署之日」，不印業者填的日期。草稿不要求填立約日，也不列為缺項。
  - 紙本簽署：業者填立約日（`fields.contractDate`），契約書與三份附件印同一天。沒填時列為缺項「立約日」。
  - 還沒選簽署方式：不要求立約日（#1137），草稿頁不顯示這一欄。
  - 附件二由契約書帶出（`subleaseConsentOfMasterLease`）：契約書 v5 帶出附件二範本 v2，依簽署方式印日期；契約書 v4 以下帶出 v1，照舊印立約日。
  - 和官方原文不同的文字登記在 `CONDITION_ANNEX_DEVIATIONS`（附件一）、`SUBLEASE_CONSENT_DEVIATIONS`（附件二）、`REPAIR_ANNEX_DEVIATIONS`（附件三）。
  - 簽完之後，文件頁的屬性欄寫實際的簽約日（`contractDocOf` 的 `contractDate`），屋主的縮減檢視也有。
  - 依據：包租公告第二十二點「本契約自簽約日起生效」。電子簽署時哪一天算簽約日法律沒有明文，主控的決定在 #845 的留言。
- 範本 v4 的包租合約不變：立約日（`fields.contractDate`）一律要填，印在第二十二條、契約書的簽署欄、附件二與附件三；附件一與附件三的線上簽署欄寫「以電子簽署完成日為準」。
- 日期文字分線上與紙本（`signingMethod`）。紙本的包租契約書把附件二接在最後面一起列印、一起簽，附件二跟著契約書的結果走（`src/lib/case-documents/paper.ts`）。
- 已綁 v3 的包租合約不受影響，條文、PDF 與檢核都照 v3。
- 附件一與附件三的填寫畫面在 `/contracts/[id]/attachments/[annex]`（`annex` 是 `condition` 或 `repair`，元件 `src/components/contract-annex/`，資料與編輯函式 `src/lib/contract-annex/`）。草稿可以填，送簽之後畫面沒有輸入與儲存。網址的 id 是 ULID 時讀資料庫（`src/lib/contract-annex/load.ts`，範本 v4 以上的包租合約才有，其他是找不到），儲存經 `PUT /api/contracts/[id]` 寫回 `fields.conditionAnnex` 與 `fields.repairAnnex`，伺服器端檢查格式與長度；id 是案件代號時讀示範資料，儲存只更新畫面。簽章日期的句子依合約的 `signing_method`（電子或紙本）；還沒選簽署方式時，畫面說明選好後才會顯示（#1137）。文件頁（`/contracts/[id]`）的「附件」區段連到這兩頁。包租契約書正式簽約前仍擋在兩點：範本 `legalReviewed` 是 `false`，以及平台不蒐集立契約書人的身分證統一編號。

## 已知缺口（留給 MIL-76、MIL-77）

- MIL-74 已讓 `evaluateRouting(stored, contractType)` 依類型取稱謂，簽署欄與席位檢核用「甲方（委託人）」「乙方（受託人）」。`pruneAssignments`、`applyRoutingChange` 等 wizard 函式也帶類型，沒帶時是租賃合約。MIL-76 改同一人合併時要留意這個簽名。
- 簽署區編輯器的簽名頁已改由 PDF 版面判定（`pdf-layout.ts` 的 `pageMapFromTexts`，找「立契約書人」所在的頁，找不到才退回最後一頁），有設備附件、現況確認附件或委託標的清單附件的合約，預設落點都在簽名頁（MIL-162、MIL-71）。
- 委託管理合約的送簽、詳情頁與簽署模組的訂閱者屬 MIL-77。`sendSupported` 在那時改成 `true`。
- `src/app/contracts/[id]/page.tsx` 的型別是 `LeaseContract`，沒有執行期檢查。委託管理合約的詳情頁屬 MIL-77。
- `WizardState.contractType`、`missingFieldLabels` 等函式沒帶類型時預設租賃合約（`DEFAULT_CONTRACT_TYPE`），為了讓既有呼叫端與測試不必改。新程式碼必須傳入類型。
- 送簽前檢查的原因清單只在伺服器的送簽 route 帶 `template_not_reviewed`，wizard 第④步的預檢（`GET /api/contracts/[id]/practitioners`）不含它。使用者按下送簽後，由既有的錯誤提示顯示原因。
