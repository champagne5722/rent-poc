-- 續約的新約起租日到了：自動結束上一件案件，押金轉入續約案件（#1557，規格 #1553）
--
-- 1. org.deposit_transfers：一筆押金移轉的一邊。同一筆移轉兩列（上一件 out、續約案件 in），用同一個 transfer_id 連起來。
--    - 兩件案件在同一個組織時，兩列都在那個組織；在不同組織時各寫在自己的組織（ADR-0015 決議 9）。
--    - 一件案件最多轉出一次、轉入一次；同一個編號在一個組織內最多一筆轉出、一筆轉入。重複執行由唯一鍵擋下。
--    - 金額與分錄必須對得上：觸發器確認那筆分錄屬於這件案件、事件種類相符、押金科目的金額相同。
--    - 連結只在這張表。分錄不放編號：承租人讀得到自己案件的分錄，不得從分錄看出另一件案件。
-- 2. 租賃單位履歷的結束日期：因續約而結束時用結案事件的 endedOn（新約起租日），不是執行的那一天。
-- 3. 印出上線當下會受影響的既有續約件數，不改資料，也不因為既有資料而失敗。上線後第一次每日排程照同一套條件處理：
--    沒有疑慮的結束上一件並轉入押金；有疑慮的不動，通知屋主核對。四個件數：
--      新約起租日已到、兩件都還在生效中的（會被處理的全部）；
--      其中兩件都有押金餘額的（不會再轉一次）；其中上一件還有預收租金的（不結束）；
--      上一件在生效中而續約案件已在退租中或已結束的（續約走不下去，不結束）。
--    現在只有示範站：這個檔和使用它的程式同一次部署，不支援舊版程式配新資料庫的過渡期（主控 2026-12-28 定，同 0625 的說明）。
-- 不新增案件事件的種類：上一件沿用 closed，內容的 endSource 是 renewal（migration 0481）。
-- 讀取：只有主辦組織（org_isolation）。案件交出去之後，前一手讀不到（ADR-0122）。案件成員（含承租人）讀不到。

CREATE TABLE org.deposit_transfers (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  -- out：從這件案件轉出。in：轉入這件案件
  direction      text NOT NULL CHECK (direction IN ('out', 'in')),
  -- 兩邊共用的編號
  transfer_id    text NOT NULL CHECK (transfer_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  amount         bigint NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
  journal_id     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, direction),
  UNIQUE (org_id, transfer_id, direction),
  UNIQUE (org_id, journal_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, case_id, journal_id) REFERENCES org.ledger_journals (org_id, case_id, id)
);
ALTER TABLE org.deposit_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.deposit_transfers FORCE ROW LEVEL SECURITY;

REVOKE ALL ON org.deposit_transfers FROM PUBLIC;
-- 只增不改
REVOKE UPDATE, DELETE, TRUNCATE ON org.deposit_transfers FROM app_rw;
GRANT SELECT, INSERT ON org.deposit_transfers TO app_rw;

-- 交出去的案件對前一手關上，寫法照 0532
CREATE POLICY org_isolation ON org.deposit_transfers
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- 以呼叫者的身分執行
CREATE FUNCTION org.deposit_transfers_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_type   text;
  v_amount bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN -- 含 TRUNCATE
    RAISE EXCEPTION '押金移轉的紀錄只增不改' USING ERRCODE = '42501';
  END IF;
  SELECT j.business_event_type INTO v_type FROM org.ledger_journals j
   WHERE j.org_id = NEW.org_id AND j.case_id = NEW.case_id AND j.id = NEW.journal_id;
  SELECT sum(CASE NEW.direction WHEN 'out' THEN e.debit - e.credit ELSE e.credit - e.debit END) INTO v_amount
    FROM org.ledger_entries e
   WHERE e.org_id = NEW.org_id AND e.journal_id = NEW.journal_id AND e.account = 'liability.deposit.' || NEW.case_id;
  IF v_type IS DISTINCT FROM 'deposit_transferred_' || NEW.direction
     OR v_amount IS DISTINCT FROM NEW.amount THEN
    RAISE EXCEPTION '押金移轉的紀錄和分錄對不上' USING ERRCODE = '23514', CONSTRAINT = 'deposit_transfers_match_journal';
  END IF;
  IF EXISTS (SELECT 1 FROM org.deposit_transfers t
              WHERE t.org_id = NEW.org_id AND t.transfer_id = NEW.transfer_id AND (t.amount <> NEW.amount OR t.case_id = NEW.case_id)) THEN
    RAISE EXCEPTION '同一筆押金移轉的兩邊必須是兩件案件，而且金額相同' USING ERRCODE = '23514', CONSTRAINT = 'deposit_transfers_two_sides_match';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.deposit_transfers_guard() FROM PUBLIC;

CREATE TRIGGER deposit_transfers_guard BEFORE INSERT OR UPDATE OR DELETE ON org.deposit_transfers
  FOR EACH ROW EXECUTE FUNCTION org.deposit_transfers_guard();
CREATE TRIGGER deposit_transfers_no_truncate BEFORE TRUNCATE ON org.deposit_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION org.deposit_transfers_guard();

-- 和 0534 相同，只多一件事：因續約而結束時，結束日期用結案事件的 endedOn。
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
    -- 漏跑幾天才結束時，結束日期仍是新約起租日，不是執行的那一天
    IF (NEW.payload ->> 'endedOn') ~ '^\d{4}-\d{2}-\d{2}$' THEN
      v_ended := (NEW.payload ->> 'endedOn')::date;
    END IF;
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
REVOKE ALL ON FUNCTION registry.write_back_on_case_end() FROM PUBLIC;

-- 上線當下的件數。只讀、只印，不改資料，也不因為既有資料而失敗：沒有任何一列會被檢查或改寫。
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的。
-- 分錄表只開放 app_rw 讀，沒有這條暫時的政策會讀到 0 筆（和 0533 相同）。部署紀錄是公開的，只印件數
CREATE POLICY launch_count_read ON org.ledger_entries FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));
DO $$
DECLARE
  v_org     record;
  v_due     integer := 0;
  v_twice   integer := 0;
  v_prepaid integer := 0;
  v_ending  integer := 0;
  v_n       integer;
  v_t       integer;
  v_p       integer;
  v_e       integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT count(*) FILTER (WHERE d.renewal_state = 'active'),
           count(*) FILTER (WHERE d.renewal_state = 'active' AND d.source_balance > 0 AND d.renewal_balance > 0),
           count(*) FILTER (WHERE d.renewal_state = 'active' AND d.source_prepaid <> 0),
           count(*) FILTER (WHERE d.renewal_state <> 'active')
      INTO v_n, v_t, v_p, v_e
      FROM (SELECT n.state AS renewal_state,
                   coalesce((SELECT sum(e.credit - e.debit) FROM org.ledger_entries e WHERE e.org_id = r.org_id AND e.account = 'liability.deposit.' || r.source_case_id), 0) AS source_balance,
                   coalesce((SELECT sum(e.credit - e.debit) FROM org.ledger_entries e WHERE e.org_id = r.org_id AND e.account = 'liability.deposit.' || r.case_id), 0) AS renewal_balance,
                   coalesce((SELECT sum(e.credit - e.debit) FROM org.ledger_entries e WHERE e.org_id = r.org_id AND e.account = 'liability.prepaid_rent.' || r.source_case_id), 0) AS source_prepaid
              FROM org.case_renewals r
              JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
              JOIN org.cases s ON s.org_id = r.org_id AND s.id = r.source_case_id
             WHERE r.org_id = v_org.id AND n.state IN ('active', 'move_out', 'settling', 'closed') AND s.state = 'active'
               AND n.term_start <= (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date) d;
    v_due := v_due + v_n;
    v_twice := v_twice + v_t;
    v_prepaid := v_prepaid + v_p;
    v_ending := v_ending + v_e;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '新約起租日已到、兩件都在生效中的續約 % 件，由下一次每日排程依條件處理', v_due;
  RAISE NOTICE '其中兩件都有押金餘額的 % 件，不會自動結束，也不會再轉入押金，通知屋主核對', v_twice;
  RAISE NOTICE '其中上一件還有預收租金的 % 件，不會自動結束，押金不動，通知屋主核對', v_prepaid;
  RAISE NOTICE '新約起租日已到、上一件在生效中而續約案件已在退租中或已結束的 % 件，不會自動結束，押金不動，通知屋主核對', v_ending;
END
$$;
DROP POLICY launch_count_read ON org.ledger_entries;
