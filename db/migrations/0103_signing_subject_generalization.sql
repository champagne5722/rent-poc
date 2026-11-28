-- 簽章紀錄與簽署失效紀錄支援合約以外的簽署標的（MIL-138 段一，ADR-0051 決議 1，MIL-131）。
-- 由 runner 以 app_owner 執行。
--
-- 為什麼改：點交證明是簽署標的。執業人員簽章寫簽章紀錄，簽署失效寫失效紀錄。
-- 這兩張表原本只能指向合約，所以要先改表，點交證明的寫入路徑才接得上（段二）。
--
-- 做法：兩張表各加三個欄位。
--   subject_type     標的種類。值沿用 SIGNING_SUBJECT_TYPES。既有的列補成 'contract'（欄位預設值）。
--   other_subject_id 合約以外的標的 ID。段一一律是空的。
--   subject_id       產生欄位，等於 COALESCE(contract_id, other_subject_id)。唯一鍵用它。
-- contract_id 保留，仍有複合外鍵 (org_id, contract_id) 指向 org.contracts。
-- 合約的列因此仍受外鍵保護：標的 ID 指向不存在的合約，或別的組織的合約，資料庫擋下。
--
-- 既有的列不被改動：
--   - subject_type 用常數預設值新增，不寫入既有的列。
--   - subject_id 是產生欄位，資料表重寫時由資料庫計算，不經過 UPDATE，不觸發 signature_records_guard。
--   - 沒有 UPDATE、沒有 NO FORCE ROW LEVEL SECURITY、沒有停用觸發器。
--   - 簽章內容、時間、雜湊的欄位一個都沒碰。
--
-- 保護強度沒有降低：
--   - 兩張表的 RLS 政策與 FORCE 不變。
--   - 唯一鍵 (org_id, contract_id, rule_id) 與外鍵不變，沒有刪除任何約束。
--   - 新的唯一鍵含 org_id。
--   - 簽章紀錄的守門觸發器多檢查兩個新欄位，檢查的欄位只增不減。
--   - contract_id 改成可為空，但形狀 CHECK 要求段一的每一列都是合約且 contract_id 不為空，效果與 NOT NULL 相同。
--
-- 段二（點交證明）要改的地方，各表各一處：
--   1. 替換形狀 CHECK（signature_records_subject_shape、signing_lapses_subject_shape），放行 handover_certificate。
--   2. 點交證明的表建好後，為 other_subject_id 加複合外鍵 (org_id, other_subject_id)。
--      段二的形狀 CHECK 只放行合約與點交證明，other_subject_id 因此只放點交證明的 ID，外鍵成立。
--      標的種類的 CHECK 清單已含四種，不用改。
--   之後加第三種標的（結算單、退還證明）時，另加自己的欄位與外鍵，再擴充形狀 CHECK。
-- 段一的形狀 CHECK 只放行合約，所以段二接上之前，合約以外的列寫不進來，也不會留下沒有外鍵保護的 ID。

-- 1. org.signature_records ------------------------------------------------------------
ALTER TABLE org.signature_records
  ADD COLUMN subject_type text NOT NULL DEFAULT 'contract'
    CONSTRAINT signature_records_subject_type_check
    CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate')),
  ADD COLUMN other_subject_id text
    CONSTRAINT signature_records_other_subject_id_check
    CHECK (other_subject_id IS NULL OR other_subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ALTER COLUMN contract_id DROP NOT NULL;

ALTER TABLE org.signature_records
  ADD COLUMN subject_id text GENERATED ALWAYS AS (COALESCE(contract_id, other_subject_id)) STORED NOT NULL;

-- 形狀：段一只放行合約。合約的列必須有 contract_id，不得有 other_subject_id。
ALTER TABLE org.signature_records
  ADD CONSTRAINT signature_records_subject_shape
  CHECK (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL);

-- 同一個標的內，一個席位（rule_id）一列。含 org_id。舊的 (org_id, contract_id, rule_id) 唯一鍵保留不動。
ALTER TABLE org.signature_records
  ADD CONSTRAINT signature_records_subject_rule_key UNIQUE (org_id, subject_type, subject_id, rule_id);

-- 寫入後不得修改：守門多檢查兩個新欄位（subject_id 由兩個欄位產生，不用另外比對）。
-- 例外只有 snapshot_at_sign 從 NULL 補成一次值。刪除一律擋下。
CREATE OR REPLACE FUNCTION org.signature_records_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '簽章紀錄不得刪除';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.org_id IS DISTINCT FROM NEW.org_id
     OR OLD.subject_type IS DISTINCT FROM NEW.subject_type
     OR OLD.contract_id IS DISTINCT FROM NEW.contract_id
     OR OLD.other_subject_id IS DISTINCT FROM NEW.other_subject_id
     OR OLD.signer_id IS DISTINCT FROM NEW.signer_id
     OR OLD.rule_id IS DISTINCT FROM NEW.rule_id
     OR OLD.statute_ref IS DISTINCT FROM NEW.statute_ref
     OR OLD.rule_version IS DISTINCT FROM NEW.rule_version
     OR OLD.practitioner_id IS DISTINCT FROM NEW.practitioner_id
     OR OLD.employment_id IS DISTINCT FROM NEW.employment_id
     OR OLD.entity_id IS DISTINCT FROM NEW.entity_id
     OR OLD.license_kind IS DISTINCT FROM NEW.license_kind
     OR OLD.concurrent_roles IS DISTINCT FROM NEW.concurrent_roles
     OR OLD.snapshot_at_send IS DISTINCT FROM NEW.snapshot_at_send
     OR OLD.created_at IS DISTINCT FROM NEW.created_at
     OR (OLD.snapshot_at_sign IS NOT NULL AND OLD.snapshot_at_sign IS DISTINCT FROM NEW.snapshot_at_sign)
  THEN
    RAISE EXCEPTION '簽章紀錄寫入後不得修改';
  END IF;
  RETURN NEW;
END;
$$;

-- 2. org.signing_lapses ----------------------------------------------------------------
ALTER TABLE org.signing_lapses
  ADD COLUMN subject_type text NOT NULL DEFAULT 'contract'
    CONSTRAINT signing_lapses_subject_type_check
    CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate')),
  ADD COLUMN other_subject_id text
    CONSTRAINT signing_lapses_other_subject_id_check
    CHECK (other_subject_id IS NULL OR other_subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ALTER COLUMN contract_id DROP NOT NULL;

ALTER TABLE org.signing_lapses
  ADD COLUMN subject_id text GENERATED ALWAYS AS (COALESCE(contract_id, other_subject_id)) STORED NOT NULL;

ALTER TABLE org.signing_lapses
  ADD CONSTRAINT signing_lapses_subject_shape
  CHECK (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL);

ALTER TABLE org.signing_lapses
  ADD CONSTRAINT signing_lapses_subject_rule_key UNIQUE (org_id, subject_type, subject_id, rule_id);
