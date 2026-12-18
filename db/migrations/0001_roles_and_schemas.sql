-- 角色、五區 schema 與權限骨架（MIL-79，ADR-0012 決議 3、4）。
-- 由管理者身分執行（PGlite 的 postgres、CI 容器的 postgres、Cloud SQL 的 postgres）。
-- 之後的 migration 由 runner 以 runAs=app_owner 執行，物件自動歸 app_owner。
--
-- 角色不設密碼。需要登入的角色（app_owner、app_rw）由維運人員用 ALTER ROLE ... PASSWORD 設定。
-- 沒有任何角色加 BYPASSRLS，break_glass 例外，見下方。

-- 1. 角色 -----------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_owner') THEN
    CREATE ROLE app_owner LOGIN;   -- CI 與部署用它跑 migration，應用程式不得持有
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw LOGIN;      -- 應用程式與 worker
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_seed') THEN
    -- 示範資料的種子（#856）。權限與 app_rw 相同，差別只有一個：資料庫函式只對它收過去或未來的時間（control.clock_ok，本檔第 4 節）。
    -- 預設不能登入。只有示範環境由維運人員用 ALTER ROLE ... LOGIN PASSWORD 開啟，正式環境不開。網站與 worker 不得持有。
    CREATE ROLE app_seed NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'audit_owner') THEN
    CREATE ROLE audit_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vault_owner') THEN
    CREATE ROLE vault_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'break_glass') THEN
    -- 只有 superuser 能建立 BYPASSRLS 角色。Cloud SQL 的 postgres 不是 superuser，
    -- 所以那裡的 break_glass 沒有 BYPASSRLS，替代做法由 MIL-89 與 MIL-92 決定。
    IF (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
      CREATE ROLE break_glass NOLOGIN BYPASSRLS;
    ELSE
      RAISE NOTICE 'break_glass 沒有 BYPASSRLS：目前身分 % 不是 superuser', current_user;
      CREATE ROLE break_glass NOLOGIN;
    END IF;
  END IF;

  -- 角色若先被手動建立，確認它沒有多餘的權力（陷阱 1）
  IF EXISTS (
    SELECT FROM pg_roles
     WHERE rolname IN ('app_owner', 'app_rw', 'app_seed', 'audit_owner', 'vault_owner')
       AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
  ) THEN
    RAISE EXCEPTION 'app_owner、app_rw、app_seed、audit_owner、vault_owner 不得有 SUPERUSER、BYPASSRLS、CREATEROLE、CREATEDB';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('audit_owner', 'vault_owner', 'break_glass') AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'audit_owner、vault_owner、break_glass 必須是 NOLOGIN';
  END IF;
END
$$;

-- 非 superuser 的管理者（Cloud SQL 的 postgres）要先成為這些角色的成員，才能指定擁有者與設預設權限
DO $$
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    EXECUTE format('GRANT app_owner, audit_owner, vault_owner TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  END IF;
END
$$;

-- app_seed 繼承 app_rw 的全部權限，不能 SET ROLE 成它（用不到）。app_rw 不是 app_seed 的成員，反向也不成立
GRANT app_rw TO app_seed WITH INHERIT TRUE, SET FALSE;

-- app_owner 要能 SET ROLE 成 audit_owner 與 vault_owner，MIL-82 等票的 migration 才建得出 audit、vault 的函式
GRANT audit_owner, vault_owner TO app_owner WITH INHERIT FALSE, SET TRUE;

-- 2. schema ---------------------------------------------------------------
-- control 在 runner 啟動時已建立（schema_migrations 放在裡面），這裡改擁有者。
-- 順序有講究：非 superuser 的管理者（Cloud SQL）轉移擁有者之後就不能再碰這些物件，
-- 所以後面的 GRANT 與 ALTER DEFAULT PRIVILEGES 都改用各 schema 的擁有者身分執行。
-- 轉移擁有者時，PostgreSQL 要求新擁有者在目標位置有 CREATE，所以暫時授權，檔案結尾收回。
GRANT CREATE ON SCHEMA control TO app_owner;
DO $$ BEGIN EXECUTE format('GRANT CREATE ON DATABASE %I TO app_owner', current_database()); END $$;
ALTER TABLE control.schema_migrations OWNER TO app_owner;
ALTER SCHEMA control OWNER TO app_owner;
CREATE SCHEMA org      AUTHORIZATION app_owner;
CREATE SCHEMA registry AUTHORIZATION app_owner;
CREATE SCHEMA audit    AUTHORIZATION audit_owner;
CREATE SCHEMA vault    AUTHORIZATION vault_owner;

-- 3. 權限 -----------------------------------------------------------------
-- app_rw 對五區都有 USAGE，才解析得到函式名稱。表的權限各區不同，見下。
-- 新表沒有任何預設權限（control、registry、audit、vault），每張表的建立者
-- （含其他線的 migration）自己 REVOKE 與 GRANT，逐表授予。
-- 函式預設不開放給 PUBLIC。SECURITY DEFINER 函式要明確 GRANT EXECUTE 給 app_rw。

SET LOCAL ROLE app_owner;
GRANT USAGE ON SCHEMA org, registry, control TO app_rw;
-- control.schema_migrations 只給 app_owner
REVOKE ALL ON control.schema_migrations FROM PUBLIC, app_rw;
-- org：每張表都掛 RLS，所以 app_rw 預設有 DML，隔離靠 RLS 政策
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA org
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE app_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;

SET LOCAL ROLE audit_owner;
GRANT USAGE ON SCHEMA audit TO app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE audit_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;

SET LOCAL ROLE vault_owner;
GRANT USAGE ON SCHEMA vault TO app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE vault_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;

-- public schema 不給任何人建物件
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- 收回暫時的資料庫層級 CREATE。app_owner 之後只在自己擁有的 schema 內建物件
DO $$ BEGIN EXECUTE format('REVOKE CREATE ON DATABASE %I FROM app_owner', current_database()); END $$;

-- 4. 時間的規則（#856）---------------------------------------------------------
-- 網站的請求不得寫入過去或未來的時間，只有種子能寫回溯的時間。
--
-- 為什麼：資料庫函式收呼叫端的時間（p_now）。簽署、申請失效與刊登的時間有法律效果，
-- 請求如果能傳過去的時間，已失效的申請能「復活」，申請的期限能被延長，送簽與簽署的先後能被改寫。
-- 示範資料要寫過去的時間，所以規則是「一般身分只收資料庫時間前後 5 分鐘內的值，種子的身分不受限」。
--
-- 種子的身分是 session_user = 'app_seed'（上方建立，繼承 app_rw 的權限，預設不能登入）。
-- 判斷用 session_user，不用 current_user，也不用 set_config 的設定值：
--   - session_user 只能由登入決定，SET ROLE、SET LOCAL 與定義者函式都改不了它。
--   - app_rw 與 app_seed 之間沒有成員關係，網站拿到的連線不可能變成 app_seed。
-- 不用 pg_has_role：superuser 對任何角色都是成員，測試與維運身分會誤判成種子。
--
-- 四個函式：
--   control.clock_ok(p_now)      回 true 的條件：p_now 不為空，而且與資料庫時間相差不超過 300 秒，或呼叫者是種子。
--   control.require_clock(p_now) p_now 不為空而且 clock_ok 是 false 時丟 22023。p_now 為空時不丟，空值由各函式自己的檢查處理。
--   control.clock_now()          「現在」。種子在交易內設 app.clock_at 時回那個值，其他身分永遠回資料庫時間（now()）。
--                                給沒有時間參數、讀取當下判定的函式用，例如申請接受 30 天後失效。
--   control.is_seed_session()    呼叫者是不是種子。
-- 這四個函式不讀任何表，不是定義者函式。app_rw 與 app_seed 能執行。
--
-- 規則寫進每個收 p_now 的函式（0080、0090、0130、0311、0312、0325）。
-- src/lib/pg/clock-window.test.ts 用系統目錄檢查：app_rw 能執行而且有 p_now 或 p_at 參數的函式，本文必須呼叫 require_clock 或 clock_ok。
-- 新增這類函式漏了這一步，測試會失敗。

SET LOCAL ROLE app_owner;

CREATE FUNCTION control.is_seed_session() RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT session_user = 'app_seed'
$$;

CREATE FUNCTION control.clock_ok(p_now timestamptz) RETURNS boolean
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_now IS NOT NULL AND (abs(extract(epoch FROM (p_now - clock_timestamp()))) <= 300 OR session_user = 'app_seed')
$$;

CREATE FUNCTION control.require_clock(p_now timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_now IS NOT NULL AND NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;
END
$$;

CREATE FUNCTION control.clock_now() RETURNS timestamptz
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN session_user = 'app_seed' AND nullif(current_setting('app.clock_at', true), '') IS NOT NULL
      THEN current_setting('app.clock_at', true)::timestamptz
    ELSE now()
  END
$$;

REVOKE ALL ON FUNCTION control.is_seed_session(), control.clock_ok(timestamptz), control.require_clock(timestamptz), control.clock_now() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.is_seed_session(), control.clock_ok(timestamptz), control.require_clock(timestamptz), control.clock_now() TO app_rw;

RESET ROLE;
