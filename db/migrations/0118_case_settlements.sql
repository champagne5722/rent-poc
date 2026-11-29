-- 系統外結算紀錄（MIL-243 資料段）。由 runner 以 app_owner 執行。編號 0118：0116、0117 是別的票的。
-- 這是安全相關的 migration：新增 org 表與 RLS，並有證明檔的 key 與雜湊。主控會讀全文。
--
-- 背景：案件走到結算中（settling）之後沒有出口。系統不做金流，業者在系統外結算與返還押金，
-- 回到系統記一筆「系統外結算紀錄」，案件就結案。這是結算節點的第一種完成方式，之後金流用同一張表加一個 method 值。
--
-- 這一段做什麼：
--   1. org.case_settlements：一個案件一筆。欄位有結算日、備註、方式（method）、證明檔（選填）、記錄人。
--   2. BEFORE INSERT 觸發器守門。資料庫不信任呼叫端：
--        - 案件必須是租賃案件（租賃、包租、轉租），而且正在結算中。委託管理案件沒有結算。
--        - 結算日不得晚於台北日期的今天。
--        - 記錄人必須是目前請求的使用者（app.party_id）。
--        - 包租案件底下有未結束的轉租案件時，不能記錄。
--   3. 只增不改：UPDATE、DELETE、TRUNCATE 都由觸發器與權限擋下。
--
-- 不洩漏：
--   1. 只有 org_isolation，沒有 member_read。屋主、承租人、共同承租人與其他案件成員對這張表是零列，
--      只有主辦組織讀得到。別的組織讀不到，回應與案件不存在相同（route 層用 authorize()）。
--   2. 這個 migration 不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。
--   3. 備註只存在這張表。稽核事件與案件事件的 payload 不放備註。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. org.case_settlements ----------------------------------------------------------------------
-- method：現在只有 external（系統外結算）。之後金流接同一個節點時，這個 CHECK 加一個值，不另開第二張表。
-- settled_on：業者說的結算日，台北日期。
-- evidence_*：證明檔（選填），四欄同有同無。檔案本體在 FileStore，key 必須以 org/<org_id>/settlement/ 開頭。
CREATE TABLE org.case_settlements (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  method                text NOT NULL CHECK (method IN ('external')),
  settled_on            date NOT NULL,
  note                  text NOT NULL CHECK (btrim(note) <> '' AND char_length(note) <= 500),
  evidence_key          text,
  evidence_sha256       text CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_name         text CHECK (evidence_name IS NULL OR (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200)),
  evidence_content_type text CHECK (evidence_content_type IS NULL OR evidence_content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  recorded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 一個案件只有一筆。org_id 在唯一鍵內（陷阱 6）
  UNIQUE (org_id, case_id),
  -- 外鍵含 org_id（陷阱 5）：紀錄只能掛在同一個組織的案件上
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK ((evidence_key IS NULL) = (evidence_sha256 IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_name IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_content_type IS NULL)),
  CHECK (evidence_key IS NULL OR starts_with(evidence_key, 'org/' || org_id || '/settlement/'))
);

-- 2. 觸發器 -------------------------------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件看不到，
-- 查不到就一律拒絕。訊息不放 ID、備註與檔名。
CREATE FUNCTION org.case_settlements_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind  text;
  v_case_kind text;
  v_state text;
BEGIN
  SELECT k.kind, k.case_kind, k.state
    INTO v_kind, v_case_kind, v_state
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_kind IS DISTINCT FROM 'lease' THEN
    RAISE EXCEPTION '只有租賃、包租與轉租案件能記系統外結算紀錄';
  END IF;
  IF v_state IS DISTINCT FROM 'settling' THEN
    RAISE EXCEPTION '案件必須在結算中，才能記系統外結算紀錄';
  END IF;

  -- 結算日不得晚於台北日期的今天
  IF NEW.settled_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '結算日不得晚於今天';
  END IF;

  -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;

  -- 包租案件結案後，業者失去物件的可見性，底下的轉租案件會壞掉。底下還有未結束的轉租案件時不能記錄
  IF v_case_kind = 'master_lease' AND EXISTS (
       SELECT 1 FROM org.cases s
        WHERE s.org_id = NEW.org_id AND s.linked_master_lease_case_id = NEW.case_id
          AND s.state NOT IN ('closed', 'aborted')) THEN
    RAISE EXCEPTION '包租案件底下還有未結束的轉租案件，不能記系統外結算紀錄';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION org.case_settlements_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：系統外結算紀錄只增不改', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER case_settlements_before_insert BEFORE INSERT ON org.case_settlements
  FOR EACH ROW EXECUTE FUNCTION org.case_settlements_before_insert();
CREATE TRIGGER case_settlements_immutable BEFORE UPDATE OR DELETE ON org.case_settlements
  FOR EACH ROW EXECUTE FUNCTION org.case_settlements_forbid_change();
CREATE TRIGGER case_settlements_no_truncate BEFORE TRUNCATE ON org.case_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_settlements_forbid_change();

-- 3. 權限 ---------------------------------------------------------------------------------------
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.case_settlements FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.case_settlements FROM app_rw;
GRANT SELECT, INSERT ON org.case_settlements TO app_rw;

-- 4. RLS ----------------------------------------------------------------------------------------
-- 只有 org_isolation。不開 member_read：屋主、承租人與其他成員的讀取一律是零列（滲透測試登記為沒有成員讀取）。
ALTER TABLE org.case_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_settlements FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.case_settlements
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
