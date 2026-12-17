-- 點交與修繕
--
-- - 入住與退租點交、照片、補充、承租人確認、催告、點交證明、系統外完成（org）。
-- - 修繕紀錄、照片與內部備註（org）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 入住與退租點交紀錄、照片、補充紀錄、承租人確認（MIL-135 資料段，ADR-0051 決議 3，PRD P0-17）。
--
-- 安全相關：政策、觸發器與承租人跨組織寫入的路徑都在這裡。
--
-- 命名：一律用 inspection。handover 是移交包（ADR-0024），兩者不得混用。
-- 種類 kind 有 move_in 與 move_out。兩種點交共用這些表。
--
--   inspection_records        點交紀錄。草稿可改，送出後內容由觸發器擋下，只有狀態往前走
--   inspection_photos         照片（檔案本體在 FileStore，這裡只存 key 與 SHA-256）。草稿可增刪，送出後只能掛在補充紀錄下新增
--   inspection_supplements    補充紀錄。只增不改。承租人不同意時用它留意見
--   inspection_confirmations  承租人確認。每位承租人一列，只增不改。全部確認才把紀錄標為已確認（事實檔 F4）
--
-- 寫入只有兩條路：主辦組織的脈絡（出租方建立、改草稿、送出、補充），與 withCaseMemberTx（承租人確認、補充）。
-- 案件成員的 member_read 只開 SELECT。承租人看不到草稿（政策）。
-- 觸發器函式都以呼叫者的身分執行，沒有 SECURITY DEFINER，也沒有新的 registry 函式。

-- org.inspection_records：點交紀錄
-- 設備列 equipment_rows 是建立時從合約凍結的 equipmentAnnex 快照（事實檔 F2）：rowNo 是凍結陣列的 0 起算索引。
-- 之後不再讀合約。每列形狀 {rowNo, name, quantity, repair, condition, note}，由 repository 驗證。
-- 度數 NULL 代表沒記錄。水表選填。
-- 視為完成（deemed_completed，條例第 12 條第 1 項）與承租人確認的 confirmed 分開，並記下依據的催告（deemed_notice_id）。
-- 它的四個條件在觸發器檢查，這裡的 CHECK 只保證欄位一致。
CREATE TABLE org.inspection_records (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('move_in', 'move_out')),
  state                 text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed')),
  inspected_on          date,
  electricity_reading   numeric(12, 3) CHECK (electricity_reading IS NULL OR electricity_reading >= 0),
  gas_reading           numeric(12, 3) CHECK (gas_reading IS NULL OR gas_reading >= 0),
  water_reading         numeric(12, 3) CHECK (water_reading IS NULL OR water_reading >= 0),
  equipment_rows        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(equipment_rows) = 'array'),
  note                  text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  created_by_party_id   text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  -- 出租方送出，視為出租方確認
  submitted_at          timestamptz,
  submitted_by_party_id text REFERENCES control.parties (id),
  -- 全部承租人確認的時間
  confirmed_at          timestamptz,
  deemed_completed_at   timestamptz,
  deemed_by_party_id    text REFERENCES control.parties (id),
  deemed_notice_id      text,
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  -- 同一個案件同一個種類只有一筆（含 org_id）
  UNIQUE (org_id, case_id, kind),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK ((state = 'draft') = (submitted_at IS NULL)),
  CHECK ((submitted_at IS NULL) = (submitted_by_party_id IS NULL)),
  CHECK ((state = 'confirmed') = (confirmed_at IS NOT NULL)),
  CONSTRAINT inspection_records_deemed_consistent
  CHECK (
    (state = 'deemed_completed') = (deemed_completed_at IS NOT NULL)
    AND (deemed_completed_at IS NULL) = (deemed_by_party_id IS NULL)
    AND (deemed_completed_at IS NULL) = (deemed_notice_id IS NULL)
    AND (state <> 'deemed_completed' OR kind = 'move_out')
  )
);
-- 能讀的關係：lessor、lessee、co_lessee。轉租案件的 owner 不給。
-- 承租人（lessee、co_lessee）看不到草稿：紀錄看 state，照片看父列的 state。
-- 補充紀錄與承租人確認只在送出之後才會有列，所以三種關係都讀得到。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，承租人的寫入走 withCaseMemberTx（ADR-0016 決議 16）。
ALTER TABLE org.inspection_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_records FORCE ROW LEVEL SECURITY;

CREATE INDEX inspection_records_by_case ON org.inspection_records (org_id, case_id);

-- 7 天未確認的提醒（MIL-136）掃這個索引
CREATE INDEX inspection_records_pending ON org.inspection_records (org_id, submitted_at) WHERE state = 'pending_lessee_confirmation';

-- org.inspection_supplements：補充紀錄
-- 只增不改。author_side 是作者站在哪一方：lessor_side 是出租方（含代管業者），lessee_side 是承租人。
-- stance：note 是補充說明，disagree 是承租人不同意點交內容（不另設拒絕狀態，ADR-0051 決議 3）。
CREATE TABLE org.inspection_supplements (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  case_id         text NOT NULL,
  record_id       text NOT NULL,
  author_party_id text NOT NULL REFERENCES control.parties (id),
  author_side     text NOT NULL CHECK (author_side IN ('lessor_side', 'lessee_side')),
  stance          text NOT NULL DEFAULT 'note' CHECK (stance IN ('note', 'disagree')),
  body            text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, record_id, id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 不同意只有承租人能表示
  CHECK (stance = 'note' OR author_side = 'lessee_side')
);
ALTER TABLE org.inspection_supplements ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_supplements FORCE ROW LEVEL SECURITY;

CREATE INDEX inspection_supplements_by_record ON org.inspection_supplements (org_id, record_id, id);

-- org.inspection_photos：照片
-- supplement_id 是 NULL：照片屬於紀錄本身，只能在草稿增刪。
-- supplement_id 有值：照片屬於補充紀錄，在補充紀錄的同一個交易新增，不得修改與刪除。
-- object_key 一律含 org_id。row_no 指這張照片對應哪一列設備（選填）。
CREATE TABLE org.inspection_photos (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  record_id            text NOT NULL,
  supplement_id        text,
  row_no               integer CHECK (row_no IS NULL OR row_no >= 0),
  caption              text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 200),
  object_key           text NOT NULL,
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type         text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  byte_size            integer NOT NULL CHECK (byte_size > 0),
  file_name            text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 200),
  uploaded_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, object_key),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 補充紀錄必須是同一份紀錄的補充紀錄
  FOREIGN KEY (org_id, record_id, supplement_id) REFERENCES org.inspection_supplements (org_id, record_id, id),
  CHECK (starts_with(object_key, 'org/' || org_id || '/inspection/'))
);
ALTER TABLE org.inspection_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_photos FORCE ROW LEVEL SECURITY;

CREATE INDEX inspection_photos_by_record ON org.inspection_photos (org_id, record_id, id);

-- org.inspection_confirmations：承租人確認
-- 每位承租人（lessee 與 co_lessee）一列。全部確認才把紀錄標為已確認。平台不代為確認：
-- 這張表只有 withCaseMemberTx 的固定 repository 方法寫入，觸發器再檢查寫入者是案件目前有效的承租人。
CREATE TABLE org.inspection_confirmations (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text NOT NULL REFERENCES control.orgs (id),
  case_id      text NOT NULL,
  record_id    text NOT NULL,
  party_id     text NOT NULL REFERENCES control.parties (id),
  relation     text NOT NULL CHECK (relation IN ('lessee', 'co_lessee')),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, record_id, party_id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id)
);
ALTER TABLE org.inspection_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_confirmations FORCE ROW LEVEL SECURITY;

CREATE FUNCTION org.inspection_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：點交紀錄與承租人確認、補充紀錄不得刪除', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_forbid_delete() FROM PUBLIC;

CREATE TRIGGER inspection_records_no_delete BEFORE DELETE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_forbid_delete();

CREATE TRIGGER inspection_records_no_truncate BEFORE TRUNCATE ON org.inspection_records
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_forbid_delete();

-- 補充紀錄與承租人確認：只增不改，寫入時檢查父列狀態與寫入者
CREATE FUNCTION org.inspection_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：補充紀錄與承租人確認只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_forbid_change() FROM PUBLIC;

CREATE FUNCTION org.inspection_supplements_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
BEGIN
  SELECT r.state INTO v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.record_id FOR SHARE;
  IF v_state IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  -- 草稿不接受補充紀錄：出租方在送出前直接改內容。承租人不同意時不必先確認
  IF v_state = 'draft' THEN
    RAISE EXCEPTION '草稿不接受補充紀錄，請直接修改內容';
  END IF;
  -- 承租人一方的作者必須是案件目前有效的承租人或共同承租人
  IF NEW.author_side = 'lessee_side' AND NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.author_party_id
          AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()) THEN
    RAISE EXCEPTION '承租人一方的補充紀錄必須由案件的承租人撰寫';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_supplements_before_insert() FROM PUBLIC;

CREATE FUNCTION org.inspection_confirmations_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
BEGIN
  SELECT r.state INTO v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.record_id FOR SHARE;
  IF v_state IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  IF v_state <> 'pending_lessee_confirmation' THEN
    RAISE EXCEPTION '點交紀錄不在待承租人確認，不能確認';
  END IF;
  -- 寫入者必須是案件目前有效的承租人，而且關係與確認列一致。平台與出租方不得代為確認
  IF NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.party_id
          AND m.relation = NEW.relation AND m.valid_period @> now()) THEN
    RAISE EXCEPTION '只有案件目前有效的承租人能確認點交';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_confirmations_before_insert() FROM PUBLIC;

CREATE TRIGGER inspection_supplements_before_insert BEFORE INSERT ON org.inspection_supplements
  FOR EACH ROW EXECUTE FUNCTION org.inspection_supplements_before_insert();

CREATE TRIGGER inspection_supplements_immutable BEFORE UPDATE OR DELETE ON org.inspection_supplements
  FOR EACH ROW EXECUTE FUNCTION org.inspection_forbid_change();

CREATE TRIGGER inspection_supplements_no_truncate BEFORE TRUNCATE ON org.inspection_supplements
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_forbid_change();

CREATE TRIGGER inspection_confirmations_before_insert BEFORE INSERT ON org.inspection_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.inspection_confirmations_before_insert();

CREATE TRIGGER inspection_confirmations_immutable BEFORE UPDATE OR DELETE ON org.inspection_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.inspection_forbid_change();

CREATE TRIGGER inspection_confirmations_no_truncate BEFORE TRUNCATE ON org.inspection_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_forbid_change();

-- 照片
-- 屬於紀錄本身的照片：只能在草稿新增與刪除。屬於補充紀錄的照片：只能新增，而且紀錄已送出。
-- 照片的列不得修改。
CREATE FUNCTION org.inspection_photos_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row   org.inspection_photos;
  v_state text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '照片寫入後不得修改';
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;

  IF TG_OP = 'DELETE' AND v_row.supplement_id IS NOT NULL THEN
    RAISE EXCEPTION '補充紀錄的照片不得刪除';
  END IF;

  SELECT r.state INTO v_state FROM org.inspection_records r
   WHERE r.org_id = v_row.org_id AND r.case_id = v_row.case_id AND r.id = v_row.record_id FOR SHARE;
  IF v_state IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;

  IF v_row.supplement_id IS NULL THEN
    IF v_state <> 'draft' THEN
      RAISE EXCEPTION '點交紀錄送出後不得新增或刪除照片，請用補充紀錄';
    END IF;
  ELSIF v_state = 'draft' THEN
    RAISE EXCEPTION '草稿沒有補充紀錄';
  END IF;
  RETURN v_row;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_photos_guard() FROM PUBLIC;

CREATE FUNCTION org.inspection_photos_forbid_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '照片不得清空';
END
$$;
REVOKE ALL ON FUNCTION org.inspection_photos_forbid_truncate() FROM PUBLIC;

CREATE TRIGGER inspection_photos_guard BEFORE INSERT OR UPDATE OR DELETE ON org.inspection_photos
  FOR EACH ROW EXECUTE FUNCTION org.inspection_photos_guard();

CREATE TRIGGER inspection_photos_no_truncate BEFORE TRUNCATE ON org.inspection_photos
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_photos_forbid_truncate();

-- 權限
REVOKE ALL ON org.inspection_records, org.inspection_photos, org.inspection_supplements, org.inspection_confirmations FROM PUBLIC;

-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予
REVOKE TRUNCATE ON org.inspection_records, org.inspection_photos FROM app_rw;

-- 紀錄與照片保留 UPDATE、DELETE 權限，別的組織的列 RLS 讓它改不到、刪不到，
-- 自己組織的列由觸發器擋下
GRANT SELECT, INSERT, UPDATE, DELETE ON org.inspection_records, org.inspection_photos TO app_rw;

REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_supplements, org.inspection_confirmations FROM app_rw;

GRANT SELECT, INSERT ON org.inspection_supplements, org.inspection_confirmations TO app_rw;

CREATE POLICY org_isolation ON org.inspection_records
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_records FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (state <> 'draft' AND org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']));

CREATE POLICY org_isolation ON org.inspection_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_photos FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']
             AND EXISTS (SELECT 1 FROM org.inspection_records r
                          WHERE r.org_id = inspection_photos.org_id AND r.id = inspection_photos.record_id AND r.state <> 'draft')));

CREATE POLICY org_isolation ON org.inspection_supplements
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_supplements FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

CREATE POLICY org_isolation ON org.inspection_confirmations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_confirmations FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

-- ============================================================================
-- 退租點交的催告與視為完成（MIL-136 資料段，租賃住宅市場發展及管理條例第 12 條第 1 項，PRD P0-17）。
--
-- 安全相關：政策、觸發器與「視為完成」的守門都在這裡。
--
-- 法律依據：條例第 12 條第 1 項。租賃契約消滅時，返還由雙方共同完成屋況及附屬設備之點交。
-- 一方未會同，經他方定相當期限催告仍不會同者，視為完成點交。
-- 平台不判斷期限是否相當，也不判斷承租人是否仍不會同。平台只記錄出租方填的催告與所定期限，
-- 並在所定期限屆至之後，讓出租方標記「依條例第 12 條第 1 項視為完成點交」。
-- 任何欄位、訊息與通知都不得寫「幾天後視為完成」：內部提醒的間隔不是法定數字。
--
-- 內容：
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
-- 不洩漏：催告表org_isolation 加 member_read（lessor、lessee、co_lessee）。
-- 承租人有權知道自己被催告，所以讀得到。轉租案件的所有權人（owner）讀不到。

-- 台北日期
-- 以呼叫者的身分執行，沒有 SECURITY DEFINER。STABLE：同一個交易內結果固定。
-- 觸發器在呼叫者的身分下呼叫它，所以明確授予 app_rw 執行權。
CREATE FUNCTION org.inspection_today() RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT (now() AT TIME ZONE 'Asia/Taipei')::date
$$;
REVOKE ALL ON FUNCTION org.inspection_today() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.inspection_today() TO app_rw;

-- org.inspection_demand_notices：催告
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
-- 能讀的關係：lessor、lessee、co_lessee。催告只在退租點交送出之後才會有列，所以承租人不會讀到草稿的附屬列。
-- 寫入一律經 org_isolation（主辦組織的脈絡）。承租人沒有寫入催告的路徑。
ALTER TABLE org.inspection_demand_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_demand_notices FORCE ROW LEVEL SECURITY;

ALTER TABLE org.inspection_records ADD CONSTRAINT inspection_records_deemed_notice_fk
  FOREIGN KEY (org_id, deemed_notice_id) REFERENCES org.inspection_demand_notices (org_id, id);

CREATE INDEX inspection_demand_notices_by_record ON org.inspection_demand_notices (org_id, record_id, deadline_on DESC, id DESC);

-- 觸發器
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。
-- 讀父列用 FOR SHARE：送出與子列寫入同時發生時，後到的交易等前一個提交，再重新檢查狀態。
--
-- 點交紀錄
-- 點交紀錄。含視為完成的分支與三個欄位的凍結。
CREATE FUNCTION org.inspection_records_before_update() RETURNS trigger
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
REVOKE ALL ON FUNCTION org.inspection_records_before_update() FROM PUBLIC;

CREATE TRIGGER inspection_records_before_update BEFORE UPDATE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_records_before_update();

-- 催告：只增不改。寫入時檢查父列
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
REVOKE ALL ON FUNCTION org.inspection_demand_notices_before_insert() FROM PUBLIC;

CREATE FUNCTION org.inspection_demand_notices_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：催告只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_demand_notices_forbid_change() FROM PUBLIC;

CREATE TRIGGER inspection_demand_notices_before_insert BEFORE INSERT ON org.inspection_demand_notices
  FOR EACH ROW EXECUTE FUNCTION org.inspection_demand_notices_before_insert();

CREATE TRIGGER inspection_demand_notices_immutable BEFORE UPDATE OR DELETE ON org.inspection_demand_notices
  FOR EACH ROW EXECUTE FUNCTION org.inspection_demand_notices_forbid_change();

CREATE TRIGGER inspection_demand_notices_no_truncate BEFORE TRUNCATE ON org.inspection_demand_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_demand_notices_forbid_change();

-- 權限
REVOKE ALL ON org.inspection_demand_notices FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_demand_notices FROM app_rw;

GRANT SELECT, INSERT ON org.inspection_demand_notices TO app_rw;

CREATE POLICY org_isolation ON org.inspection_demand_notices
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_demand_notices FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

-- ============================================================================
-- 點交證明（MIL-138 段二，ADR-0051 決議 1、2、4，PRD P0-12、P0-17）。
-- 安全相關：新的簽署標的，並改簽章紀錄與失效紀錄的形狀 CHECK。
--
-- 點交證明是獨立的簽署標的，不放進合約表。一筆點交紀錄可以有多筆證明列：每次產出一列新的證明，
-- 撤回、拒簽或作廢之後重新產出要新的一列（一個簽署標的永遠只有一個簽署任務）。
-- 同一筆點交紀錄同時只有一列「有效」的證明（沒有失效的那一列），由部分唯一索引保證。
--
-- 內容是點交紀錄產出當下的快照（content），產出之後不隨紀錄改變，由觸發器擋修改。content_sha256 是快照的
-- 正規化 JSON 的 SHA-256，讀取時由程式重算核對。
-- 「點交紀錄已有簽完的證明」不在點交紀錄上加欄位：點交紀錄的觸發器凍結已確認的紀錄。這個事實由本表推導
-- （同一筆紀錄有一列 state = 'completed'）。

-- org.inspection_certificates：點交證明
CREATE TABLE org.inspection_certificates (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  inspection_id         text NOT NULL,
  -- 與點交紀錄的種類相同，由插入的觸發器核對
  kind                  text NOT NULL CHECK (kind IN ('move_in', 'move_out')),
  -- generated：已產出，尚未送簽。signing：簽署中。completed：全員完成簽署。lapsed：失效，得重新產出
  state                 text NOT NULL DEFAULT 'generated' CHECK (state IN ('generated', 'signing', 'completed', 'lapsed')),
  -- 失效的原因。declined：有人拒簽。voided：撤回或逾期，含簽署當下不可簽章的自動撤回。discarded：送簽前由出租方作廢
  lapse_reason          text CHECK (lapse_reason IS NULL OR lapse_reason IN ('declined', 'voided', 'discarded')),
  -- 點交紀錄當下的快照：設備逐列、度數、照片的雜湊清單、補充紀錄。形狀由程式驗證
  content               jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  content_sha256        text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  -- 送簽時凍結：命中的簽章規則列 id 與規則表版本（舊版規則下已建立的證明，版本不變）
  rule_id               text,
  rule_version          integer CHECK (rule_version IS NULL OR rule_version >= 1),
  generated_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  sent_at               timestamptz,
  completed_at          timestamptz,
  lapsed_at             timestamptz,
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  FOREIGN KEY (org_id, case_id, inspection_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 規則列與送出時間一起出現
  CHECK ((sent_at IS NULL) = (rule_id IS NULL) AND (sent_at IS NULL) = (rule_version IS NULL)),
  -- 每個狀態對應的欄位組合
  CHECK (
    CASE state
      WHEN 'generated' THEN sent_at IS NULL AND completed_at IS NULL AND lapsed_at IS NULL AND lapse_reason IS NULL
      WHEN 'signing'   THEN sent_at IS NOT NULL AND completed_at IS NULL AND lapsed_at IS NULL AND lapse_reason IS NULL
      WHEN 'completed' THEN sent_at IS NOT NULL AND completed_at IS NOT NULL AND lapsed_at IS NULL AND lapse_reason IS NULL
      WHEN 'lapsed'    THEN completed_at IS NULL AND lapsed_at IS NOT NULL AND lapse_reason IS NOT NULL
                            AND ((lapse_reason = 'discarded') = (sent_at IS NULL))
    END
  )
);
-- 能讀的關係：lessor、lessee、co_lessee。轉租案件的 owner 讀不到。
-- 承租人與共同承租人只讀得到已送出的證明（sent_at 有值），看不到出租方還沒送簽的與送簽前作廢的。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，在主辦組織的脈絡內進行。
ALTER TABLE org.inspection_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_certificates FORCE ROW LEVEL SECURITY;

-- 合約以外的標的有兩種，各自的產生欄位掛各自的外鍵。不動產說明書那一欄在 0312
ALTER TABLE org.signature_records ADD COLUMN certificate_id text GENERATED ALWAYS AS (CASE WHEN subject_type = 'handover_certificate' THEN other_subject_id END) STORED;
ALTER TABLE org.signature_records ADD CONSTRAINT signature_records_other_subject_fkey
  FOREIGN KEY (org_id, certificate_id) REFERENCES org.inspection_certificates (org_id, id);

ALTER TABLE org.signing_lapses ADD COLUMN certificate_id text GENERATED ALWAYS AS (CASE WHEN subject_type = 'handover_certificate' THEN other_subject_id END) STORED;
ALTER TABLE org.signing_lapses ADD CONSTRAINT signing_lapses_other_subject_fkey
  FOREIGN KEY (org_id, certificate_id) REFERENCES org.inspection_certificates (org_id, id);

CREATE INDEX inspection_certificates_by_record ON org.inspection_certificates (org_id, inspection_id, created_at);

CREATE INDEX inspection_certificates_by_case ON org.inspection_certificates (org_id, case_id);

-- 同一筆點交紀錄同時只有一列有效的證明。失效之後才能重新產出
CREATE UNIQUE INDEX inspection_certificates_one_live ON org.inspection_certificates (org_id, inspection_id) WHERE state <> 'lapsed';

-- 觸發器
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。
--
-- 插入：初始狀態，來源紀錄必須已完成確認，種類相同，案件相同
-- 「已完成確認」寫成「不是草稿，也不是待承租人確認」。MIL-136 之後新增的完成狀態（例如視為完成）也通過，
-- 具體哪些狀態能產出證明由程式的集中常數決定（src/lib/inspection-certificates/eligibility.ts），那裡更嚴格。
CREATE FUNCTION org.inspection_certificates_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind  text;
  v_state text;
BEGIN
  IF NEW.state <> 'generated' THEN
    RAISE EXCEPTION '點交證明必須從已產出的狀態開始';
  END IF;
  SELECT r.kind, r.state INTO v_kind, v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.inspection_id FOR SHARE;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  IF v_state IN ('draft', 'pending_lessee_confirmation') THEN
    RAISE EXCEPTION '點交紀錄尚未完成確認，不能產出點交證明';
  END IF;
  IF v_kind <> NEW.kind THEN
    RAISE EXCEPTION '點交證明的種類必須與點交紀錄相同';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_certificates_before_insert() FROM PUBLIC;

-- 更新：識別欄位與內容快照寫入後不得修改，狀態只往前走，送簽時凍結的欄位不得再改
CREATE FUNCTION org.inspection_certificates_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.inspection_id, NEW.kind, NEW.content, NEW.content_sha256,
      NEW.generated_by_party_id, NEW.created_at)
       IS DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.case_id, OLD.inspection_id, OLD.kind, OLD.content, OLD.content_sha256,
      OLD.generated_by_party_id, OLD.created_at) THEN
    RAISE EXCEPTION '點交證明的案件、紀錄、種類與內容快照寫入後不得修改';
  END IF;

  IF OLD.sent_at IS NOT NULL
     AND (NEW.rule_id, NEW.rule_version, NEW.sent_at) IS DISTINCT FROM (OLD.rule_id, OLD.rule_version, OLD.sent_at) THEN
    RAISE EXCEPTION '點交證明送簽時凍結的規則與送出時間不得修改';
  END IF;

  IF OLD.state = NEW.state THEN
    IF (NEW.rule_id, NEW.rule_version, NEW.sent_at, NEW.completed_at, NEW.lapsed_at, NEW.lapse_reason)
         IS DISTINCT FROM
       (OLD.rule_id, OLD.rule_version, OLD.sent_at, OLD.completed_at, OLD.lapsed_at, OLD.lapse_reason) THEN
      RAISE EXCEPTION '點交證明的狀態沒有變，其他欄位不得修改';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT ((OLD.state = 'generated' AND NEW.state IN ('signing', 'lapsed'))
          OR (OLD.state = 'signing' AND NEW.state IN ('completed', 'lapsed'))) THEN
    RAISE EXCEPTION '點交證明的狀態不得從 % 變成 %', OLD.state, NEW.state;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_certificates_before_update() FROM PUBLIC;

CREATE FUNCTION org.inspection_certificates_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '點交證明不得刪除或清空';
END
$$;
REVOKE ALL ON FUNCTION org.inspection_certificates_forbid_delete() FROM PUBLIC;

CREATE TRIGGER inspection_certificates_before_insert BEFORE INSERT ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_before_insert();

CREATE TRIGGER inspection_certificates_before_update BEFORE UPDATE ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_before_update();

CREATE TRIGGER inspection_certificates_no_delete BEFORE DELETE ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_forbid_delete();

CREATE TRIGGER inspection_certificates_no_truncate BEFORE TRUNCATE ON org.inspection_certificates
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_certificates_forbid_delete();

-- 權限
REVOKE ALL ON org.inspection_certificates FROM PUBLIC;

-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予。
-- 保留 UPDATE、DELETE 權限：別的組織的列 RLS 讓它改不到、刪不到，
-- 自己組織的列由觸發器擋下（內容快照不得改，狀態只往前走，證明不得刪除）。TRUNCATE 收回。
REVOKE TRUNCATE ON org.inspection_certificates FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.inspection_certificates TO app_rw;

CREATE POLICY org_isolation ON org.inspection_certificates
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_certificates FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (sent_at IS NOT NULL AND org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']));

-- ============================================================================
-- 點交證明在系統外完成的紀錄（MIL-254 資料段）。
-- 安全相關：新增 org 表、RLS、成員讀取政策，並在既有的 org.inspection_certificates 上加兩個守門觸發器。
--
-- 背景：租賃代管、包租與轉租案件的退租點交確認後，要等點交證明簽完，案件才進結算中。
-- 承租人確認了點交卻拒簽證明，或一直不簽時，案件卡在退租中，沒有出口。
-- 條例第 32 條第 1 項第 4 款要求專任管理人員在證明上簽章，沒有要求承租人簽名。承租人拒簽時的處理沒有明文。
-- 平台只記錄業者說的事實：業者在系統外完成了證明，回到系統記一筆，案件進入結算中。平台不判斷證明的效力。
--
-- 內容：
--   1. org.inspection_external_completions：一筆退租點交紀錄最多一筆。欄位有完成日期、備註、掃描檔（選填，只收 PDF）、記錄人。
--   2. BEFORE INSERT 觸發器守門。資料庫不信任呼叫端：
--        - 案件必須是租賃代管、包租或轉租案件，而且在退租中。
--        - 點交紀錄必須是這個案件的退租點交，而且已確認。
--        - 這筆點交紀錄沒有簽署中或已完成的點交證明。
--        - 完成日期不得晚於台北日期的今天。
--        - 記錄人必須是目前請求的使用者（app.party_id）。
--   3. 只增不改：UPDATE、DELETE、TRUNCATE 都由觸發器與權限擋下。
--   4. 記錄之後，這筆點交紀錄不能再產出點交證明，也不能再把證明送簽（org.inspection_certificates 的兩個新觸發器）。
--
-- 讀取：
--   1. org_isolation：主辦組織的成員讀寫自己組織的列。
--   2. member_read（只開 SELECT）：出租人、承租人與共同承租人讀得到列，讓點交頁能顯示「證明在系統外完成」與完成日期。
--      備註與掃描檔不給他們：程式只在主辦組織的 route 回備註與掃描檔，承租人與出租人的 route 用白名單只回日期與記錄時間。
--   3. 別的組織與轉租案件的所有權人（owner）讀不到。
--
-- 這一節不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。

-- org.inspection_external_completions
-- completed_on：業者說的完成日期，台北日期。
-- scan_*：掃描檔（選填），四欄同有同無。檔案本體在 FileStore，key 必須以 org/<org_id>/inspection-completion/ 開頭。
CREATE TABLE org.inspection_external_completions (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  inspection_id        text NOT NULL,
  completed_on         date NOT NULL,
  note                 text NOT NULL CHECK (btrim(note) <> '' AND char_length(note) <= 200),
  scan_key             text,
  scan_sha256          text CHECK (scan_sha256 ~ '^[0-9a-f]{64}$'),
  scan_name            text CHECK (scan_name IS NULL OR (btrim(scan_name) <> '' AND char_length(scan_name) <= 200)),
  scan_content_type    text CHECK (scan_content_type IS NULL OR scan_content_type = 'application/pdf'),
  recorded_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 一筆點交紀錄最多一筆。org_id 在唯一鍵內
  UNIQUE (org_id, inspection_id),
  -- 外鍵含 org_id：紀錄只能掛在同一個組織、同一個案件的點交紀錄上
  FOREIGN KEY (org_id, case_id, inspection_id) REFERENCES org.inspection_records (org_id, case_id, id),
  CHECK ((scan_key IS NULL) = (scan_sha256 IS NULL)),
  CHECK ((scan_key IS NULL) = (scan_name IS NULL)),
  CHECK ((scan_key IS NULL) = (scan_content_type IS NULL)),
  CHECK (scan_key IS NULL OR starts_with(scan_key, 'org/' || org_id || '/inspection-completion/'))
);
-- org_isolation：主辦組織。member_read：出租人、承租人與共同承租人只能讀（SELECT），寫入一律經 org_isolation。
-- 轉租案件的所有權人（owner）與別的關係讀不到。
ALTER TABLE org.inspection_external_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_external_completions FORCE ROW LEVEL SECURITY;

CREATE INDEX inspection_external_completions_by_case ON org.inspection_external_completions (org_id, case_id);

-- 觸發器
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件看不到，
-- 查不到就一律拒絕。訊息不放 ID、備註與檔名。
CREATE FUNCTION org.inspection_external_completions_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind     text;
  v_business_type text;
  v_state         text;
  v_record_kind   text;
  v_record_state  text;
BEGIN
  SELECT k.case_kind, k.business_type, k.state
    INTO v_case_kind, v_business_type, v_state
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  -- 租賃自管案件由雙方確認，沒有點交證明。委託管理案件沒有承租人
  IF v_case_kind IS NULL
     OR NOT (v_case_kind IN ('master_lease', 'sublease') OR (v_case_kind = 'lease' AND v_business_type = 'managed')) THEN
    RAISE EXCEPTION '只有租賃代管、包租與轉租案件能記錄點交證明在系統外完成';
  END IF;
  IF v_state IS DISTINCT FROM 'move_out' THEN
    RAISE EXCEPTION '案件必須在退租中，才能記錄點交證明在系統外完成';
  END IF;

  SELECT r.kind, r.state INTO v_record_kind, v_record_state
    FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.inspection_id
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '點交紀錄不存在，或不是這個案件的';
  END IF;
  IF v_record_kind IS DISTINCT FROM 'move_out' THEN
    RAISE EXCEPTION '只有退租點交能記錄點交證明在系統外完成';
  END IF;
  IF v_record_state IS DISTINCT FROM 'confirmed' THEN
    RAISE EXCEPTION '退租點交必須已確認，才能記錄點交證明在系統外完成';
  END IF;

  -- 線上的證明簽署中，或已經簽完：不能再記錄。簽署中要先撤回
  IF EXISTS (SELECT 1 FROM org.inspection_certificates c
              WHERE c.org_id = NEW.org_id AND c.inspection_id = NEW.inspection_id AND c.state IN ('signing', 'completed')) THEN
    RAISE EXCEPTION '點交證明簽署中或已完成，不能記錄在系統外完成';
  END IF;

  -- 完成日期不得晚於台北日期的今天
  IF NEW.completed_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '完成日期不得晚於今天';
  END IF;

  -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_external_completions_before_insert() FROM PUBLIC;

CREATE FUNCTION org.inspection_external_completions_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：點交證明在系統外完成的紀錄只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_external_completions_forbid_change() FROM PUBLIC;

CREATE TRIGGER inspection_external_completions_before_insert BEFORE INSERT ON org.inspection_external_completions
  FOR EACH ROW EXECUTE FUNCTION org.inspection_external_completions_before_insert();

CREATE TRIGGER inspection_external_completions_immutable BEFORE UPDATE OR DELETE ON org.inspection_external_completions
  FOR EACH ROW EXECUTE FUNCTION org.inspection_external_completions_forbid_change();

CREATE TRIGGER inspection_external_completions_no_truncate BEFORE TRUNCATE ON org.inspection_external_completions
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_external_completions_forbid_change();

-- 記錄之後，這筆點交紀錄不能再產出點交證明或把證明送簽
-- 產出：INSERT。送簽：generated 變 signing。作廢（generated 變 lapsed）不擋，記錄時會把還沒送簽的證明作廢。
-- 以呼叫者的身分執行。證明的寫入都在主辦組織的脈絡內（或簽署模組開的組織交易內），RLS 讀得到記錄。
CREATE FUNCTION org.inspection_certificates_block_after_external_completion() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.inspection_external_completions e
              WHERE e.org_id = NEW.org_id AND e.inspection_id = NEW.inspection_id) THEN
    RAISE EXCEPTION '點交證明已在系統外完成，這筆點交紀錄不能再產出或送簽點交證明';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_certificates_block_after_external_completion() FROM PUBLIC;

CREATE TRIGGER inspection_certificates_block_insert_after_external BEFORE INSERT ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_block_after_external_completion();

CREATE TRIGGER inspection_certificates_block_send_after_external BEFORE UPDATE ON org.inspection_certificates
  FOR EACH ROW WHEN (NEW.state = 'signing' AND OLD.state IS DISTINCT FROM 'signing')
  EXECUTE FUNCTION org.inspection_certificates_block_after_external_completion();

-- 權限
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.inspection_external_completions FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_external_completions FROM app_rw;

GRANT SELECT, INSERT ON org.inspection_external_completions TO app_rw;

CREATE POLICY org_isolation ON org.inspection_external_completions
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.inspection_external_completions FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

-- ============================================================================
-- 修繕紀錄：報修到完成、照片、管理人員的內部備註（MIL-133 資料段，ADR-0051 決議 10，PRD P0-16）。
--
-- 安全相關：政策、觸發器與承租人跨組織寫入的路徑都在這裡。
--
-- 平台只記錄。不判斷「期限是否相當」，不判斷「費用該由誰負擔」，不計算租金扣除，費用不寫鏡像帳。
--
--   repair_records         修繕紀錄。紀錄掛案件，並記租賃單位（rental_unit_id），租期結束後仍屬於那個案件
--   repair_photos          照片（檔案本體在 FileStore，這裡只存 key 與 SHA-256）。只增不改
--   repair_internal_notes  內部備註。只增不改。只有出租方（lessor 關係與主辦組織）讀得到，承租人讀不到
--
-- 兩種紀錄（record_kind）：
--   repair              修繕紀錄。狀態 reported、in_progress、completed、cancelled，只能往前。
--   forwarded_to_owner  已轉知屋主。委託範圍不含修繕時，代管業者記下「收到報修，已轉知屋主」。
--                       不能改狀態，寫入後不得修改。承租人讀得到。
-- 保存：修繕紀錄至少保存 5 年（租賃住宅市場發展及管理條例施行細則第 28 條第 2 項），所以不得刪除。
-- 寫入只有兩條路：主辦組織的脈絡，與 withCaseMemberTx（承租人報修）。成員政策只開 SELECT。
-- 觸發器函式都以呼叫者的身分執行，沒有 SECURITY DEFINER，也沒有新的 registry 函式。

-- org.repair_records：修繕紀錄
-- 欄位對照法規調研 repair-inspection-registry-law.md 1.5 的 14 項。除了報修內容與報修人，其餘欄位都是處理者的自述。
-- annex_row_no 是合約凍結的 equipmentAnnex 陣列的 0 起算索引，annex_row 是建立時快照的那一列（含修繕責任）。
-- cost 是整數新台幣元，得為 0。cost、payer 只在完成時出現。
CREATE TABLE org.repair_records (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  record_kind          text NOT NULL DEFAULT 'repair' CHECK (record_kind IN ('repair', 'forwarded_to_owner')),
  -- 轉知紀錄指向的修繕紀錄。選填
  related_record_id    text,
  -- 建立時從案件複製的租賃單位。未完成修繕數依它分組
  rental_unit_id       text,
  state                text NOT NULL DEFAULT 'reported' CHECK (state IN ('reported', 'in_progress', 'completed', 'cancelled')),
  -- 報修
  reporter_party_id    text NOT NULL REFERENCES control.parties (id),
  -- lessee、co_lessee：報修人是案件目前有效的承租人。host：主辦組織代為登錄
  reporter_relation    text NOT NULL CHECK (reporter_relation IN ('lessee', 'co_lessee', 'host')),
  report_channel       text NOT NULL DEFAULT 'platform' CHECK (report_channel IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  reported_on          date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date),
  location             text NOT NULL DEFAULT '' CHECK (char_length(location) <= 100),
  description          text NOT NULL CHECK (btrim(description) <> '' AND char_length(description) <= 2000),
  annex_row_no         integer CHECK (annex_row_no IS NULL OR annex_row_no >= 0),
  annex_row            jsonb CHECK (annex_row IS NULL OR jsonb_typeof(annex_row) = 'object'),
  -- 處理過程（處理者自述）。完成前都能改
  liability_basis      text CHECK (liability_basis IS NULL OR liability_basis IN ('contract_term', 'annex_item', 'custom', 'tenant_attributable', 'other')),
  lessor_notified_on   date,
  lessor_notified_via  text CHECK (lessor_notified_via IS NULL OR lessor_notified_via IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  demand_on            date,
  demand_via           text CHECK (demand_via IS NULL OR demand_via IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  demand_deadline      date,
  lessor_responded_on  date,
  lessor_response      text NOT NULL DEFAULT '' CHECK (char_length(lessor_response) <= 1000),
  entry_notice_on      date,
  impact_scope         text NOT NULL DEFAULT '' CHECK (char_length(impact_scope) <= 200),
  impact_from          date,
  impact_to            date,
  lessee_terminated_on date,
  handler_party_id     text REFERENCES control.parties (id),
  started_at           timestamptz,
  -- 完成。完成時必須有 cost、payer、completed_on
  completed_on         date,
  repaired_by          text NOT NULL DEFAULT '' CHECK (char_length(repaired_by) <= 100),
  cost                 integer CHECK (cost IS NULL OR cost >= 0),
  payer                text CHECK (payer IS NULL OR payer IN ('lessor', 'owner', 'lessee', 'other')),
  advanced_by          text CHECK (advanced_by IS NULL OR advanced_by IN ('lessor', 'owner', 'lessee', 'other')),
  settlement_method    text CHECK (settlement_method IS NULL OR settlement_method IN ('reimbursement', 'rent_deduction', 'other')),
  settlement_on        date,
  completed_at         timestamptz,
  -- 取消
  cancel_reason        text NOT NULL DEFAULT '' CHECK (char_length(cancel_reason) <= 500),
  cancelled_at         timestamptz,
  created_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz,
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, case_id, related_record_id) REFERENCES org.repair_records (org_id, case_id, id),
  CHECK (related_record_id IS NULL OR record_kind = 'forwarded_to_owner'),
  -- 轉知紀錄：狀態固定，必須有轉知日，沒有完成欄位與費用
  CHECK (record_kind = 'repair' OR (state = 'reported' AND lessor_notified_on IS NOT NULL AND handler_party_id IS NULL AND cost IS NULL AND payer IS NULL)),
  CHECK (demand_on IS NULL OR demand_deadline IS NULL OR demand_deadline >= demand_on),
  CHECK (impact_from IS NULL OR impact_to IS NULL OR impact_to >= impact_from),
  CHECK (state <> 'in_progress' OR started_at IS NOT NULL),
  -- 完成：費用、付款方、完成日、完成時間都在。其他狀態都沒有
  CHECK ((state = 'completed') = (completed_at IS NOT NULL)),
  CHECK ((state = 'completed') = (completed_on IS NOT NULL)),
  CHECK (completed_on IS NULL OR completed_on >= reported_on),
  CHECK ((state = 'completed') = (cost IS NOT NULL)),
  CHECK ((state = 'completed') = (payer IS NOT NULL)),
  CHECK (state = 'completed' OR (advanced_by IS NULL AND settlement_method IS NULL AND settlement_on IS NULL AND repaired_by = '')),
  CHECK ((state = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (state = 'cancelled' OR cancel_reason = ''),
  CHECK ((annex_row_no IS NULL) = (annex_row IS NULL))
);
-- 紀錄與照片：lessor、lessee、co_lessee 讀得到。轉租案件的 owner 不給。
-- 內部備註：只有 lessor 讀得到。承租人與共同承租人讀不到。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，承租人的寫入走 withCaseMemberTx（ADR-0016 決議 16）。
ALTER TABLE org.repair_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_records FORCE ROW LEVEL SECURITY;

CREATE INDEX repair_records_by_case ON org.repair_records (org_id, case_id, id);

-- 未完成修繕數依租賃單位分組（屋主總覽）
CREATE INDEX repair_records_open_by_unit ON org.repair_records (rental_unit_id)
  WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress');

-- org.repair_photos：照片
-- 只增不改。紀錄在 reported 或 in_progress 時才能新增。object_key 一律含 org_id。
CREATE TABLE org.repair_photos (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  record_id            text NOT NULL,
  caption              text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 200),
  object_key           text NOT NULL,
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type         text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  byte_size            integer NOT NULL CHECK (byte_size > 0),
  file_name            text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 200),
  uploaded_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, object_key),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.repair_records (org_id, case_id, id),
  CHECK (starts_with(object_key, 'org/' || org_id || '/repair/'))
);
ALTER TABLE org.repair_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_photos FORCE ROW LEVEL SECURITY;

CREATE INDEX repair_photos_by_record ON org.repair_photos (org_id, record_id, id);

-- org.repair_internal_notes：內部備註
-- 出租方與主辦組織的內部記事，例如廠商報價與聯絡過程。只增不改。承租人與共同承租人讀不到。
CREATE TABLE org.repair_internal_notes (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  case_id         text NOT NULL,
  record_id       text NOT NULL,
  author_party_id text NOT NULL REFERENCES control.parties (id),
  body            text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 1000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.repair_records (org_id, case_id, id)
);
ALTER TABLE org.repair_internal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_internal_notes FORCE ROW LEVEL SECURITY;

CREATE INDEX repair_internal_notes_by_record ON org.repair_internal_notes (org_id, record_id, id);

-- 觸發器
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。
--
-- 修繕紀錄：新增
CREATE FUNCTION org.repair_records_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind   text;
  v_unit        text;
BEGIN
  SELECT c.case_kind, c.rental_unit_id INTO v_case_kind, v_unit
    FROM org.cases c WHERE c.org_id = NEW.org_id AND c.id = NEW.case_id;
  IF v_case_kind IS NULL THEN
    RAISE EXCEPTION '案件不存在';
  END IF;
  -- 委託管理案件沒有承租人，不適用
  IF v_case_kind = 'management' THEN
    RAISE EXCEPTION '委託管理案件沒有修繕紀錄';
  END IF;
  IF NEW.state <> 'reported' THEN
    RAISE EXCEPTION '新的修繕紀錄必須從已報修開始';
  END IF;
  IF NEW.rental_unit_id IS DISTINCT FROM v_unit THEN
    RAISE EXCEPTION '修繕紀錄的租賃單位必須與案件相同';
  END IF;
  -- 報修人標為承租人時，必須是案件目前有效的承租人或共同承租人，而且關係一致
  IF NEW.reporter_relation IN ('lessee', 'co_lessee') AND NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.reporter_party_id
          AND m.relation = NEW.reporter_relation AND m.valid_period @> now()) THEN
    RAISE EXCEPTION '報修人必須是案件目前有效的承租人';
  END IF;
  -- 轉知紀錄只能指向同一個案件的修繕紀錄，不能指向另一筆轉知紀錄
  IF NEW.related_record_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM org.repair_records r
        WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.related_record_id AND r.record_kind = 'repair') THEN
    RAISE EXCEPTION '轉知紀錄必須指向同一個案件的修繕紀錄';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.repair_records_before_insert() FROM PUBLIC;

-- 修繕紀錄：修改
-- 報修內容、報修人、租賃單位、設備附件列與建立者寫入後不得修改。轉知紀錄整列不得修改。
-- 已完成與已取消的紀錄整列不得修改。狀態只能往前。
CREATE FUNCTION org.repair_records_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.record_kind, NEW.related_record_id, NEW.rental_unit_id,
      NEW.reporter_party_id, NEW.reporter_relation, NEW.report_channel, NEW.reported_on, NEW.location, NEW.description,
      NEW.annex_row_no, NEW.annex_row, NEW.created_by_party_id, NEW.created_at)
       IS DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.case_id, OLD.record_kind, OLD.related_record_id, OLD.rental_unit_id,
      OLD.reporter_party_id, OLD.reporter_relation, OLD.report_channel, OLD.reported_on, OLD.location, OLD.description,
      OLD.annex_row_no, OLD.annex_row, OLD.created_by_party_id, OLD.created_at) THEN
    RAISE EXCEPTION '修繕紀錄的案件、種類、報修人與報修內容寫入後不得修改';
  END IF;

  IF OLD.record_kind = 'forwarded_to_owner' THEN
    RAISE EXCEPTION '轉知紀錄寫入後不得修改';
  END IF;
  IF OLD.state IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION '已完成或已取消的修繕紀錄不得修改';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'reported' AND NEW.state IN ('in_progress', 'completed', 'cancelled'))
       OR (OLD.state = 'in_progress' AND NEW.state IN ('completed', 'cancelled'))) THEN
    RAISE EXCEPTION '修繕狀態只能往前走';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.repair_records_before_update() FROM PUBLIC;

-- 紀錄至少保存 5 年，不得刪除
CREATE FUNCTION org.repair_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：修繕紀錄至少保存 5 年，不得刪除', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.repair_forbid_delete() FROM PUBLIC;

CREATE TRIGGER repair_records_before_insert BEFORE INSERT ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_records_before_insert();

CREATE TRIGGER repair_records_before_update BEFORE UPDATE ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_records_before_update();

CREATE TRIGGER repair_records_no_delete BEFORE DELETE ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_forbid_delete();

CREATE TRIGGER repair_records_no_truncate BEFORE TRUNCATE ON org.repair_records
  FOR EACH STATEMENT EXECUTE FUNCTION org.repair_forbid_delete();

-- 照片：只在修繕紀錄（不是轉知紀錄）未完成時新增
-- 讀父列用 FOR SHARE：完成與寫照片同時發生時，後到的交易等前一個提交，再重新檢查狀態。
CREATE FUNCTION org.repair_photos_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind  text;
  v_state text;
BEGIN
  SELECT r.record_kind, r.state INTO v_kind, v_state FROM org.repair_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.record_id FOR SHARE;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION '修繕紀錄不存在';
  END IF;
  IF v_kind <> 'repair' THEN
    RAISE EXCEPTION '轉知紀錄沒有照片';
  END IF;
  IF v_state NOT IN ('reported', 'in_progress') THEN
    RAISE EXCEPTION '已完成或已取消的修繕紀錄不得新增照片';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.repair_photos_before_insert() FROM PUBLIC;

CREATE TRIGGER repair_photos_before_insert BEFORE INSERT ON org.repair_photos
  FOR EACH ROW EXECUTE FUNCTION org.repair_photos_before_insert();

-- 權限
REVOKE ALL ON org.repair_records, org.repair_photos, org.repair_internal_notes FROM PUBLIC;

-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予
REVOKE TRUNCATE ON org.repair_records FROM app_rw;

-- 紀錄保留 DELETE 權限：別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下
GRANT SELECT, INSERT, UPDATE, DELETE ON org.repair_records TO app_rw;

REVOKE UPDATE, DELETE, TRUNCATE ON org.repair_photos, org.repair_internal_notes FROM app_rw;

GRANT SELECT, INSERT ON org.repair_photos, org.repair_internal_notes TO app_rw;

CREATE POLICY org_isolation ON org.repair_records
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.repair_records FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

CREATE POLICY org_isolation ON org.repair_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.repair_photos FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

CREATE POLICY org_isolation ON org.repair_internal_notes
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.repair_internal_notes FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);
