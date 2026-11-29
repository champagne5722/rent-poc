-- 代管業者代屋主操作、業者新增的分租單位列入委託標的清單、委託管理終止後通知屋主（MIL-212 資料段二，ADR-0023 決議 4、7，ADR-0029）。
-- 由 runner 以 app_owner 執行。這是安全相關的修改：它讓代管業者以委託範圍代屋主操作，並放寬業者對自己建的分租單位列的修改。
--
-- 這份 migration 做五件事：
--   1. registry.on_behalf_mandate：代操作事實載入器的資料來源。回這個租賃案件的委託範圍，沒有委託時零列。
--   2. 重建 registry.guard_mandate_item：清單的列可以是業者因為這份申請建的分租單位；申請完成之後清單與案件的目前合約不得修改。
--   3. 重建 registry.rebuild_case_units：鏡像也收這些分租單位。
--   4. 重建 registry.guard_property_source，並放寬 org.properties 的 UPDATE 政策：業者能改自己建的分租單位列的內容欄位。
--   5. registry.notify_mandate_ended：委託管理案件終止或到期時，寫站內通知給屋主組織。
--
-- 設計原則：
--   a. 委託有效的判定只讀 app_rw 寫不到的資料與 registry 的判定函式：申請的狀態（只有定義者函式改）、鏡像 registry.request_cases 與
--      registry.request_case_units（只有觸發器寫）、registry.request_grants_property（申請現在有效，屋主仍持有物件）。
--      清單的委託範圍來自 org.contract_mandate_items。這張表是業者自己能寫的表，所以這份 migration 讓清單在「申請已完成」之後不得修改，
--      不再只靠合約狀態（合約狀態業者也能寫）。
--   b. 規則不對時寧可回「沒有委託」：任何一個條件不成立、有多個案件同時涵蓋同一個單位，都回零列。
--   c. 新函式只回呼叫者組織自己的資料。別人問一律零列或 not_found，與不存在逐位元相同。
--   d. 新函式與觸發器都不取平台鏈與鍵的鎖。

-- 1. 代操作事實的資料來源 ---------------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡或營運者脈絡回零列）。
-- 參數：呼叫者組織自己的租賃案件 ID。
-- 回什麼：零列，或一列 scopes（委託範圍的原始字串陣列，依字母排序，去重複）。零列代表沒有委託，原因不分。
-- 回一列必須同時成立：
--   - 案件是呼叫者組織的代管租賃案件（case_kind = lease、business_type = managed），有租賃單位。
--   - 有一個委託管理申請，是呼叫者組織的，狀態已完成，現在對這個單位仍有效（request_grants_property）。
--   - 那份申請連結的委託管理案件，是呼叫者組織的、鏡像與案件本身都在 active，目前合約已完成，
--     而且這個單位在鏡像 registry.request_case_units 與清單裡。
--   - 符合的案件剛好一個。多於一個時回零列。
-- 為什麼安全：條件裡業者能寫的欄位只有案件狀態與合約狀態與清單，它們各有守門：結束的案件不能復活（cases_source_guard），
--   清單的列必須是申請涵蓋的單位（contract_mandate_items_guard），申請完成之後清單不得修改（下面第 2 點）。
--   申請的「已完成」只由 complete_request_for_case 寫。
CREATE FUNCTION registry.on_behalf_mandate(p_case_id text)
RETURNS TABLE (scopes text[])
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_unit  text;
  v_count integer;
  v_json  jsonb;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR p_case_id IS NULL THEN
    RETURN;
  END IF;

  SELECT k.rental_unit_id INTO v_unit
    FROM org.cases k
   WHERE k.id = p_case_id AND k.org_id = v_org AND k.kind = 'lease' AND k.case_kind = 'lease' AND k.business_type = 'managed';
  IF v_unit IS NULL THEN
    RETURN;
  END IF;

  SELECT count(*)::integer, (array_agg(c.scopes_json))[1] INTO v_count, v_json
    FROM (
      SELECT i.scopes AS scopes_json
        FROM registry.request_cases rc
        JOIN registry.mandate_requests r ON r.id = rc.request_id AND r.practice_org_id = v_org AND r.kind = 'management'
        JOIN registry.request_case_units u ON u.case_id = rc.case_id AND u.rental_unit_id = v_unit
        JOIN org.cases m ON m.id = rc.case_id AND m.org_id = v_org AND m.kind = 'management' AND m.case_kind = 'management' AND m.state = 'active'
        JOIN org.contracts ct ON ct.org_id = m.org_id AND ct.id = m.current_contract_id AND ct.case_id = m.id AND ct.contract_type = 'management' AND ct.status = 'completed'
        JOIN org.contract_mandate_items i ON i.org_id = m.org_id AND i.contract_id = ct.id AND i.rental_unit_id = v_unit
       WHERE rc.org_id = v_org AND rc.case_kind = 'management' AND rc.state = 'active'
         AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now()) = 'completed'
         AND registry.request_grants_property(r.id, v_unit)
    ) c;
  IF v_count <> 1 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT CASE
           WHEN jsonb_typeof(v_json) = 'array'
             THEN ARRAY(SELECT DISTINCT e FROM jsonb_array_elements_text(v_json) AS e ORDER BY e)
           ELSE ARRAY[]::text[]
         END;
END
$$;
REVOKE ALL ON FUNCTION registry.on_behalf_mandate(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.on_behalf_mandate(text) TO app_rw;

-- 2. 清單的守門觸發器（重建 0106 的 registry.guard_mandate_item）--------------------------------------------------------
-- 與 0106 的差異只有兩處：
--   a. 申請已完成之後，清單不得新增、修改、刪除（42501）。合約的狀態業者自己能寫，所以不能只看合約狀態。
--      凍結的對象是完成當時的目前合約：案件的目前合約在申請完成之後也不得改（下面的觸發器 cases_contract_freeze）。
--   b. 清單的列可以是業者因為這份申請建的分租單位（registry.rental_units.created_via_request_id）：由屋主在這份合約簽署。
--      分租單位必須是這個組織建的，而且申請現在對它有效（sublet_request_valid）。
-- 申請完成之後新增的分租單位，不能補進已簽的清單。補進去需要增補契約，不在這一段。
CREATE OR REPLACE FUNCTION registry.guard_mandate_item() RETURNS trigger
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
       SELECT 1 FROM org.cases k2 JOIN registry.mandate_requests r2 ON r2.id = k2.source_request_id
        WHERE k2.org_id = v_org AND k2.current_contract_id = v_contract AND r2.status = 'completed') THEN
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

-- 申請完成之後，委託管理案件的目前合約不得改（42501）。否則業者能另建一份合約、填上想要的委託範圍，再把案件改指向它。
-- 完成之前的撤回、拒簽、複製為新草稿都在完成之前，不受影響。完成之後要增補契約，由之後的票處理。
CREATE FUNCTION registry.guard_case_contract_freeze() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF NEW.current_contract_id IS DISTINCT FROM OLD.current_contract_id
     AND OLD.case_kind = 'management' AND OLD.source_request_id IS NOT NULL AND OLD.current_contract_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.mandate_requests r WHERE r.id = OLD.source_request_id AND r.status = 'completed') THEN
    RAISE EXCEPTION '委託管理申請完成之後，案件的目前合約不得改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_contract_freeze() FROM PUBLIC;
CREATE TRIGGER cases_contract_freeze BEFORE UPDATE OF current_contract_id ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_contract_freeze();

-- 3. 鏡像（重建 0106 的 registry.rebuild_case_units）---------------------------------------------------------------------
-- 與 0106 的差異：清單上業者因為這份申請建的分租單位也進鏡像。這些單位的有效判定仍走 sublet_request_valid，
-- request_valid_for_unit 對它們不變（它要求單位在 mandate_request_units 裡）。
CREATE OR REPLACE FUNCTION registry.rebuild_case_units(p_case_id text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  DELETE FROM registry.request_case_units WHERE case_id = p_case_id;
  INSERT INTO registry.request_case_units (case_id, rental_unit_id, request_id, org_id)
  SELECT k.id, i.rental_unit_id, k.source_request_id, k.org_id
    FROM org.cases k
    JOIN org.contract_mandate_items i ON i.org_id = k.org_id AND i.contract_id = k.current_contract_id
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

-- 4. 業者修改自己建的分租單位列 ----------------------------------------------------------------------------------------
-- 0101 的限制：有來源的列，app_rw 不能修改，連設備也不能。分租單位列（業者因為申請建的）的來源由資料庫帶入，
-- 業者要改它的名稱與設備（MIL-210 後半的已知限制）。
-- 放行的條件（觸發器）：舊列有來源，新列的來源、組織、ID、租賃單位都不變，而且這個租賃單位是呼叫者因為這份申請建的分租單位
--   （registry.created_sublet_request 回的申請等於舊列的來源）。其他有來源的列（接受時為申請含的單位建的列）仍然不能改。
-- 政策：UPDATE 後的列可以有來源，但來源申請必須現在對它有效（request_grants_property）。來源由觸發器保證不變。
-- 刪除不放行。
CREATE OR REPLACE FUNCTION registry.guard_property_source() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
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

DROP POLICY properties_app_update ON org.properties;
CREATE POLICY properties_app_update ON org.properties FOR UPDATE TO app_rw
  USING (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  )
  WITH CHECK (
    org_id = current_setting('app.org_id', true)
    AND (source_request_id IS NULL OR registry.request_grants_property(source_request_id, rental_unit_id))
  );

-- 5. 委託管理終止或到期時通知屋主 ---------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡與營運者脈絡 42501）。
-- 參數：委託管理案件 ID、通知 ID（ULID，由呼叫端產生）。通知的時間是資料庫的 now()，呼叫端不能指定。
-- 回什麼：結果代碼。notified、already_notified、not_found、not_ended。不回任何資料。
-- 做什麼：案件必須是呼叫者組織的委託管理案件，連結申請，鏡像的案件狀態是 terminated 或 expired。
--   為申請的屋主組織寫一則站內通知，收件人是送出申請的人（沒有記錄時是屋主組織全部成員）。同一個案件只通知一次。
-- 為什麼是定義者函式：站內通知只能寫進呼叫者自己的組織，而收件人在屋主組織（與 submit_mandate_request 通知業者同一個做法）。
--   通知內容固定，不含姓名、地址與案件內容。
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
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind = 'management';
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
          '委託管理已結束，請安排移交或自行管理',
          '受託的業者不能再代你操作。請安排移交給其他業者，或自行管理。',
          v_link);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_mandate_ended(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_mandate_ended(text, text) TO app_rw;
