-- 點交證明（MIL-138 段二，ADR-0051 決議 1、2、4，PRD P0-12、P0-17）。由 runner 以 app_owner 執行。
-- 這是安全相關的 migration：新的簽署標的，並改簽章紀錄與失效紀錄的形狀 CHECK。
--
-- 點交證明是獨立的簽署標的，不放進合約表。一筆點交紀錄可以有多筆證明列：每次產出一列新的證明，
-- 撤回、拒簽或作廢之後重新產出要新的一列（一個簽署標的永遠只有一個簽署任務，0006）。
-- 同一筆點交紀錄同時只有一列「有效」的證明（沒有失效的那一列），由部分唯一索引保證。
--
-- 內容是點交紀錄產出當下的快照（content），產出之後不隨紀錄改變，由觸發器擋修改。content_sha256 是快照的
-- 正規化 JSON 的 SHA-256，讀取時由程式重算核對。
-- 「點交紀錄已有簽完的證明」不在點交紀錄上加欄位：0102 的觸發器凍結已確認的紀錄。這個事實由本表推導
-- （同一筆紀錄有一列 state = 'completed'）。
--
-- 這支 migration 做五件事：
--   1. 建 org.inspection_certificates，加觸發器、政策、權限。
--   2. 替換 org.signature_records 的形狀 CHECK，放行 handover_certificate。
--   3. 替換 org.signing_lapses 的形狀 CHECK，放行 handover_certificate。
--   4. 為兩張表的 other_subject_id 加複合外鍵 (org_id, other_subject_id) 指向本表。
--   5. 沒有 UPDATE，沒有 NO FORCE ROW LEVEL SECURITY，沒有停用觸發器，沒有刪除任何既有約束的保護。
--
-- 合約的列的保護沒有降低（0103 的承諾）：
--   - 新的形狀 CHECK 的合約分支與舊的完全相同（標的種類是合約、contract_id 不為空、other_subject_id 為空）。
--   - 先加新的 CHECK，再刪舊的，最後改名，沒有任何時點只靠一條較弱的約束。
--   - 新的 CHECK 對既有的列逐列驗證：既有的列都是合約，全部通過，不改動任何一列。
--   - 點交證明的分支要求 contract_id 為空，所以點交證明的列不能冒充合約，合約的列也不能指向點交證明。
--   - 複合外鍵 (org_id, contract_id) 沒有動。守門觸發器 signature_records_guard 沒有動（0103 已檢查兩個新欄位）。
--   - 外鍵含 org_id：別的組織的點交證明 ID 寫不進來。

-- 1. org.inspection_certificates：點交證明 -------------------------------------------------------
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

CREATE INDEX inspection_certificates_by_record ON org.inspection_certificates (org_id, inspection_id, created_at);
CREATE INDEX inspection_certificates_by_case ON org.inspection_certificates (org_id, case_id);
-- 同一筆點交紀錄同時只有一列有效的證明。失效之後才能重新產出
CREATE UNIQUE INDEX inspection_certificates_one_live ON org.inspection_certificates (org_id, inspection_id) WHERE state <> 'lapsed';

-- 2. 觸發器 --------------------------------------------------------------------------------------
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時 RLS 生效。

-- 2.1 插入：初始狀態，來源紀錄必須已完成確認，種類相同，案件相同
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

-- 2.2 更新：識別欄位與內容快照寫入後不得修改，狀態只往前走，送簽時凍結的欄位不得再改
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

CREATE FUNCTION org.inspection_certificates_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '點交證明不得刪除或清空';
END
$$;

CREATE TRIGGER inspection_certificates_before_insert BEFORE INSERT ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_before_insert();
CREATE TRIGGER inspection_certificates_before_update BEFORE UPDATE ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_before_update();
CREATE TRIGGER inspection_certificates_no_delete BEFORE DELETE ON org.inspection_certificates
  FOR EACH ROW EXECUTE FUNCTION org.inspection_certificates_forbid_delete();
CREATE TRIGGER inspection_certificates_no_truncate BEFORE TRUNCATE ON org.inspection_certificates
  FOR EACH STATEMENT EXECUTE FUNCTION org.inspection_certificates_forbid_delete();

-- 3. 權限 ----------------------------------------------------------------------------------------
REVOKE ALL ON org.inspection_certificates FROM PUBLIC;
-- 預設權限可能已給 app_rw 全部權限（0050 同樣明確收回），所以先收回再授予。
-- 保留 UPDATE、DELETE 權限，與 0102 的點交紀錄相同：別的組織的列 RLS 讓它改不到、刪不到，
-- 自己組織的列由觸發器擋下（內容快照不得改，狀態只往前走，證明不得刪除）。TRUNCATE 收回。
REVOKE TRUNCATE ON org.inspection_certificates FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.inspection_certificates TO app_rw;

-- 4. RLS 與讀取政策 ------------------------------------------------------------------------------
-- 能讀的關係：lessor、lessee、co_lessee。轉租案件的 owner 讀不到。
-- 承租人與共同承租人只讀得到已送出的證明（sent_at 有值），看不到出租方還沒送簽的與送簽前作廢的。
-- 成員政策只開 SELECT。寫入一律經 org_isolation，在主辦組織的脈絡內進行。
ALTER TABLE org.inspection_certificates ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.inspection_certificates FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.inspection_certificates
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
CREATE POLICY member_read ON org.inspection_certificates FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']
         OR (sent_at IS NOT NULL AND org.case_relations_of_current_party(case_id) && ARRAY['lessee', 'co_lessee']));

-- 5. 簽章紀錄：放行點交證明 ------------------------------------------------------------------------
-- 先加新的形狀 CHECK，再刪舊的，最後改名。新舊並存的期間兩條都生效，沒有只靠較弱約束的時點。
ALTER TABLE org.signature_records
  ADD CONSTRAINT signature_records_subject_shape_v2
  CHECK (
    (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL)
    OR (subject_type = 'handover_certificate' AND contract_id IS NULL AND other_subject_id IS NOT NULL)
  );
ALTER TABLE org.signature_records DROP CONSTRAINT signature_records_subject_shape;
ALTER TABLE org.signature_records RENAME CONSTRAINT signature_records_subject_shape_v2 TO signature_records_subject_shape;

-- 點交證明的 ID 必須是同一個組織的點交證明。other_subject_id 為空時（合約的列）外鍵不檢查
ALTER TABLE org.signature_records
  ADD CONSTRAINT signature_records_other_subject_fkey
  FOREIGN KEY (org_id, other_subject_id) REFERENCES org.inspection_certificates (org_id, id);

-- 6. 簽署失效紀錄：放行點交證明 --------------------------------------------------------------------
ALTER TABLE org.signing_lapses
  ADD CONSTRAINT signing_lapses_subject_shape_v2
  CHECK (
    (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL)
    OR (subject_type = 'handover_certificate' AND contract_id IS NULL AND other_subject_id IS NOT NULL)
  );
ALTER TABLE org.signing_lapses DROP CONSTRAINT signing_lapses_subject_shape;
ALTER TABLE org.signing_lapses RENAME CONSTRAINT signing_lapses_subject_shape_v2 TO signing_lapses_subject_shape;

ALTER TABLE org.signing_lapses
  ADD CONSTRAINT signing_lapses_other_subject_fkey
  FOREIGN KEY (org_id, other_subject_id) REFERENCES org.inspection_certificates (org_id, id);
