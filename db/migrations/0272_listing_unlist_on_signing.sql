-- #762：租賃案件送簽時，這個租賃單位的刊登自動下架（ADR-0101 決議 7 第 1 項）。
-- 送簽＝合約從草稿進到任何簽署中的狀態，或直接完成（紙本）。撤回、拒簽不會重新上架，刊登者得再手動發布。
-- 只處理同一個組織的刊登：Phase 1 只有屋主刊登，屋主自管的租賃合約也在屋主的組織。
-- 業者刊登開放後，跨組織的下架（例如屋主的刊登遇到業者的包租合約）由定義者函式處理，屆時另開票。
CREATE FUNCTION org.contracts_unlist_on_signing() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'declined', 'voided')
     AND NEW.contract_type IN ('lease', 'master_lease', 'sublease') AND NEW.property_id IS NOT NULL THEN
    UPDATE org.listings l
       SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'case_signing'
      FROM org.properties p
     WHERE p.org_id = NEW.org_id AND p.id = NEW.property_id
       AND l.org_id = NEW.org_id AND l.rental_unit_id = p.rental_unit_id AND l.status = 'published';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER contracts_unlist_on_signing AFTER UPDATE OF status ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_unlist_on_signing();
