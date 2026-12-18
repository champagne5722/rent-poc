-- 申請的有效判定、業者的可見性與案件連結
--
-- - 有效的唯一判定 registry.request_valid_for_unit，與讀取物件的函式和政策。
-- - 申請與案件的鏡像（registry）、委託標的清單的守門、代操作的委託範圍。

-- ============================================================================
-- 業者接受申請後看得到物件（MIL-210 後半資料段一，spec「業者看得到的內容」，ADR-0029 決議 2、6，ADR-0028 決議 1）。
-- 這是安全核心：它讓業者組織讀到屋主的物件。
--
-- 做法（2026-11-29 的決定）：
--   業者接受申請時，在業者的組織建一列營運資料（org.properties），指向同一個租賃單位。物件仍然只有一筆（全域的錨點與租賃單位）。
--   這一列帶 source_request_id。讀取時檢查申請現在有效，所以申請結束、失效、案件終止或屋主賣掉房子，這一列自動讀不到。不靠寫入。
--   業者自己登錄的列 source_request_id 是空值。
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
--      業者的來源列不是所有權的證明，不能讓它通過這些檢查。讓定義者函式看不到來源列，漏改一個函式也只會讓業者讀不到（fail closed）。
--      需要讓業者讀到的少數函式，改用 registry.org_holds_unit 明確寫出。
--   4. 寫入：app_rw 只能寫 source_request_id 是空值的列。有來源的列只能在 registry.accept_mandate_request 裡建立。
--      政策擋 INSERT 與改成有來源，觸發器 properties_source_guard 擋 UPDATE 與 DELETE，並再驗證一次來源申請。
--   5. 第一版只複製地址、類型、坪數與租賃單位。名稱用地址：org.properties.name 是屋主的自訂名稱（GLOSSARY 的營運資料），
--      spec 寫業者看不到自訂名稱，所以不複製。不複製預設租金與備註。

-- 內部函式：產生 ULID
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

-- 內部函式：屋主在這個租賃單位還有活的所有權節點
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

-- 同一個業者對同一個租賃單位，一份申請最多一列
CREATE UNIQUE INDEX properties_source_per_request
  ON org.properties (org_id, rental_unit_id, source_request_id) WHERE source_request_id IS NOT NULL;

-- app_owner（定義者函式執行時的身分）：只看自己的列，看不到有來源的列。與 org_isolation 相同。
-- 只有 INSERT 例外：能建有來源的列，給 accept_mandate_request 用。觸發器 properties_source_guard 再驗證來源申請。
CREATE POLICY properties_definer_own ON org.properties FOR ALL TO app_owner
  USING (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL)
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NULL);

CREATE POLICY properties_definer_source_insert ON org.properties FOR INSERT TO app_owner
  WITH CHECK (org_id = current_setting('app.org_id', true) AND source_request_id IS NOT NULL);

-- ============================================================================
-- 申請與案件的連結（MIL-239，ADR-0029、ADR-0030）。
-- 安全相關：新的定義者函式跨組織讀寫，還把屋主送出者的姓名與 email 交給業者。
--
--
-- 設計原則：
--   a. 有效的唯一判定仍是 registry.request_valid_for_unit。這一節只改它的「已完成」分支。用到它的函式
--      （sublet_request_valid、caller_request_grants_unit、request_grants_property、practice_co_owner_consent_met、
--      caller_unit_grants、org_may_build_on、org_established_on）都不必改，行為跟著它變。
--   b. 判定只讀 app_rw 寫不到的資料。案件的狀態在 org.cases，是業者自己組織的表，app_rw 能寫。所以判定不直接讀它，
--      讀 registry.request_cases（只有觸發器寫入）。觸發器還擋下兩種作弊：業者不能把已經結束的案件（closed、aborted、terminated、expired）
--      改回進行中，也不能改案件的租賃單位、種類與組織。
--   c. 已完成的申請只看「主要案件」：委託管理申請看委託管理案件，住宅包租申請看包租案件。其下的代管租賃案件與轉租案件不影響申請的有效。
--      主要案件終止後，業者就看不到物件，即使其下還有租賃案件在進行。
--   d. 時間：新函式的 p_now 必須在資料庫時間前後 5 分鐘內。只檢查上限會讓業者傳過去的時間，讓已失效的申請「復活」。
--   e. 取鎖：新函式都先鎖申請列（FOR UPDATE），與接受、結束、收回的順序相同。不取平台鏈與鍵的鎖，所以沒有鎖順序的問題。
--      需要同時取平台鏈與鍵的新函式，一律先取平台鏈（MIL-225 的已知限制）。
--   f. 沒有權限、不存在、不是呼叫者自己的，回應一律相同（not_found 或零列）。

CREATE INDEX cases_source_request ON org.cases (org_id, source_request_id) WHERE source_request_id IS NOT NULL;

-- 鏡像：案件與申請的連結
-- 只有觸發器 cases_source_sync 寫入，app_rw 沒有任何權限。案件刪除時一併刪除。
-- 為什麼要鏡像：request_valid_for_unit 從讀取政策、定義者函式與觸發器等許多脈絡被呼叫，那些脈絡的 app.org_id 不一定是業者。
-- org.cases 有 FORCE RLS，換了脈絡就讀不到。鏡像在 registry，與脈絡無關，也不是呼叫者能直接寫入的資料列。
CREATE TABLE registry.request_cases (
  case_id        text PRIMARY KEY,
  request_id     text NOT NULL REFERENCES registry.mandate_requests (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  case_kind      text NOT NULL CHECK (case_kind IN ('lease', 'management', 'master_lease', 'sublease', 'letting_mandate')),
  state          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX request_cases_by_request ON registry.request_cases (request_id, rental_unit_id);

REVOKE ALL ON registry.request_cases FROM PUBLIC, app_rw;

-- 申請種類與案件種類的對應
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要符合下列其中一列。TypeScript 的鏡像是 requestMayLinkCase（src/lib/mandate-requests/link.ts），兩邊跑同一份案例。
--   委託管理申請：委託管理案件在申請含的單位上；代管租賃案件（business_type = managed）在申請含的單位或業者因為這份申請建的分租單位上。
--   委託租賃申請：委託租賃案件在申請含的單位上。
--   住宅包租申請：包租案件在申請含的單位上；轉租案件在申請含的單位或業者因為這份申請建的分租單位上。
-- p_unit_relation：request_unit（單位是申請含的）或 sublet_unit（單位是業者因為這份申請建的分租單位）。空值（單位與申請無關）一律 false。
CREATE FUNCTION registry.request_case_link_allowed(p_request_kind text, p_case_kind text, p_business_type text, p_unit_relation text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    CASE p_request_kind
      WHEN 'management' THEN
        (p_case_kind = 'management' AND p_business_type IS NULL AND p_unit_relation = 'request_unit')
        OR (p_case_kind = 'lease' AND p_business_type = 'managed' AND p_unit_relation IN ('request_unit', 'sublet_unit'))
      WHEN 'letting_mandate' THEN
        p_case_kind = 'letting_mandate' AND p_business_type IS NULL AND p_unit_relation = 'request_unit'
      WHEN 'master_lease' THEN
        (p_case_kind = 'master_lease' AND p_business_type IS NULL AND p_unit_relation = 'request_unit')
        OR (p_case_kind = 'sublease' AND p_business_type IS NULL AND p_unit_relation IN ('request_unit', 'sublet_unit'))
      ELSE false
    END,
    false)
$$;
REVOKE ALL ON FUNCTION registry.request_case_link_allowed(text, text, text, text) FROM PUBLIC;

-- 申請的主要案件種類：這種案件決定已完成的申請是否仍讓業者看得到物件。
CREATE FUNCTION registry.request_primary_case_kind(p_request_kind text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_request_kind WHEN 'management' THEN 'management' WHEN 'master_lease' THEN 'master_lease' WHEN 'letting_mandate' THEN 'letting_mandate' END
$$;
REVOKE ALL ON FUNCTION registry.request_primary_case_kind(text) FROM PUBLIC;

-- 觸發器：案件的來源申請
-- 7.1 cases_source_guard（BEFORE INSERT OR UPDATE）。這是定義者函式，因為要讀 registry 的表。對所有角色一律生效。
-- INSERT 帶來源申請：
--   必須符合 registry.case_source_ok（申請是這個組織的、現在對這個租賃單位有效、種類與案件種類對應）、案件有租賃單位、狀態是 draft。
--   否則丟 23503，訊息、細節、表與限制名稱與「申請不存在」的外鍵錯誤逐字相同，所以別人的申請、無效的申請與種類不符的回應相同。
--   先對申請列取 FOR SHARE，與結束、收回申請（FOR UPDATE）排隊：申請結束的同時不會建出案件。
-- UPDATE：
--   來源申請不得修改（42501），任何角色。
--   有來源申請的案件，組織、租賃單位、案件種類與業務類型不得修改（42501）。否則業者能把案件改指向別的單位。
--   有來源申請的案件，結束的狀態（closed、aborted、terminated、expired）不得改回別的狀態（42501）。否則業者能讓已結束的案件復活，
--   讓已完成的申請繼續讓業者看得到物件。
-- 案件種類是必填欄位，觸發時一定有值。
CREATE FUNCTION registry.guard_case_source() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.source_request_id IS NULL THEN
      RETURN NEW;
    END IF;
    PERFORM 1 FROM registry.mandate_requests r WHERE r.id = NEW.source_request_id FOR SHARE OF r;
    IF NEW.rental_unit_id IS NOT NULL
       AND NEW.state = 'draft'
       AND registry.case_source_ok(NEW.org_id, NEW.source_request_id, NEW.rental_unit_id, NEW.case_kind, NEW.business_type) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION USING
      ERRCODE = '23503',
      MESSAGE = 'insert or update on table "cases" violates foreign key constraint "cases_source_request_id_fkey"',
      DETAIL = format('Key (source_request_id)=(%s) is not present in table "mandate_requests".', NEW.source_request_id),
      SCHEMA = 'org',
      TABLE = 'cases',
      CONSTRAINT = 'cases_source_request_id_fkey';
  END IF;

  -- UPDATE
  IF OLD.source_request_id IS DISTINCT FROM NEW.source_request_id THEN
    RAISE EXCEPTION '案件的來源申請建立後不得修改' USING ERRCODE = '42501';
  END IF;
  IF OLD.source_request_id IS NOT NULL THEN
    IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id
       OR NEW.case_kind IS DISTINCT FROM OLD.case_kind OR NEW.business_type IS DISTINCT FROM OLD.business_type THEN
      RAISE EXCEPTION '有來源申請的案件不得修改組織、租賃單位、案件種類與業務類型' USING ERRCODE = '42501';
    END IF;
    IF OLD.state IN ('closed', 'aborted', 'terminated', 'expired') AND NEW.state IS DISTINCT FROM OLD.state THEN
      RAISE EXCEPTION '有來源申請的案件結束之後不得改回進行中' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_source() FROM PUBLIC;

CREATE TRIGGER cases_source_guard BEFORE INSERT OR UPDATE ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_source();

-- 標記合約已送出
-- 誰能呼叫：app_rw，在業者組織的脈絡內。營運者脈絡與沒有組織的脈絡一律 42501。不要求有成員（party）：呼叫端是送簽的 route，
--   也可能是簽署服務事件的處理，兩者的脈絡不一定有成員。申請必須是呼叫者組織自己的，所以別的組織呼叫沒有作用。
-- 做什麼：寫 contract_sent_at，讓接受後 30 天沒送約就失效的規則不再適用。只寫第一次，重複呼叫不改值。
-- 檢查（依序）：
--   不在 p_now 的容許範圍（資料庫時間前後 5 分鐘）  22023。
--   申請不是呼叫者組織的，或案件不是這份申請連結的、呼叫者組織的案件：not_found。逐位元相同。
--   案件不是申請的主要案件（委託管理申請的委託管理案件、住宅包租申請的包租案件）：not_primary_case。
--   申請在 p_now 不是已接受（含已失效、已結束、已完成等）：not_accepted。已失效的申請不能靠這個函式復活。
--   已經標記過：already_marked，值不變。
--   案件還沒送簽（狀態不是 signing 或 active）：case_not_sent。草稿案件不能用來延長申請。
--   通過：寫入，回 marked。
-- 為什麼：只有業者能說「合約送出了」，而且必須有一個真的送簽中的案件。案件的狀態讀鏡像 registry.request_cases。
CREATE FUNCTION registry.mark_request_contract_sent(p_request_id text, p_case_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_req   registry.mandate_requests;
  v_case  registry.request_cases;
BEGIN
  PERFORM control.note_demo_write('registry.mark_request_contract_sent', p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.mark_request_contract_sent 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_case FROM registry.request_cases c WHERE c.case_id = p_case_id AND c.request_id = p_request_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.case_kind IS DISTINCT FROM registry.request_primary_case_kind(v_req.kind) THEN
    RETURN QUERY SELECT 'not_primary_case'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'accepted' THEN
    RETURN QUERY SELECT 'not_accepted'::text;
    RETURN;
  END IF;
  IF v_req.contract_sent_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_marked'::text;
    RETURN;
  END IF;
  IF v_case.state NOT IN ('signing', 'active') THEN
    RETURN QUERY SELECT 'case_not_sent'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r SET contract_sent_at = p_now WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'marked'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.mark_request_contract_sent(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mark_request_contract_sent(text, text, timestamp with time zone) TO app_rw;

-- ============================================================================
-- 委託管理案件涵蓋多個租賃單位、清單指向租賃單位、委託人讀清單、讀委託人之前要有告知（MIL-212 資料段一，ADR-0029、ADR-0030）。
-- 安全相關：它讓委託人（屋主）跨組織讀業者的清單，並改已完成的申請對業者的有效判定。
--
--
-- 設計原則：
--   a. 有效的唯一判定仍是 registry.request_valid_for_unit。這一節只改它的「已完成」分支。
--   b. 判定只讀 app_rw 寫不到的資料。清單在 org.contract_mandate_items（業者自己能寫），所以判定不直接讀它，讀鏡像 registry.request_case_units。
--      鏡像只收「來源申請涵蓋的單位」：清單的列即使是業者自己寫的，也必須是 registry.mandate_request_units 裡的單位（屋主送出時寫入，
--      app_rw 沒有權限）。所以業者最多只能讓申請對「申請原本就含的單位」有效，不能擴張到申請之外。
--   c. 不依賴案件狀態一定照流程轉移：鏡像的有效條件仍然要求案件的狀態在進行中，而結束的案件不能復活（cases_source_guard）。
--   d. 新的判定函式與觸發器都不取平台鏈與鍵的鎖。

-- 同一份合約內，一個租賃單位一列（空值不受限）。含 org_id
CREATE UNIQUE INDEX contract_mandate_items_unit ON org.contract_mandate_items (org_id, contract_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;

CREATE INDEX contract_mandate_items_by_unit ON org.contract_mandate_items (rental_unit_id) WHERE rental_unit_id IS NOT NULL;

-- 鏡像：委託管理案件涵蓋的租賃單位
-- 只有觸發器寫入（registry.rebuild_case_units），app_rw 沒有任何權限。案件刪除時（request_cases 的列被刪）一併刪除。
-- 內容：案件「目前合約」的清單裡，同時是來源申請涵蓋的單位。委託管理案件才有列。
CREATE TABLE registry.request_case_units (
  case_id        text NOT NULL REFERENCES registry.request_cases (case_id) ON DELETE CASCADE,
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  request_id     text NOT NULL REFERENCES registry.mandate_requests (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  PRIMARY KEY (case_id, rental_unit_id)
);

CREATE INDEX request_case_units_by_request ON registry.request_case_units (request_id, rental_unit_id);

REVOKE ALL ON registry.request_case_units FROM PUBLIC, app_rw;

-- contract_mandate_items_sync（AFTER INSERT OR UPDATE OR DELETE）：清單改了，鏡像跟著改。
-- 只處理「這份合約是有來源申請的委託管理案件的目前合約」。
CREATE FUNCTION registry.sync_mandate_item_units() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_org      text;
  v_contract text;
  v_case     text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_org := OLD.org_id;
    v_contract := OLD.contract_id;
  ELSE
    v_org := NEW.org_id;
    v_contract := NEW.contract_id;
  END IF;
  FOR v_case IN
    SELECT k.id FROM org.case_documents d JOIN org.cases k ON k.org_id = d.org_id AND k.id = d.case_id
     WHERE d.org_id = v_org AND d.subject_type = 'contract' AND d.subject_id = v_contract
       AND k.case_kind = 'management' AND k.source_request_id IS NOT NULL
  LOOP
    PERFORM registry.rebuild_case_units(v_case);
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_mandate_item_units() FROM PUBLIC;

CREATE TRIGGER contract_mandate_items_sync AFTER INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION registry.sync_mandate_item_units();

-- cases_source_sync（AFTER INSERT OR UPDATE OR DELETE）：維護鏡像 registry.request_cases。
-- 只有有來源申請的案件有鏡像列。案件的狀態改變時同步，案件刪除時刪除。
-- 案件的合約改了，委託管理案件涵蓋單位的鏡像由 org.case_documents 的觸發器重建（0310）。
CREATE FUNCTION registry.sync_case_source() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.source_request_id IS NOT NULL THEN
      DELETE FROM registry.request_cases WHERE case_id = OLD.id;
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.source_request_id IS NOT NULL THEN
      INSERT INTO registry.request_cases (case_id, request_id, org_id, rental_unit_id, case_kind, state)
      VALUES (NEW.id, NEW.source_request_id, NEW.org_id, NEW.rental_unit_id, NEW.case_kind, NEW.state);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.source_request_id IS NOT NULL AND NEW.state IS DISTINCT FROM OLD.state THEN
    UPDATE registry.request_cases SET state = NEW.state WHERE case_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_case_source() FROM PUBLIC;

CREATE TRIGGER cases_source_sync AFTER INSERT OR UPDATE OR DELETE ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.sync_case_source();

-- 內部函式：這份申請現在讓業者看得到這個租賃單位
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合：
--   a. 申請含這個租賃單位。
--   b. 申請在讀取當下（control.clock_now()，網站的身分是資料庫的 now()，種子在交易內得撥時鐘，見 0001）是 accepted 或 completed。接受後 30 天沒送出合約會失效（registry.mandate_request_status_at），
--      declined、withdrawn、ended、失效與還沒接受都是 false。
--   c. 屋主組織在這個租賃單位還有活的節點，物件已成立（owner_holds_unit）。
-- 為什麼：讀取政策、讀取函式與接受都用這一個判定。此函式不看呼叫者是誰，所以不授權給 app_rw。
-- 這是有效的唯一判定，其他函式不各寫一份。
--   已完成的申請，連結的主要案件必須涵蓋這個租賃單位，而且狀態是 signing、active、move_out、settling。
--         draft、closed、aborted、terminated、expired，與找不到連結的案件，一律無效。多個案件涵蓋同一個單位時，一個有效就有效。
-- 已接受的申請照舊。TypeScript 的鏡像是 requestGrantsProperty（src/lib/mandate-requests/grant.ts）。
-- 連結的案件讀 registry.request_cases（只有觸發器寫入），不讀業者自己能寫的 org.cases。
-- 已完成的申請，主要案件涵蓋這個租賃單位的判斷。
--   委託管理案件：這個單位在鏡像 registry.request_case_units 裡（案件目前合約的清單，同時是申請涵蓋的單位）。一個案件涵蓋清單上的每個單位。
--   包租與委託租賃案件：案件記的租賃單位。包租案件有多個標的時，其餘單位也在鏡像裡（0310 的 registry.fill_case_target）。
--   案件的狀態仍然必須是 signing、active、move_out、settling。
-- 已接受的申請照舊：申請含的每個單位都有效。清單上沒有的單位，在合約簽完、申請轉成已完成之後失效。
CREATE FUNCTION registry.request_valid_for_unit(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id AND mu.rental_unit_id = p_unit_id
      CROSS JOIN LATERAL (
        SELECT registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, control.clock_now()) AS s
      ) st
     WHERE r.id = p_request_id
       AND r.owner_org_id IS NOT NULL
       AND (
         st.s = 'accepted'
         OR (
           st.s = 'completed'
           AND EXISTS (
             SELECT 1 FROM registry.request_cases c
              WHERE c.request_id = r.id
                AND c.case_kind = registry.request_primary_case_kind(r.kind)
                AND c.state IN ('signing', 'active', 'move_out', 'settling')
                AND (
                  EXISTS (SELECT 1 FROM registry.request_case_units u WHERE u.case_id = c.case_id AND u.rental_unit_id = p_unit_id)
                  OR (c.case_kind <> 'management' AND c.rental_unit_id = p_unit_id))))
       )
       AND registry.owner_holds_unit(r.owner_org_id, p_unit_id))
$$;
REVOKE ALL ON FUNCTION registry.request_valid_for_unit(text, text) FROM PUBLIC;

-- 兩種申請能不能同時存在於同一個租賃單位（ADR-0106 決議 5）。true 是互斥。
--   委託管理與委託租賃是兩種業務，得交給不同的業者，所以不互斥。
--   包租時屋主已經把租賃單位出租給包租業者，所以和其他種類都互斥。
CREATE FUNCTION registry.request_kinds_conflict(p_existing text, p_new text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_existing = p_new OR p_existing = 'master_lease' OR p_new = 'master_lease'
$$;
REVOKE ALL ON FUNCTION registry.request_kinds_conflict(text, text) FROM PUBLIC;

-- 被佔用的租賃單位
-- 誰能呼叫：內部函式，只有其他定義者函式（submit_mandate_request）呼叫，app_rw 沒有 EXECUTE。
-- 回什麼：租賃單位 ID。只算和正在送出的那一份互斥的種類（request_kinds_conflict）。沒有帶正在送出的那一份時，所有種類都算。來源兩個：
--   1. 進行中的申請：待業者接受，或已接受而且沒失效。
--   2. 有效的委託或包租：屋主自己組織的已完成的申請，而且那份申請現在對這個單位有效。
--      有效的判定只用 registry.request_valid_for_unit：主要案件在進行中、涵蓋這個單位，屋主仍持有物件。
--      案件終止、到期或結案後，單位自動釋放，屋主可以送新的申請。
--      包租與委託租賃向同一家業者續約時不算佔用：新的契約得在到期前先簽好，起日接在舊的迄日之後（ADR-0104 決議 4）。
--      期間有沒有重疊在送簽時檢查（0311 的 case_terms_no_overlap）。
-- 委託管理向同一家業者續約仍然擋下：委託還有效時再收一份申請，兩份有效的委託會讓 registry.on_behalf_mandate 因為「符合的申請不是剛好一份」
--   回零列，業者的代操作與整個代管租賃案件都會被凍結（ADR-0029 決議 9）。
-- 只讀屋主自己組織的申請（owner_org_id = p_owner_org），不跨組織，所以結果不透露別的業者的任何事。
-- p_exclude_request 是屋主正在送出的那一份，不算自己。
CREATE FUNCTION registry.occupied_rental_units(
  p_owner_org       text,
  p_unit_ids        text[],
  p_now             timestamptz,
  p_exclude_request text DEFAULT NULL
) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH mine AS (SELECT q.kind, q.practice_org_id FROM registry.mandate_requests q WHERE q.id = p_exclude_request)
  SELECT DISTINCT u.rental_unit_id
    FROM registry.mandate_request_units u
    JOIN registry.mandate_requests r ON r.id = u.request_id
    LEFT JOIN mine m ON true
    CROSS JOIN LATERAL (
      SELECT registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) AS s
    ) st
   WHERE r.owner_org_id = p_owner_org
     AND u.rental_unit_id = ANY (p_unit_ids)
     AND (p_exclude_request IS NULL OR r.id <> p_exclude_request)
     AND (m.kind IS NULL OR registry.request_kinds_conflict(r.kind, m.kind))
     AND (
       st.s IN ('pending_practice', 'accepted')
       OR (st.s = 'completed'
           AND NOT (m.kind IS NOT NULL AND r.kind = m.kind AND r.kind IN ('master_lease', 'letting_mandate') AND r.practice_org_id = m.practice_org_id)
           AND registry.request_valid_for_unit(r.id, u.rental_unit_id)))
$$;
REVOKE ALL ON FUNCTION registry.occupied_rental_units(text, text[], timestamp with time zone, text) FROM PUBLIC;

-- org_may_build_on：新增分租單位與把動產放進租賃單位（0318）的閘。
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合：
--   a. 物件已成立（registry.anchor_established）。
--   b. p_org 自己的節點已核對，或 p_org 是一份有效的申請的業者，而且申請含的單位在同一個錨點（沿合併鏈走到同一個存續的錨點）。
--      「有效」只用 registry.request_valid_for_unit。
-- 為什麼：業者在受託的物件上能新增分租單位與放自己的動產（MIL-212、#510）。申請無效（結束、失效、賣掉）時第二條路是 false，閘關上。已經建好的列不受影響。
-- p_org 必須是呼叫者自己的組織。org.ownership_nodes 的 RLS 只讓 app.org_id 看到自己的節點，申請的業者也比對 p_org。
CREATE FUNCTION registry.org_may_build_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.org_established_on(p_org, p_anchor_id)
      OR (
        registry.anchor_established(p_anchor_id)
        AND EXISTS (
          SELECT 1
            FROM registry.mandate_requests r
            JOIN registry.mandate_request_units mu ON mu.request_id = r.id
            JOIN registry.rental_units ru ON ru.id = mu.rental_unit_id
           WHERE r.practice_org_id = p_org
             AND registry.anchor_survivor(ru.anchor_id) = registry.anchor_survivor(p_anchor_id)
             AND registry.request_valid_for_unit(r.id, mu.rental_unit_id))
      )
$$;
REVOKE ALL ON FUNCTION registry.org_may_build_on(text, text) FROM PUBLIC;

-- 業者建的分租單位跟著申請失效
-- sublet_request_valid：這份申請現在讓業者看得到這個分租單位。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合：
--   a. 單位是分租單位，記錄的來源申請（created_via_request_id）是 p_request_id。
--   b. 申請含的某個單位與這個分租單位在同一個存續的錨點，而且申請對那個單位有效（request_valid_for_unit）。
-- 為什麼：申請含的是屋主的整戶單位（或屋主自己建的單位），不含業者後來建的分租單位。分租單位的有效性跟著申請對同一個物件的有效性。
CREATE FUNCTION registry.sublet_request_valid(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM registry.rental_units s
      JOIN registry.mandate_request_units mu ON mu.request_id = p_request_id
      JOIN registry.rental_units cu ON cu.id = mu.rental_unit_id
     WHERE s.id = p_unit_id
       AND s.unit_type = 'sublet'
       AND s.created_via_request_id = p_request_id
       AND registry.anchor_survivor(cu.anchor_id) = registry.anchor_survivor(s.anchor_id)
       AND registry.request_valid_for_unit(p_request_id, cu.id))
$$;
REVOKE ALL ON FUNCTION registry.sublet_request_valid(text, text) FROM PUBLIC;

-- 內部函式：呼叫者組織有一份有效的申請含這個租賃單位
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：呼叫者組織（app.org_id）是申請的業者，而且申請有效（request_valid_for_unit）。沒有組織脈絡回 false。
-- 為什麼：讀取函式用它回答「這個組織是不是因為申請而看得到這個單位」。別的組織、不存在的單位、無效的申請都是 false，彼此不可區分。
-- caller_request_grants_unit。
-- 另一條路：呼叫者組織自己建的分租單位，記的來源申請現在有效（sublet_request_valid）。
-- 誰能呼叫：只有其他定義者函式。回什麼：呼叫者組織因為有效的申請而看得到這個單位。別的組織、不存在的單位與無效的申請都是 false，彼此不可區分。
CREATE FUNCTION registry.caller_request_grants_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND (
       EXISTS (
         SELECT 1
           FROM registry.mandate_request_units mu
           JOIN registry.mandate_requests r ON r.id = mu.request_id
          WHERE mu.rental_unit_id = p_unit_id
            AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
            AND registry.request_valid_for_unit(r.id, p_unit_id))
       OR EXISTS (
         SELECT 1
           FROM registry.rental_units s
           JOIN registry.mandate_requests r ON r.id = s.created_via_request_id
          WHERE s.id = p_unit_id
            AND s.created_by_org = nullif(current_setting('app.org_id', true), '')
            AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
            AND registry.sublet_request_valid(r.id, p_unit_id))
     )
$$;
REVOKE ALL ON FUNCTION registry.caller_request_grants_unit(text) FROM PUBLIC;

-- 送簽前提的權源接點
-- caller_unit_grants：呼叫者組織因為哪幾份有效的申請持有這個租賃單位。
-- 誰能呼叫：app_rw，在組織脈絡內。
-- 回什麼：每份有效的申請一列 (request_id, kind)。kind 是 management 或 master_lease。最早接受的在前。
--   單位是申請含的單位（request_valid_for_unit），或呼叫者因為申請建的分租單位（sublet_request_valid）。
--   別的組織、不存在的單位、申請無效（接受之前、結束、失效、屋主賣掉房子），都是零列，逐位元相同。
--   不回屋主、謄本、共有人與別的申請。
-- 為什麼：送簽前提的出租權源種類（mandate_request 與 master_lease）與共有人同意的判定要知道是哪份申請與哪一種。
CREATE FUNCTION registry.caller_unit_grants(p_unit_id text)
RETURNS TABLE (request_id text, kind text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT g.id, g.kind
    FROM (
      SELECT r.id, r.kind, r.accepted_at
        FROM registry.mandate_request_units mu
        JOIN registry.mandate_requests r ON r.id = mu.request_id
       WHERE mu.rental_unit_id = p_unit_id
         AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
         AND registry.request_valid_for_unit(r.id, p_unit_id)
      UNION
      SELECT r.id, r.kind, r.accepted_at
        FROM registry.rental_units s
        JOIN registry.mandate_requests r ON r.id = s.created_via_request_id
       WHERE s.id = p_unit_id
         AND s.created_by_org = nullif(current_setting('app.org_id', true), '')
         AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
         AND registry.sublet_request_valid(r.id, p_unit_id)
    ) g
   WHERE nullif(current_setting('app.org_id', true), '') IS NOT NULL
   ORDER BY g.accepted_at, g.id
$$;
REVOKE ALL ON FUNCTION registry.caller_unit_grants(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.caller_unit_grants(text) TO app_rw;

-- 案件的租賃單位與申請的關係
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：
--   request_unit  單位是申請含的單位，而且申請是 p_org 的，現在對這個單位有效（request_valid_for_unit）。
--   sublet_unit   單位是 p_org 因為這份申請建的分租單位（created_by_org、created_via_request_id），而且現在有效（sublet_request_valid）。
--   空值          其他情況。別人的申請、不存在的申請、申請無效、單位與申請無關，彼此不可區分。
CREATE FUNCTION registry.case_source_relation(p_org text, p_request_id text, p_unit_id text) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
    WHEN p_org IS NULL THEN NULL
    WHEN EXISTS (
           SELECT 1 FROM registry.mandate_requests r JOIN registry.mandate_request_units mu ON mu.request_id = r.id
            WHERE r.id = p_request_id AND r.practice_org_id = p_org AND mu.rental_unit_id = p_unit_id)
         AND registry.request_valid_for_unit(p_request_id, p_unit_id) THEN 'request_unit'
    WHEN EXISTS (
           SELECT 1 FROM registry.mandate_requests r JOIN registry.rental_units s ON s.id = p_unit_id
            WHERE r.id = p_request_id AND r.practice_org_id = p_org AND s.unit_type = 'sublet'
              AND s.created_by_org = p_org AND s.created_via_request_id = r.id)
         AND registry.sublet_request_valid(p_request_id, p_unit_id) THEN 'sublet_unit'
  END
$$;
REVOKE ALL ON FUNCTION registry.case_source_relation(text, text, text) FROM PUBLIC;

-- 讀取政策用：這一列的來源申請現在讓呼叫者看得到
-- 誰能呼叫：app_rw（讀取政策要用，所以必須授權）。任何脈絡都能呼叫，只回 true 或 false。
-- 回什麼：true 需要同時符合：呼叫者組織（app.org_id）是這份申請的業者，而且申請對這個租賃單位有效（request_valid_for_unit）。
--   別的組織拿任何申請 ID 與單位 ID 來問，都得到 false。呼叫者最多只能問出「這是不是我自己的有效申請」。
-- 不得認呼叫者能寫入的資料：申請表 app_rw 沒有任何權限，org.properties.source_request_id 只在接受時由函式寫入，
--   政策只拿它當申請 ID 去問這個函式，真正的判定都在申請與已驗證的鍵。
-- request_grants_property。
-- 回什麼：呼叫者組織（app.org_id）是這份申請的業者，而且申請對這個租賃單位有效。單位有兩種：
--   a. 申請含的單位：request_valid_for_unit。
--   b. 呼叫者自己因為這份申請建的分租單位：sublet_request_valid，而且 created_by_org 是呼叫者。
CREATE FUNCTION registry.request_grants_property(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.mandate_requests r
        WHERE r.id = p_request_id AND r.practice_org_id = nullif(current_setting('app.org_id', true), ''))
     AND (
       registry.request_valid_for_unit(p_request_id, p_unit_id)
       OR (
         EXISTS (
           SELECT 1 FROM registry.rental_units s
            WHERE s.id = p_unit_id AND s.created_by_org = nullif(current_setting('app.org_id', true), ''))
         AND registry.sublet_request_valid(p_request_id, p_unit_id)))
$$;
REVOKE ALL ON FUNCTION registry.request_grants_property(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_grants_property(text, text) TO app_rw;

-- 業者過核對的閘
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

-- 這份申請現在能不能當 p_org 在這個租賃單位上的這種案件的來源。觸發器與預檢共用。
-- 誰能呼叫：只有其他定義者函式與觸發器。
CREATE FUNCTION registry.case_source_ok(p_org text, p_request_id text, p_unit_id text, p_case_kind text, p_business_type text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT p_org IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.mandate_requests r
        WHERE r.id = p_request_id
          AND r.practice_org_id = p_org
          AND registry.request_case_link_allowed(r.kind, p_case_kind, p_business_type, registry.case_source_relation(p_org, r.id, p_unit_id)))
$$;
REVOKE ALL ON FUNCTION registry.case_source_ok(text, text, text, text, text) FROM PUBLIC;

-- 同一個錨點下，呼叫者組織有物件指向的所有單位。來源單位不是呼叫者組織的，回空結果。
-- 物件頁列出「同一產權的單位」，也用來找整戶（後綴 0000）的物件，判斷新增分租單位前要不要警告。
-- get_sibling_units
-- 呼叫者組織自己（沒有來源）的物件列指向的單位，property_id 是物件列的 ID。
-- 多一段：呼叫者因為有效的申請持有的單位（caller_request_grants_unit），property_id 是空值。
--   定義者函式看不到有來源的列，所以呼叫端（物件 repository）自己用 RLS 看得到的列補 property_id。
--   申請無效時申請帶來的列是零列，結果與業者沒有任何單位相同。
-- 來源單位本身必須是呼叫者持有的（自己的列，或因為有效的申請）。別的組織的單位與不存在的單位回零列。
-- 屋主呼叫時，申請帶來的列是零列：業者因為申請建的分租單位只屬於業者，屋主的回應不因為業者做了什麼而改變。
CREATE FUNCTION registry.get_sibling_units(p_unit_id text)
RETURNS TABLE (
  property_id text,
  unit_id     text,
  suffix      text,
  label       text,
  floor       text,
  unit_type   text,
  status      text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT t.property_id, t.unit_id, t.suffix, t.label, t.floor, t.unit_type, t.status
    FROM (
      SELECT p.id AS property_id, u.id AS unit_id, u.suffix, u.label, u.floor, u.unit_type, u.status
        FROM registry.rental_units src
        JOIN registry.rental_units u ON u.anchor_id = src.anchor_id
        JOIN org.properties p        ON p.rental_unit_id = u.id
       WHERE src.id = p_unit_id
         AND EXISTS (SELECT 1 FROM org.properties p0 WHERE p0.rental_unit_id = src.id)
      UNION ALL
      SELECT NULL::text, u.id, u.suffix, u.label, u.floor, u.unit_type, u.status
        FROM registry.rental_units src
        JOIN registry.rental_units u ON u.anchor_id = src.anchor_id
       WHERE src.id = p_unit_id
         AND registry.caller_request_grants_unit(src.id)
         AND registry.caller_request_grants_unit(u.id)
         AND NOT EXISTS (SELECT 1 FROM org.properties p1 WHERE p1.rental_unit_id = u.id)
    ) t
   ORDER BY t.suffix, t.property_id
$$;
REVOKE ALL ON FUNCTION registry.get_sibling_units(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_sibling_units(text) TO app_rw;

-- 內部函式：呼叫者組織看得到這個租賃單位
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：呼叫者組織有自己登錄的物件列指向它（org.properties 的 RLS 在這裡仍然生效，只看得到自己的、沒有來源的列），
--   或者呼叫者組織因為一份有效的申請而看得到它（caller_request_grants_unit）。
-- 為什麼：取代讀取函式原本的 EXISTS (SELECT 1 FROM org.properties ...)，業者在申請有效時多了一條路。
-- 業者沒有自己的所有權節點，所以 registry.get_ownership_roster 對業者回 0 列：業者永遠讀不到遮罩名單、應有部分、登記日期與原因。
-- 共有時業者只需要知道同意是否達標，由 registry.practice_co_owner_consent_met 回布林。
CREATE FUNCTION registry.org_holds_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = p_unit_id)
      OR registry.caller_request_grants_unit(p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.org_holds_unit(text) FROM PUBLIC;

CREATE POLICY properties_app_delete ON org.properties FOR DELETE TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- INSERT 政策。
-- 觸發器先帶入因為申請建的分租單位的來源，政策再檢查帶入的結果：沒有來源，或來源申請現在對這個單位有效。
-- app_rw 不能自己指定來源（觸發器擋下），所以放寬這一條不會讓呼叫端自填來源。
CREATE POLICY properties_app_insert ON org.properties FOR INSERT TO app_rw
  WITH CHECK (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- app_rw：自己的列，加上有來源而且現在有效的列。
-- 誰能讀：呼叫者組織的成員與營運者進入的組織脈絡。有來源的列在申請無效時整列不可見，SELECT、UPDATE、DELETE 都看不到。
-- 誰能寫：INSERT 與 UPDATE 後的列必須沒有來源。看得到的來源列被 UPDATE 或 DELETE 時，由觸發器 properties_source_guard 丟 42501。
CREATE POLICY properties_app_read ON org.properties FOR SELECT TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- 讀取：被合併的物件讀存續物件的鍵
-- 兩方並存之後，後來的一方的錨點併入先前的錨點（merged_into_id），它自己的撞號項目已結案，鍵欄位是空的。
-- 這個函式沿 merged_into_id 走到存續的錨點，鍵、座標與狀態取存續錨點的值，讓後來的一方的物件仍顯示自己的鍵。
-- anchor_id 維持單位自己的錨點：組織表的節點與送件都掛在它，不能換。沒有合併過的錨點，結果就是它自己的值。
-- 誰能呼叫：app_rw，只回呼叫者組織有物件指向的單位。
-- 讀取函式
-- get_anchors_for_units：鍵取錨點自己存的主張。established 是存續錨點是否已成立。anchor_id 維持單位自己的錨點。
-- 讀取函式：業者對有效的來源列讀得到
-- 「呼叫者組織有物件指向這個單位」的條件是 registry.org_holds_unit(u.id)。org_holds_unit 是自己的列，或因為有效的申請而看得到。
-- 申請無效時（接受之前、結束、失效、屋主賣掉房子），回應與「這個單位不存在」逐位元相同：
-- 兩條路都是 false，沒有任何欄位或錯誤能區分原因。
--
-- get_anchors_for_units。established 只描述呼叫者自己看得到的物件。
CREATE FUNCTION registry.get_anchors_for_units(p_unit_ids text[])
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
REVOKE ALL ON FUNCTION registry.get_anchors_for_units(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_anchors_for_units(text[]) TO app_rw;

-- 讀單位資料
-- 回單位自己的欄位，加顯示編碼要用的縣市與鄉鎮編碼。被合併的單位沿 merged_into_id 走到存續單位，
-- 編碼取存續單位所屬錨點的（ADR-0025 決議 12）。完整的舊 ID 解析函式屬 MIL-146，這裡只為顯示編碼走鏈。
-- 待驗證的錨點沒有編碼，兩欄是 NULL。只回呼叫者組織有物件指向的單位。
-- get_unit_details：顯示編碼要用的縣市與鄉鎮市區編碼，直接取存續錨點的欄位。
CREATE FUNCTION registry.get_unit_details(p_unit_ids text[])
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
REVOKE ALL ON FUNCTION registry.get_unit_details(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_unit_details(text[]) TO app_rw;

-- 物件列表依物件分組（MIL-202）。
-- 合併單位時，registry 只在被合併的單位寫 status 與 merged_into_id，單位自己的 anchor_id 不變（ADR-0013 決議 8）。
-- 所以 registry.get_anchors_for_units 對被合併的單位回的仍是它原本的錨點，用錨點分組會把
-- 被合併的單位與存續單位分在兩筆。這個函式沿 merged_into_id 走到存續單位，再沿錨點的 merged_into_id
-- 走到存續錨點，回「單位對存續單位與分組鍵」，讓呼叫端用分組鍵歸組、用存續單位去除重複。
-- 誰能呼叫：app_rw。回傳：p_unit_ids 之中，呼叫者組織看得到的單位。別的組織的單位 ID 與不存在的 ID 得到空結果。
-- 回傳的 survivor_key 與 group_key 是存續單位與存續錨點 ID 的 md5。存續單位可能屬於別的組織，
-- 所以不回原始 ID：呼叫端只能拿來比對相同或不同，拿不到登記庫的 ID。
CREATE FUNCTION registry.get_unit_groups(p_unit_ids text[])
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
REVOKE ALL ON FUNCTION registry.get_unit_groups(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_unit_groups(text[]) TO app_rw;

-- 建案前的預檢
-- 誰能呼叫：app_rw，在組織脈絡內。沒有組織脈絡回 false。
-- 回什麼：只有布林。呼叫者組織（app.org_id）是這份申請的業者，申請現在對這個租賃單位有效，而且申請的種類與案件種類對應。
--   別的組織的申請、不存在的申請、申請無效、種類不對應，一律 false，彼此不可區分。
-- 為什麼：建案的程式在寫入前先問，得到清楚的原因碼。真正的守門是觸發器 cases_source_guard，不靠這個函式。
CREATE FUNCTION registry.request_may_source_case(p_request_id text, p_unit_id text, p_case_kind text, p_business_type text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.case_source_ok(nullif(current_setting('app.org_id', true), ''), p_request_id, p_unit_id, p_case_kind, p_business_type)
$$;
REVOKE ALL ON FUNCTION registry.request_may_source_case(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_may_source_case(text, text, text, text) TO app_rw;

-- 委託人讀清單
-- 誰能讀：目前身分（app.party_id）在這份合約所屬的案件有有效的 mandator 關係。用政策，不新增定義者函式。
-- 範圍：只有「自己是 mandator 的案件」的合約的清單。org.contracts 的 member_read 對 mandator 同樣開放，這裡與它一致，
--   而且同樣用 org.case_relations_of_current_party（INVOKER，只看得到自己的成員列）。
--   業者其他案件的清單、其他委託人的案件的清單，都讀不到。沒有 case_id 的合約（舊資料）也讀不到。
-- 不回：清單表沒有業者的內部備註欄位。委託人讀到的是委託標的（名稱與地址快照、租賃單位、委託範圍）。
CREATE POLICY mandator_read ON org.contract_mandate_items FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM org.contracts c
     WHERE c.org_id = contract_mandate_items.org_id
       AND c.id = contract_mandate_items.contract_id
       AND c.case_id IS NOT NULL
       AND org.case_relations_of_current_party(c.case_id) && ARRAY['mandator']));

-- 屋主補同意。
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡、沒有組織或成員的脈絡、不是屋主組織，一律 42501。
-- 做什麼：屋主對自己已送出的申請，記下同意「申請送出者資料告知」的版本。舊的申請（MIL-239 之前送出）靠它補。
-- 檢查（依序）：
--   p_now 不在資料庫時間前後 5 分鐘內，或 p_version 不是 1 以上的整數  22023。
--   申請不是呼叫者組織（owner_org_id）的：not_found。不存在、別的組織的，逐位元相同。
--   申請沒有送出過（submitted_at 空值）、已結束、未接受、已收回：not_submitted。只有待業者接受、已接受、已完成的申請能補。
--   申請有記錄送出者，而且不是呼叫者的 party：not_submitter。告知的對象是「資料被業者看到的那個人」。
--   通過：寫 principal_notice_version（取較大的一個，不會降版）與 principal_notice_at。申請沒有送出者的（舊的申請）同時記呼叫者為送出者，
--     因為補同意的人就是資料被業者看到的人。回 recorded。
-- 不回：屋主組織與其他成員、業者的任何資料。
-- 為什麼：request_principal 只在有告知版本時回資料。沒有這個函式，舊的申請永遠沒有告知版本。
CREATE FUNCTION registry.record_request_principal_notice(p_request_id text, p_version integer, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
BEGIN
  PERFORM control.note_demo_write('registry.record_request_principal_notice', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.record_request_principal_notice 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_now IS NULL OR p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION '申請 ID、告知版本與時間必須由呼叫端提供，版本必須是 1 以上的整數' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_req.submitted_at IS NULL OR v_req.status NOT IN ('pending_practice', 'accepted', 'completed') THEN
    RETURN QUERY SELECT 'not_submitted'::text;
    RETURN;
  END IF;
  IF v_req.submitted_by_party_id IS NOT NULL AND v_req.submitted_by_party_id <> v_party THEN
    RETURN QUERY SELECT 'not_submitter'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET principal_notice_version = greatest(coalesce(r.principal_notice_version, 0), p_version),
         principal_notice_at = p_now,
         submitted_by_party_id = coalesce(r.submitted_by_party_id, v_party)
   WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'recorded'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.record_request_principal_notice(text, integer, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_request_principal_notice(text, integer, timestamp with time zone) TO app_rw;

-- 業者讀委託人
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡一律 42501（平台營運者不經這條路讀屋主的聯絡方式）。沒有組織脈絡回零列。
-- 回什麼：最多一列 (party_id, display_name, email)，是屋主送出這份申請時的呼叫者。只在下列全部成立時回：
--   a. 申請是呼叫者組織（app.org_id）的。
--   b. 申請現在至少對它含的一個租賃單位有效（request_valid_for_unit）。接受之前、未接受、結束、失效、屋主賣掉所有房子，都不成立。
--   c. 申請有記錄送出者（submitted_by_party_id）。舊的申請沒有，回零列。
-- 別的組織的申請、不存在的申請、申請無效，一律零列，逐位元相同。
-- 不回：屋主組織的 ID 與名稱、屋主組織的其他成員、屋主的其他物件與其他申請。只有送出者這一個人的三項。
-- 為什麼：業者擬約與案件成員需要委託人是誰（spec「業者看得到的內容」）。屋主送出申請時的告知寫明接受後業者會看到姓名與 email
--   （告知類型 request_principal_sharing，src/lib/consent/notices.ts）。
-- 稽核：函式不寫。TypeScript 在同一個交易對業者的鏈寫 request.principal_read（payload 只放申請 ID）。
-- 另一個條件：申請有告知版本（principal_notice_version 不是空值）。沒有時，回應與申請不存在逐位元相同（零列）。
CREATE FUNCTION registry.request_principal(p_request_id text)
RETURNS TABLE (party_id text, display_name text, email text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.request_principal 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p.id, p.display_name, p.email
    FROM registry.mandate_requests r
    JOIN control.parties p ON p.id = r.submitted_by_party_id
   WHERE v_org IS NOT NULL
     AND r.id = p_request_id
     AND r.practice_org_id = v_org
     AND r.principal_notice_version IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = r.id AND registry.request_valid_for_unit(r.id, mu.rental_unit_id));
END
$$;
REVOKE ALL ON FUNCTION registry.request_principal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_principal(text) TO app_rw;

-- registry.request_manager：申請接受時指派的租賃住宅管理人員。
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡 42501。沒有組織脈絡回零列。
-- 回什麼：申請是呼叫者組織的，而且申請現在對至少一個單位有效時，一列 (name, certificate_no, email)：
--   指派的管理人員的姓名、證書字號（年、字、序號連寫）與帳號 email。任職必須仍屬於申請的執業主體，否則零列。
--   別的組織的申請、不存在的申請、申請無效，一律零列，逐位元相同。
-- 為什麼：契約第十五點要印管理人員的姓名、證書字號與電子郵件信箱（公告第 15 點），這三項由平台帶入。
--   管理人員是業者自己組織的人員，業者本來就讀得到他們的姓名與證號（registry.org_employments）。
CREATE FUNCTION registry.request_manager(p_request_id text)
RETURNS TABLE (name text, certificate_no text, email text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.request_manager 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT pa.display_name, p.cert_year || p.cert_word || p.cert_serial, pa.email
    FROM registry.mandate_requests r
    JOIN registry.practitioner_employments e ON e.id = r.manager_employment_id AND e.entity_id = r.entity_id
    JOIN registry.practitioners p ON p.id = e.practitioner_id
    JOIN control.parties pa ON pa.id = p.party_id
   WHERE v_org IS NOT NULL
     AND r.id = p_request_id
     AND r.practice_org_id = v_org
     AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = r.id AND registry.request_valid_for_unit(r.id, mu.rental_unit_id));
END
$$;
REVOKE ALL ON FUNCTION registry.request_manager(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_manager(text) TO app_rw;

-- ============================================================================
-- 代管業者代屋主操作、業者新增的分租單位列入委託標的清單、委託管理終止後通知屋主（MIL-212 資料段二，ADR-0023 決議 4、7，ADR-0029）。
-- 安全相關：它讓代管業者以委託範圍代屋主操作，並放寬業者對自己建的分租單位列的修改。
--
--
-- 設計原則：
--   a. 委託有效的判定只讀 app_rw 寫不到的資料與 registry 的判定函式：申請的狀態（只有定義者函式改）、鏡像 registry.request_cases 與
--      registry.request_case_units（只有觸發器寫）、registry.request_grants_property（申請現在有效，屋主仍持有物件）。
--      委託範圍讀快照 registry.request_mandate_scopes：申請完成的那一刻，由觸發器抄下已完成的合約清單。清單本身（org.contract_mandate_items）
--      是業者自己能寫的表，所以代操作不讀它。另外，申請完成之後清單、案件的目前合約與這份申請的委託管理案件都凍結，保護鏡像與有效判定。
--   b. 規則不對時寧可回「沒有委託」：任何一個條件不成立、有多個案件同時涵蓋同一個單位，都回零列。
--   c. 新函式只回呼叫者組織自己的資料。別人問一律零列或 not_found，與不存在逐位元相同。
--   d. 新函式與觸發器都不取平台鏈與鍵的鎖。

-- 代操作事實的資料來源
-- 1.1 委託範圍的快照 registry.request_mandate_scopes：申請轉成「已完成」的那一刻，把完成的合約清單上每個單位的委託範圍抄下來。
--   只有定義者觸發器 snapshot_mandate_scopes 寫入，app_rw 沒有任何權限。為什麼要抄：清單在 org.contract_mandate_items，是業者自己能寫的表。
--   業者可以在申請完成之後另建一份合約、填上想要的範圍、把案件改指向它（或另建第二個委託管理案件）。代操作的判定讀快照，
--   不讀清單，所以完成之後業者改不了委託範圍。快照每個（申請、單位）只有一列，先寫的為準。
CREATE TABLE registry.request_mandate_scopes (
  request_id     text NOT NULL REFERENCES registry.mandate_requests (id),
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  case_id        text NOT NULL,
  org_id         text NOT NULL REFERENCES control.orgs (id),
  scopes         jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, rental_unit_id)
);

REVOKE ALL ON registry.request_mandate_scopes FROM PUBLIC, app_rw;

-- 誰會觸發：registry.mandate_requests 的狀態轉成 completed（只有 complete_request_for_case 會這樣改）。
-- 做什麼：抄下「申請連結的委託管理案件、案件生效中、目前合約已完成」的清單上，每個在鏡像 registry.request_case_units 裡的單位與它的範圍。
--   只收鏡像裡的單位：它們已經過 contract_mandate_items_guard 驗證，是申請涵蓋的單位或業者因為這份申請建的分租單位。
--   進入業者組織的脈絡讀 org 表，之後還原，所以不論觸發的脈絡是什麼，結果都一樣。
CREATE FUNCTION registry.snapshot_mandate_scopes() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', NEW.practice_org_id, true);
  -- 一個單位只有一個符合的案件時才抄。多個案件同時涵蓋同一個單位時不抄，那個單位沒有委託
  INSERT INTO registry.request_mandate_scopes (request_id, rental_unit_id, case_id, org_id, scopes)
  SELECT NEW.id, q.rental_unit_id, q.case_id, q.org_id, q.scopes
    FROM (
      SELECT i.rental_unit_id, min(k.id) AS case_id, min(k.org_id) AS org_id, (array_agg(i.scopes))[1] AS scopes
        FROM registry.request_cases rc
        JOIN org.cases k ON k.id = rc.case_id AND k.org_id = rc.org_id AND k.case_kind = 'management' AND k.state = 'active'
        JOIN org.contracts ct ON ct.org_id = k.org_id AND ct.id = org.case_contract_id(k.org_id, k.id) AND ct.case_id = k.id AND ct.contract_type = 'management' AND ct.status = 'completed'
        JOIN org.contract_mandate_items i ON i.org_id = k.org_id AND i.contract_id = ct.id AND i.rental_unit_id IS NOT NULL
        JOIN registry.request_case_units u ON u.case_id = k.id AND u.rental_unit_id = i.rental_unit_id
       WHERE rc.request_id = NEW.id AND rc.case_kind = 'management' AND rc.org_id = NEW.practice_org_id
       GROUP BY i.rental_unit_id
      HAVING count(DISTINCT k.id) = 1
    ) q
  ON CONFLICT (request_id, rental_unit_id) DO NOTHING;
  PERFORM set_config('app.org_id', v_prev, true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.snapshot_mandate_scopes() FROM PUBLIC;

CREATE TRIGGER mandate_requests_snapshot_scopes AFTER UPDATE OF status ON registry.mandate_requests
  FOR EACH ROW WHEN (NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' AND NEW.kind = 'management')
  EXECUTE FUNCTION registry.snapshot_mandate_scopes();

-- 申請完成之後，不能再建這份申請的委託管理案件（42501）。否則業者能另建第二個案件，配上自己填的清單，讓申請對清單外的單位也有效。
CREATE FUNCTION registry.guard_primary_case_after_complete() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  -- 沒有來源申請時先返回
  IF NEW.source_request_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.case_kind IN ('management', 'letting_mandate')
     AND EXISTS (SELECT 1 FROM registry.mandate_requests r WHERE r.id = NEW.source_request_id AND r.status = 'completed') THEN
    RAISE EXCEPTION '申請完成之後，不得再建立它的委託案件' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_primary_case_after_complete() FROM PUBLIC;

CREATE TRIGGER cases_primary_after_complete BEFORE INSERT ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.guard_primary_case_after_complete();

-- registry.on_behalf_request（內部）：代管租賃案件依據的那一份委託管理申請。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 代操作的委託範圍（on_behalf_mandate）與唯讀屋主的動產（on_behalf_movables，0322）共用這一份判定，條件寫在下面 on_behalf_mandate 的說明。
-- 回零列，或一列：申請、屋主的組織、租賃單位、完成時快照的委託範圍。屋主的組織業者平常讀不到，對外的函式不得回傳它。
CREATE FUNCTION registry.on_behalf_request(p_case_id text)
RETURNS TABLE (request_id text, owner_org_id text, rental_unit_id text, scopes jsonb)
LANGUAGE plpgsql STABLE
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_unit  text;
  v_found jsonb;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR p_case_id IS NULL THEN
    RETURN;
  END IF;

  SELECT k.rental_unit_id INTO v_unit
    FROM org.cases k
   WHERE k.id = p_case_id AND k.org_id = v_org AND k.case_kind = 'lease' AND k.business_type = 'managed';
  IF v_unit IS NULL THEN
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'owner_org_id', r.owner_org_id, 'scopes', s.scopes)), '[]'::jsonb) INTO v_found
    FROM registry.request_mandate_scopes s
    JOIN registry.mandate_requests r ON r.id = s.request_id AND r.practice_org_id = v_org AND r.kind = 'management'
    JOIN registry.request_cases rc ON rc.case_id = s.case_id AND rc.request_id = s.request_id AND rc.org_id = v_org
                                  AND rc.case_kind = 'management' AND rc.state = 'active'
   WHERE s.org_id = v_org AND s.rental_unit_id = v_unit
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, control.clock_now()) = 'completed'
     AND registry.request_grants_property(r.id, v_unit);
  IF jsonb_array_length(v_found) <> 1 THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_found -> 0 ->> 'request_id', v_found -> 0 ->> 'owner_org_id', v_unit, v_found -> 0 -> 'scopes';
END
$$;
REVOKE ALL ON FUNCTION registry.on_behalf_request(text) FROM PUBLIC;

-- registry.on_behalf_mandate
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡或營運者脈絡回零列）。
-- 參數：呼叫者組織自己的租賃案件 ID。
-- 回什麼：零列，或一列 scopes（委託範圍的原始字串陣列，依字母排序，去重複）。零列代表沒有委託，原因不分。
-- 回一列必須同時成立：
--   - 案件是呼叫者組織的代管租賃案件（case_kind = lease、business_type = managed），有租賃單位。
--   - 完成時的快照有這個單位：申請是呼叫者組織的委託管理申請，已完成，現在對這個單位仍有效（request_grants_property：屋主仍持有物件）。
--   - 快照記的委託管理案件，鏡像現在是 active（結束的案件不能復活，cases_source_guard）。
--   - 符合的申請剛好一份。多於一份時回零列。
-- 為什麼安全：委託範圍來自快照，業者寫不到。業者能寫的只有案件的狀態，而它只能往結束的方向改。
--   租賃案件的單位業者在沒有來源申請時能改，但範圍永遠來自這個單位自己的委託，改單位借不到別的單位的委託以外的東西。
CREATE FUNCTION registry.on_behalf_mandate(p_case_id text)
RETURNS TABLE (scopes text[])
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
           WHEN jsonb_typeof(g.scopes) = 'array'
             THEN ARRAY(SELECT DISTINCT e FROM jsonb_array_elements_text(g.scopes) AS e ORDER BY e)
           ELSE ARRAY[]::text[]
         END
    FROM registry.on_behalf_request(p_case_id) g
$$;
REVOKE ALL ON FUNCTION registry.on_behalf_mandate(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.on_behalf_mandate(text) TO app_rw;

-- 觸發器：清單的列
-- 3.1 contract_mandate_items_guard（BEFORE INSERT OR UPDATE OR DELETE，定義者，因為要讀 registry 的表）。對所有角色一律生效。
-- 只管「合約屬於一個有來源申請的案件」的清單。其他清單（舊資料、沒有案件的合約）不受影響。
-- 該合約的清單：
--   合約不是草稿：INSERT、UPDATE、DELETE 一律 42501。送出之後清單不能再改。
--   INSERT 與 UPDATE：rental_unit_id 必須是來源申請涵蓋的單位（registry.mandate_request_units），而且申請是這個組織的，否則 23514。
--     請求本身不能指定 rental_unit_id：TypeScript 依業者自己的物件列帶入，這裡再驗證一次。
-- 清單的守門觸發器
--
--   a. 申請已完成之後，清單不得新增、修改、刪除（42501）。合約的狀態業者自己能寫，所以不能只看合約狀態。
--      凍結的對象是完成當時的目前合約：案件的目前合約在申請完成之後也不得改（org.case_documents 的守門觸發器，0310）。
--   b. 清單的列可以是業者因為這份申請建的分租單位（registry.rental_units.created_via_request_id）：由屋主在這份合約簽署。
--      分租單位必須是這個組織建的，而且申請現在對它有效（sublet_request_valid）。
-- 申請完成之後新增的分租單位，不能補進已簽的清單。補進去需要增補契約。
CREATE FUNCTION registry.guard_mandate_item() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_org        text;
  v_contract   text;
  v_source     text;
  v_status     text;
  v_req_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.contract_id IS DISTINCT FROM OLD.contract_id THEN
    RAISE EXCEPTION '委託標的清單的列不得改掛到別的合約' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    v_org := OLD.org_id;
    v_contract := OLD.contract_id;
  ELSE
    v_org := NEW.org_id;
    v_contract := NEW.contract_id;
  END IF;
  SELECT k.source_request_id, ct.status, r.status INTO v_source, v_status, v_req_status
    FROM org.contracts ct
    LEFT JOIN org.cases k ON k.org_id = ct.org_id AND k.id = ct.case_id
    LEFT JOIN registry.mandate_requests r ON r.id = k.source_request_id
   WHERE ct.org_id = v_org AND ct.id = v_contract;
  -- 申請完成之後清單凍結。除了看合約所屬的案件，也看「哪個案件把這份合約當目前合約」：業者不能先把合約的案件清成空值再改清單
  IF v_req_status = 'completed' OR EXISTS (
       SELECT 1 FROM org.case_documents d2
         JOIN org.cases k2 ON k2.org_id = d2.org_id AND k2.id = d2.case_id
         JOIN registry.mandate_requests r2 ON r2.id = k2.source_request_id
        WHERE d2.org_id = v_org AND d2.subject_type = 'contract' AND d2.subject_id = v_contract AND r2.status = 'completed') THEN
    RAISE EXCEPTION '委託管理申請完成之後委託標的清單不得修改' USING ERRCODE = '42501';
  END IF;
  IF v_source IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION '合約送出之後委託標的清單不得修改' USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.rental_unit_id IS NULL OR NOT (
         EXISTS (
           SELECT 1 FROM registry.mandate_request_units mu JOIN registry.mandate_requests r ON r.id = mu.request_id
            WHERE mu.request_id = v_source AND mu.rental_unit_id = NEW.rental_unit_id AND r.practice_org_id = NEW.org_id)
         OR EXISTS (
           SELECT 1 FROM registry.rental_units s
            WHERE s.id = NEW.rental_unit_id AND s.unit_type = 'sublet'
              AND s.created_by_org = NEW.org_id AND s.created_via_request_id = v_source
              AND registry.sublet_request_valid(v_source, s.id))) THEN
      RAISE EXCEPTION '委託標的必須是來源申請涵蓋的租賃單位，或業者因為這份申請建的分租單位' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_mandate_item() FROM PUBLIC;

CREATE TRIGGER contract_mandate_items_guard BEFORE INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION registry.guard_mandate_item();

-- 申請完成之後，案件的合約也不得改：由 org.case_documents 的守門觸發器擋下（0310 的 registry.guard_case_document）。

-- 重建一個案件的鏡像。
-- 誰能呼叫：只有觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 做什麼：刪掉這個案件的列，再依「案件目前合約的清單」重寫。案件不是有來源申請的委託管理案件時，什麼都不做。
-- 為什麼讀 org 表：清單與案件的連結只存在那裡。org 表有 FORCE RLS，呼叫者脈絡（app.org_id）不是案件的組織時讀不到，結果是零列，
--   鏡像變空，有效判定關閉（fail closed）。
-- 鏡像
-- 清單上業者因為這份申請建的分租單位也進鏡像。這些單位的有效判定仍走 sublet_request_valid，
-- request_valid_for_unit 不涵蓋它們（它要求單位在 mandate_request_units 裡）。
CREATE FUNCTION registry.rebuild_case_units(p_case_id text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  -- 其他種類的案件，標的由 org.case_targets 的觸發器寫入（0310），這裡不動
  IF NOT EXISTS (SELECT 1 FROM registry.request_cases rc WHERE rc.case_id = p_case_id AND rc.case_kind = 'management') THEN
    RETURN;
  END IF;
  DELETE FROM registry.request_case_units WHERE case_id = p_case_id;
  INSERT INTO registry.request_case_units (case_id, rental_unit_id, request_id, org_id)
  SELECT k.id, i.rental_unit_id, k.source_request_id, k.org_id
    FROM org.cases k
    JOIN org.contract_mandate_items i ON i.org_id = k.org_id AND i.contract_id = org.case_contract_id(k.org_id, k.id)
    JOIN registry.request_cases rc ON rc.case_id = k.id AND rc.request_id = k.source_request_id AND rc.org_id = k.org_id
   WHERE k.id = p_case_id
     AND k.org_id = nullif(current_setting('app.org_id', true), '')
     AND k.case_kind = 'management'
     AND k.source_request_id IS NOT NULL
     AND i.rental_unit_id IS NOT NULL
     AND (
       EXISTS (SELECT 1 FROM registry.mandate_request_units mu WHERE mu.request_id = k.source_request_id AND mu.rental_unit_id = i.rental_unit_id)
       OR EXISTS (
         SELECT 1 FROM registry.rental_units s
          WHERE s.id = i.rental_unit_id AND s.unit_type = 'sublet'
            AND s.created_by_org = k.org_id AND s.created_via_request_id = k.source_request_id));
END
$$;
REVOKE ALL ON FUNCTION registry.rebuild_case_units(text) FROM PUBLIC;

-- 觸發器：有來源的列的寫入。
-- 誰能觸發：任何對 org.properties 的寫入。這是一般（定義者以外）的觸發器函式，current_user 是執行 DML 的角色：
--   應用程式直接寫時是 app_rw，在定義者函式裡寫時是函式的擁有者 app_owner。
-- 做什麼：
--   INSERT 有來源：app_rw 一律丟 42501。其他角色必須是「這份申請的業者組織、申請是 accepted、申請含這個租賃單位」，否則丟 23514。
--   UPDATE：舊列或新列有來源，app_rw 丟 42501（例外見下）。這包括把來源改成空值，與把自己的列改成有來源。
--   DELETE 有來源的列：app_rw 一律丟 42501。
-- 為什麼：政策已擋 INSERT 與改成有來源。這裡再擋「看得到的來源列」的 UPDATE 與 DELETE，並給明確的錯誤，不是靜默的 0 列。
--   超級使用者與 app_owner 的維運操作不受 UPDATE 與 DELETE 的限制（它們看不到來源列，或本來就繞過 RLS）。
-- 業者自己建的分租單位列（registry.rental_units.created_via_request_id）另有規則，只對 app_rw：
--   INSERT：呼叫端不能指定來源。單位是呼叫者因為申請建的分租單位時，資料庫帶入那份申請當來源
--     （registry.created_sublet_request）。這一列的可見性因此跟著申請。
--   UPDATE：把沒有來源的列改指向這種分租單位，丟 42501。否則沒有來源的列能指向它，申請無效後仍然讀得到。
--   UPDATE 有來源的列，只在這種情況放行：新列的來源、組織、ID、租賃單位都不變，而且這個租賃單位是呼叫者因為這份申請建的分租單位。
--     業者因此改得到它的名稱。其他有來源的列（接受時為申請含的單位建的列）仍然不能改。
--   政策另外要求來源申請現在對它有效（request_grants_property）。刪除不放行。
CREATE FUNCTION registry.guard_property_source() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  -- 網站的身分（app_rw）與種子的身分（demo_seeder，app_rw 的成員，ADR-0115）都算「應用程式的寫入」：種子的權限不得大於網站
  v_app boolean := current_user IN ('app_rw', 'demo_seeder');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_app THEN
      IF NEW.source_request_id IS NOT NULL THEN
        RAISE EXCEPTION '有來源的物件只能在接受申請時建立' USING ERRCODE = '42501';
      END IF;
      NEW.source_request_id := registry.created_sublet_request(NEW.rental_unit_id);
      RETURN NEW;
    END IF;
    IF NEW.source_request_id IS NULL THEN
      RETURN NEW;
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
      IF NOT (
        OLD.source_request_id IS NOT NULL
        AND NEW.source_request_id IS NOT DISTINCT FROM OLD.source_request_id
        AND NEW.org_id = OLD.org_id
        AND NEW.id = OLD.id
        AND NEW.rental_unit_id IS NOT DISTINCT FROM OLD.rental_unit_id
        AND registry.created_sublet_request(OLD.rental_unit_id) IS NOT DISTINCT FROM OLD.source_request_id
      ) THEN
        RAISE EXCEPTION '有來源的物件不能修改' USING ERRCODE = '42501';
      END IF;
    END IF;
    IF v_app AND NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id AND registry.created_sublet_request(NEW.rental_unit_id) IS NOT NULL THEN
      RAISE EXCEPTION '因為申請建的分租單位只能由資料庫建立物件列' USING ERRCODE = '42501';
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

CREATE POLICY properties_app_update ON org.properties FOR UPDATE TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  )
  WITH CHECK (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- 擬約時平台帶入的資料（範本 v3 的標示欄與管理人員）
-- registry.request_unit_marks：業者讀申請涵蓋的每個單位的建號與委託人的權利範圍。
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡 42501。沒有組織脈絡回零列。
-- 回什麼：申請是呼叫者組織的，而且申請現在對這個單位有效（request_valid_for_unit）時，每個單位一列：
--   (rental_unit_id, building_no, rights_kind, share_num, share_den)。
--   building_no 是存續錨點的建號（業者本來就讀得到錨點與建號），格式「建號-子號」，沒有子號時只有建號。
--   rights_kind 是 whole（單獨所有，或委託人持有全部）、share（共有，share_num 與 share_den 是委託人自己那一列的應有部分，已約分前的原值）、
--   unknown（沒有所有權部的舊物件，或委託人不在最新的所有權部）。unknown 時兩個數值是空值，契約印「未填」，送簽前檢核擋下。
--   不回其他共有人的姓名、列號與應有部分，也不回他們在不在平台上。
-- 別的組織的申請、不存在的申請、申請無效、不在申請裡的單位，都是零列，逐位元相同。
-- 為什麼：契約的標示（公告應記載事項第二點第一款）要印建號與權利範圍，這兩項由平台核對的資料帶入，業者不能自己填。
--   權利範圍是委託人自己的應有部分，是這份契約的內容，不是第三人的資料。
-- 擬約時平台帶入的標示
-- 業者因為這份申請建的分租單位（現在仍有效，sublet_request_valid）也回一列。
-- 分租單位與申請含的單位在同一個錨點，建號與委託人的權利範圍相同，所以列入清單的分租單位能由平台帶入標示，由屋主簽署。
-- 業者組織專用，只回呼叫者自己的申請，別人問一律零列。
CREATE FUNCTION registry.request_unit_marks(p_request_id text)
RETURNS TABLE (rental_unit_id text, building_no text, rights_kind text, share_num bigint, share_den bigint)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_owner text;
  v_unit  text;
  v_basis jsonb;
  v_anchor record;
BEGIN
  IF nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.request_unit_marks 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL THEN
    RETURN;
  END IF;
  SELECT r.owner_org_id INTO v_owner FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN;
  END IF;
  FOR v_unit IN
    SELECT u.id FROM (
      SELECT mu.rental_unit_id AS id FROM registry.mandate_request_units mu
       WHERE mu.request_id = p_request_id AND registry.request_valid_for_unit(p_request_id, mu.rental_unit_id)
      UNION
      SELECT s.id FROM registry.rental_units s
       WHERE s.unit_type = 'sublet' AND s.created_by_org = v_org AND s.created_via_request_id = p_request_id
         AND registry.sublet_request_valid(p_request_id, s.id)
    ) u
    ORDER BY u.id
  LOOP
    SELECT a.building_no AS b, a.sub_no AS s INTO v_anchor FROM registry.get_anchors_for_units(ARRAY[v_unit]) a LIMIT 1;
    v_basis := registry.co_owner_consent_basis(v_owner, v_unit, ARRAY[]::integer[]);
    rental_unit_id := v_unit;
    building_no := CASE WHEN v_anchor.b IS NULL THEN NULL WHEN v_anchor.s IS NULL OR v_anchor.s = '' THEN v_anchor.b ELSE v_anchor.b || '-' || v_anchor.s END;
    IF v_basis ->> 'status' = 'evaluated' THEN
      IF v_basis ->> 'ownership_type' = 'sole' THEN
        rights_kind := 'whole'; share_num := NULL; share_den := NULL;
      ELSE
        rights_kind := 'share';
        share_num := (v_basis #>> '{signer_row,share_num}')::bigint;
        share_den := (v_basis #>> '{signer_row,share_den}')::bigint;
      END IF;
    ELSE
      rights_kind := 'unknown'; share_num := NULL; share_den := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION registry.request_unit_marks(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_unit_marks(text) TO app_rw;

-- 完成申請
-- 誰能呼叫：同 mark_request_contract_sent。合約完成由簽署服務的事件觸發，處理事件的交易只有組織脈絡，沒有成員。
-- 做什麼：合約全員簽完之後，申請從 accepted 轉成 completed（TypeScript 的 applyTransition 的 complete 事件）。
-- 檢查（依序）：
--   p_now 的容許範圍、not_found、not_primary_case：同 mark_request_contract_sent。
--   申請已經是 completed：already_completed，什麼都不改。
--   申請在 p_now 不是已接受：not_accepted。
--   案件在 org.cases（呼叫者組織自己的列）的狀態不是 active，或案件目前的合約不是 completed（org.contracts.status，全員簽完）：
--     contract_not_completed。
--   通過：status 改 completed，contract_sent_at 還沒寫就補 p_now，回 completed。
-- 為什麼：完成之後，申請的有效改看連結的主要案件（request_valid_for_unit）。業者只要有進行中的主要案件，就繼續看得到物件。
-- 已知限制：合約狀態在 org.contracts，是業者自己組織的表。判定讀它，但它只影響「申請能不能轉成已完成」，
--   轉成已完成之後業者看得到物件的條件仍然是主要案件進行中，而且案件不能從結束的狀態復活（cases_source_guard）。
-- 住宅包租申請與委託租賃申請得分成多件案件（MIL-266、ADR-0106）。申請現在有效的每個租賃單位都有這份申請的案件涵蓋
--   （狀態不是草稿或已中止），才轉成已完成。還有單位沒涵蓋時回 units_pending，申請維持已接受，所有單位照已接受的規則有效，都能擬約。
--   為什麼：第一份簽完就轉成已完成的話，request_valid_for_unit 只認「有進行中主要案件」的單位，其餘單位對業者變成無效，擬不了約。
--   屋主賣掉的單位（申請對它已無效）不計入等待，否則申請永遠不會完成。
-- 委託管理申請：一份合約涵蓋申請的所有單位。
-- 申請維持已接受期間，contract_sent_at 一定已經寫入，所以接受之後 30 天的期限不適用。
-- 已知限制：業者決定不為某些單位擬約時，申請停在已接受，要靠「結束」收尾。
CREATE FUNCTION registry.complete_request_for_case(p_request_id text, p_case_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_req      registry.mandate_requests;
  v_case     registry.request_cases;
  v_state    text;
  v_contract text;
BEGIN
  PERFORM control.note_demo_write('registry.complete_request_for_case', p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.complete_request_for_case 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_case FROM registry.request_cases c WHERE c.case_id = p_case_id AND c.request_id = p_request_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.case_kind IS DISTINCT FROM registry.request_primary_case_kind(v_req.kind) THEN
    RETURN QUERY SELECT 'not_primary_case'::text;
    RETURN;
  END IF;
  IF v_req.status = 'completed' THEN
    RETURN QUERY SELECT 'already_completed'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'accepted' THEN
    RETURN QUERY SELECT 'not_accepted'::text;
    RETURN;
  END IF;

  -- org.cases 與 org.contracts 有 FORCE RLS，呼叫者脈絡是這個組織，所以只看得到自己的列。org_id 再明確比對一次
  SELECT k.state, org.case_contract_id(k.org_id, k.id) INTO v_state, v_contract
    FROM org.cases k WHERE k.id = p_case_id AND k.org_id = v_org AND k.source_request_id = p_request_id;
  IF v_state IS DISTINCT FROM 'active' OR v_contract IS NULL
     OR NOT EXISTS (SELECT 1 FROM org.contracts ct WHERE ct.org_id = v_org AND ct.id = v_contract AND ct.status = 'completed') THEN
    RETURN QUERY SELECT 'contract_not_completed'::text;
    RETURN;
  END IF;

  -- 住宅包租申請與委託租賃申請。還有單位沒有案件涵蓋時，申請維持已接受，讓那些單位仍然能擬約（MIL-266）。
  -- 還在等的單位：申請現在對它有效（屋主仍持有），而且沒有這份申請的包租案件涵蓋它。
  -- 涵蓋：案件狀態不是草稿或已中止。已送簽、生效、已結束的案件都算涵蓋（已送簽的案件靠自己的狀態維持有效）。
  -- 委託管理申請不在這裡等：一份委託管理合約涵蓋申請的所有單位。
  IF v_req.kind IN ('master_lease', 'letting_mandate') AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = p_request_id
          AND registry.request_valid_for_unit(p_request_id, mu.rental_unit_id)
          AND NOT EXISTS (
            SELECT 1 FROM registry.request_cases c
             WHERE c.request_id = p_request_id
               AND c.case_kind = registry.request_primary_case_kind(v_req.kind)
               AND (c.rental_unit_id = mu.rental_unit_id
                    OR EXISTS (SELECT 1 FROM registry.request_case_units u WHERE u.case_id = c.case_id AND u.rental_unit_id = mu.rental_unit_id))
               AND c.state NOT IN ('draft', 'aborted'))) THEN
    -- 合約已經送出並簽完，接受之後 30 天的期限不再適用。沒有標記過送出時在這裡補上，否則申請會在等其他單位時失效
    UPDATE registry.mandate_requests r SET contract_sent_at = coalesce(r.contract_sent_at, p_now) WHERE r.id = p_request_id;
    RETURN QUERY SELECT 'units_pending'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'completed', contract_sent_at = coalesce(r.contract_sent_at, p_now)
   WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'completed'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.complete_request_for_case(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.complete_request_for_case(text, text, timestamp with time zone) TO app_rw;

-- ============================================================================
-- 委託管理的兩則通知（GitHub #252，手冊稽核的「不順 3」與「文字 2」）。
--
-- 1. 業者擬好委託管理合約草稿，而委託人的戶籍地址、通訊地址與聯絡電話還沒填時，通知屋主去填。
--    新函式 registry.notify_mandator_fill_contact，新通知種類 mandate.fill_contact。
-- 2. 委託結束的通知（registry.notify_mandate_ended）指向「結束此案件」。
--    系統已經沒有移交（GLOSSARY「結束此案件」，「後繼案件」2026-11-29 起不再建立）。

-- 同一個案件只有一則「請填資料」通知
-- 資料層保證不重複：不靠函式裡的檢查，也不靠畫面。兩個交易同時呼叫時，唯一鍵讓第二個的 INSERT 什麼都不寫。
-- 案件一次只有一份目前的合約，所以以案件的連結為準。唯一鍵含 org_id（屋主組織）。
CREATE UNIQUE INDEX notifications_mandator_fill_once
  ON org.notifications (org_id, kind, link_path)
  WHERE kind = 'mandate.fill_contact';

-- 通知屋主填委託人資料
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡與營運者脈絡 42501）。
-- 參數：委託管理案件 ID、通知 ID（ULID，由呼叫端產生）。通知的時間是資料庫的 now()，呼叫端不能指定。
-- 回什麼：結果代碼。不回任何資料。
--   notified          寫了一則通知。
--   already_notified  這個案件已經通知過，不再寫。
--   proxy_owner       申請是代辦申請。屋主的帳號沒有人能登入，不通知（三項由屋主在代辦確認頁填，MIL-265）。
--   not_needed        案件目前的合約不是草稿，或三項都已填。
--   not_found         案件不是呼叫者組織的委託管理案件，或沒有來源申請。別的組織、屋主、不存在的案件逐位元相同。
-- 做什麼：為申請的屋主組織寫一則站內通知，收件人是送出申請的人（沒有記錄時是屋主組織全部成員），連結是屋主自己的案件頁，
--   委託人資料的卡片就在那一頁。
-- 為什麼是定義者函式：站內通知只能寫進呼叫者自己的組織，而收件人在屋主組織（與 notify_mandate_ended 同一個做法）。
--   通知內容固定，不含姓名、地址、電話與案件內容。函式不回申請與屋主的任何資料。
CREATE FUNCTION registry.notify_mandator_fill_contact(p_case_id text, p_notification_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_case     registry.request_cases;
  v_owner    text;
  v_party    text;
  v_proxy    boolean;
  v_fields   jsonb;
  v_link     text;
  v_inserted integer;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_mandator_fill_contact 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_case FROM registry.request_cases c
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind = 'management';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT r.owner_org_id, r.submitted_by_party_id, r.proxy_owner IS NOT NULL INTO v_owner, v_party, v_proxy
    FROM registry.mandate_requests r
   WHERE r.id = v_case.request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_proxy THEN
    RETURN QUERY SELECT 'proxy_owner'::text;
    RETURN;
  END IF;

  -- 案件目前的合約必須是草稿，三項至少有一項還沒填
  SELECT c.fields INTO v_fields FROM org.contracts c
   WHERE c.org_id = v_org AND c.contract_type = 'management' AND c.status = 'draft'
     AND c.id = org.case_contract_id(v_org, p_case_id);
  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1 FROM unnest(ARRAY['registeredAddress', 'mailingAddress', 'phone']) AS k(key)
        WHERE btrim(coalesce(v_fields -> 'mandatorContact' ->> k.key, '')) = '') THEN
    RETURN QUERY SELECT 'not_needed'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id;
  PERFORM set_config('app.org_id', v_owner, true);
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_owner, v_party, 'mandate.fill_contact',
          '請填寫委託人資料',
          '代管業者已擬定委託管理合約。請填寫委託人的戶籍地址、通訊地址與聯絡電話。三項填完後，代管業者才能送簽。',
          v_link)
  ON CONFLICT (org_id, kind, link_path) WHERE kind = 'mandate.fill_contact' DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT CASE WHEN v_inserted > 0 THEN 'notified' ELSE 'already_notified' END::text;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_mandator_fill_contact(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_mandator_fill_contact(text, text) TO app_rw;

-- 委託管理終止或到期時通知屋主
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡與營運者脈絡 42501）。
-- 參數：委託管理案件 ID、通知 ID（ULID，由呼叫端產生）。通知的時間是資料庫的 now()，呼叫端不能指定。
-- 回什麼：結果代碼。notified、already_notified、not_found、not_ended。不回任何資料。
-- 做什麼：案件必須是呼叫者組織的委託管理或委託租賃案件，連結申請，鏡像的案件狀態是 terminated 或 expired。
--   為申請的屋主組織寫一則站內通知，收件人是送出申請的人（沒有記錄時是屋主組織全部成員）。同一個案件只通知一次。
-- 為什麼是定義者函式：站內通知只能寫進呼叫者自己的組織，而收件人在屋主組織（與 submit_mandate_request 通知業者同一個做法）。
--   通知內容固定，不含姓名、地址與案件內容。
-- 本文指向「結束此案件」：那是底下進行中的代管租賃案件的出口。
CREATE FUNCTION registry.notify_mandate_ended(p_case_id text, p_notification_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_case    registry.request_cases;
  v_owner   text;
  v_party   text;
  v_link    text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_mandate_ended 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_case FROM registry.request_cases c
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind IN ('management', 'letting_mandate');
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_case.state NOT IN ('terminated', 'expired') THEN
    RETURN QUERY SELECT 'not_ended'::text;
    RETURN;
  END IF;
  SELECT r.owner_org_id, r.submitted_by_party_id INTO v_owner, v_party
    FROM registry.mandate_requests r
   WHERE r.id = v_case.request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id;
  PERFORM set_config('app.org_id', v_owner, true);
  IF EXISTS (SELECT 1 FROM org.notifications n WHERE n.org_id = v_owner AND n.kind = 'mandate.ended' AND n.link_path = v_link) THEN
    PERFORM set_config('app.org_id', v_org, true);
    RETURN QUERY SELECT 'already_notified'::text;
    RETURN;
  END IF;
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_owner, v_party, 'mandate.ended',
          CASE v_case.case_kind WHEN 'management' THEN '委託管理已結束' ELSE '委託租賃已結束' END,
          CASE v_case.case_kind
            WHEN 'management' THEN '受託的業者不能再代你操作。底下有進行中的代管租賃案件時，請在各案件按「結束此案件」。'
            ELSE '經紀業者不能再刊登這個租賃單位，刊登已自動下架。' END,
          v_link);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_mandate_ended(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_mandate_ended(text, text) TO app_rw;
