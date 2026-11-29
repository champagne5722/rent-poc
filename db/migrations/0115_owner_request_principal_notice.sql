-- 屋主讀自己申請的「申請送出者資料告知」狀態（MIL-210 畫面段的小資料補丁）。
-- 由 runner 以 app_owner 執行。編號 0115：畫面段派工單指定。
--
-- 為什麼：屋主的申請詳情要判斷「這份申請有沒有記下告知版本」與「呼叫者是不是送出者」。
-- mandate_requests_for_owner 不回這兩項，route GET principal-notice 的 agreed 只看呼叫者本人的同意紀錄。
-- 另一位成員看同一份已送出的申請時 agreed 是 false，畫面會誤顯示補同意，按下去得到 403 not_submitter。
-- 做法：新增獨立函式，不改 mandate_requests_for_owner 的形狀（同 0090 的 owner_request_progress）。
-- 業者端沒有任何路徑讀到這個函式，屋主有沒有同意告知，業者讀到的申請逐位元相同。

-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織綁定的申請，每份一列 (request_id, recorded, is_submitter)。p_id 是 NULL 時回全部（最新 200 份），否則只回那一份。
--   recorded       申請上有告知版本（principal_notice_version 不是空值）。還沒送出的申請一定是 false。
--   is_submitter   申請還沒送出，或呼叫者沒有 party 脈絡時是 NULL。已送出時：申請記錄的送出者是呼叫者本人，
--                  或申請沒有記錄送出者（舊的申請）時是 true，其餘是 false。
--                  舊的申請是 true，因為 record_request_principal_notice 會讓補同意的人成為送出者。
-- 不回：送出者是誰、屋主組織的其他成員、業者的任何資料。別人的申請與不存在的申請都回零列，逐位元相同。
CREATE FUNCTION registry.owner_request_principal_notice(p_id text)
RETURNS TABLE (request_id text, recorded boolean, is_submitter boolean)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'owner') THEN
    RAISE EXCEPTION 'registry.owner_request_principal_notice 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id,
         r.principal_notice_version IS NOT NULL,
         CASE
           WHEN r.submitted_at IS NULL OR v_party IS NULL THEN NULL
           ELSE r.submitted_by_party_id IS NULL OR r.submitted_by_party_id = v_party
         END
    FROM registry.mandate_requests r
   WHERE r.owner_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_request_principal_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_request_principal_notice(text) TO app_rw;
