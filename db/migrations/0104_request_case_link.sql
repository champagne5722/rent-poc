-- 申請與案件的連結（MIL-239，ADR-0029、ADR-0030）。
-- 由 runner 以 app_owner 執行。這是安全相關的修改：新的定義者函式跨組織讀寫，還把屋主送出者的姓名與 email 交給業者。
--
-- 這份 migration 做九件事：
--   1. org.cases.source_request_id：案件記來自哪一份申請。寫入由觸發器 cases_source_guard 檢查，建立後不得修改。
--   2. registry.request_cases：案件與申請連結的鏡像，由觸發器維護。「已完成」申請的有效判定讀它，不讀 org.cases。
--   3. registry.mandate_requests.submitted_by_party_id：屋主送出時記下是哪一位。重建 submit_mandate_request。
--   4. registry.request_case_link_allowed：申請種類與案件種類的對應表（與 src/lib/mandate-requests/link.ts 共用同一份案例）。
--   5. 重建 registry.request_valid_for_unit：已完成的申請看連結的案件。
--   6. registry.request_may_source_case：建案前的預檢，只回布林。
--   7. registry.request_principal：業者讀委託人（屋主送出者）的 party ID、姓名與 email。
--   8. registry.mark_request_contract_sent：寫 contract_sent_at，只寫第一次。
--   9. registry.complete_request_for_case：合約全員簽完之後，申請從已接受轉成已完成。
--
-- 設計原則：
--   a. 有效的唯一判定仍是 registry.request_valid_for_unit。這份 migration 只改它的「已完成」分支。0100 與 0101 用到它的函式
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

-- 1. 欄位 -----------------------------------------------------------------------------------------------------------
-- submitted_by_party_id：屋主送出申請時的呼叫者 party。舊的申請是空值，不回填。只有送出過的申請有值。
ALTER TABLE registry.mandate_requests ADD COLUMN submitted_by_party_id text REFERENCES control.parties (id);
ALTER TABLE registry.mandate_requests ADD CONSTRAINT mandate_requests_submitter_after_submit
  CHECK (submitted_by_party_id IS NULL OR submitted_at IS NOT NULL);

-- source_request_id：案件來自哪一份申請。空值是一般案件（自管租賃、紙本、舊資料）。
-- 外鍵指向 registry，不指向 org 表，不受「外鍵必須含 org_id」的檢查（與 0100 的 org.properties 相同）。
-- 寫入規則在觸發器 cases_source_guard。
ALTER TABLE org.cases ADD COLUMN source_request_id text REFERENCES registry.mandate_requests (id);
CREATE INDEX cases_source_request ON org.cases (org_id, source_request_id) WHERE source_request_id IS NOT NULL;

-- 2. 鏡像：案件與申請的連結 ---------------------------------------------------------------------------------------------
-- 只有觸發器 cases_source_sync 寫入，app_rw 沒有任何權限。案件刪除時一併刪除。
-- 為什麼要鏡像：request_valid_for_unit 從讀取政策、定義者函式與觸發器等許多脈絡被呼叫，那些脈絡的 app.org_id 不一定是業者。
-- org.cases 有 FORCE RLS，換了脈絡就讀不到。鏡像在 registry，與脈絡無關，也不是呼叫者能直接寫入的資料列。
CREATE TABLE registry.request_cases (
  case_id        text PRIMARY KEY,
  request_id     text NOT NULL REFERENCES registry.mandate_requests (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  case_kind      text NOT NULL CHECK (case_kind IN ('lease', 'management', 'master_lease', 'sublease')),
  state          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX request_cases_by_request ON registry.request_cases (request_id, rental_unit_id);
REVOKE ALL ON registry.request_cases FROM PUBLIC, app_rw;

-- 3. 申請種類與案件種類的對應 ---------------------------------------------------------------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要符合下列其中一列。TypeScript 的鏡像是 requestMayLinkCase（src/lib/mandate-requests/link.ts），兩邊跑同一份案例。
--   委託管理申請：委託管理案件在申請含的單位上；代管租賃案件（business_type = managed）在申請含的單位或業者因為這份申請建的分租單位上。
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
  SELECT CASE p_request_kind WHEN 'management' THEN 'management' WHEN 'master_lease' THEN 'master_lease' END
$$;
REVOKE ALL ON FUNCTION registry.request_primary_case_kind(text) FROM PUBLIC;

-- 4. 有效的唯一判定（重建 0100）----------------------------------------------------------------------------------------
-- 與 0100 逐行相同，差異只有「已完成」分支：
--   0100：已完成視為有效（案件的連結還沒有）。
--   這裡：已完成的申請，連結的主要案件必須涵蓋這個租賃單位，而且狀態是 signing、active、move_out、settling。
--         draft、closed、aborted、terminated、expired，與找不到連結的案件，一律無效。多個案件涵蓋同一個單位時，一個有效就有效。
-- 已接受的申請照舊。TypeScript 的鏡像是 requestGrantsProperty（src/lib/mandate-requests/grant.ts）。
-- 連結的案件讀 registry.request_cases（只有觸發器寫入），不讀業者自己能寫的 org.cases。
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
                AND c.rental_unit_id = p_unit_id
                AND c.case_kind = registry.request_primary_case_kind(r.kind)
                AND c.state IN ('signing', 'active', 'move_out', 'settling')))
       )
       AND registry.owner_holds_unit(r.owner_org_id, p_unit_id))
$$;
REVOKE ALL ON FUNCTION registry.request_valid_for_unit(text, text) FROM PUBLIC;

-- 5. 案件的租賃單位與申請的關係 -------------------------------------------------------------------------------------------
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

-- 6. 建案前的預檢 ----------------------------------------------------------------------------------------------------------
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

-- 7. 觸發器：案件的來源申請 ------------------------------------------------------------------------------------------------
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
-- 觸發器名稱 cases_source_guard 排在 cases_default_case_kind 之後，INSERT 時案件種類已經補好。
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

-- 7.2 cases_source_sync（AFTER INSERT OR UPDATE OR DELETE）：維護鏡像 registry.request_cases。
-- 只有有來源申請的案件有鏡像列。案件的狀態改變時同步，案件刪除時刪除。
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

-- 8. 屋主送出時記下是哪一位（重建 0090 的 registry.submit_mandate_request）------------------------------------------------
-- 與 0090 逐行相同，差異只有一處：狀態改成 pending_practice 時，同時寫 submitted_by_party_id（呼叫者的 party，取自 app.party_id）。
-- 誰能呼叫、檢查順序、通知與回傳都不變。
CREATE OR REPLACE FUNCTION registry.submit_mandate_request(p_id text, p_unit_ids text[], p_notification_id text, p_now timestamptz)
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
     SET status = 'pending_practice', submitted_at = p_now, submitted_by_party_id = v_party, draft = NULL, draft_transcript = NULL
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
REVOKE ALL ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamptz) TO app_rw;

-- 9. 業者讀委託人 -----------------------------------------------------------------------------------------------------------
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
     AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = r.id AND registry.request_valid_for_unit(r.id, mu.rental_unit_id));
END
$$;
REVOKE ALL ON FUNCTION registry.request_principal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_principal(text) TO app_rw;

-- 10. 標記合約已送出 ---------------------------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡與沒有成員的脈絡一律 42501。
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
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_case  registry.request_cases;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.mark_request_contract_sent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF p_now > clock_timestamp() + interval '5 minutes' OR p_now < clock_timestamp() - interval '5 minutes' THEN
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
REVOKE ALL ON FUNCTION registry.mark_request_contract_sent(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mark_request_contract_sent(text, text, timestamptz) TO app_rw;

-- 11. 完成申請 ---------------------------------------------------------------------------------------------------------------
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內。營運者脈絡與沒有成員的脈絡一律 42501。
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
CREATE FUNCTION registry.complete_request_for_case(p_request_id text, p_case_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_req      registry.mandate_requests;
  v_case     registry.request_cases;
  v_state    text;
  v_contract text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.complete_request_for_case 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_case_id IS NULL OR p_now IS NULL THEN
    RAISE EXCEPTION '申請 ID、案件 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF p_now > clock_timestamp() + interval '5 minutes' OR p_now < clock_timestamp() - interval '5 minutes' THEN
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
  SELECT k.state, k.current_contract_id INTO v_state, v_contract
    FROM org.cases k WHERE k.id = p_case_id AND k.org_id = v_org AND k.source_request_id = p_request_id;
  IF v_state IS DISTINCT FROM 'active' OR v_contract IS NULL
     OR NOT EXISTS (SELECT 1 FROM org.contracts ct WHERE ct.org_id = v_org AND ct.id = v_contract AND ct.status = 'completed') THEN
    RETURN QUERY SELECT 'contract_not_completed'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'completed', contract_sent_at = coalesce(r.contract_sent_at, p_now)
   WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'completed'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.complete_request_for_case(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.complete_request_for_case(text, text, timestamptz) TO app_rw;
