-- 補示範資料的登入閘門（#1252，ADR-0115 的「補示範資料的登入」）。
-- 這裡的「閘門」指開關種子登入的兩個資料庫函式，和流程檢查的閘門無關。
-- 種子的角色 demo_seeder 平常不能登入、沒有密碼。補資料的專用身分只能呼叫這裡的兩個函式：
--   demo_backfill.open_seeder_login()   換一組隨機密碼、開放登入，密碼 3 小時後失效。回傳密碼
--   demo_backfill.close_seeder_login()  收回登入、清掉密碼
-- 為什麼不讓專用身分直接當種子：時間規則只認 session_user = 'demo_seeder'（control.clock_ok），
-- 而 Cloud SQL 的 IAM 登入名稱必須是 service account 的名稱，不能是 demo_seeder。放寬時間規則的影響比這兩個函式大。
--
-- 這個檔案不在 db/migrations，正式環境的部署不得執行它（demo-seeder-absent.test.ts 掃描確認）。
-- 由 scripts/db/create-demo-backfill-gate.mjs 執行：用建立 demo_seeder 的管理者身分，連到 postgres 資料庫，不是業務資料庫。
-- 角色是整個執行個體共用的，所以在哪個資料庫都改得到；放在業務資料庫之外，清空重建不會弄丟它，專用身分也不需要業務資料庫的任何權限。
-- 執行前必須設定 demo_backfill.login_role（專用身分的登入名稱，含專案 ID，所以不寫在這裡）。可重複執行。
DO $$
DECLARE
  v_login text := current_setting('demo_backfill.login_role');
  v_extra text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'demo_seeder') THEN
    RAISE EXCEPTION '沒有種子的角色 demo_seeder，先建立它';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = v_login) THEN
    RAISE EXCEPTION '沒有補資料的專用資料庫使用者，先建立它';
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = v_login AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION '補資料的專用資料庫使用者不得有 SUPERUSER、BYPASSRLS、CREATEROLE、CREATEDB、REPLICATION';
  END IF;
  -- Cloud SQL 自動把 service account 的使用者加進 cloudsqliamserviceaccount，那是登入方式的標記
  SELECT string_agg(g.rolname, '、' ORDER BY g.rolname) INTO v_extra
    FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
   WHERE r.rolname = v_login AND g.rolname <> 'cloudsqliamserviceaccount';
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION '補資料的專用資料庫使用者不得是其他角色的成員：%', v_extra;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS demo_backfill;
REVOKE ALL ON SCHEMA demo_backfill FROM PUBLIC;

CREATE OR REPLACE FUNCTION demo_backfill.open_seeder_login() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  -- 兩個隨機 UUID，共 244 位元的亂數。密碼由資料庫產生，不經過呼叫端的 SQL 文字
  v_password text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  -- 3 小時大於 workflow 補資料步驟的上限 150 分鐘：執行中會重新連線，密碼不能先失效。
  -- 每呼叫一次就重新計算 3 小時，失效也不會切斷已經建立的連線，所以這不是專用身分被盜用時的上限（docs/deployment.md 的「剩下的風險」）
  EXECUTE format('ALTER ROLE demo_seeder LOGIN PASSWORD %L VALID UNTIL %L', v_password, now() + interval '3 hours');
  RETURN v_password;
END
$$;

CREATE OR REPLACE FUNCTION demo_backfill.close_seeder_login() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- 效期改回不限：清空重建與切換 wizard 會另外設密碼，不能被這裡留下的過去時間擋住
  ALTER ROLE demo_seeder NOLOGIN PASSWORD NULL VALID UNTIL 'infinity';
END
$$;

REVOKE ALL ON FUNCTION demo_backfill.open_seeder_login(), demo_backfill.close_seeder_login() FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA demo_backfill TO %I', current_setting('demo_backfill.login_role'));
  EXECUTE format('GRANT EXECUTE ON FUNCTION demo_backfill.open_seeder_login(), demo_backfill.close_seeder_login() TO %I', current_setting('demo_backfill.login_role'));
END
$$;

-- 裝好就關門：之前留下的長期密碼從這裡開始失效。同時確認管理者改得動種子的角色（改不動時安裝失敗）
SELECT demo_backfill.close_seeder_login();
