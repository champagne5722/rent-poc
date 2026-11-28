-- MIL-224：申請連結，物件成立後才能送出申請（資料段，spec MIL-220，ADR-0028、ADR-0029）。
-- 使用者 2026-11-12 的定案：上一個步驟沒有完成就不往下。物件成立之前，屋主不得送出委託管理申請與住宅包租申請。
--
-- 這份 migration 做六件事：
--   1. 新增 registry.submittable_unit_ids：一個組織能用哪些租賃單位送出申請。判定只有這一份。
--   2. 新增 registry.owner_unit_options：屋主的選單，能選的與還不能選的（依核對狀態分類）。
--   3. 重建 registry.submit_mandate_request：選的每個租賃單位都必須在 submittable_unit_ids 裡，否則回 property_not_established。
--   4. 新增 registry.owner_request_progress：屋主這份申請走到哪一步。不改 mandate_requests_for_owner 與
--      mandate_requests_for_practice 的形狀，業者端不因屋主的進度看到任何差別。
--   5. 重建 registry.withdraw_registration：修掉卡死。未送出的申請不算引用，收回後申請回到還沒確認。
--   6. 新增 registry.pending_request_for_node：物件成立時，這個屋主有沒有一份還沒送出而且連結還有效的申請（通知提示用）。
--
-- 個資揭露：下面四個新函式與重建的兩個函式都只回呼叫者組織自己的資料。沒有任何路徑讓業者組織讀到屋主的進度。

-- 1. 能送出申請的租賃單位 ------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡被拒（42501）。
-- 回什麼：p_unit_ids 之中，同時符合下列四項的租賃單位 ID（p_unit_ids 是 NULL 時，看呼叫者組織全部的租賃單位）。
--   a. 租賃單位是呼叫者組織自己登錄的（org.properties 的 RLS 生效），而且沒封存。
--   b. 物件已成立：沿合併鏈走到存續的錨點，成立時間有值（registry.anchor_established）。
--   c. 呼叫者組織自己對這個物件的所有權節點是已核對（verified）。
--   別人成立的物件、自己的節點還在核對、核對沒通過、被個案擋住、節點已失效，都不在結果裡，而且結果看不出是哪一種。
-- 為什麼：判定用「自己的節點」，不用「物件在平台上已成立」，否則屋主 B 能拿別人成立的物件通過閘（ADR-0028 決議 1）。
--   送出、選單、進度三處都呼叫這個函式，規則不分岔。分租單位與整戶共用同一個錨點，所以已成立物件的分租單位都能選。
-- 不含別的組織的資料，別人的租賃單位 ID 與不存在的 ID 得到相同的結果（零列）。
CREATE FUNCTION registry.submittable_unit_ids(p_unit_ids text[])
RETURNS SETOF text
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.submittable_unit_ids 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT DISTINCT p.rental_unit_id
    FROM org.properties p
    JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
   WHERE (p_unit_ids IS NULL OR p.rental_unit_id = ANY (p_unit_ids))
     AND p.archived_at IS NULL
     AND registry.anchor_established(ru.anchor_id)
     AND EXISTS (
       SELECT 1 FROM org.ownership_nodes n
        WHERE n.anchor_id = ru.anchor_id AND n.org_id = v_org AND n.status = 'verified');
END
$$;
REVOKE ALL ON FUNCTION registry.submittable_unit_ids(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submittable_unit_ids(text[]) TO app_rw;

-- 2. 屋主的選單 ----------------------------------------------------------------------
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織自己、沒封存的租賃單位，每個一列 (rental_unit_id, state)。state 有四種：
--   submittable    能送出（submittable_unit_ids 回傳的那些）。
--   in_review      平台核對中。待驗證、被個案擋住、已核對但物件還沒成立，三者一律是這個值，屋主分不出自己被個案擋住。
--   not_passed     核對沒通過。
--   no_transcript  還沒交謄本（沒有有效的節點）。
--   節點已失效（所有權已變更）而且沒有新的有效節點的租賃單位不列出。
-- 為什麼：連結頁的選單只能列出能送出的租賃單位，還在核對的列出來但標明不能選，畫面段才能說明原因。
--   取代連結頁打 GET /api/properties 的做法。只讀呼叫者組織自己的資料。
CREATE FUNCTION registry.owner_unit_options()
RETURNS TABLE (rental_unit_id text, state text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.owner_unit_options 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH mine AS (
    SELECT DISTINCT p.rental_unit_id AS unit_id, ru.anchor_id
      FROM org.properties p JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
     WHERE p.archived_at IS NULL
  ), ok AS (
    SELECT s AS unit_id FROM registry.submittable_unit_ids(NULL) AS s
  )
  SELECT m.unit_id,
         CASE
           WHEN m.unit_id IN (SELECT o.unit_id FROM ok o) THEN 'submittable'
           WHEN n.status = 'failed' THEN 'not_passed'
           WHEN n.id IS NULL THEN 'no_transcript'
           ELSE 'in_review'
         END
    FROM mine m
    LEFT JOIN org.ownership_nodes n ON n.anchor_id = m.anchor_id AND n.org_id = v_org AND n.status <> 'lapsed'
   WHERE n.id IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM org.ownership_nodes x WHERE x.anchor_id = m.anchor_id AND x.org_id = v_org)
   ORDER BY m.unit_id;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_unit_options() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_unit_options() TO app_rw;

-- 3. 屋主送出（重建，只加閘與節點鎖，其餘與 0086 相同）-----------------------------------
-- 誰能呼叫、檢查順序與 0086 相同，在 unit_not_found 之後多一道：
--   property_not_established  選的租賃單位是自己的，但不是每一個都在 submittable_unit_ids 裡：物件還沒成立，
--                             或自己的所有權節點不是已核對。整份不送出，什麼都不寫，不通知業者。
--   單位不是自己的仍然回 unit_not_found（含別人的、不存在的、已封存的），順序不變，不能用新的閘探測別人的租賃單位。
-- 競態：節點失效（lapse_ownership_node 改節點的狀態）與送出同時發生時，送出先對自己的節點取 FOR SHARE，
--   再判定，兩者排隊。鎖的順序是申請、節點。withdraw_registration 同樣先動申請，再鎖節點，所以不會死結。
-- 新的 outcome 對呼叫者是自己的資料，不涉及別的組織。被拒的送出不寫稽核事件（TypeScript 側只在 submitted 時寫）。
CREATE OR REPLACE FUNCTION registry.submit_mandate_request(p_id text, p_unit_ids text[], p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text, unit_count integer, released_object_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_units text[];
  v_found integer;
  v_unit  text;
  v_label text;
  v_key   text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.submit_mandate_request 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired'
     OR NOT EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = v_req.entity_id AND l.kind = v_req.kind AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'expired'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  SELECT array_agg(DISTINCT u ORDER BY u) INTO v_units FROM unnest(p_unit_ids) AS u WHERE u IS NOT NULL;
  IF v_units IS NULL OR array_length(v_units, 1) > 100 THEN
    RETURN QUERY SELECT 'no_units'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  -- org.properties 的 RLS 在這裡生效：只看得到呼叫者組織自己的、沒封存的租賃單位
  SELECT count(DISTINCT p.rental_unit_id) INTO v_found
    FROM org.properties p WHERE p.rental_unit_id = ANY (v_units) AND p.archived_at IS NULL;
  IF v_found <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'unit_not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 物件成立的閘。先對自己的有效節點取 FOR SHARE（節點失效與送出排隊），再判定。判定與選單、進度共用同一個函式
  PERFORM 1
     FROM org.ownership_nodes n
     JOIN registry.rental_units ru ON ru.anchor_id = n.anchor_id
    WHERE ru.id = ANY (v_units) AND n.org_id = v_org AND n.status <> 'lapsed'
    ORDER BY n.id
      FOR SHARE OF n;
  IF (SELECT count(*) FROM registry.submittable_unit_ids(v_units)) <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'property_not_established'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 同一個租賃單位的送出在這裡排隊：依租賃單位 ID 排序取鎖，避免兩份申請同時搶同一個單位，也避免死結
  FOREACH v_unit IN ARRAY v_units LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('mandate_unit:' || v_unit, 0));
  END LOOP;
  IF EXISTS (SELECT 1 FROM registry.occupied_rental_units(v_org, v_units, p_now, p_id)) THEN
    RETURN QUERY SELECT 'units_occupied'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) SELECT p_id, u FROM unnest(v_units) AS u;
  v_key := v_req.draft_transcript ->> 'object_key';
  UPDATE registry.mandate_requests r
     SET status = 'pending_practice', submitted_at = p_now, draft = NULL, draft_transcript = NULL
   WHERE r.id = p_id;

  v_label := CASE v_req.kind WHEN 'management' THEN '委託管理申請' ELSE '住宅包租申請' END;
  PERFORM set_config('app.org_id', v_req.practice_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.practice_org_id, 'request.submitted',
          '收到一份' || v_label,
          '屋主送出了一份' || v_label || '，含 ' || array_length(v_units, 1) || ' 個租賃單位。',
          '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'submitted'::text, array_length(v_units, 1), v_key;
END
$$;
REVOKE ALL ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz) TO app_rw;

-- 4. 屋主這份申請走到哪一步 -----------------------------------------------------------
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織綁定的申請，每份一列 (request_id, step)。p_id 是 NULL 時回全部（最新 200 份），否則只回那一份。
--   step 有六種，另有一種 NULL：
--     not_confirmed                  還沒確認：待屋主確認，還沒確認代填資料（也包含沒有代填資料的申請，那種屋主從選單選已有的物件）。
--     confirmed_awaiting_transcript  已確認待交謄本：確認的租賃單位還沒有有效的所有權節點。
--     under_review                   平台核對中：節點待驗證，或已核對但物件還沒成立（含被個案擋住，屋主分不出）。
--     not_passed                     未通過：節點核對沒通過。
--     ready_to_submit                已成立能送出：確認的租賃單位在 submittable_unit_ids 裡。
--     submitted                      已送出：申請已不是待屋主確認（含已接受、已收回、已結束等，由申請本身的狀態說明）。
--     NULL                           連結已過期的待屋主確認：沒有進度可說。
-- 為什麼：獨立函式，不改 mandate_requests_for_owner 與 mandate_requests_for_practice 的形狀。業者端沒有任何路徑讀到進度，
--   所以屋主打開連結、確認、交謄本、物件成立，業者讀到的內容逐位元相同。只讀呼叫者組織自己的資料。
CREATE FUNCTION registry.owner_request_progress(p_id text, p_now timestamptz)
RETURNS TABLE (request_id text, step text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.owner_request_progress 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id,
         CASE
           WHEN r.status <> 'pending_owner' THEN 'submitted'
           WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'expired' THEN NULL
           WHEN r.confirmed_unit_id IS NULL THEN 'not_confirmed'
           WHEN EXISTS (SELECT 1 FROM registry.submittable_unit_ids(ARRAY[r.confirmed_unit_id])) THEN 'ready_to_submit'
           WHEN s.node_status IS NULL THEN 'confirmed_awaiting_transcript'
           WHEN s.node_status = 'failed' THEN 'not_passed'
           ELSE 'under_review'
         END
    FROM registry.mandate_requests r
    LEFT JOIN LATERAL (
      SELECT n.status AS node_status
        FROM registry.rental_units ru
        JOIN org.ownership_nodes n ON n.anchor_id = ru.anchor_id AND n.org_id = v_org AND n.status <> 'lapsed'
       WHERE ru.id = r.confirmed_unit_id
       LIMIT 1
    ) s ON true
   WHERE r.owner_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_request_progress(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_request_progress(text, timestamptz) TO app_rw;

-- 5. 收回登錄申請（重建，與 0088 逐行相同，只改下面兩處）-----------------------------------
-- 修掉的卡死：0088 的引用檢查把「還沒送出」的申請（pending_owner，含連結已過期的）也算進去，所以屋主確認代填資料之後
--   不能收回登錄申請，而屋主又不能收回「還沒送出」的申請（withdraw_mandate_request 回 not_submitted）。
-- 差異一（引用檢查）：mandate_request_units 與 confirmed_unit_id 兩處，只算「已送出而且還有效」的申請：
--   以 mandate_request_status_at 判定的狀態是 pending_practice、accepted、ended、completed。
--   還沒送出的（pending_owner，含過期）、已收回、已拒絕、送出後已失效的（expired）不算引用。
--   0088 只排除 withdrawn 與 declined，所以差異是多排除 pending_owner 與 expired。ended 與 completed 維持算引用，與 0088 相同。
-- 差異二（收回後的申請）：這個物件是屋主自己某份「還沒送出」申請確認的租賃單位時，那份申請回到還沒確認：
--   清掉 draft_confirmed_at 與 confirmed_unit_id，狀態維持待屋主確認，不改 draft，連結期限不變。
--   只動呼叫者組織自己的申請。業者端讀到的申請內容不變（mandate_requests_for_practice 不回這兩欄），也不通知業者。
--   這一步放在鎖節點之前，鎖的順序與 submit_mandate_request 相同：先申請，再節點。
-- 其餘（輸入、回傳、鎖、失效節點、個案結案、刪物件列、錨點 retired）與 0088 相同。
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

REVOKE ALL ON FUNCTION registry.withdraw_registration(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.withdraw_registration(text) TO app_rw;

-- 6. 物件成立時，屋主有沒有一份還沒送出的申請 -----------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。成立的兩個點（營運者判定通過、營運者決定後來的成立或並存）在屋主組織的 operator 脈絡內呼叫，
--   所以營運者脈絡能呼叫。函式只看脈絡組織（app.org_id）自己的申請與自己的節點，不接受別的組織的參數。
-- 回什麼：節點 p_node_id（脈絡組織自己的所有權節點）對應的物件上，這個組織還沒送出而且連結還有效的申請，新的在前，每份一列
--   (request_id, kind, practice_name, link_expires_at)。條件：申請綁定的是脈絡組織、狀態是待屋主確認、以 p_now 判定連結沒失效、
--   業者對應的業別仍是 verified（與送出的檢查相同）、屋主確認的租賃單位在這個節點的物件上。沒有時回零列。
--   別的組織的節點 ID 與不存在的節點 ID 都回零列。
-- 為什麼：成立通知要提示「你還有一份申請沒送出」，申請在 registry，app_rw 沒有權限。業者名稱是屋主在申請頁本來就看得到的資料。
--   不回屋主以外的資料，不回 email、代填資料與任何別的組織的資料。
CREATE FUNCTION registry.pending_request_for_node(p_node_id text, p_now timestamptz)
RETURNS TABLE (request_id text, kind text, practice_name text, link_expires_at timestamptz)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.pending_request_for_node 必須由組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, r.kind, e.name, r.link_expires_at
    FROM org.ownership_nodes n
    JOIN registry.rental_units ru ON ru.anchor_id = n.anchor_id
    JOIN registry.mandate_requests r ON r.confirmed_unit_id = ru.id
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE n.id = p_node_id AND n.org_id = v_org
     AND r.owner_org_id = v_org AND r.status = 'pending_owner'
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner'
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = r.kind AND l.state = 'verified')
   ORDER BY r.id DESC;
END
$$;
REVOKE ALL ON FUNCTION registry.pending_request_for_node(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.pending_request_for_node(text, timestamptz) TO app_rw;
