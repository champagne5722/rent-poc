-- 代辦申請的屋主聯絡資料（MIL-265，ADR-0033 的補充）。由 runner 以 app_owner 執行。
-- 這是個資相關的 migration：新增一個存個資的欄位，與兩個公開入口的定義者函式。主控會讀全文。
--
-- 問題：代辦申請走委託管理時，合約送簽前的檢查要求委託人的戶籍地址、通訊地址與聯絡電話（公告應記載事項第 15 點）。
--   這三項只有委託人本人登入後能填。代辦帳號沒有人能登入，業者也不得代填，所以合約永遠送不出去。
-- 定案：屋主在代辦確認頁自己填這三項。確認時存在申請上，業者擬約與送簽前由平台帶入合約的 fields.mandatorContact
--   （與本人登入填寫的是同一個欄位）。送簽前的檢查不變。
--   已經確認、但缺這三項的舊申請：業者能請屋主補填。業者產生一個補填連結，屋主打開連結只填這三項，不重新確認。
--
-- 設計原則：
-- 1. 三項存在 registry.mandate_requests.proxy_owner_contact（jsonb，三個鍵）。只由本檔的定義者函式寫入，app_rw 沒有任何權限（0086）。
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
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. 欄位 -----------------------------------------------------------------------------------------------------
ALTER TABLE registry.mandate_requests
  ADD COLUMN proxy_owner_contact           jsonb,
  ADD COLUMN proxy_contact_link_expires_at timestamptz,
  ADD COLUMN proxy_contact_notice_version  text,
  ADD COLUMN proxy_contact_notice_at       timestamptz;

ALTER TABLE registry.mandate_requests
  ADD CONSTRAINT mandate_requests_proxy_owner_contact_shape CHECK (
    proxy_owner_contact IS NULL
    OR (proxy_owner IS NOT NULL
        AND proxy_confirmed_at IS NOT NULL
        AND jsonb_typeof(proxy_owner_contact) = 'object'
        AND proxy_owner_contact ?& ARRAY['registeredAddress', 'mailingAddress', 'phone']
        AND (proxy_owner_contact - 'registeredAddress' - 'mailingAddress' - 'phone') = '{}'::jsonb
        AND jsonb_typeof(proxy_owner_contact -> 'registeredAddress') = 'string'
        AND jsonb_typeof(proxy_owner_contact -> 'mailingAddress') = 'string'
        AND jsonb_typeof(proxy_owner_contact -> 'phone') = 'string'
        AND btrim(proxy_owner_contact ->> 'registeredAddress') <> ''
        AND btrim(proxy_owner_contact ->> 'mailingAddress') <> ''
        AND btrim(proxy_owner_contact ->> 'phone') <> ''
        AND char_length(proxy_owner_contact ->> 'registeredAddress') <= 200
        AND char_length(proxy_owner_contact ->> 'mailingAddress') <= 200
        AND char_length(proxy_owner_contact ->> 'phone') <= 30)
  ),
  ADD CONSTRAINT mandate_requests_proxy_contact_link_only_confirmed CHECK (
    proxy_contact_link_expires_at IS NULL OR (proxy_owner IS NOT NULL AND proxy_confirmed_at IS NOT NULL)
  ),
  -- 補填時讀過的告知版本與時間同有同無。只有已確認的代辦申請有。申請清掉三項之後，同意的紀錄仍然留著
  ADD CONSTRAINT mandate_requests_proxy_contact_notice_complete CHECK (
    (proxy_contact_notice_version IS NULL) = (proxy_contact_notice_at IS NULL)
    AND (proxy_contact_notice_version IS NULL OR (proxy_owner IS NOT NULL AND proxy_confirmed_at IS NOT NULL
                                                  AND proxy_contact_notice_version ~ '^[A-Za-z0-9._-]{1,40}$'))
  );

-- 2. 內部檢查：三項的形狀 --------------------------------------------------------------------------------------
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

-- 3. registry.proxy_record_owner_contact：屋主確認的同一個交易寫三項 ----------------------------------------------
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
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.org_id = v_org AND po.party_id = v_party AND po.request_id = p_request_id) THEN
    RAISE EXCEPTION 'registry.proxy_record_owner_contact 必須在該代辦帳號的組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300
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
REVOKE ALL ON FUNCTION registry.proxy_record_owner_contact(text, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_record_owner_contact(text, jsonb, timestamptz) TO app_rw;

-- 4. registry.request_mandator_contact：業者擬約時讀三項 ----------------------------------------------------------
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

-- 5. registry.proxy_contact_status：業者讀這份代辦申請的屋主聯絡資料狀態 --------------------------------------------------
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
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND o.kind = 'practice') THEN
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
REVOKE ALL ON FUNCTION registry.proxy_contact_status(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_status(text, timestamptz) TO app_rw;

-- 6. registry.issue_proxy_contact_link：業者請屋主補填 ------------------------------------------------------------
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
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND o.kind = 'practice') THEN
    RAISE EXCEPTION 'registry.issue_proxy_contact_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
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
REVOKE ALL ON FUNCTION registry.issue_proxy_contact_link(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.issue_proxy_contact_link(text, text, timestamptz) TO app_rw;

-- 7. 補填連結的公開入口 ------------------------------------------------------------------------------------------
-- 無效的碼的判斷（兩個公開函式共用）：碼的雜湊對到一份委託管理的代辦申請，屋主已確認，補填期限還沒到（p_now 早於
--   proxy_contact_link_expires_at），申請仍然開著（待屋主確認、待業者、已接受，合約還沒送出）。任何一項不符一律回零列。
-- p_now 與資料庫時間相差不得超過 5 分鐘。

-- 7.1 registry.proxy_contact_link_view：補填頁的資料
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
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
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
REVOKE ALL ON FUNCTION registry.proxy_contact_link_view(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_link_view(text, timestamptz) TO app_rw;

-- 7.2 registry.proxy_contact_fill：屋主補填三項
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
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'registry.proxy_contact_fill 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 OR NOT registry.proxy_owner_contact_ok(p_contact)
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
REVOKE ALL ON FUNCTION registry.proxy_contact_fill(text, jsonb, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_contact_fill(text, jsonb, text, timestamptz) TO app_rw;

-- 8. 申請到期時清掉三項 ----------------------------------------------------------------------------------------------
-- 與 0086 逐行相同，差異只有兩處：victims 多選「有三項的申請」，更新時一併把 proxy_owner_contact 清成 NULL。
-- 三項是屋主的個資，保存期間與代填的物件資料相同：申請到期就清掉。
CREATE OR REPLACE FUNCTION registry.expire_mandate_requests(p_now timestamptz)
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF p_now IS NULL OR p_now > clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'p_now 不得晚於資料庫時間' USING ERRCODE = '22023';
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
REVOKE ALL ON FUNCTION registry.expire_mandate_requests(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.expire_mandate_requests(timestamptz) TO app_rw;

-- 9. 申請走到其他終點時清掉三項 --------------------------------------------------------------------------------------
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
