-- 委託管理的終止與到期：valid_until 凍結、已有有效的委託時不能再送新申請（MIL-245 資料段）。
-- 由 runner 以 app_owner 執行。編號 0119：派工單指定（0117、0118 被在途的 PR 用掉）。這是安全相關的修改。
--
-- 這份 migration 做兩件事：
--   1. 觸發器 cases_valid_until_freeze：案件離開草稿後，org.cases.valid_until 不得修改。
--   2. 重建 registry.occupied_rental_units：加上「有效的委託」。租賃單位已有有效的委託時，屋主不能再送新的委託管理申請。
--
-- 沒有新表、沒有新欄位、沒有新的 app_rw 可呼叫的函式。不改任何既有的政策與授權。
-- 凍結規則（委託無效後主辦組織不能寫）在 TypeScript 的 decideAccess，判定用 registry.on_behalf_mandate（0112），那個函式不動。

-- 1. valid_until 凍結 ---------------------------------------------------------------------------------------------
-- 為什麼：valid_until 是委託期間的最後一天，到期的計時器（mandate_expiry）掃它。業者對自己組織的 org.cases 有 UPDATE 權限，
--   沒有欄位守門，所以業者能把自己的委託無限延長（改成很久以後的日期），或改成空值讓計時器永遠不掃它。
-- 誰能呼叫：只有觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 做什麼：UPDATE 時，valid_until 有變動才檢查（值沒變的 UPDATE 照過，例如只改狀態）。
--   a. 案件原本或之後的狀態不是 draft：42501。送簽時由程式在案件還是草稿時寫入，之後凍結。
--   b. 案件有來源申請，而且申請已經是 completed：不論案件現在是什麼狀態都是 42501。
--      這條堵住「先把狀態改回 draft、改完 valid_until、再改回原狀態」。案件改狀態不在這個觸發器的範圍，
--      所以只靠 a 的話，業者分三步就能繞過。申請完成之後案件的 valid_until 就是定案的委託期間。續約是另一份申請、另一個案件。
-- 為什麼是定義者函式：b 要讀 registry.mandate_requests，app_rw 對它沒有權限。search_path 固定，對 PUBLIC 撤除執行權。
-- 不影響計時器：計時器把案件轉 expired 只改 state 與 state_version，不改 valid_until。
-- 沒有來源申請的案件（紙本核對、舊資料）只受 a 管。b 的錨點是申請，這些案件沒有申請可以看。
CREATE FUNCTION registry.guard_case_valid_until() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF NEW.valid_until IS NOT DISTINCT FROM OLD.valid_until THEN
    RETURN NEW;
  END IF;
  IF OLD.state <> 'draft' OR NEW.state <> 'draft' THEN
    RAISE EXCEPTION '案件離開草稿之後，委託期間的迄日不得修改' USING ERRCODE = '42501';
  END IF;
  IF OLD.source_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.mandate_requests r WHERE r.id = OLD.source_request_id AND r.status = 'completed') THEN
    RAISE EXCEPTION '委託管理申請完成之後，委託期間的迄日不得修改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_valid_until() FROM PUBLIC;
CREATE TRIGGER cases_valid_until_freeze BEFORE UPDATE OF valid_until ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_valid_until();

-- 2. 被佔用的租賃單位：加上有效的委託（重建 0086 的 registry.occupied_rental_units）------------------------------------
-- 與 0086 的差異只有一處：多一個來源。0086 的註解原本就寫「有效的委託：MIL-212 補」。
-- 誰能呼叫：不變。內部函式，只有其他定義者函式（submit_mandate_request）呼叫，app_rw 沒有 EXECUTE。
-- 回什麼：租賃單位 ID。來源三個：
--   1. 進行中的申請：待業者接受，或已接受而且沒失效（0086，不變）。
--   2. 有效的委託（本次新增）：屋主自己組織的、種類是委託管理、已完成的申請，而且那份申請現在對這個單位有效。
--      有效的判定只用 registry.request_valid_for_unit（0106 的唯一判定）：委託管理案件在進行中，單位在案件目前合約的清單上，
--      屋主仍持有物件。委託終止或到期後，案件不在進行中，單位自動釋放，屋主可以送新的申請。
--   3. 有效的包租：MIL-211 補。
-- 為什麼要擋同一家業者的續約：委託還有效時再收一份申請，兩份有效的委託會讓 registry.on_behalf_mandate 因為「符合的申請不是剛好一份」
--   回零列，業者的代操作與整個代管租賃案件都會被凍結（ADR-0029 決議 9）。
-- 只讀屋主自己組織的申請（owner_org_id = p_owner_org），不跨組織，所以結果不透露別的業者的任何事。
-- p_exclude_request 是屋主正在送出的那一份，不算自己。
CREATE OR REPLACE FUNCTION registry.occupied_rental_units(
  p_owner_org       text,
  p_unit_ids        text[],
  p_now             timestamptz,
  p_exclude_request text DEFAULT NULL
) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT DISTINCT u.rental_unit_id
    FROM registry.mandate_request_units u
    JOIN registry.mandate_requests r ON r.id = u.request_id
   WHERE r.owner_org_id = p_owner_org
     AND u.rental_unit_id = ANY (p_unit_ids)
     AND (p_exclude_request IS NULL OR r.id <> p_exclude_request)
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now)
         IN ('pending_practice', 'accepted')
  UNION
  SELECT DISTINCT u.rental_unit_id
    FROM registry.mandate_request_units u
    JOIN registry.mandate_requests r ON r.id = u.request_id
   WHERE r.owner_org_id = p_owner_org
     AND r.kind = 'management'
     AND u.rental_unit_id = ANY (p_unit_ids)
     AND (p_exclude_request IS NULL OR r.id <> p_exclude_request)
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'completed'
     AND registry.request_valid_for_unit(r.id, u.rental_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.occupied_rental_units(text, text[], timestamptz, text) FROM PUBLIC;
