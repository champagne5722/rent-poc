-- 代管案件中，由屋主處理的修繕，報修的通知送到屋主（#1080，ADR-0100 的 2026-12-12 修訂，ADR-0051 決議 10，民法第 429 條第 1 項）。
-- 安全相關：跨組織寫入。站內通知只能寫進呼叫者自己的組織，而收件人在屋主的組織，做法與 registry.notify_mandate_ended 相同。
--
-- registry.notify_repair_to_owner
-- 誰能呼叫：app_rw，必須在案件主辦組織（代管業者）的脈絡內。承租人報修的交易（withCaseMemberTx）在第 3 步之後就是這個脈絡。
--   沒有組織脈絡與營運者脈絡 42501。參數空值 22023。
-- 參數：代管租賃案件 ID、修繕紀錄 ID。收件人與屋主的組織由系統從案件的出租人（lessor）成員推出，呼叫者不能指定。
--   通知 ID 與時間由資料庫產生。
-- 誰處理修繕（屋主或業者）不在這裡判斷：委託範圍與代操作資格是 TypeScript 的 repairHandlerOf（src/lib/access/repair-handler.ts）算好的，
--   只有結果是屋主時才呼叫這個函式。這個函式只核對伺服器端事實，不重寫範圍的判斷。
-- 回什麼：結果代碼，不回任何資料。
--   not_found：案件不是呼叫者組織的代管租賃案件、紀錄不是這個案件的修繕紀錄。別的組織的案件、不存在的案件、別案件的紀錄，逐位元相同。
--   not_reported：紀錄的狀態不是已報修（報修通知只在剛報修時寫）。
--   no_recipient：案件沒有有效的出租人成員，或出租人沒有任何組織成員資格。呼叫端退回通知主辦組織，報修不會沒人收到。
--   already_notified：同一筆紀錄已通知過。以紀錄去重複，同一筆只通知一次。
--   notified：已為每位出租人所屬的組織各寫一則站內通知。
-- 通知內容固定，不含姓名、地址與報修內容。收件人是出租人本人（recipient_party_id），連結是屋主自己的案件頁。
CREATE FUNCTION registry.notify_repair_to_owner(p_case_id text, p_record_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_state    text;
  v_link     text;
  v_targets  jsonb;
  v_target   jsonb;
  v_found    boolean := false;
  v_inserted boolean := false;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_repair_to_owner 必須在案件主辦組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_record_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與修繕紀錄 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM org.cases k
        WHERE k.id = p_case_id AND k.org_id = v_org AND k.case_kind = 'lease' AND k.business_type = 'managed') THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT r.state INTO v_state FROM org.repair_records r
   WHERE r.id = p_record_id AND r.case_id = p_case_id AND r.org_id = v_org AND r.record_kind = 'repair';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_state <> 'reported' THEN
    RETURN QUERY SELECT 'not_reported'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id || '?repair=' || p_record_id;
  -- 先把收件人整批讀出來，再切換組織脈絡寫入：迴圈中途換 app.org_id 會讓還沒讀到的列被讀取政策擋掉
  SELECT coalesce(jsonb_agg(t.target ORDER BY t.target ->> 'party_id', t.target ->> 'org_id'), '[]'::jsonb) INTO v_targets
    FROM (
      SELECT DISTINCT jsonb_build_object('party_id', m.party_id, 'org_id', om.org_id) AS target
        FROM org.case_members m
        JOIN control.users u ON u.party_id = m.party_id
        JOIN control.org_memberships om ON om.user_id = u.id
       WHERE m.case_id = p_case_id AND m.org_id = v_org AND m.relation = 'lessor' AND m.valid_period @> now()
    ) t;
  FOR v_target IN SELECT e FROM jsonb_array_elements(v_targets) AS x(e)
  LOOP
    v_found := true;
    PERFORM set_config('app.org_id', v_target ->> 'org_id', true);
    IF NOT EXISTS (
         SELECT 1 FROM org.notifications n
          WHERE n.org_id = v_target ->> 'org_id' AND n.kind = 'repair.reported'
            AND n.link_path = v_link AND n.recipient_party_id = v_target ->> 'party_id') THEN
      INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
      VALUES (registry.new_ulid(), v_target ->> 'org_id', v_target ->> 'party_id', 'repair.reported',
              '有一筆新的報修',
              '承租人報修，請查看。',
              v_link);
      v_inserted := true;
    END IF;
    PERFORM set_config('app.org_id', v_org, true);
  END LOOP;

  IF NOT v_found THEN
    RETURN QUERY SELECT 'no_recipient'::text;
  ELSIF v_inserted THEN
    RETURN QUERY SELECT 'notified'::text;
  ELSE
    RETURN QUERY SELECT 'already_notified'::text;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_repair_to_owner(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_repair_to_owner(text, text) TO app_rw;

-- registry.on_behalf_employments
-- 誰能呼叫：app_rw，在案件主辦組織（代管業者）的脈絡內，而且 app.party_id 是這個代管租賃案件目前有效的成員（承租人報修與屋主處理的交易）。
--   沒有組織脈絡與營運者脈絡 42501，參數空值 22023。
-- 為什麼：判斷修繕由誰處理，要知道業者有沒有可簽章的專任管理人員（ADR-0023 決議 7 第 4 點）。registry.org_employments 要求呼叫者是業者組織的成員，
--   屋主與承租人不是，所以另開這一支。簽章資格的判定仍然只有 TypeScript 的 signableManagers 一份，這裡只回判定要用的欄位。
-- 回什麼：jsonb 陣列，每筆只有證書種類、任職狀態、任職起訖、執業人員狀態與證書效期。沒有姓名、證號與 email。
--   呼叫者不是案件目前有效的成員、案件不是呼叫者組織的代管租賃案件、案件不存在，一律回空陣列，逐位元相同。
CREATE FUNCTION registry.on_behalf_employments(p_case_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_entity text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.on_behalf_employments 必須在案件主辦組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF v_party IS NULL OR NOT EXISTS (
       SELECT 1 FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
        WHERE m.case_id = p_case_id AND m.org_id = v_org AND m.party_id = v_party AND m.valid_period @> now()
          AND k.case_kind = 'lease' AND k.business_type = 'managed') THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT e.id INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'certificate_kind', m.certificate_kind, 'state', m.state, 'started_on', m.started_on, 'ended_on', m.ended_on,
             'practitioner_state', p.state, 'valid_until', p.valid_until) ORDER BY m.id), '[]'::jsonb)
      FROM registry.practitioner_employments m
      JOIN registry.practitioners p ON p.id = m.practitioner_id
     WHERE m.entity_id = v_entity);
END
$$;
REVOKE ALL ON FUNCTION registry.on_behalf_employments(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.on_behalf_employments(text) TO app_rw;
