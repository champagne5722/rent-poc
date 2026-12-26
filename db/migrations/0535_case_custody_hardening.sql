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

-- 同上，但呼叫端手上只有合約或同意書的編號（種類同 org.case_of_record）。回能不能繼續：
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
    PERFORM 1 FROM org.case_custodies u WHERE u.org_id = current_setting('app.org_id', true) AND u.case_id = v_case AND u.ended_at IS NULL FOR SHARE;
    RETURN true;
  END IF;
  RETURN v_case IS NULL
      OR org.lock_handled_case(coalesce(nullif(current_setting('app.actor_org_id', true), ''), current_setting('app.org_id', true)), v_case) IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION org.lock_handled_record(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_handled_record(text, text) TO app_rw;

-- 和 0532 相同，只加一件事：查現在的經手方時取共享鎖。成員與系統的動作都先經過這裡，所以之後的稽核一定記在提交當下的經手方。
-- 換手先開始時：等到之後，原來那一筆已經有迄日，新的一筆不在這個陳述式的快照裡，所以再查一次。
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
  LOOP
    SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL FOR SHARE;
    EXIT WHEN FOUND OR NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL);
  END LOOP;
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
