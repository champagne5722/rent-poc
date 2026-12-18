-- 代辦申請
--
-- - 代辦帳號的屋主（registry）、公開的確認入口、補填聯絡資料、補送。

-- ============================================================================
-- 代辦申請：業者替不上線的屋主建立申請，屋主用確認連結確認一次（MIL-258 資料段一，ADR-0033，ADR-0029 決議 7）。
--
-- 安全相關：新增一張 registry 表、一個新的帳號種類、公開入口寫入另一個組織的資料的定義者函式。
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
--    代辦申請的碼在一般的連結頁與綁定函式查不到。
-- 3. 公開入口沒有組織脈絡。確認函式在「新屋主組織的脈絡」內執行，呼叫端先產生新組織與新 party 的 ID，
--    函式檢查脈絡與 ID 一致，再建帳號。無效的碼回零列，什麼都不寫。
-- 4. 無效、過期、作廢、已用過、已否認、格式錯誤、碼屬於一般申請，函式一律回零列，沒有第二個欄位能區分原因。
-- 5. 公開讀取只回確認需要的最少資料。不回物件是否在平台，不回任何核對狀態，不回別人的申請。
-- 6. 否認：連結立刻無效，寫稽核事件，不建立任何屋主的資料。業者端讀到的階段與待屋主確認相同。
-- 7. 業者讀進度只有四個值：待屋主確認、屋主已確認且平台核對中、核對未通過、已送出。

-- registry.proxy_owners：代辦帳號的對照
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

-- 登入的第三道守門：代辦帳號不能開 session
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

-- 登入前的連結頁
-- 誰能呼叫：app_rw，任何脈絡（登入前走 control 脈絡，沒有 app.org_id；登入後走組織脈絡）。
-- 回什麼：有效的連結回一列 (種類, 業者名稱, 統編, 已驗證的業別, 連結失效時間)；其餘回零列。
-- 零列涵蓋所有無效的原因，route 對它們回逐位元相同的回應：查無此碼、已過期、已送出或已收回（狀態不是待屋主確認）、
-- 業者的該業別已不是 verified、已被別的屋主組織綁定。函式不區分原因，也沒有第二個回傳欄位能區分。
-- 為什麼：業者的名稱、統編與業別是業者自己的公開資訊（ADR-0029：登入前只顯示這三項）。碼有 256 位元，查不出別的碼。
-- 不得回傳：代填的地址、建號、謄本、屋主組織、綁定與否、任何物件資料。
-- 綁定判斷：呼叫者是組織（平台除外）時，已被別的組織綁定的連結回零列。登入前、平台組織與發出這份申請的業者看不出綁定與否，
-- 一律當作沒有綁定，所以業者自己打開連結也探不出屋主有沒有開過（MIL-206 驗收 13，#855 丙段起依申請的業者那一方判斷）。
-- registry.mandate_request_link_view
-- 代辦申請的碼不能在一般的連結頁與綁定函式使用，所以這兩個函式都要求 proxy_owner 為空。
CREATE FUNCTION registry.mandate_request_link_view(p_code_hash text, p_now timestamptz)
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
  PERFORM control.require_clock(p_now);
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' OR p_now IS NULL THEN
    RETURN;
  END IF;
  IF v_org IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) INTO v_is_owner;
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
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified')
     AND (NOT v_is_owner OR r.practice_org_id = v_org OR r.owner_org_id IS NULL OR r.owner_org_id = v_org);
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_request_link_view(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_request_link_view(text, timestamp with time zone) TO app_rw;

-- 屋主綁定連結
-- 誰能呼叫：app_rw，在組織的成員脈絡內（平台組織除外，#855 丙段起任何組織都能是屋主）。平台組織的呼叫者一律回 not_owner，
-- 不論碼有沒有效，所以拿到碼的業者不能用這個函式探測碼的狀態。營運者脈絡被拒。
-- 做什麼：碼有效（待屋主確認、沒失效、對應業別仍是 verified）而且還沒被別的組織綁定時，把申請綁定到呼叫者的組織
-- （owner_org_id、claimed_at）。已被呼叫者自己的組織綁定時回 already_claimed，什麼都不寫。
-- 回傳一列 (outcome, request_id)：claimed、already_claimed、not_owner、unavailable。
-- unavailable 涵蓋所有無效的原因：查無此碼、已過期、已送出、已收回、業別失效、已被別的組織綁定。函式不區分，與連結頁一致。
-- 為什麼：綁定第一位登入的屋主組織，之後同一個連結只有它能用（持有連結的第二個人不能搶先送出）。
-- 這一步不寫任何業者讀得到的資料。業者讀申請的函式不回傳 owner_org_id 與 claimed_at。
-- registry.claim_mandate_request
CREATE FUNCTION registry.claim_mandate_request(p_code_hash text, p_now timestamptz)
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
  PERFORM control.require_clock_w(p_now, 'registry.claim_mandate_request');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.claim_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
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
     -- 業者不得綁定自己發出的申請：同一個組織得同時持有資產與代管，但不委託自己（#855 丙段）
     AND r.practice_org_id <> v_org
     AND EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = r.entity_id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified')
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
REVOKE ALL ON FUNCTION registry.claim_mandate_request(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.claim_mandate_request(text, timestamp with time zone) TO app_rw;

-- 業者端的函式
-- 業者端函式共同的規則：
--   誰能呼叫：app_rw，在有執業主體的組織（registry.org_has_practice_entity）的成員脈絡內，而且呼叫者在組織的角色是 admin 或 staff。
--     營運者脈絡、沒有組織脈絡、屋主組織、viewer 都丟 42501。別的組織的申請、一般申請與不存在的申請，一律回同一個結果（not_found 或零列）。
--   時間：p_now 與資料庫時間相差不得超過 5 分鐘（前後都擋），否則 22023。
--
-- registry.create_proxy_request：業者建立代辦申請
-- 輸入：p_id（新申請 ID）、p_kind（management、master_lease 或 letting_mandate）、p_code_hash（確認連結碼的 SHA-256，函式不接觸明碼）、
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
  PERFORM control.note_demo_write('registry.create_proxy_request', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.create_proxy_request 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  v_name := btrim(p_owner_name);
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' OR p_now IS NULL OR NOT control.clock_ok(p_now)
     OR p_kind IS NULL OR p_kind NOT IN ('management', 'master_lease', 'letting_mandate')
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
   WHERE e.org_id = v_org AND l.kind = registry.request_license_kind(p_kind) AND l.state = 'verified';
  IF v_entity IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, draft, proxy_owner, created_at, link_expires_at)
  VALUES (p_id, p_kind, v_org, v_entity, v_party, p_code_hash, p_draft, jsonb_build_object('name', v_name), p_now, p_now + interval '168 hours');

  RETURN QUERY SELECT r.id, r.kind, r.status, r.created_at, r.link_expires_at FROM registry.mandate_requests r WHERE r.id = p_id;
END
$$;
REVOKE ALL ON FUNCTION registry.create_proxy_request(text, text, text, jsonb, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_proxy_request(text, text, text, jsonb, text, timestamp with time zone) TO app_rw;

-- registry.revoke_proxy_link：業者作廢確認連結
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
  PERFORM control.note_demo_write('registry.revoke_proxy_link', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.revoke_proxy_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
REVOKE ALL ON FUNCTION registry.revoke_proxy_link(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.revoke_proxy_link(text, timestamp with time zone) TO app_rw;

-- registry.reissue_proxy_link：業者重發確認連結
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
  PERFORM control.note_demo_write('registry.reissue_proxy_link', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.reissue_proxy_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now)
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
REVOKE ALL ON FUNCTION registry.reissue_proxy_link(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reissue_proxy_link(text, text, timestamp with time zone) TO app_rw;

-- registry.proxy_requests_for_practice：業者讀自己的代辦申請與進度
-- p_id 為 NULL 時列出呼叫者組織的代辦申請（最新的 200 筆），有值時只回那一筆。
-- 回什麼：申請 ID、種類、階段、有效的狀態、屋主姓名（業者自己填的）、建立與連結失效時間、連結是否被業者作廢、有沒有代傳謄本。
-- 階段只有四個值：
--   awaiting_owner  待屋主確認（沒確認，不論連結有沒有被開過或被否認）。
--   checking        屋主已確認且平台核對中（含被個案擋住、已核對但物件還沒成立、補送還沒執行。業者分不出個案的存在）。
--   check_failed    核對未通過（屋主組織的節點核對沒通過，或屋主確認後謄本沒有轉成，proxy_forward_failed_at 有值）。
--                   業者的出口是重新建立一個代辦申請。
--   submitted       已送出（申請已不是待屋主確認，含已接受、已收回、已結束等，由申請本身的狀態說明）。
-- 不回：屋主有沒有開過連結、有沒有否認、核對未通過的原因、個案、屋主組織與代辦帳號的任何編號。
-- 讀節點的做法：暫時把 app.org_id 設成屋主組織，讀完還原。org 表的 RLS 照常生效。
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
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND registry.org_has_practice_entity(o.id)) THEN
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
REVOKE ALL ON FUNCTION registry.proxy_requests_for_practice(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_requests_for_practice(text, timestamp with time zone) TO app_rw;

-- 公開入口的函式
-- 無效的碼的判斷（三個公開函式共用）：碼的雜湊對到一份代辦申請（proxy_owner 不為空），
--   而且申請是待屋主確認、還沒綁定屋主組織、沒有確認也沒有否認、連結沒有被作廢、沒有失效（p_now 早於 link_expires_at）、
--   代填資料與代傳謄本都在、業者對應的業別仍是 verified。任何一項不符一律回零列。
-- 為什麼要求有代傳謄本：屋主確認後帳號沒有人能登入，沒有人能補傳謄本。沒有謄本的申請確認後會永遠卡在核對之前。
-- p_now 與資料庫時間相差不得超過 5 分鐘（前後都擋）：傳過去的時間會讓已失效的連結看起來還有效，傳未來的時間會讓有效期變短。
--
-- registry.proxy_link_view：確認頁的資料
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
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified');
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_link_view(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_link_view(text, timestamp with time zone) TO app_rw;

-- registry.proxy_confirm_begin：屋主確認的第一步，建代辦帳號並綁定申請
-- 誰能呼叫：app_rw，而且交易必須開在「新屋主組織」的脈絡：app.org_id 等於 p_org_id，app.party_id 等於 p_party_id，
--   app.operator_id 是空的。不是就丟 42501。呼叫端（TypeScript 的 confirmProxyRequest）先產生四個新的 ULID，再開這樣的交易。
--   這是 createOwnerOrg 的做法：control 的表不掛組織 RLS，所以新組織的交易寫得進去。
-- 輸入：p_code_hash；四個新 ID（組織、party、user、成員關係）與申請的代辦帳號列 ID 由 party ID 推出，不另外傳；
--   p_notice_version（屋主讀過的個資告知版本）、p_statement_version（確認文字版本）、p_ua_sha256（使用者代理字串的雜湊）、p_now。
--   輸入形狀不對丟 22023，這個檢查在查碼之前，與碼是否有效無關。
-- 做什麼（只在碼有效時，同一個交易，任何一步失敗整個交易還原）：
--   1. control.parties：email 是 owner-<小寫 party ID>@proxy.invalid，顯示名稱是業者填的屋主姓名。
--   2. control.users、control.orgs（名稱是「姓名（代辦帳號）」，營運者在核對與個案的畫面靠它看出這一方是代辦帳號）、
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
  PERFORM control.note_demo_write('registry.proxy_confirm_begin', p_now);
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
     OR p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified')
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_name := v_req.proxy_owner ->> 'name';
  INSERT INTO control.parties (id, email, display_name, created_at)
  VALUES (p_party_id, 'owner-' || lower(p_party_id) || '@proxy.invalid', v_name, p_now);
  INSERT INTO control.users (id, party_id, created_at) VALUES (p_user_id, p_party_id, p_now);
  INSERT INTO control.orgs (id, name, created_at) VALUES (p_org_id, v_name || '（代辦帳號）', p_now);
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
REVOKE ALL ON FUNCTION registry.proxy_confirm_begin(text, text, text, text, text, text, text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_confirm_begin(text, text, text, text, text, text, text, text, timestamp with time zone) TO app_rw;

-- registry.proxy_decline：屋主否認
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
  PERFORM control.note_demo_write('registry.proxy_decline', p_now);
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_decline 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified')
  RETURNING r.id INTO v_id;
  IF v_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_decline(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_decline(text, timestamp with time zone) TO app_rw;

-- registry.proxy_confirm_peek：確認之前，讀出代傳謄本的位置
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
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified');
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_confirm_peek(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_confirm_peek(text, timestamp with time zone) TO app_rw;

-- registry.proxy_record_forward_failure：記錄謄本沒有轉成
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
  PERFORM control.note_demo_write('registry.proxy_record_forward_failure', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.org_id = v_org AND po.party_id = v_party AND po.request_id = p_request_id) THEN
    RAISE EXCEPTION 'registry.proxy_record_forward_failure 必須在該代辦帳號的組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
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
REVOKE ALL ON FUNCTION registry.proxy_record_forward_failure(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_record_forward_failure(text, timestamp with time zone) TO app_rw;

-- 代辦申請的補送：列出「屋主已確認、物件已成立、還沒送出」的申請（MIL-258 資料段二）。
--
-- 安全相關：新增一個 app_rw 能執行的定義者函式，讀 registry.proxy_owners（app_rw 沒有權限）。
--
-- 背景：代辦帳號的屋主確認之後不會回來（沒有人能登入代辦帳號）。申請的最後一步是屋主送出，所以平台的排程要替屋主送出。
-- 排程（src/lib/jobs/timers/proxy-resubmit.ts）逐組織掃描，在代辦帳號的組織脈絡呼叫既有的 registry.submit_mandate_request。
-- 這一節只新增「掃描用」的唯讀函式。不改 submit_mandate_request、accept_mandate_request、request_valid_for_unit，也不改案件建立的閘。
--
-- 「物件已成立」的判斷不另寫一份：呼叫既有的 registry.submittable_unit_ids（送出函式自己的閘用的是同一個函式）。
-- 送出函式在補送當下還會再判一次，所以掃描與送出之間狀態變了也不會送出。
--
-- registry.proxy_requests_ready_to_submit
-- 誰能呼叫：app_rw，而且交易必須是「組織脈絡、沒有成員身分」：app.org_id 有值，app.party_id 與 app.operator_id 都是空的。
--   有成員身分（一般使用者）或營運者脈絡丟 42501。這是排程的脈絡（scan-timers 逐組織只設 app.org_id）。
--   組織不是代辦帳號的組織時回零列，不丟錯：排程對每一個組織都會掃一次。
-- 回什麼：只回這個組織自己的代辦申請，而且同時符合這些條件的列 (申請 ID、代辦帳號的 party、確認時選的租賃單位)：
--   1. 代辦申請（proxy_owner 不為空），屋主已確認，沒有否認。
--   2. 申請還是待屋主確認，而且沒有失效（p_now 早於 link_expires_at，確認時已延長到 30 日）。
--   3. 屋主確認時登錄了租賃單位（confirmed_unit_id 不為空）。
--   4. 謄本沒有轉不成（proxy_forward_failed_at 為空）。轉不成的申請業者讀到「核對未通過」，排程不處理。
--   5. 這個租賃單位在 registry.submittable_unit_ids 裡：物件已核對成立。
-- 沒確認的、已否認的、已失效的、物件還沒成立的，一律零列。
-- p_request_id 不為空時只看那一份申請（fire 用它在補送前重新核對）。
-- p_now 由呼叫端提供，與資料庫時間相差不得超過 5 分鐘。
-- 不得回傳：業者、屋主姓名、物件資料、謄本、確認連結。回的 party 編號只給排程設定脈絡用，route 不會把它回給前端。
-- 沒有任何寫入。
CREATE FUNCTION registry.proxy_requests_ready_to_submit(p_request_id text, p_now timestamptz)
RETURNS TABLE (request_id text, party_id text, unit_id text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL
     OR nullif(current_setting('app.party_id', true), '') IS NOT NULL
     OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.proxy_requests_ready_to_submit 必須在沒有成員身分的組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, po.party_id, r.confirmed_unit_id
    FROM registry.proxy_owners po
    JOIN registry.mandate_requests r ON r.id = po.request_id AND r.owner_org_id = po.org_id
   WHERE po.org_id = v_org
     AND (p_request_id IS NULL OR r.id = p_request_id)
     AND r.proxy_owner IS NOT NULL
     AND r.proxy_confirmed_at IS NOT NULL
     AND r.proxy_declined_at IS NULL
     AND r.proxy_forward_failed_at IS NULL
     AND r.status = 'pending_owner'
     AND r.confirmed_unit_id IS NOT NULL
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) <> 'expired'
     AND EXISTS (SELECT 1 FROM registry.submittable_unit_ids(ARRAY[r.confirmed_unit_id]) AS s WHERE s = r.confirmed_unit_id)
   ORDER BY r.id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_requests_ready_to_submit(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_requests_ready_to_submit(text, timestamp with time zone) TO app_rw;

-- ============================================================================
-- 代辦申請的屋主聯絡資料（MIL-265，ADR-0033 的補充）。
-- 個資相關：新增一個存個資的欄位，與兩個公開入口的定義者函式。
--
-- 問題：代辦申請走委託管理時，合約送簽前的檢查要求委託人的戶籍地址、通訊地址與聯絡電話（公告應記載事項第 15 點）。
--   這三項只有委託人本人登入後能填。代辦帳號沒有人能登入，業者也不得代填，所以合約永遠送不出去。
-- 定案：屋主在代辦確認頁自己填這三項。確認時存在申請上，業者擬約與送簽前由平台帶入合約的 fields.mandatorContact
--   （與本人登入填寫的是同一個欄位）。
--   已經確認、但缺這三項的舊申請：業者能請屋主補填。業者產生一個補填連結，屋主打開連結只填這三項，不重新確認。
--
-- 設計原則：
-- 1. 三項存在 registry.mandate_requests.proxy_owner_contact（jsonb，三個鍵）。只由本檔的定義者函式寫入，app_rw 沒有任何權限。
--    只有代辦申請、而且屋主已確認，欄位才能有值（CHECK）。
-- 2. 業者讀三項只經 registry.request_mandator_contact，條件同 request_manager（申請是呼叫者組織的，而且申請現在有效）。
--    業者讀到的目的只有一個：平台帶入合約草稿。業者不能寫這三項。
-- 3. 補填連結沿用 mandate_requests.code_hash，另加期限欄位 proxy_contact_link_expires_at（7 天）。
--    確認用的函式都要求 proxy_confirmed_at 是空的，所以補填連結的碼拿不到確認頁。
--    補填成功後碼立刻失效（換成隨機的雜湊），連結只能用一次。
--    補填時屋主要先讀新增的告知（代辦告知第三版）並勾選同意，函式把讀過的版本與時間記在 proxy_contact_notice_version 與
--    proxy_contact_notice_at。屋主確認時同意的是第二版，現在多蒐集三項，所以補填要另外記一筆。
--    在確認頁填三項的，確認時記的 proxy_notice_version 就是第三版，不用另外記。
-- 4. 無效、過期、已用過、申請已結束或合約已送出、格式錯誤、碼屬於一般申請，補填函式一律回零列。
-- 5. 申請到期時 registry.expire_mandate_requests 同時清掉這三項（與代填資料同一個保存期間）。
--    申請走到其他終點（已否認、已收回、已結束、已完成）時，觸發器 mandate_requests_clear_proxy_contact 也清掉：
--    那時合約已有自己的一份，或用途已消失。觸發器不改任何已發佈的函式。

-- 內部檢查：三項的形狀
-- 兩個寫入函式共用。格式（電話的字元）由應用程式檢查，這裡擋的是形狀與長度，與上面的 CHECK 一致。
CREATE FUNCTION registry.proxy_owner_contact_ok(p_contact jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_contact IS NOT NULL
     AND jsonb_typeof(p_contact) = 'object'
     AND p_contact ?& ARRAY['registeredAddress', 'mailingAddress', 'phone']
     AND (p_contact - 'registeredAddress' - 'mailingAddress' - 'phone') = '{}'::jsonb
     AND jsonb_typeof(p_contact -> 'registeredAddress') = 'string'
     AND jsonb_typeof(p_contact -> 'mailingAddress') = 'string'
     AND jsonb_typeof(p_contact -> 'phone') = 'string'
     AND btrim(p_contact ->> 'registeredAddress') <> ''
     AND btrim(p_contact ->> 'mailingAddress') <> ''
     AND btrim(p_contact ->> 'phone') <> ''
     AND char_length(p_contact ->> 'registeredAddress') <= 200
     AND char_length(p_contact ->> 'mailingAddress') <= 200
     AND char_length(p_contact ->> 'phone') <= 30
$$;
REVOKE ALL ON FUNCTION registry.proxy_owner_contact_ok(jsonb) FROM PUBLIC;

-- registry.proxy_record_owner_contact：屋主確認的同一個交易寫三項
-- 誰能呼叫：app_rw，而且交易必須開在該代辦帳號的組織脈絡（同 proxy_record_forward_failure）：app.org_id 與 app.party_id
--   必須等於 registry.proxy_owners 裡這份申請的組織與 party，營運者脈絡被拒。不是就丟 42501。
-- 輸入：p_request_id、p_contact（三個鍵 registeredAddress、mailingAddress、phone。可以是 NULL，有值時形狀不對丟 22023）、p_now。
-- 做什麼：只有委託管理申請需要這三項（契約第十五點只有委託管理合約印它們）。申請已確認、還是待屋主確認時：
--   委託管理申請有 p_contact：寫 proxy_owner_contact，outcome 是 recorded。
--   委託管理申請沒有 p_contact：什麼都不寫，outcome 是 required。呼叫端還原整個確認交易。
--   其他種類的申請：什麼都不寫，丟掉 p_contact（不蒐集用不到的個資），outcome 是 not_needed。
-- 回什麼：符合條件時回一列 (request_id, outcome)，其餘零列。
-- 為什麼：確認與這三項在同一個交易，任何一步失敗整個還原，所以確認成立的委託管理申請一定有這三項。
CREATE FUNCTION registry.proxy_record_owner_contact(p_request_id text, p_contact jsonb, p_now timestamptz)
RETURNS TABLE (request_id text, outcome text)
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
  PERFORM control.note_demo_write('registry.proxy_record_owner_contact', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.org_id = v_org AND po.party_id = v_party AND po.request_id = p_request_id) THEN
    RAISE EXCEPTION 'registry.proxy_record_owner_contact 必須在該代辦帳號的組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now)
     OR (p_contact IS NOT NULL AND NOT registry.proxy_owner_contact_ok(p_contact)) THEN
    RAISE EXCEPTION '時間或聯絡資料的形狀不符' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.owner_org_id = v_org AND r.proxy_confirmed_at IS NOT NULL AND r.status = 'pending_owner'
   FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_req.kind <> 'management' THEN
    RETURN QUERY SELECT v_req.id, 'not_needed'::text;
    RETURN;
  END IF;
  IF p_contact IS NULL THEN
    RETURN QUERY SELECT v_req.id, 'required'::text;
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r SET proxy_owner_contact = p_contact WHERE r.id = v_req.id;
  RETURN QUERY SELECT v_req.id, 'recorded'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_record_owner_contact(text, jsonb, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_record_owner_contact(text, jsonb, timestamp with time zone) TO app_rw;

-- registry.request_mandator_contact：業者擬約時讀三項
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內（同 request_manager）。營運者脈絡 42501。沒有組織脈絡回零列。
-- 回什麼：申請是呼叫者組織的、現在對至少一個單位有效、屋主已填三項時，一列 (registered_address, mailing_address, phone)。
--   別的組織的申請、不存在的申請、申請無效、一般申請、屋主還沒填，一律零列，逐位元相同。
-- 為什麼：契約第十五點要印委託人的三項。代辦帳號沒有人能登入，所以由申請帶入合約草稿，與本人登入填寫的是同一個欄位。
--   一般申請的委託人自己登入填，這個函式對它回零列，不會蓋掉委託人填的值。
CREATE FUNCTION registry.request_mandator_contact(p_request_id text)
RETURNS TABLE (registered_address text, mailing_address text, phone text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.request_mandator_contact 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.proxy_owner_contact ->> 'registeredAddress', r.proxy_owner_contact ->> 'mailingAddress', r.proxy_owner_contact ->> 'phone'
    FROM registry.mandate_requests r
   WHERE v_org IS NOT NULL
     AND r.id = p_request_id
     AND r.practice_org_id = v_org
     AND r.proxy_owner IS NOT NULL
     AND r.proxy_owner_contact IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = r.id AND registry.request_valid_for_unit(r.id, mu.rental_unit_id));
END
$$;
REVOKE ALL ON FUNCTION registry.request_mandator_contact(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_mandator_contact(text) TO app_rw;

-- registry.proxy_contact_status：業者讀這份代辦申請的屋主聯絡資料狀態
-- 誰能呼叫：app_rw，業者組織的成員（同 proxy_requests_for_practice）。
-- 回一列 (status)，只有狀態，不含三項的內容：
--   not_needed  不是委託管理申請。契約沒有這三項，不蒐集。
--   awaiting  屋主還沒確認。確認時會一併填。
--   filled    三項已填。
--   missing   屋主已確認，但三項沒填（舊申請），申請仍然開著。業者能產生補填連結。
--   closed    屋主已確認，三項沒填，但申請已結束、失效，或合約已送出。補填也進不了合約，業者的出口是重新建立一個代辦申請。
-- 別的組織的申請、一般申請與不存在的申請都回零列，逐位元相同。
CREATE FUNCTION registry.proxy_contact_status(p_request_id text, p_now timestamptz)
RETURNS TABLE (status text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  r       registry.mandate_requests;
  v_open  boolean;
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.proxy_contact_status 必須由業者組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  SELECT q.* INTO r FROM registry.mandate_requests q
   WHERE q.id = p_request_id AND q.practice_org_id = v_org AND q.proxy_owner IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_open := r.contract_sent_at IS NULL
    AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now)
        IN ('pending_owner', 'pending_practice', 'accepted');
  status := CASE
    WHEN r.kind <> 'management' THEN 'not_needed'
    WHEN r.proxy_confirmed_at IS NULL THEN 'awaiting'
    WHEN r.proxy_owner_contact IS NOT NULL THEN 'filled'
    WHEN v_open THEN 'missing'
    ELSE 'closed'
  END;
  RETURN NEXT;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_contact_status(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_status(text, timestamp with time zone) TO app_rw;

-- registry.issue_proxy_contact_link：業者請屋主補填
-- 誰能呼叫：app_rw，業者組織的 admin 或 staff（同 reissue_proxy_link）。
-- 輸入：p_code_hash 是新碼的 SHA-256。
-- 做什麼：屋主已確認、申請仍然開著（待屋主確認、待業者、已接受，而且合約還沒送出）時，換新碼，補填期限設成 p_now 起 7 天。
--   舊的補填碼立刻無效。不動申請本身的期限與狀態。
-- 回一列 (outcome, link_expires_at)：issued、not_found（別的組織的、一般申請、不存在）、
--   not_open（不是委託管理申請；屋主還沒確認，要用確認連結；或申請已結束、失效、合約已送出）。
CREATE FUNCTION registry.issue_proxy_contact_link(p_request_id text, p_code_hash text, p_now timestamptz)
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
  PERFORM control.note_demo_write('registry.issue_proxy_contact_link', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.issue_proxy_contact_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now)
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION '時間或碼的雜湊格式不符' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.practice_org_id = v_org AND r.proxy_owner IS NOT NULL FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_req.kind <> 'management' OR v_req.proxy_confirmed_at IS NULL OR v_req.contract_sent_at IS NOT NULL
     OR registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
        NOT IN ('pending_owner', 'pending_practice', 'accepted') THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz;
    RETURN;
  END IF;
  v_until := p_now + interval '168 hours';
  UPDATE registry.mandate_requests r
     SET code_hash = p_code_hash, proxy_contact_link_expires_at = v_until
   WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'issued'::text, v_until;
END
$$;
REVOKE ALL ON FUNCTION registry.issue_proxy_contact_link(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.issue_proxy_contact_link(text, text, timestamp with time zone) TO app_rw;

-- 補填連結的公開入口
-- 無效的碼的判斷（兩個公開函式共用）：碼的雜湊對到一份委託管理的代辦申請，屋主已確認，補填期限還沒到（p_now 早於
--   proxy_contact_link_expires_at），申請仍然開著（待屋主確認、待業者、已接受，合約還沒送出）。任何一項不符一律回零列。
-- p_now 與資料庫時間相差不得超過 5 分鐘。
--
-- registry.proxy_contact_link_view：補填頁的資料
-- 誰能呼叫：app_rw，交易必須是 control 脈絡（同 proxy_link_view）。
-- 回什麼：有效的連結回一列 (種類、業者名稱、統編、屋主姓名、物件地址)，其餘零列。物件地址是業者代填的，申請送出之後代填資料已清掉，
--   這時是空值。不回已填的三項，不回物件是否在平台與核對狀態。沒有任何寫入。
CREATE FUNCTION registry.proxy_contact_link_view(p_code_hash text, p_now timestamptz)
RETURNS TABLE (kind text, practice_name text, tax_id text, owner_name text, property_address text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_contact_link_view 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION '時間必須由呼叫端提供，而且與資料庫時間相差不得超過 5 分鐘' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.kind, e.name, e.tax_id, r.proxy_owner ->> 'name', r.draft ->> 'address'
    FROM registry.mandate_requests r
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.kind = 'management'
     AND r.proxy_confirmed_at IS NOT NULL
     AND r.proxy_contact_link_expires_at IS NOT NULL AND p_now < r.proxy_contact_link_expires_at
     AND r.contract_sent_at IS NULL
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now)
         IN ('pending_owner', 'pending_practice', 'accepted');
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_contact_link_view(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_link_view(text, timestamp with time zone) TO app_rw;

-- registry.proxy_contact_fill：屋主補填三項
-- 誰能呼叫：app_rw，交易必須是 control 脈絡。
-- 輸入：p_code_hash、p_contact（三個鍵）、p_notice_version（屋主讀過並同意的代辦告知版本，格式 ^[A-Za-z0-9._-]{1,40}$）、p_now。
--   形狀不對丟 22023，這個檢查在查碼之前，與碼是否有效無關。呼叫端已核對版本是現行版本。
-- 做什麼（碼有效時）：寫 proxy_owner_contact，記錄 proxy_contact_notice_version 與 proxy_contact_notice_at，補填期限清空，
--   碼換成隨機的雜湊（連結只能用一次）。在業者的稽核鏈寫 request.proxy_contact_fill（行為者是系統，payload 只有告知版本，不放三項）。
-- 回什麼：有效的碼回一列 (申請 ID)，其餘零列。
CREATE FUNCTION registry.proxy_contact_fill(p_code_hash text, p_contact jsonb, p_notice_version text, p_now timestamptz)
RETURNS TABLE (request_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_req registry.mandate_requests;
BEGIN
  PERFORM control.note_demo_write('registry.proxy_contact_fill', p_now);
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_contact_fill 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now) OR NOT registry.proxy_owner_contact_ok(p_contact)
     OR p_notice_version IS NULL OR p_notice_version !~ '^[A-Za-z0-9._-]{1,40}$' THEN
    RAISE EXCEPTION '時間、告知版本或聯絡資料的形狀不符' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.* INTO v_req
    FROM registry.mandate_requests r
   WHERE r.code_hash = p_code_hash
     AND r.proxy_owner IS NOT NULL
     AND r.kind = 'management'
     AND r.proxy_confirmed_at IS NOT NULL
     AND r.proxy_contact_link_expires_at IS NOT NULL AND p_now < r.proxy_contact_link_expires_at
     AND r.contract_sent_at IS NULL
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now)
         IN ('pending_owner', 'pending_practice', 'accepted')
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r
     SET proxy_owner_contact = p_contact,
         proxy_contact_notice_version = p_notice_version,
         proxy_contact_notice_at = p_now,
         proxy_contact_link_expires_at = NULL,
         code_hash = encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex')
   WHERE r.id = v_req.id;
  -- 業者的稽核鏈：業者看得到屋主已補填是設計（contact_status 變成 filled）。行為者是系統，不放代辦帳號的編號
  PERFORM pg_catalog.set_config('app.org_id', v_req.practice_org_id, true);
  PERFORM audit.append('request.proxy_contact_fill', 'mandate_request', v_req.id, jsonb_build_object('notice_version', p_notice_version), 'system', NULL);
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  RETURN QUERY SELECT v_req.id;
END
$$;
REVOKE ALL ON FUNCTION registry.proxy_contact_fill(text, jsonb, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_fill(text, jsonb, text, timestamp with time zone) TO app_rw;

-- 清除失效申請的代填資料與謄本
-- 誰能呼叫：app_rw，任何脈絡。業者端的清單與產生連結的 route 順手呼叫，也可以由排程呼叫。
-- 做什麼：待屋主確認而且連結已失效的申請，把 draft 與 draft_transcript 清成 NULL（代填資料不能再使用）。
-- 回傳被清掉的謄本檔案 key，呼叫端把檔案從 FileStore 刪除。回傳值只有 key，不帶申請 ID、組織或個資。
-- 為什麼：失效後讀取的函式本來就不回傳代填資料，這裡再把資料真的清掉，檔案也不留。
-- p_now 不得晚於資料庫時間超過 5 分鐘：這個函式會永久清資料，不能靠傳入未來的時間清掉還沒失效的申請。
-- 申請到期時清掉三項
-- victims 多選「有三項的申請」，更新時一併把 proxy_owner_contact 清成 NULL。
-- 三項是屋主的個資，保存期間與代填的物件資料相同：申請到期就清掉。
CREATE FUNCTION registry.expire_mandate_requests(p_now timestamptz)
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  PERFORM control.note_demo_write('registry.expire_mandate_requests', p_now);
  IF p_now IS NULL OR NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH victims AS (
    SELECT r.id, r.draft_transcript ->> 'object_key' AS object_key
      FROM registry.mandate_requests r
     WHERE r.status = 'pending_owner' AND p_now >= r.link_expires_at
       AND (r.draft IS NOT NULL OR r.draft_transcript IS NOT NULL OR r.proxy_owner_contact IS NOT NULL)
       FOR UPDATE OF r
  ), cleared AS (
    UPDATE registry.mandate_requests r
       SET draft = NULL, draft_transcript = NULL, proxy_owner_contact = NULL
      FROM victims v
     WHERE r.id = v.id
    RETURNING v.object_key
  )
  SELECT c.object_key FROM cleared c WHERE c.object_key IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.expire_mandate_requests(timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.expire_mandate_requests(timestamp with time zone) TO app_rw;

-- 申請走到其他終點時清掉三項
-- 申請的狀態變成 declined（被拒）、withdrawn（收回）、ended（結束）或 completed（合約全員簽完，申請完成）時，把 proxy_owner_contact
-- 清成 NULL。那時合約已有自己的一份，或用途已消失。補填的期限一併清掉，補填連結同時失效。
-- 用觸發器，不改任何已發佈的狀態轉換函式。觸發器函式以呼叫者的身分執行，只改正在更新的那一列（NEW）。
-- 補填同意的紀錄（proxy_contact_notice_version 與 proxy_contact_notice_at）留著，那是屋主同意過的證據，不是個資本身。
CREATE FUNCTION registry.mandate_requests_clear_proxy_contact() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.proxy_owner_contact := NULL;
  NEW.proxy_contact_link_expires_at := NULL;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_requests_clear_proxy_contact() FROM PUBLIC;

CREATE TRIGGER mandate_requests_clear_proxy_contact
  BEFORE UPDATE OF status ON registry.mandate_requests
  FOR EACH ROW
  WHEN (NEW.status IN ('declined', 'withdrawn', 'ended', 'completed')
        AND (NEW.proxy_owner_contact IS NOT NULL OR NEW.proxy_contact_link_expires_at IS NOT NULL))
  EXECUTE FUNCTION registry.mandate_requests_clear_proxy_contact();
