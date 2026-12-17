-- 已送簽的合約內容不得改寫（ADR-0006、ADR-0008、ADR-0111 決議 3、#461 定案 D3）。
--
-- 應用程式只在草稿寫內容（src/lib/contracts/repository.ts、src/lib/case-store/mandator-contact.ts）。
-- 這裡是最後一道：app_rw 對 org.contracts 有整列的 UPDATE 權限，新的寫入路徑漏掉狀態條件時，資料庫照樣擋下。
--
-- 適用所有合約類型。合約離開草稿之後：
--   1. 內容（欄位快照、簽署區域、合約類型、物件、衍生來源）不得改。值相同的重寫不算改寫。
--   2. 不得退回草稿。否則先退回再改，第 1 條就沒有作用。
--   3. 不得刪除。只有草稿可刪（ADR-0006）。
-- 不受影響：狀態往下走、拒簽原因、修改時間與案件編號，也就是送簽、簽署回寫、拒簽、撤回與完成。
-- 內容與離開草稿在同一個 UPDATE 寫入時放行：凍結從離開草稿的那一刻開始。
-- 交付日的凍結在 org.contracts_review_delivery_guard，委託標的清單的凍結在 registry.guard_mandate_item。
CREATE FUNCTION org.contracts_content_freeze() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status = 'draft' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '已送簽的合約不得刪除' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'draft' THEN
    RAISE EXCEPTION '已送簽的合約不得退回草稿' USING ERRCODE = '42501';
  END IF;
  IF NEW.fields IS DISTINCT FROM OLD.fields OR NEW.signature_fields IS DISTINCT FROM OLD.signature_fields
     OR NEW.contract_type IS DISTINCT FROM OLD.contract_type OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.derived_from IS DISTINCT FROM OLD.derived_from THEN
    RAISE EXCEPTION '已送簽的合約內容不得改寫' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_content_freeze() FROM PUBLIC;

CREATE TRIGGER contracts_content_freeze BEFORE UPDATE OR DELETE ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_content_freeze();
