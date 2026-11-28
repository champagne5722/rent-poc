-- 所有權變更（MIL-225 資料段二，spec MIL-220 規則 3，ADR-0025、ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。編號 0096：0093 與 0094 留給 MIL-203，0095 是資料段一。
--
-- 規則 3：新謄本的列印日期比較新，而且內容與既有的所有權部不同，平台換成新的所有權部。
-- 例：王先生與弟弟各持有二分之一，弟弟把他的二分之一賣給陳先生。陳先生送新的謄本，所有權部寫王先生與陳先生。
--   營運者按下通過並再確認一次之後：物件的所有權部換成新的，陳先生成為共有人，弟弟的節點失效並收到固定文字的通知，王先生不受影響。
--
-- 做什麼：
--   1. 對應表多一個欄位 carried：這筆對應是從舊所有權部帶過來的。
--   2. 延遲檢查改成「剛好一筆不是帶過來的對應」（申請人那一列），帶過來的對應不限筆數。
--   3. record_ownership_roster 改簽名（DROP 後重建並重新授權）：所有權部記在存續的錨點，節點的錨點只要在存續錨點的合併鏈上。
--   4. 內部函式 registry.ownership_change_plan：新所有權部的每一列對應到舊的哪一列，誰帶過去、誰失效、是否無法分辨。
--      TypeScript 的鏡像是 src/lib/ownership/outcome.ts 的 planOwnershipChange，兩邊跑同一份案例表。
--   5. classify_ownership_outcome：規則 3 無法分辨時回 conflict，可以分辨時回 ownership_change，並回舊所有權部的 ID。
--   6. get_ownership_roster：呼叫者讀「自己有非帶過來的活的對應」的最新一份。
--   7. （後面的段落）判定、預覽、偵測與稽核。
--
-- 不洩漏（ADR-0028 決議 1，story 24）：
--   1. 留下來的共有人（王先生）的每一個讀取回應，在陳先生通過之前與之後逐位元相同。
--      做法：新所有權部給王先生的對應標成 carried。get_ownership_roster 讀他自己非 carried 的那一份，也就是舊的所有權部。
--      新的所有權部只是系統內部的事實，給之後的同意門檻（MIL-226）用，屋主的畫面不用它。
--   2. 王先生收不到任何通知，他的鏈沒有任何新事件。
--   3. 陳先生讀到自己謄本的內容與列印日期。他的回應與「同樣輸入、規則 1 自己成立」逐位元相同。
--   4. 失效的一方收到固定文字的通知，不提到任何人。
--   5. 預覽與偵測都在平台脈絡，不寫任何組織的鏈。

-- 1. 對應表：帶過來的標記 ---------------------------------------------------------------------------
-- carried 為真，代表這筆對應是規則 3 換所有權部時，從舊所有權部帶到新所有權部的。節點本來就有自己非 carried 的對應（在舊的所有權部）。
-- 為什麼要標：讀取函式要分得出「這個組織自己交的那一份」與「系統為了延續而帶過來的那一份」。
-- 只增不改，與其他欄位相同。
ALTER TABLE registry.ownership_roster_links ADD COLUMN carried boolean NOT NULL DEFAULT false;

-- 2. 延遲檢查：標頭新增時剛好一筆「不是帶過來的」對應 --------------------------------------------------------
-- 與 0092 逐行相同，差異只有一處：p_require_link 為真時，數的是 carried = false 的對應。
-- 規則 3 的新所有權部有申請人那一筆，加上舊所有權部帶過來的若干筆。
-- 誰能呼叫：只有觸發器。
CREATE OR REPLACE FUNCTION registry.assert_ownership_roster_valid(p_roster_id text, p_require_link boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_h     registry.ownership_rosters;
  v_n     integer;
  v_min   integer;
  v_max   integer;
  v_nums  numeric[];
  v_dens  numeric[];
  v_sum   numeric[];
  v_links integer;
BEGIN
  SELECT r.* INTO v_h FROM registry.ownership_rosters r WHERE r.id = p_roster_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), min(w.row_no), max(w.row_no), array_agg(w.share_num::numeric ORDER BY w.row_no), array_agg(w.share_den::numeric ORDER BY w.row_no)
    INTO v_n, v_min, v_max, v_nums, v_dens
    FROM registry.ownership_roster_rows w WHERE w.roster_id = p_roster_id;
  IF v_n <> v_h.row_count OR v_min IS DISTINCT FROM 1 OR v_max IS DISTINCT FROM v_n THEN
    RAISE EXCEPTION '所有權部的列數與標頭不符，或列次序不連續' USING ERRCODE = '23514';
  END IF;
  IF v_h.ownership_type = 'sole' THEN
    IF v_n <> 1 OR v_nums[1] <> 1 OR v_dens[1] <> 1 THEN
      RAISE EXCEPTION '單獨所有只能有一列，而且應有部分是 1/1' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF v_n < 2 THEN
      RAISE EXCEPTION '分別共有與公同共有必須有兩列以上' USING ERRCODE = '23514';
    END IF;
    v_sum := registry.sum_fractions(v_nums, v_dens);
    IF v_sum[1] <> v_sum[2] THEN
      RAISE EXCEPTION '各列應有部分合計必須等於 1' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF p_require_link THEN
    SELECT count(*) INTO v_links FROM registry.ownership_roster_links k WHERE k.roster_id = p_roster_id AND NOT k.carried;
    IF v_links <> 1 THEN
      RAISE EXCEPTION '新的所有權部必須剛好對應一列（申請人那一列）' USING ERRCODE = '23514';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.assert_ownership_roster_valid(text, boolean) FROM PUBLIC;

-- 3. 內部函式：記錄所有權部（改簽名，改寫 0092）---------------------------------------------------------------
-- 與 0092 的差異：
--   1. 所有權部記在存續的錨點（p_anchor_id 必須是合併鏈的最後一個，也就是 anchor_survivor(p_anchor_id) = p_anchor_id）。
--      節點的錨點只要與 p_anchor_id 有同一個存續錨點。規則 1 的節點就在 p_anchor_id 上，規則 3 的申請人在併入之後也是。
--   2. 多一個參數 p_stamp_link_date：為真時，申請人那一筆對應寫下這份謄本自己的列印日期（printed_on）。
--      規則 3 的申請人讀到自己謄本的日期，與他的所有權部標頭相同。規則 1 不填，維持 0095 的資料。
-- p_roster 必須是 normalize_ownership_roster 的輸出。節點必須是呼叫者組織自己的已驗證節點。
-- 結構與合計由延遲的觸發器在交易結束時再檢查一次。
-- 誰能呼叫：只有 decide_ownership_check。app_rw 與 PUBLIC 沒有 EXECUTE。寫的表只有 registry 的所有權部四張表之三（標頭、列、對應）。
DROP FUNCTION registry.record_ownership_roster(text, text, text, text, text, jsonb, text);
CREATE FUNCTION registry.record_ownership_roster(
  p_roster_id       text,
  p_anchor_id       text,
  p_node_id         text,
  p_org_id          text,
  p_submission_id   text,
  p_roster          jsonb,
  p_operator        text,
  p_stamp_link_date boolean DEFAULT false
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_el        jsonb;
  v_applicant integer;
BEGIN
  IF registry.anchor_survivor(p_anchor_id) IS DISTINCT FROM p_anchor_id THEN
    RAISE EXCEPTION '所有權部只能記在存續的錨點' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM org.ownership_nodes n
     WHERE n.id = p_node_id AND n.org_id = p_org_id AND n.status = 'verified'
       AND registry.anchor_survivor(n.anchor_id) = p_anchor_id
  ) THEN
    RAISE EXCEPTION '所有權部只能記在呼叫者組織自己的已驗證節點上' USING ERRCODE = '55000';
  END IF;

  INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
  VALUES (p_roster_id, p_anchor_id, p_roster ->> 'ownership_type', (p_roster ->> 'printed_on')::date,
          jsonb_array_length(p_roster -> 'rows'), p_node_id, p_submission_id, p_operator);

  FOR v_el IN SELECT e FROM jsonb_array_elements(p_roster -> 'rows') AS e LOOP
    INSERT INTO registry.ownership_roster_rows (roster_id, row_no, registration_seq, holder_masked, share_num, share_den, share_presumed)
    VALUES (p_roster_id, (v_el ->> 'row_no')::integer, v_el ->> 'registration_seq', v_el ->> 'holder_masked',
            (v_el ->> 'share_num')::integer, (v_el ->> 'share_den')::integer, (v_el ->> 'share_presumed')::boolean);
    IF (v_el ->> 'is_applicant')::boolean THEN
      v_applicant := (v_el ->> 'row_no')::integer;
    END IF;
  END LOOP;

  INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
  VALUES (p_roster_id, v_applicant, p_org_id, p_node_id, CASE WHEN p_stamp_link_date THEN (p_roster ->> 'printed_on')::date END);

  RETURN p_roster_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_roster(text, text, text, text, text, jsonb, text, boolean) FROM PUBLIC;

-- 4. 內部函式：規則 3 的列對應與誰失效 ------------------------------------------------------------------------
-- 輸入：舊的所有權部（存續錨點上列印日期最新的一份）、申請人的組織、鍵、申請人填的新所有權部（normalize_ownership_roster 的輸出）。
-- 回傳多列 (kind, node_id, org_id, anchor_id, old_row_no, new_row_no)：
--   carry      舊所有權部的 old_row_no 有活的對應，新所有權部的 new_row_no 找得到同一個人。對應帶到新所有權部。
--   lapse      舊所有權部的 old_row_no 有活的對應，新所有權部找不到那一列。那個節點失效。
--   ambiguous  無法分辨。只回這一列，其他欄位是 NULL。呼叫者必須改開個案（規則 4），什麼都不寫。
-- 對應的做法：用遮罩姓名加登記次序。應有部分不比，持分變了人還在。
-- 活的對應：對應的節點在 verified_ownership_keys 有列。已失效的節點留下的對應不算。
-- 無法分辨（五種，與 TypeScript 的 planOwnershipChange 逐項相同）：
--   1. 別的組織在這個鍵有已驗證的節點，卻在舊所有權部沒有對應（例如營運者決定並存的一方）。
--   2. 申請人的組織在舊所有權部已有活的對應。
--   3. 新所有權部沒有申請人那一列。
--   4. 新所有權部的一列對到舊的多列，或多列對到舊的同一列。
--   5. 申請人的列對到舊所有權部的一列，而那一列已有活的對應。
-- 不讀組織表，不寫任何表。呼叫者必須已呼叫 ownership_key_lock。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.ownership_change_plan(
  p_roster_id text,
  p_org_id    text,
  p_city      text,
  p_town      text,
  p_section   text,
  p_building  text,
  p_sub       text,
  p_roster    jsonb
) RETURNS TABLE (kind text, node_id text, org_id text, anchor_id text, old_row_no integer, new_row_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id <> p_org_id
       AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section AND v.building_no = p_building AND v.sub_no = p_sub
       AND NOT EXISTS (SELECT 1 FROM registry.ownership_roster_links k WHERE k.roster_id = p_roster_id AND k.node_id = v.node_id)
  ) OR EXISTS (
    SELECT 1 FROM registry.ownership_roster_links k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = p_roster_id AND k.org_id = p_org_id
  ) THEN
    RETURN QUERY SELECT 'ambiguous'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  RETURN QUERY
  WITH nr AS (
    SELECT (e.value ->> 'row_no')::integer AS row_no, e.value ->> 'holder_masked' AS holder_masked, e.value ->> 'registration_seq' AS registration_seq,
           coalesce((e.value ->> 'is_applicant')::boolean, false) AS is_applicant
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
  ),
  m AS (
    SELECT nr.row_no AS new_no, w.row_no AS old_no, nr.is_applicant
      FROM nr
      JOIN registry.ownership_roster_rows w
        ON w.roster_id = p_roster_id AND w.holder_masked = nr.holder_masked AND w.registration_seq IS NOT DISTINCT FROM nr.registration_seq
  ),
  lk AS (
    SELECT k.row_no, k.node_id, k.org_id, v.anchor_id
      FROM registry.ownership_roster_links k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = p_roster_id
  ),
  bad AS (
    SELECT (
      NOT EXISTS (SELECT 1 FROM nr WHERE nr.is_applicant)
      OR EXISTS (SELECT 1 FROM m GROUP BY m.new_no HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM m GROUP BY m.old_no HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM m JOIN lk ON lk.row_no = m.old_no WHERE m.is_applicant)
    ) AS ambiguous
  )
  SELECT 'ambiguous'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::integer FROM bad WHERE bad.ambiguous
  UNION ALL
  SELECT 'carry'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, m.new_no
    FROM lk JOIN m ON m.old_no = lk.row_no CROSS JOIN bad WHERE NOT bad.ambiguous
  UNION ALL
  SELECT 'lapse'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, NULL::integer
    FROM lk CROSS JOIN bad WHERE NOT bad.ambiguous AND NOT EXISTS (SELECT 1 FROM m WHERE m.old_no = lk.row_no)
  ORDER BY 1, 2;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_change_plan(text, text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 5. 內部函式：結果判定（改寫 0095）---------------------------------------------------------------------------
-- 簽名、授權與回傳形狀不變。差異只有一處：新謄本比較新而且內容不同時，先算 ownership_change_plan。
--   無法分辨：conflict。可以分辨：ownership_change，matched_roster_id 回舊的所有權部（要被取代的那一份），matched_row_no 是 NULL。
-- 其他規則與 0095 逐行相同。不讀組織表，不寫任何表。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE OR REPLACE FUNCTION registry.classify_ownership_outcome(
  p_org_id   text,
  p_city     text,
  p_town     text,
  p_section  text,
  p_building text,
  p_sub      text,
  p_roster   jsonb
) RETURNS TABLE (outcome text, earlier_node_id text, survivor_anchor_id text, matched_roster_id text, matched_row_no integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_earlier   registry.verified_ownership_keys;
  v_survivors text[];
  v_survivor  text;
  v_r         registry.ownership_rosters;
  v_same      boolean;
  v_app       jsonb;
  v_matches   integer;
  v_row       integer;
  v_out       text := 'conflict';
  v_rid       text;
  v_rno       integer;
BEGIN
  PERFORM registry.ownership_key_lock(p_city, p_town, p_section, p_building, p_sub);

  SELECT v.* INTO v_earlier
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> p_org_id
     AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section
     AND v.building_no = p_building AND v.sub_no = p_sub
   ORDER BY v.verified_at, v.node_id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'establish'::text, NULL::text, NULL::text, NULL::text, NULL::integer;
    RETURN;
  END IF;

  <<decide>>
  BEGIN
    IF p_roster IS NULL THEN
      EXIT decide;
    END IF;
    SELECT array_agg(DISTINCT registry.anchor_survivor(v.anchor_id)) INTO v_survivors
      FROM registry.verified_ownership_keys v
     WHERE v.org_id <> p_org_id
       AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section
       AND v.building_no = p_building AND v.sub_no = p_sub;
    IF coalesce(array_length(v_survivors, 1), 0) <> 1 THEN
      EXIT decide;
    END IF;
    v_survivor := v_survivors[1];
    IF NOT registry.anchor_established(v_survivor) THEN
      EXIT decide;
    END IF;

    SELECT r.* INTO v_r
      FROM registry.ownership_rosters r
     WHERE r.anchor_id = v_survivor
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      EXIT decide;
    END IF;

    v_same := v_r.ownership_type = p_roster ->> 'ownership_type'
      AND v_r.row_count = jsonb_array_length(p_roster -> 'rows')
      AND NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
          LEFT JOIN registry.ownership_roster_rows w ON w.roster_id = v_r.id AND w.row_no = (e.value ->> 'row_no')::integer
         WHERE w.row_no IS NULL
            OR w.holder_masked <> e.value ->> 'holder_masked'
            OR w.registration_seq IS DISTINCT FROM e.value ->> 'registration_seq'
            OR w.share_num::bigint * (e.value ->> 'share_den')::bigint <> (e.value ->> 'share_num')::bigint * w.share_den::bigint);
    IF NOT v_same THEN
      IF v_r.printed_on < (p_roster ->> 'printed_on')::date
         AND NOT EXISTS (
           SELECT 1 FROM registry.ownership_change_plan(v_r.id, p_org_id, p_city, p_town, p_section, p_building, p_sub, p_roster) c
            WHERE c.kind = 'ambiguous') THEN
        v_out := 'ownership_change';
        v_rid := v_r.id;
      END IF;
      EXIT decide;
    END IF;

    SELECT e.value INTO v_app
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
     WHERE coalesce((e.value ->> 'is_applicant')::boolean, false)
     LIMIT 1;
    IF v_app IS NULL THEN
      EXIT decide;
    END IF;
    SELECT count(*)::integer, min(w.row_no) INTO v_matches, v_row
      FROM registry.ownership_roster_rows w
     WHERE w.roster_id = v_r.id
       AND w.holder_masked = v_app ->> 'holder_masked'
       AND w.registration_seq IS NOT DISTINCT FROM v_app ->> 'registration_seq'
       AND w.share_num::bigint * (v_app ->> 'share_den')::bigint = (v_app ->> 'share_num')::bigint * w.share_den::bigint;
    IF v_matches <> 1 OR v_row <> (v_app ->> 'row_no')::integer THEN
      EXIT decide;
    END IF;

    IF EXISTS (
      SELECT 1 FROM registry.ownership_roster_links k
        JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
       WHERE k.roster_id = v_r.id AND k.row_no = v_row
    ) THEN
      EXIT decide;
    END IF;
    IF EXISTS (
      SELECT 1 FROM registry.ownership_roster_links k
        JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
       WHERE k.roster_id = v_r.id AND k.org_id = p_org_id
    ) THEN
      EXIT decide;
    END IF;

    v_out := 'join';
    v_rid := v_r.id;
    v_rno := v_row;
  END;

  RETURN QUERY SELECT v_out, v_earlier.node_id, v_survivor, v_rid, v_rno;
END
$$;
REVOKE ALL ON FUNCTION registry.classify_ownership_outcome(text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 6. 讀取：屋主與其他已核對的所有權人（改寫 0095）----------------------------------------------------------------
-- 簽名、授權與回傳不變。差異只有「讀哪一份」：
--   呼叫者讀自己有非帶過來（carried = false）的活的對應的最新一份。
--   沒有時，讀自己有帶過來的活的對應的最新一份。再沒有時，讀合併鏈上最新的一份（與 0095 相同，例如營運者決定並存的一方）。
-- 為什麼：規則 3 換了新的所有權部之後，留下來的共有人（王先生）讀到的必須仍是他自己的那一份，回應與換之前逐位元相同。
--   新的所有權部只給系統內部用，屋主的畫面不用它。
-- 其他規則與 0095 相同：呼叫者在合併鏈上必須有自己已驗證的節點，否則 0 列。is_mine 只算活的節點的對應。
--   printed_on 回呼叫者自己活的對應的列印日期，沒有就回所有權部的。任何欄位都不回組織或節點的 ID。
CREATE OR REPLACE FUNCTION registry.get_ownership_roster(p_unit_id text)
RETURNS TABLE (
  ownership_type   text,
  printed_on       date,
  recorded         boolean,
  row_count        integer,
  row_no           integer,
  registration_seq text,
  holder_masked    text,
  share_num        integer,
  share_den        integer,
  share_presumed   boolean,
  is_mine          boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE own AS (
    SELECT a.id AS anchor_id, a.merged_into_id
      FROM registry.rental_units u
      JOIN registry.anchors a ON a.id = u.anchor_id
     WHERE u.id = p_unit_id
       AND EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
  ),
  chain (id, merged_into_id, depth) AS (
    SELECT o.anchor_id, o.merged_into_id, 0 FROM own o
    UNION ALL
    SELECT n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  mine AS (
    SELECT n.holder_masked
      FROM org.ownership_nodes n
     WHERE n.status = 'verified'
       AND n.anchor_id IN (SELECT ch.id FROM chain ch)
       AND registry.anchor_established((SELECT o.anchor_id FROM own o))
     ORDER BY n.checked_at DESC, n.id
     LIMIT 1
  ),
  ranked AS (
    SELECT r.id, r.ownership_type, r.printed_on, r.row_count, r.recorded_at,
           coalesce((SELECT min(CASE WHEN k.carried THEN 1 ELSE 0 END)
                       FROM registry.ownership_roster_links k
                       JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                      WHERE k.roster_id = r.id AND k.org_id = nullif(current_setting('app.org_id', true), '')), 2) AS link_rank
      FROM registry.ownership_rosters r
     WHERE r.anchor_id IN (SELECT ch.id FROM chain ch)
       AND EXISTS (SELECT 1 FROM mine)
  ),
  latest AS (
    SELECT d.id, d.ownership_type, d.printed_on, d.row_count
      FROM ranked d
     ORDER BY d.link_rank, d.printed_on DESC, d.recorded_at DESC, d.id DESC
     LIMIT 1
  )
  SELECT l.ownership_type,
         coalesce(
           (SELECT k.printed_on FROM registry.ownership_roster_links k
              JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
             WHERE k.roster_id = l.id AND k.printed_on IS NOT NULL
               AND k.org_id = nullif(current_setting('app.org_id', true), '')
             ORDER BY k.linked_at DESC, k.node_id LIMIT 1),
           l.printed_on),
         true, l.row_count, w.row_no, w.registration_seq, w.holder_masked,
         w.share_num, w.share_den, w.share_presumed,
         EXISTS (
           SELECT 1 FROM registry.ownership_roster_links k
             JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
            WHERE k.roster_id = l.id AND k.row_no = w.row_no AND k.org_id = nullif(current_setting('app.org_id', true), ''))
    FROM latest l
    JOIN registry.ownership_roster_rows w ON w.roster_id = l.id
  UNION ALL
  SELECT 'sole'::text, NULL::date, false, 1, 1, NULL::text, m.holder_masked, 1, 1, false, true
    FROM mine m
   WHERE NOT EXISTS (SELECT 1 FROM latest)
  ORDER BY 5
$$;
REVOKE ALL ON FUNCTION registry.get_ownership_roster(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_ownership_roster(text) TO app_rw;
