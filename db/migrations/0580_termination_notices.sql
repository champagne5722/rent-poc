-- 終止通知：依約或依法單方終止時，記下誰通知、依據、通知日、送達日、方式、證明檔與終止日（#1603，規格 #1585「終止通知」）
--
-- 為什麼要一張新表：通知到達就生效（民法第 95 條），是已經發生的事實。發起退租的事件（move_out_started）只有終止日與原因，
--   沒有依據、送達日與證明，也只有案件進退租中時才寫；還沒入住、或有草稿或簽署中的續約時，案件不進退租中，通知仍然要記得進去。
--
-- org.termination_notices 只增不改。記錯時再加一筆更正（corrects_notice_id 指向被更正的那一筆），有效的是沒有被更正的那一筆。
--   一件案件只有一筆第一次的通知，每一筆最多被更正一次，所以有效的永遠只有一筆。
-- 日期規則在資料庫再守一次（計算欄位 earliest_termination_date 與 CHECK），和 src/lib/termination-notices/rules.ts 是同一份規則，改動時兩邊一起改。
-- 資料庫不檢查的一條：契約有沒有約定得任意終止、得用電子郵件通知。它要看契約範本的版本，由應用程式判斷。
--
-- 終止日有三處讀取，更正之後都要跟著變：
--   registry.case_terms.terminated_on（期間重疊，0514）：退租中更正時由下面的觸發器更新，延後時由守衛檢查重疊。
--   registry.rental_unit_history（租賃單位履歷）：結案寫入時由下面的觸發器改用有效的通知。不改 registry.write_back_on_case_end。
--     走「結束此案件」結案（移交生效、屋主記錄包租結束）的也照通知寫，結束的來源由 org.case_end_source 照結案事件回。
--   getTerminationDate（取消應收期別）：應用程式讀有效的通知。

CREATE TABLE org.termination_notices (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  -- 被這一筆更正的通知，與更正的原因
  corrects_notice_id    text,
  correction_reason     text CHECK (correction_reason IS NULL OR (btrim(correction_reason) <> '' AND char_length(correction_reason) <= 200)),
  given_by              text NOT NULL CHECK (given_by IN ('lessor', 'lessee', 'lessee_heir')),
  basis                 text NOT NULL,
  cause                 text,
  noticed_on            date NOT NULL,
  served_on             date NOT NULL,
  method                text NOT NULL CHECK (method IN ('mail', 'email', 'hand_delivery_signed')),
  termination_date      date NOT NULL,
  -- 最早的終止日。期間從送達日的隔天起算（民法第 120 條第 2 項）；最後之月沒有相當日時是那個月的末日（第 121 條第 2 項）。
  -- 出租人依任意終止時算到當月月底（第 450 條第 3 項、第 453 條）
  earliest_termination_date date GENERATED ALWAYS AS (CASE
    WHEN basis = 'agreed_any_time' AND given_by = 'lessor' THEN
      (date_trunc('month', ((served_on + 1 + interval '1 month')::date - CASE WHEN extract(day FROM (served_on + 1 + interval '1 month')) < extract(day FROM served_on + 1) THEN 0 ELSE 1 END)::timestamp) + interval '1 month')::date - 1
    WHEN basis = 'agreed_any_time' THEN
      ((served_on + 1 + interval '1 month')::date - CASE WHEN extract(day FROM (served_on + 1 + interval '1 month')) < extract(day FROM served_on + 1) THEN 0 ELSE 1 END)
    WHEN basis = 'lessor_rebuild' THEN
      ((served_on + 1 + interval '3 month')::date - CASE WHEN extract(day FROM (served_on + 1 + interval '3 month')) < extract(day FROM served_on + 1) THEN 0 ELSE 1 END)
    WHEN basis IN ('lessor_statutory', 'lessee_statutory', 'lessee_death') THEN served_on + 30
  END) STORED NOT NULL,
  -- 欠租的事由：另外催告的日期與所定期限
  demand_noticed_on     date,
  demand_deadline_on    date,
  reason                text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 200),
  evidence_key          text NOT NULL,
  evidence_sha256       text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_name         text NOT NULL CHECK (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200),
  evidence_content_type text NOT NULL CHECK (evidence_content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  recorded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  -- 外鍵含 org_id（陷阱 5）：通知只能掛在同一個組織的案件上，更正只能指向同一件案件的通知
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, case_id, corrects_notice_id) REFERENCES org.termination_notices (org_id, case_id, id),
  CONSTRAINT termination_notices_no_self_correction CHECK (corrects_notice_id IS DISTINCT FROM id),
  CONSTRAINT termination_notices_correction_shape CHECK ((corrects_notice_id IS NULL) = (correction_reason IS NULL)),
  -- 依據、通知的一方與事由必須對得上
  CONSTRAINT termination_notices_basis_shape CHECK (coalesce(
    CASE basis
      WHEN 'agreed_any_time'  THEN given_by IN ('lessor', 'lessee') AND cause IS NULL
      WHEN 'lessor_statutory' THEN given_by = 'lessor' AND cause IN ('rent_arrears', 'damage_not_repaired', 'unauthorized_sublet', 'other')
      WHEN 'lessor_rebuild'   THEN given_by = 'lessor' AND cause IS NULL
      WHEN 'lessee_statutory' THEN given_by = 'lessee' AND cause IN ('long_term_care', 'uninhabitable', 'other')
      WHEN 'lessee_death'     THEN given_by = 'lessee_heir' AND cause IS NULL
    END, false)),
  CONSTRAINT termination_notices_demand_shape CHECK (
    CASE WHEN cause = 'rent_arrears'
      THEN demand_noticed_on IS NOT NULL AND demand_deadline_on IS NOT NULL AND demand_deadline_on >= demand_noticed_on AND demand_noticed_on <= noticed_on
      ELSE demand_noticed_on IS NULL AND demand_deadline_on IS NULL
    END),
  CONSTRAINT termination_notices_dates CHECK (
    served_on >= noticed_on
    AND termination_date >= earliest_termination_date
    -- 出租人依任意終止時，終止日是月底
    AND (NOT (basis = 'agreed_any_time' AND given_by = 'lessor') OR extract(day FROM termination_date + 1) = 1)),
  CHECK (starts_with(evidence_key, 'org/' || org_id || '/termination-notice/'))
);
ALTER TABLE org.termination_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.termination_notices FORCE ROW LEVEL SECURITY;

-- 一件案件只有一筆第一次的通知；每一筆最多被更正一次
CREATE UNIQUE INDEX termination_notices_one_first ON org.termination_notices (org_id, case_id) WHERE corrects_notice_id IS NULL;
CREATE UNIQUE INDEX termination_notices_one_correction ON org.termination_notices (org_id, corrects_notice_id) WHERE corrects_notice_id IS NOT NULL;

-- 只有 org_isolation。契約另一方與屋主經 API 讀，由 withCaseMemberTx 切到案件所在的組織，這裡不開 member_read。
-- 案件交出去之後，前一手看不到（0532）。
CREATE POLICY org_isolation ON org.termination_notices
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- 以呼叫者的身分執行，讀到的列受呼叫者組織的 RLS 限制，查不到就拒絕。訊息不放 ID、原因與檔名。
CREATE FUNCTION org.termination_notices_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case record;
BEGIN
  SELECT k.case_kind, k.state, k.term_start, k.term_end INTO v_case
    FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF NOT FOUND OR v_case.case_kind NOT IN ('lease', 'master_lease', 'sublease') THEN
    RAISE EXCEPTION '只有租賃、包租與轉租案件能記終止通知';
  END IF;
  -- 更正必須指向已經存在的通知。外鍵在整句寫完才檢查，擋不住指向自己，或同一句寫入兩筆互相更正；那樣會一筆有效的都沒有
  IF NEW.corrects_notice_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM org.termination_notices n WHERE n.org_id = NEW.org_id AND n.case_id = NEW.case_id AND n.id = NEW.corrects_notice_id) THEN
    RAISE EXCEPTION '更正必須指向已經存在的通知';
  END IF;
  -- 第一次的通知在生效中記；更正在生效中與退租中都能做
  IF NOT (v_case.state = 'active' OR (v_case.state = 'move_out' AND NEW.corrects_notice_id IS NOT NULL)) THEN
    RAISE EXCEPTION '案件必須在生效中，才能記終止通知；退租中只能更正';
  END IF;
  -- 退租點交雙方確認（或視為完成）之後不得再更正（規格 #1585「退租的更正與取消」，ADR-0016 決議 7：雙方確認或進結算中，任一先到為界）。
  -- 代管、包租與轉租在確認之後還要等點交證明，案件仍在退租中，所以不能只看案件狀態
  IF NEW.corrects_notice_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM org.inspection_records r
        WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.kind = 'move_out' AND r.state IN ('confirmed', 'deemed_completed')) THEN
    RAISE EXCEPTION '退租點交已經確認，終止通知不能再更正';
  END IF;
  IF v_case.case_kind = 'master_lease' AND (NEW.basis = 'lessee_death' OR NEW.cause = 'long_term_care') THEN
    RAISE EXCEPTION '包租案件的承租人是業者，沒有這種依據';
  END IF;
  IF NEW.served_on > org.inspection_today() THEN
    RAISE EXCEPTION '送達日不得晚於今天';
  END IF;
  IF NEW.termination_date > v_case.term_end THEN
    RAISE EXCEPTION '終止日不得晚於租期迄日';
  END IF;
  -- 已經在退租中的案件，終止日必須在租期內（和發起退租相同）
  IF v_case.state = 'move_out' AND NEW.termination_date < v_case.term_start THEN
    RAISE EXCEPTION '退租中的案件，終止日不得早於租期起日';
  END IF;
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.termination_notices_before_insert() FROM PUBLIC;

CREATE TRIGGER termination_notices_before_insert BEFORE INSERT ON org.termination_notices
  FOR EACH ROW EXECUTE FUNCTION org.termination_notices_before_insert();

CREATE FUNCTION org.termination_notices_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：終止通知只增不改，記錯時另加更正', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.termination_notices_forbid_change() FROM PUBLIC;

CREATE TRIGGER termination_notices_immutable BEFORE UPDATE OR DELETE ON org.termination_notices
  FOR EACH ROW EXECUTE FUNCTION org.termination_notices_forbid_change();

CREATE TRIGGER termination_notices_no_truncate BEFORE TRUNCATE ON org.termination_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.termination_notices_forbid_change();

REVOKE ALL ON org.termination_notices FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.termination_notices FROM app_rw;
GRANT SELECT, INSERT ON org.termination_notices TO app_rw;

-- 退租中更正終止日：期間的終點跟著改。延後時守衛（registry.guard_case_term_overlap）檢查延後的那一段，已有別的契約時丟 23P01。
-- 生效中的案件還沒有終止日，發起退租時才由 registry.mirror_case_termination 寫入。
CREATE FUNCTION registry.mirror_corrected_termination() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  UPDATE registry.case_terms t
     SET terminated_on = NEW.termination_date
   WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id AND t.state = 'move_out' AND t.case_kind IN ('lease', 'sublease', 'master_lease');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_corrected_termination() FROM PUBLIC;

CREATE TRIGGER termination_notices_mirror_correction AFTER INSERT ON org.termination_notices
  FOR EACH ROW WHEN (NEW.corrects_notice_id IS NOT NULL)
  EXECUTE FUNCTION registry.mirror_corrected_termination();

-- 租賃單位履歷：案件有終止通知時，用有效那一筆的終止日與原因。發起退租的事件寫入後不能改，更正只在通知這裡。
-- 走「結束此案件」結案的也一樣（代管的移交生效記 handover，屋主記錄包租結束記 owner_release）：終止通知送達就生效，
-- 履歷不能因為走別的結案入口，就把已經登記的提前終止寫成一般的移交或屋主結束。
-- 只由 registry.write_back_on_case_end 觸發，它已把 app.org_id 設成案件所在的組織。
CREATE FUNCTION registry.history_from_termination_notice() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_notice record;
BEGIN
  SELECT n.termination_date, n.reason INTO v_notice
    FROM org.termination_notices n
   WHERE n.org_id = NEW.case_org_id AND n.case_id = NEW.case_id
     AND NOT EXISTS (SELECT 1 FROM org.termination_notices c WHERE c.org_id = n.org_id AND c.corrects_notice_id = n.id);
  IF FOUND THEN
    NEW.end_reason := 'early_termination';
    NEW.period_end := v_notice.termination_date;
    NEW.end_reason_text := v_notice.reason;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.history_from_termination_notice() FROM PUBLIC;

CREATE TRIGGER rental_unit_history_from_notice BEFORE INSERT ON registry.rental_unit_history
  FOR EACH ROW WHEN (NEW.end_reason IN ('early_termination', 'handover', 'owner_release') AND NEW.case_kind IN ('lease', 'master_lease', 'sublease'))
  EXECUTE FUNCTION registry.history_from_termination_notice();

-- 結束的來源（0481）：走「結束此案件」結案的案件原本沒有來源。案件有終止通知時，結案事件記 endSource = early_termination
-- （src/lib/case-store/case-release.ts），這裡照它回；沒有記的維持空值，和以前一樣。其他分支不變。
CREATE OR REPLACE FUNCTION org.case_end_source(p_org_id text, p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN k.state <> 'closed' OR k.case_kind NOT IN ('lease', 'master_lease', 'sublease') OR e.id IS NULL THEN NULL
           WHEN e.type <> 'closed' OR e.payload ->> 'via' = 'owner_release' THEN
             CASE WHEN e.payload ->> 'endSource' = 'early_termination' THEN 'early_termination' END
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
