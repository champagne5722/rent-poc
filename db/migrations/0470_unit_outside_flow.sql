-- 受委託的業者讀得到別的組織造成的流動狀況（#1114，規格 #845，來源 #873 決定 6）。安全相關：跨組織讀取。
--
-- 流動狀況（出租中、招租中、閒置）由租賃單位上的案件與刊登推導。業者讀不到屋主與別家業者的案件，也讀不到屋主的刊登，
-- 所以單位已經租出去或屋主正在招租，業者仍看到「招租中」或「閒置」。這裡補一個只回狀態碼的讀取函式。
--
-- registry.unit_outside_flow(p_unit_ids text[]) -> (unit_id, code)
--   誰能呼叫：app_rw，在組織脈絡內。沒有組織脈絡回零列。PUBLIC 沒有 EXECUTE。
--   讀取範圍（不得擴大）：只問呼叫者持有的租賃單位，判斷是 registry.org_holds_unit：自己登錄的，或因為有效的委託（申請）而看得到的。
--     委託結束、申請失效後，org_holds_unit 為 false，這個單位不再有任何一列。
--   回什麼：每個有狀況的單位一列，code 只有兩種：
--     rented  單位上有別的組織主辦的租賃案件或包租案件，狀態是生效中或退租中。退租中算，因為房子還沒交還。
--             草稿、簽署中、結算中與已結束的案件不算（那是別人還沒成立或已經結束的交易）。不說是租賃還是包租，也不說是生效中還是退租中。
--     listed  單位上有別的組織（屋主）自己公開中的刊登：control.published_listing_routes 的來源案件是空值。
--             業者憑案件刊登的不算（來源案件不是空值）；草稿與已下架的刊登沒有路由，讀不到。
--     兩者並存時回 rented。
--   不回案件編號、主辦的組織、當事人、期間、金額、刊登的內容與編號。
--   讀不到的單位、不存在的單位、沒有狀況的單位，回應相同：沒有那一列。
--   呼叫者自己主辦的案件與自己的刊登不在這裡（它們經自己的案件與刊登讀取推導）。
--
-- 不用 registry.unit_case_facts：它回案件種類、狀態與迄日，超出列表需要的範圍；它在刊登資格的用途不變。
-- 「屋主自己的刊登」的判斷：同一個租賃單位同時只有一筆公開刊登（published_listing_routes_one_per_unit），刊登者不憑案件，
-- 就是以自己持有的單位發布，也就是屋主。這是 registry.listing_viewer_is_owner（屋主讀業者的刊登，#1024）的反方向：業者讀屋主的刊登。
CREATE FUNCTION registry.unit_outside_flow(p_unit_ids text[])
RETURNS TABLE (unit_id text, code text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT x.unit_id, CASE WHEN x.rented THEN 'rented' ELSE 'listed' END
    FROM (
      SELECT u.unit_id,
             EXISTS (SELECT 1 FROM registry.case_terms t
                      WHERE t.rental_unit_id = u.unit_id AND t.org_id <> o.org
                        AND t.case_kind IN ('lease', 'master_lease') AND t.state IN ('active', 'move_out')) AS rented,
             EXISTS (SELECT 1 FROM control.published_listing_routes r
                      WHERE r.rental_unit_id = u.unit_id AND r.org_id <> o.org AND r.source_case_id IS NULL) AS listed
        FROM (SELECT DISTINCT i AS unit_id FROM unnest(p_unit_ids) AS i) u
        CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
       WHERE o.org IS NOT NULL AND registry.org_holds_unit(u.unit_id)
    ) x
   WHERE x.rented OR x.listed
   ORDER BY x.unit_id
$$;
REVOKE ALL ON FUNCTION registry.unit_outside_flow(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unit_outside_flow(text[]) TO app_rw;
