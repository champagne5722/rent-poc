-- 案件成員與主辦組織讀到同一個「到簽約的進度」（#1378，ADR-0112 決議 11，ADR-0113 決議 6）。
--
-- 修正前，同一件案件的進度由呼叫者讀得到的資料推導，成員與主辦組織讀到的資料不同，算出的項目也不同：
--   1. 共有：原本由呼叫者讀得到的所有權部列數判斷。主辦的業者讀不到所有權部，判斷成不是共有，少算「共有人同意書」。
--   2. 文件項目的狀態：轉租案件的屋主讀不到 org.case_documents，契約項目永遠是未完成。
--      經紀業者、委託人與受託人讀不到 org.documents，非合約文件（不動產說明書、附件二）的狀態也讀不到。
--   3. 有經紀：原本由 org.case_links 判斷。經紀業者讀不到，少算不動產說明書。
--
-- 這裡新增三個定義者函式，看得到這件案件的人（org.cases 的讀取政策：主辦組織的成員與現在有效的案件成員）都得到相同的答案。
-- 看不到案件與案件不存在的回應相同：布林的函式回空值，回表的函式回零列。
-- 三個函式都不回所有權部的名單、合約內容、合約與文件的 ID、組織與當事人。
-- 誰能呼叫：app_rw。PUBLIC 沒有 EXECUTE。

-- ============================================================================
-- 這件案件的租賃單位是不是共有
--
-- 回什麼：只有 true、false 或空值。不回共有人的人數、姓名、應有部分、登記日期與原因，也不回所有權部與單位的 ID。
--   true   案件的任何一個租賃單位，最新的所有權部有兩列以上。
--   false  沒有任何一個單位符合，含案件沒有租賃單位、單位沒有所有權部。
--   空值   呼叫者看不到案件，或案件不存在。
-- 最新的所有權部：和共有人同意的判斷相同（0410 的 registry.co_owner_consent_basis），取單位錨點的存續錨點上，
--   列印日期最新、再來記錄時間最新的那一份。
-- 主辦的業者仍讀不到名單：registry.get_ownership_roster 的規則不變。業者只多知道「是不是共有」這一個是或否（主控 2026-12-24 的定案）。
-- 租賃單位：讀 org.case_targets 現在的標的，不讀 registry.case_terms。
--   case_terms 刪除標的時保留最後一列（0311 的 registry.sync_case_target_terms），委託管理案件的委託標的清單整份換掉之後，
--   鏡像會留著最後一個舊單位。讀它會把已經不是標的的單位算成共有。
-- 不用切換組織脈絡：org.case_targets 的讀取政策和 org.cases 相同（主辦組織走 org_isolation，案件成員走 member_read，
--   關係的清單相同），看得到案件的人本來就讀得到這件案件的標的。標的只用來判斷，不回給呼叫者。
CREATE FUNCTION registry.case_co_owned(p_case_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_org text;
BEGIN
  -- org.cases 是 FORCE RLS，定義者也受讀取政策限制：看不到就是找不到
  SELECT k.org_id INTO v_org FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM org.case_targets t
      JOIN registry.rental_units u ON u.id = t.rental_unit_id
      CROSS JOIN LATERAL (
        SELECT r.row_count FROM registry.ownership_rosters r
         WHERE r.anchor_id = registry.anchor_survivor(u.anchor_id)
         ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
         LIMIT 1) latest
     WHERE t.org_id = v_org AND t.case_id = p_case_id AND latest.row_count > 1);
END
$$;
REVOKE ALL ON FUNCTION registry.case_co_owned(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_co_owned(text) TO app_rw;

-- ============================================================================
-- 這件租賃案件是不是仲介成交（有經紀）
--
-- 回什麼：只有 true、false 或空值。不回委託租賃案件的編號、經紀業者與經紀人。
--   true   案件有仲介成交的前提（registry.brokered_cases 有這件案件，來源是 org.case_links 的 brokered_under）。
--   false  沒有。
--   空值   呼叫者看不到案件，或案件不存在。
CREATE FUNCTION registry.case_brokered(p_case_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.id = p_case_id) THEN
    RETURN NULL;
  END IF;
  RETURN EXISTS (SELECT 1 FROM registry.brokered_cases b WHERE b.case_id = p_case_id);
END
$$;
REVOKE ALL ON FUNCTION registry.case_brokered(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_brokered(text) TO app_rw;

-- ============================================================================
-- 這件案件每一個文件項目的狀態
--
-- 回什麼：每一個文件項目一列：項目鍵、完成方式、合約的狀態、文件的狀態、合約的審閱期交付日。
--   合約項目只有合約的狀態，其他項目只有文件的狀態，還沒有簽署標的時兩者都是空值。
--   不回合約與文件的 ID、合約的欄位（當事人、月租金等）、檔案與簽署人。轉租案件的屋主仍讀不到契約內容與目前合約。
--   呼叫者看不到案件，或案件不存在時是零列。
-- 脈絡切換：文件項目、合約與文件只有主辦組織的脈絡讀得到全部，所以確認呼叫者看得到案件之後，把 app.org_id 換成案件的主辦組織，
--   讀完立刻還原。換成哪個組織由案件決定，呼叫者不能傳入。做法和 0410 的 registry.case_co_owner_consent_met 相同：
--   中途丟錯時沒有 EXCEPTION 區塊接住，整個交易（或呼叫端的子交易）回復，設定隨之回復。
--   因為呼叫 set_config，函式是 VOLATILE。它不寫任何表。
CREATE FUNCTION registry.case_document_states(p_case_id text)
RETURNS TABLE (requirement_key text, completion_method text, contract_status text, document_status text, delivered_on date)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_org  text;
BEGIN
  SELECT k.org_id INTO v_org FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY
  SELECT d.requirement_key::text, d.completion_method::text, c.status::text, o.status::text, c.review_delivered_on
    FROM org.case_documents d
    LEFT JOIN org.contracts c ON c.org_id = d.org_id AND c.id = d.contract_id
    LEFT JOIN org.documents o ON o.org_id = d.org_id AND o.id = d.document_id
   WHERE d.org_id = v_org AND d.case_id = p_case_id
   ORDER BY d.requirement_key;
  PERFORM set_config('app.org_id', v_prev, true);
END
$$;
REVOKE ALL ON FUNCTION registry.case_document_states(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_document_states(text) TO app_rw;
