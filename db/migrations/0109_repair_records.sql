-- 修繕紀錄：報修到完成、照片、管理人員的內部備註（MIL-133 資料段，ADR-0051 決議 10，PRD P0-16）。
-- 由 runner 以 app_owner 執行。寫法照 0102：org_id、複合唯一鍵、複合外鍵、ENABLE 與 FORCE RLS、觸發器擋完成後的修改。
-- 這是安全相關的 migration：政策、觸發器與承租人跨組織寫入的路徑都在這裡。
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

-- 1. org.repair_records：修繕紀錄 -----------------------------------------------------------------
-- 欄位對照法規調研 repair-inspection-registry-law.md 1.5 的 14 項。除了報修內容與報修人，其餘欄位都是處理者的自述。
-- annex_row_no 是合約凍結的 equipmentAnnex 陣列的 0 起算索引，annex_row 是建立時快照的那一列（含修繕責任）。
-- cost 是整數新台幣元，得為 0。cost、payer 只在完成時出現。
CREATE TABLE org.repair_records (
  id                     text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                 text NOT NULL REFERENCES control.orgs (id),
  case_id                text NOT NULL,
  record_kind            text NOT NULL DEFAULT 'repair' CHECK (record_kind IN ('repair', 'forwarded_to_owner')),
  -- 轉知紀錄指向的修繕紀錄。選填
  related_record_id      text,
  -- 建立時從案件複製的租賃單位。未完成修繕數依它分組
  rental_unit_id         text,
  state                  text NOT NULL DEFAULT 'reported' CHECK (state IN ('reported', 'in_progress', 'completed', 'cancelled')),

  -- 報修
  reporter_party_id      text NOT NULL REFERENCES control.parties (id),
  -- lessee、co_lessee：報修人是案件目前有效的承租人。host：主辦組織代為登錄
  reporter_relation      text NOT NULL CHECK (reporter_relation IN ('lessee', 'co_lessee', 'host')),
  report_channel         text NOT NULL DEFAULT 'platform' CHECK (report_channel IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  reported_on            date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date),
  location               text NOT NULL DEFAULT '' CHECK (char_length(location) <= 100),
  description            text NOT NULL CHECK (btrim(description) <> '' AND char_length(description) <= 2000),
  annex_row_no           integer CHECK (annex_row_no IS NULL OR annex_row_no >= 0),
  annex_row              jsonb CHECK (annex_row IS NULL OR jsonb_typeof(annex_row) = 'object'),

  -- 處理過程（處理者自述）。完成前都能改
  liability_basis        text CHECK (liability_basis IS NULL OR liability_basis IN ('contract_term', 'annex_item', 'custom', 'tenant_attributable', 'other')),
  lessor_notified_on     date,
  lessor_notified_via    text CHECK (lessor_notified_via IS NULL OR lessor_notified_via IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  demand_on              date,
  demand_via             text CHECK (demand_via IS NULL OR demand_via IN ('platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other')),
  demand_deadline        date,
  lessor_responded_on    date,
  lessor_response        text NOT NULL DEFAULT '' CHECK (char_length(lessor_response) <= 1000),
  entry_notice_on        date,
  impact_scope           text NOT NULL DEFAULT '' CHECK (char_length(impact_scope) <= 200),
  impact_from            date,
  impact_to              date,
  lessee_terminated_on   date,
  handler_party_id       text REFERENCES control.parties (id),
  started_at             timestamptz,

  -- 完成。完成時必須有 cost、payer、completed_on
  completed_on           date,
  repaired_by            text NOT NULL DEFAULT '' CHECK (char_length(repaired_by) <= 100),
  cost                   integer CHECK (cost IS NULL OR cost >= 0),
  payer                  text CHECK (payer IS NULL OR payer IN ('lessor', 'owner', 'lessee', 'other')),
  advanced_by            text CHECK (advanced_by IS NULL OR advanced_by IN ('lessor', 'owner', 'lessee', 'other')),
  settlement_method      text CHECK (settlement_method IS NULL OR settlement_method IN ('reimbursement', 'rent_deduction', 'other')),
  settlement_on          date,
  completed_at           timestamptz,

  -- 取消
  cancel_reason          text NOT NULL DEFAULT '' CHECK (char_length(cancel_reason) <= 500),
  cancelled_at           timestamptz,

  created_by_party_id    text NOT NULL REFERENCES control.parties (id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz,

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

CREATE INDEX repair_records_by_case ON org.repair_records (org_id, case_id, id);
-- 未完成修繕數依租賃單位分組（屋主總覽）
CREATE INDEX repair_records_open_by_unit ON org.repair_records (rental_unit_id)
  WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress');

-- 2. org.repair_photos：照片 ---------------------------------------------------------------------
-- 只增不改。紀錄在 reported 或 in_progress 時才能新增。object_key 一律含 org_id。
CREATE TABLE org.repair_photos (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  record_id             text NOT NULL,
  caption               text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 200),
  object_key            text NOT NULL,
  sha256                text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type          text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  byte_size             integer NOT NULL CHECK (byte_size > 0),
  file_name             text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 200),
  uploaded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, object_key),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.repair_records (org_id, case_id, id),
  CHECK (starts_with(object_key, 'org/' || org_id || '/repair/'))
);

CREATE INDEX repair_photos_by_record ON org.repair_photos (org_id, record_id, id);

-- 3. org.repair_internal_notes：內部備註 ---------------------------------------------------------
-- 出租方與主辦組織的內部記事，例如廠商報價與聯絡過程。只增不改。承租人與共同承租人讀不到。
CREATE TABLE org.repair_internal_notes (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  case_id          text NOT NULL,
  record_id        text NOT NULL,
  author_party_id  text NOT NULL REFERENCES control.parties (id),
  body             text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 1000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id, record_id) REFERENCES org.repair_records (org_id, case_id, id)
);

CREATE INDEX repair_internal_notes_by_record ON org.repair_internal_notes (org_id, record_id, id);

-- 4. 觸發器 ------------------------------------------------------------------------------------
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。

-- 4.1 修繕紀錄：新增 -----------------------------------------------------------------------------
CREATE FUNCTION org.repair_records_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind        text;
  v_case_kind   text;
  v_unit        text;
BEGIN
  SELECT c.kind, c.case_kind, c.rental_unit_id INTO v_kind, v_case_kind, v_unit
    FROM org.cases c WHERE c.org_id = NEW.org_id AND c.id = NEW.case_id;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION '案件不存在';
  END IF;
  -- 委託管理案件沒有承租人，不適用
  IF v_kind <> 'lease' OR v_case_kind = 'management' THEN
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

-- 4.2 修繕紀錄：修改 -----------------------------------------------------------------------------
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

-- 紀錄至少保存 5 年，不得刪除
CREATE FUNCTION org.repair_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：修繕紀錄至少保存 5 年，不得刪除', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER repair_records_before_insert BEFORE INSERT ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_records_before_insert();
CREATE TRIGGER repair_records_before_update BEFORE UPDATE ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_records_before_update();
CREATE TRIGGER repair_records_no_delete BEFORE DELETE ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_forbid_delete();
CREATE TRIGGER repair_records_no_truncate BEFORE TRUNCATE ON org.repair_records
  FOR EACH STATEMENT EXECUTE FUNCTION org.repair_forbid_delete();

-- 4.3 照片：只在修繕紀錄（不是轉知紀錄）未完成時新增 ---------------------------------------------------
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

CREATE TRIGGER repair_photos_before_insert BEFORE INSERT ON org.repair_photos
  FOR EACH ROW EXECUTE FUNCTION org.repair_photos_before_insert();

-- 5. 權限 --------------------------------------------------------------------------------------
REVOKE ALL ON org.repair_records, org.repair_photos, org.repair_internal_notes FROM PUBLIC;
-- 預設權限可能已給 app_rw 全部權限（0050 同樣明確收回），所以先收回再授予
REVOKE TRUNCATE ON org.repair_records FROM app_rw;
-- 紀錄保留 DELETE 權限，與 0102 的配置相同：別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下
GRANT SELECT, INSERT, UPDATE, DELETE ON org.repair_records TO app_rw;
REVOKE UPDATE, DELETE, TRUNCATE ON org.repair_photos, org.repair_internal_notes FROM app_rw;
GRANT SELECT, INSERT ON org.repair_photos, org.repair_internal_notes TO app_rw;

-- 6. RLS 與讀取政策 ------------------------------------------------------------------------------
-- 紀錄與照片：lessor、lessee、co_lessee 讀得到。轉租案件的 owner 不給。
-- 內部備註：只有 lessor 讀得到。承租人與共同承租人讀不到。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，承租人的寫入走 withCaseMemberTx（ADR-0016 決議 16）。
ALTER TABLE org.repair_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_records FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.repair_records
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.repair_records FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

ALTER TABLE org.repair_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.repair_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.repair_photos FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

ALTER TABLE org.repair_internal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.repair_internal_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.repair_internal_notes
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.repair_internal_notes FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);
