-- 仲介成交的租約：經紀業者的簽章任務（#855，ADR-0106 決議 7、8，ADR-0112 決議 6）
--
-- 經紀業者只能對「居間自己委託租賃案件的租賃案件」做兩件事：指派自家的經紀人，上傳不動產說明書。
-- 主辦組織不選別家公司的人，也看不到經紀業者的人員名單。經紀業者看不到承租人，也看不到租賃案件的其他內容。
-- 兩邊的資料在不同組織，所以都走定義者函式。關係的來源只有 org.case_links 的 brokered_under，它只能由平台寫入。

-- 居間關係的鏡像。org.case_links 有組織隔離，經紀業者讀不到別的組織的列，所以由觸發器抄一份在 registry。
CREATE TABLE registry.brokered_cases (
  case_id         text PRIMARY KEY CHECK (case_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  mandate_case_id text NOT NULL,
  broker_org_id   text NOT NULL REFERENCES control.orgs (id)
);
REVOKE ALL ON registry.brokered_cases FROM PUBLIC, app_rw;
CREATE INDEX brokered_cases_by_mandate ON registry.brokered_cases (mandate_case_id);

-- 指派的經紀人。放在 registry：主辦組織沒有寫入權，才不能把別家的人填進自己的案件，再讀那個人的登錄資料。
CREATE TABLE registry.brokering_assignments (
  case_id         text PRIMARY KEY CHECK (case_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  broker_org_id   text NOT NULL REFERENCES control.orgs (id),
  mandate_case_id text NOT NULL,
  entity_id       text NOT NULL REFERENCES registry.practice_entities (id),
  employment_id   text NOT NULL REFERENCES registry.practitioner_employments (id),
  assigned_by     text NOT NULL REFERENCES control.parties (id),
  assigned_at     timestamptz NOT NULL
);
REVOKE ALL ON registry.brokering_assignments FROM PUBLIC, app_rw;
CREATE INDEX brokering_assignments_entity ON registry.brokering_assignments (org_id, entity_id);

-- 這家執業主體的經紀人是不是正在替呼叫者組織的案件簽章。給 registry.caller_relation 與 registry.signing_view 用。
CREATE FUNCTION registry.is_brokering_entity(p_org_id text, p_entity_id text, p_employment_id text DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.brokering_assignments a
     WHERE a.org_id = p_org_id AND a.entity_id = p_entity_id AND (p_employment_id IS NULL OR a.employment_id = p_employment_id))
$$;
REVOKE ALL ON FUNCTION registry.is_brokering_entity(text, text, text) FROM PUBLIC;

-- 經紀業者看到的簽章任務：居間這件委託租賃案件的租賃案件。
-- 誰能呼叫：app_rw，委託租賃案件必須屬於呼叫者組織。其他情況回零列。
-- 回什麼：租賃案件的 ID 與狀態、指派的經紀人、說明書的狀態與檔名。不回承租人、租金與主辦組織。
CREATE FUNCTION org.brokering_tasks(p_mandate_case_id text)
RETURNS TABLE (case_id text, case_state text, employment_id text, broker_name text, disclosure_status text, disclosure_file_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, org, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_row  record;
BEGIN
  IF v_prev = '' OR NOT EXISTS (
       SELECT 1 FROM registry.case_terms t WHERE t.case_id = p_mandate_case_id AND t.org_id = v_prev AND t.case_kind = 'letting_mandate') THEN
    RETURN;
  END IF;
  FOR v_row IN
    SELECT l.case_id, l.org_id, t.state, a.employment_id AS employment, pa.display_name
      FROM registry.brokered_cases l
      JOIN registry.case_terms t ON t.case_id = l.case_id
      LEFT JOIN registry.brokering_assignments a ON a.case_id = l.case_id
      LEFT JOIN registry.practitioner_employments m ON m.id = a.employment_id
      LEFT JOIN registry.practitioners p ON p.id = m.practitioner_id
      LEFT JOIN control.parties pa ON pa.id = p.party_id
     WHERE l.mandate_case_id = p_mandate_case_id
     ORDER BY l.case_id DESC
  LOOP
    case_id := v_row.case_id;
    case_state := v_row.state;
    employment_id := v_row.employment;
    broker_name := v_row.display_name;
    PERFORM set_config('app.org_id', v_row.org_id, true);
    SELECT d.status, d.file_name INTO disclosure_status, disclosure_file_name
      FROM org.case_documents i JOIN org.documents d ON d.org_id = i.org_id AND d.id = i.document_id
     WHERE i.org_id = v_row.org_id AND i.case_id = v_row.case_id AND i.requirement_key = 'lease.property_disclosure';
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN NEXT;
  END LOOP;
END
$$;

CREATE FUNCTION registry.sync_brokered_case() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM registry.brokering_assignments WHERE case_id = OLD.case_id;
    DELETE FROM registry.brokered_cases WHERE case_id = OLD.case_id;
    RETURN NULL;
  END IF;
  INSERT INTO registry.brokered_cases (case_id, org_id, mandate_case_id, broker_org_id)
  SELECT NEW.case_id, NEW.org_id, t.case_id, t.org_id
    FROM registry.case_terms t WHERE t.case_id = NEW.prerequisite_case_id LIMIT 1
  ON CONFLICT (case_id) DO NOTHING;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_brokered_case() FROM PUBLIC;

CREATE TRIGGER case_links_mirror_brokered_insert AFTER INSERT ON org.case_links
  FOR EACH ROW WHEN (NEW.kind = 'brokered_under') EXECUTE FUNCTION registry.sync_brokered_case();
CREATE TRIGGER case_links_mirror_brokered_delete AFTER DELETE ON org.case_links
  FOR EACH ROW WHEN (OLD.kind = 'brokered_under') EXECUTE FUNCTION registry.sync_brokered_case();

-- 經紀業者指派自家的經紀人（ADR-0106 決議 8）。
-- 誰能呼叫：app_rw，呼叫者組織必須是居間的經紀業者，而且租賃案件還沒有文件送簽。任職必須是自家已驗證的經紀人。
-- 不符合時丟 42501，訊息相同，不洩漏案件存不存在。改派時取代舊的席位。
CREATE FUNCTION org.assign_broker(p_case_id text, p_employment_id text, p_by_party_id text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, org, pg_temp
AS $$
DECLARE
  v_prev   text := coalesce(current_setting('app.org_id', true), '');
  v_case   registry.brokered_cases;
  v_seat   record;
BEGIN
  PERFORM control.require_clock_w(p_at, 'org.assign_broker');
  SELECT b.* INTO v_case FROM registry.brokered_cases b
    JOIN registry.case_terms t ON t.case_id = b.case_id AND t.state = 'draft'
   WHERE b.case_id = p_case_id AND b.broker_org_id = v_prev LIMIT 1;
  SELECT m.id, m.entity_id, p.party_id INTO v_seat
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id AND p.certificate_kind = 'real_estate_broker' AND p.state = 'verified'
    JOIN registry.practice_entities e ON e.id = m.entity_id AND e.org_id = v_prev
    JOIN registry.practice_licenses l ON l.entity_id = e.id AND l.kind = 'brokerage' AND l.state = 'verified'
   WHERE m.id = p_employment_id AND m.state = 'verified' AND (m.ended_on IS NULL OR m.ended_on >= (p_at AT TIME ZONE 'Asia/Taipei')::date);
  IF v_case.case_id IS NULL OR v_seat.id IS NULL THEN
    RAISE EXCEPTION '不能指派經紀人' USING ERRCODE = '42501';
  END IF;
  INSERT INTO registry.brokering_assignments (case_id, org_id, broker_org_id, mandate_case_id, entity_id, employment_id, assigned_by, assigned_at)
  VALUES (v_case.case_id, v_case.org_id, v_prev, v_case.mandate_case_id, v_seat.entity_id, v_seat.id, p_by_party_id, p_at)
  ON CONFLICT (case_id) DO UPDATE SET entity_id = excluded.entity_id, employment_id = excluded.employment_id,
    assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at;

  PERFORM set_config('app.org_id', v_case.org_id, true);
  DELETE FROM org.case_members m WHERE m.org_id = v_case.org_id AND m.case_id = v_case.case_id AND m.relation = 'broker' AND m.slot = 'lease.broker';
  INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id)
  VALUES (registry.new_ulid(), v_case.org_id, v_case.case_id, v_seat.party_id, 'broker', 'lease.broker', v_seat.entity_id, v_seat.id);
  PERFORM set_config('app.org_id', v_prev, true);
END
$$;

-- 說明書的檔案要放在租賃案件的組織底下。伺服器寫檔前用它取得組織與檢查資格，值不給畫面。不符合時回空值。
CREATE FUNCTION registry.brokered_case_org(p_case_id text) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT b.org_id FROM registry.brokered_cases b
    JOIN registry.case_terms t ON t.case_id = b.case_id AND t.state = 'draft'
   WHERE b.case_id = p_case_id AND b.broker_org_id = nullif(current_setting('app.org_id', true), '') LIMIT 1
$$;

-- 經紀業者上傳不動產說明書（ADR-0112 決議 6）。平台只收檔案，內容由經紀業者負責。
-- 還沒送簽時換檔案；拒簽或撤回之後另建一份。簽署中或已完成時回 false。
CREATE FUNCTION org.submit_property_disclosure(p_case_id text, p_key text, p_sha256 text, p_name text, p_size integer, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, org, pg_temp
AS $$
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_org  text := registry.brokered_case_org(p_case_id);
  v_doc  org.documents;
  v_id   text;
BEGIN
  PERFORM control.require_clock_w(p_at, 'org.submit_property_disclosure');
  IF v_org IS NULL THEN
    RAISE EXCEPTION '不能上傳不動產說明書' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  SELECT d.* INTO v_doc FROM org.case_documents i JOIN org.documents d ON d.org_id = i.org_id AND d.id = i.document_id
   WHERE i.org_id = v_org AND i.case_id = p_case_id AND i.requirement_key = 'lease.property_disclosure' FOR UPDATE OF d;
  IF v_doc.status IN ('signing', 'completed') THEN
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN false;
  END IF;
  IF v_doc.status = 'draft' THEN
    UPDATE org.documents SET file_key = p_key, file_sha256 = p_sha256, file_name = p_name, file_byte_size = p_size, updated_at = p_at WHERE id = v_doc.id;
  ELSE
    v_id := registry.new_ulid();
    INSERT INTO org.documents (id, org_id, case_id, document_type, file_key, file_sha256, file_name, file_byte_size, derived_from, created_at, updated_at)
    VALUES (v_id, v_org, p_case_id, 'property_disclosure', p_key, p_sha256, p_name, p_size, v_doc.id, p_at, p_at);
    INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id, created_at, updated_at)
    VALUES (v_org, p_case_id, 'lease.property_disclosure', 'property_disclosure', v_id, p_at, p_at)
    ON CONFLICT (org_id, case_id, requirement_key) DO UPDATE SET subject_id = excluded.subject_id, updated_at = excluded.updated_at;
  END IF;
  PERFORM set_config('app.org_id', v_prev, true);
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION org.brokering_tasks(text), org.assign_broker(text, text, text, timestamptz), registry.brokered_case_org(text),
  org.submit_property_disclosure(text, text, text, text, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.brokering_tasks(text), org.assign_broker(text, text, text, timestamptz), registry.brokered_case_org(text),
  org.submit_property_disclosure(text, text, text, text, integer, timestamptz) TO app_rw;

-- ============================================================================
-- 說明書上經紀人的簽章紀錄與簽署中失效，指向 org.documents
ALTER TABLE org.signature_records ADD COLUMN document_id text GENERATED ALWAYS AS (CASE WHEN subject_type = 'property_disclosure' THEN other_subject_id END) STORED;
ALTER TABLE org.signature_records ADD CONSTRAINT signature_records_document_fkey
  FOREIGN KEY (org_id, document_id) REFERENCES org.documents (org_id, id);
ALTER TABLE org.signing_lapses ADD COLUMN document_id text GENERATED ALWAYS AS (CASE WHEN subject_type = 'property_disclosure' THEN other_subject_id END) STORED;
ALTER TABLE org.signing_lapses ADD CONSTRAINT signing_lapses_document_fkey
  FOREIGN KEY (org_id, document_id) REFERENCES org.documents (org_id, id);
