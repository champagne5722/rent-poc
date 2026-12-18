-- 示範資料的種子角色 demo_seeder（#856，ADR-0115）。
-- 這個檔案不在 db/migrations：migration 在每個環境都會執行，角色建在那裡，正式環境也會有。
-- 只有開發、測試與示範站的建置步驟執行它：
--   - scripts/db/create-demo-seeder.mjs（示範站與本機開發，用管理者身分連線）
--   - src/lib/pg/test-harness.ts 的 createTestDb（測試）
-- 正式環境的部署（deploy/、.github/workflows、正式環境用的腳本）不得執行它，src/lib/pg/demo-seeder-absent.test.ts 掃描確認。
--
-- demo_seeder 的權限等同 app_rw（成員，繼承），差別只有一項：資料庫函式只對它收過去與未來的時間（control.clock_ok，db/migrations/0001）。
-- 種子的權限不得大於網站：migration 裡用 current_user 判斷「這是應用程式的寫入」的觸發器
-- （0030 guard_property_origin、0085 guard_property_source、0120 forbid_direct_org_form_insert、0310 case_links_guard）
-- 一律寫 current_user IN ('app_rw', 'demo_seeder')，src/lib/pg/seeder-parity.test.ts 逐一驗證。新增這類判斷時照同一個寫法。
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

-- 授權之前先檢查：app_rw 已經是 demo_seeder 的成員時（有人先做了 GRANT demo_seeder TO app_rw），
-- 後面的 GRANT 會被 PostgreSQL 的循環授權檢查擋下，錯誤訊息看不出原因。先用明確的訊息停下來。
DO $$
BEGIN
  IF pg_has_role('app_rw', 'demo_seeder', 'member') THEN
    RAISE EXCEPTION 'app_rw 不得是 demo_seeder 的成員（網站的連線能 SET ROLE 成種子的身分）';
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
