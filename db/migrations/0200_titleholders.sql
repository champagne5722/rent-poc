-- 所有權人：四張只增表、遮罩姓名檢查與定義者函式（GitHub #463，規格 #416，ADR-0095 決議 2）。
-- 由 runner 以 app_owner 執行。這份 migration 只新增表、函式與常數，不改任何既有判斷。
--
-- 做什麼：
--   1. 四張 registry 表：核心（編號、來源、建立時間，永遠不變）、版本（種類、名稱、統一編號、代表人、版本號、修改者、修改時間）、
--      認領（哪個組織認領這位所有權人，每位至多一筆）、併入（這位併入另一位，每位至多一筆）。
--      四張表都 REVOKE ALL FROM PUBLIC, app_rw，讀寫只經定義者函式。觸發器擋 UPDATE、DELETE、TRUNCATE。
--   2. 內部函式（app_rw 沒有 EXECUTE）：值的檢查、跟著併入走、新增版本。
--   3. 四個使用者入口（app_rw 有 EXECUTE）：建立、修改、依組織讀取清單、依編號讀取。
--
-- 為什麼放在沒有組織隔離的 registry：同一件資產的持有關係必須跨組織唯一（ADR-0095 決議 2）。
--   組織來源的所有權人卻是組織私有資料，所以只靠函式內的檢查保護：app_rw 沒有任何直接權限，
--   函式只認 app.org_id 那個組織的認領，不收組織參數。
--
-- 誰能讀（組織來源的所有權人是組織私有資料）：
--   組織成員（有 app.party_id、沒有 app.operator_id，在 app.org_id 的 control.org_memberships 有任一角色）：
--     只讀得到 app.org_id 認領的所有權人。別的組織認領的、沒有人認領的、不存在的，結果都是 0 列，逐位元相同。
--   平台營運者（app.operator_id 是平台組織的成員）：讀得到全部。withTx 的 operator 脈絡已寫存取紀錄。
--   其他呼叫者（沒有組織脈絡、非成員）：42501。
-- 誰能寫：只有 app.org_id 組織的 admin（建立與修改）。營運者脈絡被拒。謄本來源的版本只經內部函式
--   registry.append_titleholder_version，app_rw 沒有 EXECUTE。
--
-- 併入：讀取時先跟著併入走（registry.titleholder_resolve）。存取權以「呼叫者要求的那個編號」是否被自己的組織認領決定，
--   回傳的資料取自併入鏈的終點，resolved_id 是終點的編號。這張票沒有寫入併入的函式，只有表與觸發器。
--
-- 稽核事件 titleholder.create 與 titleholder.update 寫在動作所屬組織的鏈。payload 只放所有權人編號與被寫入或被修改的欄位名稱，
--   不放姓名、統一編號與代表人。

-- 1. 共用的觸發器函式 ------------------------------------------------------------------------------
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.forbid_titleholder_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '所有權人只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_titleholder_change() FROM PUBLIC;

-- 2. 值的檢查 --------------------------------------------------------------------------------------
-- 回傳第一個不合規的原因碼，合規時回 NULL。表的 CHECK 與函式共用這一份規則，所以直接寫入也繞不過。
--   種類：natural_person（自然人）、legal_entity（法人）、other（沒有法人資格的團體，例如還沒法人化的祭祀公業與神明會）。
--   自然人：名稱只存遮罩姓名，與所有權部相同用 registry.holder_masked_acceptable（0085）：
--     不得為空、不得超過 40 字、不得含控制字元、不得含身分證字號樣式（英文字母加 1 或 2 開頭的 9 碼）或 6 碼以上連續數字。
--     自然人沒有統一編號與代表人。
--   法人與其他：名稱是完整名稱（不得為空、不得超過 100 字、不得含控制字元）。
--     統一編號得為空（所有權部的舊列沒有），有值時必須是 8 碼數字。代表人得為空，有值時用遮罩姓名的同一份檢查。
-- 誰能呼叫：只有其他函式與表的 CHECK。不讀任何表。
CREATE FUNCTION registry.titleholder_value_problem(p_kind text, p_name text, p_tax_id text, p_representative text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_kind IS NULL OR p_kind NOT IN ('natural_person', 'legal_entity', 'other') THEN 'kind_invalid'
    WHEN p_name IS NULL OR p_name <> btrim(p_name) THEN 'name_invalid'
    WHEN p_kind = 'natural_person' AND NOT registry.holder_masked_acceptable(p_name) THEN 'name_invalid'
    WHEN p_kind <> 'natural_person' AND (p_name = '' OR char_length(p_name) > 100 OR p_name ~ '[\x01-\x1f\x7f]') THEN 'name_invalid'
    WHEN p_kind = 'natural_person' AND p_tax_id IS NOT NULL THEN 'tax_id_not_allowed'
    WHEN p_tax_id IS NOT NULL AND p_tax_id !~ '^[0-9]{8}$' THEN 'tax_id_invalid'
    WHEN p_kind = 'natural_person' AND p_representative IS NOT NULL THEN 'representative_not_allowed'
    WHEN p_representative IS NOT NULL AND (p_representative <> btrim(p_representative) OR NOT registry.holder_masked_acceptable(p_representative)) THEN 'representative_invalid'
    ELSE NULL
  END
$$;
REVOKE ALL ON FUNCTION registry.titleholder_value_problem(text, text, text, text) FROM PUBLIC;

-- 3. 表 --------------------------------------------------------------------------------------------
-- 3.1 核心：編號、來源、建立時間。永遠不變。
-- 來源：transcript（謄本，由核對函式建立）、organization（組織，由組織的管理員建立）。
CREATE TABLE registry.titleholders (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  source     text NOT NULL CHECK (source IN ('transcript', 'organization')),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON registry.titleholders FROM PUBLIC, app_rw;

-- 3.2 版本：目前的值是版本號最大的一筆。版本號從 1 連續（觸發器擋下跳號與重號）。
-- modified_by 是修改者的使用者或營運者編號。系統寫入（核對函式在沒有行為者的脈絡）時為空。
CREATE TABLE registry.titleholder_versions (
  titleholder_id       text NOT NULL REFERENCES registry.titleholders (id),
  version_no           integer NOT NULL CHECK (version_no >= 1),
  kind                 text NOT NULL,
  name                 text NOT NULL,
  tax_id               text,
  representative_masked text,
  modified_by          text,
  modified_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (titleholder_id, version_no),
  CONSTRAINT titleholder_versions_values_valid
    CHECK (registry.titleholder_value_problem(kind, name, tax_id, representative_masked) IS NULL)
);
REVOKE ALL ON registry.titleholder_versions FROM PUBLIC, app_rw;

-- 3.3 認領：哪個組織認領這位所有權人。每位至多一筆，主鍵就是唯一索引。認領不給同意權。
CREATE TABLE registry.titleholder_claims (
  titleholder_id text PRIMARY KEY REFERENCES registry.titleholders (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  claimed_by     text,
  claimed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX titleholder_claims_org_idx ON registry.titleholder_claims (org_id);
REVOKE ALL ON registry.titleholder_claims FROM PUBLIC, app_rw;

-- 3.4 併入：from_id 併入 into_id。每位至多一筆，主鍵就是唯一索引。觸發器擋下自己併入自己與形成環。
CREATE TABLE registry.titleholder_merges (
  from_id   text PRIMARY KEY REFERENCES registry.titleholders (id),
  into_id   text NOT NULL REFERENCES registry.titleholders (id),
  merged_by text,
  merged_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT titleholder_merges_not_self CHECK (from_id <> into_id)
);
REVOKE ALL ON registry.titleholder_merges FROM PUBLIC, app_rw;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['titleholders', 'titleholder_versions', 'titleholder_claims', 'titleholder_merges'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON registry.%I FOR EACH ROW EXECUTE FUNCTION registry.forbid_titleholder_change()',
      t || '_no_update_delete', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON registry.%I FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_titleholder_change()',
      t || '_no_truncate', t);
  END LOOP;
END
$$;

-- 4. 跟著併入走 -------------------------------------------------------------------------------------
-- 回傳併入鏈的終點編號。沒有併入時回自己。鏈深上限 50，觸發器已擋下環，上限只是防呆。
-- 誰能呼叫：只有其他函式與觸發器。
CREATE FUNCTION registry.titleholder_resolve(p_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, depth) AS (
    SELECT p_id, 0
    UNION ALL
    SELECT m.into_id, c.depth + 1 FROM chain c JOIN registry.titleholder_merges m ON m.from_id = c.id WHERE c.depth < 50
  )
  SELECT c.id FROM chain c ORDER BY c.depth DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.titleholder_resolve(text) FROM PUBLIC;

-- 4.1 併入不得形成環：into_id 的鏈不得走回 from_id。
CREATE FUNCTION registry.titleholder_merge_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF registry.titleholder_resolve(NEW.into_id) = NEW.from_id THEN
    RAISE EXCEPTION '所有權人的併入不得形成環' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.titleholder_merge_guard() FROM PUBLIC;
CREATE TRIGGER titleholder_merges_no_cycle BEFORE INSERT ON registry.titleholder_merges
  FOR EACH ROW EXECUTE FUNCTION registry.titleholder_merge_guard();

-- 5. 版本號與完整性：直接 SQL 也繞不過 -------------------------------------------------------------
-- 5.1 版本號必須是現有最大版本號加 1。第一版是 1。
CREATE FUNCTION registry.titleholder_version_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_max integer;
BEGIN
  SELECT coalesce(max(v.version_no), 0) INTO v_max FROM registry.titleholder_versions v WHERE v.titleholder_id = NEW.titleholder_id;
  IF NEW.version_no <> v_max + 1 THEN
    RAISE EXCEPTION '所有權人的版本號必須從 1 連續遞增' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.titleholder_version_guard() FROM PUBLIC;
CREATE TRIGGER titleholder_versions_sequence BEFORE INSERT ON registry.titleholder_versions
  FOR EACH ROW EXECUTE FUNCTION registry.titleholder_version_guard();

-- 5.2 交易結束時檢查：每位所有權人必須有第一版。組織來源必須有認領。
-- 誰能呼叫：只有觸發器。SECURITY DEFINER：延遲到交易結束才執行，不受當時的角色影響。
CREATE FUNCTION registry.titleholder_complete_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM registry.titleholder_versions v WHERE v.titleholder_id = NEW.id AND v.version_no = 1) THEN
    RAISE EXCEPTION '所有權人必須有第一版' USING ERRCODE = '23514';
  END IF;
  IF NEW.source = 'organization' AND NOT EXISTS (SELECT 1 FROM registry.titleholder_claims c WHERE c.titleholder_id = NEW.id) THEN
    RAISE EXCEPTION '組織來源的所有權人必須同時有認領' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.titleholder_complete_trigger() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER titleholders_complete AFTER INSERT ON registry.titleholders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION registry.titleholder_complete_trigger();

-- 6. 新增版本（內部）--------------------------------------------------------------------------------
-- 寫一筆新版本：版本號是現有最大版本號加 1，同一位所有權人的寫入以交易鎖排隊。
-- p_expected_source 必須與所有權人的來源相同：組織的修改入口傳 organization，核對函式傳 transcript。
--   這是核對函式專用的「新增版本」入口（謄本來源由此寫版本）。app_rw 沒有 EXECUTE，使用者的入口不得呼叫謄本來源的寫入。
-- 回傳新的版本號。所有權人不存在或來源不符時丟出例外。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.append_titleholder_version(
  p_id              text,
  p_expected_source text,
  p_kind            text,
  p_name            text,
  p_tax_id          text,
  p_representative  text,
  p_modified_by     text
) RETURNS integer
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_source text;
  v_next   integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('registry.titleholder:' || p_id, 0));
  SELECT t.source INTO v_source FROM registry.titleholders t WHERE t.id = p_id;
  IF v_source IS NULL OR v_source IS DISTINCT FROM p_expected_source THEN
    RAISE EXCEPTION '所有權人不存在，或來源與預期不符' USING ERRCODE = '23514';
  END IF;
  SELECT coalesce(max(v.version_no), 0) + 1 INTO v_next FROM registry.titleholder_versions v WHERE v.titleholder_id = p_id;
  INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name, tax_id, representative_masked, modified_by)
  VALUES (p_id, v_next, p_kind, p_name, p_tax_id, p_representative, p_modified_by);
  RETURN v_next;
END
$$;
REVOKE ALL ON FUNCTION registry.append_titleholder_version(text, text, text, text, text, text, text) FROM PUBLIC;

-- 7. registry.create_titleholder：組織的管理員建立所有權人 --------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的 admin。營運者脈絡與非成員被拒（42501）。
-- 同一交易寫入核心、第一版、認領（認領的組織是 app.org_id，沒有參數可以指定別的組織）與稽核事件 titleholder.create。
-- 回一列 (outcome, detail)：
--   created   建立成功，detail 為空。
--   invalid   值不合規，detail 是原因碼（registry.titleholder_value_problem）。不寫任何列。
--   id_taken  編號已被使用。編號是呼叫端產生的 ULID，不可猜，所以這個回應不洩漏別人的資料。
-- 稽核事件的 payload：所有權人編號與寫入的欄位名稱（沒有值的欄位不列）。
CREATE FUNCTION registry.create_titleholder(p_id text, p_kind text, p_name text, p_tax_id text, p_representative text)
RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_name    text := btrim(p_name);
  v_rep     text := nullif(btrim(p_representative), '');
  v_tax     text := nullif(btrim(p_tax_id), '');
  v_problem text;
  v_fields  jsonb;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.create_titleholder 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能建立所有權人' USING ERRCODE = '42501';
  END IF;

  v_problem := registry.titleholder_value_problem(p_kind, v_name, v_tax, v_rep);
  IF v_problem IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, v_problem;
    RETURN;
  END IF;
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '所有權人編號必須是 ULID' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO registry.titleholders (id, source) VALUES (p_id, 'organization');
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'id_taken'::text, NULL::text;
    RETURN;
  END;
  INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name, tax_id, representative_masked, modified_by)
  VALUES (p_id, 1, p_kind, v_name, v_tax, v_rep, v_party);
  INSERT INTO registry.titleholder_claims (titleholder_id, org_id, claimed_by) VALUES (p_id, v_org, v_party);

  v_fields := to_jsonb(ARRAY['kind', 'name']
    || CASE WHEN v_tax IS NOT NULL THEN ARRAY['tax_id'] ELSE ARRAY[]::text[] END
    || CASE WHEN v_rep IS NOT NULL THEN ARRAY['representative_masked'] ELSE ARRAY[]::text[] END);
  PERFORM audit.append('titleholder.create', 'titleholder', p_id,
                       jsonb_build_object('titleholder_id', p_id, 'fields', v_fields));
  RETURN QUERY SELECT 'created'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.create_titleholder(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_titleholder(text, text, text, text, text) TO app_rw;

-- 8. registry.update_titleholder：組織的管理員修改所有權人（新增一筆版本）-------------------------------
-- 誰能呼叫：與 create_titleholder 相同。
-- 只能修改 app.org_id 組織認領的、組織來源的所有權人。傳入的是修改後的完整值（種類、名稱、統一編號、代表人）。
-- 回一列 (outcome, detail)：
--   updated        新增了一筆版本。
--   unchanged      值與目前的版本完全相同，不寫版本也不寫稽核事件。
--   invalid        值不合規，detail 是原因碼。
--   not_found      所有權人不存在、沒有人認領，或不是呼叫者組織認領的。三種情況逐位元相同。
--   source_locked  所有權人是謄本來源。謄本來源的版本只由核對函式新增。
--   merged         這位所有權人已併入另一位，不能再修改。
-- 稽核事件 titleholder.update 的 payload：所有權人編號與被修改的欄位名稱。
CREATE FUNCTION registry.update_titleholder(p_id text, p_kind text, p_name text, p_tax_id text, p_representative text)
RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_name    text := btrim(p_name);
  v_rep     text := nullif(btrim(p_representative), '');
  v_tax     text := nullif(btrim(p_tax_id), '');
  v_problem text;
  v_source  text;
  v_cur     registry.titleholder_versions;
  v_changed text[] := ARRAY[]::text[];
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.update_titleholder 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能修改所有權人' USING ERRCODE = '42501';
  END IF;

  SELECT t.source INTO v_source
    FROM registry.titleholders t JOIN registry.titleholder_claims c ON c.titleholder_id = t.id
   WHERE t.id = p_id AND c.org_id = v_org;
  IF v_source IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF v_source <> 'organization' THEN
    RETURN QUERY SELECT 'source_locked'::text, NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.titleholder_merges m WHERE m.from_id = p_id) THEN
    RETURN QUERY SELECT 'merged'::text, NULL::text;
    RETURN;
  END IF;

  v_problem := registry.titleholder_value_problem(p_kind, v_name, v_tax, v_rep);
  IF v_problem IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, v_problem;
    RETURN;
  END IF;

  -- 同一位的修改排隊，之後讀到的才是最新版
  PERFORM pg_advisory_xact_lock(hashtextextended('registry.titleholder:' || p_id, 0));
  SELECT v.* INTO v_cur FROM registry.titleholder_versions v WHERE v.titleholder_id = p_id ORDER BY v.version_no DESC LIMIT 1;
  IF v_cur.kind IS DISTINCT FROM p_kind THEN v_changed := array_append(v_changed, 'kind'); END IF;
  IF v_cur.name IS DISTINCT FROM v_name THEN v_changed := array_append(v_changed, 'name'); END IF;
  IF v_cur.tax_id IS DISTINCT FROM v_tax THEN v_changed := array_append(v_changed, 'tax_id'); END IF;
  IF v_cur.representative_masked IS DISTINCT FROM v_rep THEN v_changed := array_append(v_changed, 'representative_masked'); END IF;
  IF cardinality(v_changed) = 0 THEN
    RETURN QUERY SELECT 'unchanged'::text, NULL::text;
    RETURN;
  END IF;

  PERFORM registry.append_titleholder_version(p_id, 'organization', p_kind, v_name, v_tax, v_rep, v_party);
  PERFORM audit.append('titleholder.update', 'titleholder', p_id,
                        jsonb_build_object('titleholder_id', p_id, 'fields', to_jsonb(v_changed)));
  RETURN QUERY SELECT 'updated'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.update_titleholder(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.update_titleholder(text, text, text, text, text) TO app_rw;

-- 9. 讀取：依組織讀取清單與依編號讀取 -----------------------------------------------------------------
-- 兩個函式的回傳欄位相同：
--   titleholder_id         呼叫者要求的編號（清單是認領的編號）。
--   resolved_id            跟著併入走之後的終點編號。沒有併入時與 titleholder_id 相同。
--   source、kind、name、tax_id、representative_masked、version_no  取自終點目前的版本（版本號最大的一筆）。
-- 不回認領的組織、修改者、時間與併入的紀錄。
--
-- 誰能呼叫：app_rw。兩種呼叫者：
--   組織成員：有 app.org_id 與 app.party_id、沒有 app.operator_id，而且是 app.org_id 組織的成員（任一角色）。
--   平台營運者：app.operator_id 是平台組織的成員。
--   其他呼叫者被拒（42501）。
-- 只讀。不寫稽核事件（營運者進入組織脈絡時，withTx 已寫存取紀錄）。

-- 內部：呼叫者種類。回傳 'member'、'operator'，或丟出 42501。
-- 誰能呼叫：只有其他定義者函式。
CREATE FUNCTION registry.titleholder_reader_kind() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_op    text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
    RETURN 'operator';
  END IF;
  IF v_org IS NULL OR v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員與平台營運者能讀所有權人' USING ERRCODE = '42501';
  END IF;
  RETURN 'member';
END
$$;
REVOKE ALL ON FUNCTION registry.titleholder_reader_kind() FROM PUBLIC;

-- registry.list_titleholders：app.org_id 組織認領的所有權人，依認領的先後排列。
CREATE FUNCTION registry.list_titleholders()
RETURNS TABLE (titleholder_id text, resolved_id text, source text, kind text, name text, tax_id text, representative_masked text, version_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text;
BEGIN
  PERFORM registry.titleholder_reader_kind();
  v_org := nullif(current_setting('app.org_id', true), '');
  RETURN QUERY
    SELECT c.titleholder_id, r.resolved_id, t.source, v.kind, v.name, v.tax_id, v.representative_masked, v.version_no
      FROM registry.titleholder_claims c
      CROSS JOIN LATERAL (SELECT registry.titleholder_resolve(c.titleholder_id) AS resolved_id) r
      JOIN registry.titleholders t ON t.id = r.resolved_id
      JOIN LATERAL (
        SELECT x.* FROM registry.titleholder_versions x WHERE x.titleholder_id = r.resolved_id ORDER BY x.version_no DESC LIMIT 1
      ) v ON true
     WHERE c.org_id = v_org
     ORDER BY c.claimed_at, c.titleholder_id;
END
$$;
REVOKE ALL ON FUNCTION registry.list_titleholders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.list_titleholders() TO app_rw;

-- registry.get_titleholder：依編號讀一位。
-- 組織成員讀得到的條件：p_id 被 app.org_id 組織認領。別的組織認領的、沒有人認領的、不存在的，都回 0 列，逐位元相同。
-- 平台營運者讀得到所有存在的所有權人。
CREATE FUNCTION registry.get_titleholder(p_id text)
RETURNS TABLE (titleholder_id text, resolved_id text, source text, kind text, name text, tax_id text, representative_masked text, version_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_kind text;
  v_org  text;
BEGIN
  v_kind := registry.titleholder_reader_kind();
  v_org := nullif(current_setting('app.org_id', true), '');
  RETURN QUERY
    SELECT p_id, r.resolved_id, t.source, v.kind, v.name, v.tax_id, v.representative_masked, v.version_no
      FROM (SELECT registry.titleholder_resolve(p_id) AS resolved_id) r
      JOIN registry.titleholders t ON t.id = r.resolved_id
      JOIN LATERAL (
        SELECT x.* FROM registry.titleholder_versions x WHERE x.titleholder_id = r.resolved_id ORDER BY x.version_no DESC LIMIT 1
      ) v ON true
     WHERE v_kind = 'operator'
        OR EXISTS (SELECT 1 FROM registry.titleholder_claims c WHERE c.titleholder_id = p_id AND c.org_id = v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.get_titleholder(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_titleholder(text) TO app_rw;
