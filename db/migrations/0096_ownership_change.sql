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
--   6. get_ownership_roster：呼叫者讀「自己有活的對應（帶過來的也算）」的最新一份。帶過來的對應回 NULL 的列印日期。
--   7. （後面的段落）判定、預覽、偵測與稽核。
--
-- 不洩漏（ADR-0028 決議 1，story 24，ADR-0031 的 2026-11-29 補充）：
--   1. 留下來的共有人（王先生）讀到最新核對過的遮罩名單（民法第 820 條的同意以登記為準，個資法第 11 條第 1 項要求資料正確）。
--      所以陳先生通過之後，王先生的所有權部回應會變：列是新的遮罩名單，is_mine 仍標在他自己那一列。
--      但不得讓他推知有人交了謄本：列印日期回 NULL（對應是 carried），不回誰交的、何時交的、任何組織或節點的 ID。
--      其他回應（物件列表、物件詳情、通知、稽核鏈）在陳先生通過前後逐位元相同。
--   2. 王先生收不到任何通知，他的組織沒有任何寫入，他的鏈沒有任何新事件。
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
-- 簽名、授權與回傳不變。差異有兩處：
--   1. 讀哪一份：呼叫者有活的對應（帶過來的也算）的最新一份。沒有時讀合併鏈上最新的一份（與 0095 相同，例如營運者決定並存的一方）。
--      所以規則 3 之後，留下來的共有人讀到最新核對過的遮罩名單。
--   2. printed_on：呼叫者在這一份的活的對應有自己的列印日期就回它（加入的共有人，是他自己謄本的日期）。
--      對應不是帶過來的而且沒有自己的日期（第一位成立的人）回所有權部的日期。對應是帶過來的回 NULL。
--      為什麼：別人謄本的列印日期不得給留下來的共有人，他會推知有人最近交了謄本。
-- 其他規則與 0095 相同：呼叫者在合併鏈上必須有自己已驗證的節點，否則 0 列。is_mine 只算活的節點的對應。
--   任何欄位都不回組織或節點的 ID。依據見 ADR-0031 的 2026-11-29 補充。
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
           CASE WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                               JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                              WHERE k.roster_id = r.id AND k.org_id = nullif(current_setting('app.org_id', true), ''))
                THEN 0 ELSE 1 END AS link_rank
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
         CASE
           WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                          JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                         WHERE k.roster_id = l.id AND k.carried
                           AND k.org_id = nullif(current_setting('app.org_id', true), '')) THEN NULL::date
           ELSE coalesce(
             (SELECT k.printed_on FROM registry.ownership_roster_links k
                JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
               WHERE k.roster_id = l.id AND k.printed_on IS NOT NULL
                 AND k.org_id = nullif(current_setting('app.org_id', true), '')
               ORDER BY k.linked_at DESC, k.node_id LIMIT 1),
             l.printed_on)
         END,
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

-- 7. 稽核：平台鏈的所有權變更事件 -------------------------------------------------------------------------------
-- 與 0085 的 audit.append_platform_ownership_conflict 相同的做法：audit.append 的鏈由 app.org_id 決定，
-- 營運者在組織脈絡寫不到平台鏈，這裡開一個窄的入口，只給下面的定義者函式使用。
-- 誰能呼叫：只有 app_owner。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 寫什麼：只收一個固定動作 ownership.change.apply。行為者是營運者。物件是新的所有權部。payload 由呼叫的函式組，只放失效的節點數。
--   不放組織名稱、組織 ID、節點 ID 與遮罩姓名。
-- 鎖的順序：先寫組織鏈，最後寫平台鏈（與 0085 相同）。
SET LOCAL ROLE audit_owner;

CREATE FUNCTION audit.append_platform_ownership_change(p_operator text, p_roster_id text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.kind = 'platform';
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法寫入平台鏈';
  END IF;
  PERFORM audit.write_event(
    v_platform, CASE WHEN p_operator IS NULL THEN 'system' ELSE 'operator' END, p_operator,
    'ownership.change.apply', 'ownership_roster', p_roster_id, coalesce(p_payload, '{}'::jsonb));
END
$$;

REVOKE ALL ON FUNCTION audit.append_platform_ownership_change(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.append_platform_ownership_change(text, text, jsonb) TO app_owner;

-- 先鎖平台鏈，不寫任何事件。誰能呼叫：只有 app_owner。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 為什麼：平台脈絡的交易（偵測、預覽）進入時就寫了平台鏈的存取事件，所以它們先拿平台鏈的鎖，再等同一個鍵的建議鎖。
--   所有權變更的判定在鍵的鎖內才寫平台鏈。如果它先拿鍵的鎖再等平台鏈，就與上面那些交易互相等待，資料庫回死結。
--   所以確認後的所有權變更判定，在取鍵的鎖之前先呼叫這個函式：鎖的順序固定是「平台鏈，再鍵」，與偵測和預覽相同。
-- 鎖的方式與 audit.write_event 相同（鏈頭的資料列 FOR UPDATE，提交或回滾時放掉）。
CREATE FUNCTION audit.lock_platform_chain() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.kind = 'platform';
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法鎖平台鏈';
  END IF;
  INSERT INTO audit.chain_heads (chain_id, seq, head_hash, updated_at)
  VALUES (v_platform, 0, repeat('0', 64), clock_timestamp())
  ON CONFLICT (chain_id) DO NOTHING;
  PERFORM 1 FROM audit.chain_heads h WHERE h.chain_id = v_platform FOR UPDATE;
END
$$;

REVOKE ALL ON FUNCTION audit.lock_platform_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.lock_platform_chain() TO app_owner;

-- 回到 app_owner（不是 RESET ROLE：runner 用 SET LOCAL ROLE 切成 app_owner，RESET 會回到管理者）
SET LOCAL ROLE app_owner;

-- 8. 預覽（改簽名，改寫 0095）-----------------------------------------------------------------------------------
-- 回傳從 text 改成 jsonb，所以先 DROP 再重建並重新授權。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 0095 相同。
--   業者與其他組織成員呼叫會被拒（42501）。在登錄方的組織脈絡也會被拒，所以不會在登錄方的鏈寫存取事件。
-- 回傳 jsonb：
--   { "outcome": "establish" | "join" | "conflict" | "held" | "failed" | "resolved" }
--   { "outcome": "ownership_change", "lapsing_org_count": 失效的組織數, "active_case_count": 這些組織進行中的案件總數 }
--   NULL  項目不存在，或不是出租權源項目。
-- 兩個數字只在所有權變更時出現。算案件數要讀別的組織的案件：暫時切換 app.org_id 逐一讀，用完還原。
--   只回總數，不回任何組織、案件、節點的 ID 或名稱。不寫任何表，不寫任何鏈（沒有 operator.access 事件）。
--   進行中是指案件狀態不是 closed、aborted、terminated、expired（與 0088 的決定函式相同）。
-- 無法分辨時（classify 回 conflict）不會出現數字，回 conflict。
-- 取同一個鍵的建議鎖，讓預覽與同時進行的判定排隊，結果不會讀到一半的資料。
-- 結果只代表現在。真正的結果由 decide_ownership_check 在鎖內重算，以它為準。
DROP FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb);
CREATE FUNCTION registry.preview_ownership_outcome(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_roster        jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op      text := registry.assert_operator();
  v_here    text := nullif(current_setting('app.org_id', true), '');
  v_item    registry.review_items;
  v_roster  jsonb;
  v_key     jsonb;
  v_out     text;
  v_old     text;
  v_p       record;
  v_orgs    integer := 0;
  v_cases   integer := 0;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '預覽需要兩項比對的結果與遮罩的登記名義人，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN jsonb_build_object('outcome', 'resolved');
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN jsonb_build_object('outcome', 'held');
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN jsonb_build_object('outcome', 'failed');
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_key := v_item.payload -> 'claimed_key';
  SELECT c.outcome, c.matched_roster_id INTO v_out, v_old
    FROM registry.classify_ownership_outcome(
      v_item.payload ->> 'claimant_org_id',
      v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no',
      v_roster) c;
  IF v_out <> 'ownership_change' THEN
    RETURN jsonb_build_object('outcome', v_out);
  END IF;

  FOR v_p IN
    SELECT p.org_id AS lapsing_org, p.anchor_id AS lapsing_anchor
      FROM registry.ownership_change_plan(
             v_old, v_item.payload ->> 'claimant_org_id',
             v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', v_roster) p
     WHERE p.kind = 'lapse'
     ORDER BY p.node_id
  LOOP
    v_orgs := v_orgs + 1;
    PERFORM set_config('app.org_id', v_p.lapsing_org, true);
    v_cases := v_cases + (
      SELECT count(*)::integer FROM org.cases cs
       WHERE cs.rental_unit_id IN (SELECT u.id FROM registry.rental_units u WHERE u.anchor_id = v_p.lapsing_anchor)
         AND cs.state NOT IN ('closed', 'aborted', 'terminated', 'expired'));
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_here, ''), true);
  RETURN jsonb_build_object('outcome', v_out, 'lapsing_org_count', v_orgs, 'active_case_count', v_cases);
END
$$;
REVOKE ALL ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) TO app_rw;

-- 9. 平台脈絡的偵測（改寫 0095）-----------------------------------------------------------------------------------
-- 簽名、授權與回傳不變：app_rw，平台營運者在平台組織的脈絡，只回 held 或 clear。
-- 差異只有一處：結果是 ownership_change 時回 clear，不再開個案。無法分辨的情況由判定函式回 conflict，照舊開個案。
-- 其他與 0095 逐行相同。
CREATE OR REPLACE FUNCTION registry.precheck_ownership_conflict(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_reason        text,
  p_decision_id   text,
  p_roster        jsonb DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_op      text := registry.assert_operator();
  v_item    registry.review_items;
  v_org     text;
  v_key     jsonb;
  v_roster  jsonb;
  v_outcome text;
  v_earlier text;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR NOT registry.holder_masked_acceptable(p_holder_masked)
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND OR v_item.status <> 'open' THEN
    RETURN 'clear';
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN 'held';
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN 'clear';
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_org := v_item.payload ->> 'claimant_org_id';
  v_key := v_item.payload -> 'claimed_key';
  PERFORM registry.ownership_key_lock(v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no');
  SELECT c.outcome, c.earlier_node_id INTO v_outcome, v_earlier
    FROM registry.classify_ownership_outcome(
      v_org, v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', v_roster) c;
  IF v_outcome IN ('establish', 'join', 'ownership_change') THEN
    RETURN 'clear';
  END IF;

  PERFORM registry.open_ownership_conflict(
    p_item_id, v_op, v_org, v_item.subject_id, v_item.payload ->> 'submission_id', p_decision_id,
    p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier);
  IF v_roster IS NOT NULL THEN
    PERFORM registry.store_roster_draft(p_decision_id, v_org, v_item.subject_id, v_roster);
  END IF;
  RETURN 'held';
END
$$;
REVOKE ALL ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) TO app_rw;

-- 10. 判定（改簽名，改寫 0095）--------------------------------------------------------------------------------------
-- 多兩個尾端參數，回傳多一個欄位，所以先 DROP 再重建並重新授權，不留舊的多載。授權不變：app_rw，operator 脈絡，
-- app.org_id 是項目的登錄方組織，app.operator_id 必須是平台組織的成員。
--   p_confirm_ownership_change  營運者第二道確認。結果是所有權變更而且這個參數不是 true 時，什麼都不寫，回 outcome = needs_confirmation。
--   p_change_notice             失效通知的固定內容 { kind, title, body, ids }。ids 是 TypeScript 預先產生的 ULID 陣列
--                               （資料庫沒有 ULID 產生器），函式依序取用。數量不夠或內容不合格丟 22023。
--   回傳多 lapsed_count：這次所有權變更讓幾個節點失效（用了幾個通知 ID）。其他結果是 0。
-- 兩項比對都相符時，在同一個鍵的鎖內重算結果。結果與偵測階段不同時，以這裡的為準：
--   establish          規則 1。與 0095 相同。
--   join               規則 2。與 0095 相同。
--   ownership_change   規則 3。見下。
--   conflict           規則 4。建立個案，存草稿，回 held。
-- ownership_change 的資料動作，全部在同一個交易，順序固定：
--   1. 先算好計畫（ownership_change_plan），之後的寫入不會改變它。依節點 ID 排序處理失效，鎖的順序固定。
--   2. 判定紀錄與節點轉已驗證，與其他結果相同。
--   3. 對每個失效的節點：暫時切換 app.org_id 到那個組織，補一筆 operator.access（工單號只含它自己的節點 ID），
--      呼叫 lapse_ownership_node，寫 rental_right.revoke 事件，寫固定文字的站內通知，然後還原 app.org_id 與 app.ticket_id。
--      還原用函式開頭記下的值，每一圈都做。
--   4. 申請人的錨點併入存續的錨點（只改錨點，與規則 2 相同）。
--   5. 記錄新的所有權部：記在存續的錨點，申請人那一列的對應寫他自己謄本的列印日期。
--   6. 帶過來的對應：計畫裡 carry 的節點，在新所有權部的新列補一筆對應，carried = true。
--   7. 已驗證的鍵：別的組織留下來的列（還沒有標記的）標成指向新的所有權部，再寫申請人的列，帶同一個標記。
--      失效之後沒有別人留下時，申請人的列不帶標記，與規則 1 相同。
--   8. 平台鏈寫一筆 ownership.change.apply，只記失效的節點數。取鍵的鎖之前先鎖平台鏈（audit.lock_platform_chain），
--      鎖的順序與偵測、預覽相同，不會與它們互相等待。只有帶確認的判定會先鎖。
--   9. 項目結案，原因是 match。
-- 回傳的形狀與 establish 相同：outcome 是 verified，property_id 是申請人自己的物件。
-- 申請人收到的通知與 email 由呼叫端依 outcome 寫，與 establish 相同。留下來的共有人什麼都不會收到，他的組織沒有任何寫入。
DROP FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb);
CREATE FUNCTION registry.decide_ownership_check(
  p_item_id                  text,
  p_key_match                boolean,
  p_holder_match             boolean,
  p_holder_masked            text,
  p_reason                   text,
  p_decision_id              text,
  p_roster                   jsonb DEFAULT NULL,
  p_confirm_ownership_change boolean DEFAULT false,
  p_change_notice            jsonb DEFAULT NULL
)
RETURNS TABLE (outcome text, node_id text, property_id text, status text, lapsed_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op         text := registry.assert_platform_operator();
  v_org        text := nullif(current_setting('app.org_id', true), '');
  v_ticket     text := coalesce(current_setting('app.ticket_id', true), '');
  v_item       registry.review_items;
  v_node       org.ownership_nodes;
  v_sub        org.ownership_submissions;
  v_class      text;
  v_earlier    text;
  v_survivor   text;
  v_match_rost text;
  v_join_row   integer;
  v_outcome    text;
  v_property   text;
  v_roster     jsonb;
  v_plan       jsonb;
  v_p          record;
  v_lapsed     integer := 0;
  v_ids        jsonb;
  v_notice     jsonb;
  v_l_property text;
  v_l_anchor   text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_check 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR btrim(coalesce(p_holder_masked, '')) = '' OR length(p_holder_masked) > 40
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由' USING ERRCODE = '22023';
  END IF;
  IF NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '登記名義人只填謄本上遮罩後的姓名，不得含證號' USING ERRCODE = '22023';
  END IF;
  IF p_roster IS NOT NULL AND p_key_match AND p_holder_match THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text, 0;
    RETURN;
  END IF;
  IF v_item.payload ->> 'claimant_org_id' <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, v_item.subject_id, NULL::text, NULL::text, 0;
    RETURN;
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_item.subject_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;
  SELECT s.* INTO v_sub FROM org.ownership_submissions s WHERE s.id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到審核項目的送件' USING ERRCODE = 'P0002';
  END IF;

  -- 已有未決的個案：只能經 decide_ownership_conflict 決定
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status, 0;
    RETURN;
  END IF;

  IF p_key_match AND p_holder_match THEN
    -- 鎖的順序：平台鏈，再鍵（見 audit.lock_platform_chain）。只有營運者確認過的所有權變更才可能寫平台鏈
    IF coalesce(p_confirm_ownership_change, false) THEN
      PERFORM audit.lock_platform_chain();
    END IF;
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    SELECT c.outcome, c.earlier_node_id, c.survivor_anchor_id, c.matched_roster_id, c.matched_row_no
      INTO v_class, v_earlier, v_survivor, v_match_rost, v_join_row
      FROM registry.classify_ownership_outcome(
        v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) c;

    IF v_class = 'ownership_change' AND NOT coalesce(p_confirm_ownership_change, false) THEN
      -- 第二道確認：什麼都不寫。已取得的鎖在交易結束時放掉
      RETURN QUERY SELECT 'needs_confirmation'::text, v_node.id, NULL::text, v_node.status, 0;
      RETURN;
    END IF;

    IF v_class NOT IN ('establish', 'join', 'ownership_change') THEN
      PERFORM registry.open_ownership_conflict(
        p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier);
      IF v_roster IS NOT NULL THEN
        PERFORM registry.store_roster_draft(p_decision_id, v_org, v_node.id, v_roster);
      END IF;
      RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status, 0;
      RETURN;
    END IF;

    IF v_class = 'ownership_change' THEN
      -- 計畫在任何寫入之前算好。之後的寫入會改變「活的對應」，不能再算一次
      SELECT coalesce(jsonb_agg(jsonb_build_object('kind', p.kind, 'node_id', p.node_id, 'org_id', p.org_id, 'old_row', p.old_row_no, 'new_row', p.new_row_no)
                               ORDER BY p.kind, p.node_id), '[]'::jsonb)
        INTO v_plan
        FROM registry.ownership_change_plan(
               v_match_rost, v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) p;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'ambiguous') THEN
        RAISE EXCEPTION '所有權變更的列對應無法分辨，不能換所有權部' USING ERRCODE = '55000';
      END IF;
      -- 失效通知的內容與數量先檢查，不合格時什麼都還沒寫
      v_notice := p_change_notice;
      v_ids := CASE WHEN jsonb_typeof(v_notice -> 'ids') = 'array' THEN v_notice -> 'ids' ELSE NULL END;
      IF v_ids IS NULL OR jsonb_array_length(v_ids) < (SELECT count(*) FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'lapse') THEN
        RAISE EXCEPTION '所有權變更需要失效通知的內容，而且通知編號的數量不得少於失效的節點數' USING ERRCODE = '22023';
      END IF;
      FOR v_p IN SELECT (i - 1) AS idx FROM generate_series(1, jsonb_array_length(v_ids)) AS i LOOP
        PERFORM registry.assert_conflict_notice((v_notice - 'ids') || jsonb_build_object('id', v_ids ->> v_p.idx), 'property.verification_lapsed');
      END LOOP;
    END IF;
  END IF;

  v_outcome := CASE WHEN p_key_match AND p_holder_match THEN 'verified' ELSE 'failed' END;

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_sub.id, p_key_match, p_holder_match, v_outcome,
          btrim(p_holder_masked), btrim(p_reason), v_op);

  UPDATE org.ownership_nodes n
     SET status = CASE WHEN v_outcome = 'verified' THEN 'verified' ELSE 'failed' END,
         key_match = p_key_match, holder_match = p_holder_match, holder_masked = btrim(p_holder_masked),
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;

  IF v_outcome = 'verified' AND v_class = 'join' THEN
    -- 規則 2：加入為共有人。先補標記，再寫自己的列，不經唯一索引
    UPDATE registry.verified_ownership_keys v
       SET coexist_roster_id = v_match_rost
     WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
       AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
       AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_match_rost);
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
    VALUES (v_match_rost, v_join_row, v_org, v_node.id, (v_roster ->> 'printed_on')::date);
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);

  ELSIF v_outcome = 'verified' AND v_class = 'ownership_change' THEN
    -- 規則 3：失效的組織。依節點 ID 排序。暫時進入它的組織，用完還原
    FOR v_p IN
      SELECT e ->> 'node_id' AS lapse_node, e ->> 'org_id' AS lapse_org
        FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'lapse' ORDER BY e ->> 'node_id'
    LOOP
      PERFORM set_config('app.org_id', v_p.lapse_org, true);
      PERFORM set_config('app.ticket_id', 'desk:lapse:' || v_p.lapse_node, true);
      PERFORM audit.record_operator_access();

      v_l_anchor := registry.lapse_ownership_node(v_p.lapse_node);
      v_l_property := NULL;
      SELECT p.id INTO v_l_property
        FROM registry.rental_units u
        JOIN org.properties p ON p.rental_unit_id = u.id
       WHERE u.anchor_id = v_l_anchor
       ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
       LIMIT 1;
      PERFORM audit.append('rental_right.revoke', 'ownership_node', v_p.lapse_node, jsonb_build_object('outcome', 'lapsed'));
      v_lapsed := v_lapsed + 1;
      INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
      VALUES (v_ids ->> (v_lapsed - 1), v_p.lapse_org, v_notice ->> 'kind', v_notice ->> 'title', v_notice ->> 'body',
              CASE WHEN v_l_property IS NULL THEN NULL ELSE '/properties/' || v_l_property END);

      PERFORM set_config('app.org_id', v_org, true);
      PERFORM set_config('app.ticket_id', v_ticket, true);
    END LOOP;

    -- 申請人併入存續的錨點，新的所有權部記在存續的錨點
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);
    PERFORM registry.record_ownership_roster(p_decision_id, v_survivor, v_node.id, v_org, v_sub.id, v_roster, v_op, true);

    -- 留下來的共有人：對應帶到新的所有權部，標成 carried。他讀到新的所有權部，列印日期回 NULL
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, carried)
    SELECT p_decision_id, (e ->> 'new_row')::integer, e ->> 'org_id', e ->> 'node_id', true
      FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'carry';

    -- 已驗證的鍵。留下來的列標成指向新的所有權部，再寫申請人的列
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> v_node.id
         AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
         AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no
    ) THEN
      UPDATE registry.verified_ownership_keys v
         SET coexist_roster_id = p_decision_id
       WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
         AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
         AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no;
      INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
      VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, p_decision_id);
    ELSE
      INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
      VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    END IF;

    PERFORM audit.append_platform_ownership_change(v_op, p_decision_id, jsonb_build_object('lapsed_node_count', v_lapsed));

  ELSIF v_outcome = 'verified' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);

    -- 物件成立：申請持有建號
    BEGIN
      UPDATE registry.anchors a
         SET city_code = v_sub.city_code, town_code = v_sub.town_code, section_code = v_sub.section_code,
             building_no = v_sub.building_no, sub_no = v_sub.sub_no,
             status = 'keyed', established_at = now(), updated_at = now()
       WHERE a.id = v_node.anchor_id AND a.established_at IS NULL AND a.status IN ('pending_verification', 'keyed');
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION '這個鍵已有已成立的物件，物件無法成立' USING ERRCODE = '55000';
    END;

    -- MIL-223：同一個交易記錄所有權部。節點已轉已驗證，申請人那一列對應到這個組織與節點
    IF v_roster IS NOT NULL THEN
      PERFORM registry.record_ownership_roster(p_decision_id, v_node.anchor_id, v_node.id, v_org, v_sub.id, v_roster, v_op);
    END IF;
  END IF;

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN v_outcome = 'verified' THEN 'match' ELSE 'mismatch' END
   WHERE r.id = p_item_id;

  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;

  RETURN QUERY SELECT v_outcome, v_node.id, v_property, v_outcome, v_lapsed;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb, boolean, jsonb) TO app_rw;
