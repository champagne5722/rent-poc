-- 案件結束時把結果寫回資產（#1038，ADR-0094「結束：把結果寫回資產」，docs/data-model.md 4.1 的 case_history 與 movable_condition）。
-- 安全相關：跨組織寫入。案件在主辦組織，租賃單位的履歷要給屋主看，屋主的動產在屋主的組織。
--
-- 什麼時候寫：案件事件轉進已結案、已終止或已到期的同一個交易（AFTER INSERT ON org.case_events）。
--   不論是哪一條路徑（業者記錄結算、屋主結束包租、移交生效、委託終止、計時器到期），都經 dispatch() 寫案件事件，所以只寫一處。
--   已放棄（aborted）不寫回。輸入被拒絕的事件（input_rejected）狀態不變，不觸發。
--
-- 1. 履歷（case_history，五種業務都有）：registry.rental_unit_history，案件的每一個租賃單位一筆。
--    內容：業務、期間（起日；提前終止時迄日是終止日）、結束日（事件的台北日期）、結束原因與原因文字。
--    結束原因：
--      expiry             到期。租賃、包租、轉租看發起退租時記的結束原因；委託案件的到期事件
--      early_termination  提前終止。租賃、包租、轉租看發起退租時記的結束原因；委託管理的終止事件（原因文字取終止原因）
--      owner_release      屋主記錄「結束此案件」（包租，MIL-257）
--      handover           移交生效
--      unspecified        發起退租時沒有記結束原因（結束原因由畫面補上之前的案件）
--    同一個案件同一個租賃單位只有一筆。app_rw 沒有任何權限，只經 registry.rental_unit_history_for 讀。
--
-- 2. 動產狀況（movable_condition，租賃、包租、轉租）：結案（closed）時，已確認或視為完成的退租點交每一列的狀況寫到對應動產的狀況備註。
--    對應的動產是那一列「現在的那一件」，沒有時是附件的那一件；標成不在這個租賃單位的列不寫。
--    內容是「狀況」或「狀況：備註」，最多 100 字。不再使用的動產整筆唯讀，不寫。
--    主辦組織的動產（provider host）寫在案件的組織。產權擁有方的動產（provider owner，只有代管租賃案件有）寫在屋主的組織：
--    屋主的組織由系統找出（這個業者在這個租賃單位的委託申請的屋主，與持有這個物件的組織），不靠委託現在是否有效：
--    結案時委託常常已經結束。寫入的條件是動產編號、租賃單位都對得上而且還在使用中，對不上就什麼都不改。
--    寫入的內容只有狀況備註，來自已經送出而且承租人確認（或視為完成）的點交紀錄，不是呼叫端的參數。

CREATE TABLE registry.rental_unit_history (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  rental_unit_id  text NOT NULL REFERENCES registry.rental_units (id),
  case_org_id     text NOT NULL REFERENCES control.orgs (id),
  case_id         text NOT NULL CHECK (case_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  case_kind       text NOT NULL CHECK (case_kind IN ('lease', 'master_lease', 'sublease', 'management', 'letting_mandate')),
  period_start    date,
  period_end      date,
  ended_on        date NOT NULL,
  end_reason      text NOT NULL CHECK (end_reason IN ('expiry', 'early_termination', 'owner_release', 'handover', 'unspecified')),
  end_reason_text text CHECK (end_reason_text IS NULL OR (btrim(end_reason_text) <> '' AND char_length(end_reason_text) <= 200)),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_org_id, case_id, rental_unit_id)
);
REVOKE ALL ON registry.rental_unit_history FROM PUBLIC, app_rw;
CREATE INDEX rental_unit_history_by_unit ON registry.rental_unit_history (rental_unit_id, ended_on DESC);

-- 寫回的本體。只有觸發器呼叫。
CREATE FUNCTION registry.write_back_on_case_end() RETURNS trigger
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

CREATE TRIGGER case_events_write_back AFTER INSERT ON org.case_events
  FOR EACH ROW
  WHEN (NEW.to_state IN ('closed', 'terminated', 'expired') AND NEW.from_state IS DISTINCT FROM NEW.to_state)
  EXECUTE FUNCTION registry.write_back_on_case_end();

-- registry.rental_unit_history_for
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 參數：租賃單位 ID。
-- 回什麼：呼叫者組織持有這個單位時（registry.org_holds_unit），這個單位的全部履歷；不持有時，只回自己組織的案件的履歷。
--   別的組織的案件，case_id 是空值，own 是 false：屋主看得到這次出租的業務、期間與結束原因，看不到是哪一家的哪一件案件。
--   不回組織 ID、當事人與任何個資。結束原因文字由業者填寫，畫面提示不要填個資。
CREATE FUNCTION registry.rental_unit_history_for(p_unit_id text)
RETURNS TABLE (case_id text, own boolean, case_kind text, period_start date, period_end date, ended_on date, end_reason text, end_reason_text text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE WHEN h.case_org_id = o.org THEN h.case_id END, h.case_org_id = o.org, h.case_kind, h.period_start, h.period_end, h.ended_on, h.end_reason, h.end_reason_text
    FROM registry.rental_unit_history h
    CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
   WHERE h.rental_unit_id = p_unit_id AND o.org IS NOT NULL
     AND nullif(current_setting('app.operator_id', true), '') IS NULL
     AND (h.case_org_id = o.org OR registry.org_holds_unit(p_unit_id))
   ORDER BY h.ended_on DESC, h.id DESC
$$;
REVOKE ALL ON FUNCTION registry.rental_unit_history_for(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.rental_unit_history_for(text) TO app_rw;
