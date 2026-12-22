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
-- 選過之後沒有任何路徑會寫回 NULL，所以離開草稿的合約一定有值。
ALTER TABLE org.contracts
  ALTER COLUMN signing_method DROP DEFAULT,
  ALTER COLUMN signing_method DROP NOT NULL;
