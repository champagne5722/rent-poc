-- 所有權人的寫入入口：組織自己的或外人（#855 丙段，ADR-0095 決議 2、#461 的預設持有）。
--
-- 做什麼：
--   1. registry.titleholder_relations：組織建立所有權人時記下這位是組織自己的（own），還是外人（external）。只增不改。
--      組織自己的：本人、家族成員、法人本身、商號的出資人或合夥人。外人：例如出租設備給組織的公司，它持有放在租賃單位的動產，
--      但不是組織的所有權人群。謄本來源的所有權人沒有這一列：它們是核對過的物件所有權人，算組織自己的。
--   2. registry.create_titleholder：建立組織來源的所有權人。原本在 0120，這裡加上 p_relation 與注入的時間 p_now
--      （示範資料能寫過去的時間；空值時用資料庫時間）。
--   3. 動產的預設持有人（registry.default_movable_holders，0319）只帶入組織自己的、而且已核對的所有權人。外人不帶入，
--      也不讓組織自己的所有權人變成歸屬待確認。使用者仍得明確把外人選為持有人。
--
-- 誰能讀寫：表 REVOKE ALL FROM PUBLIC, app_rw，只經定義者函式。

CREATE TABLE registry.titleholder_relations (
  titleholder_id text PRIMARY KEY REFERENCES registry.titleholders (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  relation       text NOT NULL CHECK (relation IN ('own', 'external')),
  recorded_by    text,
  recorded_at    timestamptz NOT NULL
);

REVOKE ALL ON registry.titleholder_relations FROM PUBLIC, app_rw;

CREATE TRIGGER titleholder_relations_no_update_delete BEFORE UPDATE OR DELETE ON registry.titleholder_relations
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_titleholder_change();
CREATE TRIGGER titleholder_relations_no_truncate BEFORE TRUNCATE ON registry.titleholder_relations
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_titleholder_change();

-- 所有權人是不是組織自己的：謄本來源一律是；組織來源看 registry.titleholder_relations。
-- 誰能呼叫：只有定義者函式。
CREATE FUNCTION registry.titleholder_is_own(p_titleholder_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT CASE t.source
           WHEN 'transcript' THEN true
           ELSE coalesce((SELECT r.relation = 'own' FROM registry.titleholder_relations r WHERE r.titleholder_id = t.id), false)
         END
    FROM registry.titleholders t WHERE t.id = p_titleholder_id
$$;
REVOKE ALL ON FUNCTION registry.titleholder_is_own(text) FROM PUBLIC;

-- registry.create_titleholder：組織的管理員建立所有權人
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的 admin。營運者脈絡與非成員被拒（42501）。
-- 同一交易寫入核心、第一版、認領（認領的組織是 app.org_id，沒有參數可以指定別的組織）、組織自己或外人，與稽核事件 titleholder.create。
-- 回一列 (outcome, detail)：
--   created   建立成功，detail 為空。
--   invalid   值不合規，detail 是原因碼（relation_invalid，或 registry.titleholder_value_problem 的原因碼）。不寫任何列。
--   id_taken  編號已被使用。編號是呼叫端產生的 ULID，不可猜，所以這個回應不洩漏別人的資料。
-- 稽核事件的 payload：所有權人編號、寫入的欄位名稱（沒有值的欄位不列）與 relation。不放姓名、統一編號與代表人。
CREATE FUNCTION registry.create_titleholder(
  p_id text, p_kind text, p_name text, p_tax_id text, p_representative text, p_relation text, p_now timestamptz)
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
  v_at      timestamptz := coalesce(p_now, now());
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.create_titleholder');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.create_titleholder 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能建立所有權人' USING ERRCODE = '42501';
  END IF;

  IF p_relation IS NULL OR p_relation NOT IN ('own', 'external') THEN
    RETURN QUERY SELECT 'invalid'::text, 'relation_invalid'::text;
    RETURN;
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
    INSERT INTO registry.titleholders (id, source, created_at) VALUES (p_id, 'organization', v_at);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'id_taken'::text, NULL::text;
    RETURN;
  END;
  INSERT INTO registry.titleholder_versions (titleholder_id, version_no, kind, name, tax_id, representative_masked, modified_by, modified_at)
  VALUES (p_id, 1, p_kind, v_name, v_tax, v_rep, v_party, v_at);
  INSERT INTO registry.titleholder_claims (titleholder_id, org_id, claimed_by, claimed_at) VALUES (p_id, v_org, v_party, v_at);
  INSERT INTO registry.titleholder_relations (titleholder_id, org_id, relation, recorded_by, recorded_at) VALUES (p_id, v_org, p_relation, v_party, v_at);

  v_fields := to_jsonb(ARRAY['kind', 'name']
    || CASE WHEN v_tax IS NOT NULL THEN ARRAY['tax_id'] ELSE ARRAY[]::text[] END
    || CASE WHEN v_rep IS NOT NULL THEN ARRAY['representative_masked'] ELSE ARRAY[]::text[] END);
  PERFORM audit.append('titleholder.create', 'titleholder', p_id,
                       jsonb_build_object('titleholder_id', p_id, 'fields', v_fields, 'relation', p_relation));
  RETURN QUERY SELECT 'created'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.create_titleholder(text, text, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_titleholder(text, text, text, text, text, text, timestamptz) TO app_rw;

-- registry.my_titleholder_relations：呼叫者組織認領的組織來源所有權人，各是組織自己的還是外人。
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者是 app.org_id 組織的成員（任一角色）。營運者脈絡與非成員被拒（42501）。
-- 只回自己組織的列，不收參數。謄本來源的所有權人不在結果裡（它們算組織自己的）。
CREATE FUNCTION registry.my_titleholder_relations() RETURNS TABLE (titleholder_id text, relation text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能讀所有權人' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.titleholder_id, r.relation
    FROM registry.titleholder_relations r
    JOIN registry.titleholder_claims c ON c.titleholder_id = r.titleholder_id AND c.org_id = v_org
   WHERE r.org_id = v_org
   ORDER BY r.titleholder_id;
END
$$;
REVOKE ALL ON FUNCTION registry.my_titleholder_relations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.my_titleholder_relations() TO app_rw;
