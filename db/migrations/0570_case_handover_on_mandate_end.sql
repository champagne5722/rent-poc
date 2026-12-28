-- 委託管理結束之後，由屋主接著處理原本的租約（#1594，規格 #1584「委託結束」，ADR-0122、ADR-0124）
--
-- 這個檔做下列事項：
--   1. org.cases.handled_as：今天照哪一種規則經手。由經手紀錄推出，不是另一個可以改的事實。
--   2. org.enter_handled_record：經手方的交易切到資料所在的組織。授權與另開交易的流程共用這一個入口。
--   3. 哪一件委託在某一天有效；業者代操作的委託加上日期條件。
--   4. 換手與換回，每日對帳，兩邊的通知。
--   5. 送簽處理中的席位守門，放行「收掉已經離開的經手方的席位」。
--   6. 其他看業務類型或寫「結束此案件」的地方。
--   7. 會問「呼叫者是不是組織成員」的函式，改看動作的人所屬的組織。
--   0. 開關：出事時不必還原程式，就能把換手與每日對帳的計時器各自停下。
-- 換手的條件由資料庫自己判斷，不信呼叫端。上鎖的順序：經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈（0535）。
-- 這個檔與後面的 0571 到 0574 都不換手：migration 在流量切換之前執行，那時服務的還是舊版程式，它處理不了已經換手的案件。
-- 既有案件的換手在新版上線之後由 npm run db:handover -- run 執行，或等每日對帳（docs/deployment.md「委託結束的換手」）。

-- ============================================================================
-- 0. 開關

-- 沒有列就是開著。只有資料表擁有者（部署用的連線，npm run db:handover）能改，網站的連線只能讀。
--   handover:mandate_ended   委託結束時把案件交給屋主（終止當下、到期、每日對帳的補交、上線後的補換手）。
--                            關掉之後這些入口都不換手，回 0 件；已經換手的不動。新委託開始時換回業者不受影響。
--   timer:<計時器名稱>        scan-timers 的一個計時器。關掉之後不掃描、不執行、不寫冪等紀錄，打開之後照常補跑。
CREATE TABLE control.switches (
  name       text PRIMARY KEY CHECK (name ~ '^(handover|timer):[a-z_]+$'),
  enabled    boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON control.switches FROM PUBLIC;
REVOKE ALL ON control.switches FROM app_rw;
GRANT SELECT ON control.switches TO app_rw;

CREATE FUNCTION control.switch_on(p_name text) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((SELECT s.enabled FROM control.switches s WHERE s.name = p_name), true)
$$;
REVOKE ALL ON FUNCTION control.switch_on(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.switch_on(text) TO app_rw;

-- ============================================================================
-- 1. 今天照哪一種規則經手

-- 業務類型（business_type）與契約記的是當時的事實，不改寫。代管租賃案件因為委託結束而由屋主經手時，這裡是 self_managed，
-- 其他情況是空的，照 business_type。讀規則一律用 coalesce(handled_as, business_type)。
ALTER TABLE org.cases ADD COLUMN handled_as text CHECK (handled_as = 'self_managed');

CREATE FUNCTION org.cases_handled_as_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- 只有寫經手紀錄的觸發器（定義者）能改
  IF current_user IN ('app_rw', 'demo_seeder') AND NEW.handled_as IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.handled_as END) THEN
    RAISE EXCEPTION '今天照哪一種規則經手由經手紀錄決定，不得直接修改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.cases_handled_as_guard() FROM PUBLIC;
CREATE TRIGGER cases_handled_as_guard BEFORE INSERT OR UPDATE OF handled_as ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.cases_handled_as_guard();

CREATE FUNCTION org.case_custodies_set_rules() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', NEW.org_id, true);
  UPDATE org.cases k SET handled_as = n.handled_as
    FROM (SELECT c.id, CASE WHEN NEW.basis = 'mandate_ended' AND c.business_type = 'managed' THEN 'self_managed' END AS handled_as
            FROM org.cases c WHERE c.org_id = NEW.org_id AND c.id = NEW.case_id) n
   WHERE k.org_id = NEW.org_id AND k.id = n.id AND k.handled_as IS DISTINCT FROM n.handled_as;
  PERFORM set_config('app.org_id', previous, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_custodies_set_rules() FROM PUBLIC;
CREATE TRIGGER case_custodies_set_rules AFTER INSERT ON org.case_custodies
  FOR EACH ROW WHEN (NEW.ended_at IS NULL AND NEW.basis <> 'case_created') EXECUTE FUNCTION org.case_custodies_set_rules();

-- ============================================================================
-- 2. 經手方的交易入口

-- 目前的組織今天經手一筆放在別的組織的案件資料時，把交易切過去，回案件與資料所在的組織；其他情況回零列。
-- p_kind、p_id 同 org.case_of_record（case、contract、subject…）。p_id 是空的時候只還原。
-- 每次先還原成呼叫的組織，所以同一個交易問第二件案件時，不會留在第一件的組織。
-- 切過去之後（三個設定只在交易內有效）：
--   app.org_id         資料所在的組織，之後的查詢讀寫那裡的資料
--   app.actor_org_id   呼叫的組織，稽核寫在它的鏈
--   app.actor_case_id  案件編號，稽核自動記下
-- p_lock：接下來要寫入時鎖住經手紀錄到交易結束，資料在自己的組織時也鎖。等鎖的時候已經換手，就回零列。
-- 零列的原因不分：資料在自己的組織、不是經手方、不存在。誰能呼叫：app_rw，只能替交易自己的組織問。
CREATE FUNCTION org.enter_handled_record(p_org_id text, p_kind text, p_id text, p_lock boolean) RETURNS TABLE (case_id text, data_org_id text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_hosts text[];
  v_host  text;
  v_case  text;
BEGIN
  IF nullif(p_org_id, '') IS NULL
     OR p_org_id <> coalesce(nullif(current_setting('app.actor_org_id', true), ''), current_setting('app.org_id', true), '')
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.enter_handled_record 只能替交易自己的組織呼叫' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.actor_org_id', '', true), set_config('app.actor_case_id', '', true);
  IF p_id IS NULL THEN
    RETURN;
  END IF;
  -- 先整批讀出來再換組織：迴圈中途換 app.org_id，還沒讀到的列會被讀取政策擋掉
  SELECT array_agg(DISTINCT u.org_id) INTO v_hosts
    FROM org.case_custodies u
   WHERE u.handler_org_id = p_org_id AND u.org_id <> p_org_id AND u.ended_at IS NULL AND (p_kind <> 'case' OR u.case_id = p_id);
  FOREACH v_host IN ARRAY coalesce(v_hosts, '{}') LOOP
    PERFORM set_config('app.org_id', v_host, true);
    v_case := org.case_of_record(p_kind, p_id);
    PERFORM set_config('app.org_id', p_org_id, true);
    IF v_case IS NOT NULL
       AND (CASE WHEN p_lock THEN org.lock_handled_case(p_org_id, v_case) ELSE org.handled_case_org(p_org_id, v_case) END) = v_host THEN
      PERFORM set_config('app.org_id', v_host, true), set_config('app.actor_org_id', p_org_id, true), set_config('app.actor_case_id', v_case, true);
      RETURN QUERY SELECT v_case, v_host;
      RETURN;
    END IF;
  END LOOP;
  -- 資料在自己的組織：一樣先鎖經手紀錄，之後才鎖合約與案件，順序才和換手相同
  IF p_lock THEN
    PERFORM org.lock_handled_case(p_org_id, org.case_of_record(p_kind, p_id));
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.enter_handled_record(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.enter_handled_record(text, text, text, boolean) TO app_rw;

-- 目前的組織今天經手、但資料放在別的組織的案件。給下面的讀取政策用。只回答交易的組織自己；切過去處理的交易、系統工作與平台營運者是零列。
CREATE FUNCTION org.cases_handled_elsewhere() RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.case_id FROM org.case_custodies u
   WHERE u.handler_org_id = nullif(current_setting('app.org_id', true), '') AND u.org_id <> u.handler_org_id AND u.ended_at IS NULL
     AND coalesce(nullif(current_setting('app.actor_org_id', true), ''), current_setting('app.org_id', true)) = current_setting('app.org_id', true)
     AND coalesce(current_setting('app.operator_id', true), '') = '' AND coalesce(current_setting('app.system_task', true), '') <> '1'
$$;
REVOKE ALL ON FUNCTION org.cases_handled_elsewhere() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.cases_handled_elsewhere() TO app_rw;

-- 案件清單、資產清單、待辦與屋主總覽在自己組織的交易裡讀，所以經手方不必切過去也讀得到這幾張表（只讀，不能改）。
-- 進入單一案件一律走 org.enter_handled_record。
CREATE POLICY handler_read ON org.cases FOR SELECT USING (id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.case_targets FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.case_members FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.contracts FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.repair_records FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.case_documents FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.case_links FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));
CREATE POLICY handler_read ON org.case_events FOR SELECT USING (case_id IN (SELECT org.cases_handled_elsewhere()));

-- 和 0481 相同，只拿掉「事件在目前的組織」：經手方在自己組織的交易裡讀清單，事件放在別的組織。看得到哪些事件由讀取政策決定。
CREATE OR REPLACE FUNCTION org.case_move_out_end_source(p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE e.payload ->> 'endReason' WHEN 'expiry' THEN 'expiry' WHEN 'early_termination' THEN 'early_termination' END
    FROM org.case_events e
   WHERE e.case_id = p_case_id AND e.type = 'move_out_started'
     AND e.from_state IS DISTINCT FROM e.to_state
   ORDER BY e.occurred_at DESC, e.id DESC
   LIMIT 1
$$;

-- 這件案件今天的經手方，給畫面寫「主辦」與判斷 isHost 用。p_org_id 是資料所在的組織。
-- 只告訴經手方自己與案件成員。其他人（前一手、不相干的組織、不存在的案件）得到 p_org_id，和沒有換過手相同。
CREATE FUNCTION org.case_handler(p_org_id text, p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous  text := coalesce(current_setting('app.org_id', true), '');
  v_caller  text := coalesce(nullif(current_setting('app.actor_org_id', true), ''), previous);
  v_handler text;
BEGIN
  PERFORM set_config('app.org_id', p_org_id, true);
  SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u
   WHERE u.org_id = p_org_id AND u.case_id = p_case_id AND u.ended_at IS NULL AND u.handler_org_id <> u.org_id;
  PERFORM set_config('app.org_id', previous, true);
  IF v_handler IS NULL OR (v_handler <> v_caller AND cardinality(org.case_relations_of_current_party(p_case_id)) = 0) THEN
    RETURN p_org_id;
  END IF;
  RETURN v_handler;
END
$$;
REVOKE ALL ON FUNCTION org.case_handler(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_handler(text, text) TO app_rw;

-- ============================================================================
-- 3. 哪一件委託有效

-- 一家業者在一個單位上已經成立的委託管理：案件生效中、申請已完成、申請涵蓋這個單位。不看期間，由呼叫的函式比。
CREATE FUNCTION registry.signed_mandates(p_org_id text, p_unit_id text)
RETURNS TABLE (case_id text, request_id text, owner_org_id text, scopes jsonb, term_start date, term_end date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT rc.case_id, r.id, r.owner_org_id, s.scopes, t.term_start, t.term_end
    FROM registry.request_mandate_scopes s
    JOIN registry.mandate_requests r ON r.id = s.request_id AND r.practice_org_id = p_org_id AND r.kind = 'management'
    JOIN registry.request_cases rc ON rc.case_id = s.case_id AND rc.request_id = s.request_id AND rc.org_id = p_org_id
                                  AND rc.case_kind = 'management' AND rc.state = 'active'
    LEFT JOIN registry.case_terms t ON t.case_id = rc.case_id AND t.rental_unit_id = s.rental_unit_id
   WHERE s.org_id = p_org_id AND s.rental_unit_id = p_unit_id
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, control.clock_now()) = 'completed'
     AND registry.request_grants_property(r.id, p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.signed_mandates(text, text) FROM PUBLIC;

-- 同一家業者、同一個單位、同一個委託人，在某一天有效的委託。沒有時回 NULL。
CREATE FUNCTION registry.mandate_on_day(p_org_id text, p_unit_id text, p_owner_org_id text, p_day date) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT m.case_id FROM registry.signed_mandates(p_org_id, p_unit_id) m
   WHERE m.owner_org_id = p_owner_org_id AND coalesce(m.term_start <= p_day, true) AND coalesce(m.term_end >= p_day, true)
   ORDER BY m.term_start DESC NULLS LAST, m.case_id DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.mandate_on_day(text, text, text, date) FROM PUBLIC;

-- 代操作的委託。和 0534 相同，差別有兩件：
--   - 由屋主經手的案件沒有代操作。
--   - 看日期：先看今天在期間內的委託，剛好一件就是它。下一期委託可以預先簽好，不得和今天有效的那一件一起算。
--     今天一件都沒有時，才看還沒開始的委託（案件比委託先備好），而且案件必須連到它、或還沒連到任何委託。
--     案件在一件已經結束的委託期間內就存在時不看：那是兩期委託之間的空檔，業者不得寫入。
CREATE OR REPLACE FUNCTION registry.on_behalf_request(p_case_id text)
 RETURNS TABLE(request_id text, owner_org_id text, rental_unit_id text, scopes jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'registry', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_today  date := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
  v_unit   text;
  v_linked text;
  v_since  date;
  v_found  jsonb;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR p_case_id IS NULL THEN
    RETURN;
  END IF;

  SELECT k.rental_unit_id, org.case_prerequisite_id(k.org_id, k.id, 'managed_under'), (k.created_at AT TIME ZONE 'Asia/Taipei')::date INTO v_unit, v_linked, v_since
    FROM org.cases k
   WHERE k.id = p_case_id AND k.org_id = v_org AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.handled_as IS NULL
     AND NOT org.is_handed_over('case', k.id);
  IF v_unit IS NULL THEN
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', m.request_id, 'owner_org_id', m.owner_org_id, 'scopes', m.scopes)), '[]'::jsonb) INTO v_found
    FROM registry.signed_mandates(v_org, v_unit) m
   WHERE coalesce(m.term_end >= v_today, true) AND coalesce(m.term_start <= v_today, true);
  IF jsonb_array_length(v_found) = 0 AND NOT EXISTS (
       SELECT 1 FROM org.cases p JOIN org.case_targets t ON t.org_id = p.org_id AND t.case_id = p.id AND t.rental_unit_id = v_unit
        WHERE p.org_id = v_org AND p.case_kind = 'management' AND p.term_end >= v_since
          AND (p.state IN ('terminated', 'expired') OR (p.state = 'active' AND p.term_end < v_today))) THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', m.request_id, 'owner_org_id', m.owner_org_id, 'scopes', m.scopes)), '[]'::jsonb) INTO v_found
      FROM registry.signed_mandates(v_org, v_unit) m
     WHERE m.term_start > v_today AND (v_linked IS NULL OR v_linked = m.case_id);
  END IF;
  IF jsonb_array_length(v_found) <> 1 THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_found -> 0 ->> 'request_id', v_found -> 0 ->> 'owner_org_id', v_unit, v_found -> 0 -> 'scopes';
END
$function$;

-- ============================================================================
-- 4. 換手

-- 下架原因多一種：憑這件案件的刊登，換手時就下架，不等案件結束
ALTER TABLE org.listings DROP CONSTRAINT listings_unlisted_reason_check;
ALTER TABLE org.listings ADD CONSTRAINT listings_unlisted_reason_check
  CHECK (unlisted_reason IN ('manual', 'case_signing', 'case_ended', 'property_changed', 'whole_unit_sublet', 'sublet_unit_sublet', 'case_handed_over'));

-- 入帳與設定預設帳戶只能用今天的經手方自己登錄的帳戶。前一手的帳戶就算這件案件用過，也不得沿用：租金會收進前一手的帳戶。
-- 0535 的 org.account_usable_for_case 另外放行「這件案件用過的」，只留給分錄的守門：更正換手之前的入帳時，要在原本的帳戶記反向分錄。
-- 帳戶不存在時回 true，由呼叫端與外鍵檢查。呼叫前 app.org_id 必須是資料所在的組織。誰能呼叫：app_rw，只回真或假。
CREATE FUNCTION org.account_of_case_handler(p_account_id text, p_case_id text) RETURNS boolean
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
$$;
REVOKE ALL ON FUNCTION org.account_of_case_handler(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.account_of_case_handler(text, text) TO app_rw;

-- 屋主的收款帳戶登錄在自己的組織，接手的案件與它的分錄放在業者的組織，外鍵只認同一個組織的帳戶。
-- 所以同一個帳戶在兩個組織各有一列，編號相同：畫面上選的、入帳記的、帳戶清單裡的是同一個編號。
-- 編號本來只在整張表唯一，改成在組織內唯一。所有外鍵都指向 (org_id, id)，不受影響。
ALTER TABLE org.payment_accounts DROP CONSTRAINT payment_accounts_pkey;
ALTER TABLE org.payment_accounts ADD CONSTRAINT payment_accounts_pkey PRIMARY KEY (org_id, id);

-- 今天的經手方要用自己登錄的帳戶入帳或設為預設：把那一列帶到資料所在的組織，記成經手方登錄的。已經帶過時更新名稱與停用時間。
-- 原本那一列同時鎖定：分錄在別的組織，經手方在自己的組織看不到，不鎖就改得掉已經入過帳的持有人。
-- 呼叫者的組織不是今天的經手方、資料就在自己的組織、帳戶不是自己登錄的：什麼都不做，由呼叫端照舊檢查，看不出是哪一種。
-- 誰能呼叫：app_rw，在案件資料所在的組織的交易裡。
CREATE FUNCTION org.bring_handler_account(p_account_id text, p_case_id text) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_actor   text := org.acting_org();
  v_account org.payment_accounts%ROWTYPE;
  v_retired text[];
BEGIN
  IF v_actor IS NULL OR v_actor = v_org OR NOT EXISTS (
    SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL AND u.handler_org_id = v_actor) THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_actor, true);
  SELECT a.* INTO v_account FROM org.payment_accounts a
   WHERE a.org_id = v_actor AND a.id = p_account_id AND coalesce(a.registered_by_org_id, a.org_id) = v_actor FOR NO KEY UPDATE;
  IF v_account.id IS NOT NULL AND v_account.deactivated_at IS NULL AND NOT v_account.locked_at_handover THEN
    UPDATE org.payment_accounts a SET locked_at_handover = true WHERE a.org_id = v_actor AND a.id = p_account_id;
  END IF;
  -- 一位持有人只有一個啟用中的現金收取帳戶：停用後重新登錄的，先把帶過來的舊列也停用
  IF v_account.account_kind = 'cash' THEN
    SELECT array_agg(a.id) INTO v_retired FROM org.payment_accounts a WHERE a.org_id = v_actor AND a.account_kind = 'cash' AND a.deactivated_at IS NOT NULL;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  IF v_account.id IS NULL THEN
    RETURN;
  END IF;
  UPDATE org.payment_accounts a SET deactivated_at = now()
   WHERE a.org_id = v_org AND a.registered_by_org_id = v_actor AND a.deactivated_at IS NULL AND a.id = ANY (v_retired);
  INSERT INTO org.payment_accounts AS a
    (id, org_id, name, holder_kind, holder_party_id, holder_name, account_kind, bank_code, account_last4, created_at, deactivated_at, registered_by_org_id)
  VALUES (v_account.id, v_org, v_account.name, v_account.holder_kind, v_account.holder_party_id, v_account.holder_name, v_account.account_kind,
          v_account.bank_code, v_account.account_last4, v_account.created_at, v_account.deactivated_at, v_actor)
  ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, deactivated_at = coalesce(a.deactivated_at, EXCLUDED.deactivated_at)
   WHERE a.name <> EXCLUDED.name OR (a.deactivated_at IS NULL AND EXCLUDED.deactivated_at IS NOT NULL);
END
$$;
REVOKE ALL ON FUNCTION org.bring_handler_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.bring_handler_account(text, text) TO app_rw;

-- 和 0535 相同，只換判斷
CREATE OR REPLACE FUNCTION org.cases_default_account_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.default_rent_account_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.default_rent_account_id IS DISTINCT FROM OLD.default_rent_account_id)
      AND NOT org.account_of_case_handler(NEW.default_rent_account_id, NEW.id))
     OR (NEW.default_deposit_account_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.default_deposit_account_id IS DISTINCT FROM OLD.default_deposit_account_id)
      AND NOT org.account_of_case_handler(NEW.default_deposit_account_id, NEW.id)) THEN
    RAISE EXCEPTION '這個收款帳戶不能用在這件案件' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION org.receipt_confirmations_account_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT org.account_of_case_handler(NEW.payment_account_id, NEW.case_id) THEN
    RAISE EXCEPTION '這個收款帳戶不能用在這件案件' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_confirmations_account_guard() FROM PUBLIC;
CREATE TRIGGER receipt_confirmations_account_guard BEFORE INSERT ON org.receipt_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_confirmations_account_guard();

-- 剛交給屋主的案件停在退租中、退租點交已經全部確認：屋主照自管，不需要點交證明，當下進入結算。
-- 不做的話，屋主結不了案，也沒有能做的下一步。點交證明正在簽的不動，等它走完（每日對帳會再看一次）。
-- 寫的內容和 dispatch() 收到 complete_move_out_inspection 相同（src/lib/cases/transitions.ts）。
CREATE FUNCTION org.settle_confirmed_move_out(p_case_id text) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org text := current_setting('app.org_id', true);
  v_now timestamptz := clock_timestamp();
BEGIN
  UPDATE org.cases k SET state = 'settling', state_version = k.state_version + 1, updated_at = v_now
   WHERE k.org_id = v_org AND k.id = p_case_id AND k.case_kind = 'lease' AND k.state = 'move_out'
     AND EXISTS (SELECT 1 FROM org.inspection_records r WHERE r.org_id = k.org_id AND r.case_id = k.id AND r.kind = 'move_out' AND r.state = 'confirmed')
     AND NOT EXISTS (SELECT 1 FROM org.inspection_certificates c WHERE c.org_id = k.org_id AND c.case_id = k.id AND c.kind = 'move_out' AND c.state = 'signing');
  IF FOUND THEN
    INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, actor_party_id, occurred_at)
    VALUES (registry.new_ulid(), v_org, p_case_id, 'move_out_inspection_completed', 'move_out', 'settling', '{}'::jsonb, NULL, v_now);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.settle_confirmed_move_out(text) FROM PUBLIC;

-- 把一件案件交給另一個組織經手。只給下面的函式呼叫。呼叫前 app.org_id 必須是資料所在的組織，經手紀錄必須已經鎖住。
-- p_at 早於目前那一筆的起日時取較晚的（案件在委託期滿之後才建立）。
CREATE FUNCTION org.transfer_case(p_case_id text, p_to_org_id text, p_basis text, p_basis_id text, p_at timestamptz, p_now timestamptz) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org  text := current_setting('app.org_id', true);
  v_from text;
  v_at   timestamptz;
BEGIN
  PERFORM control.require_clock(p_now);
  -- 經手紀錄之後的順序和 lockCase（src/lib/case-store/case-lock.ts）相同
  PERFORM 1 FROM org.contracts c WHERE c.org_id = v_org AND c.id = org.case_contract_id(v_org, p_case_id) FOR KEY SHARE;
  PERFORM 1 FROM org.cases k WHERE k.org_id = v_org AND k.id = p_case_id FOR NO KEY UPDATE;

  UPDATE org.case_custodies u SET ended_at = greatest(p_at, u.started_at + interval '1 millisecond')
   WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL
   RETURNING u.handler_org_id, u.ended_at INTO STRICT v_from, v_at;
  INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
  VALUES (v_org, p_case_id, p_to_org_id, p_basis, p_basis_id, v_at);

  -- 前一手以受託人與管理人員身分取得的成員資格。不關的話，前一手會以成員身分繼續讀到現在的資料。
  -- 必須在換手之後：送簽處理中的席位守門看得出他已經不是經手方（下面第 5 節）。屋主的出租人席位不動
  UPDATE org.case_members m
     SET valid_period = tstzrange(lower(m.valid_period), greatest(now(), lower(m.valid_period) + interval '1 microsecond'), '[)')
   WHERE m.org_id = v_org AND m.case_id = p_case_id AND upper_inf(m.valid_period) AND m.relation IN ('mandatary', 'practitioner') AND v_from = v_org;

  -- 換回資料所在的組織：席位重新開始。受託人取每個位置最後關閉的那一個：上線前就結束的委託，早在換手之前就關了受託人。
  -- 管理人員只取換手當下關上的：之前就換掉的人不恢復。已經離職的也不恢復，由業者自己指派
  IF p_to_org_id = v_org THEN
    INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id, party_signer_id, valid_period)
    SELECT registry.new_ulid(), m.org_id, m.case_id, m.party_id, m.relation, m.slot, m.entity_id, m.employment_id, m.party_signer_id, tstzrange(now(), NULL, '[)')
      FROM (
        SELECT DISTINCT ON (c.relation, c.slot) c.* FROM org.case_members c
         WHERE c.org_id = v_org AND c.case_id = p_case_id AND c.relation IN ('mandatary', 'practitioner') AND NOT upper_inf(c.valid_period)
         ORDER BY c.relation, c.slot, upper(c.valid_period) DESC, c.id DESC
      ) m
     WHERE NOT EXISTS (SELECT 1 FROM org.case_members o WHERE o.org_id = v_org AND o.case_id = p_case_id AND o.relation = m.relation AND o.slot IS NOT DISTINCT FROM m.slot AND upper_inf(o.valid_period))
       AND (m.relation = 'mandatary'
            OR upper(m.valid_period) >= (SELECT max(u.created_at) FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.basis = 'mandate_ended'))
       AND (m.employment_id IS NULL OR EXISTS (SELECT 1 FROM registry.practitioner_employments e WHERE e.id = m.employment_id AND e.state = 'verified' AND e.ended_on IS NULL));
  END IF;

  -- 不得沿用前一手的收款帳戶：清空之後，第一次入帳必須自己選。承辦人是前一手的人員，也清空
  UPDATE org.cases k SET default_rent_account_id = NULL, default_deposit_account_id = NULL, assignee_member_id = NULL
   WHERE k.org_id = v_org AND k.id = p_case_id
     AND (k.default_rent_account_id IS NOT NULL OR k.default_deposit_account_id IS NOT NULL OR k.assignee_member_id IS NOT NULL);

  IF p_to_org_id <> v_org THEN
    PERFORM org.settle_confirmed_move_out(p_case_id);
  END IF;
  PERFORM org.unlist_by_source_case(p_case_id, 'case_handed_over', p_now);
  -- 寫在接手方的鏈
  PERFORM org.append_case_audit('case', p_case_id, 'case.handover', 'case', p_case_id, jsonb_build_object('basis', p_basis, 'basisId', p_basis_id));
END
$$;
REVOKE ALL ON FUNCTION org.transfer_case(text, text, text, text, timestamptz, timestamptz) FROM PUBLIC;

-- 把案件連到另一件委託管理案件
CREATE FUNCTION org.relink_mandate(p_case_id text, p_mandate_case_id text) RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id)
  VALUES (current_setting('app.org_id', true), p_case_id, 'managed_under', p_mandate_case_id)
  ON CONFLICT (org_id, case_id, kind) DO UPDATE SET prerequisite_case_id = EXCLUDED.prerequisite_case_id
$$;
REVOKE ALL ON FUNCTION org.relink_mandate(text, text) FROM PUBLIC;

-- 一件委託管理案件底下、今天仍由業者經手、還沒結束的代管租賃案件。呼叫前 app.org_id 必須是業者的組織。
-- 底下：已連到這件委託，或還沒連到任何委託而單位是它的標的。
CREATE FUNCTION org.leases_under_mandate(p_mandate_case_id text) RETURNS SETOF text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT k.id FROM org.cases k
    JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL AND u.handler_org_id = k.org_id
   WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
     AND coalesce(org.case_prerequisite_id(k.org_id, k.id, 'managed_under') = p_mandate_case_id,
                  EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = k.org_id AND t.case_id = p_mandate_case_id AND t.rental_unit_id = k.rental_unit_id))
   ORDER BY k.id
$$;
REVOKE ALL ON FUNCTION org.leases_under_mandate(text) FROM PUBLIC;

-- 委託就要結束或生效：先鎖住底下案件的經手紀錄。必須在寫任何東西之前呼叫，否則會和「持有經手紀錄、等稽核鏈」的寫入互等。
-- 生效時會把同一個單位上、連到舊委託的案件改連過來（src/lib/case-store/mandate-link.ts），所以標的單位上的案件不論連到哪一件委託都鎖。
-- 誰能呼叫：app_rw，在業者組織的交易裡。回鎖了幾件。
CREATE FUNCTION org.lock_mandate_leases(p_mandate_case_id text) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  PERFORM 1 FROM org.case_custodies u
    WHERE u.org_id = current_setting('app.org_id', true) AND u.ended_at IS NULL
      AND u.case_id IN (SELECT org.leases_under_mandate(p_mandate_case_id)
                        UNION
                        SELECT k.id FROM org.cases k JOIN org.case_targets t ON t.org_id = k.org_id AND t.rental_unit_id = k.rental_unit_id AND t.case_id = p_mandate_case_id
                         WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted'))
    ORDER BY u.id FOR UPDATE;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION org.lock_mandate_leases(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_mandate_leases(text) TO app_rw;

-- 兩邊各一則站內通知，每一批各一則，不是每件案件一則。本文只寫日期與件數，不寫姓名、地址，也不寫對方接手之後的事。
-- 只給下面的函式呼叫，而且只在這一批真的有案件換手時才呼叫，所以重複執行不多寫。
-- 不用「同一件委託已經通知過」去重：同一件委託之後補交的第二批（當時被略過的案件、換回之後再換手）也要通知。
CREATE FUNCTION registry.notify_case_transfer(p_org_id text, p_party_id text, p_kind text, p_link text, p_title text, p_body text) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous   text := coalesce(current_setting('app.org_id', true), '');
  prev_actor text := coalesce(current_setting('app.actor_org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.actor_org_id', '', true);
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (registry.new_ulid(), p_org_id, p_party_id, p_kind, p_title, p_body, p_link);
  PERFORM set_config('app.org_id', previous, true), set_config('app.actor_org_id', prev_actor, true);
END
$$;
REVOKE ALL ON FUNCTION registry.notify_case_transfer(text, text, text, text, text, text) FROM PUBLIC;

-- 委託管理案件已終止或到期：底下還沒結束的代管租賃案件改由屋主經手。回換了幾件。
-- 條件全部由這裡判斷，不成立就不換，不丟錯：
--   - 案件是目前組織的委託管理案件，已終止或到期，而且來自屋主的申請（找得到屋主的組織）。
--     p_from_now 為真時，期間已過、還沒標成到期的也算（上線時不等下一次排程）。
--   - 屋主不是代辦帳號：他不能登入，業者仍是經手方，由業者的管理員結束案件。
--   - 起日那一天沒有同一家業者、同一個委託人的有效委託。有的話不換手，只改連到那一件。
--     提前終止看終止的當天：下一期委託明天才開始，今天仍然沒有有效的委託，由屋主經手，開始之後由對帳換回。
--   - 租賃案件的出租人就是委託人（屋主換了人時不交給舊屋主）。
-- 起日：到期是期滿日的隔天 00:00（台北時間），不是排程執行的時間，所以漏跑幾天結果相同。提前終止是當下。
-- p_from_now 為真時一律從當下起算（上線時的補寫與每日對帳，不回填過去）。示範資料的種子也是當下：它寫入的版本紀錄都是真實時間。
-- 送簽中的文件不擋換手。重複呼叫不多寫：換過的案件今天的經手方已經不是業者。
-- 開關 handover:mandate_ended 關掉時回 0，不換手也不改連。
CREATE FUNCTION registry.hand_over_ended_mandate(p_mandate_case_id text, p_now timestamptz, p_from_now boolean) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_mandate record;
  v_day     date;
  v_at      timestamptz;
  v_lease   record;
  v_next    text;
  v_n       integer := 0;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.hand_over_ended_mandate 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  PERFORM control.require_clock_w(p_now, 'registry.hand_over_ended_mandate');
  -- 換手被關掉（control.switches）：什麼都不做。打開之後由每日對帳補上，起日是那時的當下
  IF NOT control.switch_on('handover:mandate_ended') THEN
    RETURN 0;
  END IF;
  SELECT c.state, r.owner_org_id, r.submitted_by_party_id,
         (SELECT max(t.term_end) FROM registry.case_terms t WHERE t.case_id = c.case_id) AS term_end
    INTO v_mandate
    FROM registry.request_cases c JOIN registry.mandate_requests r ON r.id = c.request_id AND r.practice_org_id = v_org
   WHERE c.case_id = p_mandate_case_id AND c.org_id = v_org AND c.case_kind = 'management'
     AND (c.state IN ('terminated', 'expired') OR (p_from_now AND c.state = 'active'
          AND (SELECT max(t.term_end) FROM registry.case_terms t WHERE t.case_id = c.case_id) < (p_now AT TIME ZONE 'Asia/Taipei')::date));
  IF NOT FOUND OR v_mandate.owner_org_id IS NULL OR EXISTS (SELECT 1 FROM registry.proxy_owners p WHERE p.org_id = v_mandate.owner_org_id) THEN
    RETURN 0;
  END IF;
  PERFORM org.lock_mandate_leases(p_mandate_case_id);

  v_day := coalesce(v_mandate.term_end + 1, (p_now AT TIME ZONE 'Asia/Taipei')::date);
  v_at := CASE WHEN v_mandate.state = 'expired' AND NOT p_from_now AND session_user <> 'demo_seeder' THEN v_day::timestamp AT TIME ZONE 'Asia/Taipei'
               ELSE clock_timestamp() END;
  IF p_from_now OR v_mandate.state = 'terminated' THEN
    v_day := (p_now AT TIME ZONE 'Asia/Taipei')::date;
  END IF;

  FOR v_lease IN
    SELECT k.id, k.rental_unit_id FROM org.cases k
     WHERE k.org_id = v_org AND k.id IN (SELECT org.leases_under_mandate(p_mandate_case_id))
       AND NOT EXISTS (
         SELECT 1 FROM org.case_members m
          WHERE m.org_id = v_org AND m.case_id = k.id AND m.relation = 'lessor' AND upper_inf(m.valid_period)
            AND m.party_id NOT IN (SELECT d.party_id FROM org.case_members d WHERE d.org_id = v_org AND d.case_id = p_mandate_case_id AND d.relation = 'mandator')
            AND NOT EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                             WHERE om.org_id = v_mandate.owner_org_id AND u.party_id = m.party_id))
     ORDER BY k.id
  LOOP
    v_next := registry.mandate_on_day(v_org, v_lease.rental_unit_id, v_mandate.owner_org_id, v_day);
    IF v_next IS NOT NULL THEN
      PERFORM org.relink_mandate(v_lease.id, v_next);
      CONTINUE;
    END IF;
    PERFORM org.transfer_case(v_lease.id, v_mandate.owner_org_id, 'mandate_ended', p_mandate_case_id, v_at, p_now);
    v_n := v_n + 1;
  END LOOP;

  IF v_n > 0 THEN
    PERFORM registry.notify_case_transfer(v_mandate.owner_org_id, v_mandate.submitted_by_party_id, 'mandate.handed_over', '/owner/cases/' || p_mandate_case_id,
      '委託管理已結束，租約由你經手',
      format('從 %s 起，%s 件進行中的租約由你經手，承租人不必重新簽約。第一次登錄收款前，請先選收款帳戶。業者手上的押金、已收的租金、文件與鑰匙，請和業者確認交還。',
             to_char(v_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD'), v_n));
    PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.handed_over', '/cases/' || p_mandate_case_id,
      '委託管理已結束，案件不能再修改',
      format('委託期間到 %s。底下 %s 件代管租賃案件，從 %s 起你不能再修改，仍能查看自己經手期間的紀錄。',
             to_char(coalesce(v_mandate.term_end, (v_at AT TIME ZONE 'Asia/Taipei')::date), 'YYYY-MM-DD'), v_n, to_char(v_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD')));
  END IF;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.hand_over_ended_mandate(text, timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.hand_over_ended_mandate(text, timestamptz, boolean) TO app_rw;

-- 對帳：目前組織的案件，經手方和今天的委託是否一致。每日排程與委託生效時呼叫，重複執行不多寫。回換手與換回的件數。
--   1. 漏掉的換手（例如到期前一刻才建立的案件）：交給屋主，從當下起算。
--   2. 空檔之後的換回：同一家業者、同一個委託人的新委託起日已到，換回業者。起日是新委託的起日，或它簽完的時間，取較晚的。
-- p_only_take_back 為真時只做第 2 件：委託生效的交易已經寫過業者的稽核鏈，這時再鎖業者經手中的案件，會和「持有經手紀錄、等稽核鏈」的寫入互等。
CREATE FUNCTION registry.reconcile_case_handlers(p_now timestamptz, p_only_take_back boolean) RETURNS TABLE (handed_over integer, taken_back integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_today   date := (p_now AT TIME ZONE 'Asia/Taipei')::date;
  v_mandate text;
  v_back    record;
  v_seen    jsonb := '{}';
  v_to      integer := 0;
  v_from    integer := 0;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.reconcile_case_handlers 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  PERFORM control.require_clock_w(p_now, 'registry.reconcile_case_handlers');

  FOR v_mandate IN
    SELECT c.case_id FROM registry.request_cases c
     WHERE c.org_id = v_org AND c.case_kind = 'management' AND c.state IN ('terminated', 'expired')
       AND NOT p_only_take_back AND EXISTS (SELECT 1 FROM org.leases_under_mandate(c.case_id))
     ORDER BY c.case_id DESC
  LOOP
    v_to := v_to + registry.hand_over_ended_mandate(v_mandate, p_now, true);
  END LOOP;

  PERFORM 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.basis = 'mandate_ended' AND u.handler_org_id <> v_org
    AND EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = v_org AND k.id = u.case_id AND k.state NOT IN ('closed', 'aborted')
                 AND registry.mandate_on_day(v_org, k.rental_unit_id, u.handler_org_id, v_today) IS NOT NULL)
    ORDER BY u.id FOR UPDATE;
  FOR v_back IN
    SELECT k.id, u.handler_org_id, n.case_id AS mandate_case_id, t.term_start,
           greatest(coalesce(t.term_start::timestamp AT TIME ZONE 'Asia/Taipei', '-infinity'),
                    coalesce((SELECT max(e.occurred_at) FROM org.case_events e WHERE e.org_id = v_org AND e.case_id = n.case_id AND e.to_state = 'active' AND e.from_state IS DISTINCT FROM 'active'), '-infinity'),
                    u.started_at) AS started_at
      FROM org.case_custodies u
      JOIN org.cases k ON k.org_id = u.org_id AND k.id = u.case_id AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
      CROSS JOIN LATERAL (SELECT registry.mandate_on_day(v_org, k.rental_unit_id, u.handler_org_id, v_today) AS case_id) n
      LEFT JOIN registry.case_terms t ON t.case_id = n.case_id AND t.rental_unit_id = k.rental_unit_id
     WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.basis = 'mandate_ended' AND u.handler_org_id <> v_org AND n.case_id IS NOT NULL
     ORDER BY k.id
  LOOP
    PERFORM org.transfer_case(v_back.id, v_org, 'mandate_started', v_back.mandate_case_id,
      CASE WHEN session_user = 'demo_seeder' THEN clock_timestamp() ELSE least(v_back.started_at, clock_timestamp()) END, p_now);
    PERFORM org.relink_mandate(v_back.id, v_back.mandate_case_id);
    v_from := v_from + 1;
    v_seen := v_seen || jsonb_build_object(v_back.mandate_case_id, v_back.handler_org_id);
  END LOOP;
  FOR v_back IN SELECT s.key AS mandate_case_id, s.value AS owner_org_id FROM jsonb_each_text(v_seen) s LOOP
    PERFORM registry.notify_case_transfer(v_back.owner_org_id, NULL, 'mandate.taken_back', '/owner/cases/' || v_back.mandate_case_id,
      '新的委託管理開始，租約改由業者經手', '新的委託期間已經開始。你在空檔經手的租約改由業者處理，你仍能查看。');
    PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.taken_back', '/cases/' || v_back.mandate_case_id,
      '新的委託管理開始，租約由你經手', '新的委託期間已經開始，原本的代管租賃案件由你接著處理。第一次登錄收款前，請先選收款帳戶，並確認負責的管理人員。');
  END LOOP;
  RETURN QUERY SELECT v_to, v_from;
END
$$;
REVOKE ALL ON FUNCTION registry.reconcile_case_handlers(timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reconcile_case_handlers(timestamptz, boolean) TO app_rw;

-- 委託已經無效、而且沒有屋主能接手的代管租賃案件：業者仍是經手方，由業者的管理員把案件結束。其他情況沒有這個例外。
-- 沒有屋主能接手有三種：屋主使用代辦帳號（不能登入）、找不到屋主的組織（沒有來源申請的舊委託），
-- 或換手被關掉（control.switches 的 handover:mandate_ended）：關掉的期間沒有人會接手，至少要留一個出口。
-- 只回答「有沒有人能接手」，委託還有沒有效由 registry.on_behalf_mandate 回答。
-- 誰能呼叫：app_rw，在案件所在組織的交易裡。案件不是目前組織的、已交出去的，都回 false。
CREATE FUNCTION registry.case_without_successor(p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((
    SELECT o.owner_org_id IS NULL OR EXISTS (SELECT 1 FROM registry.proxy_owners p WHERE p.org_id = o.owner_org_id)
           OR NOT control.switch_on('handover:mandate_ended')
      FROM org.cases k
      CROSS JOIN LATERAL (
        SELECT coalesce(
          (SELECT r.owner_org_id FROM registry.request_cases c JOIN registry.mandate_requests r ON r.id = c.request_id
            WHERE c.org_id = k.org_id AND c.case_id = org.case_prerequisite_id(k.org_id, k.id, 'managed_under')),
          (SELECT r.owner_org_id FROM registry.mandate_requests r WHERE r.id = k.source_request_id AND r.practice_org_id = k.org_id),
          (SELECT m.owner_org_id FROM registry.request_mandate_scopes s JOIN registry.mandate_requests m ON m.id = s.request_id AND m.practice_org_id = k.org_id
            WHERE s.org_id = k.org_id AND s.rental_unit_id = k.rental_unit_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)) AS owner_org_id) o
     WHERE k.id = p_case_id AND k.org_id = nullif(current_setting('app.org_id', true), '') AND k.case_kind = 'lease' AND k.business_type = 'managed'
       AND k.handled_as IS NULL AND NOT org.is_handed_over('case', k.id)), false)
$$;
REVOKE ALL ON FUNCTION registry.case_without_successor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_without_successor(text) TO app_rw;

-- 指派經紀人與登記不動產說明書：授權的是委託案件，寫入的是租賃案件（可能在別的組織）。寫之前先鎖租賃案件的經手紀錄。
-- 不是這個組織居間的草稿租約時什麼都不鎖，也不說原因：之後的函式自己拒絕。
CREATE FUNCTION registry.lock_brokered_case(p_case_id text) RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_org    text := registry.brokered_case_org(p_case_id);
BEGIN
  IF v_org IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  PERFORM org.lock_current_handler(p_case_id);
  PERFORM set_config('app.org_id', previous, true);
END
$$;
REVOKE ALL ON FUNCTION registry.lock_brokered_case(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.lock_brokered_case(text) TO app_rw;

-- ============================================================================
-- 5. 送簽處理中的席位守門

-- 和 0521 相同，只放行換手的函式（定義者）做的兩件事：資料所在的組織已經不是經手方時收掉有效期間，與換回的同一個交易重新開始席位
-- （新委託開始的換回，與 0574 把換手退回的換回）。
-- 送簽處理中不得擋下換手。其他修改照舊拒絕，網站的連線走不到這個例外。
CREATE OR REPLACE FUNCTION org.case_seats_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_user NOT IN ('app_rw', 'demo_seeder') THEN
    IF upper_inf(OLD.valid_period) AND NOT upper_inf(NEW.valid_period) AND lower(NEW.valid_period) = lower(OLD.valid_period)
       AND (to_jsonb(NEW) - 'valid_period') = (to_jsonb(OLD) - 'valid_period')
       AND EXISTS (SELECT 1 FROM org.case_custodies u
                    WHERE u.org_id = OLD.org_id AND u.case_id = OLD.case_id AND u.ended_at IS NULL AND u.handler_org_id <> OLD.org_id) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- 分成兩層：網站的連線沒有權限讀經手紀錄，寫在同一個條件裡會直接被拒
  IF TG_OP = 'INSERT' AND current_user NOT IN ('app_rw', 'demo_seeder') THEN
    IF EXISTS (SELECT 1 FROM org.case_custodies u
                WHERE u.org_id = NEW.org_id AND u.case_id = NEW.case_id AND u.ended_at IS NULL AND u.basis IN ('mandate_started', 'handover_reverted') AND u.created_at = now()) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD.slot IS NOT NULL THEN
    PERFORM org.refuse_while_sending(OLD.org_id, ARRAY(SELECT c.id FROM org.contracts c WHERE c.org_id = OLD.org_id AND c.case_id = OLD.case_id));
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.slot IS NOT NULL THEN
    PERFORM org.refuse_while_sending(NEW.org_id, ARRAY(SELECT c.id FROM org.contracts c WHERE c.org_id = NEW.org_id AND c.case_id = NEW.case_id));
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

-- ============================================================================
-- 6. 其他看業務類型或寫「結束此案件」的地方

-- 和 0110 相同，只把業務類型改成今天照哪一種規則經手：屋主經手時由雙方確認，沒有點交證明
CREATE OR REPLACE FUNCTION org.inspection_external_completions_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind     text;
  v_business_type text;
  v_state         text;
  v_record_kind   text;
  v_record_state  text;
BEGIN
  SELECT k.case_kind, coalesce(k.handled_as, k.business_type), k.state
    INTO v_case_kind, v_business_type, v_state
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  -- 租賃自管案件由雙方確認，沒有點交證明。委託管理案件沒有承租人
  IF v_case_kind IS NULL
     OR NOT (v_case_kind IN ('master_lease', 'sublease') OR (v_case_kind = 'lease' AND v_business_type = 'managed')) THEN
    RAISE EXCEPTION '只有租賃代管、包租與轉租案件能記錄點交證明在系統外完成';
  END IF;
  IF v_state IS DISTINCT FROM 'move_out' THEN
    RAISE EXCEPTION '案件必須在退租中，才能記錄點交證明在系統外完成';
  END IF;

  SELECT r.kind, r.state INTO v_record_kind, v_record_state
    FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.inspection_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '點交紀錄不存在，或不是這個案件的';
  END IF;
  IF v_record_kind IS DISTINCT FROM 'move_out' THEN
    RAISE EXCEPTION '只有退租點交能記錄點交證明在系統外完成';
  END IF;
  IF v_record_state IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION '退租點交必須已確認，才能記錄點交證明在系統外完成';
  END IF;

  -- 線上的證明簽署中，或已經簽完：不能再記錄。簽署中要先撤回
  IF EXISTS (SELECT 1 FROM org.inspection_certificates c
              WHERE c.org_id = NEW.org_id AND c.inspection_id = NEW.inspection_id AND c.state IN ('signing', 'completed')) THEN
    RAISE EXCEPTION '點交證明簽署中或已完成，不能記錄在系統外完成';
  END IF;

  -- 完成日期不得晚於台北日期的今天
  IF NEW.completed_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '完成日期不得晚於今天';
  END IF;

  -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;
  RETURN NEW;
END
$$;

-- 和 0534 相同，只改委託管理的本文。底下有案件換手時不用這一則，用 mandate.handed_over。
-- 底下還有案件留在業者手上時（換手被關掉、屋主不是出租人，或舊版程式在流量切換之前呼叫），只寫業者不能再代操作，
-- 不寫「沒有需要由你接手的租約」：那句話在這時不是事實。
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
  v_left    boolean;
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
  v_left := v_case.case_kind = 'management' AND EXISTS (SELECT 1 FROM org.leases_under_mandate(p_case_id));
  PERFORM set_config('app.org_id', v_owner, true);
  -- 上線時先換了手、之後排程才標成到期：屋主已經收過換手的那一則，不再說「沒有需要接手的租約」
  IF EXISTS (SELECT 1 FROM org.notifications n WHERE n.org_id = v_owner AND n.kind IN ('mandate.ended', 'mandate.handed_over') AND n.link_path = v_link) THEN
    PERFORM set_config('app.org_id', v_org, true);
    RETURN QUERY SELECT 'already_notified'::text;
    RETURN;
  END IF;
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_owner, v_party, 'mandate.ended',
          CASE v_case.case_kind WHEN 'management' THEN '委託管理已結束' ELSE '委託租賃已結束' END,
          CASE v_case.case_kind
            WHEN 'management' THEN CASE WHEN v_left THEN '受託的業者不能再代你操作。' ELSE '受託的業者不能再代你操作。底下沒有需要由你接手的租約。' END
            ELSE '經紀業者不能再刊登這個租賃單位，刊登已自動下架。' END,
          v_link);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$function$;

-- ============================================================================
-- 7. 呼叫者是不是組織成員

-- 經手方切到資料所在的組織之後，app.org_id 是資料的位置，不是動作的人所屬的組織。下列函式原本拿 app.org_id 查成員資格，
-- 接手的屋主讀共有人同意書、讀任職清單時會被當成外人。查成員資格與任職改看動作的人所屬的組織，查資料照舊看 app.org_id。
-- 前一手沒有切換，動作的組織就是 app.org_id，結果不變；它讀不到換手後的資料由 org.is_handed_over 擋下。
CREATE FUNCTION org.acting_org() RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(nullif(current_setting('app.actor_org_id', true), ''), nullif(current_setting('app.org_id', true), ''))
$$;
REVOKE ALL ON FUNCTION org.acting_org() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.acting_org() TO app_rw;

-- 業者因為申請而有的物件列，委託結束後整列看不到（0085）。屋主接手的案件與合約仍指到那一列，送簽前的核對、契約的租賃標的都要讀它，
-- 所以交易切到接手的案件時，那一件案件的租賃單位的物件列讀得到。只給讀；業者自己的交易沒有切換，照舊看不到。
CREATE FUNCTION org.unit_of_handled_case() RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT k.rental_unit_id FROM org.cases k
    JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL
   WHERE k.org_id = current_setting('app.org_id', true) AND k.id = nullif(current_setting('app.actor_case_id', true), '')
     AND u.handler_org_id = nullif(current_setting('app.actor_org_id', true), '') AND u.handler_org_id <> k.org_id
$$;
REVOKE ALL ON FUNCTION org.unit_of_handled_case() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.unit_of_handled_case() TO app_rw;
CREATE POLICY properties_case_handler_read ON org.properties FOR SELECT TO app_rw
  USING (org_id = current_setting('app.org_id', true) AND rental_unit_id = (SELECT org.unit_of_handled_case()));

-- 每個函式只換一處，換不到或不只一處時失敗，不會悄悄留下舊的判斷。
DO $$
DECLARE
  f   record;
  def text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('org.list_co_owner_consents(text)',                                                    'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      ('org.read_co_owner_consent_file(text)',                                                'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      ('org.register_co_owner_consent(text,text,text,jsonb,text,text,bigint,text,text)',      'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      ('org.withdraw_co_owner_consent(text)',                                                 'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      ('org.list_consent_sign_requests(text,text,text)',                                      'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      ('registry.co_owner_consent_summary(text)',                                             'WHERE m.org_id = v_org AND u.party_id = v_party', 'WHERE m.org_id = org.acting_org() AND u.party_id = v_party'),
      -- 契約上的屋主姓名：屋主接手的案件，屋主組織自己核對過的節點也算
      ('registry.unit_owner_names(text)', 'SELECT v_org AS org_id', 'SELECT org.acting_org() AS org_id'),
      ('registry.unit_owner_names(text)', 'v.org_id = v_org AND registry.anchor_survivor', 'v.org_id = org.acting_org() AND registry.anchor_survivor'),
      ('registry.org_employments()', $q$nullif(current_setting('app.org_id', true), '')$q$, 'org.acting_org()')
    ) AS t (signature, old_text, new_text)
  LOOP
    def := pg_get_functiondef(f.signature::regprocedure);
    IF (length(def) - length(replace(def, f.old_text, ''))) <> length(f.old_text) THEN
      RAISE EXCEPTION '% 查成員資格的寫法和預期不同，沒有修改', f.signature;
    END IF;
    EXECUTE replace(def, f.old_text, f.new_text);
  END LOOP;
END
$$;
