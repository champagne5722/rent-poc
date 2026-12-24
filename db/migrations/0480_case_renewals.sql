-- 屋主自租的續約：新案件記下續約自哪一件案件（#1473，規格 #1471）
--
-- org.case_renewals：一列代表「case_id 是續約案件，續約自 source_case_id」。
-- 這是案件之間的「接續」關係，不是前提（org.case_links）。不放進 case_links 的原因：
--   1. case_links 的每一列都被當成前提：registry.case_prerequisites 回它的生效與否，來源案件沒生效時後面的案件會被擋住。
--      接續關係不參與這個判斷，來源案件結束後，續約案件照常進行。
--      前提關係的定義在 ADR-0112 決議 3；續約是接續、不是前提，依據是規格 #1471 與 #1428。
--   2. 前提案件可以屬於別的組織，所以 case_links 沒有指向前提案件的外鍵。續約限同一個組織，外鍵含 org_id，由資料庫保證。
-- 限制：
--   - 兩邊都必須是租賃自管案件（case_kind = 'lease'、business_type = 'self_managed'）。
--   - 同一個組織（外鍵含 org_id）、不得指向自己、一件案件最多續約自一件案件。
--   - 同一件來源案件同時最多一件進行中的續約案件（狀態不是已放棄，也不是已結案）；續約案件放棄或結案之後得再續約。
--     這一條是最後一道防線：觸發器自己先鎖住來源案件那一列（FOR NO KEY UPDATE）再檢查，並行的寫入會排隊。
--     應用程式也在寫入前鎖住同一列，讓被擋下時能回原因碼，不必等資料庫的錯誤。
--   - 寫入後不得修改。
-- 讀取：主辦組織（org_isolation），與續約案件或來源案件的現任出租人（member_read）。承租人與別的組織讀不到。
-- org.case_events 的 type 多兩種：renewal_started（來源案件：已建立續約）、renewed_from（續約案件：續約自上一件案件）。
-- payload 只放案件編號，不放姓名、地址、租金。

ALTER TABLE org.case_events DROP CONSTRAINT case_events_type_check;
ALTER TABLE org.case_events ADD CONSTRAINT case_events_type_check CHECK (type IN (
    'created', 'succeeded', 'migrated', 'input_rejected',
    'contract_sent', 'contract_completed', 'contract_declined', 'contract_voided',
    'aborted', 'move_out_started', 'move_out_cancelled', 'move_out_inspection_completed',
    'advanced_after_notice', 'closed', 'paper_contract_registered', 'terminated', 'expired',
    'handed_over', 'member_added', 'contract_attached', 'member_replaced', 'member_ended',
    'document_sent', 'document_completed', 'document_declined', 'document_voided', 'document_attached',
    'lessor_notified', 'assignee_changed', 'sublease_consent_delivery',
    'renewal_started', 'renewed_from'));

CREATE TABLE org.case_renewals (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  source_case_id text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, source_case_id) REFERENCES org.cases (org_id, id),
  CONSTRAINT case_renewals_not_self CHECK (source_case_id <> case_id)
);
ALTER TABLE org.case_renewals ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_renewals FORCE ROW LEVEL SECURITY;

CREATE INDEX case_renewals_by_source ON org.case_renewals (org_id, source_case_id);

CREATE POLICY org_isolation ON org.case_renewals
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 現任出租人讀得到自己的案件連到哪一件案件。承租人與路人讀不到
CREATE POLICY member_read ON org.case_renewals FOR SELECT
  USING ((org.case_relations_of_current_party(case_id) || org.case_relations_of_current_party(source_case_id)) && ARRAY['lessor']);

-- 編號由資料庫補（定義者）。排在檢查之前：觸發器依名稱順序執行
CREATE TRIGGER case_renewals_fill_id BEFORE INSERT ON org.case_renewals
  FOR EACH ROW EXECUTE FUNCTION registry.fill_case_row_id();

-- 兩邊的種類，與「一件來源案件同時最多一件進行中的續約案件」。以呼叫者的身分執行
CREATE FUNCTION org.case_renewals_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '續約關係寫入後不得修改' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM org.cases k
       WHERE k.org_id = NEW.org_id AND k.id IN (NEW.case_id, NEW.source_case_id)
         AND k.case_kind = 'lease' AND k.business_type = 'self_managed') <> 2 THEN
    RAISE EXCEPTION '續約只限租賃自管案件接續租賃自管案件' USING ERRCODE = '23514', CONSTRAINT = 'case_renewals_kind_matches_case';
  END IF;
  -- 鎖住來源案件（和應用程式的 lockRenewalSource 同一個強度）。READ COMMITTED 下兩個沒有先上鎖的交易同時寫入，
  -- 下面的 EXISTS 兩邊都看不到對方；先鎖，第二個交易等第一個結束，才看得到第一個寫的列
  PERFORM 1 FROM org.cases s WHERE s.org_id = NEW.org_id AND s.id = NEW.source_case_id FOR NO KEY UPDATE;
  IF EXISTS (
       SELECT 1 FROM org.case_renewals r JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
        WHERE r.org_id = NEW.org_id AND r.source_case_id = NEW.source_case_id AND n.state NOT IN ('aborted', 'closed')) THEN
    RAISE EXCEPTION '這件案件已有進行中的續約案件' USING ERRCODE = '23505', CONSTRAINT = 'case_renewals_one_open_per_source';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_renewals_guard() FROM PUBLIC;

CREATE TRIGGER case_renewals_guard BEFORE INSERT OR UPDATE ON org.case_renewals
  FOR EACH ROW EXECUTE FUNCTION org.case_renewals_guard();
