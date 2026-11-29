-- 退租點交的催告與視為完成（MIL-136 資料段，租賃住宅市場發展及管理條例第 12 條第 1 項，PRD P0-17）。
-- 由 runner 以 app_owner 執行。編號 0110：0106 到 0109、0111 是別的票的。
-- 這是安全相關的 migration：政策、觸發器與「視為完成」的守門都在這裡。主控會讀全文。
--
-- 法律依據：條例第 12 條第 1 項。租賃契約消滅時，返還由雙方共同完成屋況及附屬設備之點交。
-- 一方未會同，經他方定相當期限催告仍不會同者，視為完成點交。
-- 平台不判斷期限是否相當，也不判斷承租人是否仍不會同。平台只記錄出租方填的催告與所定期限，
-- 並在所定期限屆至之後，讓出租方標記「依條例第 12 條第 1 項視為完成點交」。
-- 任何欄位、訊息與通知都不得寫「幾天後視為完成」：內部提醒的間隔不是法定數字。
--
-- 這一段做什麼：
--   1. org.inspection_demand_notices：催告。只增不改。記催告日、所定期限、送達方式、內容。
--   2. org.inspection_records 加三個欄位與一個狀態值 deemed_completed（視為完成）。
--      它與承租人確認的 confirmed 分開，並記下依據的催告。
--   3. 觸發器守門：只有退租點交、待承租人確認、有催告、所定期限已屆至（用資料庫的時間，台北日期）、
--      全部承租人還沒有都確認，才能標記視為完成。依據的催告必須是所定期限最晚的那一筆。
--   4. org.inspection_today()：台北日期。觸發器與提醒計時器共用，測試可在 app_owner 身分覆寫它。
--
-- 不做：任何押金的結算、扣抵與返還。案件進 settling 由 repository 呼叫 dispatch()，不在這裡。
--
-- 為什麼催告只能在所定期限之前記：期限已過才記，等於事後補一筆沒有經過期間的催告。
-- 所以記催告時，所定期限必須在今天之後。記錄時間 created_at 由資料庫填，出租方改不了。
--
-- 不洩漏：催告表照 0102 的政策。org_isolation 加 member_read（lessor、lessee、co_lessee）。
-- 承租人有權知道自己被催告，所以讀得到。轉租案件的所有權人（owner）讀不到。

-- 1. 台北日期 ----------------------------------------------------------------------------------
-- 以呼叫者的身分執行，沒有 SECURITY DEFINER。STABLE：同一個交易內結果固定。
CREATE FUNCTION org.inspection_today() RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Taipei')::date
$$;
-- 預設對 PUBLIC 撤除函式的執行權（0001），所以明確授予 app_rw。觸發器函式不需要執行權，這個函式要。
GRANT EXECUTE ON FUNCTION org.inspection_today() TO app_rw;

-- 2. org.inspection_demand_notices：催告 ---------------------------------------------------------
-- method：registered_letter 存證信函、email、sms 簡訊、other 其他。
-- deadline_on 是出租方定的期限，最後一天（含）。到了隔天才算屆至。系統不給預設，也不判斷是否相當。
CREATE TABLE org.inspection_demand_notices (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  record_id            text NOT NULL,
  noticed_on           date NOT NULL,
  deadline_on          date NOT NULL,
  method               text NOT NULL CHECK (method IN ('registered_letter', 'email', 'sms', 'other')),
  content              text NOT NULL CHECK (btrim(content) <> '' AND char_length(content) <= 2000),
  recorded_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, record_id, id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 所定期限在催告日之後
  CHECK (deadline_on > noticed_on)
);

CREATE INDEX inspection_demand_notices_by_record ON org.inspection_demand_notices (org_id, record_id, deadline_on DESC, id DESC);

-- 3. org.inspection_records 加視為完成的欄位 ------------------------------------------------------
-- state 加 deemed_completed。這個值只有退租點交能有。
-- deemed_completed_at、deemed_by_party_id、deemed_notice_id 一起有值或一起沒有值，
-- 而且有值就代表 state 是 deemed_completed。依據的催告用 (org_id, id) 外鍵，屬於這份紀錄由觸發器檢查。
ALTER TABLE org.inspection_records DROP CONSTRAINT inspection_records_state_check;
ALTER TABLE org.inspection_records
  ADD CONSTRAINT inspection_records_state_check
  CHECK (state IN ('draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed'));

ALTER TABLE org.inspection_records
  ADD COLUMN deemed_completed_at timestamptz,
  ADD COLUMN deemed_by_party_id text REFERENCES control.parties (id),
  ADD COLUMN deemed_notice_id text;

ALTER TABLE org.inspection_records
  ADD CONSTRAINT inspection_records_deemed_notice_fk
  FOREIGN KEY (org_id, deemed_notice_id) REFERENCES org.inspection_demand_notices (org_id, id);

ALTER TABLE org.inspection_records
  ADD CONSTRAINT inspection_records_deemed_consistent
  CHECK (
    (state = 'deemed_completed') = (deemed_completed_at IS NOT NULL)
    AND (deemed_completed_at IS NULL) = (deemed_by_party_id IS NULL)
    AND (deemed_completed_at IS NULL) = (deemed_notice_id IS NULL)
    AND (state <> 'deemed_completed' OR kind = 'move_out')
  );

-- 4. 觸發器 ------------------------------------------------------------------------------------
-- 4.1 點交紀錄：取代 0102 的函式。新增的只有視為完成的分支與三個欄位的凍結。
CREATE OR REPLACE FUNCTION org.inspection_records_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_notice org.inspection_demand_notices;
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.kind, NEW.created_by_party_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.kind, OLD.created_by_party_id, OLD.created_at) THEN
    RAISE EXCEPTION '點交紀錄的案件、種類與建立者寫入後不得修改';
  END IF;

  IF OLD.state = 'draft' THEN
    -- 草稿可以改內容。狀態只能留在草稿，或送出。不得直接標為已確認或視為完成
    IF NEW.state NOT IN ('draft', 'pending_lessee_confirmation') THEN
      RAISE EXCEPTION '草稿只能送出，不能直接確認';
    END IF;
    RETURN NEW;
  END IF;

  -- 送出之後：內容欄位與送出紀錄凍結，只得新增補充紀錄
  IF (NEW.inspected_on, NEW.electricity_reading, NEW.gas_reading, NEW.water_reading, NEW.equipment_rows, NEW.note,
      NEW.submitted_at, NEW.submitted_by_party_id)
       IS DISTINCT FROM
     (OLD.inspected_on, OLD.electricity_reading, OLD.gas_reading, OLD.water_reading, OLD.equipment_rows, OLD.note,
      OLD.submitted_at, OLD.submitted_by_party_id) THEN
    RAISE EXCEPTION '點交紀錄送出後內容不得修改，請新增補充紀錄';
  END IF;

  IF OLD.state IN ('confirmed', 'deemed_completed') THEN
    IF (NEW.state, NEW.confirmed_at, NEW.deemed_completed_at, NEW.deemed_by_party_id, NEW.deemed_notice_id)
         IS DISTINCT FROM
       (OLD.state, OLD.confirmed_at, OLD.deemed_completed_at, OLD.deemed_by_party_id, OLD.deemed_notice_id) THEN
      RAISE EXCEPTION '已確認的點交紀錄不得修改';
    END IF;
    RETURN NEW;
  END IF;

  -- 待承租人確認：只能留在原狀態，在全部承租人確認後標為已確認，或在催告的所定期限屆至後標為視為完成
  IF NEW.state = 'draft' THEN
    RAISE EXCEPTION '已送出的點交紀錄不得退回草稿';
  END IF;
  IF NEW.state = 'confirmed' THEN
    IF NEW.deemed_completed_at IS NOT NULL THEN
      RAISE EXCEPTION '承租人確認與視為完成是兩種狀態，不得同時記錄';
    END IF;
    IF NOT EXISTS (
         SELECT 1 FROM org.case_members m
          WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id
            AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now())
       OR EXISTS (
         SELECT 1 FROM org.case_members m
          WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id
            AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
            AND NOT EXISTS (
              SELECT 1 FROM org.inspection_confirmations c
               WHERE c.org_id = NEW.org_id AND c.record_id = NEW.id AND c.party_id = m.party_id)) THEN
      RAISE EXCEPTION '尚有承租人未確認，點交紀錄不得標為已確認';
    END IF;
  ELSIF NEW.state = 'deemed_completed' THEN
    IF NEW.kind <> 'move_out' THEN
      RAISE EXCEPTION '只有退租點交能標記視為完成';
    END IF;
    IF NEW.confirmed_at IS NOT NULL OR NEW.deemed_notice_id IS NULL THEN
      RAISE EXCEPTION '視為完成必須記下依據的催告，而且不得同時有承租人確認時間';
    END IF;
    -- 依據的催告必須屬於這份紀錄
    SELECT * INTO v_notice FROM org.inspection_demand_notices n
     WHERE n.org_id = NEW.org_id AND n.id = NEW.deemed_notice_id AND n.record_id = NEW.id AND n.case_id = NEW.case_id;
    IF v_notice.id IS NULL THEN
      RAISE EXCEPTION '依據的催告不屬於這份點交紀錄';
    END IF;
    -- 所定期限必須已屆至：台北日期晚於所定期限的最後一天
    IF NOT (org.inspection_today() > v_notice.deadline_on) THEN
      RAISE EXCEPTION '催告的所定期限還沒屆至，不得標記視為完成';
    END IF;
    -- 依據的催告必須是所定期限最晚的那一筆：出租方又記了一筆期限更晚的催告，要等那一筆屆至
    IF EXISTS (
         SELECT 1 FROM org.inspection_demand_notices n
          WHERE n.org_id = NEW.org_id AND n.record_id = NEW.id AND n.deadline_on > v_notice.deadline_on) THEN
      RAISE EXCEPTION '還有所定期限更晚的催告，依據的催告必須是所定期限最晚的那一筆';
    END IF;
    -- 全部承租人都確認了，就是確認完成，不是視為完成
    IF EXISTS (
         SELECT 1 FROM org.case_members m
          WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id
            AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now())
       AND NOT EXISTS (
         SELECT 1 FROM org.case_members m
          WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id
            AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
            AND NOT EXISTS (
              SELECT 1 FROM org.inspection_confirmations c
               WHERE c.org_id = NEW.org_id AND c.record_id = NEW.id AND c.party_id = m.party_id)) THEN
      RAISE EXCEPTION '全部承租人已確認，不得標記視為完成';
    END IF;
  ELSIF NEW.deemed_completed_at IS NOT NULL THEN
    RAISE EXCEPTION '只有標記視為完成時才能寫入視為完成的欄位';
  END IF;
  RETURN NEW;
END
$$;

-- 4.2 催告：只增不改。寫入時檢查父列 ------------------------------------------------------------
-- 父列必須是退租點交，而且在待承租人確認。所定期限必須在今天之後，催告日不得晚於今天。
-- 理由見檔頭：期限已過才記，等於事後補一筆沒有經過期間的催告。
CREATE FUNCTION org.inspection_demand_notices_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind  text;
  v_state text;
BEGIN
  SELECT r.kind, r.state INTO v_kind, v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.record_id FOR SHARE;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  IF v_kind <> 'move_out' THEN
    RAISE EXCEPTION '只有退租點交能記催告';
  END IF;
  IF v_state <> 'pending_lessee_confirmation' THEN
    RAISE EXCEPTION '退租點交不在待承租人確認，不能記催告';
  END IF;
  IF NEW.noticed_on > org.inspection_today() THEN
    RAISE EXCEPTION '催告日不得晚於今天';
  END IF;
  IF NEW.deadline_on <= org.inspection_today() THEN
    RAISE EXCEPTION '催告的所定期限必須在今天之後';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION org.inspection_demand_notices_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：催告只增不改', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER inspection_demand_notices_before_insert BEFORE INSERT ON org.inspection_demand_notices
  FOR EACH ROW EXECUTE FUNCTION org.inspection_demand_notices_before_insert();
CREATE TRIGGER inspection_demand_notices_immutable BEFORE UPDATE OR DELETE ON org.inspection_demand_notices
  FOR EACH ROW EXECUTE FUNCTION org.inspection_demand_notices_forbid_change();
CREATE TRIGGER inspection_demand_notices_no_truncate BEFORE TRUNCATE ON org.inspection_demand_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_demand_notices_forbid_change();

-- 5. 權限 --------------------------------------------------------------------------------------
REVOKE ALL ON org.inspection_demand_notices FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_demand_notices FROM app_rw;
GRANT SELECT, INSERT ON org.inspection_demand_notices TO app_rw;

-- 6. RLS 與讀取政策 ------------------------------------------------------------------------------
-- 能讀的關係：lessor、lessee、co_lessee。催告只在退租點交送出之後才會有列，所以承租人不會讀到草稿的附屬列。
-- 寫入一律經 org_isolation（主辦組織的脈絡）。承租人沒有寫入催告的路徑。
ALTER TABLE org.inspection_demand_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_demand_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_demand_notices
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_demand_notices FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);
