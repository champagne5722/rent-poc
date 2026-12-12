-- 草稿的簽署方式（#785）：建約精靈在第 1 步選線上或紙本，草稿存起來，中斷後續作時沿用。
-- 由 runner 以 app_owner 執行。
--
-- 為什麼不放在 fields：fields 有改動時，觸發器 contracts_review_delivery_guard 會清空交付日（0121 規則 c）。
-- 簽署方式不是契約內容，換方式不該讓業者重記交付日，所以另開一個欄位。
-- 只是草稿的偏好：送簽時用哪一種仍以送簽請求的 method 為準（MIL-250），這個欄位不參與送簽的判斷。
--
-- 沒有新表、沒有新函式。不改任何既有的政策與授權：app_rw 對 org.contracts 原本就有 UPDATE，新欄位沿用。

ALTER TABLE org.contracts
  ADD COLUMN signing_method text NOT NULL DEFAULT 'online'
  CONSTRAINT contracts_signing_method_valid CHECK (signing_method IN ('online', 'paper'));
