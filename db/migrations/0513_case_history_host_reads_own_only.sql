-- #1576：業者因為申請而看得到租賃單位時，履歷只讀得到自己主辦的案件（ADR-0106 決議 3）。
-- 只改讀取函式 registry.rental_unit_history_for 的判斷，不改資料表、不改已經寫下的履歷、不改簽名與權限。
--
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 回什麼：
--   a. 呼叫者組織自己主辦的案件：每一筆，含案件編號與原因文字。和現在看不看得到這個租賃單位無關，所以案件結束、申請失效之後照舊。
--   b. 呼叫者組織有自己登錄的物件列指向這個單位（屋主）：再加別的組織主辦的案件，沒有案件編號。
--   其他情況（業者因為申請看得到單位、無關的組織、不存在的單位）沒有 b，也看不出別的組織有沒有案件。
-- 與 0512 的兩處差別：
--   1. b 的條件從 registry.org_holds_unit 改成「自己登錄的物件列」。org_holds_unit 含「因為有效的申請而看得到」，
--      業者因此讀得到別家業者的案件種類、日期與原因文字。org_holds_unit 本身不改，其他讀取函式照舊。
--   2. 別的組織填的原因文字，從「轉租不給」改成列出可以給的案件種類（屋主是當事人的四種）。日後新增的種類預設不給。
--      轉租不給的理由見 ADR-0112 決議 8（#1470）：屋主不是轉租契約的當事人。
-- 換屋主：新屋主登錄自己的租賃單位（registry.guard_property_origin 只讓物件列指向自己建的單位），前一位屋主的單位的履歷不會出現在他的單位上。
CREATE OR REPLACE FUNCTION registry.rental_unit_history_for(p_unit_id text)
RETURNS TABLE (case_id text, own boolean, case_kind text, period_start date, period_end date, ended_on date, end_reason text, end_reason_text text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE WHEN h.case_org_id = o.org THEN h.case_id END, h.case_org_id = o.org, h.case_kind, h.period_start, h.period_end, h.ended_on, h.end_reason,
         CASE WHEN h.case_org_id = o.org OR h.case_kind IN ('lease', 'master_lease', 'management', 'letting_mandate') THEN h.end_reason_text END
    FROM registry.rental_unit_history h
    CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
   WHERE h.rental_unit_id = p_unit_id AND o.org IS NOT NULL
     AND nullif(current_setting('app.operator_id', true), '') IS NULL
     AND (h.case_org_id = o.org
          OR EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = o.org AND p.rental_unit_id = p_unit_id AND p.source_request_id IS NULL))
   ORDER BY h.ended_on DESC, h.id DESC
$$;
