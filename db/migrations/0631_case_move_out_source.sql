-- 哪一筆發起退租有效，只有一個判斷：org.case_move_out（#1784）
--
-- 為什麼：同一件事有四個地方各自判斷，兩次都排出不同的答案。
--   取消應收期別與結算的攔截（src/lib/case-ledger/terminate.ts）看寫入序號；
--   結案事件的來源（0481 的 org.case_move_out_end_source）與租賃單位履歷（0534 的 registry.write_back_on_case_end）看事件的時間與編號，
--   而且不管取消退租。兩個服務行程的時鐘不同時，帳照新的那一筆取消期別，結案事件與履歷卻記成舊的那一筆。
-- 這個檔把判斷收成一個函式，另外三處改成呼叫它：終止日、結束原因、結案事件的來源、履歷的結束原因與迄日，採同一筆事件。
-- 不看從哪個出口結案：系統外結算、委託失效後的「結束此案件」（handed_over）、屋主結束包租（via owner_release）都一樣。
-- 誰從哪個出口結案另外留在結案事件（種類、via、按的人）與稽核 case.release（by），不佔用結束原因。
-- 守門：src/lib/case-ledger/termination-date-source.guard.test.ts（資料庫函式與程式都不得自己讀發起退租事件）。
--
-- 規則（只算真的改了狀態的發起退租與取消退租）：
--   1. 有寫入序號（seq，0630）的事件：序號最大的那一筆。是取消退租就沒有有效的發起退租。
--      序號的先後就是轉移的先後：每次轉移先更新案件列、再寫事件，案件列的鎖到提交才放開。
--   2. 只有 0630 之前的舊事件（沒有序號）：事件的時間與編號是各個服務行程自己產生的，不能當成先後。能確定的照實判斷，確定不了的不猜：
--      發起只能從生效中、取消只能從退租中，所以兩種事件一定交替出現。
--      - 發起與取消次數相同：最後一筆是取消，沒有有效的發起退租。
--      - 發起比取消多一次，而且每一次發起的結束原因、終止日、原因文字都相同：有效的就是這個終止，是哪一筆都一樣。
--        只比這三項，因為帳、結案事件與履歷只採用這三項。包租業者更正知悉日而重新發起時，事件的知悉日與通知期限會不同，不影響終止。
--      - 其餘（發起多一次但這三項不同，或次數對不起來）：unconfirmed，待人確認。讀的地方一律不動帳、不結案，並說明原因。
--   3. 新的事件一定有序號：加一條 NOT VALID 的檢查，只管之後寫入與更新的列，不掃既有的列，所以不會因為既有資料失敗。
--      這樣「沒有序號」就等於「0630 之前的舊事件」，不是約定而是資料庫保證的事實。
--
-- 回傳一列：
--   status            none         沒有有效的發起退租
--                     started      有。end_reason 是 expiry、early_termination 或空值（沒有填原因）
--                     invalid_date 有，結束原因是提前終止，但終止日缺漏或不是存在的日期（既有異常，正常入口填不出來）
--                     unconfirmed  舊事件的先後確定不了
--   end_reason        started、invalid_date 時的結束原因
--   termination_date  提前終止的終止日。日期怎麼算合法只寫在 org.termination_date_of，期間重疊的鏡像（0514）也用它
--   end_reason_text   提前終止的原因文字（最多 200 字）
--
-- 以呼叫者的身分執行，只讀目前組織脈絡（app.org_id）的事件，受 org.case_events 的 RLS 限制。
-- 不改任何既有資料。既有的筆數在 0632 印出。

ALTER TABLE org.case_events ADD CONSTRAINT case_events_seq_present CHECK (seq IS NOT NULL) NOT VALID;

-- 事件裡的終止日怎麼算合法，只寫在這裡。不是提前終止、沒有日期、或日期不存在時是空值。
-- 0514 的 registry.termination_date_of（期間重疊的鏡像在用，app_rw 不能執行）改成轉呼叫這一個，兩邊不會各算各的。
CREATE FUNCTION org.termination_date_of(p_payload jsonb) RETURNS date
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_payload ->> 'endReason' IS DISTINCT FROM 'early_termination' OR coalesce(p_payload ->> 'terminationDate', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN (p_payload ->> 'terminationDate')::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.termination_date_of(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.termination_date_of(jsonb) TO app_rw;

CREATE OR REPLACE FUNCTION registry.termination_date_of(p_payload jsonb) RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT org.termination_date_of(p_payload)
$$;

CREATE FUNCTION org.case_move_out(p_case_id text)
RETURNS TABLE (status text, end_reason text, termination_date date, end_reason_text text)
LANGUAGE sql STABLE
AS $$
  WITH ev AS (
    -- 採用的只有這三項。事件裡的其他欄位（知悉日、通知期限等）不參與判斷
    SELECT e.seq, e.type = 'move_out_started' AS started,
           CASE e.payload ->> 'endReason' WHEN 'expiry' THEN 'expiry' WHEN 'early_termination' THEN 'early_termination' END AS end_reason,
           org.termination_date_of(e.payload) AS termination_date,
           CASE WHEN e.payload ->> 'endReason' = 'early_termination' THEN nullif(btrim(left(e.payload ->> 'endReasonText', 200)), '') END AS end_reason_text
      FROM org.case_events e
     WHERE e.org_id = current_setting('app.org_id', true) AND e.case_id = p_case_id
       AND e.type IN ('move_out_started', 'move_out_cancelled') AND e.from_state IS DISTINCT FROM e.to_state
  ), newest AS (
    SELECT ev.started, ev.end_reason, ev.termination_date, ev.end_reason_text FROM ev WHERE ev.seq IS NOT NULL ORDER BY ev.seq DESC LIMIT 1
  ), effective AS (
    -- started：true 有、false 沒有、空值是確定不了
    SELECT * FROM newest
    UNION ALL
    -- 沒有新事件時才看舊事件。每一次發起的三項都相同時，min 就是那個值
    SELECT CASE count(*) FILTER (WHERE ev.started) - count(*) FILTER (WHERE NOT ev.started)
             WHEN 0 THEN false
             WHEN 1 THEN CASE WHEN count(DISTINCT (ev.end_reason, ev.termination_date, ev.end_reason_text)) FILTER (WHERE ev.started) = 1 THEN true END
           END,
           min(ev.end_reason) FILTER (WHERE ev.started), min(ev.termination_date) FILTER (WHERE ev.started), min(ev.end_reason_text) FILTER (WHERE ev.started)
      FROM ev
    HAVING NOT EXISTS (SELECT 1 FROM newest)
  )
  SELECT CASE WHEN x.started IS NULL THEN 'unconfirmed'
              WHEN NOT x.started THEN 'none'
              WHEN x.end_reason = 'early_termination' AND x.termination_date IS NULL THEN 'invalid_date'
              ELSE 'started'
         END,
         CASE WHEN x.started THEN x.end_reason END,
         CASE WHEN x.started THEN x.termination_date END,
         CASE WHEN x.started THEN x.end_reason_text END
    FROM effective x
$$;
REVOKE ALL ON FUNCTION org.case_move_out(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_move_out(text) TO app_rw;

-- 結案事件的來源（0481）：改成讀同一筆。簽章不變，org.case_end_source 與 src/lib/case-end-source 照舊呼叫。
CREATE OR REPLACE FUNCTION org.case_move_out_end_source(p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT m.end_reason FROM org.case_move_out(p_case_id) m
$$;

-- 案件結束的來源（0481）：和 0481 相同，只拿掉「移交生效與屋主結束包租沒有來源」那一條：
-- 三個結案出口都把來源寫進結案事件（src/lib/case-end-source 的 moveOutEndSource），讀的時候以事件為準。ELSE 只給沒有值的舊事件回查。
CREATE OR REPLACE FUNCTION org.case_end_source(p_org_id text, p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN k.state <> 'closed' OR k.case_kind NOT IN ('lease', 'master_lease', 'sublease') OR e.id IS NULL THEN NULL
           WHEN e.payload ->> 'endSource' IN ('expiry', 'early_termination', 'renewal', 'before_start_cancellation') THEN e.payload ->> 'endSource'
           ELSE org.case_move_out_end_source(k.id)
         END
    FROM org.cases k
    LEFT JOIN LATERAL (
      SELECT ev.id, ev.payload FROM org.case_events ev
       WHERE ev.org_id = k.org_id AND ev.case_id = k.id AND ev.to_state = 'closed' AND ev.from_state IS DISTINCT FROM ev.to_state
       ORDER BY ev.occurred_at DESC, ev.id DESC LIMIT 1
    ) e ON true
   WHERE k.org_id = p_org_id AND k.id = p_case_id
$$;

-- 租賃單位的履歷：和 0534 的本體相同，只有判斷結束原因、原因文字與迄日那一段改成先讀同一筆。
-- 以前另外照事件的時間排序、不管取消退租，而且只驗日期的格式就轉型：日期不存在時整個結案交易報錯回滾。
-- 從「結束此案件」結案時以前只記出口，提前終止的案件會留下原租期迄日。
CREATE OR REPLACE FUNCTION registry.write_back_on_case_end()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'registry', 'pg_temp'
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
  v_moveout record;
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

  -- 結束原因、原因文字與迄日都採有效的那一筆發起退租（org.case_move_out），不看從哪個出口結案。
  -- 沒有有效的發起退租、先後確定不了、沒有填原因時才記出口，出口也沒有記就是 unspecified。
  -- 終止日不是存在的日期時照記提前終止，迄日維持租期迄日（結案的入口已經先擋下，這裡只保證不報錯）
  SELECT * INTO v_moveout FROM org.case_move_out(NEW.case_id);
  IF NEW.payload ->> 'endSource' = 'renewal' THEN
    v_reason := 'renewal';
  ELSIF v_moveout.end_reason IS NOT NULL THEN
    v_reason := v_moveout.end_reason;
    v_text := v_moveout.end_reason_text;
    v_end := coalesce(v_moveout.termination_date, v_end);
  ELSIF NEW.type = 'handed_over' THEN
    v_reason := 'handover';
  ELSIF NEW.payload ->> 'via' = 'owner_release' THEN
    v_reason := 'owner_release';
  ELSIF NEW.to_state = 'expired' THEN
    v_reason := 'expiry';
  ELSIF NEW.to_state = 'terminated' THEN
    v_reason := 'early_termination';
    v_text := nullif(btrim(left(NEW.payload ->> 'reason', 200)), '');
  ELSE
    v_reason := 'unspecified';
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
$$;