-- 契約上屋主那一方的姓名（#1286，ADR-0093 決議 16）。
--
-- 委託管理、委託租賃、包租、租賃（自營、代管與仲介成交）的契約，屋主那一方（委託人或出租人）印平台核對過的姓名或名稱，
-- 不印帳號的顯示名稱，也不印組織名稱。
--
-- 來源：屋主組織在這個租賃單位已核對（verified）的節點，它目前那一份送件（current_submission_id）裡，
--   屋主主張的姓名（org.ownership_submissions.claimed_owner_name）。節點核對通過時，目前的送件就是營運者和謄本比對過的那一份：
--   已核對的節點不收新的送件（registry.submit_ownership_transcript 回 already_verified），建號修正也不進送件表（0030）。
--   謄本所有權部的紀錄只存遮罩姓名（registry.ownership_roster_rows.holder_masked），不能用。
--   平台不宣稱這個姓名經過身分驗證（ADR-0026 決議 7）。
--
-- registry.unit_owner_names(p_unit_id)
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡 42501。沒有組織脈絡（只有 party 或 control）回零列。
-- 回什麼：每個屋主組織一列 (owner_name)。屋主組織是下列之一：
--   a. 呼叫者組織自己：它在這個租賃單位的存續錨點有活的已核對節點（registry.verified_ownership_keys）。
--   b. 呼叫者組織是業者，對這個租賃單位有有效的申請（registry.request_valid_for_unit：接受之後，或主要案件進行中），
--      或因為這份申請建的分租單位現在有效（registry.sublet_request_valid）。屋主組織是申請的 owner_org_id。
--   屋主組織的節點不是已核對、沒有目前的送件、物件還沒成立時，那個屋主組織不回列。
--   別的組織、不存在的單位、申請無效（接受之前、結束、失效、屋主賣掉房子），一律零列，逐位元相同。
-- 取用條件只寫在這裡。TypeScript 不另外判斷送件是否有效（src/lib/contracts/owner-name.ts 只檢查姓名本身）。
-- 不回：節點、送件與屋主組織的 ID，謄本，信託資料，其他共有人。
-- 為什麼放寬遮罩規則：業者的組織讀不到屋主組織的送件（org.ownership_submissions 的 RLS）。契約的當事人基本資料要寫
--   出租人或委託人的姓名（名稱）（應記載事項），所以只有對這個租賃單位有有效申請的業者，經由這個函式取得這一個姓名。
--   謄本的遮罩規則（ADR-0093 決議 1、ADR-0031）不變。
-- 實作：org.ownership_nodes 與 org.ownership_submissions 是 FORCE RLS，定義者也只看得到 app.org_id 的列。
--   讀屋主組織的列時暫時把 app.org_id 換成屋主組織，讀完換回呼叫者組織（同 registry.proxy_requests_for_practice）。
-- 稽核：函式不寫。姓名只印在契約上，契約的讀取由既有的授權與稽核管。
CREATE FUNCTION registry.unit_owner_names(p_unit_id text)
RETURNS TABLE (owner_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_survivor text;
  v_owner    text;
  v_name     text;
BEGIN
  IF nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.unit_owner_names 必須由組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_org IS NULL OR p_unit_id IS NULL THEN
    RETURN;
  END IF;
  SELECT registry.anchor_survivor(u.anchor_id) INTO v_survivor FROM registry.rental_units u WHERE u.id = p_unit_id;
  IF v_survivor IS NULL OR NOT registry.anchor_established(v_survivor) THEN
    RETURN;
  END IF;
  FOR v_owner IN
    SELECT DISTINCT o.org_id FROM (
      SELECT v_org AS org_id
       WHERE EXISTS (
         SELECT 1 FROM registry.verified_ownership_keys v
          WHERE v.org_id = v_org AND registry.anchor_survivor(v.anchor_id) = v_survivor)
      UNION
      SELECT r.owner_org_id
        FROM registry.mandate_request_units mu
        JOIN registry.mandate_requests r ON r.id = mu.request_id
       WHERE mu.rental_unit_id = p_unit_id
         AND r.practice_org_id = v_org
         AND r.owner_org_id IS NOT NULL
         AND registry.request_valid_for_unit(r.id, p_unit_id)
      UNION
      SELECT r.owner_org_id
        FROM registry.rental_units s
        JOIN registry.mandate_requests r ON r.id = s.created_via_request_id
       WHERE s.id = p_unit_id
         AND s.created_by_org = v_org
         AND r.practice_org_id = v_org
         AND r.owner_org_id IS NOT NULL
         AND registry.sublet_request_valid(r.id, p_unit_id)
    ) o
    ORDER BY o.org_id
  LOOP
    v_name := NULL;
    PERFORM pg_catalog.set_config('app.org_id', v_owner, true);
    SELECT s.claimed_owner_name INTO v_name
      FROM registry.verified_ownership_keys v
      JOIN org.ownership_nodes n ON n.id = v.node_id AND n.status = 'verified'
      JOIN org.ownership_submissions s ON s.id = n.current_submission_id AND s.node_id = n.id
     WHERE v.org_id = v_owner AND registry.anchor_survivor(v.anchor_id) = v_survivor
     ORDER BY v.verified_at DESC, v.node_id DESC
     LIMIT 1;
    PERFORM pg_catalog.set_config('app.org_id', v_org, true);
    IF v_name IS NOT NULL THEN
      owner_name := v_name;
      RETURN NEXT;
    END IF;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION registry.unit_owner_names(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unit_owner_names(text) TO app_rw;
