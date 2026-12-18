-- 示範資料的種子角色 demo_seeder（#856，ADR-0115）。
-- 這個檔案不在 db/migrations：migration 在每個環境都會執行，角色建在那裡，正式環境也會有。
-- 只有開發、測試與示範站的建置步驟執行它：
--   - scripts/db/create-demo-seeder.mjs（示範站與本機開發，用管理者身分連線）
--   - src/lib/pg/test-harness.ts 的 createTestDb（測試）
-- 正式環境的部署（deploy/、.github/workflows、正式環境用的腳本）不得執行它，src/lib/pg/demo-seeder-absent.test.ts 掃描確認。
--
-- demo_seeder 的權限等同 app_rw（成員，繼承），差別只有一項：資料庫函式只對它收過去與未來的時間（control.clock_ok，db/migrations/0001）。
-- app_rw 不是它的成員，也不得取得它的權限。不可 SET ROLE 成 app_rw。可重複執行。
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'demo_seeder') THEN
    CREATE ROLE demo_seeder NOLOGIN;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'demo_seeder' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
    RAISE EXCEPTION 'demo_seeder 不得有 SUPERUSER、BYPASSRLS、CREATEROLE、CREATEDB';
  END IF;
END
$$;

GRANT app_rw TO demo_seeder WITH INHERIT TRUE, SET FALSE;

-- 建立後檢查成員關係（#856 審查）：
--   app_rw 不得是 demo_seeder 的成員（直接或間接），否則網站的連線能 SET ROLE 成種子的身分。
--   demo_seeder 只能是 app_rw 的成員，不得是任何其他角色的成員，否則它的權限會超出 app_rw。
-- 不符時丟例外，建置步驟失敗。
DO $$
DECLARE
  v_extra text;
BEGIN
  IF pg_has_role('app_rw', 'demo_seeder', 'member') THEN
    RAISE EXCEPTION 'app_rw 不得是 demo_seeder 的成員';
  END IF;
  SELECT string_agg(g.rolname, '、' ORDER BY g.rolname) INTO v_extra
    FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid
    JOIN pg_roles r ON r.oid = m.member
   WHERE r.rolname = 'demo_seeder' AND g.rolname <> 'app_rw';
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'demo_seeder 不得是 app_rw 以外角色的成員：%', v_extra;
  END IF;
END
$$;
