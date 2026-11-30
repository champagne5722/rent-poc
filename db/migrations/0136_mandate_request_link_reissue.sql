-- 一般申請的連結重新產生（GitHub #253）。由 runner 以 app_owner 執行。
-- 這是安全相關的 migration：新增一個定義者函式，替換申請連結的雜湊。主控會讀全文。
--
-- 問題：業者產生委託管理申請或住宅包租申請的連結後，連結的明碼只在產生的當下回應出現（資料庫只存雜湊）。
--   業者沒有複製或弄丟時，沒有重發的入口。代辦申請已有重發（0126 的 registry.reissue_proxy_link）。
-- 做法：照 reissue_proxy_link，對一般申請（proxy_owner 為空）做同樣的事。
--   - 換新碼的雜湊，連結失效時間重算成 p_now 起 7 天。舊碼立刻查無此列，連結頁、綁定函式對它回零列，
--     與查無此碼逐位元相同（0086 的 mandate_request_link_view 與 claim_mandate_request 沒有改）。
--   - 只有待屋主確認、沒失效的申請能重發。屋主已送出、已收回、已被接受、已結束的申請回 not_open。
--   - 「已被屋主使用」只看申請有沒有送出，不看屋主有沒有綁定。原因：0086 的設計是業者讀到的內容不得因屋主有沒有
--     打開或綁定連結而不同（MIL-206 驗收 13）。綁定了就回 not_open，業者就能從重發的結果探出屋主開過連結。
--     綁定的屋主組織（owner_org_id）保留不動。新連結只有已綁定的屋主組織能用，其他組織打開新連結與無效連結相同。
--   - 對應的業別已不是 verified 時回 not_open。理由同 create_mandate_request：連結頁對這種申請回零列，發出去也打不開。
--   - 代辦申請（proxy_owner 不為空）在這裡視為不存在。它們有自己的重發入口。
-- 稽核事件 request.link_reissue 由呼叫端在同一個交易寫入，payload 是空的，不放碼。

-- registry.reissue_mandate_request_link：業者重新產生一般申請的連結
-- 誰能呼叫：app_rw，業者組織（kind = practice）的 admin 或 staff 成員脈絡。營運者脈絡被拒。
-- 輸入：p_code_hash 是新碼的 SHA-256，由呼叫端產生，函式不接觸明碼。p_now 與資料庫時間相差不得超過 5 分鐘。
-- 回一列 (outcome, link_expires_at)：
--   reissued   換碼成功。
--   not_found  不是呼叫者組織的申請、不存在、或是代辦申請。三種情況逐位元相同。
--   not_open   申請已送出、已收回、已結束、已失效，或對應的業別已不是 verified。
CREATE FUNCTION registry.reissue_mandate_request_link(p_request_id text, p_code_hash text, p_now timestamptz)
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
    RAISE EXCEPTION 'registry.reissue_mandate_request_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION '時間或碼的雜湊格式不符' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.practice_org_id = v_org AND r.proxy_owner IS NULL FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner'
     OR registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired'
     OR NOT EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = v_req.entity_id AND l.kind = v_req.kind AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz;
    RETURN;
  END IF;
  v_until := p_now + interval '168 hours';
  -- 只換碼與期限。owner_org_id、claimed_at、代填資料與謄本都不動
  UPDATE registry.mandate_requests r SET code_hash = p_code_hash, link_expires_at = v_until WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'reissued'::text, v_until;
END
$$;
REVOKE ALL ON FUNCTION registry.reissue_mandate_request_link(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reissue_mandate_request_link(text, text, timestamptz) TO app_rw;
