-- 新草稿的簽署方式從「還沒選」開始（#1137）。
--
-- 現況：org.contracts.signing_method 是 NOT NULL DEFAULT 'online'（0040）。業者還沒選，草稿就當成線上簽署，
-- 「送簽前還差」列出選紙本時用不到的簽名框與交付日。
--
-- 新規則：
--   NULL     還沒選。新建立的草稿（含複製出來的）都從這裡開始，選了之後才能送簽。
--   online   線上簽署。
--   paper    紙本簽署。
--
-- 只拿掉 NOT NULL 與預設值，不更新任何一列：這個檔執行之前就存在的合約維持原本的 online 或 paper，照常續編與送簽。
-- 值的 CHECK（contracts_signing_method_valid，0040）不變，CHECK 對 NULL 成立。
--
-- 還沒選的草稿由送簽擋下（src/lib/contracts/send-check.ts 的 signing_method_required）。
-- 新版送簽要求先選簽署方式，選過之後新版的程式沒有任何路徑會寫回 NULL。
-- 但新舊版本交錯服務時，舊版的送簽不會寫簽署方式：新版建立的草稿（NULL）被舊版送簽，會留下「已送簽、簽署方式是 NULL」的合約。
-- 讀取時的規則（src/lib/contracts/signing-method.ts 的 signingMethodOf）：草稿的 NULL 是還沒選；
-- 不是草稿的 NULL 一律當線上（舊版的合約都是線上），不改資料列。
ALTER TABLE org.contracts
  ALTER COLUMN signing_method DROP DEFAULT,
  ALTER COLUMN signing_method DROP NOT NULL;
