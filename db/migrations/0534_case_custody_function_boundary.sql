-- 會依組織回答案件內容的函式套上同一條界線（#1593，規則在 0532）
--
-- 0532 關上的是網站直接讀寫的路。下列函式以擁有者的身分執行，不受 org_isolation 的那個條件限制，所以逐一自己問。
-- 每個函式都和之前相同，只多一個條件。沒有換手過的案件，回應不變。
--   交出去的案件，前一手得到的回應和案件（或合約）不存在相同。只有租賃單位的占用是例外：
--   前一手仍持有這個單位時，只看得到「有人占用」：不回案件編號，狀態固定，迄日是空的，直到案件結束。
--
-- 四種判斷：
--   org.is_handed_over      資料放在這個組織、已經交出去。擋寫入，以及只回答組織的函式。
--   org.is_closed_to_caller 同上，但目前的身分是案件成員時不擋。用在案件成員也會呼叫的函式：成員照自己的關係讀，和 member_read 相同。
--   org.ended_custody_of    這個組織經手過、今天不再經手，不論資料放在哪裡。
--   org.formerly_handled    第一種與第三種合在一起，用在依租賃單位查、會列出別的組織的案件的函式。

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

-- 問的是動作的組織：經手的組織切到別的組織處理案件時，看它自己經手過什麼（app.actor_org_id）。
-- p_host_org_id 是案件資料所在的組織。資料就放在目前的組織時，看 is_handed_over：經手的組織切過來處理時不擋。
CREATE FUNCTION org.formerly_handled(p_host_org_id text, p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_host_org_id = current_setting('app.org_id', true) THEN org.is_handed_over('case', p_case_id)
              ELSE coalesce(current_setting('app.operator_id', true), '') = '' AND coalesce((
                SELECT bool_and(u.ended_at IS NOT NULL) FROM org.case_custodies u
                 WHERE u.case_id = p_case_id
                   AND u.handler_org_id = coalesce(nullif(current_setting('app.actor_org_id', true), ''), nullif(current_setting('app.org_id', true), ''))), false) END
$$;
REVOKE ALL ON FUNCTION org.formerly_handled(text, text) FROM PUBLIC;

-- 寫一筆案件的稽核。案件交出去之後寫在現在的經手方的鏈，並帶案件編號；沒有交出去過時和直接呼叫 audit.append 相同。
-- 給沒有登入的連結與平台營運者用：他們不是案件成員，也不是系統工作，不能呼叫 org.act_for_current_handler。
-- 只給下面的定義者函式呼叫，app_rw 沒有權限。寫完把設定還原，後面的動作不會誤記在經手方。
CREATE FUNCTION org.append_case_audit(p_scope_kind text, p_scope_id text, p_action text, p_object_type text, p_object_id text, p_payload jsonb) RETURNS audit.event_ref
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prev_org  text := coalesce(current_setting('app.actor_org_id', true), '');
  v_prev_case text := coalesce(current_setting('app.actor_case_id', true), '');
  v_org       text := current_setting('app.org_id', true);
  v_case      text := org.case_of_record(p_scope_kind, p_scope_id);
  v_handler   text;
  v_event     audit.event_ref;
BEGIN
  SELECT u.handler_org_id INTO v_handler
    FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL AND u.handler_org_id <> u.org_id;
  IF v_handler IS NULL THEN
    RETURN audit.append(p_action, p_object_type, p_object_id, p_payload);
  END IF;
  PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  v_event := audit.append(p_action, p_object_type, p_object_id, p_payload);
  PERFORM set_config('app.actor_org_id', v_prev_org, true), set_config('app.actor_case_id', v_prev_case, true);
  RETURN v_event;
END
$$;
REVOKE ALL ON FUNCTION org.append_case_audit(text, text, text, text, text, jsonb) FROM PUBLIC;

-- 平台營運者進入組織的存取紀錄。和 0010 相同，只多一件事：有 app.actor_org_id 時寫在那個組織的鏈，並帶案件編號。
SET LOCAL ROLE audit_owner;
CREATE OR REPLACE FUNCTION audit.record_operator_access() RETURNS audit.event_ref
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_operator text := nullif(current_setting('app.operator_id', true), '');
  v_ticket   text := nullif(current_setting('app.ticket_id', true), '');
  v_case     text := nullif(current_setting('app.actor_case_id', true), '');
BEGIN
  IF v_org IS NULL OR v_operator IS NULL OR v_ticket IS NULL THEN
    RAISE EXCEPTION '營運者存取紀錄需要 app.org_id、app.operator_id 與 app.ticket_id';
  END IF;
  RETURN audit.write_event(audit.current_chain(), 'operator', v_operator, 'operator.access', 'org', v_org,
                           jsonb_build_object('ticket', v_ticket) || CASE WHEN v_case IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('caseId', v_case) END);
END
$$;
SET LOCAL ROLE app_owner;

-- 平台為了一筆案件資料進入組織（withTx 的 operator 脈絡帶 record）。案件交出去之後，存取紀錄寫在現在的經手方的鏈並帶案件編號；
-- 沒有交出去過、或那一筆不屬於任何案件時，和 audit.record_operator_access 相同。寫完把設定清空：營運者的交易開始時沒有這兩個設定。
-- 誰能呼叫：app_rw。寫什麼由資料庫讀交易的設定，沒有營運者身分與工單號就拒絕。
CREATE FUNCTION org.record_operator_access(p_scope_kind text, p_scope_id text) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_case    text := org.case_of_record(p_scope_kind, p_scope_id);
  v_handler text;
BEGIN
  SELECT u.handler_org_id INTO v_handler
    FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL AND u.handler_org_id <> u.org_id;
  IF v_handler IS NOT NULL THEN
    PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  END IF;
  PERFORM audit.record_operator_access();
  PERFORM set_config('app.actor_org_id', '', true), set_config('app.actor_case_id', '', true);
END
$$;
REVOKE ALL ON FUNCTION org.record_operator_access(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.record_operator_access(text, text) TO app_rw;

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
     AND NOT org.formerly_handled(h.case_org_id, h.case_id)
     AND (h.case_org_id = o.org
          OR EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = o.org AND p.rental_unit_id = p_unit_id AND p.source_request_id IS NULL))
   ORDER BY h.ended_on DESC, h.id DESC
$function$;

-- 租賃單位上的案件：交出去的不算自己的，不回案件編號。
-- 經手過、今天不再經手的組織只看得到「有人占用」：狀態固定是 active，迄日是空的。active 加空的迄日，在刊登資格裡就是「已出租」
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
  SELECT CASE WHEN w.own THEN f.case_id END, f.case_kind, CASE WHEN w.former THEN 'active' ELSE f.state END, CASE WHEN NOT w.former THEN f.term_end END, w.own, f.via
    FROM f CROSS JOIN o
    CROSS JOIN LATERAL (SELECT org.formerly_handled(f.org_id, f.case_id) AS former) h
    CROSS JOIN LATERAL (SELECT h.former, f.org_id = o.org AND NOT h.former AS own) w
   WHERE o.org IS NOT NULL AND f.state IN ('signing', 'active', 'move_out', 'settling')
     AND registry.org_holds_unit(p_unit_id)
   ORDER BY w.own DESC, f.case_id DESC
$function$;

-- 平台外或別的組織已出租：交出去的案件當成別的組織的。
-- 經手過、今天不再經手的組織，從簽署到結算都是「已出租」，和上面的函式相同，看不出進行到哪一步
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
                      CROSS JOIN LATERAL (SELECT org.formerly_handled(t.org_id, t.case_id) AS former) h
                      WHERE t.rental_unit_id = u.unit_id AND (t.org_id <> o.org OR h.former)
                        AND t.case_kind IN ('lease', 'master_lease')
                        AND (t.state IN ('active', 'move_out') OR (h.former AND t.state IN ('signing', 'settling')))) AS rented,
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

-- 比對規則和 0522 相同，只多一件事：重疊的那一件是這個組織經手過、今天不再經手的，重疊的迄日回空的。
-- 送簽前檢查與資料庫擋下的說明都讀這裡，說明因此只寫起日（「某日起已經有租約」）。
CREATE OR REPLACE FUNCTION registry.find_overlapping_terms(p_case_id text, p_case_kind text, p_unit_id text, p_start date, p_end date)
 RETURNS TABLE(other_case_id text, rule text, other_unit_id text, overlap_start date, overlap_end date, held boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT o.case_id, k.rule, o.rental_unit_id, lower(x.r),
         CASE WHEN NOT org.formerly_handled(o.org_id, o.case_id) THEN upper(x.r) - 1 END, o.held
    FROM (
      SELECT t.org_id, t.case_id, t.case_kind, t.rental_unit_id, t.term_start, registry.last_occupied_day(t) AS term_end, false AS held
        FROM registry.case_terms t
       WHERE registry.occupies_term(t.state) AND t.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
      UNION ALL
      SELECT (SELECT t.org_id FROM registry.case_terms t WHERE t.case_id = h.case_id LIMIT 1), h.case_id, h.case_kind, h.rental_unit_id, h.term_start, h.term_end, true
        FROM registry.case_term_holds h
       WHERE h.held_at > clock_timestamp() - org.sending_time_limit() AND h.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
    ) o
    JOIN registry.rental_units mu ON mu.id = p_unit_id
    JOIN registry.rental_units ou ON ou.id = o.rental_unit_id
    CROSS JOIN LATERAL (
      SELECT registry.occupied_range(o.term_start, o.term_end) * registry.occupied_range(p_start, p_end) AS r
    ) x
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN p_case_kind IN ('lease', 'sublease') AND o.case_kind = p_case_kind THEN
                 CASE WHEN o.rental_unit_id = p_unit_id OR (mu.unit_type = 'whole' AND ou.unit_type = 'whole') THEN 'same_unit'
                      WHEN mu.unit_type <> ou.unit_type THEN 'whole_sublet' END
               WHEN o.rental_unit_id <> p_unit_id THEN NULL
               WHEN o.case_kind = p_case_kind THEN 'same_kind'
               WHEN (p_case_kind, o.case_kind) IN (('lease', 'master_lease'), ('master_lease', 'lease')) THEN 'lease_master'
             END AS rule
    ) k
   WHERE o.case_id <> p_case_id
     AND k.rule IS NOT NULL
     AND NOT isempty(x.r)
   ORDER BY lower(x.r), o.case_id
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

-- 共有人同意書的檔案：和同意書不存在相同，也不寫讀取稽核。平台開啟交出去的案件的同意書時，讀取稽核記在現在的經手方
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
  PERFORM org.append_case_audit('contract', v_consent.contract_id, 'vault.read', 'co_owner_consent', v_consent.id,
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

-- 仲介成交的租約由哪個組織主辦：經紀委託或租約已交出去時和不存在相同。上傳不動產說明書先問這一個，所以一起被拒
CREATE OR REPLACE FUNCTION registry.brokered_case_org(p_case_id text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT b.org_id FROM registry.brokered_cases b
    JOIN registry.case_terms t ON t.case_id = b.case_id AND t.state = 'draft'
   WHERE b.case_id = p_case_id AND b.broker_org_id = nullif(current_setting('app.org_id', true), '')
     AND NOT org.is_handed_over('case', b.mandate_case_id) AND NOT org.is_handed_over('case', b.case_id) LIMIT 1
$function$;

-- 涵蓋一個單位的包租案件：交出去的不算自己的
CREATE OR REPLACE FUNCTION registry.caller_master_leases_covering(p_unit_id text)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
  SELECT DISTINCT m.case_id
    FROM registry.case_terms m
   WHERE m.case_kind = 'master_lease'
     AND m.org_id = nullif(current_setting('app.org_id', true), '')
     AND NOT org.is_handed_over('case', m.case_id)
     AND registry.master_lease_covers_unit(m.case_id, p_unit_id)
$function$;

-- 指派經紀人：經紀委託或租約已交出去時和不存在相同
CREATE OR REPLACE FUNCTION org.assign_broker(p_case_id text, p_employment_id text, p_by_party_id text, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'org', 'pg_temp'
AS $function$
DECLARE
  v_prev   text := coalesce(current_setting('app.org_id', true), '');
  v_case   registry.brokered_cases;
  v_seat   record;
BEGIN
  PERFORM control.require_clock_w(p_at, 'org.assign_broker');
  SELECT b.* INTO v_case FROM registry.brokered_cases b
    JOIN registry.case_terms t ON t.case_id = b.case_id AND t.state = 'draft'
   WHERE b.case_id = p_case_id AND b.broker_org_id = v_prev
     AND NOT org.is_handed_over('case', b.mandate_case_id) AND NOT org.is_handed_over('case', b.case_id) LIMIT 1;
  SELECT m.id, m.entity_id, p.party_id INTO v_seat
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id AND p.certificate_kind = 'real_estate_broker' AND p.state = 'verified'
    JOIN registry.practice_entities e ON e.id = m.entity_id AND e.org_id = v_prev
    JOIN registry.practice_licenses l ON l.entity_id = e.id AND l.kind = 'brokerage' AND l.state = 'verified'
   WHERE m.id = p_employment_id AND m.state = 'verified' AND (m.ended_on IS NULL OR m.ended_on >= (p_at AT TIME ZONE 'Asia/Taipei')::date);
  IF v_case.case_id IS NULL OR v_seat.id IS NULL THEN
    RAISE EXCEPTION '不能指派經紀人' USING ERRCODE = '42501';
  END IF;
  INSERT INTO registry.brokering_assignments (case_id, org_id, broker_org_id, mandate_case_id, entity_id, employment_id, assigned_by, assigned_at)
  VALUES (v_case.case_id, v_case.org_id, v_prev, v_case.mandate_case_id, v_seat.entity_id, v_seat.id, p_by_party_id, p_at)
  ON CONFLICT (case_id) DO UPDATE SET entity_id = excluded.entity_id, employment_id = excluded.employment_id,
    assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at;

  PERFORM set_config('app.org_id', v_case.org_id, true);
  DELETE FROM org.case_members m WHERE m.org_id = v_case.org_id AND m.case_id = v_case.case_id AND m.relation = 'broker' AND m.slot = 'lease.broker';
  INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id)
  VALUES (registry.new_ulid(), v_case.org_id, v_case.case_id, v_seat.party_id, 'broker', 'lease.broker', v_seat.entity_id, v_seat.id);
  PERFORM set_config('app.org_id', v_prev, true);
END
$function$;

-- 標記申請的合約已送出：案件已交出去時和不存在相同
CREATE OR REPLACE FUNCTION registry.mark_request_contract_sent(p_request_id text, p_case_id text, p_now timestamp with time zone)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_req   registry.mandate_requests;
  v_case  registry.request_cases;
BEGIN
  PERFORM control.note_demo_write('registry.mark_request_contract_sent', p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.mark_request_contract_sent 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_case FROM registry.request_cases c WHERE c.case_id = p_case_id AND c.request_id = p_request_id AND c.org_id = v_org AND NOT org.is_handed_over('case', c.case_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.case_kind IS DISTINCT FROM registry.request_primary_case_kind(v_req.kind) THEN
    RETURN QUERY SELECT 'not_primary_case'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'accepted' THEN
    RETURN QUERY SELECT 'not_accepted'::text;
    RETURN;
  END IF;
  IF v_req.contract_sent_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_marked'::text;
    RETURN;
  END IF;
  IF v_case.state NOT IN ('signing', 'active') THEN
    RETURN QUERY SELECT 'case_not_sent'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r SET contract_sent_at = p_now WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'marked'::text;
END
$function$;

-- 申請隨案件生效而完成：案件已交出去時和不存在相同
CREATE OR REPLACE FUNCTION registry.complete_request_for_case(p_request_id text, p_case_id text, p_now timestamp with time zone)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_req      registry.mandate_requests;
  v_case     registry.request_cases;
  v_state    text;
  v_contract text;
BEGIN
  PERFORM control.note_demo_write('registry.complete_request_for_case', p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.complete_request_for_case 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_case FROM registry.request_cases c WHERE c.case_id = p_case_id AND c.request_id = p_request_id AND c.org_id = v_org AND NOT org.is_handed_over('case', c.case_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.case_kind IS DISTINCT FROM registry.request_primary_case_kind(v_req.kind) THEN
    RETURN QUERY SELECT 'not_primary_case'::text;
    RETURN;
  END IF;
  IF v_req.status = 'completed' THEN
    RETURN QUERY SELECT 'already_completed'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'accepted' THEN
    RETURN QUERY SELECT 'not_accepted'::text;
    RETURN;
  END IF;

  -- org.cases 與 org.contracts 有 FORCE RLS，呼叫者脈絡是這個組織，所以只看得到自己的列。org_id 再明確比對一次
  SELECT k.state, org.case_contract_id(k.org_id, k.id) INTO v_state, v_contract
    FROM org.cases k WHERE k.id = p_case_id AND k.org_id = v_org AND k.source_request_id = p_request_id;
  IF v_state IS DISTINCT FROM 'active' OR v_contract IS NULL
     OR NOT EXISTS (SELECT 1 FROM org.contracts ct WHERE ct.org_id = v_org AND ct.id = v_contract AND ct.status = 'completed') THEN
    RETURN QUERY SELECT 'contract_not_completed'::text;
    RETURN;
  END IF;

  -- 住宅包租申請與委託租賃申請。還有單位沒有案件涵蓋時，申請維持已接受，讓那些單位仍然能擬約（MIL-266）。
  -- 還在等的單位：申請現在對它有效（屋主仍持有），而且沒有這份申請的包租案件涵蓋它。
  -- 涵蓋：案件狀態不是草稿或已中止。已送簽、生效、已結束的案件都算涵蓋（已送簽的案件靠自己的狀態維持有效）。
  -- 委託管理申請不在這裡等：一份委託管理合約涵蓋申請的所有單位。
  IF v_req.kind IN ('master_lease', 'letting_mandate') AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = p_request_id
          AND registry.request_valid_for_unit(p_request_id, mu.rental_unit_id)
          AND NOT EXISTS (
            SELECT 1 FROM registry.request_cases c
             WHERE c.request_id = p_request_id
               AND c.case_kind = registry.request_primary_case_kind(v_req.kind)
               AND (c.rental_unit_id = mu.rental_unit_id
                    OR EXISTS (SELECT 1 FROM registry.request_case_units u WHERE u.case_id = c.case_id AND u.rental_unit_id = mu.rental_unit_id))
               AND c.state NOT IN ('draft', 'aborted'))) THEN
    -- 合約已經送出並簽完，接受之後 30 天的期限不再適用。沒有標記過送出時在這裡補上，否則申請會在等其他單位時失效
    UPDATE registry.mandate_requests r SET contract_sent_at = coalesce(r.contract_sent_at, p_now) WHERE r.id = p_request_id;
    RETURN QUERY SELECT 'units_pending'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'completed', contract_sent_at = coalesce(r.contract_sent_at, p_now)
   WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'completed'::text;
END
$function$;

-- 通知屋主委託已結束：案件已交出去時和不存在相同
CREATE OR REPLACE FUNCTION registry.notify_mandate_ended(p_case_id text, p_notification_id text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_case    registry.request_cases;
  v_owner   text;
  v_party   text;
  v_link    text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_mandate_ended 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_case FROM registry.request_cases c
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind IN ('management', 'letting_mandate') AND NOT org.is_handed_over('case', c.case_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.state NOT IN ('terminated', 'expired') THEN
    RETURN QUERY SELECT 'not_ended'::text;
    RETURN;
  END IF;
  SELECT r.owner_org_id, r.submitted_by_party_id INTO v_owner, v_party
    FROM registry.mandate_requests r
   WHERE r.id = v_case.request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id;
  PERFORM set_config('app.org_id', v_owner, true);
  IF EXISTS (SELECT 1 FROM org.notifications n WHERE n.org_id = v_owner AND n.kind = 'mandate.ended' AND n.link_path = v_link) THEN
    PERFORM set_config('app.org_id', v_org, true);
    RETURN QUERY SELECT 'already_notified'::text;
    RETURN;
  END IF;
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_owner, v_party, 'mandate.ended',
          CASE v_case.case_kind WHEN 'management' THEN '委託管理已結束' ELSE '委託租賃已結束' END,
          CASE v_case.case_kind
            WHEN 'management' THEN '受託的業者不能再代你操作。底下有進行中的代管租賃案件時，請在各案件按「結束此案件」。'
            ELSE '經紀業者不能再刊登這個租賃單位，刊登已自動下架。' END,
          v_link);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$function$;

-- 請委託人填資料的通知：案件已交出去時和不存在相同
CREATE OR REPLACE FUNCTION registry.notify_mandator_fill_contact(p_case_id text, p_notification_id text)
 RETURNS TABLE(outcome text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_case     registry.request_cases;
  v_owner    text;
  v_party    text;
  v_proxy    boolean;
  v_fields   jsonb;
  v_link     text;
  v_kind     text;
  v_inserted integer;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_mandator_fill_contact 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_case FROM registry.request_cases c
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind = 'management' AND NOT org.is_handed_over('case', c.case_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT r.owner_org_id, r.submitted_by_party_id, r.proxy_owner IS NOT NULL INTO v_owner, v_party, v_proxy
    FROM registry.mandate_requests r
   WHERE r.id = v_case.request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_proxy THEN
    RETURN QUERY SELECT 'proxy_owner'::text;
    RETURN;
  END IF;

  -- 案件目前的合約必須是草稿；三項至少有一項還沒填，或範本 v3 起委託人還沒有電子通知的選擇紀錄
  SELECT c.fields INTO v_fields FROM org.contracts c
   WHERE c.org_id = v_org AND c.contract_type = 'management' AND c.status = 'draft'
     AND c.id = org.case_contract_id(v_org, p_case_id);
  IF NOT FOUND
     OR (NOT EXISTS (
           SELECT 1 FROM unnest(ARRAY['registeredAddress', 'mailingAddress', 'phone']) AS k(key)
            WHERE btrim(coalesce(v_fields -> 'mandatorContact' ->> k.key, '')) = '')
         AND NOT (coalesce(CASE WHEN jsonb_typeof(v_fields -> 'templateVersion') = 'number' THEN (v_fields ->> 'templateVersion')::numeric END, 1) >= 3
                  AND jsonb_typeof(v_fields #> ARRAY['managementTerms', 'electronicNotice', 'mandator', 'partyId']) IS DISTINCT FROM 'string')) THEN
    RETURN QUERY SELECT 'not_needed'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id;
  PERFORM set_config('app.org_id', v_owner, true);
  IF EXISTS (SELECT 1 FROM org.notifications n
              WHERE n.org_id = v_owner AND n.link_path = v_link AND n.read_at IS NULL
                AND n.kind IN ('mandate.fill_contact', 'mandate.fill_contact_again')) THEN
    PERFORM set_config('app.org_id', v_org, true);
    RETURN QUERY SELECT 'already_notified'::text;
    RETURN;
  END IF;
  v_kind := CASE WHEN EXISTS (SELECT 1 FROM org.notifications n
                               WHERE n.org_id = v_owner AND n.link_path = v_link AND n.kind = 'mandate.fill_contact')
                 THEN 'mandate.fill_contact_again' ELSE 'mandate.fill_contact' END;
  IF v_kind = 'mandate.fill_contact' THEN
    INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
    VALUES (p_notification_id, v_owner, v_party, v_kind,
            '請填寫委託人資料',
            '代管業者已擬定委託管理合約。請填寫委託人的戶籍地址、通訊地址與聯絡電話，並選擇是否同意以電子方式收受通知。完成後，代管業者才能送簽。',
            v_link)
    ON CONFLICT (org_id, kind, link_path) WHERE kind = 'mandate.fill_contact' DO NOTHING;
  ELSE
    INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
    VALUES (p_notification_id, v_owner, v_party, v_kind,
            '代管業者再次請你填寫委託人資料',
            '委託管理合約還在等你處理：填寫委託人的戶籍地址、通訊地址與聯絡電話，並選擇是否同意以電子方式收受通知。完成後，代管業者才能送簽。',
            v_link)
    ON CONFLICT (org_id, kind, link_path) WHERE kind = 'mandate.fill_contact_again' AND read_at IS NULL DO NOTHING;
  END IF;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT CASE WHEN v_inserted > 0 THEN 'notified' ELSE 'already_notified' END::text;
END
$function$;

-- 次承租人用連結下載附件二：下載的稽核寫在現在的經手方
CREATE OR REPLACE FUNCTION org.open_sublease_consent_link(p_code_hash text, p_download boolean)
 RETURNS TABLE(practice_name text, property_address text, object_key text, sha256 text, file_name text, content_type text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_limit constant integer := 20;
  v_org text;
  v_id  text;
  v_row record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.open_sublease_consent_link 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.delivery_id INTO v_org, v_id FROM control.sublease_consent_link_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT o.name AS practice_name, coalesce(d.field_values #>> '{units,0,address}', '') AS property_address, v.case_id,
         f.object_key, f.sha256, f.file_name, f.content_type
    INTO v_row
    FROM org.sublease_consent_deliveries v
    JOIN control.orgs o ON o.id = v.org_id
    JOIN org.documents d ON d.org_id = v.org_id AND d.id = v.document_id AND d.status = 'completed'
    JOIN org.sign_tasks t ON t.org_id = d.org_id AND t.subject_type = d.document_type AND t.subject_id = d.id
    JOIN org.sign_task_files f ON f.org_id = t.org_id AND f.sign_task_id = t.id
   -- 收件人是否更換直接比對這一列：等鎖的時候業者更正了 email，取得鎖之後會重新比對，不給舊收件人檔案
   WHERE v.org_id = v_org AND v.id = v_id AND v.code_hash = p_code_hash AND v.recipient_ended_at IS NULL
     AND org.sublease_consent_delivery_valid(v.org_id, v.id)
     AND v.link_revoked_at IS NULL AND now() < v.link_expires_at AND v.download_count < v_limit
     AND f.kind = 'signed_pdf' AND f.status = 'saved' AND f.object_key IS NOT NULL AND f.sha256 IS NOT NULL
   ORDER BY f.saved_at DESC LIMIT 1
     FOR UPDATE OF v;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  IF p_download THEN
    UPDATE org.sublease_consent_deliveries v SET download_count = v.download_count + 1 WHERE v.org_id = v_org AND v.id = v_id;
    PERFORM org.append_case_audit('case', v_row.case_id, 'sublease_consent_delivery.download', 'case', v_row.case_id, jsonb_build_object('delivery_id', v_id));
  END IF;
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.practice_name, v_row.property_address, v_row.object_key, v_row.sha256, v_row.file_name, v_row.content_type;
END
$function$;

-- 對方用確認連結讀紙本掃描：讀取的稽核寫在現在的經手方
CREATE OR REPLACE FUNCTION org.read_paper_scan(p_code_hash text)
 RETURNS TABLE(object_key text, sha256 text, byte_size bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  -- 每個確認連結最多讀 20 次
  v_limit constant integer := 20;
  v_org text;
  v_cid text;
  v_row record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.read_paper_scan 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.confirmation_id INTO v_org, v_cid
    FROM control.paper_confirmation_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT ps.id AS signing_id, ps.sign_task_id, ps.scan_key, ps.scan_sha256, ps.scan_byte_size, c.scan_read_count INTO v_row
    FROM org.paper_confirmations c
    JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
    JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     AND c.revoked_at IS NULL AND c.outcome IS NULL AND now() < c.expires_at
     AND t.provider = 'paper' AND t.status = 'in_progress'
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  -- 已讀滿上限：與無效連結相同，零列，不計數，不寫稽核事件
  IF v_row.scan_read_count >= v_limit THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  UPDATE org.paper_confirmations c SET scan_read_count = c.scan_read_count + 1 WHERE c.org_id = v_org AND c.id = v_cid;
  PERFORM org.append_case_audit('sign_task', v_row.sign_task_id, 'vault.read', 'paper_signing', v_row.signing_id,
                       jsonb_build_object('confirmation_id', v_cid, 'reader', 'counterparty'));
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.scan_key, v_row.scan_sha256, v_row.scan_byte_size;
END
$function$;

-- 平台核對共有人同意書：判定的稽核寫在現在的經手方
CREATE OR REPLACE FUNCTION registry.decide_co_owner_consent(p_consent_id text, p_verdict text, p_reject_reason text, p_is_template boolean, p_sign_lease boolean, p_sign_pii boolean, p_no_id_number boolean, p_grants_lease boolean, p_template_version text, p_period_start date, p_period_end date, p_scope_note text)
 RETURNS TABLE(outcome text, detail text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_op     text := registry.assert_platform_operator();
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_item   registry.review_items;
  v_c      org.co_owner_consents;
  v_re     jsonb;
  v_note   text := nullif(btrim(coalesce(p_scope_note, '')), '');
  v_grants boolean;
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.is_platform) THEN
    RAISE EXCEPTION 'registry.decide_co_owner_consent 必須在登錄方組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_consent_id IS NULL OR p_verdict IS NULL OR p_verdict NOT IN ('verify', 'reject') THEN
    RAISE EXCEPTION '判定必須是 verify 或 reject，並帶同意書 ID' USING ERRCODE = '22023';
  END IF;
  IF p_verdict = 'reject' THEN
    IF p_reject_reason IS NULL OR p_reject_reason NOT IN (
         'not_platform_template', 'missing_lease_signature', 'missing_pii_signature', 'contains_id_number_or_copy',
         'address_mismatch', 'covered_rows_mismatch', 'unreadable', 'management_no_lease_grant') THEN
      RAISE EXCEPTION '退回必須帶固定的原因碼' USING ERRCODE = '22023';
    END IF;
    IF p_is_template IS NOT NULL OR p_sign_lease IS NOT NULL OR p_sign_pii IS NOT NULL OR p_no_id_number IS NOT NULL OR p_grants_lease IS NOT NULL
       OR p_template_version IS NOT NULL OR p_period_start IS NOT NULL OR p_period_end IS NOT NULL OR p_scope_note IS NOT NULL THEN
      RAISE EXCEPTION '退回不收核對結果、期間與範圍備註' USING ERRCODE = '22023';
    END IF;
  ELSIF p_reject_reason IS NOT NULL THEN
    RAISE EXCEPTION '通過不帶退回原因' USING ERRCODE = '22023';
  END IF;

  -- 先鎖項目列。撤下、失效與另一位營運者的判定都先鎖它，所以同一份同意書只有一個動作成功
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_consent_id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.status <> 'open' OR EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_c.id) THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
    RETURN;
  END IF;

  IF p_verdict = 'reject' THEN
    BEGIN
      INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by, reject_reason)
      VALUES (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, v_c.seq, 'rejected', 'operator', v_op, p_reject_reason);
    EXCEPTION WHEN unique_violation THEN
      RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
      RETURN;
    END;
    UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'mismatch' WHERE r.id = v_item.id;
    PERFORM org.append_case_audit('contract', v_c.contract_id, 'co_owner_consent.reject', 'co_owner_consent', v_c.id,
                         registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                         || jsonb_build_object('kind', v_c.kind, 'reason_code', p_reject_reason));
    RETURN QUERY SELECT 'rejected'::text, NULL::text;
    RETURN;
  END IF;

  -- 通過：先檢查營運者填的核對結果
  v_grants := CASE v_c.kind WHEN 'consent_letter' THEN true ELSE p_grants_lease END;
  IF v_c.kind = 'consent_letter' THEN
    IF p_template_version IS NULL OR p_template_version !~ '^[A-Za-z0-9._-]{1,32}$' THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'template_version'::text; RETURN;
    ELSIF p_is_template IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'not_template'::text; RETURN;
    ELSIF p_sign_lease IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'sign_lease'::text; RETURN;
    ELSIF p_sign_pii IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'sign_pii'::text; RETURN;
    END IF;
  ELSIF p_grants_lease IS DISTINCT FROM true THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'no_lease_grant'::text; RETURN;
  ELSIF p_template_version IS NOT NULL AND p_template_version !~ '^[A-Za-z0-9._-]{1,32}$' THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'template_version'::text; RETURN;
  END IF;
  IF p_no_id_number IS DISTINCT FROM true THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'id_number'::text; RETURN;
  END IF;
  IF (p_period_start IS NOT NULL AND p_period_start < DATE '2000-01-01') OR (p_period_end IS NOT NULL AND p_period_end > DATE '2100-12-31')
     OR (p_period_start IS NOT NULL AND p_period_end IS NOT NULL AND p_period_start > p_period_end) THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'period'::text; RETURN;
  END IF;
  IF p_scope_note IS NOT NULL AND (v_note IS NULL OR length(p_scope_note) > 200 OR p_scope_note ~ '[A-Za-z][12][0-9]{8}') THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'note'::text; RETURN;
  END IF;

  -- 自己重驗，不信任同意書列的欄位
  v_re := registry.co_owner_consent_recheck(v_org, v_c.id);
  IF v_re ->> 'problem' IS NOT NULL THEN
    RETURN QUERY SELECT CASE WHEN v_re ->> 'problem' = 'not_found' THEN 'not_found' ELSE v_re ->> 'problem' END, NULL::text;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO registry.co_owner_consent_resolutions
      (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by,
       template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease, period_start, period_end, scope_note)
    VALUES
      (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, v_c.seq, 'verified', 'operator', v_op,
       p_template_version, p_is_template, p_sign_lease, p_sign_pii, p_no_id_number, v_grants, p_period_start, p_period_end, v_note);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
    RETURN;
  END;
  UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'match' WHERE r.id = v_item.id;
  PERFORM org.append_case_audit('contract', v_c.contract_id, 'co_owner_consent.verify', 'co_owner_consent', v_c.id,
                       registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                       || jsonb_build_object('kind', v_c.kind, 'covered_count', cardinality(v_c.covered_row_nos), 'template_version', p_template_version));
  RETURN QUERY SELECT 'verified'::text, NULL::text;
END
$function$;

-- 平台結束共有人同意書：稽核寫在現在的經手方
CREATE OR REPLACE FUNCTION registry.end_co_owner_consent(p_consent_id text, p_reason text, p_requested_on date)
 RETURNS TABLE(outcome text, after_signing boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_op       text := registry.assert_platform_operator();
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_c        org.co_owner_consents;
  v_contract org.contracts;
  v_request  registry.mandate_requests;
  v_status   text;
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.is_platform) THEN
    RAISE EXCEPTION 'registry.end_co_owner_consent 必須在登錄方組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_consent_id IS NULL OR p_reason IS NULL OR p_reason NOT IN ('lease_consent_withdrawn', 'pii_consent_withdrawn') THEN
    RAISE EXCEPTION '失效必須帶同意書 ID 與固定的原因碼' USING ERRCODE = '22023';
  END IF;
  IF p_requested_on IS NULL OR p_requested_on < DATE '2000-01-01' OR p_requested_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '請求日期必須是今天（臺北時間）或更早' USING ERRCODE = '22023';
  END IF;

  -- 先鎖項目列，順序同 decide 與撤下。沒有項目的同意書不可能有通過事件，所以不會走到這裡之後
  PERFORM 1 FROM registry.review_items r WHERE r.id = p_consent_id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org FOR UPDATE;
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.co_owner_consent_resolutions r
     WHERE r.org_id = v_org AND r.consent_id = v_c.id AND r.outcome = 'verified' AND r.resolver_kind = 'operator'
  ) THEN
    RETURN QUERY SELECT 'not_verified'::text, NULL::boolean;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.co_owner_consent_endings n WHERE n.org_id = v_org AND n.consent_id = v_c.id) THEN
    RETURN QUERY SELECT 'already_ended'::text, NULL::boolean;
    RETURN;
  END IF;
  IF v_c.contract_id IS NOT NULL THEN
    SELECT k.* INTO v_contract FROM org.contracts k WHERE k.id = v_c.contract_id AND k.org_id = v_org;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
      RETURN;
    END IF;
    v_status := v_contract.status;
  ELSE
    SELECT r.* INTO v_request FROM registry.mandate_requests r WHERE r.id = v_c.request_id AND r.owner_org_id = v_org;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
      RETURN;
    END IF;
    v_status := 'request_' || v_request.status;
  END IF;

  BEGIN
    INSERT INTO registry.co_owner_consent_endings (org_id, consent_id, contract_id, request_id, rental_unit_id, reason_code, requested_on, contract_status, ended_by)
    VALUES (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, p_reason, p_requested_on, v_status, v_op);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_ended'::text, NULL::boolean;
    RETURN;
  END;
  PERFORM org.append_case_audit('contract', v_c.contract_id, 'co_owner_consent.end', 'co_owner_consent', v_c.id,
                       registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                       || jsonb_build_object('reason_code', p_reason, 'contract_status', v_status));
  RETURN QUERY SELECT 'ended'::text, v_status IN ('completed', 'request_completed');
END
$function$;

-- ============================================================================
-- 案件結束時寫回資產（0481）

-- 經手過、今天不再經手的組織。呼叫前 app.org_id 必須是資料所在的組織。沒有換手過時是空的。
CREATE FUNCTION org.former_handlers(p_case_id text) RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(array_agg(f.handler_org_id), '{}')
    FROM (SELECT u.handler_org_id FROM org.case_custodies u
           WHERE u.org_id = current_setting('app.org_id', true) AND u.case_id = p_case_id
           GROUP BY u.handler_org_id HAVING bool_and(u.ended_at IS NOT NULL)) f
$$;
REVOKE ALL ON FUNCTION org.former_handlers(text) FROM PUBLIC;

-- 和 0481 相同，只多一個條件：經手過、今天不再經手的組織，點交內容不寫回它的動產。
-- 否則前一手從自己的動產看得到換手之後的點交內容。
CREATE OR REPLACE FUNCTION registry.write_back_on_case_end()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
AS $function$
DECLARE
  v_org     text := NEW.org_id;
  v_prev    text := coalesce(current_setting('app.org_id', true), '');
  v_kind    text;
  v_start   date;
  v_end     date;
  v_ended   date := (NEW.occurred_at AT TIME ZONE 'Asia/Taipei')::date;
  v_reason  text;
  v_text    text;
  v_moveout jsonb;
  v_units   text[];
  v_rows    jsonb;
  v_owners  text[];
  v_row     jsonb;
  v_movable text;
  v_cond    text;
  v_target  text;
  v_former  text[];
BEGIN
  -- 讀寫案件所在的組織。事件在這個組織寫入，脈絡本來就是它，這裡明寫一次
  PERFORM set_config('app.org_id', v_org, true);

  SELECT k.case_kind, k.term_start, k.term_end INTO v_kind, v_start, v_end
    FROM org.cases k WHERE k.org_id = v_org AND k.id = NEW.case_id;
  IF v_kind IS NULL THEN
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN NULL;
  END IF;

  IF NEW.type = 'handed_over' THEN
    v_reason := 'handover';
  ELSIF NEW.payload ->> 'via' = 'owner_release' THEN
    v_reason := 'owner_release';
  ELSIF NEW.payload ->> 'endSource' = 'renewal' THEN
    v_reason := 'renewal';
  ELSIF NEW.to_state = 'expired' THEN
    v_reason := 'expiry';
  ELSIF NEW.to_state = 'terminated' THEN
    v_reason := 'early_termination';
    v_text := nullif(btrim(left(NEW.payload ->> 'reason', 200)), '');
  ELSE
    SELECT e.payload INTO v_moveout FROM org.case_events e
     WHERE e.org_id = v_org AND e.case_id = NEW.case_id AND e.type = 'move_out_started'
     ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1;
    v_reason := CASE v_moveout ->> 'endReason' WHEN 'expiry' THEN 'expiry' WHEN 'early_termination' THEN 'early_termination' ELSE 'unspecified' END;
    IF v_reason = 'early_termination' THEN
      v_text := nullif(btrim(left(v_moveout ->> 'endReasonText', 200)), '');
      IF (v_moveout ->> 'terminationDate') ~ '^\d{4}-\d{2}-\d{2}$' THEN
        v_end := (v_moveout ->> 'terminationDate')::date;
      END IF;
    END IF;
  END IF;

  SELECT coalesce(array_agg(DISTINCT t.rental_unit_id), ARRAY[]::text[]) INTO v_units
    FROM org.case_targets t WHERE t.org_id = v_org AND t.case_id = NEW.case_id AND t.rental_unit_id IS NOT NULL;

  INSERT INTO registry.rental_unit_history (id, rental_unit_id, case_org_id, case_id, case_kind, period_start, period_end, ended_on, end_reason, end_reason_text)
  SELECT registry.new_ulid(), u, v_org, NEW.case_id, v_kind, v_start, v_end, v_ended, v_reason, v_text
    FROM unnest(v_units) AS u
  ON CONFLICT (case_org_id, case_id, rental_unit_id) DO NOTHING;

  IF NEW.to_state = 'closed' AND v_kind IN ('lease', 'master_lease', 'sublease') THEN
    SELECT r.equipment_rows INTO v_rows FROM org.inspection_records r
     WHERE r.org_id = v_org AND r.case_id = NEW.case_id AND r.kind = 'move_out' AND r.state IN ('confirmed', 'deemed_completed');
    IF v_rows IS NOT NULL AND jsonb_array_length(v_rows) > 0 THEN
      v_former := org.former_handlers(NEW.case_id);
      -- 屋主的組織：這個業者在這些租賃單位的委託申請的屋主，加上持有這些物件的組織。先整批讀出來，再切換組織脈絡寫入
      SELECT coalesce(array_agg(DISTINCT o), ARRAY[]::text[]) INTO v_owners FROM (
        SELECT r.owner_org_id AS o
          FROM registry.mandate_requests r
          JOIN registry.mandate_request_units mu ON mu.request_id = r.id
         WHERE r.practice_org_id = v_org AND mu.rental_unit_id = ANY (v_units) AND r.owner_org_id IS NOT NULL
        UNION
        SELECT h.org_id
          FROM registry.rental_units ru
          JOIN registry.live_holdings h ON h.asset_id = ru.anchor_id
         WHERE ru.id = ANY (v_units)
      ) x WHERE o IS NOT NULL AND o <> v_org AND o <> ALL (v_former);

      FOR v_row IN SELECT e FROM jsonb_array_elements(v_rows) AS x(e)
      LOOP
        CONTINUE WHEN coalesce((v_row ->> 'notInUnit')::boolean, false);
        CONTINUE WHEN v_row ? 'current' AND jsonb_typeof(v_row -> 'current') = 'null';
        v_movable := coalesce(v_row -> 'current' ->> 'movableId', v_row ->> 'movableId');
        v_cond := btrim(coalesce(v_row ->> 'condition', ''));
        CONTINUE WHEN v_movable IS NULL OR v_cond = '';
        IF btrim(coalesce(v_row ->> 'note', '')) <> '' THEN
          v_cond := v_cond || '：' || btrim(v_row ->> 'note');
        END IF;
        v_cond := left(v_cond, 100);
        IF v_row ->> 'provider' = 'owner' THEN
          FOREACH v_target IN ARRAY v_owners
          LOOP
            PERFORM set_config('app.org_id', v_target, true);
            UPDATE org.movables m SET condition_note = v_cond
             WHERE m.org_id = v_target AND m.id = v_movable AND m.status = 'in_use' AND m.rental_unit_id = ANY (v_units);
          END LOOP;
          PERFORM set_config('app.org_id', v_org, true);
        ELSIF v_org <> ALL (v_former) THEN
          UPDATE org.movables m SET condition_note = v_cond
           WHERE m.org_id = v_org AND m.id = v_movable AND m.status = 'in_use';
        END IF;
      END LOOP;
    END IF;
  END IF;

  PERFORM set_config('app.org_id', v_prev, true);
  RETURN NULL;
END
$function$;
