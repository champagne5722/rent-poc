-- 經手方切到資料所在的組織處理案件時，只看得到自己經手的案件（#1594 盲審必改 1，ADR-0122、ADR-0123）
--
-- 屋主處理接手的案件時，交易的 app.org_id 是業者的組織（org.enter_handled_record）。每張表的 org_isolation 比對這個值，
-- 只排除交給「別人」的案件，所以業者沒有交出去的案件、物件、動產、帳戶與收款，在同一個交易裡都讀得到。
-- 這裡改成先全部關上，再逐表寫明開放哪些列。新增 org 表時沒有寫的一律關上（src/lib/case-custody-record/boundary-suite.ts 逐表檢查）。
-- 業者自己的交易、系統工作與平台營運者不經過這個條件，讀寫和之前相同。

-- 目前的交易是不是經手方切過來的。
CREATE FUNCTION org.handling_elsewhere() RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(nullif(current_setting('app.actor_org_id', true), '') <> current_setting('app.org_id', true), false)
     AND coalesce(current_setting('app.operator_id', true), '') = '' AND coalesce(current_setting('app.system_task', true), '') <> '1'
$$;
REVOKE ALL ON FUNCTION org.handling_elsewhere() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handling_elsewhere() TO app_rw;

-- 切過來的經手方看得到的編號：放在目前組織、今天由它經手的案件，與那些案件的下層編號。不是切過來的交易是零列。
-- p_kind 同 org.handed_over，另有 unit（租賃單位）。誰能呼叫：app_rw，只回答交易自己。
CREATE FUNCTION org.handled_scope(p_kind text) RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := current_setting('app.org_id', true);
  v_actor text := nullif(current_setting('app.actor_org_id', true), '');
  v_cases text[];
  v_ids   text[];
BEGIN
  IF NOT org.handling_elsewhere() THEN
    RETURN;
  END IF;
  SELECT coalesce(array_agg(u.case_id), '{}') INTO v_cases
    FROM org.case_custodies u WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.handler_org_id = v_actor;
  IF p_kind = 'case' THEN
    RETURN QUERY SELECT unnest(v_cases);
    RETURN;
  ELSIF p_kind = 'unit' THEN
    RETURN QUERY SELECT k.rental_unit_id FROM org.cases k WHERE k.org_id = v_org AND k.id = ANY (v_cases) AND k.rental_unit_id IS NOT NULL;
    RETURN;
  ELSIF p_kind = 'contract' THEN
    RETURN QUERY SELECT c.id FROM org.contracts c WHERE c.org_id = v_org AND c.case_id = ANY (v_cases);
    RETURN;
  ELSIF p_kind = 'layout_diagram' THEN
    RETURN QUERY SELECT c.fields ->> 'layoutDiagramId' FROM org.contracts c
                  WHERE c.org_id = v_org AND c.case_id = ANY (v_cases) AND c.fields ->> 'layoutDiagramId' IS NOT NULL;
    RETURN;
  ELSIF p_kind = 'payment_account' THEN
    -- 自己登錄的，加上這些案件的分錄或預設用到的（對帳與沖銷要對得到帳戶）
    RETURN QUERY
    SELECT a.id FROM org.payment_accounts a
     WHERE a.org_id = v_org
       AND (a.registered_by_org_id = v_actor
            OR EXISTS (SELECT 1 FROM org.case_record_versions v
                        WHERE v.org_id = v_org AND v.source_table = 'ledger_entries' AND v.scope_id = ANY (v_cases) AND v.content ->> 'account' = 'asset.bank.' || a.id)
            OR EXISTS (SELECT 1 FROM org.cases c WHERE c.org_id = v_org AND c.id = ANY (v_cases) AND a.id IN (c.default_rent_account_id, c.default_deposit_account_id)));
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
    RAISE EXCEPTION 'org.handled_scope 不認得的種類';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.handled_scope(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handled_scope(text) TO app_rw;

-- 擁有者身分的函式不受政策限制，它們問 is_handed_over。切過來的經手方問到自己沒有經手的編號，一樣當成「不是你的」。
CREATE OR REPLACE FUNCTION org.is_handed_over(p_kind text, p_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.handed_over(p_kind) h WHERE h = p_id)
      OR (org.handling_elsewhere() AND p_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM org.handled_scope(p_kind) s WHERE s = p_id))
$$;

-- 每張表一條限制性政策：和 org_isolation、member_read 等同時成立才看得到。沒有列在下面的表，切過來的經手方一律看不到。
DO $$
DECLARE
  t record;
  v_other constant text := 'current_user <> ALL (ARRAY[''app_rw'', ''demo_seeder'']) OR NOT (SELECT org.handling_elsewhere())';
BEGIN
  FOR t IN
    SELECT c.relname AS name, x.open
      FROM pg_class c
      LEFT JOIN (VALUES
        ('cases', 'id IN (SELECT org.handled_scope(''case''))'),
        ('case_renewals', 'case_id IN (SELECT org.handled_scope(''case'')) OR source_case_id IN (SELECT org.handled_scope(''case''))'),
        ('contract_events', 'contract_id IN (SELECT org.handled_scope(''contract''))'),
        ('contract_mandate_items', 'contract_id IN (SELECT org.handled_scope(''contract''))'),
        ('contract_payee_accounts', 'contract_id IN (SELECT org.handled_scope(''contract''))'),
        ('co_owner_consents', 'contract_id IN (SELECT org.handled_scope(''contract''))'),
        ('listing_inquiries', 'contract_id IN (SELECT org.handled_scope(''contract''))'),
        -- 自己上傳的圖還沒寫進合約、自己登錄的帳戶還沒用過時也看得到
        ('contract_layout_diagrams', 'uploaded_by_org_id = current_setting(''app.actor_org_id'', true) OR id IN (SELECT org.handled_scope(''layout_diagram''))'),
        ('leasing_authorities', 'source_case_id IN (SELECT org.handled_scope(''case''))'),
        ('outbox', 'case_id IN (SELECT org.handled_scope(''case'')) OR subject_id IN (SELECT org.handled_scope(''subject''))'),
        ('payment_accounts', 'registered_by_org_id = current_setting(''app.actor_org_id'', true) OR id IN (SELECT org.handled_scope(''payment_account''))'),
        ('paper_signings', 'sign_task_id IN (SELECT org.handled_scope(''sign_task''))'),
        ('paper_confirmations', 'paper_signing_id IN (SELECT org.handled_scope(''paper_signing''))'),
        ('sign_task_files', 'sign_task_id IN (SELECT org.handled_scope(''sign_task''))'),
        ('signers', 'sign_task_id IN (SELECT org.handled_scope(''sign_task''))'),
        ('sign_tasks', 'subject_id IN (SELECT org.handled_scope(''subject''))'),
        ('signature_records', 'subject_id IN (SELECT org.handled_scope(''subject''))'),
        ('signing_lapses', 'subject_id IN (SELECT org.handled_scope(''subject''))'),
        -- 自己記的告知同意
        ('consent_records', 'recorded_by_org_id = current_setting(''app.actor_org_id'', true)'),
        -- 站內通知寫進自己的組織（0535 的 handler_insert）
        ('notifications', 'org_id = current_setting(''app.actor_org_id'', true)'),
        -- 接手的案件放在業者的那一列物件上
        ('properties', 'rental_unit_id IN (SELECT org.handled_scope(''unit''))')
      ) AS x (name, open) ON x.name = c.relname
     WHERE c.relnamespace = 'org'::regnamespace AND c.relkind IN ('r', 'p')
  LOOP
    IF t.open IS NULL AND EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'org' AND p.tablename = t.name AND p.policyname LIKE 'org\_isolation%'
                                   AND coalesce(p.qual, p.with_check) ~ 'COALESCE\(case_id, ''''::text\) IN \( SELECT org\.handed_over\(''case''') THEN
      t.open := 'case_id IN (SELECT org.handled_scope(''case''))';
    END IF;
    EXECUTE format('CREATE POLICY handled_only ON org.%1$I AS RESTRICTIVE USING (%2$s) WITH CHECK (%2$s)', t.name,
                   v_other || coalesce(' OR ' || t.open, ''));
  END LOOP;
END
$$;

-- 委託租賃單位裡屋主的動產。和 0570 之前相同，只多一種呼叫者：屋主自己處理接手的案件時，回自己的動產。
CREATE OR REPLACE FUNCTION registry.on_behalf_movables(p_case_id text)
RETURNS TABLE (
  movable_id text, category_name text, category_nature text, kind_name text, name text, quantity integer,
  condition_note text, acquired_on date, location_note text, replaced_ids text[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := current_setting('app.org_id', true);
  v_owner text;
  v_unit  text;
BEGIN
  IF org.handling_elsewhere() THEN
    SELECT org.acting_org(), k.rental_unit_id INTO v_owner, v_unit
      FROM org.cases k WHERE k.org_id = v_org AND k.id = p_case_id AND NOT org.is_handed_over('case', k.id);
  ELSE
    SELECT r.owner_org_id, r.rental_unit_id INTO v_owner, v_unit FROM registry.on_behalf_request(p_case_id) r;
  END IF;
  IF v_owner IS NULL OR v_unit IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_owner, true);
  RETURN QUERY
  SELECT m.id, c.name, c.nature, v.name, m.name, m.quantity, m.condition_note, m.acquired_on, m.location_note, org.movable_ancestors(m.id)
    FROM org.movables m
    JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
    JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
   WHERE m.org_id = v_owner AND m.rental_unit_id = v_unit AND m.status = 'in_use'
   ORDER BY m.id;
  PERFORM set_config('app.org_id', v_org, true);
END
$$;

-- 稽核：切過來的經手方讀自己的鏈，不讀資料所在的組織的。這個擁有者讀不到 org，所以條件直接寫在政策裡
SET LOCAL ROLE audit_owner;
CREATE POLICY handled_only ON audit.events AS RESTRICTIVE FOR SELECT TO app_rw USING (
  chain_id = coalesce(nullif(current_setting('app.actor_org_id', true), ''), chain_id)
  OR coalesce(current_setting('app.operator_id', true), '') <> '' OR coalesce(current_setting('app.system_task', true), '') = '1'
);
CREATE POLICY handler_read ON audit.events FOR SELECT TO app_rw USING (chain_id = nullif(current_setting('app.actor_org_id', true), ''));
SET LOCAL ROLE app_owner;
