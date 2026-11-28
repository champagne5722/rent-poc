-- 核對通過時的結果判定與加入為共有人（MIL-225 資料段一，spec MIL-220，ADR-0025、ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。編號 0095：0093 與 0094 留給 MIL-203。
--
-- 四條規則（spec 第 119 到 123 行）：
--   1. 沒有已成立的物件：物件成立。
--   2. 有已成立的物件，新謄本的所有權部與既有的相同，而且申請人的那一列沒有人：加入為共有人。
--   3. 新謄本比較新而且不同：所有權變更。這份 migration 還不處理，流程當成規則 4。
--   4. 其他情況：開個案。
--
-- 做什麼：
--   1. 內部函式 registry.classify_ownership_outcome：在鎖內讀最新的資料，回四種結果。規則以它為準。
--      TypeScript 的鏡像是 src/lib/ownership/outcome.ts，兩邊跑同一份案例表。
--   2. 預覽函式 registry.preview_ownership_outcome：只有平台營運者，在平台脈絡呼叫，不寫任何表。
--   3. verified_ownership_keys 多一個欄位 coexist_roster_id：多位共有人共用同一份所有權部時的並存標記。
--      唯一索引與守門觸發器接受兩種標記。
--   4. ownership_roster_links 的唯一約束改成 (roster_id, node_id)。同一列的活的對應最多一個，同一個組織的活的對應最多一個，
--      由觸發器檢查。已失效的節點留下的對應不算。
--   5. precheck_ownership_conflict 與 decide_ownership_check 改成先算結果。規則 1 與規則 2 通過，其餘開個案。
--   6. get_ownership_roster 的 is_mine 只算活的節點的對應。ownership_roster_for_item 讀得到加入共有人的那一份。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 加入共有人時，先成立的一方什麼都收不到。他的所有回應在加入前後逐位元相同。
--   2. 加入的一方收到與規則 1 相同的成立通知。decide_ownership_check 的回傳形狀不變。
--   3. 預覽與偵測都在平台脈絡。不進登錄方的組織，所以登錄方的鏈不會多一筆營運者存取事件。
--   4. 任何讀取函式都不回組織或節點的 ID。對應只回 is_mine。

-- 1. 內部函式：錨點沿合併鏈走到存續的錨點 --------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表。
CREATE FUNCTION registry.anchor_survivor(p_anchor_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, merged_into_id, depth) AS (
    SELECT a.id, a.merged_into_id, 0 FROM registry.anchors a WHERE a.id = p_anchor_id
    UNION ALL
    SELECT n.id, n.merged_into_id, c.depth + 1
      FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  )
  SELECT ch.id FROM chain ch ORDER BY ch.depth DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.anchor_survivor(text) FROM PUBLIC;

-- 2. 內部函式：一個錨點併入存續的錨點 ---------------------------------------------------------------
-- 只改錨點：狀態轉 merged，merged_into_id 指向存續的錨點。被合併的 ID 持續有效，所有讀取函式都沿錨點的合併鏈走到存續的錨點。
-- 和 0088 的 decide_ownership_conflict 不同，這裡不改租賃單位。原因：
--   1. 租賃單位的狀態會出現在加入的一方自己的物件詳情（unit.status）。轉成 merged 會讓它與規則 1 不同，
--      加入的一方因此看得出「這個物件已經有別人」。
--   2. 申請頁的單位選單只收 active 的單位（src/lib/mandate-requests/view.ts）。轉成 merged 會讓加入的一方不能對這個物件送委託管理申請。
-- 所有權部、物件成立與對應都只走錨點的合併鏈，不需要單位的合併。
-- 已經合併過的錨點不動。不寫成立時間。
-- 誰能呼叫：只有 decide_ownership_check。呼叫者必須已呼叫 ownership_key_lock。
CREATE FUNCTION registry.merge_anchor_into_survivor(p_anchor_id text, p_survivor_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF p_anchor_id = p_survivor_id THEN
    RETURN;
  END IF;
  IF (SELECT a.merged_into_id FROM registry.anchors a WHERE a.id = p_anchor_id) IS NOT NULL THEN
    RETURN;
  END IF;
  UPDATE registry.anchors a SET status = 'merged', merged_into_id = p_survivor_id, updated_at = now() WHERE a.id = p_anchor_id;
END
$$;
REVOKE ALL ON FUNCTION registry.merge_anchor_into_survivor(text, text) FROM PUBLIC;

-- 3. 對應表：唯一約束改成 (roster_id, node_id) -----------------------------------------------------
-- 原本 (roster_id, row_no) 是主鍵，(roster_id, org_id) 唯一。節點失效後，對應仍佔著那一列與那個組織，
-- 同一列就不能再有新的對應。改成一個節點在一份所有權部最多一筆對應。「活的對應」最多一個，由觸發器檢查。
-- 活的對應是指對應的節點在 verified_ownership_keys 有列。節點失效時 lapse_ownership_node 會刪掉那一列。
ALTER TABLE registry.ownership_roster_links DROP CONSTRAINT ownership_roster_links_pkey;
ALTER TABLE registry.ownership_roster_links DROP CONSTRAINT ownership_roster_links_roster_id_org_id_key;
ALTER TABLE registry.ownership_roster_links ADD PRIMARY KEY (roster_id, node_id);
CREATE INDEX ownership_roster_links_by_row ON registry.ownership_roster_links (roster_id, row_no);

-- 加入的共有人自己那份謄本的列印日期。寫所有權部的那一方（先成立的一方）這個欄位是 NULL，他的列印日期就是所有權部的。
-- 為什麼：加入的一方讀到的是既有的那一份所有權部。它的列印日期是別人謄本的日期。
-- 讓他看到不是自己交的謄本的日期，他就能推知另一位共有人已經在平台上（story 24）。所以他讀到的日期改用這個欄位。
-- 只增不改，與其他欄位相同。
ALTER TABLE registry.ownership_roster_links ADD COLUMN printed_on date CHECK (printed_on IS NULL OR printed_on >= DATE '1900-01-01');

-- 誰能觸發：任何對這張表的 INSERT。app_rw 沒有這張表的權限，實際只有定義者函式與 app_owner。
-- 檢查兩件事，違反時丟 23505：
--   1. 這一列已有別的活的對應。
--   2. 這個組織在這份所有權部已有別的活的對應。
-- 為什麼：兩個共有人不能對應同一列，一個組織也不能佔兩列。呼叫者必須已呼叫 ownership_key_lock，兩個交易才不會同時通過檢查。
CREATE FUNCTION registry.guard_ownership_roster_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM registry.ownership_roster_links k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = NEW.roster_id AND k.row_no = NEW.row_no AND k.node_id <> NEW.node_id
  ) THEN
    RAISE EXCEPTION '這一列已有活的對應，不能再對應另一個節點' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM registry.ownership_roster_links k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = NEW.roster_id AND k.org_id = NEW.org_id AND k.node_id <> NEW.node_id
  ) THEN
    RAISE EXCEPTION '這個組織在這份所有權部已有活的對應，不能再對應另一列' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_ownership_roster_link() FROM PUBLIC;
CREATE TRIGGER ownership_roster_links_guard BEFORE INSERT ON registry.ownership_roster_links
  FOR EACH ROW EXECUTE FUNCTION registry.guard_ownership_roster_link();

-- 4. 已驗證的鍵：多位共有人的並存標記 ---------------------------------------------------------------
-- 0085 的 coexist_conflict_id 指向營運者的「並存」決定。規則 2 沒有個案，所以新增 coexist_roster_id，
-- 指向共有人共用的那一份所有權部。一列最多一種標記。沒有任何標記的列，同一個鍵只能有一列。
ALTER TABLE registry.verified_ownership_keys
  ADD COLUMN coexist_roster_id text REFERENCES registry.ownership_rosters (id);
ALTER TABLE registry.verified_ownership_keys
  ADD CONSTRAINT verified_ownership_keys_one_marker CHECK (coexist_conflict_id IS NULL OR coexist_roster_id IS NULL);

DROP INDEX registry.verified_ownership_keys_one_per_key;
CREATE UNIQUE INDEX verified_ownership_keys_one_per_key
  ON registry.verified_ownership_keys (city_code, town_code, section_code, building_no, sub_no)
  WHERE coexist_conflict_id IS NULL AND coexist_roster_id IS NULL;

-- 守門觸發器（改寫 0085）。與 0085 的差異只有兩處：
--   1. 沒有任何標記的列才檢查「這個鍵已有別的列」。
--   2. 有 coexist_roster_id 的列，必須指向一份所有權部，而且那份所有權部的錨點與這一列的鍵相同。已有的標記不得修改。
CREATE OR REPLACE FUNCTION registry.guard_verified_ownership_key() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.node_id <> OLD.node_id OR NEW.org_id <> OLD.org_id OR NEW.anchor_id <> OLD.anchor_id
       OR NEW.city_code <> OLD.city_code OR NEW.town_code <> OLD.town_code OR NEW.section_code <> OLD.section_code
       OR NEW.building_no <> OLD.building_no OR NEW.sub_no <> OLD.sub_no THEN
      RAISE EXCEPTION '已驗證的鍵不得修改身分與鍵';
    END IF;
    IF OLD.coexist_conflict_id IS NOT NULL AND NEW.coexist_conflict_id IS DISTINCT FROM OLD.coexist_conflict_id THEN
      RAISE EXCEPTION '並存的標記不得修改';
    END IF;
    IF OLD.coexist_roster_id IS NOT NULL AND NEW.coexist_roster_id IS DISTINCT FROM OLD.coexist_roster_id THEN
      RAISE EXCEPTION '並存的標記不得修改';
    END IF;
  END IF;

  IF NEW.coexist_conflict_id IS NULL AND NEW.coexist_roster_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> NEW.node_id
         AND v.city_code = NEW.city_code AND v.town_code = NEW.town_code AND v.section_code = NEW.section_code
         AND v.building_no = NEW.building_no AND v.sub_no = NEW.sub_no
    ) THEN
      RAISE EXCEPTION '這個鍵已有其他已驗證的節點，必須有營運者的並存決定' USING ERRCODE = '23505';
    END IF;
  ELSIF NEW.coexist_conflict_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM registry.ownership_conflicts c
       WHERE c.id = NEW.coexist_conflict_id AND c.decision = 'coexist'
         AND c.city_code = NEW.city_code AND c.town_code = NEW.town_code AND c.section_code = NEW.section_code
         AND c.building_no = NEW.building_no AND c.sub_no = NEW.sub_no
    ) THEN
      RAISE EXCEPTION '並存的標記必須指向鍵相同、決定為並存的衝突個案' USING ERRCODE = '23514';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM registry.ownership_rosters r
      JOIN registry.anchors a ON a.id = r.anchor_id
     WHERE r.id = NEW.coexist_roster_id
       AND a.city_code = NEW.city_code AND a.town_code = NEW.town_code AND a.section_code = NEW.section_code
       AND a.building_no = NEW.building_no AND a.sub_no = NEW.sub_no
  ) THEN
    RAISE EXCEPTION '並存的標記必須指向一份所有權部，而且它的錨點與這一列的鍵相同' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

-- 5. 內部函式：結果判定 ---------------------------------------------------------------------------
-- 輸入：申請人的組織、鍵的五個欄位、營運者填的所有權部（必須是 normalize_ownership_roster 的輸出，NULL 代表沒帶）。
-- 回傳一列：
--   outcome             establish、join、ownership_change、conflict 之一。
--   earlier_node_id     別的組織最早通過核對的節點。establish 時是 NULL。開個案時用它當先前的一方。
--   survivor_anchor_id  先前那些列的存續錨點。join 時申請併入它。其他結果可能是 NULL。
--   matched_roster_id   join 時，申請人要加入的所有權部。
--   matched_row_no      join 時，申請人在那份所有權部的哪一列。
-- 判斷順序（與 src/lib/ownership/outcome.ts 逐步相同）：
--   1. 別的組織在這個鍵沒有已驗證的列：establish。
--   2. 沒帶所有權部，或存續錨點不是剛好一個，或存續錨點還沒成立，或存續錨點沒有所有權部：conflict。
--   3. 內容不同：新的列印日期比較晚是 ownership_change，否則 conflict。
--      內容相同的定義：類型相同、列數相同，每一列（照次序）的遮罩姓名、登記次序、應有部分相同。
--      應有部分用整數交叉相乘比較。share_presumed 與列印日期不比。
--   4. 內容相同：用同樣的欄位在既有的所有權部找申請人的列。找到零列或兩列以上，conflict。
--   5. 那一列已有活的對應，或申請人的組織在這份所有權部已有活的對應：conflict。已失效的節點留下的對應不算。
--   6. join。
-- 鎖：函式自己先取同一個鍵的建議鎖，再讀最新的資料。呼叫者重複取鎖沒有影響（同一個交易內可重入）。
-- 不讀組織表，所以平台脈絡與登錄方脈絡都能執行。不寫任何表。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.classify_ownership_outcome(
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
      IF v_r.printed_on < (p_roster ->> 'printed_on')::date THEN
        v_out := 'ownership_change';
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

-- 6. 預覽 -------------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 precheck_ownership_conflict 相同。
--   業者與其他組織成員呼叫會被拒（42501）。在登錄方的組織脈絡也會被拒，所以不會在登錄方的鏈寫存取事件。
-- 輸入：審核項目與營運者準備填的判定。所有權部的驗證與正規化和判定時相同，不合格丟 22023。
-- 回傳 text：
--   establish、join、ownership_change、conflict  按下通過時會得到的結果。
--   held     項目已有未決的個案。
--   failed   兩項比對有一項不符，節點會轉驗證失敗。
--   NULL     項目不存在，或不是出租權源項目。
--   resolved 項目已經結案。
-- 不寫任何表。取同一個鍵的建議鎖，讓預覽與同時進行的判定排隊，結果不會讀到一半的資料。
-- 結果只代表「現在」。真正的結果由 decide_ownership_check 在鎖內重算，以它為準。
-- 為什麼只回種類：營運者需要知道會發生什麼事。失效的組織數與案件數屬於規則 3，之後的段落再加。
CREATE FUNCTION registry.preview_ownership_outcome(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_roster        jsonb DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_op     text := registry.assert_operator();
  v_item   registry.review_items;
  v_roster jsonb;
  v_key    jsonb;
  v_out    text;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '預覽需要兩項比對的結果與遮罩的登記名義人，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN 'resolved';
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN 'held';
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN 'failed';
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_key := v_item.payload -> 'claimed_key';
  SELECT c.outcome INTO v_out
    FROM registry.classify_ownership_outcome(
      v_item.payload ->> 'claimant_org_id',
      v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no',
      v_roster) c;
  RETURN v_out;
END
$$;
REVOKE ALL ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) TO app_rw;

-- 7. 平台脈絡的偵測（改寫 0092）------------------------------------------------------------------------
-- 簽名、授權與回傳不變：app_rw，平台營運者在平台組織的脈絡，只回 held 或 clear。
-- 改了一件事：先算結果。establish 與 join 回 clear，ownership_change 與 conflict 建立個案後回 held。
-- 規則 3 現在在這裡被當成規則 4：結果是 ownership_change 時也建立個案。MIL-225 資料段二會改成換所有權部。
-- 沒帶所有權部而且別的組織已有已驗證的鍵時，結果是 conflict，與 0092 之前相同。
-- 個案存草稿的做法不變。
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
  IF v_outcome IN ('establish', 'join') THEN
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

-- 8. 判定（改寫 0092）----------------------------------------------------------------------------------
-- 簽名、授權與回傳形狀不變（app_rw，operator 脈絡，app.org_id 是項目的登錄方組織）。
-- 兩項比對都相符時，在同一個鍵的鎖內重算結果。結果與偵測階段不同時，以這裡的為準：
--   establish          規則 1。與 0092 相同：節點轉已驗證、寫已驗證的鍵、物件成立、記錄所有權部。
--   join               規則 2。見下。
--   ownership_change   規則 3。先當成規則 4，與 conflict 相同。
--   conflict           規則 4。建立個案，存草稿，回 held。
-- join 的資料動作，全部在同一個交易：
--   1. 判定紀錄與節點轉已驗證，與 establish 相同。
--   2. 這個鍵上還沒有標記的已驗證列，補上並存標記（coexist_roster_id 指向既有的所有權部）。
--   3. 寫申請人的已驗證鍵，帶同一個並存標記。
--   4. 補一筆對應：申請人的節點對應到他的那一列。所有權部本身不改，也不寫新的一份。
--   5. 申請人的錨點併入存續的錨點（只改錨點，不改租賃單位，原因見 merge_anchor_into_survivor）。被併入的 ID 持續有效。不寫成立時間。
--   6. 項目結案，原因是 match。
-- 回傳的形狀與 establish 相同：outcome 是 verified，property_id 是申請人自己的物件。
-- 加入的一方收到的通知與 email 由呼叫端依 outcome 寫，與 establish 相同。先成立的一方什麼都不會收到。
CREATE OR REPLACE FUNCTION registry.decide_ownership_check(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_reason        text,
  p_decision_id   text,
  p_roster        jsonb DEFAULT NULL
)
RETURNS TABLE (outcome text, node_id text, property_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op        text := registry.assert_platform_operator();
  v_org       text := nullif(current_setting('app.org_id', true), '');
  v_item      registry.review_items;
  v_node      org.ownership_nodes;
  v_sub       org.ownership_submissions;
  v_class     text;
  v_earlier   text;
  v_survivor  text;
  v_join_rost text;
  v_join_row  integer;
  v_outcome   text;
  v_property  text;
  v_roster    jsonb;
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
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.payload ->> 'claimant_org_id' <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, v_item.subject_id, NULL::text, NULL::text;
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
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
    RETURN;
  END IF;

  IF p_key_match AND p_holder_match THEN
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    SELECT c.outcome, c.earlier_node_id, c.survivor_anchor_id, c.matched_roster_id, c.matched_row_no
      INTO v_class, v_earlier, v_survivor, v_join_rost, v_join_row
      FROM registry.classify_ownership_outcome(
        v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) c;

    IF v_class NOT IN ('establish', 'join') THEN
      PERFORM registry.open_ownership_conflict(
        p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier);
      IF v_roster IS NOT NULL THEN
        PERFORM registry.store_roster_draft(p_decision_id, v_org, v_node.id, v_roster);
      END IF;
      RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
      RETURN;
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
       SET coexist_roster_id = v_join_rost
     WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
       AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
       AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_join_rost);
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
    VALUES (v_join_rost, v_join_row, v_org, v_node.id, (v_roster ->> 'printed_on')::date);
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);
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

  RETURN QUERY SELECT v_outcome, v_node.id, v_property, v_outcome;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb) TO app_rw;

-- 9. 讀取：屋主與其他已核對的所有權人（改寫 0092）----------------------------------------------------------
-- 簽名、授權、回傳與其他規則不變。差異只有 is_mine：只算活的節點的對應。
-- 活的節點是指在 verified_ownership_keys 有列。同一個組織失效後重新核對，舊節點留下的對應不再算成他的那一列。
-- 加入為共有人的組織沿合併鏈讀到存續物件的那一份所有權部，每一列的 is_mine 照對應算：他自己那一列是 true。
-- printed_on：呼叫者自己活的對應有列印日期時回它（加入的共有人，是他自己謄本的日期），否則回所有權部的。
--   先成立的一方的對應沒有這個欄位，所以他的回應不變。
-- 先成立的一方的回應在別人加入前後逐位元相同：他的那一列還是 true，其他列還是 false。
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
  latest AS (
    SELECT r.id, r.ownership_type, r.printed_on, r.row_count
      FROM registry.ownership_rosters r
     WHERE r.anchor_id IN (SELECT ch.id FROM chain ch)
       AND EXISTS (SELECT 1 FROM mine)
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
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

-- 10. 讀取：平台營運者（改寫 0092）----------------------------------------------------------------------------
-- 簽名、授權與回傳形狀不變。差異只有一處：項目的節點是加入為共有人的（沒有自己那一份所有權部）時，
-- 回它加入的那一份，status 是 recorded，is_applicant 標出它的那一列。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡。
CREATE OR REPLACE FUNCTION registry.ownership_roster_for_item(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_item   registry.review_items;
  v_roster registry.ownership_rosters;
  v_draft  jsonb;
BEGIN
  PERFORM registry.assert_operator();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT r.* INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.source_node_id = v_item.subject_id AND r.source_submission_id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    SELECT r.* INTO v_roster
      FROM registry.ownership_rosters r
      JOIN registry.ownership_roster_links k ON k.roster_id = r.id
     WHERE k.node_id = v_item.subject_id
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
  END IF;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'recorded',
      'ownership_type', v_roster.ownership_type,
      'printed_on', to_char(v_roster.printed_on, 'YYYY-MM-DD'),
      'rows', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'row_no', w.row_no, 'registration_seq', w.registration_seq, 'holder_masked', w.holder_masked,
                 'share_num', w.share_num, 'share_den', w.share_den, 'share_presumed', w.share_presumed,
                 'is_applicant', EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                                          WHERE k.roster_id = w.roster_id AND k.row_no = w.row_no AND k.node_id = v_item.subject_id))
               ORDER BY w.row_no), '[]'::jsonb)
          FROM registry.ownership_roster_rows w WHERE w.roster_id = v_roster.id));
  END IF;

  SELECT d.roster INTO v_draft
    FROM registry.ownership_roster_drafts d
    JOIN registry.ownership_conflicts c ON c.id = d.conflict_id
   WHERE c.item_id = p_item_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'draft') || v_draft;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_roster_for_item(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.ownership_roster_for_item(text) TO app_rw;
