-- 前一手只讀得到自己經手期間的紀錄（#1593，規格 #1584，ADR-0122 決議 4）
--
-- 換手之後，那件案件現在的資料對前一手整件關上，讀與寫都關。前一手改讀「迄日那一刻的紀錄」。
-- 只比建立時間不夠：案件狀態、修繕進度這類列在換手前建立、換手後才改，比建立時間會讀到之後的內容。
-- 所以每一列的每一次變動都留下當時的樣子（org.case_record_versions），讀的時候取迄日之前的最後一版。
--
-- 這個檔做下列事項：
--   1. 案件資料的版本紀錄，由觸發器寫。
--   2. 經手紀錄填迄日時，記下當時最後一版的編號；「今天的經手方」改看還沒結束的那一筆，不比時鐘。
--   3. org.handed_over：這個組織已經交出去的案件。每張案件資料表的 org_isolation 都排除它們。
--   4. 前一手讀紀錄的函式：org.handled_case_record、org.handed_over_cases。
--   5. 成員與系統的動作記在現在的經手方：org.act_for_current_handler。
-- 上線時的補寫在 0533，別的組織看得到的登記函式在 0534。
--
-- 0530 的檔頭寫「以交易開始的時間判斷」。從這個檔起改成看還沒結束的那一筆，以這裡為準。

-- ============================================================================
-- 1. 版本紀錄

CREATE TABLE org.case_record_versions (
  -- 依寫入順序遞增。同一列的先後看編號，不看時間：時鐘可能往回校正
  -- 上線前就有的列由 0533 補一版，編號是負的，永遠排在真正的版本之前
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       text NOT NULL REFERENCES control.orgs (id),
  source_table text NOT NULL,
  row_id       text NOT NULL,
  -- 這一列屬於誰：有案件編號的表是案件，合約的明細是合約，簽署檔案是簽署任務，簽署任務是簽署標的
  scope_id     text,
  -- 寫入當下的時間，不是交易開始的時間：換手前開始的交易，換手後寫的內容不得算在換手前
  recorded_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- 這一列當時的內容。空的代表被刪除
  content      jsonb
);
ALTER TABLE org.case_record_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_record_versions FORCE ROW LEVEL SECURITY;
-- org schema 的預設權限會給 app_rw 讀寫，這張表收回。內容含案件的全部欄位，只經下面的函式讀
REVOKE ALL ON org.case_record_versions FROM PUBLIC, app_rw;
REVOKE ALL ON SEQUENCE org.case_record_versions_id_seq FROM PUBLIC, app_rw;
CREATE POLICY org_isolation ON org.case_record_versions
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE INDEX case_record_versions_by_row ON org.case_record_versions (org_id, source_table, row_id, id DESC);
CREATE INDEX case_record_versions_by_scope ON org.case_record_versions (org_id, scope_id, source_table);
-- 哪些案件的分錄用到一個收款帳戶。分錄的表只給 app_rw 讀，資料庫函式從版本查
CREATE INDEX case_record_versions_by_account ON org.case_record_versions (org_id, (content ->> 'account')) WHERE source_table = 'ledger_entries';

-- 合約、簽署標的（合約、文件、點交證明書、共有人同意要求）、簽署任務或共有人同意書屬於哪一件案件。呼叫前 app.org_id 必須是資料所在的組織。
-- 上層的列已經不在時（刪除合約連帶刪它的明細，明細的觸發器先執行），從版本紀錄找它最後屬於誰。
-- 上層的列還在但沒有掛案件時回 NULL，不去翻以前掛過誰。
CREATE FUNCTION org.case_of_record(p_scope_kind text, p_scope_id text) RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_subject text := p_scope_id;
  v_case    text;
BEGIN
  IF p_scope_kind = 'case' THEN
    RETURN p_scope_id;
  END IF;
  -- 綁申請的同意書沒有合約，屬於登錄它的組織自己，不屬於案件
  IF p_scope_kind = 'co_owner_consent' THEN
    RETURN (SELECT c.case_id FROM org.co_owner_consents o JOIN org.contracts c ON c.org_id = o.org_id AND c.id = o.contract_id
             WHERE o.org_id = v_org AND o.id = p_scope_id);
  END IF;
  IF p_scope_kind NOT IN ('contract', 'subject', 'sign_task') THEN
    RAISE EXCEPTION 'org.case_of_record 不認得的種類';
  END IF;
  IF p_scope_kind = 'sign_task' THEN
    SELECT t.subject_id INTO v_subject FROM org.sign_tasks t WHERE t.org_id = v_org AND t.id = p_scope_id;
    IF NOT FOUND THEN
      SELECT v.scope_id INTO v_subject FROM org.case_record_versions v
       WHERE v.org_id = v_org AND v.source_table = 'sign_tasks' AND v.row_id = p_scope_id ORDER BY v.id DESC LIMIT 1;
    END IF;
  END IF;
  SELECT s.case_id INTO v_case
    FROM (
      SELECT c.case_id FROM org.contracts c WHERE c.org_id = v_org AND c.id = v_subject
      UNION ALL SELECT d.case_id FROM org.documents d WHERE p_scope_kind <> 'contract' AND d.org_id = v_org AND d.id = v_subject
      UNION ALL SELECT i.case_id FROM org.inspection_certificates i WHERE p_scope_kind <> 'contract' AND i.org_id = v_org AND i.id = v_subject
      UNION ALL SELECT c.case_id FROM org.consent_sign_requests q JOIN org.contracts c ON c.org_id = q.org_id AND c.id = q.contract_id
                 WHERE p_scope_kind <> 'contract' AND q.org_id = v_org AND q.id = v_subject
    ) s LIMIT 1;
  IF NOT FOUND THEN
    SELECT v.scope_id INTO v_case FROM org.case_record_versions v
     WHERE v.org_id = v_org AND v.row_id = v_subject
       AND v.source_table = ANY (CASE WHEN p_scope_kind = 'contract' THEN ARRAY['contracts'] ELSE ARRAY['contracts', 'documents', 'inspection_certificates'] END)
     ORDER BY v.id DESC LIMIT 1;
  END IF;
  RETURN v_case;
END
$$;
REVOKE ALL ON FUNCTION org.case_of_record(text, text) FROM PUBLIC;

-- 觸發器的參數：這一列屬於誰的欄位、那個欄位是哪一種編號。
-- 刪除時，案件交出去過就留一筆「已刪除」（前一手的紀錄不變）；沒有交出去過就把這一列的版本一起刪掉，
-- 草稿被刪除之後不留下內容。
CREATE FUNCTION org.capture_case_record() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_row    jsonb;
  v_scope  text;
  v_case   text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := to_jsonb(OLD);
  ELSE
    v_row := to_jsonb(NEW);
    IF TG_OP = 'UPDATE' AND to_jsonb(OLD) = v_row THEN
      RETURN NULL;
    END IF;
  END IF;
  v_scope := v_row ->> TG_ARGV[0];
  PERFORM set_config('app.org_id', v_row ->> 'org_id', true);
  IF TG_OP = 'DELETE' THEN
    v_case := org.case_of_record(TG_ARGV[1], v_scope);
    IF v_case IS NULL OR NOT EXISTS (
      SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_row ->> 'org_id' AND u.case_id = v_case AND u.ended_at IS NOT NULL
    ) THEN
      DELETE FROM org.case_record_versions v
       WHERE v.org_id = v_row ->> 'org_id' AND v.source_table = TG_TABLE_NAME AND v.row_id = v_row ->> 'id';
      PERFORM set_config('app.org_id', previous, true);
      RETURN NULL;
    END IF;
  END IF;
  INSERT INTO org.case_record_versions (org_id, source_table, row_id, scope_id, content)
  VALUES (v_row ->> 'org_id', TG_TABLE_NAME, v_row ->> 'id', v_scope, CASE WHEN TG_OP <> 'DELETE' THEN v_row END);
  PERFORM set_config('app.org_id', previous, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.capture_case_record() FROM PUBLIC;

-- 留版本的表。新增案件資料表時，在新的 migration 加觸發器，或在 src/lib/case-custody-record/coverage.ts 寫明不留的原因。
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('cases', 'id', 'case'),
      ('case_events', 'case_id', 'case'),
      ('case_targets', 'case_id', 'case'),
      ('case_social_housing_changes', 'case_id', 'case'),
      ('case_settlements', 'case_id', 'case'),
      ('case_documents', 'case_id', 'case'),
      ('documents', 'case_id', 'case'),
      ('contracts', 'case_id', 'case'),
      ('contract_events', 'contract_id', 'contract'),
      ('contract_payee_accounts', 'contract_id', 'contract'),
      ('contract_mandate_items', 'contract_id', 'contract'),
      ('sign_tasks', 'subject_id', 'subject'),
      ('sign_task_files', 'sign_task_id', 'sign_task'),
      ('deposit_ledgers', 'case_id', 'case'),
      ('deposit_holder_acknowledgments', 'case_id', 'case'),
      ('receivable_periods', 'case_id', 'case'),
      ('receipt_confirmations', 'case_id', 'case'),
      ('receipt_allocations', 'case_id', 'case'),
      ('ledger_journals', 'case_id', 'case'),
      ('ledger_entries', 'case_id', 'case'),
      ('inspection_records', 'case_id', 'case'),
      ('inspection_photos', 'case_id', 'case'),
      ('inspection_supplements', 'case_id', 'case'),
      ('inspection_confirmations', 'case_id', 'case'),
      ('inspection_demand_notices', 'case_id', 'case'),
      ('inspection_certificates', 'case_id', 'case'),
      ('inspection_external_completions', 'case_id', 'case'),
      ('repair_records', 'case_id', 'case'),
      ('repair_photos', 'case_id', 'case'),
      ('repair_internal_notes', 'case_id', 'case')
    ) AS x (name, scope_column, scope_kind)
  LOOP
    EXECUTE format(
      'CREATE TRIGGER zz_capture_case_record AFTER INSERT OR UPDATE OR DELETE ON org.%I FOR EACH ROW EXECUTE FUNCTION org.capture_case_record(%L, %L)',
      t.name, t.scope_column, t.scope_kind);
  END LOOP;
END
$$;
-- 案件成員不放進前一手的紀錄，只留版本給 org.case_record_contacts 比對：席位成員改派時會刪掉再寫，讀現在的列會隨換手之後的改派改變。
-- 觸發器用另一個名稱，和「紀錄裡有的表」分開。
CREATE TRIGGER zz_capture_case_contacts AFTER INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.capture_case_record('case_id', 'case');

-- ============================================================================
-- 2. 迄日與「今天的經手方」

-- 填迄日的當下取的版本編號。填迄日之後才寫的版本編號一定比它大，時鐘往回校正也讀不到。
ALTER TABLE org.case_custodies ADD COLUMN last_version_id bigint;
ALTER TABLE org.case_custodies ADD CONSTRAINT case_custodies_end_mark CHECK ((ended_at IS NULL) = (last_version_id IS NULL));

-- 經手的組織切到別的組織處理案件時，資料庫函式仍讀得到它自己經手的那幾筆（0530 的 handler_read 只看 app.org_id）
CREATE POLICY actor_read ON org.case_custodies FOR SELECT
  USING (handler_org_id = nullif(current_setting('app.actor_org_id', true), ''));

-- 名稱排在 case_custodies_immutable 之後：那一個先確認只填迄日，這一個再補編號。
-- 迄日得早於現在（每日換手的迄日是當天 00:00，排程晚一點才跑），不得在未來：現在的資料在填迄日時就關上。
CREATE FUNCTION org.case_custodies_mark_end() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.ended_at IS NULL THEN
    NEW.last_version_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.ended_at > clock_timestamp() + interval '1 minute' THEN
    RAISE EXCEPTION '經手紀錄的迄日不得在未來' USING ERRCODE = '23514', CONSTRAINT = 'case_custodies_end_not_future';
  END IF;
  -- 取一個新的編號當界線：之後寫的版本一定比它大
  NEW.last_version_id := nextval('org.case_record_versions_id_seq');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_custodies_mark_end() FROM PUBLIC;
CREATE TRIGGER case_custodies_mark_end BEFORE INSERT OR UPDATE ON org.case_custodies
  FOR EACH ROW EXECUTE FUNCTION org.case_custodies_mark_end();

-- 收款帳戶記下由哪個組織登錄（空的代表資料所在的組織）、換手時要不要鎖定。
-- 鎖定原本看有沒有分錄引用，換手之後前一手看不到分錄，所以在填迄日時記下來：
-- 這件案件的分錄用過的、是這件案件預設帳戶的，只記離開的那一個經手方登錄的帳戶。
-- 之後的經手方再收進前一手的帳戶，前一手看到的鎖定狀態不變。
ALTER TABLE org.payment_accounts ADD COLUMN registered_by_org_id text DEFAULT nullif(current_setting('app.actor_org_id', true), '');
ALTER TABLE org.payment_accounts ADD COLUMN locked_at_handover boolean NOT NULL DEFAULT false;

-- 一位持有人一個現金收取帳戶，各組織各算各的：別的組織登錄過，不得從錯誤訊息看出來
DROP INDEX org.payment_accounts_one_cash_per_holder;
CREATE UNIQUE INDEX payment_accounts_one_cash_per_holder
  ON org.payment_accounts (org_id, coalesce(registered_by_org_id, org_id), holder_kind, COALESCE(holder_party_id, 'name:' || holder_name))
  WHERE account_kind = 'cash' AND deactivated_at IS NULL;

-- 入帳的去重鍵由使用者的畫面帶進來，也是各組織各算各的（空的代表資料所在的組織登錄）
ALTER TABLE org.receipt_confirmations ADD COLUMN recorded_by_org_id text DEFAULT nullif(current_setting('app.actor_org_id', true), '');
ALTER TABLE org.receipt_confirmations DROP CONSTRAINT receipt_confirmations_org_id_source_external_id_key;
CREATE UNIQUE INDEX receipt_confirmations_one_per_key
  ON org.receipt_confirmations (org_id, coalesce(recorded_by_org_id, org_id), source, external_id);

CREATE FUNCTION org.case_custodies_lock_accounts() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', NEW.org_id, true);
  -- 入帳與設定預設帳戶的交易對帳戶列加共享鎖到提交（assertPaymentAccountsInOrg）。先等它們結束，下一句才看得到剛提交的內容。
  -- 不等的話，剛設定的預設帳戶不會鎖定；入帳的交易在提交前看不到自己的分錄，整筆被退回
  PERFORM 1 FROM org.payment_accounts a
    WHERE a.org_id = NEW.org_id AND coalesce(a.registered_by_org_id, a.org_id) = NEW.handler_org_id
    ORDER BY a.id FOR NO KEY UPDATE;
  UPDATE org.payment_accounts a SET locked_at_handover = true
   WHERE a.org_id = NEW.org_id AND NOT a.locked_at_handover AND coalesce(a.registered_by_org_id, a.org_id) = NEW.handler_org_id
     AND (EXISTS (SELECT 1 FROM org.case_record_versions v
                   WHERE v.org_id = NEW.org_id AND v.source_table = 'ledger_entries' AND v.scope_id = NEW.case_id AND v.content ->> 'account' = 'asset.bank.' || a.id)
          OR EXISTS (SELECT 1 FROM org.cases c
                      WHERE c.org_id = NEW.org_id AND c.id = NEW.case_id AND a.id IN (c.default_rent_account_id, c.default_deposit_account_id)));
  PERFORM set_config('app.org_id', previous, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_custodies_lock_accounts() FROM PUBLIC;
CREATE TRIGGER case_custodies_lock_accounts AFTER UPDATE ON org.case_custodies
  FOR EACH ROW WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) EXECUTE FUNCTION org.case_custodies_lock_accounts();

-- 和 0060 相同，加三件事：登錄的組織不得修改、換手時的鎖定不得解除、換手時鎖定的帳戶和有分錄引用的一樣不得改持有人與遮罩識別。
CREATE OR REPLACE FUNCTION org.payment_account_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION '收款帳戶的 ID 不得修改';
  END IF;
  IF NEW.registered_by_org_id IS DISTINCT FROM OLD.registered_by_org_id THEN
    RAISE EXCEPTION '收款帳戶由哪個組織登錄不得修改';
  END IF;
  IF OLD.locked_at_handover AND NOT NEW.locked_at_handover THEN
    RAISE EXCEPTION '換手時鎖定的收款帳戶不得解除鎖定';
  END IF;
  -- 帳戶性質（銀行或現金）從建立起就不變
  IF NEW.account_kind <> OLD.account_kind THEN
    RAISE EXCEPTION '收款帳戶不得在銀行帳戶與現金收取之間切換，請停用並新增';
  END IF;
  -- 停用是單向的
  IF OLD.deactivated_at IS NOT NULL AND NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at THEN
    RAISE EXCEPTION '已停用的收款帳戶不得重新啟用或改停用時間，請新增帳戶';
  END IF;
  -- 有分錄引用後，持有人與遮罩識別不得修改
  IF (NEW.holder_kind, NEW.holder_party_id, NEW.holder_name, NEW.bank_code, NEW.account_last4)
       IS DISTINCT FROM (OLD.holder_kind, OLD.holder_party_id, OLD.holder_name, OLD.bank_code, OLD.account_last4)
     AND (OLD.locked_at_handover OR EXISTS (
       SELECT 1 FROM org.ledger_entries
        WHERE org_id = OLD.org_id AND account = 'asset.bank.' || OLD.id
     )) THEN
    RAISE EXCEPTION '收款帳戶已有分錄引用，持有人與遮罩識別不得修改，請停用並新增';
  END IF;
  RETURN NEW;
END
$$;

-- 呼叫的組織自己用過這個去重鍵嗎。用過的那一筆可能在交出去的案件，看不到但仍算用過；別的組織用過的不回答。
-- 誰能呼叫：app_rw，在資料所在組織的交易裡。
CREATE FUNCTION org.receipt_key_used(p_source text, p_external_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.receipt_confirmations c
     WHERE c.org_id = current_setting('app.org_id', true) AND c.source = p_source AND c.external_id = p_external_id
       AND coalesce(c.recorded_by_org_id, c.org_id) = coalesce(nullif(current_setting('app.actor_org_id', true), ''), c.org_id))
$$;
REVOKE ALL ON FUNCTION org.receipt_key_used(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.receipt_key_used(text, text) TO app_rw;

CREATE INDEX case_custodies_handed_over ON org.case_custodies (org_id, case_id) WHERE ended_at IS NULL AND handler_org_id <> org_id;

-- 和 0530 相同，只換一件事：今天的經手方是還沒結束的那一筆，不比時鐘。
-- 迄日不得在未來，所以填了迄日就是已經換手。時鐘往回校正時，前一手不會又變成經手方。
CREATE OR REPLACE FUNCTION org.handled_case_org(p_org_id text, p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_result text;
BEGIN
  IF nullif(p_org_id, '') IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_org_id <> previous AND p_org_id <> coalesce(current_setting('app.actor_org_id', true), '')
     AND NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
        WHERE m.org_id = p_org_id AND u.party_id = v_party
     ) THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true);
  SELECT u.org_id INTO v_result
    FROM org.case_custodies u
   WHERE u.case_id = p_case_id AND u.handler_org_id = p_org_id AND u.ended_at IS NULL;
  PERFORM set_config('app.org_id', previous, true);
  RETURN v_result;
END
$$;

-- ============================================================================
-- 3. 現在的資料對前一手關上

-- 位置格局示意圖由哪個組織上傳。只有經手方不是資料所在的組織時才有值，空的代表資料所在的組織自己上傳
ALTER TABLE org.contract_layout_diagrams ADD COLUMN uploaded_by_org_id text DEFAULT nullif(current_setting('app.actor_org_id', true), '');

-- org.handed_over：資料放在目前組織、但今天由別的組織經手的案件與它的下層編號。
-- p_kind 是要哪一種編號：case、contract、subject（簽署標的）、sign_task、paper_signing、layout_diagram（位置格局示意圖）、payment_account（收款帳戶）。
-- 下列情況回零列，看得到現在的資料：
--   沒有組織脈絡（案件成員用自己的身分讀，另有成員的政策）
--   經手的組織切過來處理（app.actor_org_id）
--   平台營運者（另有工單與存取紀錄）
--   系統工作（app.system_task，只由排程、派送與簽署回報的交易設定）
CREATE FUNCTION org.handed_over(p_kind text) RETURNS SETOF text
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
  -- 別的組織登錄的收款帳戶關上。目前的組織正在經手的案件用到它時（案件交出去又回來）看得到，否則帳務與沖銷對不到帳戶
  IF p_kind = 'payment_account' THEN
    v_cases := coalesce(v_cases, '{}');
    RETURN QUERY
    SELECT a.id FROM org.payment_accounts a
     WHERE a.org_id = v_org AND a.registered_by_org_id <> v_actor
       AND NOT EXISTS (SELECT 1 FROM org.case_record_versions v
                        WHERE v.org_id = v_org AND v.source_table = 'ledger_entries' AND v.content ->> 'account' = 'asset.bank.' || a.id AND v.scope_id <> ALL (v_cases))
       AND NOT EXISTS (SELECT 1 FROM org.cases c
                        WHERE c.org_id = v_org AND a.id IN (c.default_rent_account_id, c.default_deposit_account_id) AND c.id <> ALL (v_cases));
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
REVOKE ALL ON FUNCTION org.handed_over(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handed_over(text) TO app_rw;

-- 同一個判斷，問單一編號。給擁有者身分的函式用：它們不受上面的政策限制，要自己問（0534）。
CREATE FUNCTION org.is_handed_over(p_kind text, p_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.handed_over(p_kind) h WHERE h = p_id)
$$;
REVOKE ALL ON FUNCTION org.is_handed_over(text, text) FROM PUBLIC;

-- 換手之後寄出的信與派送列記下案件，前一手看不到。只有經手方不是資料所在的組織時才有值（app.actor_case_id），
-- 換手前寄的信沒有值，照舊看得到。
ALTER TABLE org.notification_emails ADD COLUMN case_id text DEFAULT nullif(current_setting('app.actor_case_id', true), '');
ALTER TABLE org.outbox ADD COLUMN case_id text DEFAULT nullif(current_setting('app.actor_case_id', true), '');

-- 每張案件資料表的 org_isolation 加上「不在交出去的案件裡」。案件成員的讀取是另外的政策（member_read 等），不受影響。
-- 只管網站的連線：資料庫函式（app_owner）為了守住一致性，仍讀得到整張表。
-- 新增案件資料表時，照同一個寫法寫進它自己的 org_isolation。src/lib/case-custody-record/coverage 的測試逐表檢查。
DO $$
DECLARE
  t record;
  p record;
  v_open text;
BEGIN
  FOR t IN
    SELECT x.name, string_agg(format('coalesce(%I, '''') NOT IN (SELECT org.handed_over(%L))', x.col, x.kind), ' AND ') AS closed
      FROM (VALUES
        ('cases', 'id', 'case'),
        ('case_documents', 'case_id', 'case'),
        ('case_events', 'case_id', 'case'),
        ('case_links', 'case_id', 'case'),
        ('case_members', 'case_id', 'case'),
        ('case_remitter_ids', 'case_id', 'case'),
        ('case_renewals', 'case_id', 'case'),
        ('case_renewals', 'source_case_id', 'case'),
        ('case_settlements', 'case_id', 'case'),
        ('case_social_housing_changes', 'case_id', 'case'),
        ('case_targets', 'case_id', 'case'),
        ('contracts', 'case_id', 'case'),
        ('contract_events', 'contract_id', 'contract'),
        ('contract_layout_diagrams', 'id', 'layout_diagram'),
        ('contract_mandate_items', 'contract_id', 'contract'),
        ('contract_payee_accounts', 'contract_id', 'contract'),
        ('co_owner_consents', 'contract_id', 'contract'),
        ('deposit_holder_acknowledgments', 'case_id', 'case'),
        ('deposit_ledgers', 'case_id', 'case'),
        ('documents', 'case_id', 'case'),
        ('inspection_certificates', 'case_id', 'case'),
        ('inspection_confirmations', 'case_id', 'case'),
        ('inspection_demand_notices', 'case_id', 'case'),
        ('inspection_external_completions', 'case_id', 'case'),
        ('inspection_photos', 'case_id', 'case'),
        ('inspection_records', 'case_id', 'case'),
        ('inspection_supplements', 'case_id', 'case'),
        ('leasing_authorities', 'source_case_id', 'case'),
        ('ledger_entries', 'case_id', 'case'),
        ('ledger_journals', 'case_id', 'case'),
        ('notification_emails', 'case_id', 'case'),
        ('outbox', 'case_id', 'case'),
        ('outbox', 'subject_id', 'subject'),
        ('paper_confirmations', 'paper_signing_id', 'paper_signing'),
        ('paper_signings', 'sign_task_id', 'sign_task'),
        ('payment_accounts', 'id', 'payment_account'),
        ('receipt_allocations', 'case_id', 'case'),
        ('receipt_confirmations', 'case_id', 'case'),
        ('receivable_periods', 'case_id', 'case'),
        ('repair_internal_notes', 'case_id', 'case'),
        ('repair_photos', 'case_id', 'case'),
        ('repair_records', 'case_id', 'case'),
        ('sign_task_files', 'sign_task_id', 'sign_task'),
        ('sign_tasks', 'subject_id', 'subject'),
        ('signature_records', 'subject_id', 'subject'),
        ('signers', 'sign_task_id', 'sign_task'),
        ('signing_lapses', 'subject_id', 'subject'),
        ('sublease_consent_deliveries', 'case_id', 'case'),
        ('sublease_owner_notices', 'case_id', 'case'),
        ('sublease_owner_notices', 'master_case_id', 'case')
      ) AS x (name, col, kind)
     GROUP BY x.name
  LOOP
    v_open := format('(current_user <> ALL (ARRAY[''app_rw'', ''demo_seeder'']) OR (%s))', t.closed);
    FOR p IN
      SELECT policyname, cmd, qual, with_check FROM pg_policies
       WHERE schemaname = 'org' AND tablename = t.name AND policyname LIKE 'org\_isolation%'
    LOOP
      EXECUTE format('ALTER POLICY %I ON org.%I', p.policyname, t.name)
        || CASE WHEN p.qual IS NOT NULL THEN format(' USING ((%s) AND %s)', p.qual, v_open) ELSE '' END
        || CASE WHEN p.cmd IN ('ALL', 'UPDATE', 'INSERT') THEN format(' WITH CHECK ((%s) AND %s)', coalesce(p.with_check, p.qual), v_open) ELSE '' END;
    END LOOP;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'org.% 沒有 org_isolation 政策，沒辦法關上', t.name;
    END IF;
  END LOOP;
END
$$;

-- ============================================================================
-- 4. 前一手讀紀錄

-- 這個組織對一件案件最後一次經手的界線。今天還在經手、從來沒有經手、平台營運者：都是零列，分不出差別。
CREATE FUNCTION org.ended_custody_of(p_case_id text)
RETURNS TABLE (host_org_id text, first_started_at timestamptz, ended_at timestamptz, last_version_id bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (array_agg(u.org_id ORDER BY u.started_at DESC))[1], min(u.started_at), max(u.ended_at),
         (array_agg(u.last_version_id ORDER BY u.started_at DESC))[1]
    FROM org.case_custodies u
   WHERE u.case_id = p_case_id AND u.handler_org_id = nullif(current_setting('app.org_id', true), '')
     AND coalesce(current_setting('app.operator_id', true), '') = ''
  HAVING count(*) > 0 AND bool_and(u.ended_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION org.ended_custody_of(text) FROM PUBLIC;

-- 界線之前的最後一版。p_scopes 是案件、合約或簽署任務的編號。呼叫前 app.org_id 必須是資料所在的組織。
-- 先找曾經屬於這些編號的列，再看那一列最後一版還屬不屬於：合約改掛別的案件之後，不得算在原本的案件。
CREATE FUNCTION org.case_record_as_of(p_tables text[], p_scopes text[], p_ended_at timestamptz, p_last_version_id bigint)
RETURNS TABLE (source_table text, content jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.source_table, r.content
    FROM (
      SELECT DISTINCT ON (v.source_table, v.row_id) v.source_table, v.row_id, v.scope_id, v.content
        FROM org.case_record_versions v
       WHERE v.org_id = current_setting('app.org_id', true)
         AND v.source_table = ANY (p_tables)
         AND v.id <= p_last_version_id AND v.recorded_at < p_ended_at
         AND (v.source_table, v.row_id) IN (
           SELECT m.source_table, m.row_id FROM org.case_record_versions m
            WHERE m.org_id = current_setting('app.org_id', true) AND m.scope_id = ANY (p_scopes) AND m.source_table = ANY (p_tables))
       ORDER BY v.source_table, v.row_id, v.id DESC
    ) r
   WHERE r.content IS NOT NULL AND r.scope_id = ANY (p_scopes)
   ORDER BY r.source_table, r.row_id
$$;
REVOKE ALL ON FUNCTION org.case_record_as_of(text[], text[], timestamptz, bigint) FROM PUBLIC;

-- 還有沒有人引用這張位置格局示意圖：現在的合約，或某個前一手的紀錄裡的合約。看得到全部引用，不受界線限制。
-- 呼叫前 app.org_id 必須是資料所在的組織。
CREATE FUNCTION org.layout_diagram_in_use(p_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = current_setting('app.org_id', true) AND c.fields ->> 'layoutDiagramId' = p_id)
      OR EXISTS (
        SELECT 1 FROM org.case_custodies u
         CROSS JOIN LATERAL org.case_record_as_of(ARRAY['contracts'], ARRAY[u.case_id], u.ended_at, u.last_version_id) r
         WHERE u.org_id = current_setting('app.org_id', true) AND u.ended_at IS NOT NULL AND r.content -> 'fields' ->> 'layoutDiagramId' = p_id)
$$;
REVOKE ALL ON FUNCTION org.layout_diagram_in_use(text) FROM PUBLIC;

-- 和 0520 相同，只換兩件事：以擁有者的身分查引用（刪的人看不到交出去的合約），前一手紀錄裡的引用也算。
CREATE OR REPLACE FUNCTION org.contract_layout_diagrams_guard() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '位置格局示意圖建立後不得修改，請上傳新的圖';
  END IF;
  PERFORM 1 FROM org.contract_layout_diagrams d WHERE d.org_id = OLD.org_id AND d.id = OLD.id FOR UPDATE;
  IF org.layout_diagram_in_use(OLD.id) THEN
    RAISE EXCEPTION '還有契約引用這張位置格局示意圖，不得刪除' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END
$$;

-- 沒有人引用時刪掉這張圖的資料列，回檔案位置；還有引用、或圖不存在時回 NULL。
-- 誰能呼叫：app_rw，在資料所在組織的交易裡。只刪得掉沒有人引用的圖，所以不另外檢查是誰上傳的。
CREATE FUNCTION org.release_layout_diagram(p_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_key text;
BEGIN
  IF NOT org.layout_diagram_in_use(p_id) THEN
    DELETE FROM org.contract_layout_diagrams d WHERE d.org_id = current_setting('app.org_id', true) AND d.id = p_id RETURNING d.object_key INTO v_key;
  END IF;
  RETURN v_key;
END
$$;
REVOKE ALL ON FUNCTION org.release_layout_diagram(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.release_layout_diagram(text) TO app_rw;

-- 一列在紀錄裡要給這個組織看的內容。接手的組織日後也變成前一手時，看不到更前一手寫的內部備註與原因文字。
-- 判斷看那段文字第一次出現的時間，不看這一列最後改的時間：別人經手時寫的原因，後來因為改別的欄位又存了一版，仍是別人寫的。
-- 內部備註整列不回（NULL），其他只清空那個欄位。呼叫前 app.org_id 必須是資料所在的組織。
CREATE FUNCTION org.case_record_for_handler(p_case_id text, p_handler_org_id text, p_source_table text, p_content jsonb) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org    text := current_setting('app.org_id', true);
  v_field  text;
  v_wrote  timestamptz;
BEGIN
  v_field := CASE p_source_table
    WHEN 'repair_internal_notes' THEN 'body'
    WHEN 'repair_records' THEN 'cancel_reason'
    WHEN 'case_events' THEN 'payload'
    WHEN 'contract_events' THEN 'note'
    WHEN 'ledger_journals' THEN 'reason'
    WHEN 'case_social_housing_changes' THEN 'reason'
    WHEN 'case_settlements' THEN 'note'
  END;
  IF v_field IS NULL OR coalesce(p_content ->> v_field, '') IN ('', '{}') THEN
    RETURN p_content;
  END IF;
  SELECT v.recorded_at INTO v_wrote FROM org.case_record_versions v
   WHERE v.org_id = v_org AND v.source_table = p_source_table AND v.row_id = p_content ->> 'id' AND v.content -> v_field = p_content -> v_field
   ORDER BY v.id LIMIT 1;
  -- 「建立案件」那一筆不看起日：它之前沒有別的經手方
  IF EXISTS (
    SELECT 1 FROM org.case_custodies u
     WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.handler_org_id = p_handler_org_id
       AND (u.basis = 'case_created' OR u.started_at <= v_wrote) AND (u.ended_at IS NULL OR v_wrote < u.ended_at)
  ) THEN
    RETURN p_content;
  END IF;
  IF p_source_table = 'repair_internal_notes' THEN
    RETURN NULL;
  END IF;
  RETURN p_content || jsonb_build_object(v_field, NULL);
END
$$;
REVOKE ALL ON FUNCTION org.case_record_for_handler(text, text, text, jsonb) FROM PUBLIC;

-- 一件案件在界線之前已知的 Email 與電話，去重複的文字陣列。只給伺服器比對用：前一手讀到的文字裡出現它們就拿掉，
-- 不得回給瀏覽器（src/lib/case-custody-record/contacts.ts）。呼叫前 app.org_id 必須是資料所在的組織。
-- 聯絡資料存在下列地方。新增存聯絡資料的地方時，在這裡補上：
--   案件成員        control.parties.email（org.case_members 指到的人，含期間已經結束的）。成員沒有電話欄位，電話只在合約上
--   簽署人          org.signers.email：合約、案件文件、點交證明與共有人同意書的簽署任務。簽署人沒有電話欄位
--   合約            org.contracts.fields 裡鍵名含 email、phone、contact 的文字，不論在哪一層：雙方的 *Email、partyA、partyB、
--                   terms.*、mandatorContact、mandatary、manager、broker、附件三的 manager、contactOther、contactNote
--   案件文件        org.documents.field_values，同一個規則。附件二與不動產說明書目前沒有這類欄位，之後加了就自動涵蓋
--   刊登詢問        org.listing_inquiries 的 phone、email：從詢問擬約的承租人
--   代辦申請        registry.mandate_requests.proxy_owner_contact 的 phone：屋主填的，草稿存檔之後才進合約
--   共有人          org.consent_sign_request_contacts 的 phone、email
-- 成員、合約與文件看界線之前的每一版，不只最後一版：換過承租人或改過電話時，標題與備註可能還寫著舊的。
-- 換手之前就改派掉的席位成員不在內：還沒交出去的案件，刪掉的列不留版本。
-- 簽署人建立後不刪、Email 不改，所以直接讀現在的列，只算界線之前建立的。
-- 詢問只算已經擬約的，它的聯絡資料不會清除。
-- 最後兩種在申請結束或完成、要求結束時依個資的規定清除，不得為了比對另外留一份。清除之後，只有它們知道的電話與 Email 只靠第二層，
-- 前一手可能看到原本拿掉的號碼（ADR-0122 決議 4 寫了這個限制）。
CREATE FUNCTION org.case_record_contacts(p_case_id text, p_ended_at timestamptz, p_last_version_id bigint) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH own AS (
    SELECT v.source_table, v.row_id, v.content, coalesce(v.content -> 'fields', v.content -> 'field_values') AS fields
      FROM org.case_record_versions v
     WHERE v.org_id = current_setting('app.org_id', true) AND v.source_table IN ('case_members', 'contracts', 'documents', 'inspection_certificates')
       AND v.scope_id = p_case_id AND v.id <= p_last_version_id AND v.recorded_at < p_ended_at AND v.content IS NOT NULL
  ), consents AS (
    SELECT q.id FROM org.consent_sign_requests q
     WHERE q.org_id = current_setting('app.org_id', true) AND q.created_at < p_ended_at
       AND q.contract_id IN (SELECT o.row_id FROM own o WHERE o.source_table = 'contracts')
  )
  SELECT coalesce(jsonb_agg(DISTINCT x.contact), '[]'::jsonb)
    FROM (
      SELECT p.email AS contact
        FROM own o JOIN control.parties p ON p.id = o.content ->> 'party_id'
       WHERE o.source_table = 'case_members'
      UNION
      SELECT s.email
        FROM org.sign_tasks t JOIN org.signers s ON s.org_id = t.org_id AND s.sign_task_id = t.id
       WHERE t.org_id = current_setting('app.org_id', true) AND t.created_at < p_ended_at
         AND t.subject_id IN (SELECT o.row_id FROM own o UNION SELECT c.id FROM consents c)
      UNION
      SELECT unnest(ARRAY[k.phone, k.email])
        FROM org.consent_sign_request_contacts k
       WHERE k.org_id = current_setting('app.org_id', true) AND k.request_id IN (SELECT c.id FROM consents c)
      UNION
      SELECT unnest(ARRAY[i.phone, i.email])
        FROM org.listing_inquiries i
       WHERE i.org_id = current_setting('app.org_id', true) AND i.created_at < p_ended_at
         AND i.contract_id IN (SELECT o.row_id FROM own o WHERE o.source_table = 'contracts')
      UNION
      SELECT r.proxy_owner_contact ->> 'phone'
        FROM registry.request_cases c JOIN registry.mandate_requests r ON r.id = c.request_id
       WHERE c.org_id = current_setting('app.org_id', true) AND c.case_id = p_case_id
         AND coalesce(r.proxy_contact_notice_at, r.proxy_confirmed_at) < p_ended_at
      UNION
      SELECT f.value #>> '{}'
        FROM own o CROSS JOIN LATERAL jsonb_path_query(
               o.fields, '$.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "email|phone|contact" flag "i").value ? (@.type() == "string")') AS f(value)
    ) x
   WHERE btrim(x.contact) <> ''
$$;
REVOKE ALL ON FUNCTION org.case_record_contacts(text, timestamptz, bigint) FROM PUBLIC;

-- org.handled_case_record：前一手讀一件案件在迄日那一刻的紀錄。tables 的鍵是表名，值是那張表的列；contacts 是已知的聯絡資料，只用來比對。
-- 誰能呼叫：app_rw，只回答交易的組織自己。今天還在經手（讀現在的資料）、從來沒有經手、案件不存在：都回 NULL。
-- 回傳的是資料庫的列，含不給人看的欄位（流水號、檔案位置）。只給 src/lib/case-custody-record 用，由它挑欄位。
CREATE FUNCTION org.handled_case_record(p_case_id text) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous    text := coalesce(current_setting('app.org_id', true), '');
  b           record;
  v_contracts text[];
  v_subjects  text[];
  v_tasks     text[];
  v_contacts  jsonb;
  v_result    jsonb;
BEGIN
  SELECT * INTO b FROM org.ended_custody_of(p_case_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.org_id', b.host_org_id, true);

  SELECT coalesce(array_agg(r.content ->> 'id') FILTER (WHERE r.source_table = 'contracts'), '{}'), coalesce(array_agg(r.content ->> 'id'), '{}')
    INTO v_contracts, v_subjects
    FROM org.case_record_as_of(ARRAY['contracts', 'documents', 'inspection_certificates'], ARRAY[p_case_id], b.ended_at, b.last_version_id) r;
  v_subjects := v_subjects || ARRAY(SELECT q.id FROM org.consent_sign_requests q WHERE q.org_id = b.host_org_id AND q.contract_id = ANY (v_contracts));
  SELECT coalesce(array_agg(r.content ->> 'id'), '{}') INTO v_tasks
    FROM org.case_record_as_of(ARRAY['sign_tasks'], v_subjects, b.ended_at, b.last_version_id) r;

  SELECT jsonb_object_agg(s.source_table, s.items) INTO v_result
    FROM (
      SELECT x.source_table, jsonb_agg(x.content ORDER BY x.content ->> 'id') AS items
        FROM (
          SELECT r.source_table, org.case_record_for_handler(p_case_id, previous, r.source_table, r.content) AS content
            FROM (
              SELECT * FROM org.case_record_as_of(ARRAY[
                'cases', 'case_events', 'case_targets', 'case_social_housing_changes', 'case_settlements', 'case_documents', 'documents', 'contracts',
                'deposit_ledgers', 'deposit_holder_acknowledgments', 'receivable_periods', 'receipt_confirmations', 'receipt_allocations',
                'ledger_journals', 'ledger_entries',
                'inspection_records', 'inspection_photos', 'inspection_supplements', 'inspection_confirmations', 'inspection_demand_notices',
                'inspection_certificates', 'inspection_external_completions', 'repair_records', 'repair_photos', 'repair_internal_notes'
              ], ARRAY[p_case_id], b.ended_at, b.last_version_id)
              UNION ALL
              SELECT * FROM org.case_record_as_of(ARRAY['contract_events', 'contract_payee_accounts', 'contract_mandate_items'], v_contracts, b.ended_at, b.last_version_id)
              UNION ALL
              SELECT * FROM org.case_record_as_of(ARRAY['sign_tasks'], v_subjects, b.ended_at, b.last_version_id)
              UNION ALL
              SELECT * FROM org.case_record_as_of(ARRAY['sign_task_files'], v_tasks, b.ended_at, b.last_version_id)
              UNION ALL
              -- 當時的合約引用的位置格局示意圖。圖建立後不得修改，紀錄引用著就刪不掉，所以直接讀現在的列
              SELECT 'contract_layout_diagrams', to_jsonb(d) FROM org.contract_layout_diagrams d
               WHERE d.org_id = b.host_org_id AND d.id IN (
                 SELECT k.content -> 'fields' ->> 'layoutDiagramId' FROM org.case_record_as_of(ARRAY['contracts'], ARRAY[p_case_id], b.ended_at, b.last_version_id) k)
            ) r
        ) x
       WHERE x.content IS NOT NULL
       GROUP BY x.source_table
    ) s;
  v_contacts := org.case_record_contacts(p_case_id, b.ended_at, b.last_version_id);
  PERFORM set_config('app.org_id', previous, true);
  RETURN jsonb_build_object('endedAt', b.ended_at, 'startedAt', b.first_started_at, 'contacts', v_contacts, 'tables', coalesce(v_result, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION org.handled_case_record(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handled_case_record(text) TO app_rw;

-- org.handed_over_cases：這個組織經手過、今天不再經手的案件。標題、種類與狀態是迄日那一刻的。只回答交易的組織自己。
-- contacts 是那件案件已知的聯絡資料，只給伺服器拿去比對標題，不得回給瀏覽器。
CREATE FUNCTION org.handed_over_cases()
RETURNS TABLE (case_id text, title text, case_kind text, state text, started_at timestamptz, ended_at timestamptz, contacts jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_ended  jsonb;
  r        record;
  v_case   jsonb;
BEGIN
  -- 先整批讀出來再換組織：迴圈中途換 app.org_id，還沒讀到的列會被讀取政策擋掉
  SELECT jsonb_agg(to_jsonb(b) || jsonb_build_object('id', c.id)) INTO v_ended
    FROM (SELECT DISTINCT u.case_id AS id FROM org.case_custodies u WHERE u.handler_org_id = nullif(previous, '') AND u.ended_at IS NOT NULL) c
    CROSS JOIN LATERAL org.ended_custody_of(c.id) b;
  FOR r IN
    SELECT * FROM jsonb_to_recordset(coalesce(v_ended, '[]'::jsonb))
      AS x(id text, host_org_id text, first_started_at timestamptz, ended_at timestamptz, last_version_id bigint)
     ORDER BY x.ended_at DESC, x.id DESC
  LOOP
    PERFORM set_config('app.org_id', r.host_org_id, true);
    v_case := NULL;
    SELECT x.content INTO v_case FROM org.case_record_as_of(ARRAY['cases'], ARRAY[r.id], r.ended_at, r.last_version_id) x;
    contacts := org.case_record_contacts(r.id, r.ended_at, r.last_version_id);
    PERFORM set_config('app.org_id', previous, true);
    case_id := r.id;
    title := v_case ->> 'title';
    case_kind := v_case ->> 'case_kind';
    state := v_case ->> 'state';
    started_at := r.first_started_at;
    ended_at := r.ended_at;
    RETURN NEXT;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION org.handed_over_cases() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handed_over_cases() TO app_rw;

-- 剛刪掉的點交草稿照片，是不是在某個前一手的紀錄裡。是的話檔案本體要留著：檔案不見了，前一手就推得出換手之後有人刪了它。
-- 前一手讀得到的檔案裡，只有點交草稿的照片刪得掉。誰能呼叫：app_rw，在資料所在組織的交易裡，刪掉那一列之後。
CREATE FUNCTION org.earlier_record_has_photo(p_case_id text, p_photo_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.case_custodies u
     CROSS JOIN LATERAL org.case_record_as_of(ARRAY['inspection_photos'], ARRAY[u.case_id], u.ended_at, u.last_version_id) r
     WHERE u.org_id = nullif(current_setting('app.org_id', true), '') AND u.case_id = p_case_id AND u.ended_at IS NOT NULL
       AND r.content ->> 'id' = p_photo_id)
$$;
REVOKE ALL ON FUNCTION org.earlier_record_has_photo(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.earlier_record_has_photo(text, text) TO app_rw;

-- ============================================================================
-- 5. 成員與系統的動作記在現在的經手方

-- 承租人與屋主的動作、排程與簽署回報，都在資料所在組織的交易裡執行。換手之後，它們的稽核與通知必須到現在的經手方，
-- 否則前一手從自己的稽核鏈與通知看得到之後的動作（修訂 ADR-0122 決議 6）。
-- 現在的經手方就是資料所在的組織時，什麼都不設，行為和之前相同。
-- 誰能呼叫：app_rw，只在系統工作，或目前身分是這件案件的成員時。成員的有效期由 authorize() 判斷，這裡不重判。
-- 系統工作可能在同一個交易處理好幾件案件，所以每次先清掉上一件的設定。
-- 回傳現在的經手方；案件不在目前的組織、或編號沒有對到案件時回 NULL。
CREATE FUNCTION org.act_for_current_handler(p_scope_kind text, p_scope_id text) RETURNS text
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
  SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL;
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
REVOKE ALL ON FUNCTION org.act_for_current_handler(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.act_for_current_handler(text, text) TO app_rw;

-- 站內通知寫進現在的經手方的組織（notify()）。讀取仍只有自己組織的。
CREATE POLICY handler_insert ON org.notifications FOR INSERT
  WITH CHECK (org_id = nullif(current_setting('app.actor_org_id', true), ''));
