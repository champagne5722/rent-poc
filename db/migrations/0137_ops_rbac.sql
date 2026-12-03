-- 營運端的部門、角色、員工與邀請（#397，ADR-0091 決議 7、8）。
-- 由 runner 以 app_owner 執行。control 不掛組織 RLS，權限逐表授予（ADR-0012 決議 3），所以每張表自己 REVOKE 與 GRANT。
-- 只新增表與預設資料，不改任何既有判斷。登入、session 與 middleware 由後續的票接手。
--
-- 設計：
-- - 部門只用來分類與篩選，角色決定權限。部門的預設角色只用來在邀請畫面預先勾選。
-- - 員工的權限是所有角色的功能單元的聯集。功能單元由程式常數定義（src/lib/ops-rbac/function-units.ts），
--   這裡只存 key，不加 CHECK，新功能上線時不必改 migration。結構性測試確認對應只引用清單內的 key。
-- - 員工狀態三種值：邀請中是 ops_invitations 的 pending，啟用與停用在 ops_staff.status。
-- - 員工不刪除，稽核事件要保留員工 ID，所以 app_rw 沒有 DELETE。員工姓名存在 control.parties。

-- 1. 角色 -------------------------------------------------------------------
CREATE TABLE control.ops_roles (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  name       text NOT NULL UNIQUE CHECK (name = btrim(name) AND name <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. 角色與功能單元的對應 ----------------------------------------------------
CREATE TABLE control.ops_role_function_units (
  role_id       text NOT NULL REFERENCES control.ops_roles (id) ON DELETE CASCADE,
  function_unit text NOT NULL CHECK (function_unit <> ''),
  PRIMARY KEY (role_id, function_unit)
);

-- 3. 部門 -------------------------------------------------------------------
-- 預設角色被刪除時由資料庫拒絕（RESTRICT），與「被任一部門當預設角色的角色，刪除被拒絕」一致。
CREATE TABLE control.ops_departments (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  name            text NOT NULL UNIQUE CHECK (name = btrim(name) AND name <> ''),
  default_role_id text REFERENCES control.ops_roles (id) ON DELETE RESTRICT,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 4. 員工 -------------------------------------------------------------------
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

-- 5. 員工與角色的對應 --------------------------------------------------------
CREATE TABLE control.ops_staff_roles (
  staff_id text NOT NULL REFERENCES control.ops_staff (id),
  role_id  text NOT NULL REFERENCES control.ops_roles (id) ON DELETE RESTRICT,
  PRIMARY KEY (staff_id, role_id)
);
CREATE INDEX ops_staff_roles_role_idx ON control.ops_staff_roles (role_id);

-- 6. 邀請 -------------------------------------------------------------------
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

-- 7. 權限 -------------------------------------------------------------------
REVOKE ALL ON control.ops_roles, control.ops_role_function_units, control.ops_departments,
  control.ops_staff, control.ops_staff_roles, control.ops_invitations FROM PUBLIC, app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_roles TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_role_function_units TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_departments TO app_rw;
GRANT SELECT, INSERT, UPDATE ON control.ops_staff TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_staff_roles TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON control.ops_invitations TO app_rw;

-- 8. 預設的六個角色與五個部門 --------------------------------------------------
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
