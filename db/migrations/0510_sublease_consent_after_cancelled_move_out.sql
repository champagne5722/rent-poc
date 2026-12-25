-- 包租案件取消退租後，轉租同意重新登錄（#1455，補充 0324，ADR-0026 決議 2、ADR-0112 決議 5）
--
-- 為什麼：包租案件進入退租中時，它的轉租同意（出租權源）改成已失效（0324）。取消退租只把案件改回生效中，
--   轉租同意沒有恢復，新的轉租因此不能送簽，而附件二早就簽完，沒有重簽的入口。
--   取消退租代表包租契約繼續，出租人在附件二的書面同意是這份契約的一部分，所以同意仍然有效。
--
-- 做法：「已失效」沒有下一個狀態（ADR-0026 決議 2），所以替同一份附件二新登錄一筆，不改寫已失效的那一筆。
--   兩筆並存，看得出中間發生過退租與取消。
--
-- 這個檔做的事：
--   1. 唯一鍵改成「一份附件二在一個租賃單位，同一時間最多一筆有效」。原本是「只登錄一次」，也擋下失效之後再登錄。
--   2. 守門補上唯一鍵原本順帶擋下的事：應用程式的角色不得自己新增轉租同意；使用者停用、上游失效、移交、合併
--      而失效的同意不得再登錄；退租中、結算中、已結案、已放棄的包租案件不得有新登錄的同意。
--   3. 附件二完成時的登錄（0324）略過已經結束或放棄的包租案件，和守門的條件一致，簽署的回寫不會因此失敗。
--   4. 取消退租時重新登錄。
-- 既有資料的補登在 0511。

-- ============================================================================
-- 1. 唯一鍵

DROP INDEX org.leasing_authorities_one_per_consent;
CREATE UNIQUE INDEX leasing_authorities_one_per_consent ON org.leasing_authorities (org_id, source_document_id, rental_unit_id)
  WHERE source_document_id IS NOT NULL AND status IN ('pending_verification', 'verified');

-- ============================================================================
-- 2. 守門。UPDATE 與 DELETE 的規則和 0324 相同，只改 INSERT 的轉租同意。
--
-- 這是一般（定義者以外）的觸發器函式，current_user 是執行 INSERT 的角色：應用程式直接寫入時是 app_rw（種子是 demo_seeder），
-- 由登錄的定義者函式寫入時是 app_owner。
CREATE OR REPLACE FUNCTION org.leasing_authorities_guard() RETURNS trigger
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
      IF current_user IN ('app_rw', 'demo_seeder') THEN
        RAISE EXCEPTION '轉租同意只由系統登錄，不得手動新增' USING ERRCODE = '42501';
      END IF;
      -- 轉租同意只能來自同一個組織、已完成的附件二，而且附件二屬於這件包租案件，租賃單位是案件的標的，案件還沒有結束或放棄
      SELECT EXISTS (
        SELECT 1 FROM org.documents d
          JOIN org.cases c ON c.org_id = d.org_id AND c.id = d.case_id
          JOIN org.case_targets t ON t.org_id = c.org_id AND t.case_id = c.id AND t.rental_unit_id = NEW.rental_unit_id
         WHERE d.org_id = NEW.org_id AND d.id = NEW.source_document_id AND d.case_id = NEW.source_case_id
           AND d.document_type = 'sublease_consent' AND d.status = 'completed' AND c.case_kind = 'master_lease'
           AND c.state IN ('draft', 'signing', 'active'))
        INTO v_ok;
      IF NOT v_ok THEN
        RAISE EXCEPTION '轉租同意只由已完成的附件二登錄，而且包租案件還沒有結束' USING ERRCODE = '42501';
      END IF;
      -- 失效之後再登錄，只限因為包租案件離開生效中而失效的同意
      IF EXISTS (
        SELECT 1 FROM org.leasing_authorities a
         WHERE a.org_id = NEW.org_id AND a.source_document_id = NEW.source_document_id AND a.rental_unit_id = NEW.rental_unit_id
           AND a.lapse_reason <> 'case_ended') THEN
        RAISE EXCEPTION '這份轉租同意已失效，不得再登錄' USING ERRCODE = '42501';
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

-- ============================================================================
-- 3. 附件二完成時的登錄：和 0324 相同，多一個條件，包租案件還沒有結束或放棄。

CREATE OR REPLACE FUNCTION org.register_sublease_consent_authority() RETURNS trigger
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
    JOIN org.cases c ON c.org_id = t.org_id AND c.id = t.case_id AND c.case_kind = 'master_lease' AND c.state IN ('draft', 'signing', 'active')
   WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id AND t.rental_unit_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.register_sublease_consent_authority() FROM PUBLIC;

-- ============================================================================
-- 4. 取消退租時重新登錄
--
-- 恢復的條件（取消退租的觸發器與 0511 的補登共用這一份）：包租案件在生效中；這份附件二在這個租賃單位的每一筆都是
-- 因為包租案件離開生效中而失效（case_ended）。已有一筆有效、或有任何一筆因為其他原因失效時，都不登錄，所以能重跑。
-- 主要與否和附件二第一次完成時的規則相同。一件案件有兩份已完成的附件二時（內容變了重簽），同一個單位只有最早登錄的那一份得是主要的。
--
-- 誰能呼叫：只有觸發器與 migration（app_owner）。app_rw 沒有執行權限。回傳登錄的筆數。
CREATE FUNCTION org.restore_sublease_consent_authority(p_org_id text, p_case_id text, p_registered_at timestamptz) RETURNS integer
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_rows integer;
BEGIN
  INSERT INTO org.leasing_authorities (id, org_id, rental_unit_id, kind, is_primary, status, source_case_id, source_document_id, registered_at)
  SELECT registry.new_ulid(), p_org_id, r.rental_unit_id, 'sublease_consent',
         r.position = 1 AND NOT EXISTS (SELECT 1 FROM org.leasing_authorities a
                                         WHERE a.org_id = p_org_id AND a.rental_unit_id = r.rental_unit_id AND a.is_primary
                                           AND a.status IN ('pending_verification', 'verified')),
         'verified', p_case_id, r.source_document_id, p_registered_at
    FROM (SELECT a.rental_unit_id, a.source_document_id,
                 row_number() OVER (PARTITION BY a.rental_unit_id ORDER BY min(a.registered_at), a.source_document_id) AS position
            FROM org.leasing_authorities a
            JOIN org.cases c ON c.org_id = a.org_id AND c.id = a.source_case_id AND c.case_kind = 'master_lease' AND c.state = 'active'
           WHERE a.org_id = p_org_id AND a.source_case_id = p_case_id AND a.kind = 'sublease_consent'
           GROUP BY a.rental_unit_id, a.source_document_id
          HAVING bool_and(a.status = 'lapsed' AND a.lapse_reason = 'case_ended')) r;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END
$$;
REVOKE ALL ON FUNCTION org.restore_sublease_consent_authority(text, text, timestamptz) FROM PUBLIC;

-- 登錄時間取案件的修改時間，就是取消退租的時間（和失效時間的取法相同，0324）。
-- 定義者函式：守門不收 app_rw 直接新增的轉租同意，registry.new_ulid 也不開放給 app_rw。
-- 擁有者不繞過 RLS（FORCE），寫入的組織取自案件的列，案件只有同一個組織的脈絡改得到。
CREATE FUNCTION org.restore_sublease_consent_on_cancelled_move_out() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM org.restore_sublease_consent_authority(NEW.org_id, NEW.id, coalesce(NEW.updated_at, now()));
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.restore_sublease_consent_on_cancelled_move_out() FROM PUBLIC;

CREATE TRIGGER cases_restore_sublease_consent AFTER UPDATE OF state ON org.cases
  FOR EACH ROW WHEN (NEW.case_kind = 'master_lease' AND OLD.state = 'move_out' AND NEW.state = 'active')
  EXECUTE FUNCTION org.restore_sublease_consent_on_cancelled_move_out();
