-- 案件的標的、前提關係、文件項目，與非合約的簽署文件（#855，ADR-0112、ADR-0111 決議 1）
--
-- - org.case_targets：案件涵蓋的資產。房子以租賃單位為標的。
-- - org.case_links：案件的前提關係。前提案件得屬於別的組織。
-- - org.case_documents：案件的文件項目。一個項目最多對到一個簽署標的。
-- - org.documents：不是合約的簽署文件：附件二（轉租同意確認書）與不動產說明書。
--
-- 文件項目的名稱、步驟、必要與否與狀態都不存：前三項在 src/lib/case-model/definitions，狀態由 src/lib/case-model 推導。

-- ============================================================================
-- 非合約的簽署文件

-- document_type：sublease_consent 附件二，property_disclosure 不動產說明書。
-- status 的意思和 src/lib/case-model 的 DocumentSubjectFacts.state 相同。
-- source_contract_id：附件二來自哪一份包租契約書。
-- field_values：附件二的填寫內容。說明書是上傳的檔案，沒有欄位。
-- file_*：上傳的說明書。檔案本體在 FileStore，四欄同有同無。
CREATE TABLE org.documents (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id             text NOT NULL REFERENCES control.orgs (id),
  case_id            text NOT NULL,
  document_type      text NOT NULL CHECK (document_type IN ('sublease_consent', 'property_disclosure')),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signing', 'completed', 'declined', 'voided')),
  source_contract_id text,
  field_values       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(field_values) = 'object'),
  file_key           text,
  file_sha256        text CHECK (file_sha256 IS NULL OR file_sha256 ~ '^[0-9a-f]{64}$'),
  file_name          text CHECK (file_name IS NULL OR (btrim(file_name) <> '' AND char_length(file_name) <= 200)),
  file_byte_size     integer CHECK (file_byte_size IS NULL OR file_byte_size > 0),
  derived_from       text,
  completed_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, source_contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, derived_from) REFERENCES org.documents (org_id, id),
  CONSTRAINT documents_file_complete CHECK (
    (file_key IS NULL) = (file_sha256 IS NULL) AND (file_key IS NULL) = (file_name IS NULL) AND (file_key IS NULL) = (file_byte_size IS NULL)),
  CONSTRAINT documents_file_prefix CHECK (file_key IS NULL OR starts_with(file_key, 'org/' || org_id || '/case-documents/')),
  CONSTRAINT documents_completed_at CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
ALTER TABLE org.documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.documents FORCE ROW LEVEL SECURITY;

CREATE INDEX documents_by_case ON org.documents (org_id, case_id, id DESC);

CREATE POLICY org_isolation ON org.documents
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 簽署人是出租人或承租人，所以這兩種關係讀得到。轉租案件的 owner 讀不到
CREATE POLICY member_read ON org.documents FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

-- 守門：送簽之後內容不得改寫，結束的狀態不得改回（ADR-0006 的原則也適用於合約以外的簽署文件）。
-- 狀態只能照 draft → signing → completed、declined、voided 走。任何角色都一樣。
CREATE FUNCTION org.documents_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION '已送簽的文件不得刪除' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.case_id IS DISTINCT FROM OLD.case_id
     OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '文件的編號、案件與種類建立後不得修改' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.field_values IS DISTINCT FROM OLD.field_values OR NEW.source_contract_id IS DISTINCT FROM OLD.source_contract_id
       OR NEW.file_key IS DISTINCT FROM OLD.file_key OR NEW.file_sha256 IS DISTINCT FROM OLD.file_sha256
       OR NEW.file_name IS DISTINCT FROM OLD.file_name OR NEW.file_byte_size IS DISTINCT FROM OLD.file_byte_size
       OR NEW.derived_from IS DISTINCT FROM OLD.derived_from) THEN
    RAISE EXCEPTION '已送簽的文件內容不得改寫' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status = 'signing')
       OR (OLD.status = 'signing' AND NEW.status IN ('completed', 'declined', 'voided'))) THEN
    RAISE EXCEPTION '文件的狀態不能從 % 改成 %', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.documents_guard() FROM PUBLIC;

CREATE TRIGGER documents_guard BEFORE UPDATE OR DELETE ON org.documents
  FOR EACH ROW EXECUTE FUNCTION org.documents_guard();

-- 文件的時間欄位（#856，ADR-0115 補充 4）：
--   created_at、updated_at：寫入當下的時間，5 分鐘規則。
--   completed_at：文件簽完的時間，來自簽署服務商（重送時可能比現在早很多），用服務商事件的界線：
--     不早於簽署任務、文件、案件三者建立時間中最晚的（再留 60 秒容差），不晚於資料庫時間 300 秒。
--     紙本的附件二沒有自己的簽署任務（跟著契約書走），下界取文件與案件建立時間中較晚的。
-- 種子的身分不受限，每個欄位記一筆 demo_seed.write，kind 是欄位名。
CREATE FUNCTION org.guard_document_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_task text;
  v_since timestamptz;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    PERFORM control.require_clock_w(NEW.created_at, 'org.documents.created_at');
  END IF;
  IF NEW.updated_at IS DISTINCT FROM CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.updated_at END THEN
    PERFORM control.require_clock_w(NEW.updated_at, 'org.documents.updated_at');
  END IF;
  IF NEW.completed_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.completed_at IS DISTINCT FROM OLD.completed_at) THEN
    SELECT t.id INTO v_task FROM org.sign_tasks t WHERE t.org_id = NEW.org_id AND t.subject_type <> 'contract' AND t.subject_id = NEW.id;
    v_since := org.sign_task_floor(NEW.org_id, v_task);
    IF v_since IS NULL THEN
      SELECT greatest(NEW.created_at, k.created_at) INTO v_since FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
    END IF;
    PERFORM control.require_provider_time(NEW.completed_at, coalesce(v_since, NEW.created_at), 'org.documents.completed_at');
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_document_time() FROM PUBLIC;

CREATE TRIGGER documents_time_guard BEFORE INSERT OR UPDATE OF created_at, updated_at, completed_at ON org.documents
  FOR EACH ROW EXECUTE FUNCTION org.guard_document_time();

-- ============================================================================
-- 文件項目

-- requirement_key：業務定義裡的項目，例如 lease.contract。只有建立過草稿或記錄過完成方式的項目有列。
-- subject_type、subject_id：簽署標的。共有人同意書與通知出租人沒有單一的標的，兩欄是空值，狀態由 consent_sign_requests
--   與 sublease_owner_notices 推導。
-- contract_id、document_id 由 subject 產生，只用來掛外鍵。草稿被刪除時，項目的列一起刪除，項目回到待準備。
CREATE TABLE org.case_documents (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  case_id           text NOT NULL,
  requirement_key   text NOT NULL CHECK (requirement_key ~ '^[a-z_]+\.[a-z_]+$'),
  completion_method text NOT NULL DEFAULT 'online' CHECK (completion_method IN ('online', 'paper', 'auto')),
  subject_type      text CHECK (subject_type IN ('contract', 'sublease_consent', 'property_disclosure')),
  subject_id        text,
  contract_id       text GENERATED ALWAYS AS (CASE WHEN subject_type = 'contract' THEN subject_id END) STORED,
  document_id       text GENERATED ALWAYS AS (CASE WHEN subject_type <> 'contract' THEN subject_id END) STORED,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, requirement_key),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, document_id) REFERENCES org.documents (org_id, id) ON DELETE CASCADE,
  CONSTRAINT case_documents_subject_complete CHECK ((subject_type IS NULL) = (subject_id IS NULL))
);
ALTER TABLE org.case_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_documents FORCE ROW LEVEL SECURITY;

-- 一件案件只有一個契約的項目
CREATE UNIQUE INDEX case_documents_one_contract ON org.case_documents (org_id, case_id) WHERE subject_type = 'contract';

-- 一個簽署標的只屬於一個項目
CREATE UNIQUE INDEX case_documents_subject ON org.case_documents (org_id, subject_type, subject_id) WHERE subject_id IS NOT NULL;

CREATE POLICY org_isolation ON org.case_documents
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 和 org.contracts 的成員讀取相同：owner 讀不到（P0-09 AC5）
CREATE POLICY member_read ON org.case_documents FOR SELECT
  USING (org.case_relations_of_current_party(case_id)
         && ARRAY['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary']);

-- 案件目前的合約。以呼叫者的身分讀，受 case_documents 的 RLS 限制：看不到的案件回空值。
CREATE FUNCTION org.case_contract_id(p_org_id text, p_case_id text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT d.subject_id FROM org.case_documents d
   WHERE d.org_id = p_org_id AND d.case_id = p_case_id AND d.subject_type = 'contract'
$$;
REVOKE ALL ON FUNCTION org.case_contract_id(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_contract_id(text, text) TO app_rw;

-- 守門（定義者，因為要讀 registry）：
--   a. 編號由資料庫補。呼叫端得不帶。
--   b. 委託管理與委託租賃的申請完成之後，案件的合約不得改，也不得清空（42501）。否則業者能另建一份合約、填上想要的委託範圍，
--      再把案件改指向它。讀鏡像 registry.request_cases，不受組織脈絡影響。
CREATE FUNCTION registry.guard_case_document() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.id := coalesce(NEW.id, registry.new_ulid());
    RETURN NEW;
  END IF;
  IF OLD.subject_type = 'contract'
     AND (TG_OP = 'DELETE' OR NEW.subject_id IS DISTINCT FROM OLD.subject_id OR NEW.case_id IS DISTINCT FROM OLD.case_id)
     AND EXISTS (
       SELECT 1 FROM registry.request_cases rc JOIN registry.mandate_requests r ON r.id = rc.request_id
        WHERE rc.case_id = OLD.case_id AND rc.org_id = OLD.org_id
          AND rc.case_kind IN ('management', 'letting_mandate') AND r.status = 'completed') THEN
    RAISE EXCEPTION '申請完成之後，案件的合約不得改' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_document() FROM PUBLIC;

CREATE TRIGGER case_documents_guard BEFORE INSERT OR UPDATE OR DELETE ON org.case_documents
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_document();

-- 案件的合約改了，委託管理案件涵蓋單位的鏡像跟著重建（registry.rebuild_case_units 只為有來源申請的委託管理案件寫列）
CREATE FUNCTION registry.sync_case_document() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.subject_type = 'contract' THEN
    PERFORM registry.rebuild_case_units(OLD.case_id);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.subject_type = 'contract' THEN
    PERFORM registry.rebuild_case_units(NEW.case_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_case_document() FROM PUBLIC;

CREATE TRIGGER case_documents_sync AFTER INSERT OR UPDATE OR DELETE ON org.case_documents
  FOR EACH ROW EXECUTE FUNCTION registry.sync_case_document();

-- ============================================================================
-- 前提關係

-- kind：managed_under 代管的租賃案件在委託管理案件之下，sublet_under 轉租案件在包租案件之下，
--   brokered_under 仲介成交的租賃案件在委託租賃案件之下。
-- prerequisite_case_id 沒有外鍵：仲介成交的前提案件屬於經紀業者的組織，單欄外鍵會穿透 RLS（ADR-0012 陷阱 5）。
--   前兩種由觸發器要求同一個組織。第三種只由 registry.link_brokering_case 寫入（0311）。
CREATE TABLE org.case_links (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('managed_under', 'sublet_under', 'brokered_under')),
  prerequisite_case_id text NOT NULL CHECK (prerequisite_case_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, kind),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) ON DELETE CASCADE,
  CHECK (prerequisite_case_id <> case_id)
);
ALTER TABLE org.case_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_links FORCE ROW LEVEL SECURITY;

CREATE INDEX case_links_by_prerequisite ON org.case_links (org_id, prerequisite_case_id);

CREATE POLICY org_isolation ON org.case_links
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 屋主是代管租賃案件的出租人，讀得到它連到哪一件委託管理案件。轉租案件的 owner 讀不到包租案件的編號
CREATE POLICY member_read ON org.case_links FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'mandator', 'mandatary']);

CREATE FUNCTION org.case_prerequisite_id(p_org_id text, p_case_id text, p_kind text) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT l.prerequisite_case_id FROM org.case_links l
   WHERE l.org_id = p_org_id AND l.case_id = p_case_id AND l.kind = p_kind
$$;
REVOKE ALL ON FUNCTION org.case_prerequisite_id(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_prerequisite_id(text, text, text) TO app_rw;

-- 編號由資料庫補（定義者）。排在檢查之前：觸發器依名稱順序執行
CREATE FUNCTION registry.fill_case_row_id() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  NEW.id := coalesce(NEW.id, registry.new_ulid());
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.fill_case_row_id() FROM PUBLIC;

CREATE TRIGGER case_links_fill_id BEFORE INSERT ON org.case_links
  FOR EACH ROW EXECUTE FUNCTION registry.fill_case_row_id();

-- 前提案件的種類與組織。以呼叫者的身分執行，所以別的組織的案件和不存在的案件得到相同的錯誤（23503）。
CREATE FUNCTION org.case_links_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id
          AND ((NEW.kind = 'managed_under' AND k.case_kind = 'lease' AND k.business_type = 'managed')
               OR (NEW.kind = 'sublet_under' AND k.case_kind = 'sublease')
               OR (NEW.kind = 'brokered_under' AND k.case_kind = 'lease'))) THEN
    RAISE EXCEPTION '這種案件沒有這種前提關係' USING ERRCODE = '23514', CONSTRAINT = 'case_links_kind_matches_case';
  END IF;
  IF NEW.kind = 'brokered_under' THEN
    IF current_user IN ('app_rw', 'demo_seeder') THEN
      RAISE EXCEPTION '仲介成交的前提關係只由平台帶入' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM org.cases p WHERE p.org_id = NEW.org_id AND p.id = NEW.prerequisite_case_id
          AND p.case_kind = CASE NEW.kind WHEN 'managed_under' THEN 'management' ELSE 'master_lease' END) THEN
    RAISE EXCEPTION '前提案件不存在' USING ERRCODE = '23503', CONSTRAINT = 'case_links_prerequisite_exists';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_links_guard() FROM PUBLIC;

CREATE TRIGGER case_links_guard BEFORE INSERT OR UPDATE ON org.case_links
  FOR EACH ROW EXECUTE FUNCTION org.case_links_guard();

-- ============================================================================
-- 標的

-- asset_type、asset_id：物件是 registry.anchors.id，由觸發器從租賃單位帶入。動產是 org.movables.id。
-- rental_unit_id：資產是物件時必填。
CREATE TABLE org.case_targets (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  asset_type     text NOT NULL DEFAULT 'property' CHECK (asset_type IN ('property', 'movable')),
  asset_id       text NOT NULL,
  rental_unit_id text REFERENCES registry.rental_units (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) ON DELETE CASCADE,
  CONSTRAINT case_targets_unit_only_property CHECK ((asset_type = 'property') = (rental_unit_id IS NOT NULL))
);
ALTER TABLE org.case_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_targets FORCE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX case_targets_unit ON org.case_targets (org_id, case_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;
CREATE UNIQUE INDEX case_targets_movable ON org.case_targets (org_id, case_id, asset_id) WHERE asset_type = 'movable';
CREATE INDEX case_targets_by_unit ON org.case_targets (org_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;

CREATE POLICY org_isolation ON org.case_targets
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.case_targets FOR SELECT
  USING (org.case_relations_of_current_party(case_id)
         && ARRAY['lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'owner', 'practitioner', 'broker']);

-- 補編號與物件（定義者，因為要讀 registry）。有來源申請的案件，標的必須是申請涵蓋的單位。
-- 委託管理案件的清單另有守門（registry.guard_mandate_item），得含業者因為這份申請建的分租單位，所以這裡不重複檢查。
CREATE FUNCTION registry.fill_case_target() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_request text;
BEGIN
  NEW.id := coalesce(NEW.id, registry.new_ulid());
  IF NEW.rental_unit_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT u.anchor_id INTO NEW.asset_id FROM registry.rental_units u WHERE u.id = NEW.rental_unit_id;
  SELECT rc.request_id INTO v_request FROM registry.request_cases rc
   WHERE rc.case_id = NEW.case_id AND rc.org_id = NEW.org_id AND rc.case_kind IN ('master_lease', 'letting_mandate');
  IF v_request IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu WHERE mu.request_id = v_request AND mu.rental_unit_id = NEW.rental_unit_id) THEN
    RAISE EXCEPTION '標的必須是來源申請涵蓋的租賃單位' USING ERRCODE = '23514', CONSTRAINT = 'case_targets_in_request';
  END IF;
  -- 申請的有效判定讀這份鏡像（registry.request_valid_for_unit）
  IF v_request IS NOT NULL THEN
    INSERT INTO registry.request_case_units (case_id, rental_unit_id, request_id, org_id)
    VALUES (NEW.case_id, NEW.rental_unit_id, v_request, NEW.org_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.fill_case_target() FROM PUBLIC;

CREATE TRIGGER case_targets_fill BEFORE INSERT ON org.case_targets
  FOR EACH ROW EXECUTE FUNCTION registry.fill_case_target();

-- 標的的數量與範圍（和 src/lib/case-model 的 checkTargets 相同）：
--   租賃、轉租、委託租賃只有一個標的。包租的標的必須在同一個物件。委託管理得有多個。
--   案件離開草稿之後，標的不得增減。委託管理案件例外：它的標的跟著委託標的清單，清單自己有守門。
CREATE FUNCTION org.case_targets_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '案件的標的寫入後不得修改' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = OLD.org_id AND k.id = OLD.case_id AND k.case_kind <> 'management' AND k.state NOT IN ('draft', 'aborted')) THEN
      RAISE EXCEPTION '案件離開草稿之後，標的不得增減' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  SELECT k.case_kind INTO v_kind FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_kind = 'management'
     OR NOT EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.state <> 'draft') THEN
    RAISE EXCEPTION '案件離開草稿之後，標的不得增減' USING ERRCODE = '42501';
  END IF;
  IF v_kind IN ('lease', 'sublease', 'letting_mandate') THEN
    RAISE EXCEPTION '這種案件只能有一個標的' USING ERRCODE = '23514', CONSTRAINT = 'case_targets_one_unit';
  END IF;
  IF v_kind = 'master_lease' AND EXISTS (
       SELECT 1 FROM org.case_targets t WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id AND t.asset_id <> NEW.asset_id) THEN
    RAISE EXCEPTION '包租案件的標的必須在同一個物件' USING ERRCODE = '23514', CONSTRAINT = 'case_targets_same_property';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_targets_guard() FROM PUBLIC;

CREATE TRIGGER case_targets_guard BEFORE INSERT OR UPDATE OR DELETE ON org.case_targets
  FOR EACH ROW EXECUTE FUNCTION org.case_targets_guard();

-- 案件的第一個標的：建立案件時由 org.cases.rental_unit_id 帶入。以寫入者的身分執行
CREATE FUNCTION org.cases_first_target() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM org.case_targets WHERE org_id = OLD.org_id AND case_id = OLD.id AND rental_unit_id = OLD.rental_unit_id;
  END IF;
  IF NEW.rental_unit_id IS NOT NULL THEN
    INSERT INTO org.case_targets (org_id, case_id, rental_unit_id) VALUES (NEW.org_id, NEW.id, NEW.rental_unit_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.cases_first_target() FROM PUBLIC;

CREATE TRIGGER cases_target_insert AFTER INSERT ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.cases_first_target();

CREATE TRIGGER cases_target_update AFTER UPDATE OF rental_unit_id ON org.cases
  FOR EACH ROW WHEN (OLD.rental_unit_id IS DISTINCT FROM NEW.rental_unit_id) EXECUTE FUNCTION org.cases_first_target();

-- 委託管理案件的標的跟著案件目前合約的委託標的清單。以寫入者的身分執行。清單還是空的時候，保留第一個標的。
-- 有來源申請的清單在合約送出之後凍結（registry.guard_mandate_item），所以標的也跟著凍結。
CREATE FUNCTION org.sync_mandate_targets(p_org_id text, p_contract_id text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case text;
BEGIN
  SELECT k.id INTO v_case FROM org.case_documents d JOIN org.cases k ON k.org_id = d.org_id AND k.id = d.case_id
   WHERE d.org_id = p_org_id AND d.subject_type = 'contract' AND d.subject_id = p_contract_id
     AND k.case_kind = 'management';
  IF v_case IS NULL OR NOT EXISTS (
       SELECT 1 FROM org.contract_mandate_items i WHERE i.org_id = p_org_id AND i.contract_id = p_contract_id AND i.rental_unit_id IS NOT NULL) THEN
    RETURN;
  END IF;
  DELETE FROM org.case_targets t
   WHERE t.org_id = p_org_id AND t.case_id = v_case
     AND NOT EXISTS (SELECT 1 FROM org.contract_mandate_items i
                      WHERE i.org_id = p_org_id AND i.contract_id = p_contract_id AND i.rental_unit_id = t.rental_unit_id);
  INSERT INTO org.case_targets (org_id, case_id, rental_unit_id)
  SELECT p_org_id, v_case, i.rental_unit_id FROM org.contract_mandate_items i
   WHERE i.org_id = p_org_id AND i.contract_id = p_contract_id AND i.rental_unit_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = p_org_id AND t.case_id = v_case AND t.rental_unit_id = i.rental_unit_id)
   ORDER BY i.position;
END
$$;
REVOKE ALL ON FUNCTION org.sync_mandate_targets(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sync_mandate_targets(text, text) TO app_rw;

CREATE FUNCTION org.mandate_targets_from_items() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM org.sync_mandate_targets(OLD.org_id, OLD.contract_id);
  ELSE
    PERFORM org.sync_mandate_targets(NEW.org_id, NEW.contract_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.mandate_targets_from_items() FROM PUBLIC;

CREATE TRIGGER contract_mandate_items_targets AFTER INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION org.mandate_targets_from_items();

CREATE FUNCTION org.mandate_targets_from_document() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM org.sync_mandate_targets(NEW.org_id, NEW.subject_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.mandate_targets_from_document() FROM PUBLIC;

CREATE TRIGGER case_documents_targets AFTER INSERT OR UPDATE ON org.case_documents
  FOR EACH ROW WHEN (NEW.subject_type = 'contract') EXECUTE FUNCTION org.mandate_targets_from_document();
