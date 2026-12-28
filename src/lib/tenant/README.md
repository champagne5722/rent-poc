<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向 ADR 的對照，句長規則不適用 -->
# `src/lib/tenant/`：承租人端（MIL-121）

已定退場、目前仍在使用：承租人不進後台，改用信裡的免登入連結（ADR-0100，還沒做，退場是 #1630），做好之後這一層移除。

承租人登入後看自己在所有組織的案件，案件詳情顯示合約狀態並能下載已簽 PDF。依據：ADR-0022 決議 6（承租人身分）、ADR-0016 決議 15、16（成員讀取與寫入入口）、ADR-0023 決議 5（成員 email 更新）、PRD P0-21、P0-09。

## 身分與路徑

- 承租人身分：帳號的 party 是任何案件的有效 `lessee` 或 `co_lessee` 成員。判斷在資料庫函式 `org.party_has_tenant_membership(party_id)`（定義者函式，跨組織讀成員表，只回 boolean）。登入流程在驗證碼通過之後才呼叫它，MIL-89 的系統目錄檢查要納入這個跨組織讀取的函式。
- 脈絡是 `party`，不需要組織。出租人、屋主等關係的 party 不得從承租人端讀，`requireTenantRelation` 擋下。
- 頁面：`/tenant`（我的案件）、`/tenant/cases/[id]`。API：`/api/tenant/cases`、`/api/tenant/cases/[id]`、`/api/tenant/cases/[id]/signed-pdf`、`/api/tenant/cases/[id]/enclosed-copies/[documentId]`。`/tenant` 底下一律只接受 party 脈絡，組織脈絡回 403。
- 殼層：`shellFor('/tenant...')` 是 `'tenant'`，由 `src/app/tenant/layout.tsx` 掛 `TenantShell`。`OwnerShell` 與 `/owner` 不動。

## 函式

| 函式 | 說明 |
|---|---|
| `listTenantCases(rc)` | party 脈絡，靠成員讀取政策，列出所有組織的案件，新的在前。結案的仍列出 |
| `loadTenantCaseDetail(rc, caseId)` | `withCaseMemberTx`，動作 `case.read_summary`。不是成員、關係已結束、案件不存在，一律丟 `Forbidden` |
| `loadSignedPdf(rc, caseId, files)` | `withCaseMemberTx`，動作 `contract.download_signed`。檔案經 `FileStore` 在交易外讀取，SHA-256 不符視為不可用 |
| `loadEnclosedCopy(rc, caseId, documentId, files)` | 附給承租人的已簽文件（#929，條例第 29 條第 2 項）：轉租案件的次承租人下載包租案件的附件二。動作同上。文件只從這件案件的前提關係找（`enclosedCopySources` 讀業務定義的 `enclosedCopies`），別的案件的文件回 `not_found`；紙本簽署或取檔失敗沒有電子檔，回 `not_available` |

route 把 `Forbidden` 轉成 `caseNotFound()`：別人的案件、不存在的案件、格式錯誤的編號，回應逐位元相同（P0-09 AC1）。

## 給 E 線（MIL-140、MIL-123）：怎麼加押金、點交、報修

1. 動作：在 `src/lib/access/actions/<模組>.ts` 加一列，再依 `src/lib/access/README.md` 把模組接進 `actions.ts`（承租人報修 `repair.report`、點交 `inspection.confirm`、異議 `deposit.dispute` 已在表裡）。
2. 資料：寫一個收 `CaseMemberTx` 的 repository 方法，查詢一律用 `tx.caseId` 過濾（見 `queries.ts`）。讀取加進 `loadTenantCaseDetail` 的回傳，寫入用 `withCaseMemberTx`（見 `src/lib/cases/README.md`）。
3. 畫面：在 `src/app/tenant/cases/[id]/page.tsx` 讀資料，包成 `{ key, label, children }`，傳給 `TenantCaseView` 的 `extraTabs`。結案後所有寫入入口必須隱藏，`readOnly` 在 `TenantCaseView` 依案件狀態算好。
4. 新的案件範圍表必須在自己模組檔 `src/lib/pg/rls-cases/<模組>.ts` 的 `caseScopedReads` 登記可讀的關係（彙總成 `CASE_SCOPED_READS`），並在 migration 補政策。

## 承租人換 email

出租人或受託人所屬組織在後台案件詳情的成員分頁按「更新 email」，呼叫 `PATCH /api/cases/[id]/members/[memberId]`，經 `authorize(case_member.manage)`。`replaceTenantMemberEmail`（`src/lib/case-store/commands.ts`）在同一個交易內：關閉舊成員列的 `valid_period`（不刪列）、以新 email 找或建 party、加一列同關係的新成員、寫案件事件 `member_replaced` 與稽核 `case_member.replace_email`（payload 只放 ID）。不改 `control.parties.email`，不改合約內的乙方 email。舊 email 的 party 下一個請求就失去成員資格，沒有其他承租人案件時 session 失效。更正之後，草稿的乙方 email 由 `src/lib/contracts/tenant-email.ts` 帶入更正後的（#1268）。

## 換承租人（#1268）

合約被拒簽或撤回後換了乙方再送簽，`settleContractLessee`（`src/lib/case-store/commands.ts`）在送簽的交易內關閉前一位的成員列、加入新的承租人，寫案件事件 `member_ended` 與稽核 `case_member.end`。「合約上的乙方是現在的哪一位承租人」只有 `findCurrentLessee`（`src/lib/case-store/current-lessee.ts`）一份判斷：沿著 `member_replaced` 找更正後的人，所以更正 email 不會被當成換人。

## 承租人端回應的白名單（MIL-141，安全相關）

承租人端的點交與修繕 route 不直接回 repository 的 view，一律經 `src/lib/tenant/views.ts` 的 mapper（`toTenantInspectionView`、`toTenantRepairView`、`toTenantInspectionSupplement`、`toTenantInspectionPhoto`）。mapper 逐欄位複製，repository 的 view 多了新欄位時，承租人端不會自動多出來。`views.test.ts` 與 `tenant-writes.route.test.ts` 固定鍵集合。

- 去掉：所有別人的 party ID（建立人、處理人、報修人、確認的人）、內部備註、租賃單位 ID、催告的記錄人姓名、`canDeemCompleted`。
- 改成布林：修繕的 `reportedByMe`、確認進度的 `isMe`。畫面靠它判斷「我是不是已確認」「這筆是不是我報的」。
- 保留名字：共同承租人、處理人與補充紀錄作者的顯示名。
- 費用、付款方、墊付人、償還方式與日期：付款方或墊付人是承租人自己時才回傳（`withholdCostForLessee`）。
- 新動作 `inspection.supplement`：結算中也能新增補充紀錄。標示不同意時通知主辦組織（站內）。

## 承租人的「點交」分頁（MIL-140、MIL-141 畫面段 B）

- 頁面 `src/app/tenant/cases/[id]/page.tsx` 呼叫 `loadTenantInspectionTab`（`inspection-tab.ts`）讀點交紀錄與點交證明狀態，再用 `src/components/tenant/tenant-inspection-tab.tsx` 組成 `extraTabs` 的一項。分頁不另外請求，寫入成功後 `router.refresh()`。
- 點交證明只給 `TenantCertificateStatus`（`views.ts`）：狀態、時間、能不能下載。沒有內容快照、產出人與雜湊。
- 入口依案件狀態顯示：生效中與退租中有確認與補充，結算中只剩補充，結案後全部唯讀。判斷在 `tenant-inspection-view.ts`，伺服器仍會再檢查。
- 唯讀部分重用業者端的 `InspectionReadView`、`InspectionPhotoGrid`、`DemandNoticeList`、`InspectionSupplementForm`。只用選用 prop 換照片網址、確認進度、送出函式與「不同意」的勾選，不複製元件。
