-- 委託管理案件涵蓋多個租賃單位、清單指向租賃單位、委託人讀清單、讀委託人之前要有告知（MIL-212 資料段一，ADR-0029、ADR-0030）。
-- 由 runner 以 app_owner 執行。這是安全相關的修改：它讓委託人（屋主）跨組織讀業者的清單，並改已完成的申請對業者的有效判定。
--
-- 這份 migration 做六件事：
--   1. org.contract_mandate_items.rental_unit_id：清單的每一列指向租賃單位。舊列用 property_id 對回 org.properties 補值，
--      對不回去的留空值。新列必填（NOT VALID 的 CHECK：只檢查新寫入與修改的列）。
--   2. registry.request_case_units：委託管理案件涵蓋的租賃單位的鏡像，由觸發器維護，app_rw 沒有任何權限。
--   3. 觸發器 contract_mandate_items_guard 與 contract_mandate_items_sync：清單的列只能是來源申請涵蓋的單位，合約送出之後不能改，
--      送出之前清單改了，鏡像跟著改。
--   4. 重建 registry.request_valid_for_unit：已完成的委託管理申請，清單上的每個單位在案件進行中時都有效。
--   5. org.contract_mandate_items 的讀取政策 mandator_read：自己是 mandator 的案件的合約的清單。
--   6. 讀委託人之前要有告知：registry.mandate_requests.principal_notice_version、submit_mandate_request 的參數、
--      registry.record_request_principal_notice（屋主補同意）、registry.request_principal 只在有告知版本時回資料。
--
-- 設計原則（延續 0104）：
--   a. 有效的唯一判定仍是 registry.request_valid_for_unit。這份 migration 只改它的「已完成」分支。
--   b. 判定只讀 app_rw 寫不到的資料。清單在 org.contract_mandate_items（業者自己能寫），所以判定不直接讀它，讀鏡像 registry.request_case_units。
--      鏡像只收「來源申請涵蓋的單位」：清單的列即使是業者自己寫的，也必須是 registry.mandate_request_units 裡的單位（屋主送出時寫入，
--      app_rw 沒有權限）。所以業者最多只能讓申請對「申請原本就含的單位」有效，不能擴張到申請之外。
--   c. 不依賴案件狀態一定照流程轉移（0104 的已知缺口）：鏡像的有效條件仍然要求案件的狀態在進行中，而結束的案件不能復活（cases_source_guard）。
--   d. 新的判定函式與觸發器都不取平台鏈與鍵的鎖。

-- 1. 清單指向租賃單位 ------------------------------------------------------------------------------------------------
-- rental_unit_id：外鍵指向 registry，不指向 org 表，不受「外鍵必須含 org_id」的檢查（與 org.cases.rental_unit_id 相同）。
ALTER TABLE org.contract_mandate_items ADD COLUMN rental_unit_id text REFERENCES registry.rental_units (id);
-- 同一份合約內，一個租賃單位一列（空值不受限）。含 org_id
CREATE UNIQUE INDEX contract_mandate_items_unit ON org.contract_mandate_items (org_id, contract_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;
CREATE INDEX contract_mandate_items_by_unit ON org.contract_mandate_items (rental_unit_id) WHERE rental_unit_id IS NOT NULL;

-- 補值：舊列的 property_id 是 org.properties 的 ID。org.properties 與清單有 FORCE RLS，逐組織設定脈絡。
-- 同一份合約內有兩列對到同一個租賃單位時，只補 position 較小的一列（唯一索引）。
-- 只補欄位，不改其他內容。NOTICE 只印筆數。
DO $$
DECLARE
  v_prev    text := coalesce(current_setting('app.org_id', true), '');
  v_org     record;
  v_filled  bigint := 0;
  v_empty   bigint := 0;
  v_n       bigint;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs ORDER BY id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    WITH picked AS (
      SELECT i.id, p.rental_unit_id,
             row_number() OVER (PARTITION BY i.contract_id, p.rental_unit_id ORDER BY i.position) AS rn
        FROM org.contract_mandate_items i
        JOIN org.properties p ON p.org_id = i.org_id AND p.id = i.property_id
       WHERE i.org_id = v_org.id AND i.rental_unit_id IS NULL AND p.rental_unit_id IS NOT NULL
    )
    UPDATE org.contract_mandate_items i SET rental_unit_id = picked.rental_unit_id
      FROM picked WHERE i.id = picked.id AND picked.rn = 1 AND i.org_id = v_org.id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_filled := v_filled + v_n;
    SELECT count(*) INTO v_n FROM org.contract_mandate_items WHERE org_id = v_org.id AND rental_unit_id IS NULL;
    v_empty := v_empty + v_n;
  END LOOP;
  PERFORM set_config('app.org_id', v_prev, true);
  RAISE NOTICE '委託標的清單：補租賃單位 % 列，對不回去而留空 % 列', v_filled, v_empty;
END
$$;

-- 新列必填：NOT VALID 只檢查之後新寫入與修改的列，對不回去的舊列不受影響。
ALTER TABLE org.contract_mandate_items ADD CONSTRAINT contract_mandate_items_unit_required CHECK (rental_unit_id IS NOT NULL) NOT VALID;

-- 2. 鏡像：委託管理案件涵蓋的租賃單位 ---------------------------------------------------------------------------------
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

-- 重建一個案件的鏡像。
-- 誰能呼叫：只有觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 做什麼：刪掉這個案件的列，再依「案件目前合約的清單」重寫。案件不是有來源申請的委託管理案件時，只刪不寫。
-- 為什麼讀 org 表：清單與案件的連結只存在那裡。org 表有 FORCE RLS，呼叫者脈絡（app.org_id）不是案件的組織時讀不到，結果是零列，
--   鏡像變空，有效判定關閉（fail closed）。
CREATE FUNCTION registry.rebuild_case_units(p_case_id text) RETURNS void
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
    JOIN registry.mandate_request_units mu ON mu.request_id = k.source_request_id AND mu.rental_unit_id = i.rental_unit_id
    JOIN registry.request_cases rc ON rc.case_id = k.id AND rc.request_id = k.source_request_id AND rc.org_id = k.org_id
   WHERE k.id = p_case_id
     AND k.org_id = nullif(current_setting('app.org_id', true), '')
     AND k.case_kind = 'management'
     AND k.source_request_id IS NOT NULL
     AND i.rental_unit_id IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.rebuild_case_units(text) FROM PUBLIC;

-- 3. 觸發器：清單的列 ------------------------------------------------------------------------------------------------
-- 3.1 contract_mandate_items_guard（BEFORE INSERT OR UPDATE OR DELETE，定義者，因為要讀 registry 的表）。對所有角色一律生效。
-- 只管「合約屬於一個有來源申請的案件」的清單。其他清單（舊資料、沒有案件的合約）不受影響。
-- 該合約的清單：
--   合約不是草稿：INSERT、UPDATE、DELETE 一律 42501。送出之後清單不能再改。
--   INSERT 與 UPDATE：rental_unit_id 必須是來源申請涵蓋的單位（registry.mandate_request_units），而且申請是這個組織的，否則 23514。
--     請求本身不能指定 rental_unit_id：TypeScript 依業者自己的物件列帶入，這裡再驗證一次。
CREATE FUNCTION registry.guard_mandate_item() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_org      text;
  v_contract text;
  v_source   text;
  v_status   text;
BEGIN
  -- 清單的列不能改掛到別的合約，否則鏡像會留著舊合約的內容。DELETE 沒有 NEW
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
  SELECT k.source_request_id, ct.status INTO v_source, v_status
    FROM org.contracts ct
    LEFT JOIN org.cases k ON k.org_id = ct.org_id AND k.id = ct.case_id
   WHERE ct.org_id = v_org AND ct.id = v_contract;
  IF v_source IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION '合約送出之後委託標的清單不得修改' USING ERRCODE = '42501';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.rental_unit_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM registry.mandate_request_units mu JOIN registry.mandate_requests r ON r.id = mu.request_id
          WHERE mu.request_id = v_source AND mu.rental_unit_id = NEW.rental_unit_id AND r.practice_org_id = NEW.org_id) THEN
      RAISE EXCEPTION '委託標的必須是來源申請涵蓋的租賃單位' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_mandate_item() FROM PUBLIC;
CREATE TRIGGER contract_mandate_items_guard BEFORE INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION registry.guard_mandate_item();

-- 3.2 contract_mandate_items_sync（AFTER INSERT OR UPDATE OR DELETE）：清單改了，鏡像跟著改。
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
    SELECT k.id FROM org.cases k
     WHERE k.org_id = v_org AND k.current_contract_id = v_contract AND k.case_kind = 'management' AND k.source_request_id IS NOT NULL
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

-- 3.3 重建 sync_case_source（0104）：案件的目前合約改了，鏡像也重建。其餘與 0104 逐行相同。
CREATE OR REPLACE FUNCTION registry.sync_case_source() RETURNS trigger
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
  -- 案件種類不在這裡判斷（rebuild_case_units 只為有來源申請的委託管理案件寫列）：案件種類回填的測試會暫時拿掉 case_kind 欄位
  IF NEW.source_request_id IS NOT NULL AND NEW.current_contract_id IS DISTINCT FROM OLD.current_contract_id THEN
    PERFORM registry.rebuild_case_units(NEW.id);
  END IF;
  RETURN NEW;
END
$$;

-- 4. 有效的唯一判定（重建 0104）----------------------------------------------------------------------------------------
-- 與 0104 逐行相同，差異只有一處：已完成的申請，主要案件涵蓋這個租賃單位的判斷。
--   委託管理案件：這個單位在鏡像 registry.request_case_units 裡（案件目前合約的清單，同時是申請涵蓋的單位）。一個案件涵蓋清單上的每個單位。
--   包租案件：案件記的租賃單位（一個單位一個案件，行為不變）。
--   案件的狀態仍然必須是 signing、active、move_out、settling。
-- 已接受的申請照舊：申請含的每個單位都有效。清單上沒有的單位，在合約簽完、申請轉成已完成之後失效。
CREATE OR REPLACE FUNCTION registry.request_valid_for_unit(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id AND mu.rental_unit_id = p_unit_id
      CROSS JOIN LATERAL (
        SELECT registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now()) AS s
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
                  (c.case_kind = 'management'
                   AND EXISTS (SELECT 1 FROM registry.request_case_units u WHERE u.case_id = c.case_id AND u.rental_unit_id = p_unit_id))
                  OR (c.case_kind <> 'management' AND c.rental_unit_id = p_unit_id))))
       )
       AND registry.owner_holds_unit(r.owner_org_id, p_unit_id))
$$;
REVOKE ALL ON FUNCTION registry.request_valid_for_unit(text, text) FROM PUBLIC;

-- 5. 委託人讀清單 -------------------------------------------------------------------------------------------------------
-- 誰能讀：目前身分（app.party_id）在這份合約所屬的案件有有效的 mandator 關係。用政策，不新增定義者函式。
-- 範圍：只有「自己是 mandator 的案件」的合約的清單。org.contracts 的 member_read 對 mandator 同樣開放，這裡與它一致，
--   而且同樣用 org.case_relations_of_current_party（INVOKER，只看得到自己的成員列）。
--   業者其他案件的清單、其他委託人的案件的清單，都讀不到。沒有 case_id 的合約（舊資料）也讀不到。
-- 不給寫入：只開 SELECT。業者的 org_isolation 不變。
-- 不回：清單表沒有業者的內部備註欄位。委託人讀到的是委託標的（名稱與地址快照、租賃單位、委託範圍）。
CREATE POLICY mandator_read ON org.contract_mandate_items FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM org.contracts c
     WHERE c.org_id = contract_mandate_items.org_id
       AND c.id = contract_mandate_items.contract_id
       AND c.case_id IS NOT NULL
       AND org.case_relations_of_current_party(c.case_id) && ARRAY['mandator']));

-- 6. 讀委託人之前要有告知 --------------------------------------------------------------------------------------------------
-- principal_notice_version：屋主同意「申請送出者資料告知」（request_principal_sharing）的版本。空值是還沒同意。
-- 依據：個資法第 8 條第 1 項（蒐集時的告知）與第 19 條第 1 項第 2 款（與當事人有契約或類似契約之關係）。
-- 只由 submit_mandate_request 與 record_request_principal_notice 寫入。申請表 app_rw 沒有任何權限。
ALTER TABLE registry.mandate_requests ADD COLUMN principal_notice_version integer;
ALTER TABLE registry.mandate_requests ADD COLUMN principal_notice_at timestamptz;
ALTER TABLE registry.mandate_requests ADD CONSTRAINT mandate_requests_principal_notice_valid
  CHECK ((principal_notice_version IS NULL) = (principal_notice_at IS NULL)
         AND (principal_notice_version IS NULL OR (principal_notice_version >= 1 AND submitted_at IS NOT NULL)));

-- 6.1 submit_mandate_request（重建 0104）：多一個參數 p_principal_notice_version，預設空值。
-- 與 0104 逐行相同，差異只有兩處：新參數，與狀態改成 pending_practice 時同時寫 principal_notice_version 與 principal_notice_at。
-- 舊的四個參數的簽名先刪掉：留著它，呼叫者就能繞過新簽名。四個參數的呼叫仍然有效（用預設值），只是不記告知版本，
-- 所以業者讀不到委託人。route 在寫入前檢查屋主已同意目前版本，再傳版本號。
-- p_principal_notice_version 必須是 1 以上的整數，否則 22023。
DROP FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz);
CREATE FUNCTION registry.submit_mandate_request(
  p_id text, p_unit_ids text[], p_notification_id text, p_now timestamptz, p_principal_notice_version integer DEFAULT NULL)
RETURNS TABLE (outcome text, unit_count integer, released_object_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_units text[];
  v_found integer;
  v_unit  text;
  v_label text;
  v_key   text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.submit_mandate_request 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF p_principal_notice_version IS NOT NULL AND p_principal_notice_version < 1 THEN
    RAISE EXCEPTION '告知版本必須是 1 以上的整數' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired'
     OR NOT EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = v_req.entity_id AND l.kind = v_req.kind AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'expired'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  SELECT array_agg(DISTINCT u ORDER BY u) INTO v_units FROM unnest(p_unit_ids) AS u WHERE u IS NOT NULL;
  IF v_units IS NULL OR array_length(v_units, 1) > 100 THEN
    RETURN QUERY SELECT 'no_units'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  -- org.properties 的 RLS 在這裡生效：只看得到呼叫者組織自己的、沒封存的租賃單位
  SELECT count(DISTINCT p.rental_unit_id) INTO v_found
    FROM org.properties p WHERE p.rental_unit_id = ANY (v_units) AND p.archived_at IS NULL;
  IF v_found <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'unit_not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 物件成立的閘。先對自己的有效節點取 FOR SHARE（節點失效與送出排隊），再判定。判定與選單、進度共用同一個函式
  PERFORM 1
     FROM org.ownership_nodes n
     JOIN registry.rental_units ru ON ru.anchor_id = n.anchor_id
    WHERE ru.id = ANY (v_units) AND n.org_id = v_org AND n.status <> 'lapsed'
    ORDER BY n.id
      FOR SHARE OF n;
  IF (SELECT count(*) FROM registry.submittable_unit_ids(v_units)) <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'property_not_established'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 同一個租賃單位的送出在這裡排隊：依租賃單位 ID 排序取鎖，避免兩份申請同時搶同一個單位，也避免死結
  FOREACH v_unit IN ARRAY v_units LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('mandate_unit:' || v_unit, 0));
  END LOOP;
  IF EXISTS (SELECT 1 FROM registry.occupied_rental_units(v_org, v_units, p_now, p_id)) THEN
    RETURN QUERY SELECT 'units_occupied'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) SELECT p_id, u FROM unnest(v_units) AS u;
  v_key := v_req.draft_transcript ->> 'object_key';
  UPDATE registry.mandate_requests r
     SET status = 'pending_practice', submitted_at = p_now, submitted_by_party_id = v_party, draft = NULL, draft_transcript = NULL,
         principal_notice_version = p_principal_notice_version,
         principal_notice_at = CASE WHEN p_principal_notice_version IS NULL THEN NULL ELSE p_now END
   WHERE r.id = p_id;

  v_label := CASE v_req.kind WHEN 'management' THEN '委託管理申請' ELSE '住宅包租申請' END;
  PERFORM set_config('app.org_id', v_req.practice_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.practice_org_id, 'request.submitted',
          '收到一份' || v_label,
          '屋主送出了一份' || v_label || '，含 ' || array_length(v_units, 1) || ' 個租賃單位。',
          '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'submitted'::text, array_length(v_units, 1), v_key;
END
$$;
REVOKE ALL ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz, integer) TO app_rw;

-- 6.2 屋主補同意。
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
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.record_request_principal_notice 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_now IS NULL OR p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION '申請 ID、告知版本與時間必須由呼叫端提供，版本必須是 1 以上的整數' USING ERRCODE = '22023';
  END IF;
  IF p_now > clock_timestamp() + interval '5 minutes' OR p_now < clock_timestamp() - interval '5 minutes' THEN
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
REVOKE ALL ON FUNCTION registry.record_request_principal_notice(text, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_request_principal_notice(text, integer, timestamptz) TO app_rw;

-- 6.3 request_principal（重建 0104）：只在申請有告知版本時回資料。
-- 與 0104 逐行相同，差異只有一處：多一個條件 principal_notice_version IS NOT NULL。沒有值時，回應與申請不存在逐位元相同（零列）。
CREATE OR REPLACE FUNCTION registry.request_principal(p_request_id text)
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

-- 7. 擬約時平台帶入的資料（範本 v3 的標示欄與管理人員）-------------------------------------------------------------------------
-- 7.1 registry.request_unit_marks：業者讀申請涵蓋的每個單位的建號與委託人的權利範圍。
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡 42501。沒有組織脈絡回零列。
-- 回什麼：申請是呼叫者組織的，而且申請現在對這個單位有效（request_valid_for_unit）時，每個單位一列：
--   (rental_unit_id, building_no, rights_kind, share_num, share_den)。
--   building_no 是存續錨點的建號（業者本來就讀得到錨點與建號，0100），格式「建號-子號」，沒有子號時只有建號。
--   rights_kind 是 whole（單獨所有，或委託人持有全部）、share（共有，share_num 與 share_den 是委託人自己那一列的應有部分，已約分前的原值）、
--   unknown（沒有所有權部的舊物件，或委託人不在最新的所有權部）。unknown 時兩個數值是空值，契約印「未填」，送簽前檢核擋下。
--   不回其他共有人的姓名、列號與應有部分，也不回他們在不在平台上。
-- 別的組織的申請、不存在的申請、申請無效、不在申請裡的單位，都是零列，逐位元相同。
-- 為什麼：契約的標示（公告應記載事項第二點第一款）要印建號與權利範圍，這兩項由平台核對的資料帶入，業者不能自己填。
--   權利範圍是委託人自己的應有部分，是這份契約的內容，不是第三人的資料。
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
    SELECT mu.rental_unit_id FROM registry.mandate_request_units mu
     WHERE mu.request_id = p_request_id AND registry.request_valid_for_unit(p_request_id, mu.rental_unit_id)
     ORDER BY mu.rental_unit_id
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

-- 7.2 registry.request_manager：申請接受時指派的租賃住宅管理人員。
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
