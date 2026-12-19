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
     WHERE rolname IN ('app_owner', 'app_rw', 'audit_owner', 'vault_owner')
       AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
  ) THEN
    RAISE EXCEPTION 'app_owner、app_rw、audit_owner、vault_owner 不得有 SUPERUSER、BYPASSRLS、CREATEROLE、CREATEDB';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('audit_owner', 'vault_owner', 'break_glass') AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'audit_owner、vault_owner、break_glass 必須是 NOLOGIN';
  END IF;
END
$$;

-- 非 superuser 的管理者（Cloud SQL 的 postgres）要先成為這些角色的成員，才能指定擁有者與設預設權限。
-- 已經是成員（可以 SET ROLE）就不再授權：角色是整個伺服器的，清空資料庫重建時它們還在，
-- 而第一次授權之後管理者沒有這些角色的 ADMIN 選項，重新授權會被拒絕（#860）。
DO $$
DECLARE
  r text;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    FOREACH r IN ARRAY ARRAY['app_owner', 'audit_owner', 'vault_owner'] LOOP
      IF NOT EXISTS (
        SELECT FROM pg_auth_members m
          JOIN pg_roles g ON g.oid = m.roleid
          JOIN pg_roles u ON u.oid = m.member
         WHERE g.rolname = r AND u.rolname = current_user AND m.set_option
      ) THEN
        EXECUTE format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', r, current_user);
      END IF;
    END LOOP;
  END IF;
END
$$;

-- app_owner 要能 SET ROLE 成 audit_owner 與 vault_owner，MIL-82 等票的 migration 才建得出 audit、vault 的函式。
-- 已經有 SET 的成員資格就不再授權，理由同上
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['audit_owner', 'vault_owner'] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_auth_members m
        JOIN pg_roles g ON g.oid = m.roleid
        JOIN pg_roles u ON u.oid = m.member
       WHERE g.rolname = r AND u.rolname = 'app_owner' AND m.set_option
    ) THEN
      EXECUTE format('GRANT %I TO app_owner WITH INHERIT FALSE, SET TRUE', r);
    END IF;
  END LOOP;
END
$$;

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

-- 4. 時間的規則（#856，ADR-0115）---------------------------------------------
-- 網站的請求不得寫入過去或未來的時間，只有示範資料的種子能寫回溯的時間。
--
-- 種子的身分是資料庫角色 demo_seeder（session_user）。這個角色不在 migration 建立：migration 在每個環境都會跑，
-- 建在這裡等於正式環境也有。它由開發、測試與示範站的建置步驟建立（做法見 ADR-0115），正式環境的部署不建立。
-- 角色不存在時，下面的函式永遠走「網站」的規則。app_rw 不是它的成員，也不得取得它的權限。
-- 判斷用 session_user，不用 current_user、set_config 的設定值或 pg_has_role：
--   SET ROLE、SET LOCAL 與定義者函式都改不了 session_user；超級使用者對任何角色都是 pg_has_role 的成員，會把維運身分誤判成種子。
--
-- 函式：
--   control.clock_ok(p_now)               true：p_now 不為空，而且與資料庫時間相差不超過 300 秒，或呼叫者是 demo_seeder。不寫任何東西，唯讀函式也能用。
--   control.require_clock(p_now)          p_now 不為空而且 clock_ok 是 false 時丟 22023。唯讀函式用。
--   control.note_demo_write(kind, at)     呼叫者是 demo_seeder 時，在稽核鏈寫「demo_seed.write」：實際寫入的時間（clock_timestamp()）與帶入的時間。其他身分什麼都不做。
--   control.require_clock_w(p_now, kind)  require_clock 加 note_demo_write。會寫入的函式用（VOLATILE）。
--   control.require_today(p_today)        日期參數：網站的身分只收資料庫的今天（台北時間，現在前後 300 秒落在的日期）。種子不受限。require_today_w 另在稽核鏈記一筆。
--   control.require_provider_time(at, since, kind)  服務商事件的時間：不得早於簽署任務建立（since），不得晚於資料庫時間 300 秒。since 是空值時退回 5 分鐘規則。
--   control.clock_now()                   「現在」。種子在交易內設 app.clock_at 時回那個值，其他身分永遠回資料庫時間。給沒有時間參數、讀取當下判定的函式用（申請接受 30 天後失效）。
-- 規則寫進每個收時間或日期參數（date、timestamp、timestamptz）的函式。src/lib/pg/clock-window.test.ts 用系統目錄檢查，漏了會失敗。

SET LOCAL ROLE app_owner;

CREATE FUNCTION control.clock_ok(p_now timestamptz) RETURNS boolean
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_now IS NOT NULL AND (abs(extract(epoch FROM (p_now - clock_timestamp()))) <= 300 OR session_user = 'demo_seeder')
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

CREATE FUNCTION control.note_demo_write(p_kind text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF session_user <> 'demo_seeder' OR p_at IS NULL THEN
    RETURN;
  END IF;
  PERFORM audit.append('demo_seed.write', NULL, NULL,
    jsonb_build_object('kind', p_kind, 'injected_at', p_at, 'written_at', clock_timestamp()));
END
$$;

CREATE FUNCTION control.require_clock_w(p_now timestamptz, p_kind text) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM control.require_clock(p_now);
  PERFORM control.note_demo_write(p_kind, p_now);
END
$$;

CREATE FUNCTION control.clock_now() RETURNS timestamptz
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN session_user = 'demo_seeder' AND nullif(current_setting('app.clock_at', true), '') IS NOT NULL
      THEN current_setting('app.clock_at', true)::timestamptz
    ELSE now()
  END
$$;

-- 日期參數（p_today）：資料庫的「今天」是台北時間的日期。網站的身分只收「現在前後 300 秒」落在的那一天或兩天，
-- 所以跨午夜的請求不會被誤擋，也不能帶任意的日期。種子的身分不受限。
CREATE FUNCTION control.require_today(p_today date) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_today IS NULL OR session_user = 'demo_seeder' THEN
    RETURN;
  END IF;
  IF p_today NOT IN (((clock_timestamp() - interval '300 seconds') AT TIME ZONE 'Asia/Taipei')::date,
                     ((clock_timestamp() + interval '300 seconds') AT TIME ZONE 'Asia/Taipei')::date) THEN
    RAISE EXCEPTION 'p_today 必須是資料庫的今天（台北時間）' USING ERRCODE = '22023';
  END IF;
END
$$;

CREATE FUNCTION control.require_today_w(p_today date, p_kind text) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM control.require_today(p_today);
  -- 日期當成台北時間當天中午記進稽核鏈，與種子其他的帶入時間同一種格式
  IF p_today IS NOT NULL THEN
    PERFORM control.note_demo_write(p_kind, (p_today::text || ' 12:00:00+08')::timestamptz);
  END IF;
END
$$;

-- 服務商事件的時間（簽署、完成、拒簽、撤回、簽署人的簽署時間、失效紀錄的事件時間）。
-- 這些時間來自簽署服務商，重送時可能比現在早很多（webhook 有驗簽），所以不套用 5 分鐘的過去界線。
-- 界線改成：不得早於 p_since 前 60 秒（容差），不得晚於資料庫時間 300 秒。p_since 由 org.sign_task_floor 給：簽署任務、合約或文件、案件三者建立時間中最晚的。
-- p_since 是空值（找不到簽署任務，例如沒有任務編號的舊合約手動撤回）時，退回一般的 5 分鐘規則。
-- 種子的身分不受界線限制，但記在稽核鏈。
CREATE FUNCTION control.require_provider_time(p_at timestamptz, p_since timestamptz, p_kind text) RETURNS void
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_at IS NULL THEN
    RETURN;
  END IF;
  IF p_since IS NULL THEN
    PERFORM control.require_clock_w(p_at, p_kind);
    RETURN;
  END IF;
  IF session_user = 'demo_seeder' THEN
    PERFORM control.note_demo_write(p_kind, p_at);
    RETURN;
  END IF;
  -- 下界留 60 秒容差：服務商的時鐘與平台的時鐘有誤差，事件時間可能比平台記下的任務建立時間早幾秒（ADR-0115 補充 8）
  IF p_at < p_since - interval '60 seconds' OR p_at > clock_timestamp() + interval '300 seconds' THEN
    RAISE EXCEPTION '服務商事件的時間不得早於簽署任務建立，也不得晚於資料庫時間 5 分鐘' USING ERRCODE = '22023';
  END IF;
END
$$;

-- 觸發器用：列的 created_at 是請求當下寫的時間（合約的建立與送簽歷程、簽署任務的建立），不是服務商傳來的事件時間。
-- 更新時只在 created_at 改變時檢查（UPDATE OF created_at 在欄位出現在 SET 清單時就觸發）。
-- 服務商事件的時間（簽署與完成的歷程、簽署人的簽署時間）不掛這個觸發器：那是 webhook 帶來的事件時間，重送時可能比現在早很多（webhook 有驗簽），
-- 它們改掛 control.require_provider_time 的觸發器（org.contract_events、org.signers、org.signing_lapses）。
CREATE FUNCTION control.guard_row_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
      RETURN NEW;
    END IF;
  END IF;
  PERFORM control.require_clock_w(NEW.created_at, TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME);
  RETURN NEW;
END
$$;

-- 觸發器用：同一列有好幾個時間欄位時（org.cases 的 created_at 與 updated_at、org.case_events 的 occurred_at 等），
-- 觸發器的參數（CREATE TRIGGER ... EXECUTE FUNCTION control.guard_row_cols('created_at', 'updated_at')）列出要檢查的欄位。
-- 每個欄位都照 5 分鐘規則（control.require_clock_w）。更新時只檢查值有變的欄位。種子的身分不受限，並記在稽核鏈。
-- 欄位用 to_jsonb(NEW) 取值，所以同一個函式可以掛在任何表上。這些欄位都是 timestamptz，值沒有改變就不檢查。
CREATE FUNCTION control.guard_row_cols() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_col text;
  v_new timestamptz;
BEGIN
  FOREACH v_col IN ARRAY TG_ARGV LOOP
    -- 欄名拼錯時 to_jsonb 取到 NULL，檢查會靜默放行，所以先確認欄位存在
    IF NOT (to_jsonb(NEW) ? v_col) THEN
      RAISE EXCEPTION 'guard_row_cols：表 % 沒有欄位 %', TG_TABLE_NAME, v_col;
    END IF;
    v_new := (to_jsonb(NEW) ->> v_col)::timestamptz;
    IF TG_OP = 'UPDATE' AND v_new IS NOT DISTINCT FROM (to_jsonb(OLD) ->> v_col)::timestamptz THEN
      CONTINUE;
    END IF;
    PERFORM control.require_clock_w(v_new, TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME || '.' || v_col);
  END LOOP;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION control.clock_ok(timestamptz), control.require_clock(timestamptz), control.note_demo_write(text, timestamptz),
  control.require_clock_w(timestamptz, text), control.clock_now(), control.guard_row_time(), control.guard_row_cols(),
  control.require_today(date), control.require_today_w(date, text), control.require_provider_time(timestamptz, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.clock_ok(timestamptz), control.require_clock(timestamptz), control.note_demo_write(text, timestamptz),
  control.require_clock_w(timestamptz, text), control.clock_now(), control.guard_row_time(), control.guard_row_cols(),
  control.require_today(date), control.require_today_w(date, text), control.require_provider_time(timestamptz, timestamptz, text) TO app_rw;

RESET ROLE;
