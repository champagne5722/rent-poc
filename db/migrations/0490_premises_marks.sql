-- 物件的登記標示（#1480，規格 #1478，ADR-0120）。
--
-- 登記標示是物件在建物登記簿標示部上的事實，加上車位：基地坐落的段、小段與地號，專有部分面積共計，
-- 主建物，附屬建物，共有部分，車位。內容的型別是 src/lib/premises-mark/types.ts 的 PremisesMark。
--
-- 為什麼掛在錨點（registry.anchors），不掛在租賃單位或各組織的營運資料：
--   登記標示是整個建號的事實，一個物件底下的每個租賃單位都相同，全系統只存一份（ADR-0120 決議 1，補充 ADR-0027 決議 7）。
--   登錄申請也是一個錨點（established_at 空值），所以申請階段填的那一份掛在申請自己的錨點，兩份申請主張同一個建號時各存各的。
--
-- 讀取（registry.get_premises_mark）：
--   誰能讀：呼叫者組織持有這個租賃單位（registry.org_holds_unit：自己登錄的，或因為有效的申請而持有），和讀建號相同。
--   讀哪一份：沿錨點的合併鏈走到存續的錨點。存續的錨點有登記標示時讀它；沒有時讀單位自己的錨點那一份。
--     申請通過、自己成立：存續的錨點就是自己，讀申請階段填的那一份。
--     申請併入既有的物件：讀既有物件的那一份；既有物件沒有時，讀自己申請時填的那一份，資料不遺失。
--   讀不到與不存在：零列，逐位元相同。
--
-- 寫入（registry.put_premises_mark）：整份取代。結果代碼與條件：
--   not_found     呼叫者組織沒有持有這個單位，或單位不存在。與讀取的零列一樣，看不出別人有沒有登錄過。
--   read_only     呼叫者只因為申請而持有（業者）。app_owner 的政策看不到有來源的列，所以這裡只認組織自己登錄的列。
--   archived      呼叫者自己指向這個單位的列都已封存。只看自己的列，其他持有的組織不受影響。
--   not_verified  物件已成立，但呼叫者在這個物件上沒有已核對的所有權（verified_ownership_keys）。
--   ok            物件還沒成立：寫在單位自己的錨點（登錄申請）。物件已成立而且呼叫者的所有權已核對：寫在存續的錨點。
--   結果只取決於呼叫者自己的資料列與節點，不因別的組織的申請而不同（ADR-0028 決議 1）。
--
-- source：申報（declared）是屋主那一方自己填。值集合預留謄本（transcript，營運者依謄本登打），這一版不寫入。
-- 不建歷史表：契約在建立草稿時已經留下自己的快照（ADR-0005）。
-- app_rw 對這張表沒有任何直接權限，只能經上面兩個定義者函式。
-- RAISE NOTICE 只得印筆數（公開的部署紀錄）。這個檔沒有 NOTICE。

CREATE TABLE registry.premises_marks (
  anchor_id       text PRIMARY KEY REFERENCES registry.anchors (id),
  mark            jsonb NOT NULL,
  version         integer NOT NULL CHECK (version >= 1),
  source          text NOT NULL DEFAULT 'declared' CHECK (source IN ('declared', 'transcript')),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by_org  text NOT NULL REFERENCES control.orgs (id),
  updated_by_user text CHECK (updated_by_user ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  CONSTRAINT premises_marks_object CHECK (jsonb_typeof(mark) = 'object'),
  CONSTRAINT premises_marks_size CHECK (octet_length(mark::text) <= 65536)
);

REVOKE ALL ON registry.premises_marks FROM PUBLIC, app_rw;

-- 內部函式：呼叫者對這個單位的登記標示能不能寫，能寫時寫在哪個錨點
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：一列 (code, anchor_id)。code 見檔頭的寫入結果代碼，anchor_id 只在 ok 時有值。
-- 定義者函式以 app_owner 執行：org.properties 的政策 properties_definer_own 只讓它看到呼叫者組織自己登錄的列（沒有來源的列）。
CREATE FUNCTION registry.premises_mark_write_target(p_unit_id text)
RETURNS TABLE (code text, anchor_id text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_anchor text;
BEGIN
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = p_unit_id;
  IF v_org IS NULL OR v_anchor IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = p_unit_id) THEN
    IF registry.org_holds_unit(p_unit_id) THEN
      RETURN QUERY SELECT 'read_only'::text, NULL::text;
    ELSE
      RETURN QUERY SELECT 'not_found'::text, NULL::text;
    END IF;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = p_unit_id AND p.archived_at IS NULL) THEN
    RETURN QUERY SELECT 'archived'::text, NULL::text;
    RETURN;
  END IF;
  IF NOT registry.anchor_established(v_anchor) THEN
    RETURN QUERY SELECT 'ok'::text, v_anchor;
    RETURN;
  END IF;
  IF EXISTS (
    WITH RECURSIVE chain (id, merged_into_id, depth) AS (
      SELECT a.id, a.merged_into_id, 0 FROM registry.anchors a WHERE a.id = v_anchor
      UNION ALL
      SELECT n.id, n.merged_into_id, c.depth + 1
        FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
       WHERE c.depth < 10
    )
    SELECT 1 FROM registry.verified_ownership_keys v WHERE v.org_id = v_org AND v.anchor_id IN (SELECT ch.id FROM chain ch)
  ) THEN
    RETURN QUERY SELECT 'ok'::text, registry.anchor_survivor(v_anchor);
  ELSE
    RETURN QUERY SELECT 'not_verified'::text, NULL::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.premises_mark_write_target(text) FROM PUBLIC;

-- 讀取：一個租賃單位所屬物件的登記標示
-- 誰能呼叫：app_rw，在組織脈絡內。呼叫者組織沒有持有這個單位（registry.org_holds_unit）時回零列，與單位不存在相同。
-- 回什麼：持有時一列。mark、version、source、updated_at 在還沒有人填過時是 NULL。can_edit 是呼叫者現在能不能寫（寫入結果會是 ok）。
-- 不回錨點、組織、使用者的 ID：最後修改的組織與人可能是共有人的另一方，不給呼叫者看。
CREATE FUNCTION registry.get_premises_mark(p_unit_id text)
RETURNS TABLE (mark jsonb, version integer, source text, updated_at timestamptz, can_edit boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH own AS (
    SELECT u.anchor_id AS anchor_id, registry.anchor_survivor(u.anchor_id) AS survivor_id
      FROM registry.rental_units u
     WHERE u.id = p_unit_id
       AND nullif(current_setting('app.org_id', true), '') IS NOT NULL
       AND registry.org_holds_unit(u.id)
  ),
  picked AS (
    SELECT m.*
      FROM own o
      JOIN registry.premises_marks m ON m.anchor_id IN (o.survivor_id, o.anchor_id)
     ORDER BY (m.anchor_id = o.survivor_id) DESC
     LIMIT 1
  )
  SELECT p.mark, p.version, p.source, p.updated_at,
         (SELECT t.code = 'ok' FROM registry.premises_mark_write_target(p_unit_id) t)
    FROM own o
    LEFT JOIN picked p ON true
$$;
REVOKE ALL ON FUNCTION registry.get_premises_mark(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_premises_mark(text) TO app_rw;

-- 寫入：整份取代一個租賃單位所屬物件的登記標示
-- 誰能呼叫：app_rw，在組織脈絡內。條件與結果代碼見檔頭。形狀與範圍由呼叫端（src/lib/premises-mark/parse.ts）先檢查，
-- 這裡只再擋不是物件的值與過大的文件。
-- 回什麼：一列 (result, updated_at)。updated_at 只在 ok 時有值。
-- p_user_id：最後修改的人（帳號 ID），只記錄，不回給任何人。
CREATE FUNCTION registry.put_premises_mark(p_unit_id text, p_mark jsonb, p_version integer, p_user_id text)
RETURNS TABLE (result text, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_code   text;
  v_anchor text;
  v_at     timestamptz := now();
BEGIN
  SELECT t.code, t.anchor_id INTO v_code, v_anchor FROM registry.premises_mark_write_target(p_unit_id) t;
  IF v_code IS DISTINCT FROM 'ok' THEN
    RETURN QUERY SELECT coalesce(v_code, 'not_found'), NULL::timestamptz;
    RETURN;
  END IF;
  IF p_mark IS NULL OR jsonb_typeof(p_mark) <> 'object' OR p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION '登記標示的格式不正確' USING ERRCODE = '22023';
  END IF;
  INSERT INTO registry.premises_marks AS m (anchor_id, mark, version, source, updated_at, updated_by_org, updated_by_user)
  VALUES (v_anchor, p_mark, p_version, 'declared', v_at, current_setting('app.org_id', true), p_user_id)
  ON CONFLICT (anchor_id) DO UPDATE
    SET mark = EXCLUDED.mark, version = EXCLUDED.version, source = 'declared',
        updated_at = EXCLUDED.updated_at, updated_by_org = EXCLUDED.updated_by_org, updated_by_user = EXCLUDED.updated_by_user;
  RETURN QUERY SELECT 'ok'::text, v_at;
END
$$;
REVOKE ALL ON FUNCTION registry.put_premises_mark(text, jsonb, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.put_premises_mark(text, jsonb, integer, text) TO app_rw;
