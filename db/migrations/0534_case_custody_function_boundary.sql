-- 會依組織回答案件內容的函式套上同一條界線（#1593，規則在 0532）
--
-- 0532 關上的是網站直接讀寫的路。下列函式以擁有者的身分執行，不受 org_isolation 的那個條件限制，所以逐一自己問。
-- 每個函式都和之前相同，只多一個條件。沒有換手過的案件，回應不變。
--   交出去的案件，前一手得到的回應和案件（或合約）不存在相同。只有租賃單位的占用是例外：
--   前一手仍持有這個單位時，看得到「有人占用」，和別的持有這個單位的組織看到的一樣，不回案件編號。
--
-- 三種判斷：
--   org.is_handed_over      資料放在這個組織、已經交出去。擋寫入，以及只回答組織的函式。
--   org.is_closed_to_caller 同上，但目前的身分是案件成員時不擋。用在案件成員也會呼叫的函式：成員照自己的關係讀，和 member_read 相同。
--   org.ended_custody_of    這個組織經手過、今天不再經手，不論資料放在哪裡。

CREATE FUNCTION org.is_closed_to_caller(p_kind text, p_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN org.is_handed_over(p_kind, p_id) AND cardinality(org.case_relations_of_current_party(org.case_of_record(p_kind, p_id))) = 0;
END
$$;
REVOKE ALL ON FUNCTION org.is_closed_to_caller(text, text) FROM PUBLIC;

-- 出租履歷：案件結束時不是經手方，整筆不回。只回別人的案件時也看不出有這一筆
CREATE OR REPLACE FUNCTION registry.rental_unit_history_for(p_unit_id text)
 RETURNS TABLE(case_id text, own boolean, case_kind text, period_start date, period_end date, ended_on date, end_reason text, end_reason_text text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT CASE WHEN h.case_org_id = o.org THEN h.case_id END, h.case_org_id = o.org, h.case_kind, h.period_start, h.period_end, h.ended_on, h.end_reason,
         CASE WHEN h.case_org_id = o.org OR h.case_kind IN ('lease', 'master_lease', 'management', 'letting_mandate') THEN h.end_reason_text END
    FROM registry.rental_unit_history h
    CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
   WHERE h.rental_unit_id = p_unit_id AND o.org IS NOT NULL
     AND nullif(current_setting('app.operator_id', true), '') IS NULL
     AND NOT org.is_handed_over('case', h.case_id)
     AND NOT (h.case_org_id <> o.org AND EXISTS (SELECT 1 FROM org.ended_custody_of(h.case_id)))
     AND (h.case_org_id = o.org
          OR EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = o.org AND p.rental_unit_id = p_unit_id AND p.source_request_id IS NULL))
   ORDER BY h.ended_on DESC, h.id DESC
$function$;

-- 租賃單位上的案件：交出去的不算自己的，不回案件編號
CREATE OR REPLACE FUNCTION registry.unit_case_facts(p_unit_id text)
 RETURNS TABLE(case_id text, case_kind text, state text, term_end date, own boolean, via text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  WITH o AS (SELECT nullif(current_setting('app.org_id', true), '') AS org),
  f AS (
    SELECT t.case_id, t.org_id, t.case_kind, t.state, t.term_end, NULL::text AS via
      FROM registry.case_terms t
     WHERE t.rental_unit_id = p_unit_id
    UNION ALL
    SELECT DISTINCT m.case_id, m.org_id, m.case_kind, m.state, m.term_end, 'master_lease_cover'
      FROM registry.rental_units u
      JOIN registry.case_terms m ON m.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id)) AND m.case_kind = 'master_lease'
     WHERE u.id = p_unit_id AND u.unit_type = 'sublet'
       AND NOT EXISTS (SELECT 1 FROM registry.case_terms x WHERE x.case_id = m.case_id AND x.rental_unit_id = p_unit_id)
       AND registry.master_lease_covers_unit(m.case_id, p_unit_id)
    UNION ALL
    SELECT s.case_id, s.org_id, s.case_kind, s.state, s.term_end, CASE ou.unit_type WHEN 'whole' THEN 'whole_unit' ELSE 'sublet_unit' END
      FROM registry.case_terms s
      JOIN registry.rental_units ou ON ou.id = s.rental_unit_id
      JOIN org.case_links l ON l.org_id = s.org_id AND l.case_id = s.case_id AND l.kind = 'sublet_under'
     WHERE s.case_kind = 'sublease' AND s.org_id = (SELECT org FROM o) AND NOT org.is_handed_over('case', s.case_id)
       AND s.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
       AND registry.whole_and_sublet_pair(p_unit_id, s.rental_unit_id)
       AND registry.master_lease_covers_unit(l.prerequisite_case_id, p_unit_id)
       AND registry.master_lease_covers_unit(l.prerequisite_case_id, s.rental_unit_id)
  )
  SELECT CASE WHEN w.own THEN f.case_id END, f.case_kind, f.state, f.term_end, w.own, f.via
    FROM f CROSS JOIN o CROSS JOIN LATERAL (SELECT f.org_id = o.org AND NOT org.is_handed_over('case', f.case_id) AS own) w
   WHERE o.org IS NOT NULL AND f.state IN ('signing', 'active', 'move_out', 'settling')
     AND registry.org_holds_unit(p_unit_id)
   ORDER BY w.own DESC, f.case_id DESC
$function$;

-- 平台外或別的組織已出租：交出去的案件當成別的組織的
CREATE OR REPLACE FUNCTION registry.unit_outside_flow(p_unit_ids text[])
 RETURNS TABLE(unit_id text, code text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT x.unit_id, CASE WHEN x.rented THEN 'rented' ELSE 'listed' END
    FROM (
      SELECT u.unit_id,
             EXISTS (SELECT 1 FROM registry.case_terms t
                      WHERE t.rental_unit_id = u.unit_id AND (t.org_id <> o.org OR org.is_handed_over('case', t.case_id))
                        AND t.case_kind IN ('lease', 'master_lease') AND t.state IN ('active', 'move_out')) AS rented,
             EXISTS (SELECT 1 FROM control.published_listing_routes r
                      WHERE r.rental_unit_id = u.unit_id AND r.org_id <> o.org AND r.source_case_id IS NULL) AS listed
        FROM (SELECT DISTINCT i AS unit_id FROM unnest(p_unit_ids) AS i) u
        CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
       WHERE o.org IS NOT NULL AND registry.org_holds_unit(u.unit_id)
    ) x
   WHERE x.rented OR x.listed
   ORDER BY x.unit_id
$function$;

-- 入帳是不是現金：零列
CREATE OR REPLACE FUNCTION registry.case_receipt_cash(p_case_id text)
 RETURNS TABLE(receipt_confirmation_id text, is_cash boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
DECLARE
  v_prev     text := coalesce(current_setting('app.org_id', true), '');
  v_org      text;
  v_receipts text[];
BEGIN
  -- 一件案件的入帳確認都屬於同一個組織（(org_id, case_id) 的外鍵），所以最多一組
  SELECT c.org_id, array_agg(c.id) INTO v_org, v_receipts
    FROM org.receipt_confirmations c
   WHERE c.case_id = p_case_id
   GROUP BY c.org_id;
  IF NOT FOUND OR org.is_closed_to_caller('case', p_case_id) THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY
  SELECT c.id, a.account_kind = 'cash'
    FROM org.receipt_confirmations c
    JOIN org.payment_accounts a ON a.org_id = c.org_id AND a.id = c.payment_account_id
   WHERE c.org_id = v_org AND c.id = ANY (v_receipts);
  PERFORM set_config('app.org_id', v_prev, true);
END
$function$;

-- 案件的文件狀態：零列
CREATE OR REPLACE FUNCTION registry.case_document_states(p_case_id text)
 RETURNS TABLE(requirement_key text, completion_method text, contract_status text, document_status text, delivered_on date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_org  text;
BEGIN
  SELECT k.org_id INTO v_org FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND OR org.is_closed_to_caller('case', p_case_id) THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY
  SELECT d.requirement_key::text, d.completion_method::text, c.status::text, o.status::text, c.review_delivered_on
    FROM org.case_documents d
    LEFT JOIN org.contracts c ON c.org_id = d.org_id AND c.id = d.contract_id
    LEFT JOIN org.documents o ON o.org_id = d.org_id AND o.id = d.document_id
   WHERE d.org_id = v_org AND d.case_id = p_case_id
   ORDER BY d.requirement_key;
  PERFORM set_config('app.org_id', v_prev, true);
END
$function$;

-- 案件是不是經紀居間：和案件不存在相同
CREATE OR REPLACE FUNCTION registry.case_brokered(p_case_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.id = p_case_id) OR org.is_closed_to_caller('case', p_case_id) THEN
    RETURN NULL;
  END IF;
  RETURN EXISTS (SELECT 1 FROM registry.brokered_cases b WHERE b.case_id = p_case_id);
END
$function$;

-- 案件的標的是不是共有：和案件不存在相同
CREATE OR REPLACE FUNCTION registry.case_co_owned(p_case_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
DECLARE
  v_org text;
BEGIN
  -- org.cases 是 FORCE RLS，定義者也受讀取政策限制：看不到就是找不到
  SELECT k.org_id INTO v_org FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND OR org.is_closed_to_caller('case', p_case_id) THEN
    RETURN NULL;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM org.case_targets t
      JOIN registry.rental_units u ON u.id = t.rental_unit_id
      CROSS JOIN LATERAL (
        SELECT r.row_count FROM registry.ownership_rosters r
         WHERE r.anchor_id = registry.anchor_survivor(u.anchor_id)
         ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
         LIMIT 1) latest
     WHERE t.org_id = v_org AND t.case_id = p_case_id AND latest.row_count > 1);
END
$function$;

-- 案件的共有人同意是否已滿足：和案件不存在相同
CREATE OR REPLACE FUNCTION registry.case_co_owner_consent_met(p_case_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
DECLARE
  v_prev     text := coalesce(current_setting('app.org_id', true), '');
  v_case     org.cases;
  v_contract text;
  v_units    text[];
  v_unit     text;
  v_basis    jsonb;
  v_one      boolean;
  v_result   boolean := true;
BEGIN
  SELECT k.* INTO v_case FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND OR v_case.case_kind = 'sublease' OR org.is_closed_to_caller('case', p_case_id) THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.org_id', v_case.org_id, true);
  v_contract := org.case_contract_id(v_case.org_id, v_case.id);
  IF EXISTS (SELECT 1 FROM org.contracts c WHERE c.id = v_contract AND c.org_id = v_case.org_id AND c.status = 'completed') THEN
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN true;
  END IF;

  SELECT coalesce(array_agg(t.rental_unit_id ORDER BY t.rental_unit_id), ARRAY[]::text[]) INTO v_units
    FROM org.case_targets t WHERE t.case_id = v_case.id AND t.org_id = v_case.org_id AND t.rental_unit_id IS NOT NULL;
  IF cardinality(v_units) = 0 THEN
    v_result := NULL;
  END IF;

  FOREACH v_unit IN ARRAY v_units LOOP
    v_basis := CASE WHEN v_case.case_kind <> 'lease' THEN NULL
                    WHEN v_contract IS NOT NULL THEN registry.check_co_owner_consent_for_contract(v_contract)
                    ELSE registry.check_co_owner_consent(v_unit) END;
    v_one := CASE v_basis ->> 'status'
               WHEN 'evaluated' THEN (v_basis ->> 'met')::boolean
               WHEN 'no_roster' THEN true
               WHEN 'signer_not_on_roster' THEN false
               ELSE (SELECT bool_or(registry.practice_co_owner_consent_met(g.request_id, v_unit))
                       FROM registry.caller_unit_grants(v_unit) g
                      WHERE v_case.case_kind <> 'management' OR g.request_id = v_case.source_request_id)
             END;
    IF v_one IS FALSE THEN
      v_result := false;
      EXIT;
    END IF;
    IF v_one IS NULL THEN
      v_result := NULL;
    END IF;
  END LOOP;

  PERFORM set_config('app.org_id', v_prev, true);
  RETURN v_result;
END
$function$;

-- 案件的前提關係：零列
CREATE OR REPLACE FUNCTION registry.case_prerequisites(p_case_id text, p_today date)
 RETURNS TABLE(kind text, effective boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
BEGIN
  PERFORM control.require_today(p_today);
  RETURN QUERY
  SELECT l.kind,
         EXISTS (
           SELECT 1 FROM registry.case_terms mine
             JOIN registry.case_terms p ON p.case_id = l.prerequisite_case_id
            WHERE mine.case_id = l.case_id AND registry.case_in_force(p.case_kind, p.state, p.term_end, p_today)
              AND CASE WHEN l.kind = 'sublet_under' THEN registry.master_lease_covers_unit(p.case_id, mine.rental_unit_id)
                       ELSE p.rental_unit_id = mine.rental_unit_id END)
    FROM org.case_links l
   WHERE l.case_id = p_case_id AND NOT org.is_closed_to_caller('case', p_case_id);
END
$function$;

-- 租期重疊：和案件不存在相同
CREATE OR REPLACE FUNCTION registry.case_term_overlap(p_case_id text, p_term_start date, p_term_end date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT registry.term_overlap_detail(mine.case_kind, o.rule, o.other_unit_id, o.overlap_start, o.overlap_end)
    FROM registry.case_terms mine
    CROSS JOIN LATERAL registry.find_overlapping_terms(mine.case_id, mine.case_kind, mine.rental_unit_id, p_term_start, p_term_end) o
   WHERE mine.case_id = p_case_id AND mine.org_id = nullif(current_setting('app.org_id', true), '')
     AND NOT org.is_handed_over('case', mine.case_id)
   ORDER BY o.overlap_start, o.other_case_id
   LIMIT 1
$function$;

-- 連到經紀委託：和案件不存在相同，不寫入
CREATE OR REPLACE FUNCTION registry.link_brokering_case(p_case_id text, p_today date)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_broker text;
BEGIN
  PERFORM control.require_today_w(p_today, 'registry.link_brokering_case');
  SELECT b.case_id INTO v_broker
    FROM registry.case_terms mine
    JOIN registry.case_terms b ON b.rental_unit_id = mine.rental_unit_id AND b.case_kind = 'letting_mandate'
     AND registry.case_in_force(b.case_kind, b.state, b.term_end, p_today)
   WHERE mine.case_id = p_case_id AND mine.org_id = v_org AND mine.case_kind = 'lease' AND mine.state = 'draft'
     AND NOT org.is_handed_over('case', mine.case_id)
   ORDER BY b.case_id DESC LIMIT 1;
  IF v_broker IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES (v_org, p_case_id, 'brokered_under', v_broker)
  ON CONFLICT (org_id, case_id, kind) DO NOTHING;
  RETURN true;
END
$function$;

-- 代操作的委託（on_behalf_mandate、on_behalf_movables 都從這裡查）：零列
CREATE OR REPLACE FUNCTION registry.on_behalf_request(p_case_id text)
 RETURNS TABLE(request_id text, owner_org_id text, rental_unit_id text, scopes jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_unit  text;
  v_found jsonb;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR p_case_id IS NULL THEN
    RETURN;
  END IF;

  SELECT k.rental_unit_id INTO v_unit
    FROM org.cases k
   WHERE k.id = p_case_id AND k.org_id = v_org AND k.case_kind = 'lease' AND k.business_type = 'managed'
     AND NOT org.is_handed_over('case', k.id);
  IF v_unit IS NULL THEN
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'owner_org_id', r.owner_org_id, 'scopes', s.scopes)), '[]'::jsonb) INTO v_found
    FROM registry.request_mandate_scopes s
    JOIN registry.mandate_requests r ON r.id = s.request_id AND r.practice_org_id = v_org AND r.kind = 'management'
    JOIN registry.request_cases rc ON rc.case_id = s.case_id AND rc.request_id = s.request_id AND rc.org_id = v_org
                                  AND rc.case_kind = 'management' AND rc.state = 'active'
   WHERE s.org_id = v_org AND s.rental_unit_id = v_unit
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, control.clock_now()) = 'completed'
     AND registry.request_grants_property(r.id, v_unit);
  IF jsonb_array_length(v_found) <> 1 THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_found -> 0 ->> 'request_id', v_found -> 0 ->> 'owner_org_id', v_unit, v_found -> 0 -> 'scopes';
END
$function$;

-- 通知屋主有報修：和案件不存在相同，不寫通知
CREATE OR REPLACE FUNCTION registry.notify_repair_to_owner(p_case_id text, p_record_id text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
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
        WHERE k.id = p_case_id AND k.org_id = v_org AND k.case_kind = 'lease' AND k.business_type = 'managed'
           AND NOT org.is_handed_over('case', k.id)) THEN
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
$function$;

-- 合約的共有人同意摘要：和合約不存在相同
CREATE OR REPLACE FUNCTION registry.co_owner_consent_summary(p_contract_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_op       text := nullif(current_setting('app.operator_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.co_owner_consent_summary 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'registry.co_owner_consent_summary 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_contract_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org AND NOT org.is_handed_over('contract', c.id);
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;
  IF v_unit IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  RETURN registry.co_owner_consent_summary_of(registry.co_owner_consent_for_contract_basis(v_org, p_contract_id, v_unit));
END
$function$;

-- 合約的共有人同意判定：和合約不存在相同
CREATE OR REPLACE FUNCTION registry.check_co_owner_consent_for_contract(p_contract_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL OR p_contract_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org AND NOT org.is_closed_to_caller('contract', c.id);
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;
  IF v_unit IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  RETURN registry.co_owner_consent_for_contract_basis(v_org, p_contract_id, v_unit) - '_counted';
END
$function$;

-- 合約的共有人同意書清單：零列
CREATE OR REPLACE FUNCTION org.list_co_owner_consents(p_contract_id text)
 RETURNS TABLE(id text, seq integer, kind text, status text, covered_row_nos integer[], content_type text, byte_size bigint, file_name text, uploaded_at timestamp with time zone, reject_reason text, ended_reason text, resolved_at timestamp with time zone, period_start date, period_end date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_op    text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.list_co_owner_consents 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'org.list_co_owner_consents 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT * FROM org.co_owner_consent_rows_of(v_org, p_contract_id) WHERE NOT org.is_handed_over('contract', p_contract_id);
END
$function$;

-- 共有人同意書的檔案：和同意書不存在相同，也不寫讀取稽核
CREATE OR REPLACE FUNCTION org.read_co_owner_consent_file(p_consent_id text)
 RETURNS TABLE(consent_id text, object_key text, sha256 text, content_type text, file_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_op      text := nullif(current_setting('app.operator_id', true), '');
  v_consent org.co_owner_consents;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.read_co_owner_consent_file 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'org.read_co_owner_consent_file 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_consent FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org AND NOT org.is_handed_over('contract', c.contract_id);
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id AND r.outcome = 'withdrawn'
  ) THEN
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'co_owner_consent', v_consent.id,
                       registry.co_owner_consent_ref(v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id)
                       || jsonb_build_object('reader', CASE WHEN v_op IS NOT NULL THEN 'operator' ELSE 'member' END));
  RETURN QUERY SELECT v_consent.id, v_consent.object_key, v_consent.sha256, v_consent.content_type, v_consent.file_name;
END
$function$;

-- 上傳共有人同意書：和合約不存在相同
CREATE OR REPLACE FUNCTION org.register_co_owner_consent(p_id text, p_contract_id text, p_kind text, p_covered jsonb, p_object_key text, p_sha256 text, p_byte_size bigint, p_content_type text, p_file_name text)
 RETURNS TABLE(outcome text, out_consent_id text, detail text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'org.register_co_owner_consent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能上傳共有人同意書' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_contract_id IS NULL OR p_covered IS NULL THEN
    RAISE EXCEPTION '同意書 ID、合約 ID 與涵蓋的列必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 合約：RLS 只讓呼叫者看到自己組織的合約
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org AND NOT org.is_handed_over('contract', c.id);
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_contract.status <> 'draft' THEN
    RETURN QUERY SELECT 'not_draft'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;

  RETURN QUERY SELECT * FROM org.register_co_owner_consent_core(
    v_org, v_party, p_id, p_contract_id, NULL, v_unit, p_kind, p_covered, p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name);
END
$function$;

-- 撤下共有人同意書：和同意書不存在相同
CREATE OR REPLACE FUNCTION org.withdraw_co_owner_consent(p_consent_id text)
 RETURNS TABLE(outcome text, object_key text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_consent org.co_owner_consents;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'org.withdraw_co_owner_consent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能撤下共有人同意書' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_consent FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org AND NOT org.is_handed_over('contract', c.contract_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id) THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END IF;

  -- 鎖的順序：先寫稽核事件取得組織自己的稽核鏈的鎖，再鎖項目列，最後寫事件。
  -- 鎖到項目列之後發現別人已經先結案時，丟自訂的錯誤，由下面的 EXCEPTION 回復這個子交易，回 not_pending。
  BEGIN
    PERFORM audit.append('co_owner_consent.withdraw', 'co_owner_consent', v_consent.id,
                         registry.co_owner_consent_ref(v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id));
    PERFORM 1 FROM registry.review_items r WHERE r.id = v_consent.id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org FOR UPDATE;
    IF EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id) THEN
      RAISE EXCEPTION '同意書已經有事件' USING ERRCODE = 'X0227';
    END IF;
    INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by)
    VALUES (v_org, v_consent.id, v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id, v_consent.seq, 'withdrawn', 'member', v_party);
    UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_party, resolution = 'withdrawn'
     WHERE r.id = v_consent.id AND r.type = 'co_owner_consent' AND r.status = 'open';
  EXCEPTION WHEN SQLSTATE 'X0227' OR unique_violation THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END;
  RETURN QUERY SELECT 'withdrawn'::text, v_consent.object_key;
END
$function$;

-- 共有人線上同意的簽署要求：零列
CREATE OR REPLACE FUNCTION org.list_consent_sign_requests(p_contract_id text, p_request_id text, p_rental_unit_id text)
 RETURNS TABLE(sign_request_id text, holder_masked text, status text, end_reason text, created_at timestamp with time zone, link_expires_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'org', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能讀同意簽署要求' USING ERRCODE = '42501';
  END IF;
  IF NOT (
    (p_contract_id IS NOT NULL AND p_request_id IS NULL AND p_rental_unit_id IS NULL)
    OR (p_contract_id IS NULL AND p_request_id IS NOT NULL AND p_rental_unit_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION '綁定目標必須是合約，或委託申請加租賃單位，兩者只能填一種' USING ERRCODE = '22023';
  END IF;
  IF (p_contract_id IS NOT NULL AND p_contract_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$')
     OR (p_request_id IS NOT NULL AND (p_request_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' OR p_rental_unit_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$')) THEN
    RAISE EXCEPTION '綁定目標的編號必須是 ULID' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
    SELECT r.id, r.covered_holder_masked, r.status, r.end_reason, r.created_at, r.link_expires_at
      FROM org.consent_sign_requests r
     WHERE r.org_id = v_org AND NOT org.is_handed_over('contract', r.contract_id)
       AND ((p_contract_id IS NOT NULL AND r.contract_id = p_contract_id)
         OR (p_request_id IS NOT NULL AND r.request_id = p_request_id AND r.rental_unit_id = p_rental_unit_id))
     ORDER BY r.created_at, r.id;
END
$function$;

-- 結束共有人線上同意的簽署要求：和要求不存在相同
CREATE OR REPLACE FUNCTION org.end_consent_sign_request(p_request_id text, p_outcome text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'org', 'pg_temp'
AS $function$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_status text;
  v_reason text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.end_consent_sign_request 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '要求編號必須是 ULID' USING ERRCODE = '22023';
  END IF;
  CASE p_outcome
    WHEN 'signed' THEN v_status := 'signed'; v_reason := NULL;
    WHEN 'electronic_refused' THEN v_status := 'paper_chosen'; v_reason := p_outcome;
    WHEN 'do_not_contact' THEN v_status := 'paper_chosen'; v_reason := p_outcome;
    WHEN 'provider_declined' THEN v_status := 'declined'; v_reason := p_outcome;
    WHEN 'expired' THEN v_status := 'expired'; v_reason := p_outcome;
    WHEN 'applicant_voided' THEN v_status := 'voided'; v_reason := p_outcome;
    WHEN 'task_creation_failed' THEN v_status := 'voided'; v_reason := p_outcome;
    WHEN 'row_has_pending_review' THEN v_status := 'failed'; v_reason := p_outcome;
    ELSE RAISE EXCEPTION '不認得的結束結果' USING ERRCODE = '22023';
  END CASE;

  UPDATE org.consent_sign_requests r
     SET status = v_status, end_reason = v_reason, ended_at = now()
   WHERE r.org_id = v_org AND r.id = p_request_id AND r.status = 'pending' AND NOT org.is_handed_over('contract', r.contract_id);
  IF FOUND THEN
    RETURN 'ended';
  END IF;
  IF EXISTS (SELECT 1 FROM org.consent_sign_requests r WHERE r.org_id = v_org AND r.id = p_request_id AND NOT org.is_handed_over('contract', r.contract_id)) THEN
    RETURN 'not_pending';
  END IF;
  RETURN 'not_found';
END
$function$;

-- 經紀委託底下的租約：委託案件或租約已交出去時零列
CREATE OR REPLACE FUNCTION org.brokering_tasks(p_mandate_case_id text)
 RETURNS TABLE(case_id text, case_state text, employment_id text, broker_name text, disclosure_status text, disclosure_file_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'org', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_row  record;
BEGIN
  IF v_prev = '' OR NOT EXISTS (
       SELECT 1 FROM registry.case_terms t WHERE t.case_id = p_mandate_case_id AND t.org_id = v_prev AND t.case_kind = 'letting_mandate')
     OR org.is_handed_over('case', p_mandate_case_id) THEN
    RETURN;
  END IF;
  FOR v_row IN
    SELECT l.case_id, l.org_id, t.state, a.employment_id AS employment, pa.display_name
      FROM registry.brokered_cases l
      JOIN registry.case_terms t ON t.case_id = l.case_id
      LEFT JOIN registry.brokering_assignments a ON a.case_id = l.case_id
      LEFT JOIN registry.practitioner_employments m ON m.id = a.employment_id
      LEFT JOIN registry.practitioners p ON p.id = m.practitioner_id
      LEFT JOIN control.parties pa ON pa.id = p.party_id
     WHERE l.mandate_case_id = p_mandate_case_id AND NOT org.is_handed_over('case', l.case_id)
     ORDER BY l.case_id DESC
  LOOP
    case_id := v_row.case_id;
    case_state := v_row.state;
    employment_id := v_row.employment;
    broker_name := v_row.display_name;
    PERFORM set_config('app.org_id', v_row.org_id, true);
    SELECT d.status, d.file_name INTO disclosure_status, disclosure_file_name
      FROM org.case_documents i JOIN org.documents d ON d.org_id = i.org_id AND d.id = i.document_id
     WHERE i.org_id = v_row.org_id AND i.case_id = v_row.case_id AND i.requirement_key = 'lease.property_disclosure';
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN NEXT;
  END LOOP;
END
$function$;
