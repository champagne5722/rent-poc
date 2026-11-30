-- 代辦申請的補送：列出「屋主已確認、物件已成立、還沒送出」的申請（MIL-258 資料段二）。由 runner 以 app_owner 執行。
-- 編號 0128：0127 是別的票的在途分支用掉的。
-- 這是安全相關的 migration：新增一個 app_rw 能執行的定義者函式，讀 registry.proxy_owners（app_rw 沒有權限）。主控會讀全文。
--
-- 背景：代辦帳號的屋主確認之後不會回來（沒有人能登入代辦帳號）。申請的最後一步是屋主送出，所以平台的排程要替屋主送出。
-- 排程（src/lib/jobs/timers/proxy-resubmit.ts）逐組織掃描，在代辦帳號的組織脈絡呼叫既有的 registry.submit_mandate_request。
-- 這個 migration 只新增「掃描用」的唯讀函式。不改 submit_mandate_request、accept_mandate_request、request_valid_for_unit，也不改案件建立的閘。
--
-- 「物件已成立」的判斷不另寫一份：呼叫既有的 registry.submittable_unit_ids（送出函式自己的閘用的是同一個函式）。
-- 送出函式在補送當下還會再判一次，所以掃描與送出之間狀態變了也不會送出。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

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
  IF p_now IS NULL OR abs(extract(epoch FROM (p_now - clock_timestamp()))) > 300 THEN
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
REVOKE ALL ON FUNCTION registry.proxy_requests_ready_to_submit(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.proxy_requests_ready_to_submit(text, timestamptz) TO app_rw;
