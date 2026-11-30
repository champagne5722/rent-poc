-- 已成立物件的修正建號：平台營運者核准或駁回（MIL-219 資料段，ADR-0031，spec MIL-220）。
-- 由 runner 以 app_owner 執行。編號 0127：0126 是 MIL-258 的在途分支。
-- 這是安全相關的修改：它在營運者的脈絡內改已成立物件的建號（物件的唯一鍵）。主控要讀函式本體。
--
-- 背景：已核對的物件送出「修正建號」之後，資料庫排一張 anchor_rekey 審核項目（assign_anchor_key，0079、0088、0108），
--   但沒有人能決定，項目永遠開著。使用者 2026-11-29 定案：修正建號要補傳新謄本，營運者核對新謄本才生效。
--   不寫是誰申請的，不通知其他人。
--
-- 做法（骨幹是既有的「核對」節點，審核項目沿用 registry.review_items）：
--   1. registry.attach_rekey_transcript：申請人為開著的 anchor_rekey 項目補傳新謄本。檔案資訊存在項目的 payload，
--      不進 org.ownership_submissions，所以節點的「最新送件」與所有「取最後一次送件的鍵來鎖」的函式都不受影響。
--   2. registry.anchor_rekey_detail、registry.read_rekey_transcript：營運者讀項目的內容與新謄本原檔（讀檔寫 vault.read 事件）。
--   3. registry.decide_anchor_rekey：營運者核准或駁回。只有這個函式能改已成立物件的建號。
--   4. registry.anchor_rekey_state：申請人讀自己組織最新一筆修正建號的結果與駁回原因。
--   5. registry.anchor_rekey_blocker：內部函式，核准前的檢查。預覽與決定共用，只有其他函式能呼叫。
--
-- 不新增規則（ADR-0031 與 spec 的四條規則照舊）：新建號與別的已成立物件相同時，不得讓兩筆物件同時成立。
--   這個函式不開個案：核准被擋下（blocked，key_in_use），項目維持開啟，營運者只能駁回。
--   申請人想用這個建號時，改走登錄申請，那條路由四條規則處理（個案或加入為共有人）。
--
-- 核准的前提（任一項不成立回 blocked，項目不動，營運者只能駁回）：
--   no_transcript      申請人還沒補傳新謄本。
--   merged_anchor      這個錨點已併入別人的錨點（加入的共有人）。改存續錨點的鍵會影響其他共有人。
--   not_established    錨點不是已成立的物件。
--   node_not_verified  申請組織在這個物件沒有已核對的節點（例如所有權已變更失效）。
--   has_co_owner       有別的節點併入這個錨點，或這個鍵的已驗證列有並存標記。
--   roster_co_owned    最新所有權部有多於一列。新謄本的共有人名單無法在這裡更新。
--   conflict_open      有開啟中的衝突個案，這個物件是先前的一方。
--   in_use             有進行中的簽署（待簽署的合約）或有效的委託管理申請（依讀取時的狀態，已過期的不算）。已簽完的合約不改。
--   section_invalid    新建號的段不存在或已註銷。
--   key_in_use         別的已成立物件或別的已驗證節點已持有新建號。只有營運者讀得到這個原因。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 申請人（修正建號、補傳謄本、讀結果）的函式都不讀別的組織的任何東西。新建號有沒有人用，申請人從回應看不出來：
--      assign_anchor_key 不查，attach 不查，state 只回自己組織的項目。
--   2. 只有決定函式讀別的組織的鍵（verified_ownership_keys 與已成立的錨點），結果只回給營運者。
--      申請人看到的只有「已核准」或「已駁回加營運者寫的原因」。原因是營運者寫的文字：函式擋下證號與過長的文字，
--      但營運者不得在原因寫別人的資料。畫面段必須在輸入框旁提醒。
--   3. 決定寫的稽核事件在申請組織的鏈（行為者是營運者），payload 只放項目 ID、錨點 ID 與申請組織自己的建號。
--
-- 取鎖的順序（與 assign_anchor_key、decide_ownership_check 相容）：新建號與舊建號的鍵鎖（字串排序）、錨點列、項目列。
--   assign_anchor_key 先鎖錨點再更新項目，所以這裡不可先鎖項目。鍵鎖必須先於錨點：
--   decide_ownership_check 等函式先取鍵鎖再動錨點。這裡不寫平台鏈，所以不取平台鏈的鎖。
--   attach_rekey_transcript 只鎖項目列。
--
-- 這份檔建立的函式，例外訊息與註解一律稱「物件」。

-- 審核項目結案的原因不需要新增：核准用 match，駁回用 mismatch，申請被新申請取代用 superseded（0088）。

-- 2. registry.anchor_rekey_blocker（內部）--------------------------------------------------------------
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

-- 3. registry.attach_rekey_transcript：申請人補傳新謄本 ---------------------------------------------------
-- 誰能呼叫：app_rw，在組織成員脈絡內（有 app.party_id，沒有 app.operator_id）。呼叫者組織必須有物件指向 p_anchor_id：
--   別的組織的物件與不存在的物件，錯誤完全相同（P0002，與 assign_anchor_key 相同）。
-- 做什麼：把檔案資訊記在呼叫者組織自己開著的 anchor_rekey 項目的 payload.transcript。已有檔案時換成新的（舊檔留在檔案儲存，清理另排）。
--   不讀別的組織的任何東西，也不檢查新建號有沒有人用。
-- 回傳一列 (outcome, transcript_id)：
--   attached          成功。
--   no_open_request   這個物件沒有開著的修正建號項目（沒送出修正，或已被決定）。
--   not_verified      呼叫者組織在這個物件沒有已核對的節點。
-- 為什麼檔案資訊放 payload：org.ownership_submissions 的最後一筆送件被多個函式當成「這個節點的鍵」來取鎖。
--   新建號的謄本放進去，核准之前鎖會鎖到沒人持有的鍵，核准之後又與錨點的鍵不同。
CREATE FUNCTION registry.attach_rekey_transcript(
  p_anchor_id     text,
  p_transcript_id text,
  p_object_key    text,
  p_sha256        text,
  p_byte_size     bigint,
  p_content_type  text,
  p_file_name     text
)
RETURNS TABLE (outcome text, transcript_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_item  registry.review_items;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.attach_rekey_transcript 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_transcript_id IS NULL OR p_transcript_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_byte_size IS NULL OR p_byte_size < 1
     OR p_content_type IS NULL OR p_content_type NOT IN ('application/pdf', 'image/png', 'image/jpeg')
     OR p_file_name IS NULL OR btrim(p_file_name) = '' OR char_length(p_file_name) > 200
     OR p_object_key IS NULL OR NOT starts_with(p_object_key, 'org/' || v_org || '/rekey-transcripts/') THEN
    RAISE EXCEPTION '謄本檔案的資訊有誤' USING ERRCODE = '22023';
  END IF;

  -- 呼叫者組織必須有物件指向這個錨點（org.properties 的 RLS 在這裡仍然生效）。不鎖錨點：這個函式不讀也不改錨點
  IF NOT EXISTS (
    SELECT 1 FROM registry.anchors a
     WHERE a.id = p_anchor_id
       AND EXISTS (
         SELECT 1 FROM registry.rental_units u
           JOIN org.properties p ON p.rental_unit_id = u.id
          WHERE u.anchor_id = a.id)
  ) THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;

  -- 先鎖項目列。決定函式在鎖錨點之後才鎖項目，這裡沒有鎖錨點，所以不會互相等待
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.status = 'open' AND r.payload ->> 'claimant_org_id' = v_org
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_open_request'::text, NULL::text;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'verified') THEN
    RETURN QUERY SELECT 'not_verified'::text, NULL::text;
    RETURN;
  END IF;

  UPDATE registry.review_items r
     SET payload = r.payload
       || jsonb_build_object(
            'transcript_id', p_transcript_id,
            'transcript', jsonb_build_object(
              'id', p_transcript_id, 'object_key', p_object_key, 'sha256', p_sha256, 'byte_size', p_byte_size,
              'content_type', p_content_type, 'file_name', btrim(p_file_name), 'uploaded_by', v_party, 'uploaded_at', now()))
   WHERE r.id = v_item.id;
  RETURN QUERY SELECT 'attached'::text, p_transcript_id;
END
$$;
REVOKE ALL ON FUNCTION registry.attach_rekey_transcript(text, text, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.attach_rekey_transcript(text, text, text, text, bigint, text, text) TO app_rw;

-- 4. registry.anchor_rekey_state：申請人讀自己組織最新一筆修正建號 ---------------------------------------------
-- 誰能呼叫：app_rw，在組織成員脈絡內。呼叫者組織必須有物件指向 p_anchor_id，否則 P0002（與物件不存在相同）。
-- 回傳一列（一定有一列）：
--   state            none（沒送過）、pending（等營運者決定）、approved、rejected。被新申請取代的舊項目不算，視為 none。
--   claimed_key      申請的新建號（city_code、town_code、section_code、building_no、sub_no）。none 時是 NULL。
--   has_transcript   pending 時：新謄本補傳了沒有。其他狀態沿用項目的紀錄。
--   transcript_file_name  補傳的檔名，沒有是 NULL。
--   reject_reason    rejected 時營運者寫的原因，其他是 NULL。
--   decided_at       approved 或 rejected 的時間，其他是 NULL。
-- 只讀呼叫者自己組織的項目（payload.claimant_org_id）。別的組織的修正建號與建號有沒有人用，這裡讀不到也看不出來。
CREATE FUNCTION registry.anchor_rekey_state(p_anchor_id text)
RETURNS TABLE (state text, claimed_key jsonb, has_transcript boolean, transcript_file_name text, reject_reason text, decided_at timestamptz)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := nullif(current_setting('app.org_id', true), '');
  v_item registry.review_items;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.party_id', true), '') IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.anchor_rekey_state 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.anchors a
     WHERE a.id = p_anchor_id
       AND EXISTS (
         SELECT 1 FROM registry.rental_units u
           JOIN org.properties p ON p.rental_unit_id = u.id
          WHERE u.anchor_id = a.id)
  ) THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.payload ->> 'claimant_org_id' = v_org
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND OR (v_item.status = 'resolved' AND v_item.resolution NOT IN ('match', 'mismatch')) THEN
    RETURN QUERY SELECT 'none'::text, NULL::jsonb, false, NULL::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    CASE WHEN v_item.status = 'open' THEN 'pending' WHEN v_item.resolution = 'match' THEN 'approved' ELSE 'rejected' END,
    v_item.payload -> 'claimed_key',
    v_item.payload -> 'transcript' IS NOT NULL,
    v_item.payload #>> '{transcript,file_name}',
    CASE WHEN v_item.resolution = 'mismatch' THEN v_item.payload ->> 'reject_reason' END,
    v_item.resolved_at;
END
$$;
REVOKE ALL ON FUNCTION registry.anchor_rekey_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.anchor_rekey_state(text) TO app_rw;

-- 5. registry.anchor_rekey_detail：營運者讀項目的內容 -------------------------------------------------------
-- 誰能呼叫：app_rw，在申請組織的 operator 脈絡內（app.operator_id 是平台組織的成員，app.org_id 是申請組織）。其他被拒（42501）。
-- 回傳 jsonb：項目不存在或不是這個組織的回 NULL。否則：
--   item_id、status、resolution、created_at、resolved_at、anchor_id、
--   current_key（物件現在的建號）、claimed_key（申請的新建號）、
--   holder_masked（申請組織已核對的遮罩登記名義人，核對新謄本的登記名義人時對照用）、
--   has_transcript、transcript_file_name、reject_reason（已駁回時）、
--   blocker（現在核准會被擋下的原因，可以核准是 NULL；已結案的項目是 NULL）。
-- blocker 是預覽，沒有取鎖。核准時函式在鎖內再算一次，以那一次為準。
-- 不回檔案的 key 與 SHA-256、別的組織的任何資料。blocker 是 key_in_use 時，只代表「別的已成立物件持有」，不指出是誰。
CREATE FUNCTION registry.anchor_rekey_detail(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_item   registry.review_items;
  v_anchor registry.anchors;
  v_holder text;
BEGIN
  PERFORM registry.assert_platform_operator();
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
    RAISE EXCEPTION 'registry.anchor_rekey_detail 必須在申請組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT a.* INTO v_anchor FROM registry.anchors a WHERE a.id = v_item.subject_id;
  SELECT n.holder_masked INTO v_holder FROM org.ownership_nodes n WHERE n.anchor_id = v_item.subject_id AND n.status = 'verified';
  RETURN jsonb_build_object(
    'item_id', v_item.id, 'status', v_item.status, 'resolution', v_item.resolution,
    'created_at', v_item.created_at, 'resolved_at', v_item.resolved_at,
    'anchor_id', v_item.subject_id,
    'current_key', jsonb_build_object(
      'city_code', v_anchor.city_code, 'town_code', v_anchor.town_code, 'section_code', v_anchor.section_code,
      'building_no', v_anchor.building_no, 'sub_no', v_anchor.sub_no),
    'claimed_key', v_item.payload -> 'claimed_key',
    'holder_masked', v_holder,
    'has_transcript', v_item.payload -> 'transcript' IS NOT NULL,
    'transcript_file_name', v_item.payload #>> '{transcript,file_name}',
    'reject_reason', CASE WHEN v_item.resolution = 'mismatch' THEN v_item.payload ->> 'reject_reason' END,
    'blocker', CASE WHEN v_item.status = 'open' THEN registry.anchor_rekey_blocker(v_item.id) END);
END
$$;
REVOKE ALL ON FUNCTION registry.anchor_rekey_detail(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.anchor_rekey_detail(text) TO app_rw;

-- 6. registry.read_rekey_transcript：營運者讀新謄本原檔 -----------------------------------------------------
-- 誰能呼叫：app_rw，在申請組織的 operator 脈絡內。其他被拒（42501）。
-- 回傳 (object_key, sha256, content_type, file_name)。項目不存在、不是這個組織的、還沒補傳謄本回 0 列，而且不寫事件。
-- 同交易寫稽核事件 vault.read（鏈是申請組織，行為者是營運者）。先有紀錄才拿得到 key。payload 只放項目 ID。
CREATE FUNCTION registry.read_rekey_transcript(p_item_id text)
RETURNS TABLE (object_key text, sha256 text, content_type text, file_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := nullif(current_setting('app.org_id', true), '');
  v_item registry.review_items;
BEGIN
  PERFORM registry.assert_platform_operator();
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
    RAISE EXCEPTION 'registry.read_rekey_transcript 必須在申請組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org AND r.payload -> 'transcript' IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'anchor_rekey_item', v_item.id, jsonb_build_object('reader', 'operator'));
  RETURN QUERY SELECT
    v_item.payload #>> '{transcript,object_key}', v_item.payload #>> '{transcript,sha256}',
    v_item.payload #>> '{transcript,content_type}', v_item.payload #>> '{transcript,file_name}';
END
$$;
REVOKE ALL ON FUNCTION registry.read_rekey_transcript(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.read_rekey_transcript(text) TO app_rw;

-- 7. registry.decide_anchor_rekey：營運者核准或駁回 -------------------------------------------------------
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
--   1. 錨點的五欄建號改成新建號。錨點的守門觸發器（0088）要求平台營運者的脈絡，這裡就是。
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
