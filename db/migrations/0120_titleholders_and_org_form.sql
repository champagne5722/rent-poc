-- 所有權人、第三人聲明與組織型態
--
-- - 所有權人核心、版本、認領、併入（registry，只增不改）。
-- - 第三人資料的聲明紀錄（registry，只增不改）。
-- - 組織型態的指派與轉換、管理方能力。

-- ============================================================================
-- 所有權人：四張只增表、遮罩姓名檢查與定義者函式（GitHub #463，規格 #416，ADR-0095 決議 2）。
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
--   回傳的資料取自併入鏈的終點，resolved_id 是終點的編號。這一節沒有寫入併入的函式，只有表與觸發器。
--
-- 稽核事件 titleholder.create 與 titleholder.update 寫在動作所屬組織的鏈。payload 只放所有權人編號與被寫入或被修改的欄位名稱，
--   不放姓名、統一編號與代表人。

-- 共用的觸發器函式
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

-- 值的檢查
-- 回傳第一個不合規的原因碼，合規時回 NULL。表的 CHECK 與函式共用這一份規則，所以直接寫入也繞不過。
--   種類：natural_person（自然人）、legal_entity（法人）、other（沒有法人資格的團體，例如還沒法人化的祭祀公業與神明會）。
--   自然人：名稱只存遮罩姓名，與所有權部相同用 registry.holder_masked_acceptable：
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

-- 表
-- 核心：編號、來源、建立時間。永遠不變。
-- 來源：transcript（謄本，由核對函式建立）、organization（組織，由組織的管理員建立）。
CREATE TABLE registry.titleholders (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  source     text NOT NULL CHECK (source IN ('transcript', 'organization')),
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON registry.titleholders FROM PUBLIC, app_rw;

-- 版本：目前的值是版本號最大的一筆。版本號從 1 連續（觸發器擋下跳號與重號）。
-- modified_by 是修改者的使用者或營運者編號。系統寫入（核對函式在沒有行為者的脈絡）時為空。
CREATE TABLE registry.titleholder_versions (
  titleholder_id        text NOT NULL REFERENCES registry.titleholders (id),
  version_no            integer NOT NULL CHECK (version_no >= 1),
  kind                  text NOT NULL,
  name                  text NOT NULL,
  tax_id                text,
  representative_masked text,
  modified_by           text,
  modified_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (titleholder_id, version_no),
  CONSTRAINT titleholder_versions_values_valid
    CHECK (registry.titleholder_value_problem(kind, name, tax_id, representative_masked) IS NULL)
);

REVOKE ALL ON registry.titleholder_versions FROM PUBLIC, app_rw;

-- 認領：哪個組織認領這位所有權人。每位至多一筆，主鍵就是唯一索引。認領不給同意權。
CREATE TABLE registry.titleholder_claims (
  titleholder_id text PRIMARY KEY REFERENCES registry.titleholders (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  claimed_by     text,
  claimed_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX titleholder_claims_org_idx ON registry.titleholder_claims (org_id);

REVOKE ALL ON registry.titleholder_claims FROM PUBLIC, app_rw;

-- 併入：from_id 併入 into_id。每位至多一筆，主鍵就是唯一索引。觸發器擋下自己併入自己與形成環。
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

-- 跟著併入走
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

-- 併入不得形成環：into_id 的鏈不得走回 from_id。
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

-- 版本號與完整性：直接 SQL 也繞不過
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

-- 交易結束時檢查：每位所有權人必須有第一版。組織來源必須有認領。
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

-- 新增版本（內部）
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

-- registry.create_titleholder：組織的管理員建立所有權人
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

-- registry.update_titleholder：組織的管理員修改所有權人（新增一筆版本）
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

-- 讀取：依組織讀取清單與依編號讀取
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
--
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

-- ============================================================================
-- 第三人資料的聲明紀錄：一張只增表與兩個定義者函式（GitHub #464，規格 #416）。
--
-- 背景：管理員登記沒有帳號的第三人（家人、共有人、法定代理關係的雙方、信託的關係人）之前，必須留下聲明：
-- 這位第三人的資料是經本人或其法定代理人同意取得，或有法定依據。這一節只提供紀錄與檢查，沒有畫面。
-- 規則「沒有聲明時，後續票不得登記無帳號的第三人」由登記的各票呼叫 registry.has_third_party_declaration 強制。
-- 謄本來源的所有權人不需要聲明（第二類謄本任何人得申請，土地登記規則第 24-1 條第 3 項）。
--
-- 做什麼：
--   1. registry.third_party_declarations：只增表。欄位有聲明者、日期、依據種類、說明、對象種類、對象編號、所屬組織。
--      觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何直接權限，讀寫只經定義者函式。
--   2. registry.third_party_subject_kind_ok：對象種類的列舉，放在函式裡。表的 CHECK 與記錄函式共用這一份。
--      現在有 titleholder（所有權人）、legal_representation（法定代理關係）、trust_party（信託關係人）。
--      #543 要加 signing_request（同意簽署要求）時，用 CREATE OR REPLACE 這個函式，不必改表。
--   3. registry.record_third_party_declaration：記錄聲明，同一交易寫稽核事件。
--   4. registry.has_third_party_declaration：檢查某個對象有沒有聲明。
--
-- 為什麼放在 registry：與 #463 的所有權人相同，隔離靠函式內的檢查，函式只認 app.org_id，不收組織參數。
--   表是 registry 的定義者專用表，app_rw 沒有任何權限，所以別的組織讀不到列。
--
-- 依據種類（保守預設，不得寫成已確定。法務清單 #209 還沒有答案，結論回來不需要聲明時，由後續票拿掉，表不必改）：
--   consent_obtained  已取得本人或其法定代理人同意。說明得為空。
--   legal_basis       法定依據。必須附一句說明，說明存在這張表，不放進稽核事件。
--
-- 誰能寫：app.org_id 組織的管理員與業務人員（能發起電子簽署的成員，依據 #505 留言第 3 題）。唯讀成員、營運者脈絡、非成員被拒（42501）。
-- 誰能查：app.org_id 組織的成員（任一角色）。營運者脈絡被拒。只查得到自己組織的聲明，別的組織的聲明對這個函式不存在。
--
-- 稽核事件 third_party_declaration.record 寫在動作所屬組織的鏈。payload 只放聲明編號、對象種類、對象編號與依據種類，
--   不放說明，也不放第三人的任何資料。

-- 共用的觸發器函式
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.forbid_third_party_declaration_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '聲明紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_third_party_declaration_change() FROM PUBLIC;

-- 對象種類的列舉
-- 誰能呼叫：只有其他函式與表的 CHECK。不讀任何表。後續票用 CREATE OR REPLACE 擴充。
CREATE FUNCTION registry.third_party_subject_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_kind IS NOT NULL AND p_kind IN ('titleholder', 'legal_representation', 'trust_party')
$$;
REVOKE ALL ON FUNCTION registry.third_party_subject_kind_ok(text) FROM PUBLIC;

-- 表
-- declared_on 是台北日期。declared_by 是聲明者的 party 編號，由函式從 app.party_id 取得。
-- basis_note：依據是法定依據時必填（1 到 200 字，無控制字元），其他依據必須是空。
CREATE TABLE registry.third_party_declarations (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text NOT NULL REFERENCES control.orgs (id),
  declared_by  text NOT NULL REFERENCES control.parties (id),
  declared_on  date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date),
  basis        text NOT NULL CHECK (basis IN ('consent_obtained', 'legal_basis')),
  basis_note   text,
  subject_kind text NOT NULL,
  subject_id   text NOT NULL CHECK (subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT third_party_declarations_subject_kind_valid CHECK (registry.third_party_subject_kind_ok(subject_kind)),
  CONSTRAINT third_party_declarations_note_valid CHECK (
    CASE basis
      WHEN 'legal_basis' THEN basis_note IS NOT NULL AND btrim(basis_note) <> '' AND basis_note = btrim(basis_note)
                              AND char_length(basis_note) <= 200 AND basis_note !~ '[\x01-\x1f\x7f]'
      ELSE basis_note IS NULL
    END)
);

-- 檢查函式依 (組織, 對象種類, 對象編號) 查
CREATE INDEX third_party_declarations_subject_idx ON registry.third_party_declarations (org_id, subject_kind, subject_id);

REVOKE ALL ON registry.third_party_declarations FROM PUBLIC, app_rw;

CREATE TRIGGER third_party_declarations_no_update_delete BEFORE UPDATE OR DELETE ON registry.third_party_declarations
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_third_party_declaration_change();

CREATE TRIGGER third_party_declarations_no_truncate BEFORE TRUNCATE ON registry.third_party_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_third_party_declaration_change();

-- registry.record_third_party_declaration：記錄聲明
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的 admin 或 staff。營運者脈絡與非成員被拒（42501）。
-- 同一交易寫入聲明與稽核事件。組織是 app.org_id，聲明者是 app.party_id，沒有參數可以指定。
-- 回一列 (outcome, detail)：
--   recorded  寫入成功，detail 為空。
--   invalid   值不合規，detail 是原因碼，不寫任何列：
--               subject_kind_invalid 對象種類不在列舉內、subject_id_invalid 對象編號不是 ULID、basis_invalid 依據種類不在兩種之內、
--               note_required 法定依據沒有說明、note_not_allowed 同意取得卻附了說明、note_invalid 說明太長或含控制字元。
--   id_taken  編號已被使用。編號是呼叫端產生的 ULID，不可猜，所以這個回應不洩漏別人的資料。
-- 同一個對象可有多筆聲明（只增，不覆蓋）。這個函式不檢查對象存在：聲明在登記之前，對象編號由登記的票先產生。
CREATE FUNCTION registry.record_third_party_declaration(
  p_id           text,
  p_subject_kind text,
  p_subject_id   text,
  p_basis        text,
  p_basis_note   text
) RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_note  text := nullif(btrim(p_basis_note), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.record_third_party_declaration 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能記錄第三人資料的聲明' USING ERRCODE = '42501';
  END IF;

  IF NOT registry.third_party_subject_kind_ok(p_subject_kind) THEN
    RETURN QUERY SELECT 'invalid'::text, 'subject_kind_invalid'::text;
    RETURN;
  END IF;
  IF p_subject_id IS NULL OR p_subject_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RETURN QUERY SELECT 'invalid'::text, 'subject_id_invalid'::text;
    RETURN;
  END IF;
  IF p_basis IS NULL OR p_basis NOT IN ('consent_obtained', 'legal_basis') THEN
    RETURN QUERY SELECT 'invalid'::text, 'basis_invalid'::text;
    RETURN;
  END IF;
  IF p_basis = 'legal_basis' AND v_note IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_required'::text;
    RETURN;
  END IF;
  IF p_basis = 'consent_obtained' AND v_note IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_not_allowed'::text;
    RETURN;
  END IF;
  IF v_note IS NOT NULL AND (char_length(v_note) > 200 OR v_note ~ '[\x01-\x1f\x7f]') THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_invalid'::text;
    RETURN;
  END IF;
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '聲明編號必須是 ULID' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO registry.third_party_declarations (id, org_id, declared_by, basis, basis_note, subject_kind, subject_id)
    VALUES (p_id, v_org, v_party, p_basis, v_note, p_subject_kind, p_subject_id);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'id_taken'::text, NULL::text;
    RETURN;
  END;

  PERFORM audit.append('third_party_declaration.record', 'third_party_declaration', p_id,
                       jsonb_build_object('declaration_id', p_id, 'subject_kind', p_subject_kind,
                                          'subject_id', p_subject_id, 'basis', p_basis));
  RETURN QUERY SELECT 'recorded'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.record_third_party_declaration(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_third_party_declaration(text, text, text, text, text) TO app_rw;

-- 內部：某個組織對某個對象有沒有聲明。判定只有這一份，對外的檢查與動產的持有關係（0319）都呼叫它。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.org_has_third_party_declaration(p_org_id text, p_subject_kind text, p_subject_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.third_party_declarations d
     WHERE d.org_id = p_org_id AND d.subject_kind = p_subject_kind AND d.subject_id = p_subject_id)
$$;
REVOKE ALL ON FUNCTION registry.org_has_third_party_declaration(text, text, text) FROM PUBLIC;

-- registry.has_third_party_declaration：檢查某個對象有沒有聲明
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的成員（任一角色）。營運者脈絡與非成員被拒（42501）。
-- 回傳 boolean：app.org_id 組織對這個對象有至少一筆聲明時是 true。別的組織的聲明、不存在的對象與不合規的對象種類，一律是 false，
-- 三者逐位元相同。只讀，不寫稽核事件。登記無帳號第三人的各票必須在寫入前呼叫，回傳 false 時拒絕登記。
CREATE FUNCTION registry.has_third_party_declaration(p_subject_kind text, p_subject_id text) RETURNS boolean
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
    RAISE EXCEPTION '只有組織成員能查第三人資料的聲明' USING ERRCODE = '42501';
  END IF;
  RETURN registry.org_has_third_party_declaration(v_org, p_subject_kind, p_subject_id);
END
$$;
REVOKE ALL ON FUNCTION registry.has_third_party_declaration(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.has_third_party_declaration(text, text) TO app_rw;

-- ============================================================================
-- 組織型態與管理方能力函式（GitHub #466，規格 #416，ADR-0095 決議 3、ADR-0017 決議 5 與 9）。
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

-- 觸發器：app_rw 新增組織時不得直接寫型態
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

-- 內部函式：收組織編號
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

-- registry.assign_org_form：型態指派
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

-- registry.convert_org_form：型態轉換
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

-- 讀取函式
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的成員（任一角色）。營運者脈絡與非成員被拒（42501）。
-- 只回 app.org_id 組織自己的值，不收組織參數。
--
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
