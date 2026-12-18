-- 出租權源（#855 丙段，ADR-0026、ADR-0013 決議 10 與 ADR-0026 決議 3 的 2026-12-18 修訂、ADR-0112 決議 5）。
--
-- 一列是一個組織在一個租賃單位上的出租權源。種類三種：所有權、授權、轉租同意（ADR-0026 決議 1）。
-- 狀態四種：待驗證、已驗證、驗證失敗、已失效（ADR-0026 決議 2）。「有效」指待驗證或已驗證。
--
-- 主要出租權源的唯一限制：同一租賃單位、同一出租人組織，有效的主要出租權源一筆。
-- 唯一鍵含 org_id，不跨組織。代管與包租時屋主與業者的權源同時有效，跨組織的唯一會擋下合法的案件。
--
-- 誰寫：
--   - 使用者新增的權源一律是待驗證。驗證由平台營運者判定，這一段還沒有營運者的入口，所以應用程式不得寫成已驗證。
--   - 轉租同意只由附件二完成的觸發器登錄，不得手動新增。
--   - 失效：使用者停用，或包租案件結束（離開生效中或放棄）時由觸發器寫入。已失效的列不得再改。
--   - 不得刪除。權源是送簽前提的紀錄，失效即可。

-- ============================================================================
-- 表

-- source_case_id、source_document_id：轉租同意來自哪一件包租案件與哪一份附件二。其他種類是空值。
-- registered_at：登錄的時間。轉租同意取附件二的完成時間，示範資料因此能寫過去的時間。
-- lapse_reason：user 使用者停用，case_ended 包租案件結束，upstream 上游失效，handover 移交，merged 合併。
CREATE TABLE org.leasing_authorities (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id             text NOT NULL REFERENCES control.orgs (id),
  -- org 到 registry 的外鍵：app_rw 沒有 registry 權限也能寫入有效 ID（ADR-0013 決議 11）
  rental_unit_id     text NOT NULL REFERENCES registry.rental_units (id),
  kind               text NOT NULL CHECK (kind IN ('ownership', 'authorization', 'sublease_consent')),
  is_primary         boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'pending_verification'
                       CHECK (status IN ('pending_verification', 'verified', 'failed', 'lapsed')),
  parent_id          text,
  source_case_id     text,
  source_document_id text,
  registered_at      timestamptz NOT NULL,
  lapsed_at          timestamptz,
  lapse_reason       text CHECK (lapse_reason IN ('user', 'case_ended', 'upstream', 'handover', 'merged')),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, parent_id) REFERENCES org.leasing_authorities (org_id, id),
  FOREIGN KEY (org_id, source_case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, source_document_id) REFERENCES org.documents (org_id, id),
  CONSTRAINT leasing_authorities_lapse_complete CHECK ((status = 'lapsed') = (lapsed_at IS NOT NULL) AND (lapsed_at IS NULL) = (lapse_reason IS NULL)),
  CONSTRAINT leasing_authorities_sublease_source CHECK ((kind = 'sublease_consent') = (source_document_id IS NOT NULL) AND (source_document_id IS NULL) = (source_case_id IS NULL)),
  CONSTRAINT leasing_authorities_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
ALTER TABLE org.leasing_authorities ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.leasing_authorities FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation ON org.leasing_authorities
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 主要出租權源：同一租賃單位、同一出租人組織，有效的一筆
CREATE UNIQUE INDEX leasing_authorities_one_primary ON org.leasing_authorities (org_id, rental_unit_id)
  WHERE is_primary AND status IN ('pending_verification', 'verified');

-- 一份附件二在一個租賃單位只登錄一次
CREATE UNIQUE INDEX leasing_authorities_one_per_consent ON org.leasing_authorities (org_id, source_document_id, rental_unit_id)
  WHERE source_document_id IS NOT NULL;

CREATE INDEX leasing_authorities_by_case ON org.leasing_authorities (org_id, source_case_id) WHERE source_case_id IS NOT NULL;

-- ============================================================================
-- 守門：不信呼叫者，轉租同意另外核對附件二。任何角色都一樣。

CREATE FUNCTION org.leasing_authorities_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '出租權源不得刪除，請改成失效' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.kind = 'sublease_consent' THEN
      -- 轉租同意只能來自同一個組織、已完成的附件二，而且附件二屬於這件包租案件，租賃單位是案件的標的
      SELECT EXISTS (
        SELECT 1 FROM org.documents d
          JOIN org.cases c ON c.org_id = d.org_id AND c.id = d.case_id
          JOIN org.case_targets t ON t.org_id = c.org_id AND t.case_id = c.id AND t.rental_unit_id = NEW.rental_unit_id
         WHERE d.org_id = NEW.org_id AND d.id = NEW.source_document_id AND d.case_id = NEW.source_case_id
           AND d.document_type = 'sublease_consent' AND d.status = 'completed' AND c.case_kind = 'master_lease')
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION '轉租同意只由已完成的附件二登錄' USING ERRCODE = '42501';
      END IF;
      IF NEW.status <> 'verified' OR NEW.parent_id IS NOT NULL THEN
        RAISE EXCEPTION '轉租同意登錄時是已驗證，沒有上游' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status <> 'pending_verification' THEN
      RAISE EXCEPTION '新增的出租權源一律是待驗證' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE：只能從有效改成失效。其他欄位不得改
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.is_primary IS DISTINCT FROM OLD.is_primary OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
     OR NEW.source_case_id IS DISTINCT FROM OLD.source_case_id OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id
     OR NEW.registered_at IS DISTINCT FROM OLD.registered_at THEN
    RAISE EXCEPTION '出租權源登錄後只能改成失效' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'lapsed' OR (NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'lapsed') THEN
    RAISE EXCEPTION '出租權源的狀態不能從 % 改成 %', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.leasing_authorities_guard() FROM PUBLIC;

CREATE TRIGGER leasing_authorities_guard BEFORE INSERT OR UPDATE OR DELETE ON org.leasing_authorities
  FOR EACH ROW EXECUTE FUNCTION org.leasing_authorities_guard();

-- ============================================================================
-- 附件二完成時登錄轉租同意（ADR-0112 決議 5）
--
-- 包租案件的每個標的各一筆，已驗證，登錄時間是附件二的完成時間。業者在這個單位已有有效的主要權源時登錄成非主要的，
-- 不讓簽署的回寫因為唯一限制而失敗。轉租送簽讀的是這件包租案件的轉租同意，不看是不是主要的。
-- 定義者函式，只為了產生編號（registry.new_ulid 不開放給 app_rw）。擁有者不繞過 RLS（FORCE），
-- 寫入的組織取自附件二的列，附件二只有同一個組織的脈絡改得到。
CREATE FUNCTION org.register_sublease_consent_authority() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.document_type <> 'sublease_consent' OR NEW.status <> 'completed' OR OLD.status = 'completed' THEN
    RETURN NEW;
  END IF;
  INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, status, source_case_id, source_document_id, registered_at)
  SELECT registry.new_ulid(), NEW.org_id, t.rental_unit_id, 'sublease_consent',
         NOT EXISTS (SELECT 1 FROM org.leasing_authorities a
                      WHERE a.org_id = NEW.org_id AND a.rental_unit_id = t.rental_unit_id AND a.is_primary
                        AND a.status IN ('pending_verification', 'verified')),
         'verified', NEW.case_id, NEW.id, NEW.completed_at
    FROM org.case_targets t
    JOIN org.cases c ON c.org_id = t.org_id AND c.id = t.case_id AND c.case_kind = 'master_lease'
   WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id AND t.rental_unit_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.register_sublease_consent_authority() FROM PUBLIC;

CREATE TRIGGER documents_register_sublease_consent AFTER UPDATE OF status ON org.documents
  FOR EACH ROW EXECUTE FUNCTION org.register_sublease_consent_authority();

-- ============================================================================
-- 包租案件結束時，它的轉租同意失效（業務定義的寫回 sublease_authority_lapsed）。
-- 結束指離開生效中，或從草稿、簽署中直接放棄（附件二已完成、契約書沒完成時得放棄，權源不得留著佔主要權源的名額）。
--
-- 失效時間取案件的修改時間：狀態轉移由 dispatch() 寫入，時間由呼叫端注入。沒有修改時間時用資料庫時間。
CREATE FUNCTION org.lapse_sublease_consent_authority() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.case_kind <> 'master_lease' OR NEW.state IN ('draft', 'signing', 'active') OR OLD.state NOT IN ('draft', 'signing', 'active') THEN
    RETURN NEW;
  END IF;
  UPDATE org.leasing_authorities
     SET status = 'lapsed', lapsed_at = coalesce(NEW.updated_at, now()), lapse_reason = 'case_ended'
   WHERE org_id = NEW.org_id AND source_case_id = NEW.id AND status <> 'lapsed';
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.lapse_sublease_consent_authority() FROM PUBLIC;

CREATE TRIGGER cases_lapse_sublease_consent AFTER UPDATE OF state ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.lapse_sublease_consent_authority();

-- ============================================================================
-- 讀取：這件包租案件有沒有有效的轉租同意。轉租送簽用它（src/lib/master-lease-validity/facts.ts）。
-- 以呼叫者的身分執行，受 RLS 限制：別的組織的案件一律回 false。
CREATE FUNCTION org.sublease_consent_in_force(p_master_lease_case_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.leasing_authorities a
     WHERE a.org_id = current_setting('app.org_id', true) AND a.source_case_id = p_master_lease_case_id
       AND a.kind = 'sublease_consent' AND a.status IN ('pending_verification', 'verified'))
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_in_force(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sublease_consent_in_force(text) TO app_rw;
