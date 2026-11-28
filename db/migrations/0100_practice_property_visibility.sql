-- 業者接受申請後看得到物件（MIL-210 後半資料段一，spec「業者看得到的內容」，ADR-0029 決議 2、6，ADR-0028 決議 1）。
-- 由 runner 以 app_owner 執行。這是安全核心：它讓業者組織讀到屋主的物件。
--
-- 做法（主控 2026-11-29 的決定）：
--   業者接受申請時，在業者的組織建一列營運資料（org.properties），指向同一個租賃單位。物件仍然只有一筆（全域的錨點與租賃單位）。
--   這一列帶 source_request_id。讀取時檢查申請現在有效，所以申請結束、失效、案件終止或屋主賣掉房子，這一列自動讀不到。不靠寫入。
--   業者自己登錄的列 source_request_id 是空值，行為不變。
--
-- 設計原則：
--   1. 有效的唯一判定是 registry.request_valid_for_unit。讀取政策、讀取函式、成立判定與接受都呼叫它，不各寫一份。
--      TypeScript 的鏡像是 src/lib/mandate-requests/grant.ts，兩邊跑同一份案例表（grant-cases.ts）。
--   2. 判定只讀 app_rw 寫不到的資料：申請（registry.mandate_requests，app_rw 沒有任何權限）、申請含的租賃單位、
--      已驗證的鍵（registry.verified_ownership_keys）、錨點。不讀 org 表，所以業者不能靠自己寫的資料列讓判定成立。
--      業者端的判定函式再比對申請的 practice_org_id 與呼叫者組織，別的組織猜申請 ID 也只會得到 false。
--   3. org.properties 的讀取政策分兩個角色：
--        app_rw（應用程式，含營運者進入的組織脈絡）：自己的列，加上有來源而且現在有效的列。
--        app_owner（所有定義者函式執行時的身分）：只看自己的列，看不到有來源的列。
--      為什麼：現有的定義者函式（送謄本、補建號、收回登錄申請、營運者判定等）都用「呼叫者組織有物件指向這個單位」當作所有權人的證明。
--      業者的來源列不是所有權的證明，不能讓它通過這些檢查。讓定義者函式看不到來源列，這些函式的行為與以前完全相同，
--      不必逐個改寫，漏改也只會讓業者讀不到（fail closed）。需要讓業者讀到的少數函式，改用 registry.org_holds_unit 明確寫出。
--   4. 寫入：app_rw 只能寫 source_request_id 是空值的列。有來源的列只能在 registry.accept_mandate_request 裡建立。
--      政策擋 INSERT 與改成有來源，觸發器 properties_source_guard 擋 UPDATE 與 DELETE，並再驗證一次來源申請。
--   5. 第一版只複製地址、類型、坪數與租賃單位。名稱用地址：org.properties.name 是屋主的自訂名稱（GLOSSARY 的營運資料），
--      spec 寫業者看不到自訂名稱，所以不複製。不複製預設租金、備註與設備。
--
-- 這份 migration：
--   1. 內部函式 registry.new_ulid：接受時由資料庫產生物件列的 ID。
--   2. 內部函式 registry.owner_holds_unit、registry.request_valid_for_unit、registry.caller_request_grants_unit、registry.org_holds_unit。
--   3. 函式 registry.request_grants_property（讀取政策用）、registry.accepted_unit_verification（業者過核對的閘）。
--   4. org.properties：source_request_id 欄位、讀寫政策、觸發器。
--   5. 重建 registry.accept_mandate_request：接受時建列。
--   6. 重建 registry.get_anchors_for_units、get_unit_details、get_unit_groups：業者對有效的來源列讀得到。
--   7. 重建 registry.org_established_on、submittable_unit_ids、create_sublet_unit：有效的來源列與屋主自己的列判定一致。
--
-- 不改的函式：
--   registry.get_ownership_roster：業者沒有自己的所有權節點，函式本來就回 0 列。來源列對定義者函式不可見，所以業者永遠讀不到
--   遮罩名單、應有部分、登記日期與原因。共有時業者只需要共有人數與同意是否達標，由 MIL-226 的函式提供（registry.practice_co_owner_consent_met）。
--   registry.practice_co_owner_consent_met（0099）：它只看申請的原始狀態是 accepted，不看是否過期。request_valid_for_unit 是比較嚴的判定。
--   之後應改用同一個有效條件，不在這一段改。
--   registry.get_sibling_units：看不到來源列，回空結果，是 fail closed。物件頁的「同一產權的單位」之後由資料段二補。

-- 1. 內部函式：產生 ULID ---------------------------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：26 字元的 Crockford base32，前 10 字是毫秒時間，後 16 字是隨機。符合各表 id 的 CHECK。
-- 為什麼：接受申請時，業者端的呼叫者不知道申請含幾個租賃單位，物件列的 ID 由資料庫產生。
CREATE FUNCTION registry.new_ulid() RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  v_ms       bigint := (extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  v_time     text := '';
  v_rand     text := '';
  v_hex      text := replace(gen_random_uuid()::text, '-', '');
  i          integer;
BEGIN
  FOR i IN 1..10 LOOP
    v_time := substr(v_alphabet, (v_ms % 32)::integer + 1, 1) || v_time;
    v_ms := v_ms / 32;
  END LOOP;
  FOR i IN 1..16 LOOP
    v_rand := v_rand || substr(v_alphabet, (get_byte(decode(substr(v_hex, i * 2 - 1, 2), 'hex'), 0) % 32) + 1, 1);
  END LOOP;
  RETURN v_time || v_rand;
END
$$;
REVOKE ALL ON FUNCTION registry.new_ulid() FROM PUBLIC;

-- 2. 內部函式：屋主在這個租賃單位還有活的所有權節點 --------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合兩項：
--   a. 物件已成立（沿合併鏈走到存續的錨點，成立時間有值）。
--   b. p_owner_org 在單位的錨點，或它的合併鏈上，有活的節點。活的節點是 registry.verified_ownership_keys 有列
--      （節點核對通過時寫入，節點失效時 lapse_ownership_node 刪除，兩者在同一個交易）。
-- 為什麼：屋主把房子賣掉（所有權變更讓屋主的節點失效）時，屋主之前送出的申請不再讓業者看得到物件。
--   讀 verified_ownership_keys 而不讀 org.ownership_nodes：後者有 RLS，定義者函式在業者的脈絡看不到屋主的節點。
CREATE FUNCTION registry.owner_holds_unit(p_owner_org text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, merged_into_id, depth) AS (
    SELECT a.id, a.merged_into_id, 0
      FROM registry.rental_units u JOIN registry.anchors a ON a.id = u.anchor_id
     WHERE u.id = p_unit_id
    UNION ALL
    SELECT n.id, n.merged_into_id, c.depth + 1
      FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  )
  SELECT p_owner_org IS NOT NULL
     AND coalesce((SELECT registry.anchor_established(u.anchor_id) FROM registry.rental_units u WHERE u.id = p_unit_id), false)
     AND EXISTS (SELECT 1 FROM registry.verified_ownership_keys v WHERE v.org_id = p_owner_org AND v.anchor_id IN (SELECT ch.id FROM chain ch))
$$;
REVOKE ALL ON FUNCTION registry.owner_holds_unit(text, text) FROM PUBLIC;

-- 3. 內部函式：這份申請現在讓業者看得到這個租賃單位 ----------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合：
--   a. 申請含這個租賃單位。
--   b. 申請在讀取當下（資料庫的 now()）是 accepted 或 completed。接受後 30 天沒送出合約會失效（registry.mandate_request_status_at），
--      declined、withdrawn、ended、失效與還沒接受都是 false。
--   c. 屋主組織在這個租賃單位還有活的節點，物件已成立（owner_holds_unit）。
-- completed：申請與案件的連結還沒做（org.cases 沒有 request_id），所以先視為有效。連結做好之後，這裡改成看案件：
--   委託管理或包租案件在 signing 或 active 時有效，終止、到期、closed、aborted 後無效。TypeScript 的 requestGrantsProperty 已寫好這條規則。
-- 為什麼：讀取政策、讀取函式與接受都用這一個判定。此函式不看呼叫者是誰，所以不授權給 app_rw。
CREATE FUNCTION registry.request_valid_for_unit(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id AND mu.rental_unit_id = p_unit_id
     WHERE r.id = p_request_id
       AND r.owner_org_id IS NOT NULL
       AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
           IN ('accepted', 'completed')
       AND registry.owner_holds_unit(r.owner_org_id, p_unit_id))
$$;
REVOKE ALL ON FUNCTION registry.request_valid_for_unit(text, text) FROM PUBLIC;

-- 4. 內部函式：呼叫者組織有一份有效的申請含這個租賃單位 ------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：呼叫者組織（app.org_id）是申請的業者，而且申請有效（request_valid_for_unit）。沒有組織脈絡回 false。
-- 為什麼：讀取函式用它回答「這個組織是不是因為申請而看得到這個單位」。別的組織、不存在的單位、無效的申請都是 false，彼此不可區分。
CREATE FUNCTION registry.caller_request_grants_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM registry.mandate_request_units mu
         JOIN registry.mandate_requests r ON r.id = mu.request_id
        WHERE mu.rental_unit_id = p_unit_id
          AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
          AND registry.request_valid_for_unit(r.id, p_unit_id))
$$;
REVOKE ALL ON FUNCTION registry.caller_request_grants_unit(text) FROM PUBLIC;

-- 5. 內部函式：呼叫者組織看得到這個租賃單位 ---------------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：呼叫者組織有自己登錄的物件列指向它（org.properties 的 RLS 在這裡仍然生效，只看得到自己的、沒有來源的列），
--   或者呼叫者組織因為一份有效的申請而看得到它（caller_request_grants_unit）。
-- 為什麼：取代讀取函式原本的 EXISTS (SELECT 1 FROM org.properties ...)，業者在申請有效時多了一條路。
CREATE FUNCTION registry.org_holds_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = p_unit_id)
      OR registry.caller_request_grants_unit(p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.org_holds_unit(text) FROM PUBLIC;

-- 6. 讀取政策用：這一列的來源申請現在讓呼叫者看得到 -----------------------------------------------------------------
-- 誰能呼叫：app_rw（讀取政策要用，所以必須授權）。任何脈絡都能呼叫，只回 true 或 false。
-- 回什麼：true 需要同時符合：呼叫者組織（app.org_id）是這份申請的業者，而且申請對這個租賃單位有效（request_valid_for_unit）。
--   別的組織拿任何申請 ID 與單位 ID 來問，都得到 false。呼叫者最多只能問出「這是不是我自己的有效申請」。
-- 不得認呼叫者能寫入的資料：申請表 app_rw 沒有任何權限，org.properties.source_request_id 只在接受時由函式寫入，
--   政策只拿它當申請 ID 去問這個函式，真正的判定都在申請與已驗證的鍵。
CREATE FUNCTION registry.request_grants_property(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.mandate_requests r
        WHERE r.id = p_request_id AND r.practice_org_id = nullif(current_setting('app.org_id', true), ''))
     AND registry.request_valid_for_unit(p_request_id, p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.request_grants_property(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_grants_property(text, text) TO app_rw;

-- 7. 業者過核對的閘 -----------------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。業者因為一份有效的申請看得到這個租賃單位時回一列，其餘回 0 列。
-- 回什麼：(established, status)。established 是物件已成立，status 是 verified。有效的申請讓兩者必然成立，其他情況回 0 列，
--   不回別的狀態：失敗與待核對由 TypeScript 合成「待核對」（沒有節點的組織本來就是這個結果）。
--   不回謄本、登記名義人、屋主組織、其他共有人、節點 ID。
-- 為什麼：getOwnershipGate 在自己沒有節點時問它。別的組織、不存在的單位、申請無效（接受之前、結束、失效、賣掉）都回 0 列，逐位元相同。
CREATE FUNCTION registry.accepted_unit_verification(p_unit_id text)
RETURNS TABLE (established boolean, status text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT true, 'verified'::text
   WHERE registry.caller_request_grants_unit(p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.accepted_unit_verification(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.accepted_unit_verification(text) TO app_rw;

-- 8. org.properties：來源欄位、政策與觸發器 --------------------------------------------------------------------------
-- source_request_id 空值是組織自己登錄的列。有值是接受申請時建立的列，由申請決定可見性。
-- 外鍵指向 registry，不指向 org 表，不受「外鍵必須含 org_id」的檢查。
ALTER TABLE org.properties ADD COLUMN source_request_id text REFERENCES registry.mandate_requests (id);
-- 同一個業者對同一個租賃單位，一份申請最多一列
CREATE UNIQUE INDEX properties_source_per_request
  ON org.properties (org_id, rental_unit_id, source_request_id) WHERE source_request_id IS NOT NULL;

DROP POLICY org_isolation ON org.properties;

-- 8.1 app_rw：自己的列，加上有來源而且現在有效的列。
-- 誰能讀：呼叫者組織的成員與營運者進入的組織脈絡。有來源的列在申請無效時整列不可見，SELECT、UPDATE、DELETE 都看不到。
-- 誰能寫：INSERT 與 UPDATE 後的列必須沒有來源。看得到的來源列被 UPDATE 或 DELETE 時，由觸發器 properties_source_guard 丟 42501。
CREATE POLICY properties_app_read ON org.properties FOR SELECT TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );
CREATE POLICY properties_app_insert ON org.properties FOR INSERT TO app_rw
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL);
CREATE POLICY properties_app_update ON org.properties FOR UPDATE TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  )
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL);
CREATE POLICY properties_app_delete ON org.properties FOR DELETE TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- 8.2 app_owner（定義者函式執行時的身分）：只看自己的列，看不到有來源的列。與 0003 的 org_isolation 相同。
-- 只有 INSERT 例外：能建有來源的列，給 accept_mandate_request 用。觸發器 properties_source_guard 再驗證來源申請。
CREATE POLICY properties_definer_own ON org.properties FOR ALL TO app_owner
  USING (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL)
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL);
CREATE POLICY properties_definer_source_insert ON org.properties FOR INSERT TO app_owner
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NOT NULL);

-- 8.3 觸發器：有來源的列的寫入。
-- 誰能觸發：任何對 org.properties 的寫入。這是一般（定義者以外）的觸發器函式，current_user 是執行 DML 的角色：
--   應用程式直接寫時是 app_rw，在定義者函式裡寫時是函式的擁有者 app_owner。
-- 做什麼：
--   INSERT 有來源：app_rw 一律丟 42501。其他角色必須是「這份申請的業者組織、申請是 accepted、申請含這個租賃單位」，否則丟 23514。
--   UPDATE：舊列或新列有來源，app_rw 一律丟 42501。這包括把來源改成空值，與把自己的列改成有來源。
--   DELETE 有來源的列：app_rw 一律丟 42501。
-- 為什麼：政策已擋 INSERT 與改成有來源。這裡再擋「看得到的來源列」的 UPDATE 與 DELETE，並給明確的錯誤，不是靜默的 0 列。
--   超級使用者與 app_owner 的維運操作不受 UPDATE 與 DELETE 的限制（它們看不到來源列，或本來就繞過 RLS）。
CREATE FUNCTION registry.guard_property_source() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  -- 超級使用者對 pg_has_role 永遠是 true，所以直接比對角色名稱
  v_app boolean := current_user = 'app_rw';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source_request_id IS NULL THEN
      RETURN NEW;
    END IF;
    IF v_app THEN
      RAISE EXCEPTION '有來源的物件只能在接受申請時建立' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM registry.mandate_requests r JOIN registry.mandate_request_units mu ON mu.request_id = r.id
       WHERE r.id = NEW.source_request_id AND r.practice_org_id = NEW.org_id AND r.status = 'accepted'
         AND mu.rental_unit_id = NEW.rental_unit_id) THEN
      RAISE EXCEPTION '來源申請必須是這個組織已接受的申請，而且含這個租賃單位' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF v_app AND (OLD.source_request_id IS NOT NULL OR NEW.source_request_id IS NOT NULL) THEN
      RAISE EXCEPTION '有來源的物件不能修改' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  ELSE
    IF v_app AND OLD.source_request_id IS NOT NULL THEN
      RAISE EXCEPTION '有來源的物件不能刪除' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_property_source() FROM PUBLIC;
CREATE TRIGGER properties_source_guard BEFORE INSERT OR UPDATE OR DELETE ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_property_source();

-- 9. 業者接受（重建 0087 的 registry.accept_mandate_request，接受時建列）------------------------------------------------
-- 簽名、授權、輸入、回傳、檢查順序與通知都與 0087 逐行相同。差異只有一處：狀態改成 accepted 之後，為申請含的每個租賃單位
-- 在業者的組織建一列營運資料。
-- 建哪些：申請含的租賃單位，在這個時間點申請對它有效（物件已成立，屋主的節點還活著）。不符合的單位不建列，接受仍然成功：
--   業者讀到的與「這個單位不存在」相同。業者組織自己已有物件列指向的單位也不建（它本來就看得到）。
-- 複製什麼：地址、類型、坪數、租賃單位。名稱用地址。不複製預設租金、備註、設備與屋主的自訂名稱。
--   來源是屋主自己組織的列：函式暫時進入屋主組織讀取，立刻回到業者組織（與寫通知相同的做法）。
-- 稽核：函式不寫。route 在同一個交易對業者的鏈寫 property.source_create（payload 只放租賃單位 ID、物件 ID 與申請 ID）。
-- 鎖：先鎖申請列（FOR UPDATE）。不取平台鏈與鍵，所以沒有鎖順序的問題。
CREATE OR REPLACE FUNCTION registry.accept_mandate_request(p_id text, p_manager_employment_id text, p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_role  text;
  v_req   registry.mandate_requests;
  v_units integer;
  v_label text;
  v_unit  record;
  v_src   record;
  v_found boolean;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.accept_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT m.role INTO v_role
    FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
   WHERE m.org_id = v_org AND u.party_id = v_party;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION '只有組織管理員能接受申請' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_manager_employment_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、管理人員、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF p_now > clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'p_now 不得晚於資料庫時間' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'pending_practice' THEN
    RETURN QUERY SELECT 'not_pending'::text;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.practice_licenses l
     WHERE l.entity_id = v_req.entity_id AND l.kind = v_req.kind AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'license_not_verified'::text;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM registry.practitioner_employments m
      JOIN registry.practitioners p ON p.id = m.practitioner_id
      JOIN registry.practice_entities e ON e.id = m.entity_id
     WHERE m.id = p_manager_employment_id
       AND e.org_id = v_org
       AND m.certificate_kind = 'rental_housing_manager'
       AND m.state = 'verified'
       AND p.state = 'verified') THEN
    RETURN QUERY SELECT 'manager_not_eligible'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'accepted', accepted_at = p_now, manager_employment_id = p_manager_employment_id
   WHERE r.id = p_id;

  -- 為每個有效的租賃單位建業者組織的營運資料。request_valid_for_unit 看得到上面剛改的狀態
  FOR v_unit IN SELECT mu.rental_unit_id AS id FROM registry.mandate_request_units mu WHERE mu.request_id = p_id ORDER BY mu.rental_unit_id LOOP
    IF NOT registry.request_valid_for_unit(p_id, v_unit.id) THEN
      CONTINUE;
    END IF;
    -- 業者組織自己已有物件列指向這個單位（org.properties 的 RLS 只讓這裡看到業者自己的、沒有來源的列）
    IF EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = v_unit.id) THEN
      CONTINUE;
    END IF;
    PERFORM set_config('app.org_id', v_req.owner_org_id, true);
    SELECT p.address, p.type, p.size INTO v_src
      FROM org.properties p
     WHERE p.rental_unit_id = v_unit.id
     ORDER BY (p.archived_at IS NOT NULL), p.created_at, p.id
     LIMIT 1;
    v_found := FOUND;
    PERFORM set_config('app.org_id', v_org, true);
    IF NOT v_found THEN
      CONTINUE;
    END IF;
    INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, type, size, source_request_id)
    VALUES (registry.new_ulid(), v_org, v_unit.id, v_src.address, v_src.address, v_src.type, v_src.size, p_id);
  END LOOP;

  SELECT count(*)::integer INTO v_units FROM registry.mandate_request_units u WHERE u.request_id = p_id;
  v_label := CASE v_req.kind WHEN 'management' THEN '委託管理申請' ELSE '住宅包租申請' END;
  PERFORM set_config('app.org_id', v_req.owner_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.owner_org_id, 'request.accepted', '申請已接受',
          '業者接受了你送出的' || v_label || '，含 ' || v_units || ' 個租賃單位。', '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'accepted'::text;
END
$$;

-- 10. 讀取函式：業者對有效的來源列讀得到 -------------------------------------------------------------------------------
-- 三個函式與舊版逐行相同，差異只有一處：「呼叫者組織有物件指向這個單位」的條件，從
--   EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
-- 改成 registry.org_holds_unit(u.id)。org_holds_unit 是自己的列，或因為有效的申請而看得到。
-- 誰能呼叫、回傳的形狀與授權都不變。申請無效時（接受之前、結束、失效、屋主賣掉房子），回應與「這個單位不存在」逐位元相同：
-- 兩條路都是 false，沒有任何欄位或錯誤能區分原因。

-- 10.1 get_anchors_for_units（重建 0088）。established 只描述呼叫者自己看得到的物件。
CREATE OR REPLACE FUNCTION registry.get_anchors_for_units(p_unit_ids text[])
RETURNS TABLE (
  unit_id          text,
  anchor_id        text,
  status           text,
  city_code        text,
  town_code        text,
  section_code     text,
  building_no      text,
  sub_no           text,
  city_name        text,
  town_name        text,
  section_name     text,
  section_sub_name text,
  latitude         double precision,
  longitude        double precision,
  established      boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE own AS (
    SELECT u.id AS unit_id, a.id AS anchor_id, a.merged_into_id
      FROM registry.rental_units u
      JOIN registry.anchors a ON a.id = u.anchor_id
     WHERE u.id = ANY (p_unit_ids)
       AND registry.org_holds_unit(u.id)
  ),
  chain (unit_id, id, merged_into_id, depth) AS (
    SELECT o.unit_id, o.anchor_id, o.merged_into_id, 0 FROM own o
    UNION ALL
    SELECT c.unit_id, n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  survivor AS (
    SELECT DISTINCT ON (unit_id) unit_id, id FROM chain ORDER BY unit_id, depth DESC
  )
  SELECT o.unit_id, o.anchor_id, sa.status, sa.city_code, sa.town_code, sa.section_code, sa.building_no, sa.sub_no,
         ar.city_name, ar.town_name, se.name, se.sub_name, sa.latitude, sa.longitude, (sa.established_at IS NOT NULL)
    FROM own o
    JOIN survivor sv ON sv.unit_id = o.unit_id
    JOIN registry.anchors sa ON sa.id = sv.id
    LEFT JOIN registry.areas ar ON ar.city_code = sa.city_code AND ar.town_code = sa.town_code
    LEFT JOIN registry.sections se
           ON se.city_code = sa.city_code AND se.town_code = sa.town_code AND se.code = sa.section_code
$$;

-- 10.2 get_unit_details（重建 0088）。
CREATE OR REPLACE FUNCTION registry.get_unit_details(p_unit_ids text[])
RETURNS TABLE (
  unit_id           text,
  suffix            text,
  label             text,
  floor             text,
  unit_type         text,
  status            text,
  display_unit_id   text,
  display_city_code text,
  display_town_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (origin, id, merged_into_id, depth) AS (
    SELECT u.id, u.id, u.merged_into_id, 0
      FROM registry.rental_units u
     WHERE u.id = ANY (p_unit_ids)
       AND registry.org_holds_unit(u.id)
    UNION ALL
    SELECT c.origin, n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.rental_units n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  survivor AS (
    SELECT DISTINCT ON (origin) origin, id FROM chain ORDER BY origin, depth DESC
  )
  SELECT u.id, u.suffix, u.label, u.floor, u.unit_type, u.status, s.id, a.city_code, a.town_code
    FROM survivor s
    JOIN registry.rental_units u  ON u.id = s.origin
    JOIN registry.rental_units su ON su.id = s.id
    JOIN registry.anchors a       ON a.id = su.anchor_id
$$;

-- 10.3 get_unit_groups（重建 0082）。
CREATE OR REPLACE FUNCTION registry.get_unit_groups(p_unit_ids text[])
RETURNS TABLE (
  unit_id      text,
  survivor_key text,
  group_key    text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (origin, id, merged_into_id, depth) AS (
    SELECT u.id, u.id, u.merged_into_id, 0
      FROM registry.rental_units u
     WHERE u.id = ANY (p_unit_ids)
       AND registry.org_holds_unit(u.id)
    UNION ALL
    SELECT c.origin, n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.rental_units n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  survivor AS (
    SELECT DISTINCT ON (origin) origin, id FROM chain ORDER BY origin, depth DESC
  ),
  anchor_chain (origin, id, merged_into_id, depth) AS (
    SELECT s.origin, a.id, a.merged_into_id, 0
      FROM survivor s
      JOIN registry.rental_units su ON su.id = s.id
      JOIN registry.anchors a       ON a.id = su.anchor_id
    UNION ALL
    SELECT c.origin, n.id, n.merged_into_id, c.depth + 1
      FROM anchor_chain c
      JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  anchor_survivor AS (
    SELECT DISTINCT ON (origin) origin, id FROM anchor_chain ORDER BY origin, depth DESC
  )
  SELECT s.origin, md5(s.id), md5(x.id)
    FROM survivor s
    JOIN anchor_survivor x ON x.origin = s.origin
$$;

-- 11. 成立判定與建立的閘（重建 0091）：有效的來源列與屋主自己的列一致 ------------------------------------------------------
-- 11.1 org_established_on：判定的唯一來源。
-- 與 0091 相同，多一條路：p_org 因為一份有效的申請含這個錨點上的租賃單位而看得到物件，也算成立。
--   條件是物件已成立（anchor_established），加上 p_org 自己的節點已核對，或 p_org 有有效的來源申請。
--   申請無效（結束、失效、賣掉）時第二條路是 false，閘關上，業者不能再新增分租單位與設備。已經建好的列不受影響。
-- p_org 必須是呼叫者自己的組織，與 0091 相同。
CREATE OR REPLACE FUNCTION registry.org_established_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND (
       EXISTS (
         SELECT 1 FROM org.ownership_nodes n
          WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'verified')
       OR EXISTS (
         SELECT 1
           FROM registry.mandate_requests r
           JOIN registry.mandate_request_units mu ON mu.request_id = r.id
           JOIN registry.rental_units ru ON ru.id = mu.rental_unit_id
          WHERE r.practice_org_id = p_org
            AND ru.anchor_id = p_anchor_id
            AND registry.request_valid_for_unit(r.id, mu.rental_unit_id))
     )
$$;
REVOKE ALL ON FUNCTION registry.org_established_on(text, text) FROM PUBLIC;

-- 11.2 submittable_unit_ids（重建 0091）。
-- 與 0091 相同，多一段：呼叫者組織因為有效的申請而看得到的租賃單位也列入，與 org_established_on 一致。
-- 這個函式只回答「能不能列為可送出申請的單位」。送出申請的函式只有屋主組織能呼叫（0090），業者列入不會讓業者送出任何東西。
CREATE OR REPLACE FUNCTION registry.submittable_unit_ids(p_unit_ids text[])
RETURNS SETOF text
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.submittable_unit_ids 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT DISTINCT p.rental_unit_id
    FROM org.properties p
    JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
   WHERE (p_unit_ids IS NULL OR p.rental_unit_id = ANY (p_unit_ids))
     AND p.archived_at IS NULL
     AND registry.org_established_on(v_org, ru.anchor_id)
  UNION
  SELECT mu.rental_unit_id
    FROM registry.mandate_request_units mu
    JOIN registry.mandate_requests r ON r.id = mu.request_id
   WHERE r.practice_org_id = v_org
     AND (p_unit_ids IS NULL OR mu.rental_unit_id = ANY (p_unit_ids))
     AND registry.request_valid_for_unit(r.id, mu.rental_unit_id);
END
$$;
REVOKE ALL ON FUNCTION registry.submittable_unit_ids(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submittable_unit_ids(text[]) TO app_rw;

-- 11.3 create_sublet_unit（重建 0091）。
-- 與 0091 逐行相同，差異只有一處：來源單位的歸屬檢查，從 EXISTS (SELECT 1 FROM org.properties ...) 改成 registry.org_holds_unit(u.id)。
-- 業者在受託的物件上新增分租單位（MIL-212 條件 13）：申請有效時能，其餘與別人的單位一樣得到 P0002。
-- 閘照 0091：registry.org_established_on(v_org, v_anchor) 為 false 丟 PE001，申請無效時就是這個結果。
CREATE OR REPLACE FUNCTION registry.create_sublet_unit(
  p_source_unit_id text,
  p_new_unit_id    text,
  p_label          text,
  p_floor          text DEFAULT NULL
)
RETURNS TABLE (anchor_id text, unit_id text, suffix text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org           text := nullif(current_setting('app.org_id', true), '');
  v_anchor        text;
  v_anchor_status text;
  v_unit_status   text;
  v_label         text := btrim(coalesce(p_label, ''));
  v_floor         text := nullif(btrim(coalesce(p_floor, '')), '');
  v_next          integer;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_sublet_unit 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.status, u.status INTO v_anchor, v_anchor_status, v_unit_status
    FROM registry.rental_units u
    JOIN registry.anchors a ON a.id = u.anchor_id
   WHERE u.id = p_source_unit_id
     AND registry.org_holds_unit(u.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租賃單位不存在' USING ERRCODE = 'P0002';
  END IF;
  IF v_anchor_status NOT IN ('pending_verification', 'keyed') OR v_unit_status <> 'active' THEN
    RAISE EXCEPTION '產權已合併或停用，不能新增分租單位' USING ERRCODE = '55000';
  END IF;
  IF NOT registry.org_established_on(v_org, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位' USING ERRCODE = 'PE001';
  END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN
    RAISE EXCEPTION '房號必須是 1 到 40 個字' USING ERRCODE = '22023';
  END IF;
  IF v_floor IS NOT NULL AND char_length(v_floor) > 20 THEN
    RAISE EXCEPTION '樓層不得超過 20 個字' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(max(u.suffix::integer), 0) + 1 INTO v_next
    FROM registry.rental_units u
   WHERE u.anchor_id = v_anchor;
  IF v_next > 9999 THEN
    RAISE EXCEPTION '這個產權的單位後綴已用完' USING ERRCODE = '54000';
  END IF;

  INSERT INTO registry.rental_units (id, anchor_id, suffix, label, floor, unit_type, status)
  VALUES (p_new_unit_id, v_anchor, lpad(v_next::text, 4, '0'), v_label, v_floor, 'sublet', 'active');

  RETURN QUERY SELECT v_anchor, p_new_unit_id, lpad(v_next::text, 4, '0');
END
$$;
REVOKE ALL ON FUNCTION registry.create_sublet_unit(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_sublet_unit(text, text, text, text) TO app_rw;
