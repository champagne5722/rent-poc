-- 動產的位置與閘（#510，規格 #461「位置與閘」），與營運資料的唯一限制（ADR-0111 決議 5）。

-- ============================================================================
-- 同一個組織對同一個租賃單位，同時只有一列沒有封存的營運資料。
-- 封存因此只有一個答案：有沒封存的列就是沒封存。#461 的「以最新一列判定封存」不需要。
CREATE UNIQUE INDEX properties_one_active_per_unit ON org.properties (org_id, rental_unit_id) WHERE archived_at IS NULL;

-- 業者接受同一個租賃單位的新申請時，舊申請留下的來源列由新的取代：registry.accept_mandate_request 先封存舊的，再建新的。
-- 舊申請已經無效時，那一列對 app_rw 與 app_owner 都不可見（0085 的政策），所以要有專用的政策才封存得到。
-- 範圍：只有定義者函式的身分（app_owner），只看得到 app.superseded_unit 指定的那一個租賃單位，而且只能改成已封存。
-- app.superseded_unit 只由 accept_mandate_request 在那一個 UPDATE 前後設定與清空。
CREATE POLICY properties_definer_supersede_read ON org.properties FOR SELECT TO app_owner
  USING (
    org_id = current_setting('app.org_id', true)
    AND source_request_id IS NOT NULL
    AND rental_unit_id = nullif(current_setting('app.superseded_unit', true), '')
  );
CREATE POLICY properties_definer_supersede ON org.properties FOR UPDATE TO app_owner
  USING (
    org_id = current_setting('app.org_id', true)
    AND source_request_id IS NOT NULL
    AND rental_unit_id = nullif(current_setting('app.superseded_unit', true), '')
  )
  WITH CHECK (
    org_id = current_setting('app.org_id', true)
    AND source_request_id IS NOT NULL
    AND rental_unit_id = nullif(current_setting('app.superseded_unit', true), '')
    AND archived_at IS NOT NULL
  );

-- ============================================================================
-- 動產的位置。空值是沒有放在任何租賃單位。位置只有一層。
-- 一般欄位，不建外鍵（規格 #461）：外鍵會讓「不存在」與「不是自己的」得到不同的回應。存在性由下面的觸發器檢查。
ALTER TABLE org.movables ADD COLUMN rental_unit_id text CHECK (rental_unit_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$');

CREATE INDEX movables_unit_idx ON org.movables (org_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;

-- registry.caller_may_place_in：呼叫者組織能不能在這個租賃單位往下建。
-- 誰能呼叫：app_rw，在組織脈絡內。沒有組織脈絡回 false。
-- 回什麼：租賃單位是呼叫者組織看得到的（org_holds_unit），而且 org_may_build_on 成立。
--   別的組織的單位、不存在的單位與閘沒開，都是 false，彼此不可區分。
CREATE FUNCTION registry.caller_may_place_in(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.org_holds_unit(p_unit_id)
     AND coalesce((
       SELECT registry.org_may_build_on(nullif(current_setting('app.org_id', true), ''), u.anchor_id)
         FROM registry.rental_units u WHERE u.id = p_unit_id), false)
$$;
REVOKE ALL ON FUNCTION registry.caller_may_place_in(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.caller_may_place_in(text) TO app_rw;

-- org.movable_unit_state：呼叫者組織把動產放進這個租賃單位的結果。觸發器與 TypeScript 共用這一份判定。
-- 以呼叫者的身分執行，營運資料的 RLS 生效。依序比對：
--   not_found        呼叫者組織沒有這個租賃單位的營運資料。不存在與別的組織的，結果相同。必須第一個檢查，
--                    否則閘的結果會洩漏別的組織的物件是否成立（ADR-0028 決議 1）。受託的業者在申請結束或失效之後也是這個結果。
--   archived         營運資料已封存。
--   not_established  物件尚未成立，或所有權已變更。
--   ok               放得進去。
CREATE FUNCTION org.movable_unit_state(p_unit_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = current_setting('app.org_id', true) AND p.rental_unit_id = p_unit_id) THEN 'not_found'
    WHEN NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = current_setting('app.org_id', true) AND p.rental_unit_id = p_unit_id AND p.archived_at IS NULL) THEN 'archived'
    WHEN NOT registry.caller_may_place_in(p_unit_id) THEN 'not_established'
    ELSE 'ok'
  END
$$;
REVOKE ALL ON FUNCTION org.movable_unit_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.movable_unit_state(text) TO app_rw;

-- 位置的閘：新增到租賃單位、移入租賃單位才檢查。
-- 不檢查的寫入：沒有位置、位置沒變（改其他欄位、標記不再使用）、清除位置。搬走的東西不得被卡住。
-- 拆分：新的一筆複製原本那一筆的位置，東西沒有移動，所以不檢查。
CREATE FUNCTION org.movables_location_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
BEGIN
  IF NEW.rental_unit_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.rental_unit_id IS NOT DISTINCT FROM OLD.rental_unit_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.split_from_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM org.movables s WHERE s.org_id = NEW.org_id AND s.id = NEW.split_from_id AND s.rental_unit_id = NEW.rental_unit_id) THEN
    RETURN NEW;
  END IF;

  v_state := org.movable_unit_state(NEW.rental_unit_id);
  IF v_state = 'not_found' THEN
    RAISE EXCEPTION '租賃單位不存在' USING ERRCODE = '23503';
  ELSIF v_state = 'archived' THEN
    RAISE EXCEPTION '租賃單位已封存，不能放進動產' USING ERRCODE = 'PE001';
  ELSIF v_state <> 'ok' THEN
    RAISE EXCEPTION '物件尚未成立，不能把動產放進租賃單位' USING ERRCODE = 'PE001';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movables_location_guard() FROM PUBLIC;

CREATE TRIGGER movables_location_guard BEFORE INSERT OR UPDATE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_location_guard();
