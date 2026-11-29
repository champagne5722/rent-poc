-- 點交證明在系統外完成的紀錄（MIL-254 資料段）。由 runner 以 app_owner 執行。編號 0124：0123 是別的票的。
-- 這是安全相關的 migration：新增 org 表、RLS、成員讀取政策，並在既有的 org.inspection_certificates 上加兩個守門觸發器。
-- 主控會讀全文。
--
-- 背景：租賃代管、包租與轉租案件的退租點交確認後，要等點交證明簽完，案件才進結算中。
-- 承租人確認了點交卻拒簽證明，或一直不簽時，案件卡在退租中，沒有出口。
-- 條例第 32 條第 1 項第 4 款要求專任管理人員在證明上簽章，沒有要求承租人簽名。承租人拒簽時的處理沒有明文。
-- 平台只記錄業者說的事實：業者在系統外完成了證明，回到系統記一筆，案件進入結算中。平台不判斷證明的效力。
--
-- 這一段做什麼：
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
-- 這個 migration 不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. org.inspection_external_completions ------------------------------------------------------
-- completed_on：業者說的完成日期，台北日期。
-- scan_*：掃描檔（選填），四欄同有同無。檔案本體在 FileStore，key 必須以 org/<org_id>/inspection-completion/ 開頭。
CREATE TABLE org.inspection_external_completions (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  inspection_id         text NOT NULL,
  completed_on          date NOT NULL,
  note                  text NOT NULL CHECK (btrim(note) <> '' AND char_length(note) <= 200),
  scan_key              text,
  scan_sha256           text CHECK (scan_sha256 ~ '^[0-9a-f]{64}$'),
  scan_name             text CHECK (scan_name IS NULL OR (btrim(scan_name) <> '' AND char_length(scan_name) <= 200)),
  scan_content_type     text CHECK (scan_content_type IS NULL OR scan_content_type = 'application/pdf'),
  recorded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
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

CREATE INDEX inspection_external_completions_by_case ON org.inspection_external_completions (org_id, case_id);

-- 2. 觸發器 -------------------------------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件看不到，
-- 查不到就一律拒絕。訊息不放 ID、備註與檔名。
CREATE FUNCTION org.inspection_external_completions_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind          text;
  v_case_kind     text;
  v_business_type text;
  v_state         text;
  v_record_kind   text;
  v_record_state  text;
BEGIN
  SELECT k.kind, k.case_kind, k.business_type, k.state
    INTO v_kind, v_case_kind, v_business_type, v_state
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  -- 租賃自管案件由雙方確認，沒有點交證明。委託管理案件沒有承租人
  IF v_kind IS DISTINCT FROM 'lease'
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

CREATE FUNCTION org.inspection_external_completions_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：點交證明在系統外完成的紀錄只增不改', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER inspection_external_completions_before_insert BEFORE INSERT ON org.inspection_external_completions
  FOR EACH ROW EXECUTE FUNCTION org.inspection_external_completions_before_insert();
CREATE TRIGGER inspection_external_completions_immutable BEFORE UPDATE OR DELETE ON org.inspection_external_completions
  FOR EACH ROW EXECUTE FUNCTION org.inspection_external_completions_forbid_change();
CREATE TRIGGER inspection_external_completions_no_truncate BEFORE TRUNCATE ON org.inspection_external_completions
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_external_completions_forbid_change();

-- 3. 記錄之後，這筆點交紀錄不能再產出點交證明或把證明送簽 --------------------------------------------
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

CREATE TRIGGER inspection_certificates_block_insert_after_external BEFORE INSERT ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_block_after_external_completion();
CREATE TRIGGER inspection_certificates_block_send_after_external BEFORE UPDATE ON org.inspection_certificates
  FOR EACH ROW WHEN (NEW.state = 'signing' AND OLD.state IS DISTINCT FROM 'signing')
  EXECUTE FUNCTION org.inspection_certificates_block_after_external_completion();

-- 4. 權限 ---------------------------------------------------------------------------------------
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.inspection_external_completions FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.inspection_external_completions FROM app_rw;
GRANT SELECT, INSERT ON org.inspection_external_completions TO app_rw;

-- 5. RLS ----------------------------------------------------------------------------------------
-- org_isolation：主辦組織。member_read：出租人、承租人與共同承租人只能讀（SELECT），寫入一律經 org_isolation。
-- 轉租案件的所有權人（owner）與別的關係讀不到。
ALTER TABLE org.inspection_external_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_external_completions FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_external_completions
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_external_completions FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);
