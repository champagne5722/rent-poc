-- 持有關係的共用檢查，與動產的持有關係（#511，規格 #461「動產的持有關係表」、#416「持有關係」）。
--
-- 內容：
--   1. registry.share_ok、registry.holding_set_problem：四種持有方式的規則。輸入是一組有效的持有關係，不綁定特定的表。
--      物件的持有關係（#465）之後呼叫同一個函式，不得另寫一套。
--   2. org.movable_holdings、org.movable_holding_endings：只增不改。有效的持有關係是沒有結束紀錄的那些。
--      一筆動產沒有任何有效的持有關係，就是歸屬待確認。這不阻擋任何動作。
--   3. 呼叫者組織能不能引用某位所有權人、登記動產時的預設持有人、持有摘要的讀取函式。
-- 所有權人在 registry（0120），這裡記編號，用一般欄位，不建外鍵。

-- ============================================================================
-- 共用檢查

-- 應有部分：兩個正整數，分子不大於分母，分母不超過六位數（土地登記規則第 43 條第 2 項）。
-- 這兩個函式不讀任何表。標成定義者函式，是因為 registry 裡 app_rw 能執行的函式一律必須是（rls-penetration.test.ts）。
CREATE FUNCTION registry.share_ok(p_num integer, p_den integer) RETURNS boolean
LANGUAGE sql IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_num IS NOT NULL AND p_den IS NOT NULL AND p_num >= 1 AND p_den <= 999999 AND p_num <= p_den
$$;
REVOKE ALL ON FUNCTION registry.share_ok(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.share_ok(integer, integer) TO app_rw;

-- 一組有效的持有關係合不合規。合規回 NULL，不合規回第一個原因碼。
-- p_source：self_declared 使用者申報（動產），transcript 平台核對謄本（物件）。
-- p_holdings：jsonb 陣列，每個元素是
--   {mode, share_num, share_den, potential_num, potential_den, basis}，沒有的欄位放 null 或不放。
-- mode：sole 單獨所有、common 分別共有、joint 公同共有、trust 信託。
-- 規則：
--   空的集合合規（動產的歸屬待確認）。需要至少一筆的資產由呼叫端另外檢查。
--   mode_invalid       持有的方式不在四種之內。
--   mixed_mode         同一件資產同時只有一種方式。
--   sole_rule          單獨所有：剛好 1 筆，應有部分 1 比 1。
--   common_count       分別共有：2 筆以上。
--   joint_count        公同共有：2 筆以上。
--   share_invalid      應有部分不合格式。單獨所有與分別共有必填。信託能不填，填了就要合格式。
--   share_not_allowed  公同共有沒有應有部分。
--   potential_invalid  公同共有必須有潛在應有部分。其他方式不得有。
--   share_total        分別共有的應有部分、公同共有的潛在應有部分，合計必須等於 1。信託的應有部分合計不得大於 1。
--   basis_required     公同共有必須有依據，而且每一筆相同。使用者申報時不得是「未載明」。
--   basis_not_allowed  其他方式不得有依據。
-- 合計用整數通分計算，不用浮點數。
CREATE FUNCTION registry.holding_set_problem(p_source text, p_holdings jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_count integer := coalesce(jsonb_array_length(p_holdings), 0);
  v_mode  text;
  v_basis text;
  v_row   record;
  v_num   numeric := 0;
  v_den   numeric := 1;
  v_gcd   numeric;
  v_n     integer;
  v_d     integer;
  v_shares integer := 0;
BEGIN
  IF v_count = 0 THEN
    RETURN NULL;
  END IF;
  v_mode := p_holdings -> 0 ->> 'mode';
  IF v_mode IS NULL OR v_mode NOT IN ('sole', 'common', 'joint', 'trust') THEN
    RETURN 'mode_invalid';
  END IF;
  v_basis := p_holdings -> 0 ->> 'basis';

  FOR v_row IN
    SELECT * FROM jsonb_to_recordset(p_holdings)
      AS h(mode text, share_num integer, share_den integer, potential_num integer, potential_den integer, basis text)
  LOOP
    IF v_row.mode IS NULL OR v_row.mode NOT IN ('sole', 'common', 'joint', 'trust') THEN
      RETURN 'mode_invalid';
    END IF;
    IF v_row.mode <> v_mode THEN
      RETURN 'mixed_mode';
    END IF;

    IF v_mode = 'joint' THEN
      IF v_row.share_num IS NOT NULL OR v_row.share_den IS NOT NULL THEN
        RETURN 'share_not_allowed';
      END IF;
      IF NOT registry.share_ok(v_row.potential_num, v_row.potential_den) THEN
        RETURN 'potential_invalid';
      END IF;
      IF v_row.basis IS DISTINCT FROM v_basis OR v_basis IS NULL
         OR v_basis NOT IN ('inheritance', 'partnership', 'co_trustees', 'other_law_or_custom', 'unstated')
         OR (v_basis = 'unstated' AND p_source IS DISTINCT FROM 'transcript') THEN
        RETURN 'basis_required';
      END IF;
      v_n := v_row.potential_num;
      v_d := v_row.potential_den;
    ELSE
      IF v_row.potential_num IS NOT NULL OR v_row.potential_den IS NOT NULL THEN
        RETURN 'potential_invalid';
      END IF;
      IF v_row.basis IS NOT NULL THEN
        RETURN 'basis_not_allowed';
      END IF;
      IF v_mode = 'trust' AND v_row.share_num IS NULL AND v_row.share_den IS NULL THEN
        CONTINUE;
      END IF;
      IF NOT registry.share_ok(v_row.share_num, v_row.share_den) THEN
        RETURN 'share_invalid';
      END IF;
      v_n := v_row.share_num;
      v_d := v_row.share_den;
    END IF;

    v_shares := v_shares + 1;
    v_num := v_num * v_d + v_n * v_den;
    v_den := v_den * v_d;
    v_gcd := gcd(v_num, v_den);
    v_num := div(v_num, v_gcd);
    v_den := div(v_den, v_gcd);
  END LOOP;

  IF v_mode = 'sole' AND (v_count <> 1 OR v_num <> v_den) THEN
    RETURN 'sole_rule';
  END IF;
  IF v_mode = 'common' AND v_count < 2 THEN
    RETURN 'common_count';
  END IF;
  IF v_mode = 'joint' AND v_count < 2 THEN
    RETURN 'joint_count';
  END IF;
  IF v_mode IN ('common', 'joint') AND v_num <> v_den THEN
    RETURN 'share_total';
  END IF;
  IF v_mode = 'trust' AND v_shares > 0 AND v_num > v_den THEN
    RETURN 'share_total';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.holding_set_problem(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.holding_set_problem(text, jsonb) TO app_rw;

-- ============================================================================
-- 引用所有權人

-- 呼叫者組織能不能讓這位所有權人持有動產。能用回 NULL，不能用回原因碼。
--   not_found             不是呼叫者組織認領的。別的組織認領的、沒有人認領的、不存在的，結果相同。
--   declaration_required  組織來源的所有權人，呼叫者組織還沒有第三人資料的聲明（#464）。
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡一律 not_found。只讀。
CREATE FUNCTION registry.movable_holder_problem(p_titleholder_id text) RETURNS text
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_source text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN 'not_found';
  END IF;
  SELECT t.source INTO v_source
    FROM registry.titleholder_claims c JOIN registry.titleholders t ON t.id = c.titleholder_id
   WHERE c.titleholder_id = p_titleholder_id AND c.org_id = v_org;
  IF v_source IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF v_source = 'organization' AND NOT registry.org_has_third_party_declaration(v_org, 'titleholder', p_titleholder_id) THEN
    RETURN 'declaration_required';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.movable_holder_problem(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.movable_holder_problem(text) TO app_rw;

-- 登記動產時的預設持有人：呼叫者組織認領、而且是組織自己的所有權人，跟著併入走，同一位只算一次（#855 丙段）。
-- 組織自己的由 registry.titleholder_is_own 判斷（0325，plpgsql 在執行時才解析）：謄本來源，或組織來源而記為 own。
-- 外人（external，例如出租設備的公司）不帶入，也不算進下面「有任何一位不能引用」的判斷。
-- 回零列（動產是歸屬待確認）的情形：
--   組織沒有自己的所有權人。
--   組織的執業主體是商號：獨資還是合夥還沒有紀錄（#470），合夥財產是合夥人公同共有（民法第 668 條），不得猜成單獨所有。
--   有任何一位不能引用（還沒有第三人資料的聲明）：少列一位會讓其他人的應有部分變多，所以整組不帶。
-- 誰能呼叫：app_rw，在組織脈絡內。只讀。
CREATE FUNCTION registry.default_movable_holders() RETURNS TABLE (titleholder_id text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.practice_entities e WHERE e.org_id = v_org AND e.entity_type = 'firm') THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.titleholder_claims c WHERE c.org_id = v_org AND registry.titleholder_is_own(c.titleholder_id)
               AND registry.movable_holder_problem(c.titleholder_id) IS NOT NULL) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT q.titleholder_id
    FROM (
      SELECT DISTINCT ON (registry.titleholder_resolve(c.titleholder_id)) c.titleholder_id, c.claimed_at
        FROM registry.titleholder_claims c
       WHERE c.org_id = v_org AND registry.titleholder_is_own(c.titleholder_id)
       ORDER BY registry.titleholder_resolve(c.titleholder_id), c.claimed_at, c.titleholder_id
    ) q
   ORDER BY q.claimed_at, q.titleholder_id;
END
$$;
REVOKE ALL ON FUNCTION registry.default_movable_holders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.default_movable_holders() TO app_rw;

-- ============================================================================
-- 表

-- 動產的持有關係：一位所有權人持有一件動產。來源一律是使用者申報。
-- is_presumed：應有部分不明時推定均等（民法第 817 條第 2 項），顯示時必須標記。
-- basis_note：依據是其他法律或習慣時必填一句說明。
CREATE TABLE org.movable_holdings (
  id                  text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id              text NOT NULL REFERENCES control.orgs (id),
  movable_id          text NOT NULL,
  titleholder_id      text NOT NULL CHECK (titleholder_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  mode                text NOT NULL CHECK (mode IN ('sole', 'common', 'joint', 'trust')),
  share_num           integer,
  share_den           integer,
  potential_num       integer,
  potential_den       integer,
  is_presumed         boolean NOT NULL DEFAULT false,
  basis               text CHECK (basis IN ('inheritance', 'partnership', 'co_trustees', 'other_law_or_custom')),
  basis_note          text,
  started_on          date NOT NULL,
  source              text NOT NULL DEFAULT 'self_declared' CHECK (source = 'self_declared'),
  created_by_party_id text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CONSTRAINT movable_holdings_movable_fk FOREIGN KEY (org_id, movable_id) REFERENCES org.movables (org_id, id),
  CONSTRAINT movable_holdings_share CHECK (
    (share_num IS NULL AND share_den IS NULL) OR registry.share_ok(share_num, share_den)),
  CONSTRAINT movable_holdings_potential CHECK (
    (potential_num IS NULL AND potential_den IS NULL) OR registry.share_ok(potential_num, potential_den)),
  CONSTRAINT movable_holdings_joint CHECK (
    CASE WHEN mode = 'joint'
      THEN share_num IS NULL AND potential_num IS NOT NULL AND basis IS NOT NULL
      ELSE potential_num IS NULL AND basis IS NULL
    END),
  CONSTRAINT movable_holdings_basis_note CHECK (
    CASE WHEN basis = 'other_law_or_custom'
      THEN basis_note IS NOT NULL AND btrim(basis_note) <> '' AND char_length(basis_note) <= 200
      ELSE basis_note IS NULL
    END)
);
ALTER TABLE org.movable_holdings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_holdings FORCE ROW LEVEL SECURITY;

CREATE INDEX movable_holdings_by_movable ON org.movable_holdings (org_id, movable_id, id);

-- 結束紀錄：每筆持有關係至多一筆。迄日由這裡推出，沒有結束紀錄代表現在仍有效。
CREATE TABLE org.movable_holding_endings (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  holding_id        text NOT NULL,
  ended_on          date NOT NULL,
  ended_by_party_id text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, holding_id),
  CONSTRAINT movable_holding_endings_holding_fk FOREIGN KEY (org_id, holding_id) REFERENCES org.movable_holdings (org_id, id)
);
ALTER TABLE org.movable_holding_endings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_holding_endings FORCE ROW LEVEL SECURITY;

-- ============================================================================
-- 觸發器

CREATE FUNCTION org.movable_holdings_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產的持有關係只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION org.movable_holdings_forbid_change() FROM PUBLIC;

-- 新增持有關係：動產必須是使用中，所有權人必須能引用，建立者取自交易脈絡。
CREATE FUNCTION org.movable_holdings_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status  text;
  v_problem text;
BEGIN
  SELECT m.status INTO v_status FROM org.movables m WHERE m.org_id = NEW.org_id AND m.id = NEW.movable_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION '動產不存在' USING ERRCODE = '23503';
  END IF;
  IF v_status <> 'in_use' THEN
    RAISE EXCEPTION '不再使用的動產整筆唯讀，不得改持有關係';
  END IF;
  v_problem := registry.movable_holder_problem(NEW.titleholder_id);
  IF v_problem = 'not_found' THEN
    RAISE EXCEPTION '所有權人不存在' USING ERRCODE = '23503';
  ELSIF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '這位所有權人還沒有第三人資料的聲明' USING ERRCODE = '23514';
  END IF;
  NEW.created_by_party_id := nullif(current_setting('app.party_id', true), '');
  NEW.created_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movable_holdings_before_insert() FROM PUBLIC;

-- 結束持有關係：動產必須是使用中，迄日不得早於起日。
CREATE FUNCTION org.movable_holding_endings_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status  text;
  v_started date;
BEGIN
  SELECT m.status, h.started_on INTO v_status, v_started
    FROM org.movable_holdings h JOIN org.movables m ON m.org_id = h.org_id AND m.id = h.movable_id
   WHERE h.org_id = NEW.org_id AND h.id = NEW.holding_id FOR UPDATE OF m;
  IF v_status IS NULL THEN
    RAISE EXCEPTION '持有關係不存在' USING ERRCODE = '23503';
  END IF;
  IF v_status <> 'in_use' THEN
    RAISE EXCEPTION '不再使用的動產整筆唯讀，不得改持有關係';
  END IF;
  IF NEW.ended_on < v_started THEN
    RAISE EXCEPTION '持有關係的迄日不得早於起日' USING ERRCODE = '23514';
  END IF;
  NEW.ended_by_party_id := nullif(current_setting('app.party_id', true), '');
  NEW.created_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movable_holding_endings_before_insert() FROM PUBLIC;

-- 交易結束時，檢查這件動產有效的持有關係集合。修改持有是先結束舊的、再新增新的，中途的集合不合規，所以延遲到最後。
-- 定義者函式：延遲到交易結束才執行，不受當時的角色影響。RLS 依交易的組織脈絡生效。
CREATE FUNCTION org.movable_holdings_check_set() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_movable text;
  v_problem text;
BEGIN
  IF TG_TABLE_NAME = 'movable_holdings' THEN
    v_movable := NEW.movable_id;
  ELSE
    SELECT h.movable_id INTO v_movable FROM org.movable_holdings h WHERE h.org_id = NEW.org_id AND h.id = NEW.holding_id;
  END IF;
  SELECT registry.holding_set_problem('self_declared', coalesce(jsonb_agg(jsonb_build_object(
           'mode', h.mode, 'share_num', h.share_num, 'share_den', h.share_den,
           'potential_num', h.potential_num, 'potential_den', h.potential_den, 'basis', h.basis) ORDER BY h.id), '[]'::jsonb))
    INTO v_problem
    FROM org.movable_holdings h
   WHERE h.org_id = NEW.org_id AND h.movable_id = v_movable
     AND NOT EXISTS (SELECT 1 FROM org.movable_holding_endings e WHERE e.org_id = h.org_id AND e.holding_id = h.id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '動產的持有關係不合規則：%', v_problem USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.movable_holdings_check_set() FROM PUBLIC;

CREATE TRIGGER movable_holdings_before_insert BEFORE INSERT ON org.movable_holdings
  FOR EACH ROW EXECUTE FUNCTION org.movable_holdings_before_insert();
CREATE TRIGGER movable_holdings_immutable BEFORE UPDATE OR DELETE ON org.movable_holdings
  FOR EACH ROW EXECUTE FUNCTION org.movable_holdings_forbid_change();
CREATE TRIGGER movable_holdings_no_truncate BEFORE TRUNCATE ON org.movable_holdings
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_holdings_forbid_change();
CREATE CONSTRAINT TRIGGER movable_holdings_set_valid AFTER INSERT ON org.movable_holdings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.movable_holdings_check_set();

CREATE TRIGGER movable_holding_endings_before_insert BEFORE INSERT ON org.movable_holding_endings
  FOR EACH ROW EXECUTE FUNCTION org.movable_holding_endings_before_insert();
CREATE TRIGGER movable_holding_endings_immutable BEFORE UPDATE OR DELETE ON org.movable_holding_endings
  FOR EACH ROW EXECUTE FUNCTION org.movable_holdings_forbid_change();
CREATE TRIGGER movable_holding_endings_no_truncate BEFORE TRUNCATE ON org.movable_holding_endings
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_holdings_forbid_change();
CREATE CONSTRAINT TRIGGER movable_holding_endings_set_valid AFTER INSERT ON org.movable_holding_endings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.movable_holdings_check_set();

-- ============================================================================
-- 權限與 RLS：只增，app_rw 只有 SELECT 與 INSERT。

REVOKE ALL ON org.movable_holdings, org.movable_holding_endings FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.movable_holdings, org.movable_holding_endings FROM app_rw;
GRANT SELECT, INSERT ON org.movable_holdings, org.movable_holding_endings TO app_rw;

CREATE POLICY org_isolation ON org.movable_holdings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY org_isolation ON org.movable_holding_endings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- registry.movable_holding_summary：動產目前有效的持有關係，含所有權人的名稱。
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列（營運端不讀動產，規格 #461）。
-- 回什麼：p_movable_ids 之中，呼叫者組織自己的動產的有效持有關係，一筆一列，依建立順序。
--   名稱：自然人是遮罩姓名，法人與其他是完整名稱（取併入鏈終點的最新版本）。只回呼叫者組織自己認領的所有權人。
--   別的組織的動產、不存在的動產與歸屬待確認的動產，都是零列。
CREATE FUNCTION registry.movable_holding_summary(p_movable_ids text[])
RETURNS TABLE (movable_id text, holding_id text, titleholder_id text, holder_name text, mode text,
               share_num integer, share_den integer, is_presumed boolean, basis text, started_on date)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT h.movable_id, h.id, h.titleholder_id, v.name, h.mode, h.share_num, h.share_den, h.is_presumed, h.basis, h.started_on
    FROM org.movable_holdings h
    JOIN registry.titleholder_claims c ON c.titleholder_id = h.titleholder_id AND c.org_id = v_org
    JOIN LATERAL (
      SELECT x.name FROM registry.titleholder_versions x
       WHERE x.titleholder_id = registry.titleholder_resolve(h.titleholder_id) ORDER BY x.version_no DESC LIMIT 1
    ) v ON true
   WHERE h.org_id = v_org AND h.movable_id = ANY (p_movable_ids)
     AND NOT EXISTS (SELECT 1 FROM org.movable_holding_endings e WHERE e.org_id = h.org_id AND e.holding_id = h.id)
   ORDER BY h.movable_id, h.id;
END
$$;
REVOKE ALL ON FUNCTION registry.movable_holding_summary(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.movable_holding_summary(text[]) TO app_rw;
