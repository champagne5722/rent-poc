-- 登入驗證碼：每一組記下自己的位數
--
-- 同一個 email 在 24 小時內累計猜錯到門檻後，新寄出的碼改用較長的位數（src/lib/auth/config.ts）。累計取自既有的 attempts，
-- 不另開表，所以前一版程式與這一版程式記的是同一份次數。
-- 只加一欄且有預設值：前一版程式的 INSERT 沒有寫這一欄，得到 6，正是它發的位數。既有的列也是 6 碼。
ALTER TABLE control.login_otps
  ADD COLUMN code_length smallint NOT NULL DEFAULT 6 CHECK (code_length BETWEEN 6 AND 10);
