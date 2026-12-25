-- #1470：屋主的出租履歷不顯示包租業者轉租案件的原因文字（ADR-0112 決議 8）。
-- 只改讀取函式 registry.rental_unit_history_for 的判斷，不改資料表、不改已經寫下的履歷、不改簽名與權限。
--
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 回什麼：與 0401 相同，另加一條：別的組織主辦的轉租案件（case_kind = 'sublease' 而且主辦組織不是呼叫者），結束原因文字回空值。
--   屋主不是轉租契約的當事人，業者自由輸入的原因可能寫到次承租人的事。業務、期間、結束日與結束原因的類別照舊回。
--   屋主是當事人的案件（租賃、包租、委託管理、委託租賃）與呼叫者自己主辦的案件，原因文字照舊回。
-- 判斷放在資料庫，不靠畫面隱藏；API 與畫面讀到的就是這個結果。
CREATE OR REPLACE FUNCTION registry.rental_unit_history_for(p_unit_id text)
RETURNS TABLE (case_id text, own boolean, case_kind text, period_start date, period_end date, ended_on date, end_reason text, end_reason_text text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE WHEN h.case_org_id = o.org THEN h.case_id END, h.case_org_id = o.org, h.case_kind, h.period_start, h.period_end, h.ended_on, h.end_reason,
         CASE WHEN h.case_org_id = o.org OR h.case_kind <> 'sublease' THEN h.end_reason_text END
    FROM registry.rental_unit_history h
    CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
   WHERE h.rental_unit_id = p_unit_id AND o.org IS NOT NULL
     AND nullif(current_setting('app.operator_id', true), '') IS NULL
     AND (h.case_org_id = o.org OR registry.org_holds_unit(p_unit_id))
   ORDER BY h.ended_on DESC, h.id DESC
$$;
