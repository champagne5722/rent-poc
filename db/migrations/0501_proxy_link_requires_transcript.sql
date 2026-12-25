-- 代辦申請的確認連結：還沒代傳謄本時不能重發也不能作廢（#1521 第 4 項，ADR-0121 決議 4）。
--
-- 之前：registry.reissue_proxy_link 與 registry.revoke_proxy_link 只查狀態、屋主是否已確認、代填資料與是否失效，不查謄本。
--   業者頁只在代傳謄本之後給「重發」與「作廢」，所以這條規則只有畫面在擋。舊後台頁刪除後，直接呼叫 API 或函式仍能做。
-- 現在：兩個函式在 not_open 之後多一個結果 no_transcript（draft_transcript 是空值），什麼都不改。
--   沒有謄本的連結本來就打不開（registry.proxy_link_view 要求 draft_transcript），所以業者端的行為和屋主端一致。
--   作廢已作廢的連結仍回 already_revoked，什麼都不改；API 把它改回 409（link_already_revoked），不再當成冪等的 200。
-- 其他條件、結果代碼、SECURITY DEFINER、search_path 與權限不變。以 0090_proxy_requests.sql 的定義為底（之後沒有別的檔改過這兩個函式）。
-- 這個檔沒有 NOTICE。

-- registry.revoke_proxy_link：業者作廢確認連結
-- 回一列 outcome：revoked（作廢了）、already_revoked（本來就作廢了，什麼都沒改）、
--   not_found（不是呼叫者組織的代辦申請，含一般申請與不存在）、
--   not_open（屋主已確認、申請已送出或已結束、已失效，連結沒有作廢的意義）、
--   no_transcript（還沒代傳謄本，連結本來就打不開）。
CREATE OR REPLACE FUNCTION registry.revoke_proxy_link(p_request_id text, p_now timestamptz)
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
  -- 還沒代傳謄本：連結本來就打不開（proxy_link_view 要求 draft_transcript），作廢沒有意義（#1521）
  IF v_req.draft_transcript IS NULL THEN
    RETURN QUERY SELECT 'no_transcript'::text;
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
--   或代填資料已被清掉）、no_transcript（還沒代傳謄本，#1521）。
CREATE OR REPLACE FUNCTION registry.reissue_proxy_link(p_request_id text, p_code_hash text, p_now timestamptz)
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
  -- 還沒代傳謄本：重發的新碼也打不開，先代傳謄本（#1521）
  IF v_req.draft_transcript IS NULL THEN
    RETURN QUERY SELECT 'no_transcript'::text, NULL::timestamptz;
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
