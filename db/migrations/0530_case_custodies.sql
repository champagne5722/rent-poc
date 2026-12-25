-- 經手紀錄：每件案件從哪天起由哪個組織經手（#1592，規格 #1584，ADR-0122）
--
-- org.cases.org_id（主辦組織）只表示資料放在哪個組織。誰能處理案件，看這張表今天有效的那一筆。
-- 這個檔只換判斷的來源：每件案件只有「建立案件」一筆，經手方就是主辦組織，每一種使用者能做的事和之前相同。
-- 換手（委託結束、新的委託、所有權變更）的寫入由後面的票加。
--
-- 限制（資料庫守住，擁有者也受限）：
--   - 建立案件的同一個交易寫第一筆（org.cases 的觸發器），所以任何一種建立案件的入口都不會漏。
--   - 期間是 [起日, 迄日)：前一筆的迄日就是下一筆的起日。不得重疊、不得有空檔、最後一筆沒有迄日。
--     換手要改兩列（前一筆填迄日、加新的一筆），所以在交易提交時才檢查（延後的約束觸發器）。
--   - 只增不改：唯一能改的是把空的迄日填上。不得單獨刪除、不得清空。整件案件被刪除時（還沒有事件的草稿）才跟著刪。
-- 欄位存時間點，不存日期：委託提前終止當下生效時，同一天的紀錄要分得出是誰經手期間寫的。每日換手的起日是台北時間當天 00:00。
--
-- 讀寫：app_rw 沒有任何權限。讀只經 org.handled_case_org，它只回答「這個組織今天是不是經手方」，不回傳紀錄。

CREATE TABLE org.case_custodies (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- 案件所在的組織（主辦組織），和 org.cases.org_id 相同
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  -- 這段期間經手的組織
  handler_org_id text NOT NULL REFERENCES control.orgs (id),
  -- 依據：case_created 建立案件、mandate_ended 委託結束、mandate_started 新的委託、ownership_changed 所有權變更
  basis          text NOT NULL CHECK (basis IN ('case_created', 'mandate_ended', 'mandate_started', 'ownership_changed')),
  -- 依據的編號：建立案件是案件自己，委託是委託管理案件，所有權變更是那一筆變更
  basis_id       text NOT NULL CHECK (basis_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  started_at     timestamptz NOT NULL,
  ended_at       timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) ON DELETE CASCADE,
  CONSTRAINT case_custodies_period_order CHECK (ended_at IS NULL OR ended_at > started_at),
  CONSTRAINT case_custodies_created_by_host CHECK (basis <> 'case_created' OR (handler_org_id = org_id AND basis_id = case_id))
);
ALTER TABLE org.case_custodies ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_custodies FORCE ROW LEVEL SECURITY;
-- org schema 的預設權限會給 app_rw 讀寫，這張表收回
REVOKE ALL ON org.case_custodies FROM PUBLIC, app_rw;

-- 並行換手時的最後一道防線：延後檢查看不到別的交易還沒提交的列，唯一鍵看得到
CREATE UNIQUE INDEX case_custodies_one_open ON org.case_custodies (org_id, case_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX case_custodies_one_created ON org.case_custodies (org_id, case_id) WHERE basis = 'case_created';
CREATE INDEX case_custodies_by_handler ON org.case_custodies (handler_org_id, case_id, started_at);

-- 寫入在案件所在組織的脈絡
CREATE POLICY org_isolation ON org.case_custodies
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 組織讀得到自己經手的那幾筆。案件放在別的組織時，靠這一條判斷是不是經手方
CREATE POLICY handler_read ON org.case_custodies FOR SELECT
  USING (handler_org_id = current_setting('app.org_id', true));

CREATE TRIGGER case_custodies_fill_id BEFORE INSERT ON org.case_custodies
  FOR EACH ROW EXECUTE FUNCTION registry.fill_case_row_id();

-- ============================================================================
-- 只增不改

CREATE FUNCTION org.case_custodies_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
       AND (to_jsonb(NEW) - 'ended_at') = (to_jsonb(OLD) - 'ended_at') THEN
      RETURN NEW;
    END IF;
  END IF;
  -- 案件刪除時連帶刪：連帶刪除執行時，案件那一列已經不在。單獨刪紀錄時案件還在，不放行
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM org.cases c WHERE c.org_id = OLD.org_id AND c.id = OLD.case_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '經手紀錄只增不改：只能把還沒結束的那一筆填上迄日' USING ERRCODE = '42501';
END
$$;
REVOKE ALL ON FUNCTION org.case_custodies_guard() FROM PUBLIC;

CREATE TRIGGER case_custodies_immutable BEFORE UPDATE OR DELETE ON org.case_custodies
  FOR EACH ROW EXECUTE FUNCTION org.case_custodies_guard();
CREATE TRIGGER case_custodies_no_truncate BEFORE TRUNCATE ON org.case_custodies
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_custodies_guard();

-- ============================================================================
-- 期間連續

-- 定義者：提交時的組織脈絡不一定是案件所在的組織，所以換過去查，查完還原。
-- 依起日排序後，每一筆的迄日必須等於下一筆的起日。最後一筆沒有下一筆，所以迄日必須是空的。
-- 錯誤訊息不寫案件編號與組織。
CREATE FUNCTION org.case_custodies_check_continuous() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_broken boolean;
BEGIN
  PERFORM set_config('app.org_id', NEW.org_id, true);
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT u.ended_at, u.basis,
             lead(u.started_at) OVER w AS next_started_at,
             row_number() OVER w AS n
        FROM org.case_custodies u
       WHERE u.org_id = NEW.org_id AND u.case_id = NEW.case_id
      WINDOW w AS (ORDER BY u.started_at)
    ) s
    WHERE s.ended_at IS DISTINCT FROM s.next_started_at OR (s.n = 1) <> (s.basis = 'case_created')
  ) INTO v_broken;
  PERFORM set_config('app.org_id', previous, true);
  IF v_broken THEN
    RAISE EXCEPTION '經手紀錄的期間不得重疊，也不得有空檔' USING ERRCODE = '23514', CONSTRAINT = 'case_custodies_continuous';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_custodies_check_continuous() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER case_custodies_continuous AFTER INSERT OR UPDATE ON org.case_custodies
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION org.case_custodies_check_continuous();

-- ============================================================================
-- 建立案件時寫第一筆

-- 起日是案件的建立時間。網站寫入的建立時間來自應用程式的時鐘，可能比資料庫的時鐘快幾秒，
-- 這時改用交易的時間，否則建立的當下會變成沒有人經手。
CREATE FUNCTION org.cases_first_custody() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', NEW.org_id, true);
  INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
  VALUES (NEW.org_id, NEW.id, NEW.org_id, 'case_created', NEW.id, least(NEW.created_at, now()));
  PERFORM set_config('app.org_id', previous, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.cases_first_custody() FROM PUBLIC;

CREATE TRIGGER cases_first_custody AFTER INSERT ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.cases_first_custody();

-- ============================================================================
-- 判斷

-- org.handled_case_org：p_org_id 今天是這件案件的經手方時，回案件所在的組織。不是時回 NULL。
-- 誰能呼叫：app_rw。只能替自己問：p_org_id 是交易的組織、代表的組織（app.actor_org_id，見下），或目前身分是它的成員
--   （案件成員的交易沒有組織脈絡）。替別人問、案件不存在、不是經手方，三種都回 NULL，分不出差別。
-- 以交易開始的時間判斷，和案件成員的有效期間用同一個時鐘。
-- 「建立案件」那一筆不看起日：它之前沒有別的經手方。資料庫的時鐘被往回校正時，案件不會變成沒有人能處理。
CREATE FUNCTION org.handled_case_org(p_org_id text, p_case_id text) RETURNS text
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
   WHERE u.case_id = p_case_id AND u.handler_org_id = p_org_id
     AND (u.started_at <= now() OR u.basis = 'case_created') AND (u.ended_at IS NULL OR u.ended_at > now());
  PERFORM set_config('app.org_id', previous, true);
  RETURN v_result;
END
$$;
REVOKE ALL ON FUNCTION org.handled_case_org(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.handled_case_org(text, text) TO app_rw;

-- ============================================================================
-- 稽核：接手的組織寫入別的組織的案件時，記在自己的鏈（ADR-0122，修訂 ADR-0019 決議 2）
--
-- app.actor_org_id 與 app.actor_case_id 只由 withCaseHandlerTx 設定，和 app.org_id 一樣只在交易內有效：
--   app.org_id        資料放在哪個組織（案件所在的組織）
--   app.actor_org_id  動作的人代表哪個組織。沒有設定時就是 app.org_id，之前的行為不變
-- 原因：一個組織讀得到自己整條鏈。記在案件所在的組織，前一手就會看到接手之後的動作。

SET LOCAL ROLE audit_owner;

CREATE OR REPLACE FUNCTION audit.current_chain() RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_chain text := coalesce(nullif(current_setting('app.actor_org_id', true), ''), nullif(current_setting('app.org_id', true), ''));
BEGIN
  IF v_chain IS NULL THEN
    SELECT o.id INTO v_chain FROM control.orgs o WHERE o.is_platform;
    IF v_chain IS NULL THEN
      RAISE EXCEPTION '找不到平台組織，無法決定稽核鏈';
    END IF;
  END IF;
  RETURN v_chain;
END
$$;

-- 和 0010 相同，只多一件事：有 app.actor_case_id 時，payload 一律記下案件編號，不靠呼叫端記得。
CREATE OR REPLACE FUNCTION audit.append(
  p_action      text,
  p_object_type text  DEFAULT NULL,
  p_object_id   text  DEFAULT NULL,
  p_payload     jsonb DEFAULT '{}'::jsonb,
  p_actor_type  text  DEFAULT NULL,
  p_actor_id    text  DEFAULT NULL
) RETURNS audit.event_ref
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_operator text := nullif(current_setting('app.operator_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_case     text := nullif(current_setting('app.actor_case_id', true), '');
  v_payload  jsonb := p_payload;
  v_type     text := p_actor_type;
  v_id       text := p_actor_id;
BEGIN
  IF v_type IS NOT NULL AND v_type NOT IN ('party', 'system') THEN
    RAISE EXCEPTION '明確指定的行為者只能是 party 或 system，營運者的身分由交易脈絡決定';
  END IF;
  IF v_type IS NULL THEN
    IF v_operator IS NOT NULL THEN
      v_type := 'operator'; v_id := v_operator;
    ELSIF v_party IS NOT NULL THEN
      v_type := 'party'; v_id := v_party;
    ELSE
      v_type := 'system'; v_id := NULL;
    END IF;
  END IF;
  IF v_case IS NOT NULL THEN
    IF v_payload ->> 'caseId' <> v_case THEN
      RAISE EXCEPTION '稽核事件的案件編號和正在處理的案件不同';
    END IF;
    v_payload := coalesce(v_payload, '{}'::jsonb) || jsonb_build_object('caseId', v_case);
  END IF;
  RETURN audit.write_event(audit.current_chain(), v_type, v_id, p_action, p_object_type, p_object_id, v_payload);
END
$$;

SET LOCAL ROLE app_owner;
