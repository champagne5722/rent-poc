<!-- ste-lint: off -->
<!-- 模組說明給 agent 與開發者讀，內容是指向票與公告的對照，句長規則不適用 -->
# `src/lib/lease-payment-terms/`：租金支付、費用與稅費（租賃類契約共用）

票是 #1336（住宅租賃契約 v7，公告第四、六、七點）。包租與轉租（#1316）重用這一層，不另做一套。

## 檔案

| 檔案 | 內容 |
|---|---|
| `terms.ts` | 標籤（也是缺漏的 `field`）、選項、`paymentTermIssues`（送簽前的缺漏）、`paymentTermsInputError`（存草稿的形狀檢查）、帳號的格式與遮罩、三份公告的差異 `PaymentTermsProfile`、只做月繳的假設 `RENT_MONTHS_PER_PERIOD` |
| `fixtures.ts` | 測試用：全部選好的值與假帳號 |
| `annex-fees.ts` | 附件一第 11 項的月繳管理費金額帶到第六條（#1338 的接點；附件一選無停車位時去掉停車位金額）：`annexFeeAmounts` 取得能帶的金額，`paymentTermsWithAnnexFees` 在管理費由承租人負擔、第六條沒填金額時補上。條文與送簽前檢查都先經過它，業者在第六條填的金額優先。畫面預填第六條的欄位時用 `annexFeeAmounts` |

資料形狀是 `src/lib/types.ts` 的 `LeasePaymentTerms`，存在合約欄位的 `paymentTerms`。負擔人用合約位置（`party_a`、`party_b`），三種合約都能用。

## 收款帳號

完整帳號不在合約欄位。`src/lib/contracts/payee-account.ts` 把它存進 `org.contract_payee_accounts`（migration 0500），欄位只留 `transferAccountMasked` 與 `transferAccountRevision`。讀得到完整帳號的是主辦組織與案件的出租人、承租人、共同承租人，由資料庫的讀取政策決定；其他身分只拿到遮罩。送簽後和合約內容一起凍結。只有帳號對其他身分遮罩，金融機構與戶名不遮。送簽時印進簽署文件的是完整帳號（`send.ts` 用 `facts.previewContract`）。

遮罩規則：數字 8 碼以上留末四碼，少於 8 碼全部遮住。帳號的格式是數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元（存草稿的錯誤訊息 `ACCOUNT_FORMAT_ERROR` 寫出全部三條）。

## 條文

各份公告的文字不同，條文各自寫：住宅租賃在 `src/lib/lease-notice/payment-clauses.ts`。

## #1316 怎麼接

1. `terms.ts` 的 `paymentTermsProfileOf` 加上 `master_lease`（`MASTER_LEASE_PAYMENT_PROFILE`）與 `sublease`（`SUBLEASE_PAYMENT_PROFILE`）。存草稿的檢查、帳號的存放、讀取與 PDF 就一起生效。
2. 新的範本版本的條文改讀 `paymentTerms`，不再讀 `terms.rentPaymentMethod`、`terms.feePayers` 與預設值（`DEFAULT_LEASE_FAMILY_TERMS`）。
3. 送簽前的缺漏呼叫 `paymentTermIssues`，`notarized` 填該合約的公證選擇。
4. 包租與轉租的公證有「公證費」與「公證代辦費」兩項，住宅租賃只有公證費。`LeasePaymentTerms` 與 `PaymentTermsProfile` 要再加公證代辦費的欄位與開關。
5. 轉租的稅費是印花稅與營業稅由包租業負擔（固定條文），住宅租賃是房屋稅與地價稅由出租人負擔。兩者都沒有選項，寫在各自的條文。
6. 附件一第 3 項選「無停車位」時，第六條不印停車位管理費金額，第六條自己存的金額也不用（`annex-fees.ts` 的 `paymentTermsWithAnnexFees`）。接上包租與轉租時沿用同一個函式。
7. 帳號缺列檢查（`payee-account.ts` 的 `payeeAccountMissing`）目前只對範本 v7 以上生效（`usesLeaseNotice`）。#1316 接上包租與轉租、它們有自己的新範本版本時，這個版本門檻也要改成讀各合約類型的版本，否則新版本的帳號缺列不會被擋。
