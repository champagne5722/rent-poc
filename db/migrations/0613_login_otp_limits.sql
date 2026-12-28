-- 登入驗證碼：猜錯的次數跨驗證碼累計，寄送與猜錯都分來源計算
--
-- 之前：猜錯的次數記在每一組驗證碼上，重新要一組就歸零，所以沒有累計上限；新的一組寄出時舊的一律作廢，
-- 而且寄送間隔只看 email，別人替同一個 email 要碼，本人手上那一組就失效，本人也要不到新的。
-- 現在（規則在 src/lib/auth/otp-rules.ts，數字在 src/lib/auth/config.ts）：
--   - control.login_otps 多記寄送的來源。間隔看同一個 email 加同一個來源，同一個來源另有每小時的總數上限。新的一組不作廢舊的。
--   - control.login_otp_failures 記每一次猜錯（email、來源、時間）。上限分三個桶：同一個 email 加同一個來源、同一個 email、同一個來源。
-- 來源只存雜湊（HMAC，金鑰在應用程式），不存位址。兩張表的舊列都由應用程式在寄送時順手清除（保留一天）。
-- login_otps.attempts 不再使用，留著不刪（既有的列與舊版程式都還讀得到）。

ALTER TABLE control.login_otps ADD COLUMN source text CHECK (source IS NULL OR source ~ '^[0-9a-f]{64}$');

-- 同一個來源最近寄出的時間與總數
CREATE INDEX login_otps_source_idx ON control.login_otps (source, created_at DESC) WHERE source IS NOT NULL;

-- login_otp_failures：猜錯的紀錄。只在這個 email 有還有效的驗證碼時才記
CREATE TABLE control.login_otp_failures (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  email      text NOT NULL CHECK (email = lower(btrim(email))),
  source     text NOT NULL CHECK (source ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL
);

CREATE INDEX login_otp_failures_email_idx ON control.login_otp_failures (email, created_at DESC);

CREATE INDEX login_otp_failures_source_idx ON control.login_otp_failures (source, created_at DESC);

REVOKE ALL ON control.login_otp_failures FROM PUBLIC, app_rw;

GRANT SELECT, INSERT, DELETE ON control.login_otp_failures TO app_rw;
