-- 組織型態與管理方能力函式（GitHub #466，規格 #416，ADR-0095 決議 3、ADR-0017 決議 5 與 9）。
-- 由 runner 以 app_owner 執行。這份 migration 只新增欄位、觸發器與函式。control.orgs.kind 與所有依 kind 的判斷不變。
--
-- 做什麼：
--   1. control.orgs.org_form：組織型態（individual 個人、family 家族、corporate 法人）。允許空值：平台組織沒有型態，
--      #428、#429 併入前建立的組織也沒有，讀取函式會依 kind 與執業主體推導。
--      app_rw 對 control.orgs 仍只有 SELECT 與 INSERT，所以直接 UPDATE 被拒絕。觸發器另外擋 app_rw 在 INSERT 時直接寫這個欄位，
--      欄位只經下面的定義者函式寫入。
--   2. registry.assign_org_form：型態指派（註冊用）。只在沒有型態時寫入一次，同交易寫稽核事件 org_form.assign。
--   3. registry.convert_org_form：型態轉換。個人得改成家族，得同時改名稱。同交易寫稽核事件 org_form.convert。
--   4. registry.org_form：讀取型態。欄位有值回欄位，欄位為空時推導。
--   5. registry.manager_capability：讀取管理方能力。不另存欄位。
--   6. registry.manager_scope：讀取管理方的動作範圍。
--   7. 三個內部函式（org_form_of、org_has_manager_capability_of、org_manager_kinds_of）收組織編號，
--      app_rw 不能執行，只供之後的定義者函式（#467、#470、#428）呼叫。
--
-- 為什麼放在 registry：與 #463、#464 相同，對外的函式只認 app.org_id，不收組織參數。
--
-- 型態只決定註冊時收哪些欄位、自動建立什麼、畫面上的用詞。型態不改變權限、資料規則與能做的功能。
--
-- 型態轉換規則：
--   個人 -> 家族：成功。執業主體的實體種類是商號時被拒絕（firm_entity）。
--   法人 -> 任何型態：被拒絕（corporate_locked）。
--   家族 -> 任何型態：被拒絕（family_locked）。
--   個人 -> 個人、個人 -> 法人：被拒絕（target_not_allowed）。
--   轉換不碰所有權人與持有關係。
--
-- 讀取型態的推導（欄位為空時，到 #428、#429 併入、移除 kind 時一併拿掉）：
--   owner -> 個人。practice 且實體種類是公司 -> 法人。practice 且實體種類是商號或沒有執業主體 -> 個人。platform -> 沒有型態。
--
-- 管理方能力：組織連到的執業主體只要有一個業別是 verified，就有能力。業別全部失效（lapsed）或待驗證（pending）時沒有能力。
--   動作範圍：已驗證的業別（management、master_lease、brokerage）。實體種類是商號的執業主體只剩 brokerage。
--
-- 誰能寫：app.org_id 組織的管理員。唯讀成員、業務人員、營運者脈絡、非成員被拒（42501）。
-- 誰能查：app.org_id 組織的成員（任一角色）。營運者脈絡被拒。
--
-- 稽核事件寫在動作所屬組織的鏈。payload 只放列舉值與是否改名，不放名稱。

-- 1. 欄位 -------------------------------------------------------------------------------------------
ALTER TABLE control.orgs
  ADD COLUMN org_form text,
  ADD CONSTRAINT orgs_org_form_valid CHECK (org_form IS NULL OR org_form IN ('individual', 'family', 'corporate')),
  ADD CONSTRAINT orgs_platform_has_no_form CHECK (kind <> 'platform' OR org_form IS NULL);

-- 2. 觸發器：app_rw 新增組織時不得直接寫型態 --------------------------------------------------------
-- 誰能呼叫：只有觸發器。定義者函式內 current_user 是 app_owner，不受影響。
CREATE FUNCTION registry.forbid_direct_org_form_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.org_form IS NOT NULL AND current_user = 'app_rw' THEN
    RAISE EXCEPTION '組織型態只經 registry.assign_org_form 寫入' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_direct_org_form_insert() FROM PUBLIC;

CREATE TRIGGER orgs_no_direct_org_form_insert BEFORE INSERT ON control.orgs
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_direct_org_form_insert();

-- 3. 內部函式：收組織編號 ------------------------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式（app_rw 與 PUBLIC 沒有執行權）。不檢查呼叫者，呼叫端必須先確認權限。
-- 組織不存在時回 NULL。
CREATE FUNCTION registry.org_form_of(p_org_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
           WHEN o.org_form IS NOT NULL THEN o.org_form
           WHEN o.kind = 'platform' THEN NULL
           WHEN o.kind = 'owner' THEN 'individual'
           WHEN e.entity_type = 'company' THEN 'corporate'
           ELSE 'individual'
         END
    FROM control.orgs o
    LEFT JOIN registry.practice_entities e ON e.org_id = o.id
   WHERE o.id = p_org_id
$$;
REVOKE ALL ON FUNCTION registry.org_form_of(text) FROM PUBLIC;

CREATE FUNCTION registry.org_has_manager_capability_of(p_org_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.practice_entities e
      JOIN registry.practice_licenses l ON l.entity_id = e.id
     WHERE e.org_id = p_org_id AND l.state = 'verified'
  )
$$;
REVOKE ALL ON FUNCTION registry.org_has_manager_capability_of(text) FROM PUBLIC;

-- 回已驗證的業別，依業別名稱排序。商號只留 brokerage。沒有時回空陣列。
CREATE FUNCTION registry.org_manager_kinds_of(p_org_id text) RETURNS text[]
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT coalesce(array_agg(l.kind ORDER BY l.kind), '{}'::text[])
    FROM registry.practice_entities e
    JOIN registry.practice_licenses l ON l.entity_id = e.id
   WHERE e.org_id = p_org_id AND l.state = 'verified' AND (e.entity_type = 'company' OR l.kind = 'brokerage')
$$;
REVOKE ALL ON FUNCTION registry.org_manager_kinds_of(text) FROM PUBLIC;

-- 4. registry.assign_org_form：型態指派 ----------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的 admin。營運者脈絡、非 admin 被拒（42501）。
-- 回一列 (outcome, detail)：
--   assigned          寫入成功，detail 為空。
--   invalid           型態不在列舉內，detail 是 form_invalid。
--   not_applicable    平台組織沒有型態，detail 為空。
--   already_assigned  組織已有型態，不寫任何列。detail 為空。
-- 同一交易鎖住組織列，兩個並行的指派只有一個成功。
CREATE FUNCTION registry.assign_org_form(p_form text) RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_row   control.orgs%ROWTYPE;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.assign_org_form 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能指派組織型態' USING ERRCODE = '42501';
  END IF;

  IF p_form IS NULL OR p_form NOT IN ('individual', 'family', 'corporate') THEN
    RETURN QUERY SELECT 'invalid'::text, 'form_invalid'::text;
    RETURN;
  END IF;

  SELECT * INTO v_row FROM control.orgs WHERE id = v_org FOR UPDATE;
  IF v_row.kind = 'platform' THEN
    RETURN QUERY SELECT 'not_applicable'::text, NULL::text;
    RETURN;
  END IF;
  IF v_row.org_form IS NOT NULL THEN
    RETURN QUERY SELECT 'already_assigned'::text, NULL::text;
    RETURN;
  END IF;

  UPDATE control.orgs SET org_form = p_form WHERE id = v_org;
  PERFORM audit.append('org_form.assign', 'org', v_org, jsonb_build_object('form', p_form));
  RETURN QUERY SELECT 'assigned'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.assign_org_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.assign_org_form(text) TO app_rw;

-- 5. registry.convert_org_form：型態轉換 ---------------------------------------------------------------
-- 誰能呼叫：同 assign_org_form。p_name 有值時同時改組織名稱（去頭尾空白後 1 到 100 字，無控制字元），空值或空白表示不改名。
-- 回一列 (outcome, detail)：
--   converted      轉換成功，detail 為空。
--   invalid        值不合規，不寫任何列。detail：to_invalid 目標不在列舉內、name_invalid 名稱太長或含控制字元。
--   not_applicable 平台組織沒有型態。
--   not_allowed    規則不允許，不寫任何列。detail：corporate_locked、family_locked、target_not_allowed、firm_entity。
-- 現在的型態用 registry.org_form_of 取得：欄位為空時依推導值判斷，所以舊組織也能轉換。
-- 轉換不碰所有權人與持有關係，這個函式不讀也不寫那些表。
CREATE FUNCTION registry.convert_org_form(p_to text, p_name text DEFAULT NULL) RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_name  text := nullif(btrim(p_name), '');
  v_row   control.orgs%ROWTYPE;
  v_from  text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.convert_org_form 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能轉換組織型態' USING ERRCODE = '42501';
  END IF;

  IF p_to IS NULL OR p_to NOT IN ('individual', 'family', 'corporate') THEN
    RETURN QUERY SELECT 'invalid'::text, 'to_invalid'::text;
    RETURN;
  END IF;
  IF v_name IS NOT NULL AND (char_length(v_name) > 100 OR v_name ~ '[\x01-\x1f\x7f]') THEN
    RETURN QUERY SELECT 'invalid'::text, 'name_invalid'::text;
    RETURN;
  END IF;

  SELECT * INTO v_row FROM control.orgs WHERE id = v_org FOR UPDATE;
  IF v_row.kind = 'platform' THEN
    RETURN QUERY SELECT 'not_applicable'::text, NULL::text;
    RETURN;
  END IF;

  v_from := registry.org_form_of(v_org);
  IF v_from = 'corporate' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'corporate_locked'::text;
    RETURN;
  END IF;
  IF v_from = 'family' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'family_locked'::text;
    RETURN;
  END IF;
  IF p_to <> 'family' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'target_not_allowed'::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.practice_entities e WHERE e.org_id = v_org AND e.entity_type = 'firm') THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'firm_entity'::text;
    RETURN;
  END IF;

  UPDATE control.orgs SET org_form = 'family', name = coalesce(v_name, name) WHERE id = v_org;
  PERFORM audit.append('org_form.convert', 'org', v_org,
                       jsonb_build_object('from', v_from, 'to', 'family', 'name_changed', v_name IS NOT NULL AND v_name <> v_row.name));
  RETURN QUERY SELECT 'converted'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.convert_org_form(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.convert_org_form(text, text) TO app_rw;

-- 6. 讀取函式 -----------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的成員（任一角色）。營運者脈絡與非成員被拒（42501）。
-- 只回 app.org_id 組織自己的值，不收組織參數。

-- registry.org_form：型態。平台組織回 NULL。
CREATE FUNCTION registry.org_form() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能查組織型態' USING ERRCODE = '42501';
  END IF;
  RETURN registry.org_form_of(v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.org_form() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.org_form() TO app_rw;

-- registry.manager_capability：管理方能力。有任一個業別已驗證時是 true。
CREATE FUNCTION registry.manager_capability() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能查管理方能力' USING ERRCODE = '42501';
  END IF;
  RETURN registry.org_has_manager_capability_of(v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.manager_capability() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.manager_capability() TO app_rw;

-- registry.manager_scope：管理方的動作範圍，已驗證的業別（management、master_lease、brokerage）。商號只剩 brokerage。
CREATE FUNCTION registry.manager_scope() RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能查管理方的動作範圍' USING ERRCODE = '42501';
  END IF;
  RETURN registry.org_manager_kinds_of(v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.manager_scope() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.manager_scope() TO app_rw;
