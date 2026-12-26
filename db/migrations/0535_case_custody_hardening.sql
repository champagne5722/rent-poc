-- 開放換手之前補齊的防線（#1594 的第 1 張 PR，修訂 ADR-0122 決議 4、6）
--
-- 這一版不寫入任何換手。沒有換過手的案件，行為和之前相同。
--
-- 上鎖的固定順序：經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈。同一類有好幾筆時依編號。
-- - 寫入案件的交易在寫任何東西之前，對還沒結束的那一筆經手紀錄取共享鎖（FOR SHARE），到提交才放開。
-- - 換手更新同一筆，所以會等寫入的交易提交；反過來，換手先開始時，寫入等它提交後重新查一次。
-- - 只讀的請求不取鎖。

-- ============================================================================
-- 1. 換手與寫入鎖同一筆經手紀錄

-- 和 org.handled_case_org 相同（誰能問、回什麼），另外鎖住那一筆到交易結束。給接下來要寫入案件的交易用。
-- 等到鎖之後，資料庫用最新的內容重查條件：案件已經換手時查不到，回 NULL，和從來沒有經手過相同。
-- 誰能呼叫：app_rw。
CREATE FUNCTION org.lock_handled_case(p_org_id text, p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_org    text := org.handled_case_org(p_org_id, p_case_id);
  v_locked boolean;
BEGIN
  IF v_org IS NULL THEN
    RETURN NULL;
  END IF;
  -- 取鎖要通過寫入的政策，只有在資料所在組織的脈絡才行
  PERFORM set_config('app.org_id', v_org, true);
  PERFORM 1 FROM org.case_custodies u
    WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.handler_org_id = p_org_id AND u.ended_at IS NULL
    FOR SHARE;
  v_locked := FOUND;
  PERFORM set_config('app.org_id', previous, true);
  RETURN CASE WHEN v_locked THEN v_org END;
END
$$;
REVOKE ALL ON FUNCTION org.lock_handled_case(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_handled_case(text, text) TO app_rw;

-- 鎖住案件還沒結束的那一筆經手紀錄，回現在的經手方。沒有經手紀錄（不屬於案件、案件不存在）時回 NULL，不鎖任何東西。
-- 換手先開始時：等到之後，原來那一筆已經有迄日，新的一筆不在這個陳述式的快照裡，所以再查一次。
-- 呼叫前 app.org_id 必須是資料所在的組織。只給下面的定義者函式呼叫，app_rw 沒有權限：它會說出經手方是誰。
CREATE FUNCTION org.lock_current_handler(p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_handler text;
BEGIN
  LOOP
    SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL FOR SHARE;
    EXIT WHEN FOUND OR NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL);
  END LOOP;
  RETURN v_handler;
END
$$;
REVOKE ALL ON FUNCTION org.lock_current_handler(text) FROM PUBLIC;

-- 和 org.lock_handled_case 相同，但呼叫端手上只有合約或同意書的編號（種類同 org.case_of_record）。回能不能繼續：
-- 沒有掛案件、或目前的組織是今天的經手方時回 true。案件已經換手時回 false，呼叫端的回應和那一筆不存在相同。
-- 編號不存在時回 true，由後面的查詢自己回「不存在」。平台營運者不是經手方，換手之後仍能處理：只鎖住，一律回 true。
-- 誰能呼叫：app_rw。
CREATE FUNCTION org.lock_handled_record(p_scope_kind text, p_scope_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case text := org.case_of_record(p_scope_kind, p_scope_id);
BEGIN
  IF coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    PERFORM org.lock_current_handler(v_case);
    RETURN true;
  END IF;
  RETURN v_case IS NULL
      OR org.lock_handled_case(coalesce(nullif(current_setting('app.actor_org_id', true), ''), current_setting('app.org_id', true)), v_case) IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION org.lock_handled_record(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_handled_record(text, text) TO app_rw;

-- 和 0532 相同，只加一件事：查現在的經手方時取共享鎖。成員與系統的動作都先經過這裡，所以之後的稽核一定記在提交當下的經手方。
CREATE OR REPLACE FUNCTION org.act_for_current_handler(p_scope_kind text, p_scope_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_system  boolean := coalesce(current_setting('app.system_task', true), '') = '1';
  v_case    text;
  v_handler text;
BEGIN
  IF v_system THEN
    PERFORM set_config('app.actor_org_id', '', true), set_config('app.actor_case_id', '', true);
  END IF;
  IF v_org IS NULL THEN
    RETURN NULL;
  END IF;
  v_case := org.case_of_record(p_scope_kind, p_scope_id);
  v_handler := org.lock_current_handler(v_case);
  IF v_handler IS NULL OR v_handler = v_org THEN
    RETURN v_handler;
  END IF;
  IF NOT v_system AND NOT EXISTS (
    SELECT 1 FROM org.case_members m
     WHERE m.org_id = v_org AND m.case_id = v_case AND m.party_id = nullif(current_setting('app.party_id', true), '')
  ) THEN
    RAISE EXCEPTION '只有系統工作與案件成員的動作能記在現在的經手方' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  RETURN v_handler;
END
$$;

-- 寫一筆案件的稽核、記平台營運者的存取。和 0534 相同，只有查現在的經手方時改成取鎖並等換手提交。
-- 沒有鎖時，換手在查完之後、寫稽核之前提交，這一筆就留在前一手的鏈，移不走。
CREATE OR REPLACE FUNCTION org.append_case_audit(p_scope_kind text, p_scope_id text, p_action text, p_object_type text, p_object_id text, p_payload jsonb) RETURNS audit.event_ref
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
  v_handler := org.lock_current_handler(v_case);
  IF v_handler IS NULL OR v_handler = v_org THEN
    RETURN audit.append(p_action, p_object_type, p_object_id, p_payload);
  END IF;
  PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  v_event := audit.append(p_action, p_object_type, p_object_id, p_payload);
  PERFORM set_config('app.actor_org_id', v_prev_org, true), set_config('app.actor_case_id', v_prev_case, true);
  RETURN v_event;
END
$$;

CREATE OR REPLACE FUNCTION org.record_operator_access(p_scope_kind text, p_scope_id text) RETURNS void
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
  v_handler := org.lock_current_handler(v_case);
  IF v_handler <> v_org THEN
    PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  END IF;
  PERFORM audit.record_operator_access();
  PERFORM set_config('app.actor_org_id', '', true), set_config('app.actor_case_id', '', true);
END
$$;

-- 下列四個函式先鎖別的列（交付、確認、審核項目）才寫稽核。和 0534 相同，只在鎖別的列之前先鎖經手紀錄。
-- org.read_co_owner_consent_file 在寫稽核之前沒有鎖任何列，不必改。
-- 查連結不算下載、不寫稽核，不取這個鎖。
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
  IF p_download THEN
    PERFORM org.lock_current_handler((SELECT v.case_id FROM org.sublease_consent_deliveries v WHERE v.org_id = v_org AND v.id = v_id));
  END IF;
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
  PERFORM org.lock_current_handler(org.case_of_record('sign_task', (
    SELECT ps.sign_task_id FROM org.paper_confirmations c JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
     WHERE c.org_id = v_org AND c.id = v_cid)));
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

  PERFORM org.lock_current_handler(org.case_of_record('co_owner_consent', p_consent_id));
  -- 再鎖項目列。撤下、失效與另一位營運者的判定都先鎖它，所以同一份同意書只有一個動作成功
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

  PERFORM org.lock_current_handler(org.case_of_record('co_owner_consent', p_consent_id));
  -- 再鎖項目列，順序同 decide 與撤下。沒有項目的同意書不可能有通過事件，所以不會走到這裡之後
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
-- 2. 還沒掛上合約的位置格局示意圖，只有上傳的組織能刪

-- 和 0532 相同，只加上傳的組織這個條件。別的組織上傳的圖回 NULL，和圖不存在相同。
CREATE OR REPLACE FUNCTION org.release_layout_diagram(p_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org text := current_setting('app.org_id', true);
  v_key text;
BEGIN
  IF NOT org.layout_diagram_in_use(p_id) THEN
    DELETE FROM org.contract_layout_diagrams d
     WHERE d.org_id = v_org AND d.id = p_id
       AND coalesce(d.uploaded_by_org_id, d.org_id) = coalesce(nullif(current_setting('app.actor_org_id', true), ''), v_org)
    RETURNING d.object_key INTO v_key;
  END IF;
  RETURN v_key;
END
$$;

-- ============================================================================
-- 3. 接手的組織處理案件時記下的告知同意

-- 由哪個組織記錄。空值代表資料所在的組織。
ALTER TABLE org.consent_records ADD COLUMN recorded_by_org_id text DEFAULT nullif(current_setting('app.actor_org_id', true), '');
-- 稽核寫在記錄的組織的鏈（ADR-0122 決議 6）。沒有記錄的組織時照舊是資料所在的組織，限制的名稱不變
ALTER TABLE org.consent_records DROP CONSTRAINT consent_audit_chain_is_org;
ALTER TABLE org.consent_records ADD CONSTRAINT consent_audit_chain_is_org CHECK (audit_chain_id = coalesce(recorded_by_org_id, org_id));

-- 記錄的組織必須就是這個交易寫稽核的組織，呼叫端不能自己填別的組織
CREATE FUNCTION org.consent_records_recorder_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.recorded_by_org_id IS DISTINCT FROM nullif(current_setting('app.actor_org_id', true), '') THEN
    RAISE EXCEPTION '同意紀錄的記錄組織必須是目前寫稽核的組織' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.consent_records_recorder_guard() FROM PUBLIC;
CREATE TRIGGER consent_recorder_guard BEFORE INSERT ON org.consent_records
  FOR EACH ROW EXECUTE FUNCTION org.consent_records_recorder_guard();

-- 只讀得到自己記的。平台營運者與系統工作照舊全部讀得到。
ALTER POLICY org_isolation_select ON org.consent_records USING (
  org_id = nullif(current_setting('app.org_id', true), '')
  AND (coalesce(recorded_by_org_id, org_id) = coalesce(nullif(current_setting('app.actor_org_id', true), ''), org_id)
       OR coalesce(current_setting('app.operator_id', true), '') <> ''
       OR coalesce(current_setting('app.system_task', true), '') = '1')
);

-- ============================================================================
-- 4. 修繕的內部備註只給寫的組織看

-- 由哪個組織寫的。空值代表資料所在的組織。
ALTER TABLE org.repair_internal_notes ADD COLUMN author_org_id text DEFAULT nullif(current_setting('app.actor_org_id', true), '');

-- 寫的組織必須就是目前動作的組織，呼叫端不能自己填別的組織（寫法同 org.consent_records_recorder_guard）
CREATE FUNCTION org.repair_internal_notes_author_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.author_org_id IS DISTINCT FROM nullif(current_setting('app.actor_org_id', true), '') THEN
    RAISE EXCEPTION '內部備註的寫入組織必須是目前動作的組織' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.repair_internal_notes_author_guard() FROM PUBLIC;
CREATE TRIGGER repair_note_author_guard BEFORE INSERT ON org.repair_internal_notes
  FOR EACH ROW EXECUTE FUNCTION org.repair_internal_notes_author_guard();

-- 這一則備註要不要對目前的人關上：案件換過手，而且寫的組織不是今天的經手方。沒有換過手的案件一律不關。
-- 前一手的組織問，一律回「關上」，所以拿組織編號來問，也問不出接手的是誰。平台營運者與系統工作不關。
-- 案件成員只用個人身分讀的時候沒有組織脈絡，看不到經手紀錄，所以切到資料所在的組織再查，查完還原（寫法同 org.handled_case_org）。
-- 誰能呼叫：app_rw，用在讀取政策。
CREATE FUNCTION org.internal_note_closed(p_org_id text, p_case_id text, p_author_org_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous  text := coalesce(current_setting('app.org_id', true), '');
  v_handler text;
BEGIN
  IF coalesce(current_setting('app.operator_id', true), '') <> '' OR coalesce(current_setting('app.system_task', true), '') = '1' THEN
    RETURN false;
  END IF;
  IF org.formerly_handled(p_org_id, p_case_id) THEN
    RETURN true;
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true);
  SELECT u.handler_org_id INTO v_handler
    FROM org.case_custodies u
   WHERE u.org_id = p_org_id AND u.case_id = p_case_id AND u.ended_at IS NULL AND u.basis <> 'case_created';
  PERFORM set_config('app.org_id', previous, true);
  RETURN v_handler IS NOT NULL AND v_handler <> coalesce(p_author_org_id, p_org_id);
END
$$;
REVOKE ALL ON FUNCTION org.internal_note_closed(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.internal_note_closed(text, text, text) TO app_rw;

-- 限制性政策：和 org_isolation、member_read 同時成立才讀得到，所以接手的屋主用案件成員的身分也讀不到前一手寫的。
CREATE POLICY handler_reads_own_notes ON org.repair_internal_notes AS RESTRICTIVE FOR SELECT USING (
  current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR NOT org.internal_note_closed(org_id, case_id, author_org_id)
);

-- ============================================================================
-- 5. 收款帳戶：接手的組織只能用自己登錄的，或這件案件用過的

-- 入帳與設定預設帳戶共用這一個判斷。
-- 可以用：帳戶由案件今天的經手方登錄，或這件案件的分錄用過它。案件還沒有經手紀錄時（正在建立），經手方是資料所在的組織。
-- 帳戶不存在時回 true：帳戶存不存在由呼叫端與外鍵檢查，這裡只管是誰的。呼叫前 app.org_id 必須是資料所在的組織。
-- 誰能呼叫：app_rw。只回真或假。前一手拿自己的帳戶來問交出去的案件，答案在換手之後不會變。
CREATE FUNCTION org.account_usable_for_case(p_account_id text, p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
      SELECT 1 FROM org.payment_accounts a
       WHERE a.org_id = current_setting('app.org_id', true) AND a.id = p_account_id
         AND coalesce(a.registered_by_org_id, a.org_id) <> coalesce(
               (SELECT u.handler_org_id FROM org.case_custodies u WHERE u.org_id = a.org_id AND u.case_id = p_case_id AND u.ended_at IS NULL), a.org_id))
    OR EXISTS (
      SELECT 1 FROM org.case_record_versions v
       WHERE v.org_id = current_setting('app.org_id', true) AND v.source_table = 'ledger_entries' AND v.scope_id = p_case_id
         AND v.content ->> 'account' = 'asset.bank.' || p_account_id)
$$;
REVOKE ALL ON FUNCTION org.account_usable_for_case(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.account_usable_for_case(text, text) TO app_rw;

-- 和 0532 相同，只改收款帳戶那一段。0532 遇到沒有記登錄組織的帳戶（換手之前登錄的都是）不會關上，接手的組織讀得到前一手全部的帳戶；
-- 前一手自己還在經手的案件用過的帳戶，也被當成接手的組織用得到。沒有換手過時沒有別的組織登錄的帳戶，結果和之前相同。
CREATE OR REPLACE FUNCTION org.handed_over(p_kind text) RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := coalesce(current_setting('app.org_id', true), '');
  v_actor text := coalesce(nullif(current_setting('app.actor_org_id', true), ''), v_org);
  v_cases text[];
  v_ids   text[];
BEGIN
  IF v_org = '' OR coalesce(current_setting('app.operator_id', true), '') <> '' OR current_setting('app.system_task', true) = '1' THEN
    RETURN;
  END IF;
  SELECT array_agg(u.case_id) INTO v_cases
    FROM org.case_custodies u
   WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.handler_org_id <> u.org_id AND u.handler_org_id <> v_actor;
  -- 一張圖可以被好幾份合約引用，也可能放在交出去的案件之外。目前的組織還在經手的合約（含沒有掛案件的）引用它，就照常使用；
  -- 沒有的話，下列三種關上：別的組織上傳的、交出去的合約正在引用的、交出去的合約曾經引用的（換掉之後又看得到，等於說出有人換了圖）
  IF p_kind = 'layout_diagram' THEN
    v_cases := coalesce(v_cases, '{}');
    RETURN QUERY
    SELECT d.id FROM org.contract_layout_diagrams d
     WHERE d.org_id = v_org
       AND (coalesce(d.uploaded_by_org_id, d.org_id) <> v_actor
            OR EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = v_org AND c.fields ->> 'layoutDiagramId' = d.id AND c.case_id = ANY (v_cases))
            OR EXISTS (SELECT 1 FROM org.case_record_versions v
                        WHERE v.org_id = v_org AND v.source_table = 'contracts' AND v.scope_id = ANY (v_cases) AND v.content -> 'fields' ->> 'layoutDiagramId' = d.id))
       AND NOT EXISTS (SELECT 1 FROM org.contracts c
                        WHERE c.org_id = v_org AND c.fields ->> 'layoutDiagramId' = d.id AND (c.case_id IS NULL OR c.case_id <> ALL (v_cases)));
    RETURN;
  END IF;
  -- 別的組織登錄的收款帳戶關上，空值代表資料所在的組織登錄。
  -- 目前的組織今天經手的案件用過它、或設它為預設時看得到，否則帳務與沖銷對不到帳戶
  IF p_kind = 'payment_account' THEN
    RETURN QUERY
    WITH mine AS (SELECT u.case_id FROM org.case_custodies u WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.handler_org_id = v_actor)
    SELECT a.id FROM org.payment_accounts a
     WHERE a.org_id = v_org AND coalesce(a.registered_by_org_id, a.org_id) <> v_actor
       AND NOT EXISTS (SELECT 1 FROM org.case_record_versions v JOIN mine m ON m.case_id = v.scope_id
                        WHERE v.org_id = v_org AND v.source_table = 'ledger_entries' AND v.content ->> 'account' = 'asset.bank.' || a.id)
       AND NOT EXISTS (SELECT 1 FROM org.cases c JOIN mine m ON m.case_id = c.id
                        WHERE c.org_id = v_org AND a.id IN (c.default_rent_account_id, c.default_deposit_account_id));
    RETURN;
  END IF;
  IF v_cases IS NULL THEN
    RETURN;
  END IF;
  IF p_kind = 'case' THEN
    RETURN QUERY SELECT unnest(v_cases);
    RETURN;
  END IF;
  IF p_kind = 'contract' THEN
    RETURN QUERY SELECT c.id FROM org.contracts c WHERE c.org_id = v_org AND c.case_id = ANY (v_cases);
    RETURN;
  END IF;
  SELECT array_agg(s.id) INTO v_ids
    FROM (
      SELECT c.id FROM org.contracts c WHERE c.org_id = v_org AND c.case_id = ANY (v_cases)
      UNION ALL SELECT d.id FROM org.documents d WHERE d.org_id = v_org AND d.case_id = ANY (v_cases)
      UNION ALL SELECT i.id FROM org.inspection_certificates i WHERE i.org_id = v_org AND i.case_id = ANY (v_cases)
      UNION ALL SELECT q.id FROM org.consent_sign_requests q JOIN org.contracts c ON c.org_id = q.org_id AND c.id = q.contract_id
                 WHERE q.org_id = v_org AND c.case_id = ANY (v_cases)
    ) s;
  IF p_kind = 'subject' THEN
    RETURN QUERY SELECT unnest(v_ids);
  ELSIF p_kind = 'sign_task' THEN
    RETURN QUERY SELECT t.id FROM org.sign_tasks t WHERE t.org_id = v_org AND t.subject_id = ANY (v_ids);
  ELSIF p_kind = 'paper_signing' THEN
    RETURN QUERY SELECT p.id FROM org.paper_signings p JOIN org.sign_tasks t ON t.org_id = p.org_id AND t.id = p.sign_task_id
                  WHERE p.org_id = v_org AND t.subject_id = ANY (v_ids);
  ELSE
    RAISE EXCEPTION 'org.handed_over 不認得的種類';
  END IF;
END
$$;

-- 程式先檢查並回可讀的錯誤，這裡是最後一道。訊息不得寫出帳戶的內容。
CREATE FUNCTION org.ledger_entries_account_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT org.account_usable_for_case(substr(NEW.account, length('asset.bank.') + 1), NEW.case_id) THEN
    RAISE EXCEPTION '這個收款帳戶不能用在這件案件' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_entries_account_guard() FROM PUBLIC;
CREATE TRIGGER ledger_entries_account_guard BEFORE INSERT ON org.ledger_entries
  FOR EACH ROW WHEN (NEW.account LIKE 'asset.bank.%') EXECUTE FUNCTION org.ledger_entries_account_guard();

-- 只檢查這次改的欄位：沒有改的預設帳戶維持原值，不擋別的修改
CREATE FUNCTION org.cases_default_account_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.default_rent_account_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.default_rent_account_id IS DISTINCT FROM OLD.default_rent_account_id)
      AND NOT org.account_usable_for_case(NEW.default_rent_account_id, NEW.id))
     OR (NEW.default_deposit_account_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.default_deposit_account_id IS DISTINCT FROM OLD.default_deposit_account_id)
      AND NOT org.account_usable_for_case(NEW.default_deposit_account_id, NEW.id)) THEN
    RAISE EXCEPTION '這個收款帳戶不能用在這件案件' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.cases_default_account_guard() FROM PUBLIC;
CREATE TRIGGER cases_default_account_guard BEFORE INSERT OR UPDATE OF default_rent_account_id, default_deposit_account_id ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.cases_default_account_guard();

-- ============================================================================
-- 6. 刊登的詢問：擬成交出去的合約的那一筆，對前一手關上
--
-- 詢問的人成為承租人之後，他的聯絡資料跟著案件走。同一個刊登的其他詢問、還沒擬約的詢問照舊。
-- 產品的答案還沒定案。答案不同時，只改這一條政策。

-- 交出去的案件有過的合約，含接手之後刪掉的草稿。org.handed_over('contract') 只有還在的合約，
-- 只用它的話，草稿刪掉之後那筆詢問會重新打開，等於說出合約被刪了。誰能呼叫：app_rw，用在讀取政策。
CREATE FUNCTION org.contracts_ever_handed_over() RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT v.row_id FROM org.case_record_versions v
   WHERE v.org_id = current_setting('app.org_id', true) AND v.source_table = 'contracts' AND v.scope_id IN (SELECT org.handed_over('case'))
$$;
REVOKE ALL ON FUNCTION org.contracts_ever_handed_over() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.contracts_ever_handed_over() TO app_rw;

ALTER POLICY org_isolation ON org.listing_inquiries
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder'])
              OR (coalesce(contract_id, '') NOT IN (SELECT org.handed_over('contract')) AND coalesce(contract_id, '') NOT IN (SELECT org.contracts_ever_handed_over()))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder'])
              OR (coalesce(contract_id, '') NOT IN (SELECT org.handed_over('contract')) AND coalesce(contract_id, '') NOT IN (SELECT org.contracts_ever_handed_over()))));

-- ============================================================================
-- 7. 物件上有沒有案件、有沒有人占用：交出去的照算
--
-- 前一手讀不到交出去的案件，但那個單位確實有人占用，物件也不能刪除。兩個函式只回真或假，不說是哪一件。
-- 只回答交易的組織自己的物件。誰能呼叫：app_rw。
CREATE FUNCTION org.property_has_cases(p_property_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.cases c WHERE c.org_id = current_setting('app.org_id', true) AND c.property_id = p_property_id)
      OR EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = current_setting('app.org_id', true) AND c.property_id = p_property_id)
$$;
REVOKE ALL ON FUNCTION org.property_has_cases(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.property_has_cases(text) TO app_rw;

-- 交出去的案件占用這個物件。只看從簽署到結算（和 registry.unit_case_facts 相同），不看合約完成了沒有、屆滿了沒有：
-- 回答跟著合約的進度變，前一手就看得出接手之後進行到哪一步。
-- p_case_kinds 是租賃類的案件種類，由呼叫端傳入（src/lib/types.ts 的 LEASE_FAMILY_TYPES）。
CREATE FUNCTION org.property_occupied_after_handover(p_property_id text, p_case_kinds text[]) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.cases c
     WHERE c.org_id = current_setting('app.org_id', true) AND c.property_id = p_property_id
       AND c.case_kind = ANY (p_case_kinds) AND c.state IN ('signing', 'active', 'move_out', 'settling')
       AND c.id IN (SELECT org.handed_over('case')))
$$;
REVOKE ALL ON FUNCTION org.property_occupied_after_handover(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.property_occupied_after_handover(text, text[]) TO app_rw;

-- ============================================================================
-- 8. 信與派送列一開始就記下案件
--
-- 0532 只在換手之後才記。換手之前排好、換手之後才寄出的信沒有案件編號，前一手查得到寄送狀態。
-- 信由呼叫端寫案件編號（src/lib/notifications/notify.ts）。派送列在這裡找：寄信看那一封信，簽署動作看標的。
-- 沒有換手過的案件看得到的內容不變：讀取的條件只排除交出去的案件。
CREATE FUNCTION org.outbox_fill_case() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.action = 'send_email' THEN
    SELECT e.case_id INTO NEW.case_id FROM org.notification_emails e WHERE e.org_id = NEW.org_id AND e.id = NEW.subject_id;
  ELSE
    NEW.case_id := org.case_of_record('subject', NEW.subject_id);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.outbox_fill_case() FROM PUBLIC;
CREATE TRIGGER outbox_fill_case BEFORE INSERT ON org.outbox
  FOR EACH ROW WHEN (NEW.case_id IS NULL) EXECUTE FUNCTION org.outbox_fill_case();

-- 上線前就有的信與派送列各補一次。信的案件由寄送紀錄、站內通知的連結、內文的案件連結找，而且那件案件必須在同一個組織。
-- 找不到的留空，照舊看得到。逐一換組織脈絡的理由同 0533。能重跑：已經有值的略過。只印筆數。
-- backfill:start
DO $$
DECLARE
  v_org    record;
  v_rows   integer;
  v_mails  integer := 0;
  v_queued integer := 0;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    UPDATE org.notification_emails e SET case_id = f.case_id
      FROM (
        SELECT m.id, coalesce(
                 (SELECT d.case_id FROM org.sublease_consent_deliveries d WHERE d.org_id = m.org_id AND d.notification_email_id = m.id LIMIT 1),
                 (SELECT o.case_id FROM org.sublease_owner_notices o WHERE o.org_id = m.org_id AND o.notification_email_id = m.id LIMIT 1),
                 (SELECT substring(n.link_path FROM '/cases/([0-9A-HJKMNP-TV-Z]{26})') FROM org.notifications n WHERE n.org_id = m.org_id AND n.id = m.notification_id),
                 substring(m.body_text FROM '/cases/([0-9A-HJKMNP-TV-Z]{26})')) AS case_id
          FROM org.notification_emails m WHERE m.org_id = v_org.id AND m.case_id IS NULL
      ) f
     WHERE e.org_id = v_org.id AND e.id = f.id
       AND EXISTS (SELECT 1 FROM org.cases c WHERE c.org_id = v_org.id AND c.id = f.case_id);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_mails := v_mails + v_rows;
    UPDATE org.outbox q SET case_id = f.case_id
      FROM (
        SELECT b.id, CASE WHEN b.action = 'send_email'
                          THEN (SELECT e.case_id FROM org.notification_emails e WHERE e.org_id = b.org_id AND e.id = b.subject_id)
                          ELSE org.case_of_record('subject', b.subject_id) END AS case_id
          FROM org.outbox b WHERE b.org_id = v_org.id AND b.case_id IS NULL
      ) f
     WHERE q.org_id = v_org.id AND q.id = f.id AND f.case_id IS NOT NULL;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_queued := v_queued + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '上線前的信補了案件 % 筆，派送列 % 筆', v_mails, v_queued;
END
$$;
-- backfill:end
