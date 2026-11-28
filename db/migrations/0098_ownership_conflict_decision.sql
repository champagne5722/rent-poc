-- 矛盾個案的三種決定落地，並統一取鎖的順序（MIL-225 資料段三，spec MIL-220 規則 4，ADR-0025、ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。編號 0098：0097 是 MIL-237 資料段的，同時在途。
--
-- 王先生已成立。陳先生送登錄申請，謄本上他主張的列與王先生的是同一列，或兩份謄本的內容互相矛盾。系統開了個案。
-- 營運者聯絡雙方後做決定：後來的成立（later_prevails）、後來的不成立（later_rejected）、加入為共有人（coexist）。
--
-- 前半（本段）：
--   1. 個案多一個欄位 open_reason，記為什麼開（六種情況，沿用 classify_ownership_outcome 開個案的六個出口）。舊個案是 NULL。
--   2. classify_ownership_outcome 多回 conflict_reason。open_ownership_conflict 多收 p_open_reason。
--   3. 取鎖的順序：同一個交易同時取平台鏈與鍵的鎖時，必須先取平台鏈（audit.lock_platform_chain），再取鍵。
--      0096 之前有三條路徑是反的：decide_ownership_conflict（0088）、decide_ownership_check 沒有確認的競態開個案（0096）、
--      withdraw_registration（0090）。這一段改後兩條，decide_ownership_conflict 在後半重寫。
-- 後半（同一個檔的後面）：decide_ownership_conflict 重寫、決定的預覽、個案詳情加欄位。
--
-- 取鎖順序的完整清單（改完之後，同時取平台鏈與鍵的函式都是「平台鏈，再鍵」）：
--   precheck_ownership_conflict       進入時寫平台鏈的存取事件，函式開頭再鎖一次（已持有），再取鍵。
--   preview_ownership_outcome         進入時寫平台鏈的存取事件，classify 內取鍵。
--   preview_ownership_conflict        進入時寫平台鏈的存取事件，再取鍵。
--   decide_ownership_check            兩項都相符時，在 review_items 之前先鎖平台鏈，再取鍵。（改，0096 只有帶確認的路徑先鎖）
--   decide_ownership_conflict         進入後先鎖平台鏈，再鎖個案列、鍵。（改，0088 最後才鎖）
--   withdraw_registration             物件列之後、錨點與節點之前先鎖平台鏈，再取鍵。（改，0090 只在有開啟個案時最後才鎖）
--   classify_ownership_outcome        只取鍵。呼叫者必須已先鎖平台鏈。
--   open_ownership_conflict           只寫平台鏈。呼叫者已持有。
-- 平台鏈之後才取的其他組織的鏈：一律依節點 ID 排序，逐一切換 app.org_id，用完還原。
-- 進入脈絡的鏈（withTx 寫的 operator.access）在函式之前就已經取得，這一段不改它。見 MIL-225 留言的已知限制。

-- 1. 個案：為什麼開 -------------------------------------------------------------------------------------
-- 值（與 classify_ownership_outcome 的六個出口一一對應）：
--   no_roster                 營運者沒帶所有權部。
--   survivor_unclear          先前一方的存續錨點不是剛好一個，或還沒成立。
--   survivor_without_roster   存續錨點沒有所有權部。
--   draft_not_newer           內容不同，而且新謄本的列印日期不比既有的新。
--   change_ambiguous          內容不同，新謄本比較新，但規則 3 的列對應無法分辨。
--   row_contested             內容相同，但申請人的列對不到唯一一列，或那一列已有活的對應，或申請人的組織已有活的對應。
-- 為什麼記：原因是開個案當下的事實，不會隨資料變。舊個案是 NULL（審核台顯示「未記錄」），決定時照資料段一之前的行為。
ALTER TABLE registry.ownership_conflicts
  ADD COLUMN open_reason text CHECK (open_reason IS NULL OR open_reason IN
    ('no_roster', 'survivor_unclear', 'survivor_without_roster', 'draft_not_newer', 'change_ambiguous', 'row_contested'));

-- 守門觸發器（改寫 0085）：與 0085 逐行相同，多擋一項：開啟原因不得修改。
CREATE OR REPLACE FUNCTION registry.guard_ownership_conflict() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION '衝突個案不得刪除';
  END IF;
  IF OLD.status = 'decided' THEN
    RAISE EXCEPTION '已決定的衝突個案不得修改';
  END IF;
  IF NEW.id <> OLD.id OR NEW.item_id <> OLD.item_id OR NEW.later_org_id <> OLD.later_org_id OR NEW.later_node_id <> OLD.later_node_id
     OR NEW.earlier_org_id <> OLD.earlier_org_id OR NEW.earlier_node_id <> OLD.earlier_node_id
     OR NEW.building_no <> OLD.building_no OR NEW.sub_no <> OLD.sub_no OR NEW.created_at <> OLD.created_at
     OR NEW.open_reason IS DISTINCT FROM OLD.open_reason THEN
    RAISE EXCEPTION '衝突個案的識別與事實欄位不得修改';
  END IF;
  RETURN NEW;
END
$$;

-- 2. 結果判定（改簽名，改寫 0096）----------------------------------------------------------------------------
-- 回傳多一個欄位 conflict_reason：結果是 conflict 時，是上面六種之一，其他結果是 NULL。
-- 多一個欄位所以先 DROP 再重建並重新授權。判斷順序與 0096 逐行相同，只在每個出口記下原因。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表，不寫任何表。
-- 鎖：函式自己取同一個鍵的建議鎖。呼叫者必須已先鎖平台鏈（audit.lock_platform_chain）。
DROP FUNCTION registry.classify_ownership_outcome(text, text, text, text, text, text, jsonb);
CREATE FUNCTION registry.classify_ownership_outcome(
  p_org_id   text,
  p_city     text,
  p_town     text,
  p_section  text,
  p_building text,
  p_sub      text,
  p_roster   jsonb
) RETURNS TABLE (outcome text, earlier_node_id text, survivor_anchor_id text, matched_roster_id text, matched_row_no integer, conflict_reason text)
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
  v_reason    text;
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
    RETURN QUERY SELECT 'establish'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  <<decide>>
  BEGIN
    IF p_roster IS NULL THEN
      v_reason := 'no_roster';
      EXIT decide;
    END IF;
    SELECT array_agg(DISTINCT registry.anchor_survivor(v.anchor_id)) INTO v_survivors
      FROM registry.verified_ownership_keys v
     WHERE v.org_id <> p_org_id
       AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section
       AND v.building_no = p_building AND v.sub_no = p_sub;
    IF coalesce(array_length(v_survivors, 1), 0) <> 1 THEN
      v_reason := 'survivor_unclear';
      EXIT decide;
    END IF;
    v_survivor := v_survivors[1];
    IF NOT registry.anchor_established(v_survivor) THEN
      v_reason := 'survivor_unclear';
      EXIT decide;
    END IF;

    SELECT r.* INTO v_r
      FROM registry.ownership_rosters r
     WHERE r.anchor_id = v_survivor
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      v_reason := 'survivor_without_roster';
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
        IF NOT EXISTS (
             SELECT 1 FROM registry.ownership_change_plan(v_r.id, p_org_id, p_city, p_town, p_section, p_building, p_sub, p_roster) c
              WHERE c.kind = 'ambiguous') THEN
          v_out := 'ownership_change';
          v_rid := v_r.id;
        ELSE
          v_reason := 'change_ambiguous';
        END IF;
      ELSE
        v_reason := 'draft_not_newer';
      END IF;
      EXIT decide;
    END IF;

    SELECT e.value INTO v_app
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
     WHERE coalesce((e.value ->> 'is_applicant')::boolean, false)
     LIMIT 1;
    v_reason := 'row_contested';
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

    v_reason := NULL;
    v_out := 'join';
    v_rid := v_r.id;
    v_rno := v_row;
  END;

  RETURN QUERY SELECT v_out, v_earlier.node_id, v_survivor, v_rid, v_rno, v_reason;
END
$$;
REVOKE ALL ON FUNCTION registry.classify_ownership_outcome(text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 3. 建立衝突個案（改簽名，改寫 0085）-----------------------------------------------------------------------------
-- 多一個尾端參數 p_open_reason，寫進個案的 open_reason。其他與 0085 逐行相同。
-- 多一個參數所以先 DROP 再重建並重新授權。誰能呼叫：只有 precheck_ownership_conflict 與 decide_ownership_check。
-- 呼叫者必須已先鎖平台鏈、再取鍵（ownership_key_lock），並確認先前的一方（p_earlier_node）在 verified_ownership_keys 有列、屬於別的組織。
DROP FUNCTION registry.open_ownership_conflict(text, text, text, text, text, text, boolean, boolean, text, text, text);
CREATE FUNCTION registry.open_ownership_conflict(
  p_item_id        text,
  p_operator       text,
  p_org            text,
  p_node_id        text,
  p_submission_id  text,
  p_decision_id    text,
  p_key_match      boolean,
  p_holder_match   boolean,
  p_holder_masked  text,
  p_reason         text,
  p_earlier_node   text,
  p_open_reason    text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_item     registry.review_items;
  v_earlier  registry.verified_ownership_keys;
  v_prev     record;
  v_key      jsonb;
BEGIN
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id;
  SELECT v.* INTO v_earlier FROM registry.verified_ownership_keys v WHERE v.node_id = p_earlier_node AND v.org_id <> p_org;
  IF v_item.id IS NULL OR v_earlier.node_id IS NULL THEN
    RAISE EXCEPTION '建立衝突個案需要項目與別的組織的已驗證節點' USING ERRCODE = '55000';
  END IF;
  v_key := v_item.payload -> 'claimed_key';

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, p_org, p_node_id, p_submission_id, p_key_match, p_holder_match, 'held',
          btrim(p_holder_masked), btrim(p_reason), p_operator);

  -- 先前的一方通過核對時的判定（遮罩的名義人、送件、時間），存成個案的事實，之後不必再讀
  SELECT d.submission_id, d.holder_masked, d.decided_at INTO v_prev
    FROM registry.ownership_decisions d
   WHERE d.node_id = p_earlier_node AND d.outcome = 'verified'
   ORDER BY d.decided_at DESC, d.id DESC
   LIMIT 1;

  INSERT INTO registry.ownership_conflicts (
    id, item_id, later_org_id, later_node_id, later_submission_id, later_holder_masked,
    earlier_org_id, earlier_node_id, earlier_anchor_id, earlier_submission_id, earlier_holder_masked, earlier_verified_at,
    city_code, town_code, section_code, building_no, sub_no, open_reason)
  VALUES (
    p_decision_id, p_item_id, p_org, p_node_id, p_submission_id, btrim(p_holder_masked),
    v_earlier.org_id, v_earlier.node_id, v_earlier.anchor_id, v_prev.submission_id, v_prev.holder_masked, v_prev.decided_at,
    v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', p_open_reason);

  UPDATE registry.review_items r
     SET payload = r.payload || jsonb_build_object('held', true, 'held_at', now())
   WHERE r.id = p_item_id;

  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.open', p_operator, p_decision_id,
    jsonb_build_object('item_id', p_item_id, 'later_org_id', p_org, 'earlier_org_id', v_earlier.org_id));
END
$$;
REVOKE ALL ON FUNCTION registry.open_ownership_conflict(text, text, text, text, text, text, boolean, boolean, text, text, text, text) FROM PUBLIC;

-- 4. 平台脈絡的偵測（改寫 0096）-----------------------------------------------------------------------------------
-- 簽名、授權與回傳不變。差異：
--   1. 取鎖的順序寫明：函式開頭先鎖平台鏈（進入時的存取事件已經持有，這裡再鎖一次沒有成本），再鎖項目列，再取鍵。
--   2. 開個案時把原因（classify 的 conflict_reason）寫進個案。
-- 其他與 0096 逐行相同。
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
  v_why     text;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR NOT registry.holder_masked_acceptable(p_holder_masked)
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  -- 鎖的順序：平台鏈，再項目列，再鍵
  PERFORM audit.lock_platform_chain();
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
  SELECT c.outcome, c.earlier_node_id, c.conflict_reason INTO v_outcome, v_earlier, v_why
    FROM registry.classify_ownership_outcome(
      v_org, v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', v_roster) c;
  IF v_outcome IN ('establish', 'join', 'ownership_change') THEN
    RETURN 'clear';
  END IF;

  PERFORM registry.open_ownership_conflict(
    p_item_id, v_op, v_org, v_item.subject_id, v_item.payload ->> 'submission_id', p_decision_id,
    p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier, v_why);
  IF v_roster IS NOT NULL THEN
    PERFORM registry.store_roster_draft(p_decision_id, v_org, v_item.subject_id, v_roster);
  END IF;
  RETURN 'held';
END
$$;

-- 5. 判定（改寫 0096）-----------------------------------------------------------------------------------------
-- 簽名、授權與回傳不變。差異：
--   1. 鎖的順序：兩項都相符時，在項目列之前先鎖平台鏈，再取鍵。0096 只有帶確認的路徑先鎖，沒有確認的路徑在取鍵之後
--      才可能因為競態開個案而寫平台鏈（open_ownership_conflict），與偵測、預覽互相等待時會死結。現在不論有沒有確認都先鎖。
--   2. 競態開個案時把原因（classify 的 conflict_reason）寫進個案。
-- 其他與 0096 逐行相同。
CREATE OR REPLACE FUNCTION registry.decide_ownership_check(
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
  v_why        text;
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

  -- 鎖的順序：平台鏈，再項目列、節點、鍵。兩項都相符的路徑才會取鍵，也才可能寫平台鏈，所以只有它先鎖
  IF p_key_match AND p_holder_match THEN
    PERFORM audit.lock_platform_chain();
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
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    SELECT c.outcome, c.earlier_node_id, c.survivor_anchor_id, c.matched_roster_id, c.matched_row_no, c.conflict_reason
      INTO v_class, v_earlier, v_survivor, v_match_rost, v_join_row, v_why
      FROM registry.classify_ownership_outcome(
        v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) c;

    IF v_class = 'ownership_change' AND NOT coalesce(p_confirm_ownership_change, false) THEN
      -- 第二道確認：什麼都不寫。已取得的鎖在交易結束時放掉
      RETURN QUERY SELECT 'needs_confirmation'::text, v_node.id, NULL::text, v_node.status, 0;
      RETURN;
    END IF;

    IF v_class NOT IN ('establish', 'join', 'ownership_change') THEN
      PERFORM registry.open_ownership_conflict(
        p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier, v_why);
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

-- 6. 收回登錄申請（改寫 0090）-------------------------------------------------------------------------------------
-- 簽名、授權、輸入、回傳與資料動作與 0090 逐行相同。差異只有取鎖的順序：
--   0090 在鎖住物件列與錨點之後，才逐一取節點的鍵的鎖，有開啟的個案時最後才寫平台鏈（ownership.conflict.withdraw）。
--   這與偵測、預覽、判定的「平台鏈，再鍵」相反。申請人收回登錄申請時，如果營運者剛好在偵測同一個鍵，兩邊互相等待，申請人看到 500。
--   現在：物件列之後、錨點與節點之前，先鎖平台鏈，再取鍵。
-- 只有「物件存在、屬於呼叫者的組織、而且還沒成立」才鎖平台鏈：別的組織的物件與不存在的物件在鎖之前就回 not_found，
--   已成立的物件在鎖之前就回 established。所以組織成員不能用一個不存在的物件編號去占用平台鏈。
--   鎖之後再檢查一次是否已成立（鎖之前讀到的結果可能已被判定改變）。
-- 申請人的組織成員脈絡沒有進入時的鏈，所以這裡沒有「進入脈絡的鏈」在平台鏈之前。
CREATE OR REPLACE FUNCTION registry.withdraw_registration(p_property_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org         text := nullif(current_setting('app.org_id', true), '');
  v_party       text := nullif(current_setting('app.party_id', true), '');
  v_anchor      text;
  v_astatus     text;
  v_prop_ids    text[];
  v_node        record;
  v_key         record;
  v_conflict_id text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.withdraw_registration 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;

  -- 鎖住物件列。org.properties 的 RLS 只讓這裡看到呼叫者組織的列
  SELECT u.anchor_id INTO v_anchor
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE p.id = p_property_id
     FOR UPDATE OF p;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;

  -- 鎖的順序：平台鏈，再錨點、節點與鍵。已成立的物件不需要鎖（不會取鍵），先回
  IF registry.anchor_established(v_anchor) THEN
    RETURN QUERY SELECT 'established'::text;
    RETURN;
  END IF;
  PERFORM audit.lock_platform_chain();

  SELECT a.status INTO v_astatus FROM registry.anchors a WHERE a.id = v_anchor FOR UPDATE;
  IF registry.anchor_established(v_anchor) OR v_astatus NOT IN ('pending_verification', 'keyed') THEN
    RETURN QUERY SELECT 'established'::text;
    RETURN;
  END IF;

  SELECT array_agg(p.id) INTO v_prop_ids
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE u.anchor_id = v_anchor;

  IF EXISTS (SELECT 1 FROM org.cases c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (SELECT 1 FROM org.contracts c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_request_units m
         JOIN registry.mandate_requests r ON r.id = m.request_id
         JOIN registry.rental_units u ON u.id = m.rental_unit_id
        WHERE u.anchor_id = v_anchor
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_practice', 'accepted', 'ended', 'completed'))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_requests r
         JOIN registry.rental_units u ON u.id = r.confirmed_unit_id
        WHERE u.anchor_id = v_anchor
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_practice', 'accepted', 'ended', 'completed')) THEN
    RETURN QUERY SELECT 'in_use'::text;
    RETURN;
  END IF;

  -- 還沒送出的申請回到還沒確認（差異二）
  UPDATE registry.mandate_requests r
     SET draft_confirmed_at = NULL, confirmed_unit_id = NULL
    FROM registry.rental_units u
   WHERE u.id = r.confirmed_unit_id AND u.anchor_id = v_anchor
     AND r.owner_org_id = v_org AND r.status = 'pending_owner';

  FOR v_node IN
    SELECT n.id FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor AND n.status <> 'lapsed' ORDER BY n.id FOR UPDATE
  LOOP
    -- 同一個鍵的判定與失效互相排隊：鍵取自這個節點最後一次送件
    SELECT s.city_code, s.town_code, s.section_code, s.building_no, s.sub_no INTO v_key
      FROM org.ownership_submissions s WHERE s.node_id = v_node.id ORDER BY s.seq DESC LIMIT 1;
    IF FOUND THEN
      PERFORM registry.ownership_key_lock(v_key.city_code, v_key.town_code, v_key.section_code, v_key.building_no, v_key.sub_no);
    END IF;

    v_conflict_id := NULL;
    UPDATE registry.ownership_conflicts c
       SET status = 'decided', decision = 'later_withdrawn', decision_reason = '申請人已收回登錄申請',
           affected_case_count = 0, decided_by = coalesce(v_party, v_org), decided_at = now()
     WHERE c.later_node_id = v_node.id AND c.status = 'open'
    RETURNING c.id INTO v_conflict_id;
    IF v_conflict_id IS NOT NULL THEN
      PERFORM audit.append_platform_ownership_conflict(
        'ownership.conflict.withdraw', NULL, v_conflict_id, jsonb_build_object('later_org_id', v_org));
    END IF;

    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolution = 'withdrawn'
     WHERE r.type = 'leasing_authority' AND r.subject_id = v_node.id AND r.status = 'open';
    PERFORM registry.lapse_ownership_node(v_node.id);
  END LOOP;

  DELETE FROM org.properties p WHERE p.id = ANY (v_prop_ids);

  IF NOT EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = v_anchor AND u.holder_count > 0) THEN
    UPDATE registry.anchors a SET status = 'retired', updated_at = now() WHERE a.id = v_anchor;
  END IF;

  RETURN QUERY SELECT 'withdrawn'::text;
END
$$;
