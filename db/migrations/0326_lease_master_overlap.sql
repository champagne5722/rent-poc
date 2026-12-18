-- 租約與包租期間不得並存（#855 丁段，ADR-0013 決議 10 與 ADR-0026 決議 3 的 2026-12-18 修訂）
--
-- 為什麼：丙段把出租權源的唯一限制改成「每個出租人組織一筆」，代管與包租時屋主與業者的權源可以同時有效。
-- 這個限制拿掉之後，同一個租賃單位可能被兩方各自出租：屋主自己簽一份租約，包租業者在同一段期間也持有包租。
-- 這份檔補上資料庫層的檢查：同一個租賃單位上，租賃案件與包租案件的期間不得重疊，跨組織成立。
--
-- 範圍：
--   租賃案件（case_kind = 'lease'）：屋主自管與代管的租賃都算。包租業者轉租走轉租案件（sublease），不受這條限制，
--   轉租本來就必須連到生效中的包租案件（ADR-0112）。
--   佔著期間的狀態與 case_terms_no_overlap 相同：送簽中、生效中、退租中、結算中。草稿不佔期間，送簽時才檢查。
--   期間的算法與 case_terms_no_overlap 相同：起訖日含頭尾，沒有迄日代表沒有終點。沒有起日的列不比對。
--
-- 兩個入口：
--   1. 觸發器 case_terms_lease_master_overlap：案件離開草稿、或期間改變時，在資料庫層擋下（23P01）。
--      訊息不說是哪一家，屋主與包租業者彼此不得知道對方是誰。
--   2. registry.case_term_available（0311）：送簽前先問。它也問租賃與包租互相重疊。

CREATE FUNCTION registry.guard_lease_master_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_other text;
BEGIN
  IF NEW.case_kind NOT IN ('lease', 'master_lease')
     OR NEW.state NOT IN ('signing', 'active', 'move_out', 'settling') OR NEW.term_start IS NULL THEN
    RETURN NEW;
  END IF;
  -- 已經佔著期間的列，只改狀態時不重新檢查：簽完是法律事實，不得被擋下
  IF TG_OP = 'UPDATE' AND OLD.state IN ('signing', 'active', 'move_out', 'settling')
     AND NEW.term_start IS NOT DISTINCT FROM OLD.term_start AND NEW.term_end IS NOT DISTINCT FROM OLD.term_end THEN
    RETURN NEW;
  END IF;
  v_other := CASE NEW.case_kind WHEN 'lease' THEN 'master_lease' ELSE 'lease' END;
  PERFORM pg_advisory_xact_lock(hashtextextended('case_terms:lease_master:' || NEW.rental_unit_id, 0));
  IF EXISTS (
       SELECT 1 FROM registry.case_terms o
        WHERE o.rental_unit_id = NEW.rental_unit_id AND o.case_kind = v_other AND o.case_id <> NEW.case_id
          AND o.state IN ('signing', 'active', 'move_out', 'settling') AND o.term_start IS NOT NULL
          AND daterange(o.term_start, o.term_end, '[]') && daterange(NEW.term_start, NEW.term_end, '[]')) THEN
    RAISE EXCEPTION '這個租賃單位在這段期間已經有租約或包租，租約與包租的期間不得並存'
      USING ERRCODE = '23P01', CONSTRAINT = 'case_terms_lease_master_overlap';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_lease_master_overlap() FROM PUBLIC;

CREATE TRIGGER case_terms_lease_master_overlap BEFORE INSERT OR UPDATE ON registry.case_terms
  FOR EACH ROW EXECUTE FUNCTION registry.guard_lease_master_overlap();
