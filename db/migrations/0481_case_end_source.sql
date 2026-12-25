-- 租賃案件結案時記下結束的來源（#1556，規格 #1553「結束的來源」，src/lib/case-end-source/index.ts）。
--
-- 來源的值：expiry（到期）、early_termination（提前終止）、renewal（續約）、before_start_cancellation（起租前解除）。
-- 結案事件（org.case_events，type closed）的 payload.endSource 記下它；走退租結案時由程式取自發起退租那一筆。
-- 案件詳情與案件列表讀的規則集中在兩個函式（履歷不呼叫它們，見下面的注意）：
--   org.case_move_out_end_source(案件)         最近一筆 move_out_started 的 endReason 對成來源。沒有填原因是空值，不猜。
--   org.case_end_source(組織, 案件)            案件已結案時的來源。結案事件有來源就用它；沒有時（舊案件）取發起退租那一筆。
--                                              移交生效（handed_over）與屋主記錄包租結束（via owner_release）的案件沒有來源，維持原本的結束原因。
-- 兩個函式以呼叫者的身分執行，受 org.cases 與 org.case_events 的 RLS 限制。誰能看到來源由程式依主辦組織判斷。
--
-- 結案後再寫狀態不變的事件（from_state = to_state，例如 lessor_notified、input_rejected）不算結案事件，兩個函式都排除它們，和 0401 的觸發器一致。
-- 租賃單位的履歷（registry.rental_unit_history）的結束原因多一個值 renewal（續約）。
-- 注意：履歷的對照在 registry.write_back_on_case_end 裡，是另外一份，不呼叫 org.case_end_source。
-- 來源的值或對照規則改動時，這兩處必須一起改：org.case_end_source（案件詳情、列表）與 write_back_on_case_end（履歷）。
-- before_start_cancellation 目前沒有寫入履歷。#1554 開始寫入時，必須一起改履歷的 CHECK 與 write_back_on_case_end。
-- 其他值與別種案件（委託管理、委託租賃、包租、移交）既有的結束原因不變。

CREATE FUNCTION org.case_move_out_end_source(p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE e.payload ->> 'endReason' WHEN 'expiry' THEN 'expiry' WHEN 'early_termination' THEN 'early_termination' END
    FROM org.case_events e
   WHERE e.org_id = current_setting('app.org_id', true) AND e.case_id = p_case_id AND e.type = 'move_out_started'
     AND e.from_state IS DISTINCT FROM e.to_state
   ORDER BY e.occurred_at DESC, e.id DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION org.case_move_out_end_source(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_move_out_end_source(text) TO app_rw;

CREATE FUNCTION org.case_end_source(p_org_id text, p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN k.state <> 'closed' OR k.case_kind NOT IN ('lease', 'master_lease', 'sublease') OR e.id IS NULL THEN NULL
           WHEN e.type <> 'closed' OR e.payload ->> 'via' = 'owner_release' THEN NULL
           WHEN e.payload ->> 'endSource' IN ('expiry', 'early_termination', 'renewal', 'before_start_cancellation') THEN e.payload ->> 'endSource'
           ELSE org.case_move_out_end_source(k.id)
         END
    FROM org.cases k
    LEFT JOIN LATERAL (
      SELECT ev.id, ev.type, ev.payload FROM org.case_events ev
       WHERE ev.org_id = k.org_id AND ev.case_id = k.id AND ev.to_state = 'closed' AND ev.from_state IS DISTINCT FROM ev.to_state
       ORDER BY ev.occurred_at DESC, ev.id DESC LIMIT 1
    ) e ON true
   WHERE k.org_id = p_org_id AND k.id = p_case_id
$$;
REVOKE ALL ON FUNCTION org.case_end_source(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_end_source(text, text) TO app_rw;

-- 履歷的結束原因多「續約」
ALTER TABLE registry.rental_unit_history DROP CONSTRAINT rental_unit_history_end_reason_check;
ALTER TABLE registry.rental_unit_history ADD CONSTRAINT rental_unit_history_end_reason_check
  CHECK (end_reason IN ('expiry', 'early_termination', 'owner_release', 'handover', 'unspecified', 'renewal'));

-- 寫回的本體：和 0401 相同，只在判斷結束原因的地方多一條，結案事件記的來源是續約時寫 renewal。
CREATE OR REPLACE FUNCTION registry.write_back_on_case_end() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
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
      ) x WHERE o IS NOT NULL AND o <> v_org;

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
        ELSE
          UPDATE org.movables m SET condition_note = v_cond
           WHERE m.org_id = v_org AND m.id = v_movable AND m.status = 'in_use';
        END IF;
      END LOOP;
    END IF;
  END IF;

  PERFORM set_config('app.org_id', v_prev, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.write_back_on_case_end() FROM PUBLIC;
