-- 代辦申請：業者替不上線的屋主建立申請，屋主用確認連結確認一次（MIL-258 資料段一，ADR-0033，ADR-0029 決議 7）。
-- 由 runner 以 app_owner 執行。
-- 這是安全相關的 migration：新增一張 registry 表、一個新的帳號種類、公開入口寫入另一個組織的資料的定義者函式。主控會讀全文。
--
-- 流程：
--   1. 業者建立代辦申請：必填屋主姓名，代填物件資料，代傳謄本。業者拿到確認連結，在系統外交給屋主。平台不寄信。
--   2. 屋主打開連結，先讀個資告知，再按一次確認或否認。屋主不註冊，不登入，不發 cookie。
--   3. 屋主確認時，在同一個交易內：建代辦帳號（party、user、屋主組織、一位 admin 成員），綁定申請，登錄物件並轉謄本，記錄告知。
--      任何一步失敗，整個交易還原，確認前資料庫沒有任何屋主組織的資料。
--   4. 之後的流程與一般的申請相同。補送、業者接受、案件、契約都不改。
--
-- 設計原則：
-- 1. 代辦申請是既有「申請」節點的第二種建立方式。沿用 registry.mandate_requests，加欄位。下游的函式一個都不改：
--    registry.request_valid_for_unit、accept_mandate_request、submit_mandate_request、案件建立的閘。
-- 2. 碼沿用 mandate_requests.code_hash。代辦申請以 proxy_owner 不為空區分。一般申請的碼在代辦入口查不到，
--    代辦申請的碼在一般的連結頁與綁定函式查不到（本檔重建那兩個函式，只多一個條件）。
-- 3. 公開入口沒有組織脈絡。確認函式在「新屋主組織的脈絡」內執行，呼叫端先產生新組織與新 party 的 ID，
--    函式檢查脈絡與 ID 一致，再建帳號。無效的碼回零列，什麼都不寫。
-- 4. 無效、過期、作廢、已用過、已否認、格式錯誤、碼屬於一般申請，函式一律回零列，沒有第二個欄位能區分原因。
-- 5. 公開讀取只回確認需要的最少資料。不回物件是否在平台，不回任何核對狀態，不回別人的申請。
-- 6. 否認：連結立刻無效，寫稽核事件，不建立任何屋主的資料。業者端讀到的階段與待屋主確認相同。
-- 7. 業者讀進度只有四個值：待屋主確認、屋主已確認且平台核對中、核對未通過、已送出。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. 申請表加欄位 ----------------------------------------------------------------------------------------------
-- proxy_owner：業者代填的屋主資料。只有一個鍵 name（屋主姓名）。契約上屋主只需要姓名（party 的顯示名稱），所以不收 email 與電話。
--   不為空代表這是代辦申請。
-- proxy_confirmed_at：屋主確認的時間。
-- proxy_declined_at：屋主否認的時間。否認後連結無效。業者重發連結時清空。
-- link_revoked_at：業者作廢連結的時間。重發連結時清空。
-- proxy_notice_version、proxy_statement_version、proxy_ua_sha256：屋主確認時讀的個資告知版本、確認文字版本、
--   使用者代理字串的 SHA-256。不存 IP 與使用者代理原文。
-- proxy_forward_failed_at：屋主確認的交易提交之後，謄本沒有轉成屋主組織的謄本的時間。只由 registry.proxy_record_forward_failure
--   寫入，而且只能在該代辦帳號的組織脈絡呼叫。業者讀進度時，這種申請算成核對未通過，出口是重新建立一個代辦申請。
-- 這些欄位只由本檔的定義者函式寫入，申請表 app_rw 沒有任何權限（0086）。
ALTER TABLE registry.mandate_requests
  ADD COLUMN proxy_owner             jsonb,
  ADD COLUMN proxy_confirmed_at      timestamptz,
  ADD COLUMN proxy_declined_at       timestamptz,
  ADD COLUMN link_revoked_at         timestamptz,
  ADD COLUMN proxy_notice_version    text,
  ADD COLUMN proxy_statement_version text,
  ADD COLUMN proxy_ua_sha256         text,
  ADD COLUMN proxy_forward_failed_at timestamptz;

ALTER TABLE registry.mandate_requests
  ADD CONSTRAINT mandate_requests_proxy_owner_shape CHECK (
    proxy_owner IS NULL
    OR (jsonb_typeof(proxy_owner) = 'object'
        AND proxy_owner ? 'name'
        AND (proxy_owner - 'name') = '{}'::jsonb
        AND jsonb_typeof(proxy_owner -> 'name') = 'string'
        AND btrim(proxy_owner ->> 'name') <> ''
        AND char_length(proxy_owner ->> 'name') <= 100)
  ),
  -- 一般申請沒有任何代辦欄位
  ADD CONSTRAINT mandate_requests_proxy_columns_only_for_proxy CHECK (
    proxy_owner IS NOT NULL
    OR (proxy_confirmed_at IS NULL AND proxy_declined_at IS NULL AND link_revoked_at IS NULL
        AND proxy_notice_version IS NULL AND proxy_statement_version IS NULL AND proxy_ua_sha256 IS NULL
        AND proxy_forward_failed_at IS NULL)
  ),
  -- 確認的四個欄位同有同無
  ADD CONSTRAINT mandate_requests_proxy_confirm_complete CHECK (
    (proxy_confirmed_at IS NULL) = (proxy_notice_version IS NULL)
    AND (proxy_confirmed_at IS NULL) = (proxy_statement_version IS NULL)
    AND (proxy_confirmed_at IS NULL) = (proxy_ua_sha256 IS NULL)
  ),
  ADD CONSTRAINT mandate_requests_proxy_version_format CHECK (
    (proxy_notice_version IS NULL OR proxy_notice_version ~ '^[A-Za-z0-9._-]{1,40}$')
    AND (proxy_statement_version IS NULL OR proxy_statement_version ~ '^[A-Za-z0-9._-]{1,40}$')
    AND (proxy_ua_sha256 IS NULL OR proxy_ua_sha256 ~ '^[0-9a-f]{64}$')
  ),
  -- 確認與否認不能並存。確認後申請一定已綁定屋主組織
  ADD CONSTRAINT mandate_requests_proxy_outcome_exclusive CHECK (
    proxy_confirmed_at IS NULL OR (proxy_declined_at IS NULL AND owner_org_id IS NOT NULL)
  ),
  -- 謄本轉不成只可能發生在確認之後
  ADD CONSTRAINT mandate_requests_proxy_forward_failed_after_confirm CHECK (
    proxy_forward_failed_at IS NULL OR proxy_confirmed_at IS NOT NULL
  );

-- 2. registry.proxy_owners：代辦帳號的對照 ----------------------------------------------------------------------
-- 每個代辦申請一個代辦帳號，不合併同一位屋主的帳號（合併是第二期的認領）。
-- 列的內容只有編號。只有 registry.proxy_confirm_begin 寫入，app_rw 沒有任何權限，只經定義者函式讀。
-- 怎麼判斷一個組織或 party 是代辦帳號：這張表有它的 org_id 或 party_id。
CREATE TABLE registry.proxy_owners (
  org_id     text PRIMARY KEY REFERENCES control.orgs (id),
  user_id    text NOT NULL UNIQUE REFERENCES control.users (id),
  party_id   text NOT NULL UNIQUE REFERENCES control.parties (id),
  request_id text NOT NULL UNIQUE REFERENCES registry.mandate_requests (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON registry.proxy_owners FROM PUBLIC, app_rw;

-- 3. 登入的第三道守門：代辦帳號不能開 session ----------------------------------------------------------------------
-- 代辦帳號的 email 是平台產生的保留網域（owner-<ulid>@proxy.invalid，RFC 2606），收不到驗證碼。
-- 登入路徑（要求驗證碼與驗證）在應用程式已拒絕保留網域。這個觸發器是最後一道：即使應用程式的守門被繞過，
-- 資料庫也不讓代辦帳號開 session。以呼叫者的身分執行，app_rw 讀得到這兩張表。
CREATE FUNCTION control.sessions_forbid_proxy_account() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM control.users u JOIN control.parties p ON p.id = u.party_id
     WHERE u.id = NEW.user_id AND lower(p.email) LIKE '%@proxy.invalid'
  ) THEN
    RAISE EXCEPTION '代辦帳號不能登入';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION control.sessions_forbid_proxy_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.sessions_forbid_proxy_account() TO app_rw;
CREATE TRIGGER sessions_forbid_proxy_account BEFORE INSERT OR UPDATE OF user_id ON control.sessions
  FOR EACH ROW EXECUTE FUNCTION control.sessions_forbid_proxy_account();

-- 4. 重建一般申請的兩個函式：代辦申請的碼不能在一般的連結頁與綁定函式使用 -------------------------------------------------
-- 與 0086 逐行相同，差異只有一處：WHERE 多一個條件 r.proxy_owner IS NULL。
-- 4.1 registry.mandate_request_link_view
CREATE OR REPLACE FUNCTION registry.mandate_request_link_view(p_code_hash text, p_now timestamptz)
RETURNS TABLE (kind text, practice_name text, tax_id text, verified_kinds text[], expires_at timestamptz)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_is_owner boolean := false;
BEGIN
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' OR p_now IS NULL THEN
    RETURN;
  END IF;
  IF v_org IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') INTO v_is_owner;
  END IF;
  RETURN QUERY
  SELECT r.kind, e.name, e.tax_id,
         (SELECT array_agg(l.kind ORDER BY l.kind) FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.state = 'verified'),
         r.link_expires_at
    FROM registry.mandate_requests r
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NULL
     AND r.status = 'pending_owner'
     AND p_now < r.link_expires_at
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.kind = r.kind AND l.state = 'verified')
     AND (NOT v_is_owner OR r.owner_org_id IS NULL OR r.owner_org_id = v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_request_link_view(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_request_link_view(text, timestamptz) TO app_rw;

-- 4.2 registry.claim_mandate_request
CREATE OR REPLACE FUNCTION registry.claim_mandate_request(p_code_hash text, p_now timestamptz)
RETURNS TABLE (outcome text, request_id text)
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
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.claim_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RETURN QUERY SELECT 'not_owner'::text, NULL::text;
    RETURN;
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text;
    RETURN;
  END IF;

  SELECT r.* INTO v_req
    FROM registry.mandate_requests r
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NULL
     AND r.status = 'pending_owner'
     AND p_now < r.link_expires_at
     AND (r.owner_org_id IS NULL OR r.owner_org_id = v_org)
     AND EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = r.entity_id AND l.kind = r.kind AND l.state = 'verified')
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::text;
    RETURN;
  END IF;

  IF v_req.owner_org_id = v_org THEN
    RETURN QUERY SELECT 'already_claimed'::text, v_req.id;
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r SET owner_org_id = v_org, claimed_at = p_now WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'claimed'::text, v_req.id;
END
$$;
REVOKE ALL ON FUNCTION registry.claim_mandate_request(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.claim_mandate_request(text, timestamptz) TO app_rw;

-- 5. 業者端的函式 ---------------------------------------------------------------------------------------------
-- 業者端函式共同的規則：
--   誰能呼叫：app_rw，在業者組織（control.orgs.kind 是 practice）的成員脈絡內，而且呼叫者在組織的角色是 admin 或 staff。
--     營運者脈絡、沒有組織脈絡、屋主組織、viewer 都丟 42501。別的組織的申請、一般申請與不存在的申請，一律回同一個結果（not_found 或零列）。
--   時間：p_now 與資料庫時間相差不得超過 5 分鐘（前後都擋），否則 22023。

-- 5.1 registry.create_proxy_request：業者建立代辦申請
-- 輸入：p_id（新申請 ID）、p_kind（management 或 master_lease）、p_code_hash（確認連結碼的 SHA-256，函式不接觸明碼）、
--   p_draft（業者代填的物件資料，必須有 address 與 anchor.key）、p_owner_name（屋主姓名，必填，100 字內）、p_now。
-- 回什麼：成功回一列 (申請 ID、種類、狀態、建立時間、連結失效時間)。呼叫者組織沒有通過驗證的對應業別時回零列，什麼都不寫。
-- 為什麼：只有通過業別驗證的業者能發出申請。代填資料原樣存起來，不查建號有沒有被別人登錄，
--   所以代填的建號與別人已登錄的相同時，回應沒有差異（ADR-0028 決議 1）。這個函式不建任何屋主的資料。
CREATE FUNCTION registry.create_proxy_request(
  p_id text, p_kind text, p_code_hash text, p_draft jsonb, p_owner_name text, p_now timestamptz
)
RETURNS TABLE (request_id text, kind text, status text, created_at timestamptz, link_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_entity text;
  v_name   text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND o.kind = 'practice') THEN
    RAISE EXCEPTION 'registry.create_proxy_request 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  v_name := btrim(p_owner_name);
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' OR p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300
     OR p_kind IS NULL OR p_kind NOT IN ('management', 'master_lease')
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object'
     OR jsonb_typeof(p_draft -> 'address') IS DISTINCT FROM 'string' OR btrim(p_draft ->> 'address') = ''
     OR jsonb_typeof(p_draft #> '{anchor,key}') IS DISTINCT FROM 'object'
     OR v_name IS NULL OR v_name = '' OR char_length(v_name) > 100 THEN
    RAISE EXCEPTION '申請的種類、碼的雜湊、代填資料或屋主姓名格式不符' USING ERRCODE = '22023';
  END IF;

  SELECT e.id INTO v_entity
    FROM registry.practice_entities e
    JOIN registry.practice_licenses l ON l.entity_id = e.id
   WHERE e.org_id = v_org AND l.kind = p_kind AND l.state = 'verified';
  IF v_entity IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, draft, proxy_owner, created_at, link_expires_at)
  VALUES (p_id, p_kind, v_org, v_entity, v_party, p_code_hash, p_draft, jsonb_build_object('name', v_name), p_now, p_now + interval '168 hours');

  RETURN QUERY SELECT r.id, r.kind, r.status, r.created_at, r.link_expires_at FROM registry.mandate_requests r WHERE r.id = p_id;
END
$$;
REVOKE ALL ON FUNCTION registry.create_proxy_request(text, text, text, jsonb, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_proxy_request(text, text, text, jsonb, text, timestamptz) TO app_rw;

-- 5.2 registry.revoke_proxy_link：業者作廢確認連結
-- 回一列 outcome：revoked（作廢了）、already_revoked（本來就作廢了，什麼都沒改）、
--   not_found（不是呼叫者組織的代辦申請，含一般申請與不存在）、
--   not_open（屋主已確認、申請已送出或已結束、已失效，連結沒有作廢的意義）。
-- 作廢後舊碼立刻無效。業者要再給屋主連結時，用 reissue_proxy_link。
CREATE FUNCTION registry.revoke_proxy_link(p_request_id text, p_now timestamptz)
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
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND o.kind = 'practice') THEN
    RAISE EXCEPTION 'registry.revoke_proxy_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.practice_org_id = v_org AND r.proxy_owner IS NOT NULL FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner' OR v_req.proxy_confirmed_at IS NOT NULL
     OR registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired' THEN
    RETURN QUERY SELECT 'not_open'::text;
    RETURN;
  END IF;
  IF v_req.link_revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_revoked'::text;
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r SET link_revoked_at = p_now WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'revoked'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.revoke_proxy_link(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.revoke_proxy_link(text, timestamptz) TO app_rw;

-- 5.3 registry.reissue_proxy_link：業者重發確認連結
-- 輸入：p_code_hash 是新碼的 SHA-256。舊碼立刻無效（code_hash 被取代，舊碼查無此列）。
-- 做什麼：換新碼，連結失效時間重算成 p_now 起 7 天，清掉作廢與否認的記號。
-- 回一列 (outcome, link_expires_at)：reissued、not_found（同上）、not_open（屋主已確認、已送出、已結束、已失效、
--   或代填資料已被清掉）。
CREATE FUNCTION registry.reissue_proxy_link(p_request_id text, p_code_hash text, p_now timestamptz)
RETURNS TABLE (outcome text, link_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_until timestamptz;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND o.kind = 'practice') THEN
    RAISE EXCEPTION 'registry.reissue_proxy_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION '時間或碼的雜湊格式不符' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.practice_org_id = v_org AND r.proxy_owner IS NOT NULL FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner' OR v_req.proxy_confirmed_at IS NOT NULL OR v_req.draft IS NULL
     OR registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired' THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz;
    RETURN;
  END IF;
  v_until := p_now + interval '168 hours';
  UPDATE registry.mandate_requests r
     SET code_hash = p_code_hash, link_expires_at = v_until, link_revoked_at = NULL, proxy_declined_at = NULL
   WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'reissued'::text, v_until;
END
$$;
REVOKE ALL ON FUNCTION registry.reissue_proxy_link(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reissue_proxy_link(text, text, timestamptz) TO app_rw;

-- 5.4 registry.proxy_requests_for_practice：業者讀自己的代辦申請與進度
-- p_id 為 NULL 時列出呼叫者組織的代辦申請（最新的 200 筆），有值時只回那一筆。
-- 回什麼：申請 ID、種類、階段、有效的狀態、屋主姓名（業者自己填的）、建立與連結失效時間、連結是否被業者作廢、有沒有代傳謄本。
-- 階段只有四個值：
--   awaiting_owner  待屋主確認（沒確認，不論連結有沒有被開過或被否認）。
--   checking        屋主已確認且平台核對中（含被個案擋住、已核對但物件還沒成立、補送還沒執行。業者分不出個案的存在）。
--   check_failed    核對未通過（屋主組織的節點核對沒通過，或屋主確認後謄本沒有轉成，proxy_forward_failed_at 有值）。
--                   業者的出口是重新建立一個代辦申請。
--   submitted       已送出（申請已不是待屋主確認，含已接受、已收回、已結束等，由申請本身的狀態說明）。
-- 不回：屋主有沒有開過連結、有沒有否認、核對未通過的原因、個案、屋主組織與代辦帳號的任何編號。
-- 讀節點的做法：暫時把 app.org_id 設成屋主組織，讀完還原（0122 的做法）。org 表的 RLS 照常生效。
-- 別的組織的申請、一般申請與不存在的申請都回零列，逐位元相同。
CREATE FUNCTION registry.proxy_requests_for_practice(p_id text, p_now timestamptz)
RETURNS TABLE (
  request_id text, kind text, stage text, status text, owner_name text,
  created_at timestamptz, link_expires_at timestamptz, link_revoked boolean, has_transcript boolean
)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  r        registry.mandate_requests;
  v_status text;
  v_node   text;
  v_stage  text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND o.kind = 'practice') THEN
    RAISE EXCEPTION 'registry.proxy_requests_for_practice 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  FOR r IN
    SELECT q.* FROM registry.mandate_requests q
     WHERE q.practice_org_id = v_org AND q.proxy_owner IS NOT NULL AND (p_id IS NULL OR q.id = p_id)
     ORDER BY q.id DESC LIMIT 200
  LOOP
    v_status := registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now);
    v_node := NULL;
    IF r.status = 'pending_owner' AND r.proxy_confirmed_at IS NOT NULL AND r.owner_org_id IS NOT NULL AND r.confirmed_unit_id IS NOT NULL THEN
      PERFORM pg_catalog.set_config('app.org_id', r.owner_org_id, true);
      SELECT n.status INTO v_node
        FROM registry.rental_units ru
        JOIN org.ownership_nodes n ON n.anchor_id = ru.anchor_id AND n.org_id = r.owner_org_id AND n.status <> 'lapsed'
       WHERE ru.id = r.confirmed_unit_id
       LIMIT 1;
      PERFORM pg_catalog.set_config('app.org_id', v_org, true);
    END IF;
    v_stage := CASE
      WHEN r.status <> 'pending_owner' THEN 'submitted'
      WHEN r.proxy_confirmed_at IS NULL THEN 'awaiting_owner'
      WHEN r.proxy_forward_failed_at IS NOT NULL OR v_node = 'failed' THEN 'check_failed'
      ELSE 'checking'
    END;
    request_id := r.id; kind := r.kind; stage := v_stage; status := v_status;
    owner_name := r.proxy_owner ->> 'name';
    created_at := r.created_at; link_expires_at := r.link_expires_at;
    link_revoked := r.link_revoked_at IS NOT NULL;
    has_transcript := r.draft_transcript IS NOT NULL;
    RETURN NEXT;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_requests_for_practice(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_requests_for_practice(text, timestamptz) TO app_rw;

-- 6. 公開入口的函式 --------------------------------------------------------------------------------------------
-- 無效的碼的判斷（三個公開函式共用）：碼的雜湊對到一份代辦申請（proxy_owner 不為空），
--   而且申請是待屋主確認、還沒綁定屋主組織、沒有確認也沒有否認、連結沒有被作廢、沒有失效（p_now 早於 link_expires_at）、
--   代填資料與代傳謄本都在、業者對應的業別仍是 verified。任何一項不符一律回零列。
-- 為什麼要求有代傳謄本：屋主確認後帳號沒有人能登入，沒有人能補傳謄本。沒有謄本的申請確認後會永遠卡在核對之前。
-- p_now 與資料庫時間相差不得超過 5 分鐘（前後都擋）：傳過去的時間會讓已失效的連結看起來還有效，傳未來的時間會讓有效期變短。

-- 6.1 registry.proxy_link_view：確認頁的資料
-- 誰能呼叫：app_rw，而且交易必須是 control 脈絡（app.org_id、app.party_id、app.operator_id 都是空的），不是就丟 42501。
-- 回什麼：有效的連結回一列 (種類、業者名稱、統編、屋主姓名、物件地址、建號的鍵)，其餘零列。
-- 不得回傳：物件是否在平台、核對狀態、別人的申請、屋主組織與代辦帳號的編號、業者的建立者、謄本、連結的期限。
-- 沒有稽核事件：只是讀頁面文字。沒有任何寫入，所以屋主有沒有開過連結，業者看不出來。
CREATE FUNCTION registry.proxy_link_view(p_code_hash text, p_now timestamptz)
RETURNS TABLE (kind text, practice_name text, tax_id text, owner_name text, property_address text, anchor_key jsonb)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_link_view 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.kind, e.name, e.tax_id, r.proxy_owner ->> 'name', r.draft ->> 'address', r.draft #> '{anchor,key}'
    FROM registry.mandate_requests r
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.status = 'pending_owner'
     AND r.owner_org_id IS NULL
     AND r.proxy_confirmed_at IS NULL AND r.proxy_declined_at IS NULL AND r.link_revoked_at IS NULL
     AND p_now < r.link_expires_at
     AND r.draft IS NOT NULL AND r.draft_transcript IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.kind = r.kind AND l.state = 'verified');
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_link_view(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_link_view(text, timestamptz) TO app_rw;

-- 6.2 registry.proxy_confirm_begin：屋主確認的第一步，建代辦帳號並綁定申請
-- 誰能呼叫：app_rw，而且交易必須開在「新屋主組織」的脈絡：app.org_id 等於 p_org_id，app.party_id 等於 p_party_id，
--   app.operator_id 是空的。不是就丟 42501。呼叫端（TypeScript 的 confirmProxyRequest）先產生四個新的 ULID，再開這樣的交易。
--   這是 createOwnerOrg 的做法：control 的表不掛組織 RLS，所以新組織的交易寫得進去。
-- 輸入：p_code_hash；四個新 ID（組織、party、user、成員關係）與申請的代辦帳號列 ID 由 party ID 推出，不另外傳；
--   p_notice_version（屋主讀過的個資告知版本）、p_statement_version（確認文字版本）、p_ua_sha256（使用者代理字串的雜湊）、p_now。
--   輸入形狀不對丟 22023，這個檢查在查碼之前，與碼是否有效無關。
-- 做什麼（只在碼有效時，同一個交易，任何一步失敗整個交易還原）：
--   1. control.parties：email 是 owner-<小寫 party ID>@proxy.invalid，顯示名稱是業者填的屋主姓名。
--   2. control.users、control.orgs（kind 是 owner，名稱是「姓名（代辦帳號）」，營運者在核對與個案的畫面靠它看出這一方是代辦帳號）、
--      control.org_memberships（一位 admin）。
--   3. registry.proxy_owners。
--   4. 申請：綁定屋主組織（owner_org_id、claimed_at），寫確認時間與三個紀錄欄位。申請仍是待屋主確認。
--      期限改成 p_now 起 30 日（link_expires_at）：確認後沒有人能重新綁定，核對或個案超過 7 日時，申請不能因連結期限而失效。
--      連結已用掉，期限只決定申請到期的時間，到期後代填資料與謄本照既有的失效流程清掉。
--   5. 業者的稽核鏈寫 request.proxy_confirm（行為者是系統，payload 只有申請 ID），寫完還原 app.org_id。
-- 回什麼：有效的碼回一列 (申請 ID)，其餘零列，什麼都不寫。呼叫之後交易仍在新屋主組織的脈絡，呼叫端接著走登錄物件與轉謄本。
-- 為什麼鎖：先鎖申請列，所以同一個碼同時確認兩次，後到的看到已確認，回零列（呼叫端回 404）。
CREATE FUNCTION registry.proxy_confirm_begin(
  p_code_hash text, p_org_id text, p_party_id text, p_user_id text, p_membership_id text,
  p_notice_version text, p_statement_version text, p_ua_sha256 text, p_now timestamptz
)
RETURNS TABLE (request_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_req  registry.mandate_requests;
  v_name text;
BEGIN
  IF p_org_id IS NULL OR p_party_id IS NULL
     OR coalesce(current_setting('app.org_id', true), '') <> p_org_id
     OR coalesce(current_setting('app.party_id', true), '') <> p_party_id
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_confirm_begin 必須在新屋主組織的脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_org_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' OR p_party_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR p_user_id IS NULL OR p_user_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR p_membership_id IS NULL OR p_membership_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR p_notice_version IS NULL OR p_notice_version !~ '^[A-Za-z0-9._-]{1,40}$'
     OR p_statement_version IS NULL OR p_statement_version !~ '^[A-Za-z0-9._-]{1,40}$'
     OR p_ua_sha256 IS NULL OR p_ua_sha256 !~ '^[0-9a-f]{64}$'
     OR p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '確認的輸入格式不對' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT r.* INTO v_req
    FROM registry.mandate_requests r
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.status = 'pending_owner'
     AND r.owner_org_id IS NULL
     AND r.proxy_confirmed_at IS NULL AND r.proxy_declined_at IS NULL AND r.link_revoked_at IS NULL
     AND p_now < r.link_expires_at
     AND r.draft IS NOT NULL AND r.draft_transcript IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = r.kind AND l.state = 'verified')
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_name := v_req.proxy_owner ->> 'name';
  INSERT INTO control.parties (id, email, display_name, created_at)
  VALUES (p_party_id, 'owner-' || lower(p_party_id) || '@proxy.invalid', v_name, p_now);
  INSERT INTO control.users (id, party_id, created_at) VALUES (p_user_id, p_party_id, p_now);
  INSERT INTO control.orgs (id, name, kind, created_at) VALUES (p_org_id, v_name || '（代辦帳號）', 'owner', p_now);
  INSERT INTO control.org_memberships (id, org_id, user_id, role, created_at) VALUES (p_membership_id, p_org_id, p_user_id, 'admin', p_now);
  INSERT INTO registry.proxy_owners (org_id, user_id, party_id, request_id, created_at) VALUES (p_org_id, p_user_id, p_party_id, v_req.id, p_now);

  UPDATE registry.mandate_requests r
     SET owner_org_id = p_org_id, claimed_at = p_now, proxy_confirmed_at = p_now,
         link_expires_at = p_now + interval '720 hours',
         proxy_notice_version = p_notice_version, proxy_statement_version = p_statement_version, proxy_ua_sha256 = p_ua_sha256
   WHERE r.id = v_req.id;

  -- 業者的稽核鏈：業者看得到「屋主已確認」是設計（階段），所以寫在業者的鏈。行為者是系統，不放代辦帳號的編號
  PERFORM pg_catalog.set_config('app.org_id', v_req.practice_org_id, true);
  PERFORM audit.append('request.proxy_confirm', 'mandate_request', v_req.id, '{}'::jsonb, 'system', NULL);
  PERFORM pg_catalog.set_config('app.org_id', p_org_id, true);

  RETURN QUERY SELECT v_req.id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_confirm_begin(text, text, text, text, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_confirm_begin(text, text, text, text, text, text, text, text, timestamptz) TO app_rw;

-- 6.3 registry.proxy_decline：屋主否認
-- 誰能呼叫：app_rw，交易必須是 control 脈絡（同 proxy_link_view）。
-- 做什麼：碼有效時，寫 proxy_declined_at，連結立刻無效。不建立任何屋主的資料。申請之後照既有的失效流程處理：
--   到 link_expires_at 時，registry.expire_mandate_requests 清掉代填資料與謄本。不提前失效，所以業者讀到的狀態與期限
--   與待屋主確認相同，看不出否認。
-- 回什麼：有效的碼回一列 (申請 ID)，其餘零列。呼叫端在同一個交易寫稽核事件 request.proxy_decline，
--   control 脈絡的事件寫在平台的鏈，不寫業者的鏈（業者能讀自己的鏈，寫進去會透露否認）。
CREATE FUNCTION registry.proxy_decline(p_code_hash text, p_now timestamptz)
RETURNS TABLE (request_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_id text;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_decline 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r
     SET proxy_declined_at = p_now
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.status = 'pending_owner'
     AND r.owner_org_id IS NULL
     AND r.proxy_confirmed_at IS NULL AND r.proxy_declined_at IS NULL AND r.link_revoked_at IS NULL
     AND p_now < r.link_expires_at
     AND r.draft IS NOT NULL AND r.draft_transcript IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = r.kind AND l.state = 'verified')
  RETURNING r.id INTO v_id;
  IF v_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_decline(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_decline(text, timestamptz) TO app_rw;

-- 6.4 registry.proxy_confirm_peek：確認之前，讀出代傳謄本的位置
-- 誰能呼叫：app_rw，交易必須是 control 脈絡（同 proxy_link_view）。
-- 做什麼：碼有效（條件同 proxy_confirm_begin）時，回代傳謄本的 FileStore key 與 SHA-256，其餘零列。沒有任何寫入。
-- 為什麼：呼叫端在開確認的交易之前，先把謄本讀進記憶體。讀不到就不開交易，什麼都不建立，連結仍然有效，屋主能再按一次。
--   讀檔是外部 I/O，不能放在交易內（ADR-0012 決議 10）。key 只給伺服器端程式，route 不得回給前端。
CREATE FUNCTION registry.proxy_confirm_peek(p_code_hash text, p_now timestamptz)
RETURNS TABLE (object_key text, sha256 text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_confirm_peek 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.draft_transcript ->> 'object_key', r.draft_transcript ->> 'sha256'
    FROM registry.mandate_requests r
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.status = 'pending_owner'
     AND r.owner_org_id IS NULL
     AND r.proxy_confirmed_at IS NULL AND r.proxy_declined_at IS NULL AND r.link_revoked_at IS NULL
     AND p_now < r.link_expires_at
     AND r.draft IS NOT NULL AND r.draft_transcript IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = r.kind AND l.state = 'verified');
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_confirm_peek(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_confirm_peek(text, timestamptz) TO app_rw;

-- 6.5 registry.proxy_record_forward_failure：記錄謄本沒有轉成
-- 誰能呼叫：app_rw，而且交易必須開在該代辦帳號的組織脈絡：app.org_id 與 app.party_id 必須等於 registry.proxy_owners
--   裡這份申請的組織與 party，營運者脈絡被拒。不是就丟 42501。
-- 做什麼：申請已確認、還是待屋主確認、還沒記錄過時，寫 proxy_forward_failed_at。其餘什麼都不寫。
-- 回什麼：寫入時回一列 (申請 ID)，其餘零列。
-- 為什麼：確認的交易已提交，帳號與登錄不能還原。業者要看得到這份申請卡住了：proxy_requests_for_practice 把它算成核對未通過，
--   出口是重新建立一個代辦申請。公開的回應不受影響，仍然回 confirmed。
CREATE FUNCTION registry.proxy_record_forward_failure(p_request_id text, p_now timestamptz)
RETURNS TABLE (request_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_id    text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.org_id = v_org AND po.party_id = v_party AND po.request_id = p_request_id) THEN
    RAISE EXCEPTION 'registry.proxy_record_forward_failure 必須在該代辦帳號的組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  UPDATE registry.mandate_requests r
     SET proxy_forward_failed_at = p_now
   WHERE r.id = p_request_id AND r.owner_org_id = v_org
     AND r.proxy_confirmed_at IS NOT NULL AND r.status = 'pending_owner' AND r.proxy_forward_failed_at IS NULL
  RETURNING r.id INTO v_id;
  IF v_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_record_forward_failure(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_record_forward_failure(text, timestamptz) TO app_rw;
