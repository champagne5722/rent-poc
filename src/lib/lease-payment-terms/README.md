<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向票與公告的對照，句長規則不適用 -->
# `src/lib/lease-payment-terms/`：租金支付、費用與稅費（租賃類契約共用）

票是 #1336（住宅租賃契約 v7，公告第四、六、七點）與 #1316（包租契約書 v6、轉租契約書 v5）。三種合約用同一層，不另做一套。

## 檔案

| 檔案 | 內容 |
|---|---|
| `terms.ts` | 標籤（也是缺漏的 `field`）、選項、`paymentTermIssues`（送簽前的缺漏）、`paymentTermsInputError`（存草稿的形狀檢查）、帳號的格式與遮罩、三份公告的差異 `PaymentTermsProfile`、只做月繳的假設 `RENT_MONTHS_PER_PERIOD` |
| `fixtures.ts` | 測試用：全部選好的值（住宅租賃與轉租共用一份，包租一份）與假帳號 |
| `rent-deposit.ts` | 月租金與押金（#1492）：送簽前，租金必須是正數、押金必須填（沒有押金時填 0）而且不得為負，兩者都必須是整數；存草稿時兩者必須是空值或 0 以上的整數，其他回 400。只對下面「哪些範本版本用這一層」的版本生效 |
| `annex-fees.ts` | 附件一第 11 項的月繳管理費金額帶到費用條文（住宅租賃與轉租第六條、包租第五條；#1338 的接點；沒有車位時去掉停車位金額，判斷見「哪些範本版本用這一層」）：`annexFeeAmounts` 取得能帶的金額，`paymentTermsWithAnnexFees` 在管理費由承租人負擔、第六條沒填金額時補上。條文與送簽前檢查都先經過它，業者在第六條填的金額優先。畫面預填第六條的欄位時用 `annexFeeAmounts` |

資料形狀是 `src/lib/types.ts` 的 `LeasePaymentTerms`，存在合約欄位的 `paymentTerms`。負擔人用合約位置（`party_a`、`party_b`）。

## 收款帳號

完整帳號不在合約欄位。`src/lib/contracts/payee-account.ts` 把它存進 `org.contract_payee_accounts`（migration 0500），欄位只留 `transferAccountMasked` 與 `transferAccountRevision`。讀得到完整帳號的是主辦組織與案件的出租人、承租人、共同承租人，由資料庫的讀取政策決定；其他身分只拿到遮罩。送簽後和合約內容一起凍結。只有帳號對其他身分遮罩，金融機構與戶名不遮。送簽時印進簽署文件的是完整帳號（`send.ts` 用 `facts.previewContract`）。

遮罩規則：數字 8 碼以上留末四碼，少於 8 碼全部遮住。帳號的格式是數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元（存草稿的錯誤訊息 `ACCOUNT_FORMAT_ERROR` 寫出全部三條）。

## 條文

各份公告的文字不同，條文各自寫：住宅租賃在 `src/lib/lease-notice/payment-clauses.ts`。

## 哪些範本版本用這一層

| 合約 | 從哪個版本起 | 公告的點 | 條文 | 差異（`PaymentTermsProfile`） |
|---|---|---|---|---|
| 住宅租賃契約書 | v7 | 第四、六、七點 | `src/lib/lease-notice/payment-clauses.ts` | 電費沒有「其他」，由承租人負擔時選計費方式 |
| 住宅包租契約書 | v6（#1316） | 第三、五、六點 | `src/lib/lease-family-agreed-clauses.ts` | 電費有「其他」，沒有計費方式；公證另有公證代辦費 |
| 住宅轉租契約書 | v5（#1316） | 第四、六、七點 | 同上 | 電費和住宅租賃相同；公證另有公證代辦費 |

- 版本的門檻在 `src/lib/lease-notice/agreed-terms.ts` 的 `usesAgreedTerms`。包租與轉租的條文、送簽前的缺漏、存草稿，包租附件二，以及三種合約的帳號缺列檢查都用它。住宅租賃的條文與缺漏用 `usesLeaseNotice`，兩者共用同一個版本常數。`paymentTermsProfileOf` 只看合約類型。
- 包租 v5 以下、轉租 v4 以下照舊讀 `terms` 與 `DEFAULT_LEASE_FAMILY_TERMS`，存草稿時丟掉請求帶的 `paymentTerms`。
- 公證代辦費的三個欄位（`notarizationAgentFee`、`notarizationAgentFeePayer`、`notarizationAgentFeePayerOtherNote`）只有包租與轉租收，住宅租賃帶了回 400。
- 固定條文沒有選項，寫在各自的條文：住宅租賃與包租的房屋稅、地價稅由出租人負擔，包租與轉租的印花稅、轉租的營業稅。
- 附件一第 11 項的月繳金額帶到費用條文、沒有車位時不印停車位金額，三種合約都用 `paymentTermsWithAnnexFees`。有沒有車位只看登記標示的 `hasParking`（包租與轉租 #1317，住宅租賃 #1492），不看附件一第 3 項，沒選有無車位時照印。
- 附件一第 3 項選「無停車位」時，附件一第 11 項的停車位金額三種合約都不帶到費用條文（`annexFeeAmounts`）。管理費由承租的一方負擔、登記標示有車位時，停車位金額必須自己填，沒填時列為缺漏，填 0 算有填。
- 帳號缺列的檢查（`payee-account.ts` 的 `payeeAccountMissing`）對上表的版本生效。

## 誰讀得到包租與轉租的帳號（#1316）

| 身分 | 包租契約 | 轉租契約 |
|---|---|---|
| 主辦組織（包租業） | 完整帳號 | 完整帳號 |
| 包租案件的屋主 | 完整帳號 | 讀不到轉租契約，沒有帳號也沒有遮罩（`org.contracts` 的讀取政策，MIL-211） |
| 轉租案件的承租人 | 讀不到包租契約與它的帳號 | 完整帳號 |
| 經紀業者、管理人員 | 遮罩 | 遮罩 |

測試是 `src/app/api/contracts/contracts.agreed-terms.route.test.ts`。

## 還沒做

輸入畫面還沒有。`FEE_PAYER_OPTIONS` 與 `NOTARIZATION_FEE_PAYER_OPTIONS` 的稱謂是住宅租賃的，包租與轉租的簽約頁要用時依合約類型換稱謂。`src/lib/lease-notice/terms.ts` 的選項（例如室內裝修費用的負擔、返還方式）也一樣，標籤仍是住宅租賃的稱謂。
