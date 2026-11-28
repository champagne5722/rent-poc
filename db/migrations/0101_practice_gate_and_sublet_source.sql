-- 業者的閘與權源接點（MIL-210 後半資料段二，ADR-0029、ADR-0028 決議 1）。
-- 由 runner 以 app_owner 執行。這是安全相關的修改：它改業者能不能在受託的物件上往下建，並補資料段一（0100）留下的兩個缺口。
--
-- 這份 migration 做七件事：
--   1. 把 registry.org_established_on 與 registry.submittable_unit_ids 改回 0091 的語意：自己的節點已核對。屋主能送出申請的單位只認自己的節點。
--   2. 新增 registry.org_may_build_on：新增分租單位與設備的閘。自己的節點已核對，或有效的申請涵蓋這個錨點。
--      create_sublet_unit 與 guard_property_build 改用它。逐一核對過三個呼叫點：
--        a. submittable_unit_ids  → org_established_on（屋主送出申請，只認自己的節點）。
--        b. create_sublet_unit    → org_may_build_on（新增分租單位）。
--        c. guard_property_build  → org_may_build_on（直接寫 org.properties 的設備與分租單位）。
--   3. 守門觸發器補洞：app_rw 新增或改指向的物件列，那個租賃單位必須是這個組織自己建的。
--      registry.rental_units 新增 created_by_org，create_pending_anchor 與 create_sublet_unit 寫入。舊資料沒有這一欄時，用「這個組織在那個錨點有節點」判定。
--   4. 業者建的分租單位跟著申請失效：registry.rental_units 新增 created_via_request_id。業者建的分租單位列記來源申請，
--      讀取政策與 0100 的來源列相同。申請無效後，業者讀不到這一列，也讀不到它的錨點。
--   5. registry.practice_co_owner_consent_met（0099）改用 registry.request_valid_for_unit。簽名不變。
--   6. 送簽前提的權源種類接點：registry.caller_unit_grants（呼叫者因為哪幾份有效的申請持有這個單位）、registry.request_kinds_of。
--   7. registry.get_sibling_units：業者看得到自己因為申請而持有的單位。
--
-- 取鎖：這份 migration 的函式都不取平台鏈與鍵的鎖。create_sublet_unit 只鎖錨點列（與 0091 相同）。
--   需要同時取平台鏈與鍵的新函式，一律先取平台鏈（MIL-225 的已知限制）。
--
-- 判定「有效」只用 registry.request_valid_for_unit。分租單位的判定（registry.sublet_request_valid）也呼叫它，不另寫一套條件。
-- 新的判定都不認呼叫者自己能寫入的資料列：
--   - 申請、申請含的單位、已驗證的鍵、錨點與租賃單位：app_rw 沒有權限，只有定義者函式寫入。
--   - registry.rental_units.created_by_org 與 created_via_request_id：只由 create_pending_anchor 與 create_sublet_unit 寫入。
--   - 舊資料的補判定讀 org.ownership_nodes，只認非待驗證的節點。app_rw 只能新增待驗證的節點（0079），轉移只由定義者函式執行，所以呼叫者寫不出來。
--     這一條只用在 created_by_org 是空值的舊單位，新單位一律有 created_by_org，補判定不適用。

-- 1. 欄位 ----------------------------------------------------------------------------------------------------------
-- created_by_org：建這個租賃單位的組織。create_pending_anchor（整戶單位）與 create_sublet_unit（分租單位）寫入。舊資料是空值，不回填。
-- created_via_request_id：業者因為這份申請在受託的物件上建了這個分租單位。屋主自己建的與舊資料是空值。
ALTER TABLE registry.rental_units ADD COLUMN created_by_org text REFERENCES control.orgs (id);
ALTER TABLE registry.rental_units ADD COLUMN created_via_request_id text REFERENCES registry.mandate_requests (id);
ALTER TABLE registry.rental_units ADD CONSTRAINT rental_units_via_request_needs_org
  CHECK (created_via_request_id IS NULL OR created_by_org IS NOT NULL);
CREATE INDEX rental_units_created_via_request ON registry.rental_units (created_via_request_id) WHERE created_via_request_id IS NOT NULL;

-- 2. create_pending_anchor（重建 0003）---------------------------------------------------------------------------
-- 與 0003 逐行相同，差異只有一處：整戶單位寫入 created_by_org，值取自 app.org_id，呼叫端不能指定。
CREATE OR REPLACE FUNCTION registry.create_pending_anchor(
  p_anchor_id          text,
  p_unit_id            text,
  p_address            text,
  p_address_normalized text DEFAULT NULL,
  p_latitude           double precision DEFAULT NULL,
  p_longitude          double precision DEFAULT NULL
)
RETURNS TABLE (anchor_id text, unit_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_pending_anchor 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  INSERT INTO registry.anchors (id, status, address, address_normalized, latitude, longitude)
  VALUES (p_anchor_id, 'pending_verification', p_address, p_address_normalized, p_latitude, p_longitude);

  INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org)
  VALUES (p_unit_id, p_anchor_id, '0000', 'whole', v_org);

  RETURN QUERY SELECT p_anchor_id, p_unit_id;
END
$$;

-- 3. 改回 0091 的判定，加上新的閘 ---------------------------------------------------------------------------------
-- 3.1 org_established_on：與 0091 逐行相同。自己的節點已核對，而且物件已成立。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 為什麼：資料段一把申請放進這個函式，submittable_unit_ids 因此多列了業者的單位。它的語意是「屋主能送出申請的單位」，只認自己的節點。
CREATE OR REPLACE FUNCTION registry.org_established_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND EXISTS (
       SELECT 1 FROM org.ownership_nodes n
        WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'verified')
$$;
REVOKE ALL ON FUNCTION registry.org_established_on(text, text) FROM PUBLIC;

-- 3.2 org_may_build_on：新增分租單位與設備的閘。
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合：
--   a. 物件已成立（registry.anchor_established）。
--   b. p_org 自己的節點已核對，或 p_org 是一份有效的申請的業者，而且申請含的單位在同一個錨點（沿合併鏈走到同一個存續的錨點）。
--      「有效」只用 registry.request_valid_for_unit。
-- 為什麼：業者在受託的物件上能新增分租單位與設備（MIL-212）。申請無效（結束、失效、賣掉）時第二條路是 false，閘關上。已經建好的列不受影響。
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

-- 3.3 submittable_unit_ids：與 0091 逐行相同，只認自己的節點。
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
     AND registry.org_established_on(v_org, ru.anchor_id);
END
$$;
REVOKE ALL ON FUNCTION registry.submittable_unit_ids(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submittable_unit_ids(text[]) TO app_rw;

-- 4. 業者建的分租單位跟著申請失效 ------------------------------------------------------------------------------------
-- 4.1 sublet_request_valid：這份申請現在讓業者看得到這個分租單位。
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

-- 4.2 caller_request_grants_unit（重建 0100）。
-- 與 0100 相同，多一條路：呼叫者組織自己建的分租單位，記的來源申請現在有效（sublet_request_valid）。
-- 誰能呼叫：只有其他定義者函式。回什麼：呼叫者組織因為有效的申請而看得到這個單位。別的組織、不存在的單位與無效的申請都是 false，彼此不可區分。
CREATE OR REPLACE FUNCTION registry.caller_request_grants_unit(p_unit_id text) RETURNS boolean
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

-- 4.3 request_grants_property（重建 0100）。
-- 誰能呼叫：app_rw（讀取政策要用，所以必須授權）。任何脈絡都能呼叫，只回 true 或 false。
-- 回什麼：呼叫者組織（app.org_id）是這份申請的業者，而且申請對這個租賃單位有效。單位有兩種：
--   a. 申請含的單位：request_valid_for_unit。
--   b. 呼叫者自己因為這份申請建的分租單位：sublet_request_valid，而且 created_by_org 是呼叫者。
-- 別的組織拿任何申請 ID 與單位 ID 來問，都得到 false。呼叫者最多只能問出「這是不是我自己的有效申請」。
CREATE OR REPLACE FUNCTION registry.request_grants_property(p_request_id text, p_unit_id text) RETURNS boolean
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

-- 4.4 create_sublet_unit（重建 0100）。
-- 與 0100 逐行相同，差異有三處：
--   a. 閘改用 org_may_build_on（自己的節點已核對，或有效的申請涵蓋這個錨點）。
--   b. 新單位寫 created_by_org（呼叫者組織）。
--   c. 呼叫者自己的節點沒有核對、靠申請持有時，寫 created_via_request_id：建立當下那份有效的申請（最早接受的一份）。
--      呼叫者自己的節點已核對時是空值，這個分租單位是呼叫者自己的，不跟著任何申請。
-- 誰能呼叫：app_rw，在組織脈絡內，與 0100 相同。申請無效時，來源單位對業者不可見，與別人的單位一樣得到 P0002。
-- 被擋時什麼都沒寫：閘在鎖錨點之後、驗房號、取號與新增單位之前。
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
  v_via           text;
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
  IF NOT registry.org_may_build_on(v_org, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位' USING ERRCODE = 'PE001';
  END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN
    RAISE EXCEPTION '房號必須是 1 到 40 個字' USING ERRCODE = '22023';
  END IF;
  IF v_floor IS NOT NULL AND char_length(v_floor) > 20 THEN
    RAISE EXCEPTION '樓層不得超過 20 個字' USING ERRCODE = '22023';
  END IF;

  -- 自己的節點已核對：分租單位是自己的。否則靠申請，記建立當下有效的那一份（多份時取最早接受的）
  IF NOT registry.org_established_on(v_org, v_anchor) THEN
    SELECT r.id INTO v_via
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id
      JOIN registry.rental_units ru ON ru.id = mu.rental_unit_id
     WHERE r.practice_org_id = v_org
       AND registry.anchor_survivor(ru.anchor_id) = registry.anchor_survivor(v_anchor)
       AND registry.request_valid_for_unit(r.id, mu.rental_unit_id)
     ORDER BY r.accepted_at, r.id
     LIMIT 1;
  END IF;

  SELECT coalesce(max(u.suffix::integer), 0) + 1 INTO v_next
    FROM registry.rental_units u
   WHERE u.anchor_id = v_anchor;
  IF v_next > 9999 THEN
    RAISE EXCEPTION '這個產權的單位後綴已用完' USING ERRCODE = '54000';
  END IF;

  INSERT INTO registry.rental_units (id, anchor_id, suffix, label, floor, unit_type, status, created_by_org, created_via_request_id)
  VALUES (p_new_unit_id, v_anchor, lpad(v_next::text, 4, '0'), v_label, v_floor, 'sublet', 'active', v_org, v_via);

  RETURN QUERY SELECT v_anchor, p_new_unit_id, lpad(v_next::text, 4, '0');
END
$$;
REVOKE ALL ON FUNCTION registry.create_sublet_unit(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_sublet_unit(text, text, text, text) TO app_rw;

-- 4.5 created_sublet_request：呼叫者自己因為哪份申請建了這個分租單位。
-- 誰能呼叫：app_rw（觸發器 properties_source_guard 在 app_rw 的身分下呼叫，所以必須授權）。
-- 回什麼：單位是呼叫者組織（app.org_id）自己建的，而且建的時候靠申請持有，回那份申請的 ID。其餘一律回空值：
--   別的組織建的、屋主自己建的、整戶單位、舊資料、不存在的單位，彼此不可區分。
--   不看申請現在有沒有效：有效性由讀取政策判定。
-- 為什麼：業者新增分租單位的物件列，來源由資料庫帶入，呼叫端不能指定（INSERT 帶來源會被觸發器擋下）。
CREATE FUNCTION registry.created_sublet_request(p_unit_id text) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT u.created_via_request_id
    FROM registry.rental_units u
   WHERE u.id = p_unit_id
     AND nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND u.created_by_org = nullif(current_setting('app.org_id', true), '')
$$;
REVOKE ALL ON FUNCTION registry.created_sublet_request(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.created_sublet_request(text) TO app_rw;

-- 5. 守門觸發器補洞 ---------------------------------------------------------------------------------------------------
-- 5.1 caller_created_unit：這個租賃單位是呼叫者組織自己建的。
-- 誰能呼叫：app_rw（觸發器 properties_a_origin_guard 在 app_rw 的身分下呼叫，所以必須授權）。
-- 回什麼：true 需要符合其中一項：
--   a. 單位的 created_by_org 是呼叫者組織（app.org_id）。create_pending_anchor 與 create_sublet_unit 寫入，呼叫端不能指定。
--   b. 單位是舊資料（created_by_org 是空值），而且呼叫者組織在單位所屬的錨點有所有權節點，狀態是已核對、驗證失敗或已失效。
--      待驗證的節點不算：app_rw 能自己新增待驗證的節點（0079），其他狀態只由定義者函式轉移，呼叫者寫不出來。
-- 別的組織的單位、不存在的單位、業者因為申請持有的單位，都是 false，彼此不可區分。
-- 為什麼：沒有來源的物件列一旦指向某個單位，org_holds_unit 就成立，讀得到錨點與建號。登錄的流程都是先自己建單位再建列，
--   所以只有「自己建的單位」能被沒有來源的列指向。
CREATE FUNCTION registry.caller_created_unit(p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.rental_units u
        WHERE u.id = p_unit_id
          AND (
            u.created_by_org = nullif(current_setting('app.org_id', true), '')
            OR (
              u.created_by_org IS NULL
              AND EXISTS (
                SELECT 1 FROM org.ownership_nodes n
                 WHERE n.org_id = nullif(current_setting('app.org_id', true), '') AND n.anchor_id = u.anchor_id
                   AND n.status <> 'pending_verification'))))
$$;
REVOKE ALL ON FUNCTION registry.caller_created_unit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.caller_created_unit(text) TO app_rw;

-- 5.2 觸發器 properties_a_origin_guard：app_rw 新增或改指向的物件列，單位必須是自己建的。
-- 誰能觸發：任何對 org.properties 的 INSERT，與改 rental_unit_id 的 UPDATE。只檢查 current_user 是 app_rw 的寫入：
--   定義者函式裡的寫入（接受申請時建來源列）是 app_owner，不受影響。
-- 做什麼：單位不是自己建的，丟 23503，訊息、細節、表與限制名稱都與「單位不存在」的外鍵錯誤逐字相同（空值留給 NOT NULL 限制），
--   所以別的組織的單位與不存在的單位得到相同的回應。
-- 為什麼取這個名字：同一個表的觸發器依名稱順序執行。這一個必須在 properties_build_guard 之前，
--   否則別人的單位會先得到 PE001（物件尚未成立），與不存在的單位不同。
-- 外鍵的訊息與細節取自 PostgreSQL：
--   insert or update on table "properties" violates foreign key constraint "properties_rental_unit_id_fkey"
--   Key (rental_unit_id)=(<ID>) is not present in table "rental_units".
CREATE FUNCTION registry.guard_property_origin() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_rw' OR NEW.rental_unit_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.rental_unit_id IS NOT DISTINCT FROM OLD.rental_unit_id THEN
    RETURN NEW;
  END IF;
  IF registry.caller_created_unit(NEW.rental_unit_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '23503',
    MESSAGE = 'insert or update on table "properties" violates foreign key constraint "properties_rental_unit_id_fkey"',
    DETAIL = format('Key (rental_unit_id)=(%s) is not present in table "rental_units".', NEW.rental_unit_id),
    SCHEMA = 'org',
    TABLE = 'properties',
    CONSTRAINT = 'properties_rental_unit_id_fkey';
END
$$;
REVOKE ALL ON FUNCTION registry.guard_property_origin() FROM PUBLIC;
CREATE TRIGGER properties_a_origin_guard BEFORE INSERT OR UPDATE OF rental_unit_id ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_property_origin();

-- 5.3 guard_property_source（重建 0100）。
-- 與 0100 相同，多兩處，都只對 app_rw：
--   a. INSERT：呼叫端不能指定來源（與 0100 相同，丟 42501）。通過之後，單位是呼叫者因為申請建的分租單位時，
--      資料庫帶入那份申請當來源（registry.created_sublet_request）。這一列的可見性因此跟著申請。
--   b. UPDATE：把列改指向「因為申請建的分租單位」，丟 42501。否則沒有來源的列能指向它，申請無效後仍然讀得到。
-- 有來源的列的 UPDATE 與 DELETE 仍然一律丟 42501（0100）。
CREATE OR REPLACE FUNCTION registry.guard_property_source() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  -- 超級使用者對 pg_has_role 永遠是 true，所以直接比對角色名稱
  v_app boolean := current_user = 'app_rw';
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
      RAISE EXCEPTION '有來源的物件不能修改' USING ERRCODE = '42501';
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

-- 5.4 INSERT 政策（重建 0100）。
-- 觸發器先帶入因為申請建的分租單位的來源，政策再檢查帶入的結果：沒有來源，或來源申請現在對這個單位有效。
-- app_rw 不能自己指定來源（觸發器擋下），所以放寬這一條不會讓呼叫端自填來源。
DROP POLICY properties_app_insert ON org.properties;
CREATE POLICY properties_app_insert ON org.properties FOR INSERT TO app_rw
  WITH CHECK (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- 5.5 guard_property_build（重建 0091）。
-- 與 0091 逐行相同，差異只有一處：閘從 org_established_on 改成 org_may_build_on。
-- 業者在受託的物件上建的分租單位列（有有效的申請）通過，申請無效時丟 PE001。
CREATE OR REPLACE FUNCTION registry.guard_property_build() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_anchor  text;
  v_suffix  text;
  v_gated   boolean;
  v_content boolean := false;
BEGIN
  SELECT u.anchor_id, u.suffix INTO v_anchor, v_suffix FROM registry.rental_units u WHERE u.id = NEW.rental_unit_id;
  IF v_anchor IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_gated := NEW.equipment IS DISTINCT FROM '[]'::jsonb OR v_suffix <> '0000';
  ELSE
    v_content := NEW.name IS DISTINCT FROM OLD.name OR NEW.address IS DISTINCT FROM OLD.address OR NEW.type IS DISTINCT FROM OLD.type
      OR NEW.size IS DISTINCT FROM OLD.size OR NEW.default_rent IS DISTINCT FROM OLD.default_rent OR NEW.note IS DISTINCT FROM OLD.note;
    v_gated := NEW.equipment IS DISTINCT FROM OLD.equipment
      OR (v_suffix <> '0000' AND (v_content OR NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id));
  END IF;

  IF v_gated AND NOT registry.org_may_build_on(NEW.org_id, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位與設備' USING ERRCODE = 'PE001';
  END IF;
  IF v_content AND registry.org_ownership_changed_on(NEW.org_id, v_anchor) THEN
    RAISE EXCEPTION '所有權已變更，物件只能讀取' USING ERRCODE = 'PE001';
  END IF;
  RETURN NEW;
END
$$;

-- 6. 共有人的同意：業者的判定（重建 0099）---------------------------------------------------------------------------------
-- 與 0099 逐行相同，差異只有一處：申請的條件從「原始狀態是 accepted」改成 registry.request_valid_for_unit，
-- 與讀取政策、閘用同一個判定。申請已失效（接受後 30 天沒送出合約）、已結束或屋主賣掉房子時回 false。
-- 單位可以是業者因為這份申請建的分租單位（sublet_request_valid）：共有人的所有權部記在錨點上，同一個錨點下的單位算出的結果相同。
-- 誰能呼叫：app_rw，業者組織。回什麼：只有布林。別的組織、不存在的申請與單位都是 false。不回人數、差距與候選名單。
CREATE OR REPLACE FUNCTION registry.practice_co_owner_consent_met(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_owner  text;
  v_basis  jsonb;
BEGIN
  SELECT r.owner_org_id INTO v_owner
    FROM registry.mandate_requests r
   WHERE r.id = p_request_id
     AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
     AND r.owner_org_id IS NOT NULL
     AND (
       registry.request_valid_for_unit(r.id, p_unit_id)
       OR (
         EXISTS (SELECT 1 FROM registry.rental_units s WHERE s.id = p_unit_id AND s.created_by_org = r.practice_org_id)
         AND registry.sublet_request_valid(r.id, p_unit_id)));
  IF v_owner IS NULL THEN
    RETURN false;
  END IF;
  v_basis := registry.co_owner_consent_basis(v_owner, p_unit_id, ARRAY[]::integer[]);
  RETURN CASE v_basis ->> 'status'
    WHEN 'no_roster' THEN true
    WHEN 'evaluated' THEN (v_basis ->> 'met')::boolean
    ELSE false
  END;
END
$$;
REVOKE ALL ON FUNCTION registry.practice_co_owner_consent_met(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.practice_co_owner_consent_met(text, text) TO app_rw;

-- 7. 送簽前提的權源接點 -----------------------------------------------------------------------------------------------------
-- 7.1 caller_unit_grants：呼叫者組織因為哪幾份有效的申請持有這個租賃單位。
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

-- 7.2 request_kinds_of：呼叫者組織自己的申請的種類。
-- 誰能呼叫：app_rw，在組織脈絡內。
-- 回什麼：p_ids 之中，業者是呼叫者組織的申請的 (request_id, kind)。別的組織的申請與不存在的申請都沒有列。
-- 為什麼：物件 API 的 source 欄位要寫來源申請的種類。物件列的 source_request_id 是呼叫者自己的申請，業者本來就知道它的種類。
CREATE FUNCTION registry.request_kinds_of(p_ids text[])
RETURNS TABLE (request_id text, kind text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT r.id, r.kind
    FROM registry.mandate_requests r
   WHERE r.id = ANY (p_ids)
     AND nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
$$;
REVOKE ALL ON FUNCTION registry.request_kinds_of(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_kinds_of(text[]) TO app_rw;

-- 8. get_sibling_units（重建 0032）-------------------------------------------------------------------------------------------
-- 與 0032 相同的部分：呼叫者組織自己（沒有來源）的物件列指向的單位，property_id 是物件列的 ID。
-- 多一段：呼叫者因為有效的申請持有的單位（caller_request_grants_unit），property_id 是空值。
--   定義者函式看不到有來源的列（0100 的政策），所以呼叫端（物件 repository）自己用 RLS 看得到的列補 property_id。
--   申請無效時這一段是零列，結果與業者沒有任何單位相同。
-- 來源單位本身必須是呼叫者持有的（自己的列，或因為有效的申請）。別的組織的單位與不存在的單位回零列。
-- 屋主呼叫時，這一段是零列：業者因為申請建的分租單位只屬於業者，屋主的回應不因為業者做了什麼而改變。
CREATE OR REPLACE FUNCTION registry.get_sibling_units(p_unit_id text)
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
