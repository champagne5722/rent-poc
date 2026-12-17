-- #824：前台的匿名使用紀錄（#818 定案，ADR-0109 決議 5）。用來判讀找租屋頁的地圖有沒有幫助。
-- 每筆只有事件、時間（只到整點）、來源或結果、隨機的造訪編號，以及它是這次造訪的第幾個事件。
-- 不記 IP、姓名、組織、刊登與裝置。時間只到整點，也沒有遞增的編號，才不能用時間或順序接回某一筆詢問或某一次發布。

CREATE TABLE control.front_usage_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hour       timestamptz NOT NULL CHECK (hour = date_trunc('hour', hour)),
  event      text NOT NULL CHECK (event IN ('search_view', 'map_use', 'listing_open', 'inquiry_sent', 'publish_result')),
  detail     text,
  visit_id   uuid,
  step       smallint,
  CONSTRAINT front_usage_events_detail CHECK (
    CASE event
      WHEN 'listing_open' THEN detail IS NOT NULL AND detail IN ('list', 'map')
      WHEN 'publish_result' THEN detail IS NOT NULL AND detail ~ '^[a-z_]{1,40}$'
      ELSE detail IS NULL
    END
  ),
  -- 發布的結果來自後台，沒有造訪。其餘都屬於一次造訪
  CONSTRAINT front_usage_events_visit CHECK ((event = 'publish_result') = (visit_id IS NULL) AND (visit_id IS NULL) = (step IS NULL)),
  UNIQUE (visit_id, step)
);
CREATE INDEX front_usage_events_hour ON control.front_usage_events (hour);
REVOKE ALL ON control.front_usage_events FROM PUBLIC, app_rw;

-- 新增一筆。回 true 代表有記下來，false 代表超過上限而不記（呼叫端不用處理）。不合格的事件丟出例外。
-- 上限：一次造訪 200 筆、全站一小時 20,000 筆。灌入時只會讓這一小時的數字失真，不會把資料庫塞滿。
CREATE FUNCTION control.record_front_usage(p_event text, p_detail text, p_visit_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_hour timestamptz := date_trunc('hour', now());
  v_step integer;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'control.record_front_usage 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM control.front_usage_events e WHERE e.hour = v_hour LIMIT 20000) c) >= 20000 THEN
    RETURN false;
  END IF;
  IF p_visit_id IS NOT NULL THEN
    -- 同一次造訪的事件排隊寫入，順序才不會重複
    PERFORM pg_advisory_xact_lock(hashtextextended(p_visit_id::text, 824));
    SELECT coalesce(max(e.step), 0) + 1 INTO v_step FROM control.front_usage_events e WHERE e.visit_id = p_visit_id;
    IF v_step > 200 THEN
      RETURN false;
    END IF;
  END IF;
  INSERT INTO control.front_usage_events (hour, event, detail, visit_id, step) VALUES (v_hour, p_event, p_detail, p_visit_id, v_step);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION control.record_front_usage(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.record_front_usage(text, text, uuid) TO app_rw;
