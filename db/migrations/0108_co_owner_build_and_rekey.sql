-- 加入的共有人在自己的物件上新增分租單位與修正建號（MIL-225 資料段四，spec MIL-220，ADR-0025、ADR-0028 決議 1）。
-- 由 runner 以 app_owner 執行。編號 0108：0106、0107、0109、0110、0111 是別的票的。
-- 這是安全相關的修改：它放行「錨點已併入存續錨點」的呼叫者，所以主控要讀函式本體。
--
-- 背景：後來的共有人（弟弟）通過核對時，他自己的錨點狀態轉 merged，併入先成立的一方（王先生）的錨點（0095 的
--   merge_anchor_into_survivor）。租賃單位維持 active，節點維持 verified。之後兩個函式把 merged 當成「不能動」，
--   弟弟在自己的物件上新增分租單位與修正建號都得到 55000，與只有自己一個人的屋主不同。
--
-- 做什麼：重建兩個函式，簽名、授權、回傳形狀都不變。
--   1. registry.create_sublet_unit（重建 0101）。
--   2. registry.assign_anchor_key（重建 0088）。
--
-- 不做什麼：
--   1. 不傳播共用資料。分租單位、設備、預設租金各自管理（2026-11-29 依法規定案）。
--   2. 不新增營運者核准修正建號的流程（MIL-219）。成立之後改建號，共有人的回應與一般屋主相同：排一張 anchor_rekey 項目。
--   3. 不改業者的路徑。業者沒有自己的節點，在 merged 的錨點上仍然得到 55000，與 0101 相同。
--
-- 放行的條件（只在錨點狀態是 merged 時多一條路，其餘與原本相同）：
--   a. 呼叫者自己的節點已核對，而且物件已成立（registry.org_established_on，0101 的版本：只認自己的節點）。
--   b. 這個錨點的整戶單位還是 active。0088 的舊合併（後來的一方成立的決定）併入錨點時，同時把整戶單位轉 merged。
--      0095 起的合併（共有人加入，0098 的決定）只動錨點，不動租賃單位。所以整戶單位 active 的 merged 錨點是 0095 起的合併。
--      這一條排除舊的合併（ADR-0025 決議 11）與停用。
--   c. 來源單位（create_sublet_unit）仍然必須是 active。
--
-- 不洩漏（ADR-0028 決議 1，story 24）：
--   1. 新的分租單位掛在共有人自己的錨點（被併入的那一個），後綴取這個錨點的下一號。它不掛在存續的錨點，
--      所以先成立的一方（王先生）的任何讀取回應在弟弟新增前後逐位元相同，兩位共有人也不共用編號。
--   2. 失效的一方（節點 lapsed）仍被擋，create_sublet_unit 的錯誤碼統一成 PE001（與一般屋主的失效相同）。
--      別的組織與業者：回應與 0101 相同。來源單位不是呼叫者的，P0002；業者在 merged 的錨點上，55000。
--   3. 新增的判定都不認呼叫者自己能寫入的資料列：org.ownership_nodes 是 FORCE ROW LEVEL SECURITY，
--      app_rw 只能新增待驗證的節點（0079），已核對與已失效只由定義者函式轉移。判定要求節點是 verified。
--
-- 取鎖：這兩個函式都不取平台鏈與鍵的鎖，只鎖錨點列（與 0101、0088 相同）。需要同時取平台鏈與鍵的函式，一律先取平台鏈。
--   不對節點取鎖：lapse_ownership_node 先鎖節點再動錨點的呼叫者很多，這裡再先鎖錨點再鎖節點會有死結的可能。
--   節點在這兩個函式判定之後才失效時，後面新增物件列的觸發器 properties_build_guard 再檢查一次（org_may_build_on），
--   丟 PE001，TypeScript 讓整個交易回滾，單位也不留下。

-- 1. create_sublet_unit（重建 0101）-------------------------------------------------------------------------------
-- 與 0101 逐行相同，差異只有一處：錨點狀態的檢查。
--   0101：狀態不是 pending_verification 或 keyed，丟 55000。
--   這裡：狀態是 merged 時，呼叫者在這個錨點有自己的節點，而且整戶單位還是 active，才繼續往下判定。其餘狀態與 0101 相同。
--   繼續之後的判定不變：org_may_build_on 為假丟 PE001。呼叫者的節點已失效時在這裡得到 PE001，不是 55000。
-- 誰能呼叫：app_rw，在組織脈絡內，與 0101 相同。
-- 被擋時什麼都沒寫：閘在鎖錨點之後、驗房號、取號與新增單位之前。
CREATE OR REPLACE FUNCTION registry.create_sublet_unit(
  p_source_unit_id text,
  p_new_unit_id    text,
  p_label          text,
  p_floor          text DEFAULT NULL
)
RETURNS TABLE (anchor_id text, unit_id text, suffix text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org           text := nullif(current_setting('app.org_id', true), '');
  v_anchor        text;
  v_anchor_status text;
  v_unit_status   text;
  v_label         text := btrim(coalesce(p_label, ''));
  v_floor         text := nullif(btrim(coalesce(p_floor, '')), '');
  v_next          integer;
  v_via           text;
  v_joined        boolean;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_sublet_unit 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.status, u.status INTO v_anchor, v_anchor_status, v_unit_status
    FROM registry.rental_units u
    JOIN registry.anchors a ON a.id = u.anchor_id
   WHERE u.id = p_source_unit_id
     AND registry.org_holds_unit(u.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租賃單位不存在' USING ERRCODE = 'P0002';
  END IF;

  -- 錨點已併入存續的錨點：只有加入的共有人（自己有節點，整戶單位沒有被合併）繼續往下判定。業者沒有自己的節點，得到 55000
  v_joined := v_anchor_status = 'merged'
    AND EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor AND n.org_id = v_org)
    AND EXISTS (SELECT 1 FROM registry.rental_units w WHERE w.anchor_id = v_anchor AND w.unit_type = 'whole' AND w.status = 'active');
  IF NOT (v_anchor_status IN ('pending_verification', 'keyed') OR v_joined) OR v_unit_status <> 'active' THEN
    RAISE EXCEPTION '產權已合併或停用，不能新增分租單位' USING ERRCODE = '55000';
  END IF;
  IF NOT registry.org_may_build_on(v_org, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位' USING ERRCODE = 'PE001';
  END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN
    RAISE EXCEPTION '房號必須是 1 到 40 個字' USING ERRCODE = '22023';
  END IF;
  IF v_floor IS NOT NULL AND char_length(v_floor) > 20 THEN
    RAISE EXCEPTION '樓層不得超過 20 個字' USING ERRCODE = '22023';
  END IF;

  -- 自己的節點已核對：分租單位是自己的。否則靠申請，記建立當下有效的那一份（多份時取最早接受的）
  IF NOT registry.org_established_on(v_org, v_anchor) THEN
    SELECT r.id INTO v_via
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id
      JOIN registry.rental_units ru ON ru.id = mu.rental_unit_id
     WHERE r.practice_org_id = v_org
       AND registry.anchor_survivor(ru.anchor_id) = registry.anchor_survivor(v_anchor)
       AND registry.request_valid_for_unit(r.id, mu.rental_unit_id)
     ORDER BY r.accepted_at, r.id
     LIMIT 1;
  END IF;

  -- 後綴只數這個錨點自己的單位。加入的共有人的錨點與存續的錨點各算各的，不共用編號
  SELECT coalesce(max(u.suffix::integer), 0) + 1 INTO v_next
    FROM registry.rental_units u
   WHERE u.anchor_id = v_anchor;
  IF v_next > 9999 THEN
    RAISE EXCEPTION '這個產權的單位後綴已用完' USING ERRCODE = '54000';
  END IF;

  INSERT INTO registry.rental_units (id, anchor_id, suffix, label, floor, unit_type, status, created_by_org, created_via_request_id)
  VALUES (p_new_unit_id, v_anchor, lpad(v_next::text, 4, '0'), v_label, v_floor, 'sublet', 'active', v_org, v_via);

  RETURN QUERY SELECT v_anchor, p_new_unit_id, lpad(v_next::text, 4, '0');
END
$$;
REVOKE ALL ON FUNCTION registry.create_sublet_unit(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_sublet_unit(text, text, text, text) TO app_rw;

-- 2. assign_anchor_key（重建 0088）----------------------------------------------------------------------------------
-- 與 0088 逐行相同，差異有兩處：
--   a. 錨點狀態是 merged 時，呼叫者的節點已核對、物件已成立（registry.org_established_on），而且整戶單位還是 active，
--      才繼續往下。其餘 merged 的情況（業者、失效的一方、舊的合併）仍然丟 55000，與 0088 相同。
--   b. 「已成立」的判定從錨點自己的 established_at 改成沿合併鏈的 registry.anchor_established。合併的錨點自己的
--      established_at 是空值，要看存續的錨點。沒有合併的錨點，兩者相同。
-- 結果：加入的共有人送修正建號，得到與一般屋主相同的回應。物件已成立，所以不直接改鍵：想改的鍵與錨點目前的鍵不同時，
--   排一張 anchor_rekey 項目（對象是共有人自己的錨點），回 rekey_queued；相同時什麼都不排，回傳相同。
--   這個函式不改任何錨點的鍵。核准時改存續錨點的鍵由 MIL-219 處理。
-- 誰能呼叫、回傳形狀、並行：與 0088 相同。回傳值只有呼叫者自己的 ID。
CREATE OR REPLACE FUNCTION registry.assign_anchor_key(
  p_anchor_id   text,
  p_city_code   text,
  p_town_code   text,
  p_section     text,
  p_building_no text,
  p_sub_no      text,
  p_item_id     text
)
RETURNS TABLE (outcome text, item_id text, property_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org         text := nullif(current_setting('app.org_id', true), '');
  v_status      text;
  v_building    text;
  v_sub         text;
  v_canceled    boolean;
  v_own         text;
  v_cur         record;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.assign_anchor_key 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_item_id IS NULL THEN
    RAISE EXCEPTION '審核單號必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 鎖住物件，同時確認呼叫者組織有物件指向它（org.properties 的 RLS 在這裡仍然生效）
  SELECT a.status INTO v_status
    FROM registry.anchors a
   WHERE a.id = p_anchor_id
     AND EXISTS (
       SELECT 1 FROM registry.rental_units u
         JOIN org.properties p ON p.rental_unit_id = u.id
        WHERE u.anchor_id = a.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;
  IF v_status = 'merged' THEN
    -- 加入的共有人：自己的節點已核對，物件已成立，整戶單位沒有被合併。業者、失效的一方與舊的合併都不符合
    IF NOT (
      registry.org_established_on(v_org, p_anchor_id)
      AND EXISTS (SELECT 1 FROM registry.rental_units w WHERE w.anchor_id = p_anchor_id AND w.unit_type = 'whole' AND w.status = 'active')
    ) THEN
      RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
    END IF;
  ELSIF v_status NOT IN ('pending_verification', 'keyed') THEN
    RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
  END IF;
  -- 文件正在核對：不能修正（org.ownership_nodes 的 RLS 只讓這裡看到呼叫者自己組織的節點）
  IF EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'pending_verification') THEN
    RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
  END IF;

  IF p_city_code IS NULL OR p_city_code !~ '^[A-Z]$'
     OR p_town_code IS NULL OR p_town_code !~ '^[0-9]{2}$'
     OR p_section IS NULL OR p_section !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION '縣市、鄉鎮市區或段碼的格式有誤' USING ERRCODE = '22023';
  END IF;
  IF p_building_no IS NULL OR p_building_no !~ '^[0-9]{1,5}$' OR p_building_no ~ '^0+$' THEN
    RAISE EXCEPTION '建號必須是 1 到 5 位數字，且不得全為零' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_sub_no, '') <> '' AND p_sub_no !~ '^[0-9]{1,3}$' THEN
    RAISE EXCEPTION '分號必須是 1 到 3 位數字' USING ERRCODE = '22023';
  END IF;
  v_building := lpad(p_building_no, 5, '0');
  v_sub := lpad(coalesce(nullif(p_sub_no, ''), '0'), 3, '0');

  SELECT s.canceled INTO v_canceled
    FROM registry.sections s
   WHERE s.city_code = p_city_code AND s.town_code = p_town_code AND s.code = p_section;
  IF NOT FOUND THEN
    RAISE EXCEPTION '段小段不存在，鍵必須用主行政區的段碼' USING ERRCODE = '22023';
  END IF;
  IF v_canceled THEN
    RAISE EXCEPTION '段碼已註銷，必須改選現行的段' USING ERRCODE = '22023';
  END IF;

  -- 已成立的物件：修正建號送審核台，不直接改鍵。想改的鍵不在這裡查有沒有人用，所以結果與別人無關
  IF registry.anchor_established(p_anchor_id) OR EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'verified') THEN
    SELECT a.city_code, a.town_code, a.section_code, a.building_no, a.sub_no INTO v_cur
      FROM registry.anchors a WHERE a.id = p_anchor_id;
    IF NOT (v_cur.city_code IS NOT DISTINCT FROM p_city_code AND v_cur.town_code IS NOT DISTINCT FROM p_town_code
            AND v_cur.section_code IS NOT DISTINCT FROM p_section AND v_cur.building_no IS NOT DISTINCT FROM v_building
            AND v_cur.sub_no IS NOT DISTINCT FROM v_sub) THEN
      UPDATE registry.review_items r
         SET status = 'resolved', resolved_at = now(), resolution = 'superseded'
       WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.status = 'open';
      INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
      VALUES (
        p_item_id, 'anchor_rekey', 'anchor', p_anchor_id,
        jsonb_build_object(
          'claimant_org_id', v_org,
          'claimed_key', jsonb_build_object(
            'city_code', p_city_code, 'town_code', p_town_code, 'section_code', p_section,
            'building_no', v_building, 'sub_no', v_sub)));
    END IF;
    RETURN QUERY SELECT 'rekey_queued'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 同一個組織對同一個鍵的登錄排隊。後到的看得到先到的列
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'registry.own_key:' || v_org || '/' || p_city_code || '/' || p_town_code || '/' || p_section || '/' || v_building || '/' || v_sub, 0));

  -- 自己組織已有鍵相同的物件（含自己的申請、已成立的物件、併入別人物件的申請）：回自己的物件。
  -- org.properties 的 RLS 只讓呼叫者看到自己組織的列，所以找得到的一定是自己的。別的組織的錨點在這裡是 0 列。
  -- 整戶、未封存的優先
  SELECT p.id INTO v_own
    FROM registry.anchors a
    JOIN registry.rental_units u ON u.anchor_id = a.id
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE a.id <> p_anchor_id
     AND a.status IN ('pending_verification', 'keyed', 'merged')
     AND a.city_code = p_city_code AND a.town_code = p_town_code AND a.section_code = p_section
     AND a.building_no = v_building AND a.sub_no = v_sub
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;
  IF v_own IS NOT NULL THEN
    RETURN QUERY SELECT 'own_existing'::text, NULL::text, v_own;
    RETURN;
  END IF;

  UPDATE registry.anchors
     SET city_code = p_city_code, town_code = p_town_code, section_code = p_section,
         building_no = v_building, sub_no = v_sub, status = 'keyed', updated_at = now()
   WHERE id = p_anchor_id;
  RETURN QUERY SELECT 'keyed'::text, NULL::text, NULL::text;
END
$$;

REVOKE ALL ON FUNCTION registry.assign_anchor_key(text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.assign_anchor_key(text, text, text, text, text, text, text) TO app_rw;
