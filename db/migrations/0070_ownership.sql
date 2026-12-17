-- 所有權核對與物件成立
--
-- - 所有權節點與謄本送件（org）、判定紀錄與已驗證的鍵（registry）。
-- - 成立時間的守門、補建號與修正建號的核准。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 上傳謄本，平台在審核台核對所有權（MIL-201，ADR-0026 決議 1、2、6 到 9，ADR-0028 決議 3、4）。
--
-- 1. 審核台項目種類：出租權源（leasing_authority）、通過核對後的修正建號（anchor_rekey）。
-- 2. 兩張組織表：所有權節點 org.ownership_nodes、謄本送件 org.ownership_submissions。
-- 3. 兩張只經函式存取的表：判定紀錄 registry.ownership_decisions、已驗證的鍵 registry.verified_ownership_keys。
-- 4. 函式：送件、判定、讀取原檔、營運者看項目標頭、有效鍵的讀取，以及審核台佇列多列兩種項目。
-- 5. 補建號函式：核對中不能修正，通過核對後改送審核台。
--
-- 判斷重點：這個關係是誰能建立的。
--   節點與送件只由「自己有物件指向該物件」的組織建立。判定只由平台營運者建立，判定人從交易脈絡取，呼叫者不能傳入。
--   登錄的一方讀得到自己的節點與送件，讀不到原檔的 key 與 SHA-256。原檔只經 org.read_ownership_file 讀，函式同交易寫稽核事件。
--   別的組織有沒有已驗證的節點，只有 decide_ownership_check 在資料庫內讀，結果只存審核台項目，登錄的一方看不到。
--
-- 這一節建立的函式，例外訊息與註解一律稱「物件」。

CREATE UNIQUE INDEX review_items_one_open_leasing_authority ON registry.review_items (subject_id)
  WHERE status = 'open' AND type = 'leasing_authority';

CREATE UNIQUE INDEX review_items_one_open_rekey ON registry.review_items (subject_id)
  WHERE status = 'open' AND type = 'anchor_rekey';

-- 平台營運者的檢查
-- assert_operator() 要求 app.org_id 是平台組織。核對資料在登錄的一方的組織，營運者以 operator 脈絡進入該組織
-- （app.org_id 是目標組織，ADR-0026 決議 7），所以這裡只檢查 app.operator_id 是平台組織的成員。
-- 與 assert_operator 相同的信任模型：偽造要知道營運者的使用者 ID。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。回傳營運者的使用者 ID。
CREATE FUNCTION registry.assert_platform_operator() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_op text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_op IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.orgs o ON o.id = m.org_id
     WHERE m.user_id = v_op AND o.kind = 'platform'
  ) THEN
    RAISE EXCEPTION '只有平台營運者能執行這個動作' USING ERRCODE = '42501';
  END IF;
  RETURN v_op;
END
$$;
REVOKE ALL ON FUNCTION registry.assert_platform_operator() FROM PUBLIC;

-- org.ownership_nodes：所有權節點
-- 一個組織對一個物件（錨點）同一時間只有一個有效的節點（待驗證或已驗證，失敗的節點補件後回到待驗證）。
-- 狀態與轉移依 ADR-0026 決議 2。核對結果（兩項比對、遮罩的登記名義人、取得核對的時間）存在節點上，
-- 未遮罩的姓名與證號不落在這張表。
-- 權限：app_rw 只能讀與新增，新增只能是待驗證。轉移只由下面的定義者函式執行（擁有者 app_owner）。
CREATE TABLE org.ownership_nodes (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  -- org 到 registry 的外鍵：app_rw 沒有 registry 權限也能寫入有效 ID（同 org.properties.rental_unit_id）
  anchor_id             text NOT NULL REFERENCES registry.anchors (id),
  status                text NOT NULL DEFAULT 'pending_verification'
                          CHECK (status IN ('pending_verification', 'verified', 'failed', 'lapsed')),
  current_submission_id text,
  key_match             boolean,
  holder_match          boolean,
  -- 謄本上已遮罩的登記名義人，營運者照謄本原樣填。審核台表單擋下含證號的值
  holder_masked         text CHECK (holder_masked IS NULL OR (btrim(holder_masked) <> '' AND length(holder_masked) <= 40)),
  checked_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  status_changed_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 結果欄位與狀態一致：待驗證沒有結果，已驗證兩項都相符，驗證失敗至少一項不符
  CONSTRAINT ownership_nodes_result_by_status CHECK (
    CASE status
      WHEN 'pending_verification' THEN key_match IS NULL AND holder_match IS NULL AND holder_masked IS NULL AND checked_at IS NULL
      WHEN 'verified' THEN key_match IS TRUE AND holder_match IS TRUE AND holder_masked IS NOT NULL AND checked_at IS NOT NULL
      WHEN 'failed' THEN key_match IS NOT NULL AND holder_match IS NOT NULL AND NOT (key_match AND holder_match)
                         AND holder_masked IS NOT NULL AND checked_at IS NOT NULL
      ELSE true
    END)
);
ALTER TABLE org.ownership_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.ownership_nodes FORCE ROW LEVEL SECURITY;

-- registry.anchor_rekey_blocker（內部）
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。必須在申請組織的脈絡內（app.org_id 是項目的 claimant_org_id）。
-- 回傳第一個不能核准的原因（見檔頭），可以核准回 NULL。項目不存在、不是這個組織的回 not_found。唯讀。
-- p_leak_only 為真時，只檢查「會洩漏另一方存在」的兩項：conflict_open 與 key_in_use，其餘一律略過，所以前面的原因（例如沒補傳謄本）
--   不會遮住它們。有就回那一項，沒有回 NULL。駁回函式用它決定要不要改用固定的預設原因。
-- 讀組織表（org.ownership_nodes、org.contracts、org.properties）時 RLS 生效，所以只看得到申請組織自己的列。
CREATE FUNCTION registry.anchor_rekey_blocker(p_item_id text, p_leak_only boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_item    registry.review_items;
  v_anchor  registry.anchors;
  v_node    org.ownership_nodes;
  v_new     jsonb;
  v_rows    integer;
  v_canceled boolean;
BEGIN
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  v_new := v_item.payload -> 'claimed_key';

  IF NOT p_leak_only AND v_item.payload -> 'transcript' IS NULL THEN
    RETURN 'no_transcript';
  END IF;

  SELECT a.* INTO v_anchor FROM registry.anchors a WHERE a.id = v_item.subject_id;
  IF NOT FOUND THEN
    RETURN CASE WHEN p_leak_only THEN NULL ELSE 'not_established' END;
  END IF;
  IF NOT p_leak_only THEN
    IF v_anchor.status = 'merged' OR v_anchor.merged_into_id IS NOT NULL THEN
      RETURN 'merged_anchor';
    END IF;
    IF v_anchor.established_at IS NULL OR v_anchor.status NOT IN ('pending_verification', 'keyed') OR v_anchor.city_code IS NULL THEN
      RETURN 'not_established';
    END IF;
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor.id AND n.status = 'verified';
  IF NOT FOUND AND NOT p_leak_only THEN
    RETURN 'node_not_verified';
  END IF;

  IF NOT p_leak_only THEN
  -- 共有：有別的錨點併入，或這個錨點上有別的節點的已驗證列，或這個節點的列有並存標記
  IF EXISTS (SELECT 1 FROM registry.anchors m WHERE m.merged_into_id = v_anchor.id)
     OR EXISTS (SELECT 1 FROM registry.verified_ownership_keys v WHERE v.anchor_id = v_anchor.id AND v.node_id <> v_node.id)
     OR EXISTS (
       SELECT 1 FROM registry.verified_ownership_keys v
        WHERE v.node_id = v_node.id AND (v.coexist_conflict_id IS NOT NULL OR v.coexist_roster_id IS NOT NULL)) THEN
    RETURN 'has_co_owner';
  END IF;
  SELECT r.row_count INTO v_rows
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = v_anchor.id
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  IF coalesce(v_rows, 1) > 1 THEN
    RETURN 'roster_co_owned';
  END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM registry.ownership_conflicts c
     WHERE c.status = 'open' AND (c.earlier_anchor_id = v_anchor.id OR c.earlier_node_id = v_node.id)) THEN
    RETURN 'conflict_open';
  END IF;

  IF NOT p_leak_only THEN
  -- 進行中的簽署與有效的申請。已簽完（completed）與已結束的不算：它們是簽署當時的快照
  IF EXISTS (
       SELECT 1 FROM org.contracts c
         JOIN org.properties p ON p.id = c.property_id AND p.org_id = c.org_id
         JOIN registry.rental_units u ON u.id = p.rental_unit_id
        WHERE u.anchor_id = v_anchor.id AND c.status IN ('awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_request_units m
         JOIN registry.mandate_requests r ON r.id = m.request_id
         JOIN registry.rental_units u ON u.id = m.rental_unit_id
        WHERE u.anchor_id = v_anchor.id
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_owner', 'pending_practice', 'accepted'))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_requests r
         JOIN registry.rental_units u ON u.id = r.confirmed_unit_id
        WHERE u.anchor_id = v_anchor.id
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_owner', 'pending_practice', 'accepted')) THEN
    RETURN 'in_use';
  END IF;

  SELECT s.canceled INTO v_canceled
    FROM registry.sections s
   WHERE s.city_code = v_new ->> 'city_code' AND s.town_code = v_new ->> 'town_code' AND s.code = v_new ->> 'section_code';
  IF NOT FOUND OR v_canceled THEN
    RETURN 'section_invalid';
  END IF;
  END IF;

  -- 別的已成立物件或別的已驗證節點已持有新建號。自己的錨點與自己的列不算
  IF EXISTS (
       SELECT 1 FROM registry.anchors a
        WHERE a.id <> v_anchor.id AND a.established_at IS NOT NULL AND a.status IN ('pending_verification', 'keyed')
          AND a.city_code = v_new ->> 'city_code' AND a.town_code = v_new ->> 'town_code' AND a.section_code = v_new ->> 'section_code'
          AND a.building_no = v_new ->> 'building_no' AND a.sub_no = v_new ->> 'sub_no')
     OR EXISTS (
       SELECT 1 FROM registry.verified_ownership_keys v
        WHERE v.node_id IS DISTINCT FROM v_node.id
          AND v.city_code = v_new ->> 'city_code' AND v.town_code = v_new ->> 'town_code' AND v.section_code = v_new ->> 'section_code'
          AND v.building_no = v_new ->> 'building_no' AND v.sub_no = v_new ->> 'sub_no') THEN
    RETURN 'key_in_use';
  END IF;

  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.anchor_rekey_blocker(text, boolean) FROM PUBLIC;

-- 守門觸發器補洞
-- caller_created_unit：這個租賃單位是呼叫者組織自己建的。
-- 誰能呼叫：app_rw（觸發器 properties_a_origin_guard 在 app_rw 的身分下呼叫，所以必須授權）。
-- 回什麼：true 需要符合其中一項：
--   a. 單位的 created_by_org 是呼叫者組織（app.org_id）。create_pending_anchor 與 create_sublet_unit 寫入，呼叫端不能指定。
--   b. 單位是舊資料（created_by_org 是空值），而且呼叫者組織在單位所屬的錨點有所有權節點，狀態是已核對、驗證失敗或已失效。
--      待驗證的節點不算：app_rw 能自己新增待驗證的節點，其他狀態只由定義者函式轉移，呼叫者寫不出來。
-- 別的組織的單位、不存在的單位、業者因為申請持有的單位，都是 false，彼此不可區分。
-- 為什麼：沒有來源的物件列一旦指向某個單位，org_holds_unit 就成立，讀得到錨點與建號。登錄的流程都是先自己建單位再建列，
--   所以只有「自己建的單位」能被沒有來源的列指向。
CREATE FUNCTION registry.caller_created_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.rental_units u
        WHERE u.id = p_unit_id
          AND (
            u.created_by_org = nullif(current_setting('app.org_id', true), '')
            OR (
              u.created_by_org IS NULL
              AND EXISTS (
                SELECT 1 FROM org.ownership_nodes n
                 WHERE n.org_id = nullif(current_setting('app.org_id', true), '') AND n.anchor_id = u.anchor_id
                   AND n.status <> 'pending_verification'))))
$$;
REVOKE ALL ON FUNCTION registry.caller_created_unit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.caller_created_unit(text) TO app_rw;

-- registry.decide_anchor_rekey：營運者核准或駁回
-- 誰能呼叫：app_rw，在申請組織的 operator 脈絡內（app.operator_id 是平台組織的成員，app.org_id 是申請組織）。
--   其他脈絡一律被拒（42501）：組織成員、承租人、業者、沒有 app.operator_id、在平台組織的脈絡內。
--   判定人取自交易脈絡，沒有參數可以傳入。
-- 參數：
--   p_verdict      approve 或 reject。
--   p_key_match    approve 時必填 true：營運者確認新謄本的建號就是申請的新建號。
--   p_holder_match approve 時必填 true：營運者確認新謄本的登記名義人與已核對的遮罩登記名義人相同。
--   p_reason       reject 時必填：給申請人看的原因，1 到 200 字，單行，不得含證號或 6 位以上連續數字。approve 時必須是 NULL。
-- 回傳一列 (outcome, detail, property_id)：
--   approved         已核准：建號已改成申請的新建號。property_id 是申請組織在這個錨點上的物件 ID（給通知的連結用）。
--   unchanged        申請的新建號與現在的建號相同：什麼都沒改，項目以 superseded 結案。
--   rejected         已駁回：項目結案，建號與節點不變。detail 是實際存下的原因（新建號有人持有或有開啟中的衝突個案時，是固定的預設文字，不是營運者輸入的）。property_id 同上。
--   blocked          核准被擋下，項目不動。detail 是原因（見檔頭）。營運者只能駁回。
--   checks_failed    approve 的兩項確認有一項不是 true。detail 是 key_match 或 holder_match。什麼都沒寫。
--   not_found        項目不存在、不是這個組織的、不是修正建號項目。
--   already_resolved 項目已結案。同時操作的另一方先成功時也是這個結果。
-- 核准時做什麼（同一個交易）：
--   1. 錨點的五欄建號改成新建號。錨點的守門觸發器要求平台營運者的脈絡，這裡就是。
--   2. 這個節點在 registry.verified_ownership_keys 的列換成新建號（觸發器禁止更新鍵，所以先刪再建，verified_at 沿用）。
--      建的時候觸發器再檢查一次：別的節點已有這個鍵而且沒有並存標記就失敗。
--   3. 項目結案（resolution = match），稽核事件 anchor.rekey.approve。
-- 不改的東西：節點、送件、所有權部（只有單一所有權人的物件能核准）、租賃單位、物件列、已簽完的合約（簽署當時的快照）。
-- 駁回時：項目結案（resolution = mismatch），原因存在 payload.reject_reason，稽核事件 anchor.rekey.reject。
--   申請人之後能再送一次修正（assign_anchor_key 對沒有開著項目的物件可以再排一張）。
-- 並行：先取新舊兩個鍵的鎖，再鎖錨點列，再鎖項目列。項目列鎖到之後重讀狀態，另一位營運者先決定或申請人先被新申請取代，都得到 already_resolved。
CREATE FUNCTION registry.decide_anchor_rekey(
  p_item_id      text,
  p_verdict      text,
  p_key_match    boolean,
  p_holder_match boolean,
  p_reason       text
)
RETURNS TABLE (outcome text, detail text, property_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op       text := registry.assert_platform_operator();
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_item     registry.review_items;
  v_anchor   registry.anchors;
  v_new      jsonb;
  v_reason   text := btrim(coalesce(p_reason, ''));
  v_blocker  text;
  v_node     org.ownership_nodes;
  v_prop     text;
  v_verified timestamptz;
  v_a_key    text;
  v_b_key    text;
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
    RAISE EXCEPTION 'registry.decide_anchor_rekey 必須在申請組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_item_id IS NULL OR p_verdict IS NULL OR p_verdict NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION '決定必須是 approve 或 reject，並帶項目 ID' USING ERRCODE = '22023';
  END IF;
  IF p_verdict = 'reject' THEN
    IF v_reason = '' OR char_length(v_reason) > 200 OR v_reason ~ '[\x01-\x1f\x7f]' OR v_reason ~ '[A-Za-z][12][0-9]{8}|[0-9]{6,}' THEN
      RAISE EXCEPTION '駁回必須寫原因：1 到 200 字，單行，不得含證號' USING ERRCODE = '22023';
    END IF;
    IF p_key_match IS NOT NULL OR p_holder_match IS NOT NULL THEN
      RAISE EXCEPTION '駁回不收比對結果' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF p_reason IS NOT NULL THEN
      RAISE EXCEPTION '核准不帶原因' USING ERRCODE = '22023';
    END IF;
    IF p_key_match IS NULL OR p_holder_match IS NULL THEN
      RAISE EXCEPTION '核准必須帶兩項比對的結果' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- 先不鎖地讀項目，取得錨點與兩個鍵
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  v_new := v_item.payload -> 'claimed_key';

  IF p_verdict = 'approve' THEN
    IF NOT p_key_match THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'key_match'::text, NULL::text;
      RETURN;
    ELSIF NOT p_holder_match THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'holder_match'::text, NULL::text;
      RETURN;
    END IF;
    IF v_new IS NULL OR jsonb_typeof(v_new) <> 'object'
       OR coalesce(v_new ->> 'city_code', '') !~ '^[A-Z]$' OR coalesce(v_new ->> 'town_code', '') !~ '^[0-9]{2}$'
       OR coalesce(v_new ->> 'section_code', '') !~ '^[0-9]{4}$' OR coalesce(v_new ->> 'building_no', '') !~ '^[0-9]{5}$'
       OR coalesce(v_new ->> 'sub_no', '') !~ '^[0-9]{3}$' THEN
      RAISE EXCEPTION '項目的新建號格式有誤' USING ERRCODE = '22023';
    END IF;
    SELECT a.* INTO v_anchor FROM registry.anchors a WHERE a.id = v_item.subject_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'blocked'::text, 'not_established'::text, NULL::text;
      RETURN;
    END IF;
    -- 鍵鎖：新舊兩個鍵依字串順序取，兩個營運者同時決定時不會互相等待。錨點還沒有鍵時只鎖新建號
    v_a_key := (v_new ->> 'city_code') || '/' || (v_new ->> 'town_code') || '/' || (v_new ->> 'section_code') || '/'
               || (v_new ->> 'building_no') || '/' || (v_new ->> 'sub_no');
    IF v_anchor.city_code IS NULL THEN
      PERFORM registry.ownership_key_lock(v_new ->> 'city_code', v_new ->> 'town_code', v_new ->> 'section_code', v_new ->> 'building_no', v_new ->> 'sub_no');
    ELSE
      v_b_key := v_anchor.city_code || '/' || v_anchor.town_code || '/' || v_anchor.section_code || '/' || v_anchor.building_no || '/' || v_anchor.sub_no;
      IF v_b_key < v_a_key THEN
        PERFORM registry.ownership_key_lock(v_anchor.city_code, v_anchor.town_code, v_anchor.section_code, v_anchor.building_no, v_anchor.sub_no);
      END IF;
      PERFORM registry.ownership_key_lock(v_new ->> 'city_code', v_new ->> 'town_code', v_new ->> 'section_code', v_new ->> 'building_no', v_new ->> 'sub_no');
      IF v_b_key > v_a_key THEN
        PERFORM registry.ownership_key_lock(v_anchor.city_code, v_anchor.town_code, v_anchor.section_code, v_anchor.building_no, v_anchor.sub_no);
      END IF;
    END IF;
  END IF;

  -- 錨點列，再項目列（assign_anchor_key 也是這個順序）
  SELECT a.* INTO v_anchor FROM registry.anchors a WHERE a.id = v_item.subject_id FOR UPDATE;
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id FOR UPDATE;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT p.id INTO v_prop
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE u.anchor_id = v_item.subject_id
   ORDER BY (p.archived_at IS NOT NULL), (u.unit_type <> 'whole'), u.suffix, p.id
   LIMIT 1;

  IF p_verdict = 'reject' THEN
    -- 不洩漏另一方的存在由伺服端強制：新建號已有人持有，或這個物件有開啟中的衝突個案時，不採用營運者輸入的原因，
    -- 一律存固定的預設文字。文字與 src/lib/ownership/messages.ts 的 REKEY_REJECT_DEFAULT_REASON 逐字相同，測試比對兩邊一致。
    -- 在項目列鎖之後算，所以與核准、補傳看到同一個狀態。
    IF registry.anchor_rekey_blocker(v_item.id, true) IS NOT NULL THEN
      v_reason := '新建號與新謄本的核對未通過，請確認建號與謄本後重新送出';
    END IF;
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'mismatch',
           payload = r.payload || jsonb_build_object('reject_reason', v_reason)
     WHERE r.id = v_item.id;
    PERFORM audit.append('anchor.rekey.reject', 'anchor_rekey_item', v_item.id, jsonb_build_object('item_id', v_item.id, 'anchor_id', v_item.subject_id));
    RETURN QUERY SELECT 'rejected'::text, v_reason, v_prop;
    RETURN;
  END IF;

  -- 核准。鎖之後才算一次，這次的結果為準
  v_blocker := registry.anchor_rekey_blocker(v_item.id);
  IF v_blocker IS NOT NULL THEN
    RETURN QUERY SELECT 'blocked'::text, v_blocker, NULL::text;
    RETURN;
  END IF;
  v_new := v_item.payload -> 'claimed_key';
  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor.id AND n.status = 'verified' FOR UPDATE;

  IF v_anchor.city_code IS NOT DISTINCT FROM (v_new ->> 'city_code') AND v_anchor.town_code IS NOT DISTINCT FROM (v_new ->> 'town_code')
     AND v_anchor.section_code IS NOT DISTINCT FROM (v_new ->> 'section_code') AND v_anchor.building_no IS NOT DISTINCT FROM (v_new ->> 'building_no')
     AND v_anchor.sub_no IS NOT DISTINCT FROM (v_new ->> 'sub_no') THEN
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'superseded'
     WHERE r.id = v_item.id;
    RETURN QUERY SELECT 'unchanged'::text, NULL::text, v_prop;
    RETURN;
  END IF;

  UPDATE registry.anchors a
     SET city_code = v_new ->> 'city_code', town_code = v_new ->> 'town_code', section_code = v_new ->> 'section_code',
         building_no = v_new ->> 'building_no', sub_no = v_new ->> 'sub_no', updated_at = now()
   WHERE a.id = v_anchor.id;

  DELETE FROM registry.verified_ownership_keys v WHERE v.node_id = v_node.id RETURNING v.verified_at INTO v_verified;
  INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, verified_at)
  VALUES (v_node.id, v_org, v_anchor.id, v_new ->> 'city_code', v_new ->> 'town_code', v_new ->> 'section_code',
          v_new ->> 'building_no', v_new ->> 'sub_no', coalesce(v_verified, now()));

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'match'
   WHERE r.id = v_item.id;
  PERFORM audit.append('anchor.rekey.approve', 'anchor_rekey_item', v_item.id,
                       jsonb_build_object('item_id', v_item.id, 'anchor_id', v_anchor.id, 'to_key', v_new));
  RETURN QUERY SELECT 'approved'::text, NULL::text, v_prop;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_anchor_rekey(text, text, boolean, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_anchor_rekey(text, text, boolean, boolean, text) TO app_rw;

-- 同一個組織對同一個物件，同時只有一個未失效的節點。唯一鍵含 org_id，不會洩漏別的組織有節點
CREATE UNIQUE INDEX ownership_nodes_one_active ON org.ownership_nodes (org_id, anchor_id) WHERE status <> 'lapsed';

REVOKE ALL ON org.ownership_nodes FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.ownership_nodes FROM app_rw;

CREATE POLICY org_isolation ON org.ownership_nodes
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 轉移表與 src/lib/ownership/status.ts 相同。身分不得修改。新增只能是待驗證（含 app_rw 直接新增）
CREATE FUNCTION org.ownership_nodes_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending_verification' THEN
      RAISE EXCEPTION '所有權節點新增時必須是待驗證';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.org_id <> OLD.org_id OR NEW.anchor_id <> OLD.anchor_id THEN
    RAISE EXCEPTION '所有權節點的 id、org_id 與 anchor_id 不得修改';
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
    ('pending_verification', 'verified'), ('pending_verification', 'failed'), ('pending_verification', 'lapsed'),
    ('verified', 'lapsed'), ('failed', 'pending_verification'), ('failed', 'lapsed')
  ) THEN
    RAISE EXCEPTION '所有權節點不能從 % 轉成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ownership_nodes_guard() FROM PUBLIC;

CREATE TRIGGER ownership_nodes_guard BEFORE INSERT OR UPDATE ON org.ownership_nodes
  FOR EACH ROW EXECUTE FUNCTION org.ownership_nodes_guard();

-- org.ownership_submissions：謄本送件
-- 只增不改。每次送出（含補件）一列。claimed_owner_name 是使用者自己填的主張，不是謄本上的姓名。
-- 原檔的 key 與 SHA-256 不給 app_rw 讀：只能經 org.read_ownership_file，函式同交易寫稽核事件。
-- trust_*：謄本顯示信託登記時，使用者補的四項資料（ADR-0026 決議 1）。
CREATE TABLE org.ownership_submissions (
  id                        text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                    text NOT NULL REFERENCES control.orgs (id),
  node_id                   text NOT NULL,
  seq                       integer NOT NULL CHECK (seq >= 1),
  claimed_owner_name        text NOT NULL CHECK (btrim(claimed_owner_name) <> '' AND length(claimed_owner_name) <= 100),
  acquired_at               timestamptz NOT NULL,
  -- 送件當下使用者看到的鍵。營運者拿它與謄本比對
  city_code                 text NOT NULL CHECK (city_code ~ '^[A-Z]$'),
  town_code                 text NOT NULL CHECK (town_code ~ '^[0-9]{2}$'),
  section_code              text NOT NULL CHECK (section_code ~ '^[0-9]{4}$'),
  building_no               text NOT NULL CHECK (building_no ~ '^[0-9]{5}$'),
  sub_no                    text NOT NULL CHECK (sub_no ~ '^[0-9]{3}$'),
  has_trust                 boolean NOT NULL DEFAULT false,
  trust_registered_owner    text,
  trust_related_parties     text,
  trust_registration_status text,
  trust_lease_clause        text,
  object_key                text NOT NULL,
  sha256                    text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size                 bigint NOT NULL CHECK (byte_size >= 0),
  content_type              text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  file_name                 text NOT NULL CHECK (btrim(file_name) <> ''),
  uploaded_by               text NOT NULL CHECK (uploaded_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  submitted_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, node_id, seq),
  FOREIGN KEY (org_id, node_id) REFERENCES org.ownership_nodes (org_id, id),
  -- key 以 org/<org_id>/ 開頭：組織前綴由資料庫保證（同 org.sign_task_files）
  CONSTRAINT ownership_submissions_key_has_org CHECK (starts_with(object_key, 'org/' || org_id || '/')),
  -- 信託：有信託登記時四項都有值，沒有時四項都是空
  CONSTRAINT ownership_submissions_trust_complete CHECK (
    CASE WHEN has_trust THEN
      btrim(coalesce(trust_registered_owner, '')) <> '' AND btrim(coalesce(trust_related_parties, '')) <> ''
      AND btrim(coalesce(trust_registration_status, '')) <> '' AND btrim(coalesce(trust_lease_clause, '')) <> ''
    ELSE
      trust_registered_owner IS NULL AND trust_related_parties IS NULL
      AND trust_registration_status IS NULL AND trust_lease_clause IS NULL
    END)
);
ALTER TABLE org.ownership_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.ownership_submissions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON org.ownership_submissions FROM PUBLIC, app_rw;

GRANT INSERT ON org.ownership_submissions TO app_rw;

GRANT SELECT (
  id, org_id, node_id, seq, claimed_owner_name, acquired_at, city_code, town_code, section_code, building_no, sub_no,
  has_trust, trust_registered_owner, trust_related_parties, trust_registration_status, trust_lease_clause,
  byte_size, content_type, file_name, uploaded_by, submitted_at
) ON org.ownership_submissions TO app_rw;

CREATE POLICY org_isolation ON org.ownership_submissions
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 只增不改：擋下 UPDATE、DELETE、TRUNCATE（沿用 org.forbid_consent_change 的做法）
CREATE FUNCTION org.forbid_ownership_submission_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '謄本送件只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION org.forbid_ownership_submission_change() FROM PUBLIC;

CREATE TRIGGER ownership_submissions_no_update_delete BEFORE UPDATE OR DELETE ON org.ownership_submissions
  FOR EACH ROW EXECUTE FUNCTION org.forbid_ownership_submission_change();

CREATE TRIGGER ownership_submissions_no_truncate BEFORE TRUNCATE ON org.ownership_submissions
  FOR EACH STATEMENT EXECUTE FUNCTION org.forbid_ownership_submission_change();

-- registry.ownership_decisions：判定紀錄
-- 平台內部的紀錄，登錄的一方讀不到。每次判定一列，只增不改。
-- outcome：verified、failed，或 held（兩項都相符，但別的組織對同一個鍵已有已驗證的節點，項目停在待處理）。
-- held 只存這裡，不存組織表，登錄的一方看不到任何差別（ADR-0028 決議 4）。
-- decided_by 來自交易脈絡的營運者，呼叫者不能傳入。
CREATE TABLE registry.ownership_decisions (
  id            text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  item_id       text NOT NULL,
  org_id        text NOT NULL,
  node_id       text NOT NULL,
  submission_id text NOT NULL,
  key_match     boolean NOT NULL,
  holder_match  boolean NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('verified', 'failed', 'held')),
  holder_masked text NOT NULL,
  reason        text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  decided_by    text NOT NULL,
  decided_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ownership_decisions_by_node ON registry.ownership_decisions (node_id, decided_at);

REVOKE ALL ON registry.ownership_decisions FROM PUBLIC, app_rw;

CREATE FUNCTION registry.forbid_ownership_decision_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '判定紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_ownership_decision_change() FROM PUBLIC;

CREATE TRIGGER ownership_decisions_no_update_delete BEFORE UPDATE OR DELETE ON registry.ownership_decisions
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_ownership_decision_change();

CREATE TRIGGER ownership_decisions_no_truncate BEFORE TRUNCATE ON registry.ownership_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_ownership_decision_change();

-- registry.verified_ownership_keys：已驗證節點的鍵
-- 讓判定函式不穿過組織 RLS 就能問「別的組織對這個鍵是否已有已驗證的節點」。
-- 判定函式在節點轉已驗證時寫入。節點失效時的刪除屬於之後的票（沒有失效的入口）。
-- 已驗證的鍵：多位共有人的並存標記
-- coexist_conflict_id 指向營運者的「並存」決定。規則 2 沒有個案，所以新增 coexist_roster_id，
-- 指向共有人共用的那一份所有權部。一列最多一種標記。沒有任何標記的列，同一個鍵只能有一列。
-- 同一個鍵不得有兩列，除非有並存標記。coexist_conflict_id 指出這一列因為哪一個「並存」的決定而與其他列共存，
-- coexist_roster_id 指出多位共有人共用哪一份所有權部。沒有標記的列，同一個鍵只能有一列。
-- 唯一索引擋同時寫入；觸發器補上索引表達不了的另一半：有標記的列必須指向鍵相同、決定為並存的個案或所有權部，
-- 而且沒有標記的列寫入時，同一個鍵不得已有別的列。
CREATE TABLE registry.verified_ownership_keys (
  node_id             text PRIMARY KEY,
  org_id              text NOT NULL,
  anchor_id           text NOT NULL,
  city_code           text NOT NULL,
  town_code           text NOT NULL,
  section_code        text NOT NULL,
  building_no         text NOT NULL,
  sub_no              text NOT NULL,
  verified_at         timestamptz NOT NULL DEFAULT now(),
  coexist_conflict_id text,
  coexist_roster_id   text,
  CONSTRAINT verified_ownership_keys_one_marker CHECK (coexist_conflict_id IS NULL OR coexist_roster_id IS NULL)
);

CREATE INDEX verified_ownership_keys_by_key
  ON registry.verified_ownership_keys (city_code, town_code, section_code, building_no, sub_no);

REVOKE ALL ON registry.verified_ownership_keys FROM PUBLIC, app_rw;

-- 讀取原檔
-- 誰能呼叫：app_rw。登錄的一方的組織成員（有 app.party_id、沒有 app.operator_id），或平台營運者
-- （app.operator_id 是平台組織的成員，app.org_id 是目標組織）。org.ownership_submissions 的 RLS 在函式內仍然生效，
-- 所以只讀得到 app.org_id 那個組織的送件。別的組織的送件與不存在的送件，結果都是 0 列、沒有稽核事件。
-- 回傳：物件 key、SHA-256、檔案類型與檔名。app_rw 不能直接讀這兩個欄位，這個函式是唯一入口。
-- 同交易寫稽核事件 vault.read（鏈是 app.org_id 的組織，行為者從脈絡取：營運者或組織成員）。先有紀錄才拿得到 key。
-- payload 只放節點 ID 與讀取者種類。
CREATE FUNCTION org.read_ownership_file(p_submission_id text)
RETURNS TABLE (submission_id text, object_key text, sha256 text, content_type text, file_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = org, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
  v_op  text := nullif(current_setting('app.operator_id', true), '');
  v_sub org.ownership_submissions;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.read_ownership_file 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF nullif(current_setting('app.party_id', true), '') IS NULL THEN
    RAISE EXCEPTION 'org.read_ownership_file 必須由組織成員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT s.* INTO v_sub FROM org.ownership_submissions s WHERE s.id = p_submission_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'ownership_submission', v_sub.id,
                       jsonb_build_object('node_id', v_sub.node_id, 'reader', CASE WHEN v_op IS NOT NULL THEN 'operator' ELSE 'member' END));
  RETURN QUERY SELECT v_sub.id, v_sub.object_key, v_sub.sha256, v_sub.content_type, v_sub.file_name;
END
$$;
REVOKE ALL ON FUNCTION org.read_ownership_file(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_ownership_file(text) TO app_rw;

-- ============================================================================
-- 登錄是申請，核對通過物件才成立（MIL-221 資料段第一部分，spec MIL-220，ADR-0031）。
--
-- 背景：使用者 2026-11-11 的定案。登錄只是一份「登錄申請」，不佔建號。平台核對通過，物件才成立、才持有建號。
-- 例子：陳先生先填了王先生的建號但沒交謄本。王先生之後登錄同一個建號並交謄本，核對通過，物件成立在王先生名下。
-- 陳先生擋不住他，兩人看到的畫面也沒有任何差別。
--
-- 安全重點（ADR-0028 決議 1：任何呼叫者都不得從回應分辨別的組織是否登錄過同一個建號）：
--   1. 登錄、修改建號、上傳謄本、收回的回應，只取決於呼叫者自己組織的資料。這些函式沒有任何跨組織的讀取。
--      未成立的錨點把主張的建號存在自己的欄位，不同組織的申請能有相同的建號，所以登錄當下沒有可比對的對象。
--   2. 誰能讓物件成立：只有 decide_ownership_check（營運者判定通過且沒有衝突）。
--      decide_ownership_conflict 的兩種成立決定讓後來的一方併入先前已成立的物件，不另建已成立的錨點。
--      資料庫再加一道觸發器：established_at 由空變有值時，必須是平台營運者的脈絡。
--   3. 已成立的物件不得刪除，只能封存。資料庫用觸發器擋，TypeScript 的 removeProperty 也不送出刪除。
--
--
-- 這一節建立與換掉的函式，例外訊息與註解一律稱「物件」。

CREATE UNIQUE INDEX anchors_key_unique
  ON registry.anchors (city_code, town_code, section_code, building_no, sub_no)
  WHERE established_at IS NOT NULL AND status IN ('pending_verification', 'keyed');

-- 申請的鍵可以重複，所以另有一個一般索引：補建號函式找「自己組織已有這個鍵的物件」時用
CREATE INDEX anchors_by_key ON registry.anchors (city_code, town_code, section_code, building_no, sub_no)
  WHERE city_code IS NOT NULL;

-- 內部函式：是否已成立
-- 沿 merged_into_id 走到存續的錨點，回傳存續錨點有沒有成立時間。後來的一方併入先前的物件之後，
-- 它的錨點自己沒有成立時間，由存續的錨點代表。
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表。
CREATE FUNCTION registry.anchor_established(p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, merged_into_id, established_at, depth) AS (
    SELECT a.id, a.merged_into_id, a.established_at, 0 FROM registry.anchors a WHERE a.id = p_anchor_id
    UNION ALL
    SELECT n.id, n.merged_into_id, n.established_at, c.depth + 1
      FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  )
  SELECT coalesce((SELECT ch.established_at IS NOT NULL FROM chain ch ORDER BY ch.depth DESC LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION registry.anchor_established(text) FROM PUBLIC;

-- 內部函式：這個組織能不能在這個物件上往下建
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合兩項：
--   a. 物件已成立：沿合併鏈走到存續的錨點，成立時間有值（registry.anchor_established）。
--   b. p_org 自己在 p_anchor_id 的所有權節點是已核對（verified）。
--   物件還沒成立、自己的節點還在核對、核對沒通過、被個案擋住、節點已失效、別人成立的物件，都回 false，而且看不出是哪一種。
-- 為什麼：判定用「自己的節點」，不用「物件在平台上已成立」，否則屋主 B 能拿別人成立的物件通過閘（ADR-0028 決議 1）。
--   封存是單一物件列的狀態，不在這裡。submittable_unit_ids 在函式外多一個封存條件。
-- p_org 必須是呼叫者自己的組織。org.ownership_nodes 的 RLS 只讓 app.org_id 看到自己的列，傳別的組織得到 false。
-- org_established_on：自己的節點已核對，而且物件已成立。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 為什麼：資料段一把申請放進這個函式，submittable_unit_ids 因此多列了業者的單位。它的語意是「屋主能送出申請的單位」，只認自己的節點。
CREATE FUNCTION registry.org_established_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND EXISTS (
       SELECT 1 FROM org.ownership_nodes n
        WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'verified')
$$;
REVOKE ALL ON FUNCTION registry.org_established_on(text, text) FROM PUBLIC;

-- 內部函式：這個組織對這個物件是不是「所有權已變更」
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合三項：物件已成立、p_org 在這個錨點有已失效（lapsed）的節點、而且沒有未失效的節點。
--   與 TypeScript 的 propertyStage 等於 ownership_changed 逐項相同。
--   已成立但自己的節點還在核對（例如被個案擋住的後來一方）是登錄申請，不是所有權已變更，所以回 false。
--   重新送件之後有了新的節點，也回 false。
-- 為什麼：所有權已變更的一方對物件唯讀（MIL-222 決定 5），而登錄申請的內容維持能修改。兩者要分得開。
CREATE FUNCTION registry.org_ownership_changed_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'lapsed')
     AND NOT EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status <> 'lapsed')
$$;
REVOKE ALL ON FUNCTION registry.org_ownership_changed_on(text, text) FROM PUBLIC;

-- 觸發器
-- 成立時間的守門。誰能讓物件成立：只有平台營運者的脈絡（decide_ownership_check 已檢查一次，這裡是第二道）。
--   新增的列不得有成立時間。成立時間一旦有值，不得清空或修改。已成立的物件的鍵不得改，除非是平台營運者
--   （修正建號經審核台核准時，由營運者的函式改，MIL-219）。
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.guard_anchor_established() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.established_at IS NOT NULL THEN
      RAISE EXCEPTION '新增的物件不得有成立時間' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.established_at IS NULL AND NEW.established_at IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF OLD.established_at IS NOT NULL AND NEW.established_at IS DISTINCT FROM OLD.established_at THEN
    RAISE EXCEPTION '已成立的物件不得修改成立時間' USING ERRCODE = '55000';
  END IF;

  IF OLD.established_at IS NOT NULL AND NEW.established_at IS NOT NULL
     AND (NEW.city_code IS DISTINCT FROM OLD.city_code OR NEW.town_code IS DISTINCT FROM OLD.town_code
          OR NEW.section_code IS DISTINCT FROM OLD.section_code OR NEW.building_no IS DISTINCT FROM OLD.building_no
          OR NEW.sub_no IS DISTINCT FROM OLD.sub_no) THEN
    PERFORM registry.assert_platform_operator();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_anchor_established() FROM PUBLIC;

CREATE TRIGGER anchors_established_guard BEFORE INSERT OR UPDATE ON registry.anchors
  FOR EACH ROW EXECUTE FUNCTION registry.guard_anchor_established();

-- 已成立的物件不得刪除，只能封存。物件列的所屬錨點（沿合併鏈）已成立時，DELETE 失敗。
-- 收回申請（withdraw_registration）只刪未成立的申請，不受影響。
-- 誰能呼叫：只有觸發器。定義者函式：app_rw 沒有 registry 的權限，要經它才讀得到錨點。
CREATE FUNCTION registry.guard_established_property_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_anchor text;
BEGIN
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = OLD.rental_unit_id;
  IF v_anchor IS NOT NULL AND registry.anchor_established(v_anchor) THEN
    RAISE EXCEPTION '已成立的物件不得刪除，只能封存' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_established_property_delete() FROM PUBLIC;

CREATE TRIGGER properties_established_no_delete BEFORE DELETE ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_established_property_delete();

-- 送出謄本
-- 誰能呼叫：app_rw，在組織脈絡內，而且有 app.party_id（上傳者）。營運者脈絡不能呼叫。
-- 呼叫者組織必須有物件指向 p_anchor_id：別的組織的物件與不存在的物件，錯誤完全相同（P0002）。
-- 做什麼：建立節點（沒有未失效的節點時）或讓驗證失敗的節點回到待驗證，寫入送件，排一張審核台項目。
-- 回傳一列 (outcome, node_id, submission_id, status)：
--   submitted        送出成功。
--   already_pending  這個物件已有待核對的送件，什麼都沒寫。
--   already_verified 這個物件已通過核對，什麼都沒寫。
-- 回傳值只有呼叫者自己組織的 ID 與狀態，不含別的組織的任何資料。鍵有沒有與別的組織重複，這裡看不出來。
-- 同意個資告知由應用程式檢查（recordConsent 的紀錄在 TypeScript 側）。
-- 唯一的改動：送件當下的鍵直接讀錨點自己的五欄，不再呼叫 effective_anchor_key
-- （未成立的錨點把主張的鍵存在自己的欄位，沒有宣稱鍵的分支）。
-- 回傳值只有呼叫者自己組織的 ID 與狀態。
CREATE FUNCTION registry.submit_ownership_transcript(
  p_anchor_id     text,
  p_node_id       text,
  p_submission_id text,
  p_item_id       text,
  p_claimed_owner text,
  p_acquired_at   timestamptz,
  p_has_trust     boolean,
  p_trust_owner   text,
  p_trust_parties text,
  p_trust_status  text,
  p_trust_clause  text,
  p_object_key    text,
  p_sha256        text,
  p_byte_size     bigint,
  p_content_type  text,
  p_file_name     text
)
RETURNS TABLE (outcome text, node_id text, submission_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_astatus text;
  v_key     record;
  v_node    org.ownership_nodes;
  v_seq     integer;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.submit_ownership_transcript 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_node_id IS NULL OR p_submission_id IS NULL OR p_item_id IS NULL THEN
    RAISE EXCEPTION '節點、送件與審核單號必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 鎖住物件，同時確認呼叫者組織有物件指向它（org.properties 的 RLS 在這裡仍然生效）。同一個物件的送件在這裡排隊
  SELECT a.status INTO v_astatus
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
  IF v_astatus NOT IN ('pending_verification', 'keyed') THEN
    RAISE EXCEPTION '物件目前不能送出謄本' USING ERRCODE = '55000';
  END IF;

  SELECT a.city_code, a.town_code, a.section_code, a.building_no, a.sub_no INTO v_key
    FROM registry.anchors a WHERE a.id = p_anchor_id;
  IF v_key.building_no IS NULL THEN
    RAISE EXCEPTION '物件還沒有建號，請先填建號' USING ERRCODE = '22023';
  END IF;
  IF btrim(coalesce(p_claimed_owner, '')) = '' OR p_acquired_at IS NULL OR p_acquired_at > now() THEN
    RAISE EXCEPTION '所有權人不得為空，取得時間不得晚於現在' USING ERRCODE = '22023';
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status <> 'lapsed' FOR UPDATE;
  IF FOUND THEN
    IF v_node.status = 'pending_verification' THEN
      RETURN QUERY SELECT 'already_pending'::text, v_node.id, NULL::text, v_node.status;
      RETURN;
    ELSIF v_node.status = 'verified' THEN
      RETURN QUERY SELECT 'already_verified'::text, v_node.id, NULL::text, v_node.status;
      RETURN;
    END IF;
  ELSE
    INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES (p_node_id, v_org, p_anchor_id);
    v_node.id := p_node_id;
  END IF;

  SELECT coalesce(max(s.seq), 0) + 1 INTO v_seq FROM org.ownership_submissions s WHERE s.node_id = v_node.id;
  INSERT INTO org.ownership_submissions (
    id, org_id, node_id, seq, claimed_owner_name, acquired_at,
    city_code, town_code, section_code, building_no, sub_no,
    has_trust, trust_registered_owner, trust_related_parties, trust_registration_status, trust_lease_clause,
    object_key, sha256, byte_size, content_type, file_name, uploaded_by
  ) VALUES (
    p_submission_id, v_org, v_node.id, v_seq, btrim(p_claimed_owner), p_acquired_at,
    v_key.city_code, v_key.town_code, v_key.section_code, v_key.building_no, v_key.sub_no,
    coalesce(p_has_trust, false),
    CASE WHEN p_has_trust THEN btrim(p_trust_owner) END, CASE WHEN p_has_trust THEN btrim(p_trust_parties) END,
    CASE WHEN p_has_trust THEN btrim(p_trust_status) END, CASE WHEN p_has_trust THEN btrim(p_trust_clause) END,
    p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, v_party);

  -- 補件：驗證失敗的節點回到待驗證，上一次的結果清掉
  UPDATE org.ownership_nodes n
     SET status = 'pending_verification', current_submission_id = p_submission_id,
         key_match = NULL, holder_match = NULL, holder_masked = NULL, checked_at = NULL,
         updated_at = now(), status_changed_at = CASE WHEN n.status <> 'pending_verification' THEN now() ELSE n.status_changed_at END
   WHERE n.id = v_node.id;

  -- 同一個節點先前待處理的項目被這一張取代（正常情況不存在，因為補件前節點已判定）
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolution = 'superseded'
   WHERE r.type = 'leasing_authority' AND r.subject_id = v_node.id AND r.status = 'open';
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (
    p_item_id, 'leasing_authority', 'ownership_node', v_node.id,
    jsonb_build_object(
      'claimant_org_id', v_org,
      'submission_id', p_submission_id,
      'claimed_key', jsonb_build_object(
        'city_code', v_key.city_code, 'town_code', v_key.town_code, 'section_code', v_key.section_code,
        'building_no', v_key.building_no, 'sub_no', v_key.sub_no)));

  RETURN QUERY SELECT 'submitted'::text, v_node.id, p_submission_id, 'pending_verification'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.submit_ownership_transcript(text, text, text, text, text, timestamp with time zone, boolean, text, text, text, text, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submit_ownership_transcript(text, text, text, text, text, timestamp with time zone, boolean, text, text, text, text, text, text, bigint, text, text) TO app_rw;

SET LOCAL ROLE audit_owner;

-- 平台鏈的寫入口多收一個固定動作 ownership.conflict.withdraw。
-- 誰能呼叫：只有 app_owner，行為者是營運者或 system，物件是衝突個案。
-- 同一段順便刪除撞號的平台鏈寫入口：登錄不再比對，沒有呼叫者。動作字串 property.anchor_collision 留在稽核動作清單，
--   因為已寫入的事件刪不掉，鏈驗證要認得它。
CREATE FUNCTION audit.append_platform_ownership_conflict(p_action text, p_operator text, p_conflict_id text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  IF p_action NOT IN ('ownership.conflict.open', 'ownership.conflict.contact', 'ownership.conflict.decide', 'ownership.conflict.withdraw') THEN
    RAISE EXCEPTION '不支援的平台事件：%', p_action;
  END IF;
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.kind = 'platform';
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法寫入平台鏈';
  END IF;
  PERFORM audit.write_event(
    v_platform, CASE WHEN p_operator IS NULL THEN 'system' ELSE 'operator' END, p_operator,
    p_action, 'ownership_conflict', p_conflict_id, coalesce(p_payload, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION audit.append_platform_ownership_conflict(text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.append_platform_ownership_conflict(text, text, text, jsonb) TO app_owner;
