-- #1641：不動產說明書送簽處理中不得換檔案（ADR-0006、ADR-0012 決議 10、ADR-0112 決議 6），與 #1639 的收尾。
--
-- 為什麼：送簽分兩個交易，中間呼叫簽署服務商。這段期間說明書還是草稿，經紀業者照樣能上傳新檔案：
--   簽署人簽的是舊檔，系統留存的卻是新檔。
-- 做法和契約相同（0521、0522）：用 org.outbox 那一列判斷「送簽處理中」，超過 org.sending_time_limit()（10 分鐘）不再擋。
--   中斷的那次送簽之後才回來時，由簽署模組的第二個交易再比對一次檔案，不同就不成立，並撤回服務商的任務。
--
-- 部署時 migration 先於程式上線。新程式上線之前：
--   - 舊版程式把擋下的那一次上傳回成系統錯誤。
--   - 舊版程式送簽時不比對檔案。讀檔之後、寫入「送簽處理中」之前換檔案，或中斷超過 10 分鐘之後換檔案，仍然會簽舊檔、存新檔。
--     這是原有的問題，這個 migration 沒有讓它變嚴重。

-- ============================================================================
-- 1. 送簽處理中：契約與不動產說明書共用同一個判斷
--
-- 規則與 0522 的 org.contract_sending 相同，多一個簽署標的種類的參數。
-- 誰能呼叫：app_rw，只讀自己組織的列（RLS）。經紀業者上傳時，org.submit_property_disclosure 先把 app.org_id 切成租約的組織，看得到那個組織的 outbox。
-- VOLATILE（預設）：每次呼叫取新的快照。等到文件的列鎖之後，才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.subject_sending(p_org_id text, p_subject_type text, p_subject_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM org.outbox o
     WHERE o.org_id = p_org_id AND o.subject_type = p_subject_type AND o.subject_id = p_subject_id
       AND o.action = 'create_sign_task' AND o.status = 'sending'
       AND o.updated_at > clock_timestamp() - org.sending_time_limit());
END
$$;
REVOKE ALL ON FUNCTION org.subject_sending(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.subject_sending(text, text, text) TO app_rw;

CREATE OR REPLACE FUNCTION org.contract_sending(p_org_id text, p_contract_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN org.subject_sending(p_org_id, 'contract', p_contract_id);
END
$$;

-- ============================================================================
-- 2. 文件的守門（取代 0310 的版本）：加上「說明書送簽處理中不得換檔案」。其他規則與 0310 相同。
--
-- 只看不動產說明書：附件二的內容來自包租契約書，契約書送簽處理中已經不得改（0521）。
-- 換檔案的一方（org.submit_property_disclosure）先鎖住文件列再寫，送簽的兩個交易也都鎖住同一列，兩邊因此排隊：
-- - 換檔案先寫：送簽等它提交，比對時看得到新檔案。
-- - 送簽先鎖：換檔案的一方等到送簽的交易提交，看到送簽處理中（這裡擋下），或文件已經離開草稿（函式回 false）。
-- 錯誤代碼固定是 CS002，應用程式把它轉成 409 與說明（src/lib/contract-sending.ts）。
CREATE OR REPLACE FUNCTION org.documents_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_file_changed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION '已送簽的文件不得刪除' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  v_file_changed := NEW.file_key IS DISTINCT FROM OLD.file_key OR NEW.file_sha256 IS DISTINCT FROM OLD.file_sha256
       OR NEW.file_name IS DISTINCT FROM OLD.file_name OR NEW.file_byte_size IS DISTINCT FROM OLD.file_byte_size;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.case_id IS DISTINCT FROM OLD.case_id
     OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '文件的編號、案件與種類建立後不得修改' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'draft' AND (
       v_file_changed
       OR NEW.field_values IS DISTINCT FROM OLD.field_values OR NEW.source_contract_id IS DISTINCT FROM OLD.source_contract_id
       OR NEW.derived_from IS DISTINCT FROM OLD.derived_from) THEN
    RAISE EXCEPTION '已送簽的文件內容不得改寫' USING ERRCODE = '42501';
  END IF;
  IF OLD.document_type = 'property_disclosure' AND v_file_changed AND org.subject_sending(OLD.org_id, 'property_disclosure', OLD.id) THEN
    RAISE EXCEPTION '送簽處理中的不動產說明書不得換檔案' USING ERRCODE = 'CS002';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status = 'signing')
       OR (OLD.status = 'signing' AND NEW.status IN ('completed', 'declined', 'voided'))) THEN
    RAISE EXCEPTION '文件的狀態不能從 % 改成 %', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- 3. 暫時佔用的放開（取代 0522 的版本）
--
-- 拿掉「仍是送簽處理中而時間改變，held_at 跟著改」：正式程式沒有這種更新，一列進入 sending 之後，下一次更新一定離開 sending。
-- 所以 held_at 就是送簽處理中開始的時間，和 org.outbox 那一列的 updated_at 相同。
CREATE OR REPLACE FUNCTION registry.follow_case_term_hold() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.status <> 'sending' THEN
    DELETE FROM registry.case_term_holds WHERE outbox_id = OLD.id;
  END IF;
  RETURN NULL;
END
$$;
