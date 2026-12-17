-- 設備附件、點交與修繕改用動產編號（#515、#516、#518、#519、#520，規格 #461）。
--
--   1. registry.on_behalf_movables：受託的管理方唯讀屋主在委託租賃單位的動產。
--   2. 合約的設備附件：每一列有動產編號與提供者。
--   3. 點交的設備列：每一列必須來自案件目前合約的附件。
--   4. 修繕紀錄的動產編號：取自附件的那一列，不接受另填。
-- 提供者（provider）：host 主辦組織自己的動產，owner 產權擁有方的動產。

-- ============================================================================
-- registry.on_behalf_movables
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 參數：只有代管租賃案件的編號。產權擁有方與租賃單位由系統推出，呼叫者不能指定，也不回傳產權擁有方是誰。
-- 判定：與 registry.on_behalf_mandate 同一份（registry.on_behalf_request）。委託範圍不限，判定成立就能讀（#461 定案 D8）。
-- 回什麼：屋主組織放在這個租賃單位的使用中動產。replaced_ids 是這件動產取代過的所有舊編號，給退租清點找「現在的那一件」。
--   不回持有關係、照片、估值、所有權人與屋主組織的編號。
--   判定不成立與屋主沒有動產，都是零列，逐位元相同。沒有任何寫入路徑。
-- 轉租案件沒有這個入口：代操作事實只涵蓋代管的租賃案件（已知缺口，#461 主控抽查定案第 10 點）。
-- VOLATILE：函式內會暫時換成屋主的組織脈絡再換回來。
CREATE FUNCTION registry.on_behalf_movables(p_case_id text)
RETURNS TABLE (movable_id text, category_name text, category_nature text, kind_name text, name text, quantity integer,
               condition_note text, acquired_on date, location_note text, replaced_ids text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := current_setting('app.org_id', true);
  v_grant record;
BEGIN
  SELECT * INTO v_grant FROM registry.on_behalf_request(p_case_id);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_grant.owner_org_id, true);
  RETURN QUERY
  SELECT m.id, c.name, c.nature, v.name, m.name, m.quantity, m.condition_note, m.acquired_on, m.location_note, org.movable_ancestors(m.id)
    FROM org.movables m
    JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
    JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
   WHERE m.org_id = v_grant.owner_org_id AND m.rental_unit_id = v_grant.rental_unit_id AND m.status = 'in_use'
   ORDER BY m.id;
  PERFORM set_config('app.org_id', v_org, true);
END
$$;
REVOKE ALL ON FUNCTION registry.on_behalf_movables(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.on_behalf_movables(text) TO app_rw;

-- ============================================================================
-- 合約的設備附件（fields.equipmentAnnex）。沒有這個鍵的合約（委託管理）不檢查。
-- 每一列：movableId、provider、name（種類名稱）、quantity、repair、note。同一件動產在一份附件只列一次。
-- 產權擁有方的動產只給租賃合約用（#461 定案 D6）。
CREATE FUNCTION org.equipment_annex_ok(p_contract_type text, p_annex jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_annex IS NULL THEN true
    WHEN jsonb_typeof(p_annex) <> 'array' THEN false
    ELSE NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(p_annex) AS e(r)
            WHERE (jsonb_typeof(r) = 'object'
                   AND coalesce(r ->> 'movableId', '') ~ '^[0-9A-HJKMNP-TV-Z]{26}$'
                   AND coalesce(r ->> 'provider', '') IN ('host', 'owner')
                   AND (r ->> 'provider' = 'host' OR p_contract_type = 'lease')
                   AND jsonb_typeof(r -> 'name') = 'string' AND btrim(r ->> 'name') <> ''
                   AND jsonb_typeof(r -> 'quantity') = 'number' AND (r ->> 'quantity') ~ '^[1-9][0-9]{0,3}$'
                   AND coalesce(r ->> 'repair', '') IN ('landlord', 'tenant')
                   AND jsonb_typeof(r -> 'note') = 'string') IS NOT TRUE)
         AND (SELECT count(*) = count(DISTINCT r ->> 'movableId') FROM jsonb_array_elements(p_annex) AS e(r))
  END
$$;
REVOKE ALL ON FUNCTION org.equipment_annex_ok(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.equipment_annex_ok(text, jsonb) TO app_rw;

ALTER TABLE org.contracts ADD CONSTRAINT contracts_equipment_annex_shape
  CHECK (org.equipment_annex_ok(contract_type, fields -> 'equipmentAnnex'));

-- 案件目前合約的設備附件。沒有合約或沒有附件時是空陣列。
-- 以呼叫者的身分執行，RLS 生效。點交與修繕的觸發器共用。
CREATE FUNCTION org.case_equipment_annex(p_org_id text, p_case_id text) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((
    SELECT c.fields -> 'equipmentAnnex'
      FROM org.cases k JOIN org.contracts c ON c.org_id = k.org_id AND c.id = org.case_contract_id(k.org_id, k.id)
     WHERE k.org_id = p_org_id AND k.id = p_case_id), '[]'::jsonb)
$$;
REVOKE ALL ON FUNCTION org.case_equipment_annex(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_equipment_annex(text, text) TO app_rw;

-- ============================================================================
-- 點交的設備列（org.inspection_records.equipment_rows）
-- 草稿的每一次寫入與送出都檢查。送出之後整欄由 org.inspection_records_before_update 凍結。
--   1. 每一列的 movableId 與 provider 必須是案件目前合約附件的同一列。列序號只用來排序與顯示。
--   2. 同一件動產只有一列。
--   3. 退租點交的每一列另有 current（現在的那一件）與 notInUnit（不在這個租賃單位），兩者剛好一個成立。入住點交沒有這兩個鍵。
-- 「現在的那一件」屬不屬於候選集合由應用程式檢查（src/lib/inspection-records/current-movables.ts）：
--   產權擁有方的動產要經 registry.on_behalf_movables 才讀得到。
CREATE FUNCTION org.inspection_rows_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_annex jsonb;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state <> 'draft' THEN
    RETURN NEW;
  END IF;
  IF jsonb_typeof(NEW.equipment_rows) <> 'array' OR jsonb_array_length(NEW.equipment_rows) = 0 THEN
    RETURN NEW;
  END IF;
  v_annex := org.case_equipment_annex(NEW.org_id, NEW.case_id);
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(NEW.equipment_rows) AS e(r)
        WHERE NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_annex) AS a(x)
           WHERE x ->> 'movableId' = r ->> 'movableId' AND x ->> 'provider' = r ->> 'provider')) THEN
    RAISE EXCEPTION '點交的設備列必須來自合約的設備附件' USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) <> count(DISTINCT r ->> 'movableId') FROM jsonb_array_elements(NEW.equipment_rows) AS e(r)) THEN
    RAISE EXCEPTION '點交的設備列不得重複同一件動產' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(NEW.equipment_rows) AS e(r)
        WHERE (CASE WHEN NEW.kind = 'move_out'
                 THEN (jsonb_typeof(r -> 'current') = 'object' AND coalesce(r #>> '{current,movableId}', '') ~ '^[0-9A-HJKMNP-TV-Z]{26}$' AND r -> 'notInUnit' = 'false'::jsonb)
                   OR (r -> 'current' = 'null'::jsonb AND r -> 'notInUnit' = 'true'::jsonb)
                 ELSE NOT (r ? 'current' OR r ? 'notInUnit')
               END) IS NOT TRUE) THEN
    RAISE EXCEPTION '退租點交的每一列必須記現在的那一件，或標成不在這個租賃單位' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_rows_guard() FROM PUBLIC;

CREATE TRIGGER inspection_rows_guard BEFORE INSERT OR UPDATE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_rows_guard();

-- ============================================================================
-- 修繕紀錄的動產編號
-- 可空：沒有選設備附件列的報修沒有動產編號。有選時，編號由附件的那一列決定。
-- 指向的動產可能屬於主辦組織，也可能屬於產權擁有方，所以不建外鍵。
ALTER TABLE org.repair_records ADD COLUMN movable_id text CHECK (movable_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$');

CREATE INDEX repair_records_by_movable ON org.repair_records (org_id, movable_id) WHERE movable_id IS NOT NULL;

-- 新增：沒有選附件列就沒有動產編號。選了，快照的那一列必須與案件目前合約附件的同一列相同，動產編號等於那一列的編號。
-- 修改：動產編號寫入後不得改，不論狀態。
CREATE FUNCTION org.repair_records_movable_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row jsonb;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.movable_id IS DISTINCT FROM OLD.movable_id THEN
      RAISE EXCEPTION '修繕紀錄的動產編號寫入後不得修改';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.annex_row_no IS NULL THEN
    IF NEW.movable_id IS NOT NULL THEN
      RAISE EXCEPTION '沒有選設備附件列的修繕紀錄不得有動產編號' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  v_row := org.case_equipment_annex(NEW.org_id, NEW.case_id) -> NEW.annex_row_no;
  IF v_row IS NULL OR (NEW.annex_row - 'rowNo') IS DISTINCT FROM v_row THEN
    RAISE EXCEPTION '修繕紀錄的設備列必須與合約的設備附件相同' USING ERRCODE = '23514';
  END IF;
  IF NEW.movable_id IS DISTINCT FROM v_row ->> 'movableId' THEN
    RAISE EXCEPTION '修繕紀錄的動產編號必須取自設備附件的那一列' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.repair_records_movable_guard() FROM PUBLIC;

CREATE TRIGGER repair_records_movable_guard BEFORE INSERT OR UPDATE ON org.repair_records
  FOR EACH ROW EXECUTE FUNCTION org.repair_records_movable_guard();
