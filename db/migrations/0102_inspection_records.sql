-- 入住與退租點交紀錄、照片、補充紀錄、承租人確認（MIL-135 資料段，ADR-0051 決議 3，PRD P0-17）。
-- 由 runner 以 app_owner 執行。寫法照 0075：org_id、複合唯一鍵、複合外鍵、ENABLE 與 FORCE RLS。
-- 這是安全相關的 migration：政策、觸發器與承租人跨組織寫入的路徑都在這裡。
--
-- 命名：一律用 inspection。handover 是移交包（ADR-0024），兩者不得混用。
-- 種類 kind 有 move_in 與 move_out。這一段只做 move_in 的行為，表的設計讓退租點交（MIL-136）共用。
--
--   inspection_records        點交紀錄。草稿可改，送出後內容由觸發器擋下，只有狀態往前走
--   inspection_photos         照片（檔案本體在 FileStore，這裡只存 key 與 SHA-256）。草稿可增刪，送出後只能掛在補充紀錄下新增
--   inspection_supplements    補充紀錄。只增不改。承租人不同意時用它留意見
--   inspection_confirmations  承租人確認。每位承租人一列，只增不改。全部確認才把紀錄標為已確認（事實檔 F4）
--
-- 寫入只有兩條路：主辦組織的脈絡（出租方建立、改草稿、送出、補充），與 withCaseMemberTx（承租人確認、補充）。
-- 案件成員的 member_read 只開 SELECT。承租人看不到草稿（政策）。
-- 觸發器函式都以呼叫者的身分執行，沒有 SECURITY DEFINER，也沒有新的 registry 函式。

-- 1. org.inspection_records：點交紀錄 ----------------------------------------------------------
-- 設備列 equipment_rows 是建立時從合約凍結的 equipmentAnnex 快照（事實檔 F2）：rowNo 是凍結陣列的 0 起算索引。
-- 之後不再讀合約。每列形狀 {rowNo, name, quantity, repair, condition, note}，由 repository 驗證。
-- 度數 NULL 代表沒記錄。水表選填。
CREATE TABLE org.inspection_records (
  id                     text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                 text NOT NULL REFERENCES control.orgs (id),
  case_id                text NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('move_in', 'move_out')),
  state                  text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'pending_lessee_confirmation', 'confirmed')),
  inspected_on           date,
  electricity_reading    numeric(12, 3) CHECK (electricity_reading IS NULL OR electricity_reading >= 0),
  gas_reading            numeric(12, 3) CHECK (gas_reading IS NULL OR gas_reading >= 0),
  water_reading          numeric(12, 3) CHECK (water_reading IS NULL OR water_reading >= 0),
  equipment_rows         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(equipment_rows) = 'array'),
  note                   text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  created_by_party_id    text NOT NULL REFERENCES control.parties (id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  -- 出租方送出，視為出租方確認
  submitted_at           timestamptz,
  submitted_by_party_id  text REFERENCES control.parties (id),
  -- 全部承租人確認的時間
  confirmed_at           timestamptz,
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  -- 同一個案件同一個種類只有一筆（含 org_id）
  UNIQUE (org_id, case_id, kind),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK ((state = 'draft') = (submitted_at IS NULL)),
  CHECK ((submitted_at IS NULL) = (submitted_by_party_id IS NULL)),
  CHECK ((state = 'confirmed') = (confirmed_at IS NOT NULL))
);

CREATE INDEX inspection_records_by_case ON org.inspection_records (org_id, case_id);
-- 7 天未確認的提醒（MIL-136）掃這個索引
CREATE INDEX inspection_records_pending ON org.inspection_records (org_id, submitted_at) WHERE state = 'pending_lessee_confirmation';

-- 2. org.inspection_supplements：補充紀錄 --------------------------------------------------------
-- 只增不改。author_side 是作者站在哪一方：lessor_side 是出租方（含代管業者），lessee_side 是承租人。
-- stance：note 是補充說明，disagree 是承租人不同意點交內容（不另設拒絕狀態，ADR-0051 決議 3）。
CREATE TABLE org.inspection_supplements (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  case_id          text NOT NULL,
  record_id        text NOT NULL,
  author_party_id  text NOT NULL REFERENCES control.parties (id),
  author_side      text NOT NULL CHECK (author_side IN ('lessor_side', 'lessee_side')),
  stance           text NOT NULL DEFAULT 'note' CHECK (stance IN ('note', 'disagree')),
  body             text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 2000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, record_id, id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 不同意只有承租人能表示
  CHECK (stance = 'note' OR author_side = 'lessee_side')
);

CREATE INDEX inspection_supplements_by_record ON org.inspection_supplements (org_id, record_id, id);

-- 3. org.inspection_photos：照片 ---------------------------------------------------------------
-- supplement_id 是 NULL：照片屬於紀錄本身，只能在草稿增刪。
-- supplement_id 有值：照片屬於補充紀錄，在補充紀錄的同一個交易新增，不得修改與刪除。
-- object_key 一律含 org_id。row_no 指這張照片對應哪一列設備（選填）。
CREATE TABLE org.inspection_photos (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  case_id          text NOT NULL,
  record_id        text NOT NULL,
  supplement_id    text,
  row_no           integer CHECK (row_no IS NULL OR row_no >= 0),
  caption          text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 200),
  object_key       text NOT NULL,
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type     text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  byte_size        integer NOT NULL CHECK (byte_size > 0),
  file_name        text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 200),
  uploaded_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, object_key),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id),
  -- 補充紀錄必須是同一份紀錄的補充紀錄
  FOREIGN KEY (org_id, record_id, supplement_id) REFERENCES org.inspection_supplements (org_id, record_id, id),
  CHECK (starts_with(object_key, 'org/' || org_id || '/inspection/'))
);

CREATE INDEX inspection_photos_by_record ON org.inspection_photos (org_id, record_id, id);

-- 4. org.inspection_confirmations：承租人確認 ----------------------------------------------------
-- 每位承租人（lessee 與 co_lessee）一列。全部確認才把紀錄標為已確認。平台不代為確認：
-- 這張表只有 withCaseMemberTx 的固定 repository 方法寫入，觸發器再檢查寫入者是案件目前有效的承租人。
CREATE TABLE org.inspection_confirmations (
  id            text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id        text NOT NULL REFERENCES control.orgs (id),
  case_id       text NOT NULL,
  record_id     text NOT NULL,
  party_id      text NOT NULL REFERENCES control.parties (id),
  relation      text NOT NULL CHECK (relation IN ('lessee', 'co_lessee')),
  confirmed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, record_id, party_id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.inspection_records (org_id, case_id, id)
);

-- 5. 觸發器 ------------------------------------------------------------------------------------
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。
-- 讀父列用 FOR SHARE：送出與子列寫入同時發生時，後到的交易等前一個提交，再重新檢查狀態。

-- 5.1 點交紀錄 -----------------------------------------------------------------------------------
CREATE FUNCTION org.inspection_records_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.kind, NEW.created_by_party_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.kind, OLD.created_by_party_id, OLD.created_at) THEN
    RAISE EXCEPTION '點交紀錄的案件、種類與建立者寫入後不得修改';
  END IF;

  IF OLD.state = 'draft' THEN
    -- 草稿可以改內容。狀態只能留在草稿，或送出。不得直接標為已確認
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

  IF OLD.state = 'confirmed' THEN
    IF (NEW.state, NEW.confirmed_at) IS DISTINCT FROM (OLD.state, OLD.confirmed_at) THEN
      RAISE EXCEPTION '已確認的點交紀錄不得修改';
    END IF;
    RETURN NEW;
  END IF;

  -- 待承租人確認：只能留在原狀態，或在全部承租人確認後標為已確認
  IF NEW.state = 'draft' THEN
    RAISE EXCEPTION '已送出的點交紀錄不得退回草稿';
  END IF;
  IF NEW.state = 'confirmed' THEN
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
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION org.inspection_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：點交紀錄與承租人確認、補充紀錄不得刪除', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER inspection_records_before_update BEFORE UPDATE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_records_before_update();
CREATE TRIGGER inspection_records_no_delete BEFORE DELETE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_forbid_delete();
CREATE TRIGGER inspection_records_no_truncate BEFORE TRUNCATE ON org.inspection_records
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_forbid_delete();

-- 5.2 補充紀錄與承租人確認：只增不改，寫入時檢查父列狀態與寫入者 ------------------------------------
CREATE FUNCTION org.inspection_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：補充紀錄與承租人確認只增不改', TG_TABLE_NAME;
END
$$;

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

-- 5.3 照片 ---------------------------------------------------------------------------------------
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

CREATE FUNCTION org.inspection_photos_forbid_truncate() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '照片不得清空';
END
$$;

CREATE TRIGGER inspection_photos_guard BEFORE INSERT OR UPDATE OR DELETE ON org.inspection_photos
  FOR EACH ROW EXECUTE FUNCTION org.inspection_photos_guard();
CREATE TRIGGER inspection_photos_no_truncate BEFORE TRUNCATE ON org.inspection_photos
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_photos_forbid_truncate();

-- 6. 權限 --------------------------------------------------------------------------------------
REVOKE ALL ON org.inspection_records, org.inspection_photos, org.inspection_supplements, org.inspection_confirmations FROM PUBLIC;
-- 預設權限可能已給 app_rw 全部權限（0050 同樣明確收回），所以先收回再授予
REVOKE TRUNCATE ON org.inspection_records, org.inspection_photos FROM app_rw;
-- 紀錄與照片保留 UPDATE、DELETE 權限，與 0075 的配置相同：別的組織的列 RLS 讓它改不到、刪不到，
-- 自己組織的列由觸發器擋下
GRANT SELECT, INSERT, UPDATE, DELETE ON org.inspection_records, org.inspection_photos TO app_rw;
REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_supplements, org.inspection_confirmations FROM app_rw;
GRANT SELECT, INSERT ON org.inspection_supplements, org.inspection_confirmations TO app_rw;

-- 7. RLS 與讀取政策 ------------------------------------------------------------------------------
-- 能讀的關係：lessor、lessee、co_lessee。轉租案件的 owner 不給。
-- 承租人（lessee、co_lessee）看不到草稿：紀錄看 state，照片看父列的 state。
-- 補充紀錄與承租人確認只在送出之後才會有列，所以三種關係都讀得到。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，承租人的寫入走 withCaseMemberTx（ADR-0016 決議 16）。
ALTER TABLE org.inspection_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_records FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_records
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_records FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (state <> 'draft' AND org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']));

ALTER TABLE org.inspection_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_photos FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']
             AND EXISTS (SELECT 1 FROM org.inspection_records r
                          WHERE r.org_id = inspection_photos.org_id AND r.id = inspection_photos.record_id AND r.state <> 'draft')));

ALTER TABLE org.inspection_supplements ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_supplements FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_supplements
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_supplements FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

ALTER TABLE org.inspection_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_confirmations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_confirmations FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);
