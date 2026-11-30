-- 住宅包租申請含多個租賃單位時，每個單位都能擬約（MIL-266）。
-- 由 runner 以 app_owner 執行。編號 0131。
--
-- 問題：registry.complete_request_for_case（0104）在任何一份主要案件的合約全員簽完時，就把申請轉成已完成。
--   住宅包租申請一個租賃單位一份包租合約。第一份簽完之後，申請已完成，request_valid_for_unit（0106）只認「有進行中主要案件」的單位。
--   其餘單位對業者變成無效：畫面不再出現「擬定包租合約」，建案守門（cases_source_guard）也拒絕。
--
-- 修法：只改完成的條件，不改狀態名稱，不改 request_valid_for_unit。
--   住宅包租申請：申請現在有效的每個租賃單位都有這份申請的包租案件涵蓋（狀態不是草稿或已中止），才轉成已完成。
--   還有單位沒涵蓋時回 units_pending，申請維持已接受，所有單位照已接受的規則有效，都能擬約。
--   委託管理申請不變：一份合約涵蓋申請的所有單位。
--   屋主賣掉的單位（申請對它已無效）不計入等待，否則申請永遠不會完成。
-- 簽章、回傳型別、search_path 與權限不變。CREATE OR REPLACE 保留擁有者與權限。
-- 申請維持已接受期間，contract_sent_at 一定已經寫入，所以接受之後 30 天的期限不適用。
-- 已知限制：業者決定不為某些單位擬約時，申請停在已接受，要靠「結束」收尾。
--   已經完成而有單位沒案件的舊申請不回填，業者要為那些單位另產生申請連結。

CREATE OR REPLACE FUNCTION registry.complete_request_for_case(p_request_id text, p_case_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_req      registry.mandate_requests;
  v_case     registry.request_cases;
  v_state    text;
  v_contract text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.complete_request_for_case 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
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

  -- 住宅包租申請：一個租賃單位一份包租合約。還有單位沒有案件涵蓋時，申請維持已接受，讓那些單位仍然能擬約（MIL-266）。
  -- 還在等的單位：申請現在對它有效（屋主仍持有），而且沒有這份申請的包租案件涵蓋它。
  -- 涵蓋：案件狀態不是草稿或已中止。已送簽、生效、已結束的案件都算涵蓋（已送簽的案件靠自己的狀態維持有效）。
  -- 委託管理申請不在這裡等：一份委託管理合約涵蓋申請的所有單位。
  IF v_req.kind = 'master_lease' AND EXISTS (
       SELECT 1 FROM registry.mandate_request_units mu
        WHERE mu.request_id = p_request_id
          AND registry.request_valid_for_unit(p_request_id, mu.rental_unit_id)
          AND NOT EXISTS (
            SELECT 1 FROM registry.request_cases c
             WHERE c.request_id = p_request_id
               AND c.case_kind = 'master_lease'
               AND c.rental_unit_id = mu.rental_unit_id
               AND c.state NOT IN ('draft', 'aborted'))) THEN
    -- 合約已經送出並簽完，接受之後 30 天的期限不再適用。沒有標記過送出時在這裡補上，否則申請會在等其他單位時失效
    UPDATE registry.mandate_requests r SET contract_sent_at = coalesce(r.contract_sent_at, p_now) WHERE r.id = p_request_id;
    RETURN QUERY SELECT 'units_pending'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'completed', contract_sent_at = coalesce(r.contract_sent_at, p_now)
   WHERE r.id = p_request_id;
  RETURN QUERY SELECT 'completed'::text;
END
$$;
