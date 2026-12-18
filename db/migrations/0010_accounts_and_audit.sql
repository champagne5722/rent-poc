-- 組織、帳號、營運端與稽核
--
-- - 組織、自然人、帳號、登入工作階段、組織邀請（control）。
-- - 營運端的部門、角色、員工與邀請，含平台預設資料（control）。
-- - 稽核鏈與每日錨定（audit，歸 audit_owner）。
-- - webhook 收件匣、計時器冪等紀錄（control）與個資告知同意紀錄（org）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- control.orgs 與種子組織（MIL-79，ADR-0012 決議 3、ADR-0022 決議 4）。
-- control 不掛組織 RLS，權限逐表授予。

-- 欄位
CREATE TABLE control.orgs (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  name       text NOT NULL,
  -- 平台組織的標示（ADR-0111 決議 5）。組織沒有種類：同一個組織得同時持有資產，也替別人代管。
  -- 管理方由執業主體推導（registry.org_has_practice_entity、ADR-0093 決議 11），屋主是任何持有資產的組織
  is_platform boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  org_form   text,
  CONSTRAINT orgs_org_form_valid CHECK (org_form IS NULL OR org_form IN ('individual', 'family', 'corporate')),
  CONSTRAINT orgs_platform_has_no_form CHECK (NOT is_platform OR org_form IS NULL)
);

-- 平台組織只有一個
CREATE UNIQUE INDEX orgs_one_platform ON control.orgs (is_platform) WHERE is_platform;

REVOKE ALL ON control.orgs FROM PUBLIC;

GRANT SELECT ON control.orgs TO app_rw;

-- 平台組織：持有沒有組織脈絡的稽核事件（ADR-0019 決議 2）。ID 固定，讓營運者的成員資格與測試能指到它
-- （時間部分全 0，排序在所有真實 ULID 之前）。原本的預設組織已拿掉（ADR-0111 決議 4，#855 丙段）。
INSERT INTO control.orgs (id, name, is_platform) VALUES ('00000000000000000000000001', '平台', true)
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 登入與 session（MIL-103，ADR-0022）。
-- control 不掛組織 RLS，權限逐表授予（ADR-0012 決議 3），
-- 所以這裡每張表都自己 REVOKE 與 GRANT。

-- parties：自然人。以 email 為唯一鍵
-- 承租人在登入前就可能有 party（送簽時依乙方 email 建立，MIL-115），所以 party 不等於帳號。
-- email 一律存小寫且去掉前後空白，比對時不再轉換。
CREATE TABLE control.parties (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  email        text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND email ~ '^[^@\s]+@[^@\s]+$'),
  display_name text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- users：有登入能力的帳號。一個 party 最多一個帳號
CREATE TABLE control.users (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  party_id   text NOT NULL UNIQUE REFERENCES control.parties (id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- org_memberships：帳號與組織的成員關係
-- 角色只有三種（ADR-0022 決議 5）。平台營運者是平台組織的成員，不另設角色。
CREATE TABLE control.org_memberships (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES control.orgs (id),
  user_id    text NOT NULL REFERENCES control.users (id),
  role       text NOT NULL CHECK (role IN ('admin', 'staff', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);

CREATE INDEX org_memberships_user_idx ON control.org_memberships (user_id);

-- sessions：伺服器端 session（ADR-0022 決議 2）
-- cookie 只放隨機 token，這裡只存它的 SHA-256。token 有 256 位元亂度，不需要加鹽或慢雜湊。
-- identity_kind 是目前身分，空值代表帳號還沒有任何可用身分（MIL-106 的建組織流程接手）。
--   org：identity_org_id 是屋主或執業主體組織。
--   operator：帳號是平台組織成員，目標組織與工單號由審核台的動作另外帶。
--   party：承租人，以案件成員關係讀資料。
CREATE TABLE control.sessions (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  token_hash      text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id         text NOT NULL REFERENCES control.users (id) ON DELETE CASCADE,
  identity_kind   text CHECK (identity_kind IN ('org', 'party', 'operator')),
  identity_org_id text REFERENCES control.orgs (id),
  -- Phase 1 全部帳號都是等級 1（ADR-0022 決議 8）
  identity_level  smallint NOT NULL DEFAULT 1 CHECK (identity_level >= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  CHECK (
    (identity_kind IS NULL AND identity_org_id IS NULL)
    OR (identity_kind = 'org' AND identity_org_id IS NOT NULL)
    OR (identity_kind IN ('party', 'operator') AND identity_org_id IS NULL)
  ),
  CHECK (expires_at > created_at)
);

CREATE INDEX sessions_user_idx ON control.sessions (user_id);

CREATE INDEX sessions_org_idx ON control.sessions (identity_org_id) WHERE identity_org_id IS NOT NULL;

-- login_otps：一次性驗證碼
-- 只存雜湊（HMAC-SHA256，金鑰在應用程式環境變數，不在資料庫）。用過、作廢或過期的列留著，
-- 供每分鐘一次的頻率判斷，由應用程式定期清除。
CREATE TABLE control.login_otps (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  email       text NOT NULL CHECK (email = lower(btrim(email))),
  code_hash   text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at)
);

CREATE INDEX login_otps_email_idx ON control.login_otps (email, created_at DESC);

-- 權限
REVOKE ALL ON control.parties, control.users, control.org_memberships, control.sessions, control.login_otps
  FROM PUBLIC, app_rw;

GRANT SELECT, INSERT ON control.parties TO app_rw;

GRANT SELECT, INSERT ON control.users TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.org_memberships TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.sessions TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.login_otps TO app_rw;

-- ============================================================================
-- 建立組織、邀請成員（MIL-106，ADR-0022 決議 4、5）。
--
-- 1. 建組織：登入後第一次選「我是屋主」或「我是經理人」時，由應用程式在同一個交易寫入 orgs 與第一位 admin。
-- 只開 INSERT。改名、刪除組織不在這一節的範圍。

GRANT INSERT ON control.orgs TO app_rw;

-- org_invitations：以 email 邀請成員
-- 被邀請者通過驗證碼登入時，待處理的邀請轉成 org_memberships（login-flow）。
-- 帳號不必已存在，所以只存 email，不存 user_id。email 一律小寫且去掉前後空白。
-- 已接受的列留著當紀錄；待處理的列可以由 admin 撤銷（刪除）。
CREATE TABLE control.org_invitations (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id             text NOT NULL REFERENCES control.orgs (id),
  email              text NOT NULL CHECK (email = lower(btrim(email)) AND email ~ '^[^@\s]+@[^@\s]+$'),
  role               text NOT NULL CHECK (role IN ('admin', 'staff', 'viewer')),
  invited_by_user_id text NOT NULL REFERENCES control.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  accepted_at        timestamptz
);

-- 同一個組織對同一個 email 同時只有一筆待處理的邀請
CREATE UNIQUE INDEX org_invitations_pending_unique ON control.org_invitations (org_id, email) WHERE accepted_at IS NULL;

-- 登入時依 email 找待處理的邀請
CREATE INDEX org_invitations_pending_email ON control.org_invitations (email) WHERE accepted_at IS NULL;

REVOKE ALL ON control.org_invitations FROM PUBLIC, app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.org_invitations TO app_rw;

-- ============================================================================
-- 營運端的部門、角色、員工與邀請（#397，ADR-0091 決議 7、8）。
-- control 不掛組織 RLS，權限逐表授予（ADR-0012 決議 3），所以每張表自己 REVOKE 與 GRANT。
-- 只新增表與預設資料，不改任何既有判斷。登入、session 與 middleware 由後續的票接手。
--
-- 設計：
-- - 部門只用來分類與篩選，角色決定權限。部門的預設角色只用來在邀請畫面預先勾選。
-- - 員工的權限是所有角色的功能單元的聯集。功能單元由程式常數定義（src/lib/ops-rbac/function-units.ts），
--   這裡只存 key，不加 CHECK，新功能上線時不必改結構。結構性測試確認對應只引用清單內的 key。
-- - 員工狀態三種值：邀請中是 ops_invitations 的 pending，啟用與停用在 ops_staff.status。
-- - 員工不刪除，稽核事件要保留員工 ID，所以 app_rw 沒有 DELETE。員工姓名存在 control.parties。

-- 角色
CREATE TABLE control.ops_roles (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  name       text NOT NULL UNIQUE CHECK (name = btrim(name) AND name <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 角色與功能單元的對應
CREATE TABLE control.ops_role_function_units (
  role_id       text NOT NULL REFERENCES control.ops_roles (id) ON DELETE CASCADE,
  function_unit text NOT NULL CHECK (function_unit <> ''),
  PRIMARY KEY (role_id, function_unit)
);

-- 部門
-- 預設角色被刪除時由資料庫拒絕（RESTRICT），與「被任一部門當預設角色的角色，刪除被拒絕」一致。
CREATE TABLE control.ops_departments (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  name            text NOT NULL UNIQUE CHECK (name = btrim(name) AND name <> ''),
  default_role_id text REFERENCES control.ops_roles (id) ON DELETE RESTRICT,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 員工
CREATE TABLE control.ops_staff (
  id            text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  user_id       text NOT NULL UNIQUE REFERENCES control.users (id),
  department_id text NOT NULL REFERENCES control.ops_departments (id) ON DELETE RESTRICT,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  CHECK ((status = 'disabled') = (disabled_at IS NOT NULL))
);

CREATE INDEX ops_staff_department_idx ON control.ops_staff (department_id);

-- 員工與角色的對應
CREATE TABLE control.ops_staff_roles (
  staff_id text NOT NULL REFERENCES control.ops_staff (id),
  role_id  text NOT NULL REFERENCES control.ops_roles (id) ON DELETE RESTRICT,
  PRIMARY KEY (staff_id, role_id)
);

CREATE INDEX ops_staff_roles_role_idx ON control.ops_staff_roles (role_id);

-- 邀請
-- 接受邀請時用 email 與姓名建立帳號與員工，所以兩者都存在這裡。權杖只存 SHA-256。
-- role_ids 存被邀請人接受後得到的角色 ID。陣列不能掛外鍵，刪除角色時由應用程式拒絕待處理邀請引用的角色。
-- 邀請連結失效有兩種：status 不是 pending，或 expires_at 已過。後者不改 status，由讀取時判斷。
CREATE TABLE control.ops_invitations (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  email              text NOT NULL CHECK (email = lower(btrim(email)) AND email ~ '^[^@\s]+@[^@\s]+$'),
  display_name       text NOT NULL CHECK (display_name = btrim(display_name) AND display_name <> ''),
  token_hash         text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at         timestamptz NOT NULL,
  department_id      text NOT NULL REFERENCES control.ops_departments (id) ON DELETE RESTRICT,
  role_ids           text[] NOT NULL CHECK (cardinality(role_ids) >= 1),
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  invited_by_user_id text REFERENCES control.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  accepted_at        timestamptz,
  CHECK ((status = 'accepted') = (accepted_at IS NOT NULL))
);

-- 同一個 email 同時只有一張待處理的邀請
CREATE UNIQUE INDEX ops_invitations_pending_email_idx ON control.ops_invitations (email) WHERE status = 'pending';

CREATE INDEX ops_invitations_department_idx ON control.ops_invitations (department_id);

-- 營運端資料的建立時間是寫入當下的時間，網站不得寫過去或未來的時間（#909，ADR-0115）。
-- UPDATE OF created_at：app_rw 對這些表有 UPDATE（ops_roles 與 ops_departments 另有 DELETE），不擋的話建立後可以改成任意時間
CREATE TRIGGER ops_roles_time_guard BEFORE INSERT OR UPDATE OF created_at ON control.ops_roles
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at');
CREATE TRIGGER ops_departments_time_guard BEFORE INSERT OR UPDATE OF created_at ON control.ops_departments
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at');
CREATE TRIGGER ops_staff_time_guard BEFORE INSERT OR UPDATE OF created_at ON control.ops_staff
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at');
CREATE TRIGGER ops_invitations_time_guard BEFORE INSERT OR UPDATE OF created_at ON control.ops_invitations
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at');

-- 權限
REVOKE ALL ON control.ops_roles, control.ops_role_function_units, control.ops_departments,
  control.ops_staff, control.ops_staff_roles, control.ops_invitations FROM PUBLIC, app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_roles TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_role_function_units TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_departments TO app_rw;

GRANT SELECT, INSERT, UPDATE ON control.ops_staff TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_staff_roles TO app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_invitations TO app_rw;

-- 預設的六個角色與五個部門
-- 這一節可重複執行：ID 固定，ON CONFLICT DO NOTHING 不管衝突在 ID 或名稱。
-- 只有這次新建的角色才寫入功能單元對應，所以已被改權限的預設角色不會被改回去。
-- 已被改名的預設項目以 ID 認得，不會再建一份。
WITH new_roles AS (
  INSERT INTO control.ops_roles (id, name) VALUES
    ('00000000000000000000000R01', '審核人員'),
    ('00000000000000000000000R02', '審核主管'),
    ('00000000000000000000000R03', '客服人員'),
    ('00000000000000000000000R04', '內容維護人員'),
    ('00000000000000000000000R05', '系統管理員'),
    ('00000000000000000000000R06', '主管')
  ON CONFLICT DO NOTHING
  RETURNING id
)
INSERT INTO control.ops_role_function_units (role_id, function_unit)
SELECT m.role_id, m.function_unit
FROM (VALUES
  ('00000000000000000000000R01', 'review.manager.handle'),
  ('00000000000000000000000R01', 'review.ownership.handle'),
  ('00000000000000000000000R02', 'review.manager.handle'),
  ('00000000000000000000000R02', 'review.ownership.handle'),
  ('00000000000000000000000R02', 'review.reassign'),
  ('00000000000000000000000R02', 'review.reopen'),
  ('00000000000000000000000R03', 'support.ticket.handle'),
  ('00000000000000000000000R03', 'support.user.view_basic'),
  ('00000000000000000000000R04', 'content.contract_template.maintain'),
  ('00000000000000000000000R04', 'content.optional_clause.maintain'),
  ('00000000000000000000000R04', 'content.equipment_vocabulary.maintain'),
  ('00000000000000000000000R05', 'admin.staff.manage'),
  ('00000000000000000000000R05', 'admin.department.manage'),
  ('00000000000000000000000R05', 'admin.role.manage'),
  ('00000000000000000000000R05', 'admin.audit.view'),
  ('00000000000000000000000R05', 'dev.design_system.use'),
  ('00000000000000000000000R05', 'dev.system_parameter.use'),
  ('00000000000000000000000R06', 'overview.view'),
  ('00000000000000000000000R06', 'admin.audit.view')
) AS m (role_id, function_unit)
JOIN new_roles r ON r.id = m.role_id;

-- 部門的預設角色在角色仍存在時才寫入，否則留空。審核主管也屬於審核部，但不是預設角色。
INSERT INTO control.ops_departments (id, name, default_role_id)
SELECT d.id, d.name, r.id
FROM (VALUES
  ('00000000000000000000000D01', '審核部', '00000000000000000000000R01'),
  ('00000000000000000000000D02', '客服部', '00000000000000000000000R03'),
  ('00000000000000000000000D03', '營運部', '00000000000000000000000R04'),
  ('00000000000000000000000D04', '資訊部', '00000000000000000000000R05'),
  ('00000000000000000000000D05', '管理部', '00000000000000000000000R06')
) AS d (id, name, default_role_id)
LEFT JOIN control.ops_roles r ON r.id = d.default_role_id
ON CONFLICT DO NOTHING;

-- ============================================================================
-- 稽核紀錄（MIL-82，ADR-0019）。每個組織一條 hash chain，只增不改。
-- audit 的物件要歸 audit_owner，所以先在 app_owner 身分授權 control，
-- 再 SET LOCAL ROLE audit_owner 建表與函式（app_owner 對 audit_owner 有 SET 成員資格，見第一個檔）。
-- 沒有 BYPASSRLS 的角色擁有這些物件，事件表與鏈頭表都 FORCE RLS，audit_owner 有自己的政策。
--
-- 1. control：函式要查平台組織（沒有組織脈絡時寫它的鏈）

GRANT USAGE ON SCHEMA control TO audit_owner;

GRANT SELECT ON control.orgs TO audit_owner;

SET LOCAL ROLE audit_owner;

-- 表
-- 鏈頭：每條鏈一列。app_rw 沒有任何權限，只能經 audit.chain_head() 讀自己那條。
CREATE TABLE audit.chain_heads (
  chain_id   text PRIMARY KEY CHECK (chain_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  seq        bigint NOT NULL CHECK (seq >= 0),
  head_hash  text NOT NULL CHECK (head_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz NOT NULL
);
ALTER TABLE audit.chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.chain_heads FORCE ROW LEVEL SECURITY;

-- 事件。canonical 是寫入當下由資料庫產生的 JSON 文字，雜湊算在這份文字上，驗證時不重新序列化（ADR-0019 決議 4）。
-- 其他欄位是 canonical 內容的拆欄，供查詢使用。verifyChain 會比對兩者是否一致。
CREATE TABLE audit.events (
  chain_id    text   NOT NULL CHECK (chain_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  seq         bigint NOT NULL CHECK (seq >= 1),
  occurred_at timestamptz NOT NULL,
  actor_type  text   NOT NULL CHECK (actor_type IN ('operator', 'party', 'system', 'break_glass')),
  actor_id    text,
  action      text   NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  object_type text,
  object_id   text,
  payload     jsonb  NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  prev_hash   text   NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  hash        text   NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  canonical   text   NOT NULL,
  PRIMARY KEY (chain_id, seq)
);
ALTER TABLE audit.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.events FORCE ROW LEVEL SECURITY;

CREATE TYPE audit.event_ref AS (chain_id text, seq bigint, hash text);

-- 禁止修改
-- UPDATE、DELETE、TRUNCATE 一律由觸發器擋下，擁有者 audit_owner 也一樣。
CREATE FUNCTION audit.forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '稽核紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION audit.forbid_change() FROM PUBLIC;

CREATE TRIGGER events_no_update_delete BEFORE UPDATE OR DELETE ON audit.events
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON audit.events
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- 鏈頭只允許函式推進序號，不得刪除或清空
CREATE TRIGGER heads_no_delete BEFORE DELETE ON audit.chain_heads
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER heads_no_truncate BEFORE TRUNCATE ON audit.chain_heads
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- 擁有者要有自己的政策，否則 FORCE 之後連 audit.append() 都會被擋。
-- 用 FOR ALL 而不是只開 SELECT 與 INSERT：UPDATE 與 DELETE 要讓列可見，觸發器才會執行並丟出明確的錯誤。
CREATE POLICY owner_all ON audit.events      FOR ALL TO audit_owner USING (true) WITH CHECK (true);

CREATE POLICY owner_all ON audit.chain_heads FOR ALL TO audit_owner USING (true) WITH CHECK (true);

-- 應用程式只讀得到當下組織的鏈。沒有組織脈絡時 current_setting 回傳 NULL 或空字串，結果是 0 筆。
CREATE POLICY org_read ON audit.events FOR SELECT TO app_rw
  USING (chain_id = nullif(current_setting('app.org_id', true), ''));

-- 函式
-- 5.1 內部函式（不授權給 app_rw，只被下面的定義者函式呼叫）
--
-- 當下的鏈：app.org_id 決定。沒有組織脈絡（未設定或空字串）時是平台組織。
CREATE FUNCTION audit.current_chain() RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_chain text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_chain IS NULL THEN
    SELECT o.id INTO v_chain FROM control.orgs o WHERE o.is_platform;
    IF v_chain IS NULL THEN
      RAISE EXCEPTION '找不到平台組織，無法決定稽核鏈';
    END IF;
  END IF;
  RETURN v_chain;
END
$$;
REVOKE ALL ON FUNCTION audit.current_chain() FROM PUBLIC;

-- 寫一筆事件。鎖住鏈頭到提交為止，同一條鏈的寫入在這裡排隊。交易回滾時鏈頭一併回滾，序號不推進。
-- 依賴 READ COMMITTED（PostgreSQL 預設，withTx 沒有改）：排隊後要讀到前一個交易提交的鏈頭。
-- 同一個交易寫兩條鏈時，鎖的順序由呼叫順序決定，目前沒有這種流程。
CREATE FUNCTION audit.write_event(
  p_chain text, p_actor_type text, p_actor_id text, p_action text,
  p_object_type text, p_object_id text, p_payload jsonb
) RETURNS audit.event_ref
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_head      audit.chain_heads;
  v_seq       bigint;
  v_at        timestamptz;
  v_canonical text;
  v_hash      text;
BEGIN
  -- 第一次寫入時建立鏈頭。兩個交易同時建，後到的在這裡等前一個提交或回滾
  INSERT INTO audit.chain_heads (chain_id, seq, head_hash, updated_at)
  VALUES (p_chain, 0, repeat('0', 64), clock_timestamp())
  ON CONFLICT (chain_id) DO NOTHING;

  SELECT h.* INTO v_head FROM audit.chain_heads h WHERE h.chain_id = p_chain FOR UPDATE;

  v_seq := v_head.seq + 1;
  -- 鎖到手之後才取時間，同一條鏈上的時間不會倒退
  v_at := clock_timestamp();

  -- 時間固定輸出成 UTC，格式與 session 時區無關。canonical 是文字，寫入後不重新序列化。
  v_canonical := json_build_object(
    'v', 1,
    'chain', p_chain,
    'seq', v_seq,
    'at', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'actor', json_build_object('type', p_actor_type, 'id', p_actor_id),
    'action', p_action,
    'object', json_build_object('type', p_object_type, 'id', p_object_id),
    'payload', p_payload
  )::text;

  v_hash := encode(sha256(convert_to(v_head.head_hash || v_canonical, 'UTF8')), 'hex');

  INSERT INTO audit.events (
    chain_id, seq, occurred_at, actor_type, actor_id, action, object_type, object_id,
    payload, prev_hash, hash, canonical
  ) VALUES (
    p_chain, v_seq, v_at, p_actor_type, p_actor_id, p_action, p_object_type, p_object_id,
    p_payload, v_head.head_hash, v_hash, v_canonical
  );

  UPDATE audit.chain_heads
     SET seq = v_seq, head_hash = v_hash, updated_at = v_at
   WHERE chain_id = p_chain;

  RETURN ROW(p_chain, v_seq, v_hash)::audit.event_ref;
END
$$;
REVOKE ALL ON FUNCTION audit.write_event(text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 對外函式（定義者權限，owner 是 audit_owner）
--
-- 各模組寫稽核事件的唯一入口。鏈由 app.org_id 決定，沒有參數可以指定。
-- 行為者預設從交易脈絡取：有 app.operator_id 是營運者，有 app.party_id 是使用者，否則是系統。
-- 登入前的動作（例如承租人登入）脈絡裡沒有行為者，呼叫端可以明確指定，但只限 party 與 system。
-- operator 與 break_glass 只能來自交易設定或 audit.record_break_glass()，app_rw 不能偽造。
-- 事件只能經這個函式寫入，app_rw 對事件表與鏈頭表沒有寫入權限。
CREATE FUNCTION audit.append(
  p_action      text,
  p_object_type text  DEFAULT NULL,
  p_object_id   text  DEFAULT NULL,
  p_payload     jsonb DEFAULT '{}'::jsonb,
  p_actor_type  text  DEFAULT NULL,
  p_actor_id    text  DEFAULT NULL
) RETURNS audit.event_ref
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_operator text := nullif(current_setting('app.operator_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_type     text := p_actor_type;
  v_id       text := p_actor_id;
BEGIN
  IF v_type IS NOT NULL AND v_type NOT IN ('party', 'system') THEN
    RAISE EXCEPTION '明確指定的行為者只能是 party 或 system，營運者的身分由交易脈絡決定';
  END IF;
  IF v_type IS NULL THEN
    IF v_operator IS NOT NULL THEN
      v_type := 'operator'; v_id := v_operator;
    ELSIF v_party IS NOT NULL THEN
      v_type := 'party'; v_id := v_party;
    ELSE
      v_type := 'system'; v_id := NULL;
    END IF;
  END IF;
  RETURN audit.write_event(audit.current_chain(), v_type, v_id, p_action, p_object_type, p_object_id, p_payload);
END
$$;
REVOKE ALL ON FUNCTION audit.append(text, text, text, jsonb, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.append(text, text, text, jsonb, text, text) TO app_owner, app_rw;

-- 平台營運者存取組織資料時，由 withTx 的 operator 脈絡在同交易呼叫（P0-23 AC5）。
-- 所有值都讀交易內的設定，呼叫端不能指定，缺任何一個就拒絕。鏈是目標組織。
-- app_owner 也能呼叫：營運者進入「先前的一方」的組織時，決定函式要在那條鏈補存取紀錄（withTx 只替進入的第一個組織寫）。
CREATE FUNCTION audit.record_operator_access() RETURNS audit.event_ref
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_operator text := nullif(current_setting('app.operator_id', true), '');
  v_ticket   text := nullif(current_setting('app.ticket_id', true), '');
BEGIN
  IF v_org IS NULL OR v_operator IS NULL OR v_ticket IS NULL THEN
    RAISE EXCEPTION '營運者存取紀錄需要 app.org_id、app.operator_id 與 app.ticket_id';
  END IF;
  RETURN audit.write_event(v_org, 'operator', v_operator, 'operator.access', 'org', v_org,
                           jsonb_build_object('ticket', v_ticket));
END
$$;
REVOKE ALL ON FUNCTION audit.record_operator_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.record_operator_access() TO app_owner, app_rw;

-- break-glass 的使用紀錄。只有 break_glass 角色能呼叫，步驟見 docs/deployment.md。
-- 行為者記資料庫的登入身分（session_user），不放姓名或 email。
-- p_org 有值時寫該組織的鏈（組織匯出看得到），否則寫平台鏈。
CREATE FUNCTION audit.record_break_glass(
  p_phase  text,
  p_ticket text,
  p_reason text,
  p_org    text DEFAULT NULL
) RETURNS audit.event_ref
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_chain text;
BEGIN
  IF p_phase NOT IN ('start', 'end') THEN
    RAISE EXCEPTION 'p_phase 必須是 start 或 end';
  END IF;
  IF p_ticket IS NULL OR p_ticket !~ '^[A-Za-z0-9][A-Za-z0-9._:#-]{0,63}$' THEN
    RAISE EXCEPTION 'break-glass 必須帶工單號（字母數字開頭，64 字內）';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'break-glass 必須寫明理由';
  END IF;
  IF length(p_reason) > 500 THEN
    RAISE EXCEPTION 'break-glass 的理由不得超過 500 字：紀錄寫入後刪不掉';
  END IF;
  v_chain := coalesce(p_org, (SELECT o.id FROM control.orgs o WHERE o.is_platform));
  IF v_chain IS NULL OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_chain) THEN
    RAISE EXCEPTION 'break-glass 的組織 % 不存在', coalesce(p_org, '（平台組織）');
  END IF;
  RETURN audit.write_event(v_chain, 'break_glass', session_user::text, 'break_glass.' || p_phase,
                           CASE WHEN p_org IS NULL THEN NULL ELSE 'org' END, p_org,
                           jsonb_build_object('ticket', p_ticket, 'reason', p_reason));
END
$$;
REVOKE ALL ON FUNCTION audit.record_break_glass(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.record_break_glass(text, text, text, text) TO break_glass;

-- 讀自己那條鏈的鏈頭，供 verifyChain 比對。沒有這條鏈時回傳 0 列。
CREATE FUNCTION audit.chain_head() RETURNS SETOF audit.event_ref
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT h.chain_id, h.seq, h.head_hash FROM audit.chain_heads h WHERE h.chain_id = audit.current_chain()
$$;
REVOKE ALL ON FUNCTION audit.chain_head() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.chain_head() TO app_rw;

-- 權限
REVOKE ALL ON audit.events, audit.chain_heads FROM PUBLIC;

GRANT SELECT ON audit.events TO app_rw;

GRANT USAGE ON SCHEMA audit TO break_glass;

-- ============================================================================
-- 稽核鏈的每日錨定（MIL-88，ADR-0019 決議 7、8、10、13）。
-- 與事件表相同，用 SET LOCAL ROLE audit_owner 建物件：
-- 沒有 BYPASSRLS 的角色擁有這些表，三張表都 FORCE RLS，audit_owner 有自己的政策。
--
-- 資料模型：
--   anchor_batches  一次錨定一列：樹根、服務商、回執。
--   anchor_leaves   葉：鏈、序號、鏈頭雜湊，加上 Merkle 證明。單一組織只憑自己的葉與證明就能推回樹根，
--                   不需要看到別的組織的葉（ADR-0019 決議 8）。
--   anchor_runs     每次嘗試的結果，用來數「連續失敗」。
-- app_rw 對三張表沒有任何權限，讀寫都只經下面的定義者函式，函式只回傳雜湊與回執，不回傳事件內容。
--
-- 「這條鏈有沒有未錨定的事件」不另存狀態：鏈頭序號大於該鏈最後一片葉的序號，就是未錨定。
-- 錨定失敗時什麼都不寫進葉，下一次排程自然把未錨定的鏈頭一起送出（ADR-0019 決議 10）。

-- 表
CREATE TABLE audit.anchor_batches (
  batch_id    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  anchored_at timestamptz NOT NULL,  -- 排程傳入的時間，不讀資料庫時鐘
  provider    text        NOT NULL CHECK (provider ~ '^[a-z][a-z0-9-]*$'),
  root        text        NOT NULL CHECK (root ~ '^[0-9a-f]{64}$'),
  receipt     text        NOT NULL CHECK (receipt <> ''),  -- base64，內容由服務商決定
  issued_at   timestamptz NOT NULL,  -- 服務商簽進回執的時間
  leaf_count  integer     NOT NULL CHECK (leaf_count > 0)
);
ALTER TABLE audit.anchor_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.anchor_batches FORCE ROW LEVEL SECURITY;

CREATE TABLE audit.anchor_leaves (
  batch_id  bigint NOT NULL REFERENCES audit.anchor_batches (batch_id),
  chain_id  text   NOT NULL CHECK (chain_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  seq       bigint NOT NULL CHECK (seq >= 1),
  head_hash text   NOT NULL CHECK (head_hash ~ '^[0-9a-f]{64}$'),
  proof     jsonb  NOT NULL CHECK (jsonb_typeof(proof) = 'array'),
  PRIMARY KEY (batch_id, chain_id)
);
ALTER TABLE audit.anchor_leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.anchor_leaves FORCE ROW LEVEL SECURITY;

CREATE INDEX anchor_leaves_chain_seq ON audit.anchor_leaves (chain_id, seq DESC);

CREATE TABLE audit.anchor_runs (
  run_id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ran_at   timestamptz NOT NULL,
  outcome  text        NOT NULL CHECK (outcome IN ('anchored', 'failed')),
  batch_id bigint      REFERENCES audit.anchor_batches (batch_id),
  error    text        CHECK (error IS NULL OR length(error) <= 500),
  CHECK ((outcome = 'anchored') = (batch_id IS NOT NULL))
);
ALTER TABLE audit.anchor_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.anchor_runs FORCE ROW LEVEL SECURITY;

-- 禁止修改
-- 與事件表相同：UPDATE、DELETE、TRUNCATE 一律由觸發器擋下，擁有者 audit_owner 也一樣。
CREATE TRIGGER batches_no_change BEFORE UPDATE OR DELETE ON audit.anchor_batches
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER batches_no_truncate BEFORE TRUNCATE ON audit.anchor_batches
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER leaves_no_change BEFORE UPDATE OR DELETE ON audit.anchor_leaves
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER leaves_no_truncate BEFORE TRUNCATE ON audit.anchor_leaves
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER runs_no_change BEFORE UPDATE OR DELETE ON audit.anchor_runs
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();

CREATE TRIGGER runs_no_truncate BEFORE TRUNCATE ON audit.anchor_runs
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- 只有擁有者的政策。app_rw 沒有政策也沒有權限，兩層都擋。
-- 政策名不用 owner_all：稽核的測試以這個名稱斷言事件表與鏈頭表各有一條，新表用別的名稱。
CREATE POLICY anchor_owner_all ON audit.anchor_batches FOR ALL TO audit_owner USING (true) WITH CHECK (true);

CREATE POLICY anchor_owner_all ON audit.anchor_leaves  FOR ALL TO audit_owner USING (true) WITH CHECK (true);

CREATE POLICY anchor_owner_all ON audit.anchor_runs    FOR ALL TO audit_owner USING (true) WITH CHECK (true);

-- 自己這條鏈的所有葉，連同批次的樹根與回執。鏈由 app.org_id 決定，沒有參數。
-- 只回傳雜湊、證明與回執，不回傳事件內容。證明只含兄弟節點的雜湊，看不到別的組織的葉。
CREATE FUNCTION audit.chain_anchors() RETURNS TABLE (
  batch_id    bigint,
  anchored_at timestamptz,
  provider    text,
  root        text,
  receipt     text,
  issued_at   timestamptz,
  seq         bigint,
  head_hash   text,
  proof       jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT b.batch_id, b.anchored_at, b.provider, b.root, b.receipt, b.issued_at, l.seq, l.head_hash, l.proof
    FROM audit.anchor_leaves l
    JOIN audit.anchor_batches b ON b.batch_id = l.batch_id
   WHERE l.chain_id = audit.current_chain()
   ORDER BY b.batch_id
$$;
REVOKE ALL ON FUNCTION audit.chain_anchors() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.chain_anchors() TO app_rw;

-- 權限
REVOKE ALL ON audit.anchor_batches, audit.anchor_leaves, audit.anchor_runs FROM PUBLIC;

-- ============================================================================
-- 稽核：錨定函式只准在 control 脈絡呼叫（MIL-89）

-- 平台鏈的寫入口
-- audit.append 的鏈由 app.org_id 決定，組織脈絡內寫不到平台鏈。這裡開一個窄的入口，只給補建號函式使用。
-- 誰能呼叫：只有 app_owner（補建號函式的擁有者）。app_rw 與 PUBLIC 都沒有 EXECUTE，所以應用程式碼不能直接寫平台鏈。
-- 寫什麼：固定動作 property.anchor_collision，行為者是 system，物件是租賃單位。payload 只放宣稱方組織 ID 與審核單號。
-- 不放鍵、地址與對方的任何資料：事件寫入後刪不掉。
-- 回傳：無。
-- 鎖的順序：呼叫者先在自己組織的鏈寫登錄事件，再進補建號函式寫平台鏈，所以固定是組織鏈、平台鏈。
GRANT USAGE ON SCHEMA audit TO app_owner;

-- 錨定函式只准沒有組織脈絡的 job 呼叫（MIL-89）。
-- 問題：audit.unanchored_heads() 把所有組織的鏈編號（就是組織編號）、序號與鏈頭雜湊給任何 app_rw 連線，
-- org 脈絡的請求也讀得到別的組織的鏈。record_anchor() 與 record_anchor_failure() 讓任何脈絡寫入錨定紀錄。
-- 做法：三個函式開頭檢查 app.org_id 與 app.party_id 都是空的，不是就丟 42501。
-- anchor-audit job 用 control 脈絡（src/lib/audit/anchor/store.ts）。
-- chain_anchors() 只回自己的鏈，不受影響。
-- 誰能呼叫：app_rw，而且交易必須是 control 脈絡。
-- 這道檢查擋的是應用程式內走錯脈絡的程式碼，不是惡意的 app_rw 連線。惡意連線自己能開 control 脈絡。
-- 隔離到角色層級（專用登入角色與第二個連線池）列在上線前待辦。
CREATE FUNCTION audit.assert_control_context() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> '' THEN
    RAISE EXCEPTION '錨定函式只能在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION audit.assert_control_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.assert_control_context() TO app_rw;

-- 函式（定義者權限，owner 是 audit_owner）
--
-- 還沒錨定的鏈頭：鏈頭序號大於該鏈最後一片葉的序號（沒有葉則為 0）。跨組織，只回傳鏈、序號、雜湊。
-- 沒有新事件的鏈不會出現。回傳 0 列時，呼叫端不得呼叫外部服務（ADR-0019 決議 7）。
CREATE FUNCTION audit.unanchored_heads() RETURNS SETOF audit.event_ref
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM audit.assert_control_context();
  RETURN QUERY
  SELECT h.chain_id, h.seq, h.head_hash
    FROM audit.chain_heads h
   WHERE h.seq > coalesce((SELECT max(l.seq) FROM audit.anchor_leaves l WHERE l.chain_id = h.chain_id), 0)
   ORDER BY h.chain_id;
END
$$;
REVOKE ALL ON FUNCTION audit.unanchored_heads() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.unanchored_heads() TO app_rw;

-- 記一次失敗，回傳目前連續失敗的次數（自上一次成功之後的失敗筆數）。
-- 錯誤文字只存前 500 字。呼叫端不得放事件內容，錨定服務的錯誤訊息裡本來就沒有。
CREATE FUNCTION audit.record_anchor_failure(p_at timestamptz, p_error text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM audit.assert_control_context();
  INSERT INTO audit.anchor_runs (ran_at, outcome, error) VALUES (p_at, 'failed', left(coalesce(p_error, ''), 500));
  RETURN (SELECT count(*)::integer FROM audit.anchor_runs r
           WHERE r.outcome = 'failed'
             AND r.run_id > coalesce((SELECT max(s.run_id) FROM audit.anchor_runs s WHERE s.outcome = 'anchored'), 0));
END
$$;
REVOKE ALL ON FUNCTION audit.record_anchor_failure(timestamp with time zone, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.record_anchor_failure(timestamp with time zone, text) TO app_rw;

-- 保存一次成功的錨定：批次、葉與證明、一筆成功的執行紀錄。回傳批次編號。
-- p_leaves 是陣列，每個元素 {chain, seq, hash, proof}。
-- 檢查：每片葉必須對得上目前的事件（鏈、序號、雜湊），而且序號必須比該鏈已錨定的更新。
-- 後者擋下兩個排程同時執行：後到的拿到 SQLSTATE AU001，呼叫端當成「已被前一個涵蓋」。
-- 樹根是否等於葉的 Merkle 樹根不在這裡算，由 verify-audit 依證明檢查。
CREATE FUNCTION audit.record_anchor(
  p_at        timestamptz,
  p_provider  text,
  p_root      text,
  p_receipt   text,
  p_issued_at timestamptz,
  p_leaves    jsonb
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_batch bigint;
  v_leaf  jsonb;
BEGIN
  PERFORM audit.assert_control_context();
  IF p_leaves IS NULL OR jsonb_typeof(p_leaves) <> 'array' OR jsonb_array_length(p_leaves) = 0 THEN
    RAISE EXCEPTION '錨定至少要有一片葉';
  END IF;

  -- 兩個錨定同時保存時排隊，後到的在下面的檢查會看到前一個已提交的葉
  PERFORM pg_advisory_xact_lock(hashtextextended('audit.record_anchor', 0));

  FOR v_leaf IN SELECT * FROM jsonb_array_elements(p_leaves) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM audit.events e
       WHERE e.chain_id = v_leaf ->> 'chain'
         AND e.seq = (v_leaf ->> 'seq')::bigint
         AND e.hash = v_leaf ->> 'hash'
    ) THEN
      RAISE EXCEPTION '葉 %:% 對不上任何事件', v_leaf ->> 'chain', v_leaf ->> 'seq' USING ERRCODE = 'AU002';
    END IF;
    IF (v_leaf ->> 'seq')::bigint <= coalesce(
         (SELECT max(l.seq) FROM audit.anchor_leaves l WHERE l.chain_id = v_leaf ->> 'chain'), 0) THEN
      RAISE EXCEPTION '鏈 % 的序號 % 已被較新的錨定涵蓋', v_leaf ->> 'chain', v_leaf ->> 'seq' USING ERRCODE = 'AU001';
    END IF;
  END LOOP;

  INSERT INTO audit.anchor_batches (anchored_at, provider, root, receipt, issued_at, leaf_count)
  VALUES (p_at, p_provider, p_root, p_receipt, p_issued_at, jsonb_array_length(p_leaves))
  RETURNING batch_id INTO v_batch;

  INSERT INTO audit.anchor_leaves (batch_id, chain_id, seq, head_hash, proof)
  SELECT v_batch, l ->> 'chain', (l ->> 'seq')::bigint, l ->> 'hash', l -> 'proof'
    FROM jsonb_array_elements(p_leaves) AS l;

  INSERT INTO audit.anchor_runs (ran_at, outcome, batch_id) VALUES (p_at, 'anchored', v_batch);
  RETURN v_batch;
END
$$;
REVOKE ALL ON FUNCTION audit.record_anchor(timestamp with time zone, text, text, text, timestamp with time zone, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.record_anchor(timestamp with time zone, text, text, text, timestamp with time zone, jsonb) TO app_rw;

-- ============================================================================
-- webhook 的 inbox 與計時器的冪等紀錄（MIL-86，ADR-0020 決議 5、7、9）。
-- 兩張表都在 control：webhook 與排程 job 沒有組織脈絡，
-- control 不掛組織 RLS，權限逐表授予（ADR-0012 決議 3）。新表沒有任何預設權限。

SET LOCAL ROLE app_owner;

-- control.inbox_messages：服務商的簽署事件
-- webhook 驗簽後先寫這張表，同一個請求內再處理一次。寫入成功就回 2xx，處理失敗留給 drain-inbox。
-- 只存標準化的簽署事件與原始 body 的 SHA-256，不存原始 body（ADR-0020 決議 9）：
-- control 沒有組織 RLS，原始 body 可能夾帶個資。
--
-- status：
--   pending     等待處理或重試
--   processing  已認領、正在處理。停太久的列由程式視為失敗（recoverStaleInbox）
--   done        事件已套用
--   ignored     處理過，但事件不需要套用（重複、亂序、email 不符、簽署標的不存在）
--   dead        重試用完，轉人工處理清單
CREATE TABLE control.inbox_messages (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  provider          text NOT NULL CHECK (provider IN ('dottedsign', 'mock', 'paper')),
  -- 原始 body 的 SHA-256（小寫十六進位）。去重鍵是服務商加它：服務商重送的 body 一字不差
  body_sha256       text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  provider_task_ref text NOT NULL,
  event_type        text NOT NULL CHECK (event_type IN ('signed', 'completed', 'declined', 'voided')),
  event_email       text,
  event_reason      text,
  occurred_at       timestamptz,
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'processing', 'done', 'ignored', 'dead')),
  -- 已處理的次數，認領時加一。找不到路由列也算一次
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error        text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz,
  processed_at      timestamptz,
  UNIQUE (provider, body_sha256)
);

-- drain-inbox 依到達順序認領
CREATE INDEX inbox_messages_open ON control.inbox_messages (provider, id) WHERE status IN ('pending', 'processing');

-- 同一個服務商任務的較早事件還沒處理完時，較晚的事件要等
CREATE INDEX inbox_messages_task ON control.inbox_messages (provider, provider_task_ref, id)
  WHERE status IN ('pending', 'processing');

REVOKE ALL ON control.inbox_messages FROM PUBLIC;

REVOKE ALL ON control.inbox_messages FROM app_rw;

-- 不給 DELETE：事件到達的紀錄只增不刪，保存期限另行決定
-- 不給 INSERT 與 UPDATE（#856，ADR-0115）：occurred_at 是簽署服務商的事件時間，會成為合約歷程與簽署人的簽署時間。
-- 網站的身分若能直接寫這張表，就能自己編一筆「某人在某時簽了」。所以只開放讀取，寫入只經下面兩個函式：
--   control.inbox_insert：webhook 驗簽之後寫入，只收驗簽後的欄位。occurred_at 存服務商原值，received_at 一律是資料庫的 now()。
--   control.inbox_transition：狀態轉移（認領、完成、略過、失敗），不收任何時間，時間欄位都由資料庫的 now() 寫。
GRANT SELECT ON control.inbox_messages TO app_rw;

-- 誰能呼叫：app_rw（webhook 的 route 與 mock、紙本的簽署模組）。
-- 回什麼：新增時回新列的編號；相同服務商與 body 雜湊已存在（服務商重送）時回零列。
CREATE FUNCTION control.inbox_insert(
  p_id text, p_provider text, p_body_sha256 text, p_task_ref text, p_event_type text,
  p_event_email text, p_event_reason text, p_occurred_at timestamptz
) RETURNS TABLE (id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, control, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  INSERT INTO control.inbox_messages (id, provider, body_sha256, provider_task_ref, event_type, event_email, event_reason, occurred_at, received_at, updated_at)
  VALUES (p_id, p_provider, p_body_sha256, p_task_ref, p_event_type, p_event_email, p_event_reason, p_occurred_at, now(), now())
  ON CONFLICT (provider, body_sha256) DO NOTHING
  RETURNING control.inbox_messages.id;
END
$$;
REVOKE ALL ON FUNCTION control.inbox_insert(text, text, text, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.inbox_insert(text, text, text, text, text, text, text, timestamptz) TO app_rw;

-- 狀態轉移。p_to 是目標狀態：
--   processing  認領：pending 轉 processing，次數加一。別的交易正在認領，或同一個服務商任務有較早的事件還沒處理完時回零列。
--   done、ignored  處理完成：只有 processing 能轉。p_note 寫進 last_error（略過的原因）。
--   failed      記一次失敗：只有 processing 能轉。次數超過 p_max_retries 轉 dead，否則回 pending。
-- 回什麼：轉移後的整列，沒有轉移時回零列。
CREATE FUNCTION control.inbox_transition(p_id text, p_to text, p_note text DEFAULT NULL, p_max_retries integer DEFAULT 5)
RETURNS SETOF control.inbox_messages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, control, pg_temp
AS $$
BEGIN
  IF p_to = 'processing' THEN
    RETURN QUERY
    UPDATE control.inbox_messages m
       SET status = 'processing', attempts = m.attempts + 1, updated_at = now()
     WHERE m.id = (
       SELECT c.id FROM control.inbox_messages c
        WHERE c.id = p_id AND c.status = 'pending'
          AND NOT EXISTS (
            SELECT 1 FROM control.inbox_messages e
             WHERE e.provider = c.provider AND e.provider_task_ref = c.provider_task_ref
               AND e.status IN ('pending', 'processing') AND e.id < c.id
          )
          FOR UPDATE OF c SKIP LOCKED
     )
    RETURNING m.*;
  ELSIF p_to IN ('done', 'ignored') THEN
    RETURN QUERY
    UPDATE control.inbox_messages m
       SET status = p_to, last_error = p_note, updated_at = now(), processed_at = now()
     WHERE m.id = p_id AND m.status = 'processing'
    RETURNING m.*;
  ELSIF p_to = 'failed' THEN
    RETURN QUERY
    UPDATE control.inbox_messages m
       SET status = CASE WHEN m.attempts > p_max_retries THEN 'dead' ELSE 'pending' END,
           last_error = p_note, updated_at = now(),
           processed_at = CASE WHEN m.attempts > p_max_retries THEN now() ELSE NULL END
     WHERE m.id = p_id AND m.status = 'processing'
    RETURNING m.*;
  ELSE
    RAISE EXCEPTION '不認得的 inbox 狀態轉移：%', p_to USING ERRCODE = '22023';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION control.inbox_transition(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.inbox_transition(text, text, text, integer) TO app_rw;

-- control.timer_fires：計時器的冪等紀錄（ADR-0020 決議 7，ADR-0016 決議 18）
-- 冪等鍵是「主體:事件:日期」。scan-timers 在執行效果的同一個交易寫入這一列：
-- 寫入成功才執行效果，鍵已存在就略過，效果失敗整筆回滾，下一次掃描會重試。
-- 全域計時器（執業主體、證書、任職，資料在 registry）沒有組織，所以 org_id 可為 NULL。
CREATE TABLE control.timer_fires (
  idempotency_key text PRIMARY KEY CHECK (char_length(idempotency_key) BETWEEN 1 AND 300),
  timer           text NOT NULL,
  subject_id      text NOT NULL,
  event           text NOT NULL,
  -- 當日觸發是 YYYY-MM-DD，每月重查是 YYYY-MM
  fire_date       text NOT NULL CHECK (fire_date ~ '^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$'),
  org_id          text REFERENCES control.orgs (id),
  fired_at        timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON control.timer_fires FROM PUBLIC;

REVOKE ALL ON control.timer_fires FROM app_rw;

-- 寫入後不變，也不刪
GRANT SELECT, INSERT ON control.timer_fires TO app_rw;

-- ============================================================================
-- 同意紀錄（MIL-84，PRD P0-24）。對象對某版告知表示同意或反對，只增不改。
--
-- org 區預設給 app_rw 完整 DML，這張表要收回 UPDATE 與 DELETE，只留 SELECT 與 INSERT。

CREATE TABLE org.consent_records (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- 查「最新」的排序依據。同一個交易內 now() 相同，所以不用時間排序
  seq              bigint GENERATED ALWAYS AS IDENTITY,
  org_id           text NOT NULL CHECK (org_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- 告知：類型、版本、當時文字的 SHA-256。文字本身在程式內，改版後舊文字仍可由版本號還原
  notice_type      text NOT NULL CHECK (notice_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  notice_version   integer NOT NULL CHECK (notice_version >= 1),
  text_sha256      text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  -- 對象：party ID 與 email 至少一個。沒有帳號的承租人只有 email，email 一律小寫
  subject_party_id text CHECK (subject_party_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  subject_email    text CHECK (subject_email = lower(subject_email) AND length(subject_email) <= 254
                               AND subject_email ~ '^[^@\s]+@[^@\s]+$'),
  decision         text NOT NULL CHECK (decision IN ('agree', 'object')),
  -- 來源：in_app 登入後畫面、email_link 免登入回應頁、staff_recorded 人員代為登錄（如紙本）
  source           text NOT NULL CHECK (source IN ('in_app', 'email_link', 'staff_recorded')),
  -- 關聯標的（選填）：合約、簽署任務、案件、謄本等。兩個欄位同有或同無
  related_type     text CHECK (related_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  related_id       text CHECK (related_id <> '' AND length(related_id) <= 64),
  -- 同交易寫入的稽核事件位置（audit.events 的 chain_id 與 seq）。鏈就是這個組織的鏈
  audit_chain_id   text NOT NULL,
  audit_seq        bigint NOT NULL CHECK (audit_seq >= 1),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_subject_present CHECK (subject_party_id IS NOT NULL OR subject_email IS NOT NULL),
  CONSTRAINT consent_related_both CHECK ((related_type IS NULL) = (related_id IS NULL)),
  CONSTRAINT consent_audit_chain_is_org CHECK (audit_chain_id = org_id)
);
-- RLS：只看得到也只寫得進當下組織。沒有 UPDATE 與 DELETE 的政策
ALTER TABLE org.consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.consent_records FORCE ROW LEVEL SECURITY;

-- latestConsent 的查詢：依對象與類型找最新一筆
CREATE INDEX consent_by_party ON org.consent_records (org_id, notice_type, subject_party_id, seq DESC)
  WHERE subject_party_id IS NOT NULL;

CREATE INDEX consent_by_email ON org.consent_records (org_id, notice_type, subject_email, seq DESC)
  WHERE subject_email IS NOT NULL;

-- 權限：只讀與新增
REVOKE ALL ON org.consent_records FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.consent_records FROM app_rw;

GRANT SELECT, INSERT ON org.consent_records TO app_rw;

-- 觸發器：擋下 superuser 與其他有權限的身分。superuser 的 UPDATE、DELETE、TRUNCATE 與擁有者的 TRUNCATE 會丟錯。
-- 擁有者 app_owner 在 FORCE RLS 下沒有政策，看不到任何列，所以它的 UPDATE 與 DELETE 影響 0 列，資料同樣不會變。
-- 沿用 audit.forbid_change 的做法，函式放 org 區。
CREATE FUNCTION org.forbid_consent_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '同意紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION org.forbid_consent_change() FROM PUBLIC;

CREATE TRIGGER consent_no_update_delete BEFORE UPDATE OR DELETE ON org.consent_records
  FOR EACH ROW EXECUTE FUNCTION org.forbid_consent_change();

CREATE TRIGGER consent_no_truncate BEFORE TRUNCATE ON org.consent_records
  FOR EACH STATEMENT EXECUTE FUNCTION org.forbid_consent_change();

CREATE POLICY org_isolation_select ON org.consent_records FOR SELECT TO app_rw
  USING (org_id = nullif(current_setting('app.org_id', true), ''));

CREATE POLICY org_isolation_insert ON org.consent_records FOR INSERT TO app_rw
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), ''));
