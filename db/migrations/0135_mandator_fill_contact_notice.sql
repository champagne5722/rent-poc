-- 委託管理的兩則通知（GitHub #252，手冊稽核的「不順 3」與「文字 2」）。由 runner 以 app_owner 執行。
--
-- 1. 業者擬好委託管理合約草稿，而委託人的戶籍地址、通訊地址與聯絡電話還沒填時，通知屋主去填。
--    新函式 registry.notify_mandator_fill_contact，新通知種類 mandate.fill_contact。
-- 2. 委託結束的通知改文字。重建 registry.notify_mandate_ended（0112），簽章、權限與判斷不變，只改標題與本文。
--    系統已經沒有移交（GLOSSARY「結束此案件」，「後繼案件」2026-11-29 起不再建立）。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. 同一個案件只有一則「請填資料」通知 -----------------------------------------------------------------------
-- 資料層保證不重複：不靠函式裡的檢查，也不靠畫面。兩個交易同時呼叫時，唯一鍵讓第二個的 INSERT 什麼都不寫。
-- 案件一次只有一份目前的合約，所以以案件的連結為準。唯一鍵含 org_id（屋主組織）。
CREATE UNIQUE INDEX notifications_mandator_fill_once
  ON org.notifications (org_id, kind, link_path)
  WHERE kind = 'mandate.fill_contact';

-- 2. 通知屋主填委託人資料 ----------------------------------------------------------------------------------------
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
     AND c.id = (SELECT k.current_contract_id FROM org.cases k WHERE k.id = p_case_id AND k.org_id = v_org AND k.kind = 'management');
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

-- 3. 委託結束的通知改文字（重建 0112 的 registry.notify_mandate_ended）---------------------------------------------
-- 與 0112 的差異只有 INSERT 的標題與本文。誰能呼叫、回什麼、判斷的條件都不變。
-- 標題「委託管理已結束」。本文不再提移交，改指向「結束此案件」（底下進行中的代管租賃案件的出口）。
CREATE OR REPLACE FUNCTION registry.notify_mandate_ended(p_case_id text, p_notification_id text)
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
          '委託管理已結束',
          '受託的業者不能再代你操作。底下有進行中的代管租賃案件時，請在各案件按「結束此案件」。',
          v_link);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_mandate_ended(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_mandate_ended(text, text) TO app_rw;
