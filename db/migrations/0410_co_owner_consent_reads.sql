-- 共有人同意：信託受託人全體同意，以案件讀完成狀態，案件成員讀前提是否生效（#484，規格 #416，ADR-0095）。
--
-- 內容：
--   1. registry.co_owner_consent_basis：信託有數位信託受託人時，必須全體同意。簽章與輸出形狀不變。
--   2. registry.case_co_owner_consent_met：以案件讀共有人同意有沒有完成。只回布林或空值。
--   3. registry.case_prerequisites：別組織主辦的案件，讀得到前提關係的案件成員也讀得到前提是否生效。簽章與輸出形狀不變。

-- ============================================================================
-- 數位信託受託人
--
-- 依據：信託法第 28 條第 1 項（信託財產是數位受託人的公同共有）、第 2 項（除經常事務、保存行為或信託行為另有訂定外，
--   由全體受託人共同為之）。出租算不算經常事務，法律沒有明文。
--   系統定案採全體同意，理由是只會多要同意、不會少要。法務清單 #209 確認出租屬經常事務後，得放寬。
-- 信託受託人的判斷：所有權部的登記原因是「信託」。這樣的列有兩列以上時，全部都必須同意，另外仍然要達到原本的門檻。
--   多要同意的情形：所有權部沒有記哪幾列屬於同一個信託，所以兩個各自只有一位信託受託人的信託，也要全體同意。
--   已知限制，會少要同意的情形：登記原因可空，選單也沒有「受託人變更」。營運者沒有填，或填「其他」時認不出信託受託人，
--   照原本的門檻算。規格 #416 的「是否信託登記」欄位還沒有建，建了之後改讀它。
-- 不直接說出登記原因：登記原因只給自己那一列的所有權人讀。這裡只回還需要誰同意，不回原因，給人看的句子也不寫信託。
--   出面的人仍可能從「已達門檻但沒有通過」推知，因為他必須知道要向誰取得同意。
-- 公同共有本來就要全體同意（0100），不受影響。
-- 回傳 status 與其他欄位的意思見 0100。信託受託人沒有到齊時 met 是 false，by_rule 是空值，還沒同意的信託受託人一定在 candidates 與
--   minimal_rows 裡。人數與應有部分的欄位（agreed_*、*_gap、share_over_*）照原本的算法，不因信託改變。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE（CREATE OR REPLACE 不改變既有的授權）。
CREATE OR REPLACE FUNCTION registry.co_owner_consent_basis(p_signer_org text, p_unit_id text, p_covered integer[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_anchor   text;
  v_survivor text;
  v_roster   registry.ownership_rosters;
  v_signer   integer;
  v_rows     jsonb;
  v_covered  integer[] := coalesce(p_covered, ARRAY[]::integer[]);
  v_trustees integer[];
  v_missing  jsonb;
  v_eval     jsonb;
BEGIN
  IF p_signer_org IS NULL OR p_unit_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = p_unit_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  v_survivor := registry.anchor_survivor(v_anchor);
  IF NOT EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id = p_signer_org AND registry.anchor_survivor(v.anchor_id) = v_survivor
  ) OR NOT registry.anchor_established(v_survivor) THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;

  SELECT r.* INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = v_survivor
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'no_roster');
  END IF;

  SELECT min(k.row_no) INTO v_signer
    FROM registry.live_holdings k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_roster.id AND k.org_id = p_signer_org;
  IF v_signer IS NULL THEN
    RETURN jsonb_build_object('status', 'signer_not_on_roster');
  END IF;

  SELECT jsonb_agg(jsonb_build_object('row_no', w.row_no, 'holder_masked', w.holder_masked, 'share_num', w.share_num, 'share_den', w.share_den) ORDER BY w.row_no),
         coalesce(array_agg(w.row_no) FILTER (WHERE w.registration_reason = '信託'), ARRAY[]::integer[])
    INTO v_rows, v_trustees
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id;

  v_eval := registry.evaluate_consent(v_rows, v_signer, v_covered, v_roster.ownership_type = 'joint');

  IF v_roster.ownership_type <> 'joint' AND cardinality(v_trustees) > 1 THEN
    SELECT jsonb_agg(e.value ORDER BY (e.value ->> 'row_no')::integer) INTO v_missing
      FROM jsonb_array_elements(v_rows) AS e(value)
     WHERE (e.value ->> 'row_no')::integer = ANY (v_trustees)
       AND (e.value ->> 'row_no')::integer <> v_signer
       AND NOT (e.value ->> 'row_no')::integer = ANY (v_covered);
    IF v_missing IS NOT NULL THEN
      -- 任何一種最小集合都含還沒同意的信託受託人：先當作他們都同意，再算其他人還差幾位，兩邊相加
      v_eval := v_eval || (
        SELECT jsonb_build_object(
                 'met', false,
                 'by_rule', NULL,
                 'minimal_more', jsonb_array_length(v_missing) + (r.rest ->> 'minimal_more')::integer,
                 'candidates', registry.sort_consent_rows(v_missing || (r.rest -> 'candidates')),
                 'minimal_rows', CASE WHEN jsonb_typeof(r.rest -> 'minimal_rows') = 'array'
                                      THEN registry.sort_consent_rows(v_missing || (r.rest -> 'minimal_rows')) END)
          FROM (SELECT registry.evaluate_consent(v_rows, v_signer, v_covered || v_trustees, false) AS rest) r);
    END IF;
  END IF;

  RETURN jsonb_build_object(
           'status', 'evaluated',
           'ownership_type', v_roster.ownership_type,
           'signer_row_no', v_signer,
           'signer_row', (SELECT e.value FROM jsonb_array_elements(v_rows) AS e(value) WHERE (e.value ->> 'row_no')::integer = v_signer))
    || v_eval;
END
$$;

-- 內部函式：列的陣列依列號排序。純函式，不讀任何表。誰能呼叫：只有其他定義者函式。
CREATE FUNCTION registry.sort_consent_rows(p_rows jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(e.value ORDER BY (e.value ->> 'row_no')::integer), '[]'::jsonb) FROM jsonb_array_elements(p_rows) AS e(value)
$$;
REVOKE ALL ON FUNCTION registry.sort_consent_rows(jsonb) FROM PUBLIC;

-- ============================================================================
-- 以案件讀共有人同意有沒有完成
--
-- 誰能呼叫：app_rw。看得到這件案件的人才有答案，範圍是 org.cases 的讀取政策：主辦組織的成員，與現在有效的案件成員。
-- 回什麼：只有 true、false 或空值。不回人數、應有部分、姓名、列號、有沒有上傳同意書，也不回任何組織與申請。
--   true   達到門檻，或不需要別人同意（單獨所有、沒有所有權部的舊物件）。契約已簽完也是 true：送簽前已經檢查過，
--          簽完之後共有人撤回或同意書的期間屆滿，不影響已簽的契約（0100 的 end_co_owner_consent）。
--   false  還沒達到門檻，或出面的屋主不在最新的所有權部上。多個租賃單位時，任何一個沒達到就是 false。
--   空值   看不到案件、案件不存在、轉租案件（同意在上游的包租檢查，MIL-226 決定 7）、案件沒有租賃單位，
--          或主辦組織對租賃單位沒有已核對的節點也沒有有效的申請。看不到與不存在的回應相同。
-- 判定的順序和送簽相同（src/lib/ownership/consent-facts.ts 的 loadCoOwnerConsentFacts），改一邊時另一邊一起改：
--   租賃案件先看主辦組織是不是出面的屋主：check_co_owner_consent_for_contract，案件還沒有合約時用 check_co_owner_consent。
--   其他情形是業者主辦：practice_co_owner_consent_met。委託管理只問案件的來源申請，其他問主辦組織對這個單位有效的每一份申請。
--   業者自己也是共有人時，包租與委託仍然只看申請的屋主，不看業者自己的應有部分。
-- 和送簽不同的兩點：
--   申請已經無效時這裡回空值，送簽擋下。申請無效不代表需要共有人同意（單獨所有的物件也會無效）。
--   委託管理的委託標的清單是空的時，送簽擋下。這裡看案件保留的標的，得到的是那個租賃單位的結果。
-- 脈絡切換：同意書與申請只有主辦組織的脈絡讀得到，所以確認呼叫者看得到案件之後，把 app.org_id 換成案件的主辦組織，算完立刻還原。
--   換成哪個組織由案件決定，呼叫者不能傳入。中途丟錯時沒有 EXCEPTION 區塊接住，整個交易（或呼叫端的子交易）回復，設定隨之回復。
--   因為呼叫 set_config，函式是 VOLATILE。它不寫任何表。
CREATE FUNCTION registry.case_co_owner_consent_met(p_case_id text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_prev     text := coalesce(current_setting('app.org_id', true), '');
  v_case     org.cases;
  v_contract text;
  v_units    text[];
  v_unit     text;
  v_basis    jsonb;
  v_one      boolean;
  v_result   boolean := true;
BEGIN
  SELECT k.* INTO v_case FROM org.cases k WHERE k.id = p_case_id;
  IF NOT FOUND OR v_case.case_kind = 'sublease' THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.org_id', v_case.org_id, true);
  v_contract := org.case_contract_id(v_case.org_id, v_case.id);
  IF EXISTS (SELECT 1 FROM org.contracts c WHERE c.id = v_contract AND c.org_id = v_case.org_id AND c.status = 'completed') THEN
    PERFORM set_config('app.org_id', v_prev, true);
    RETURN true;
  END IF;

  SELECT coalesce(array_agg(t.rental_unit_id ORDER BY t.rental_unit_id), ARRAY[]::text[]) INTO v_units
    FROM org.case_targets t WHERE t.case_id = v_case.id AND t.org_id = v_case.org_id AND t.rental_unit_id IS NOT NULL;
  IF cardinality(v_units) = 0 THEN
    v_result := NULL;
  END IF;

  FOREACH v_unit IN ARRAY v_units LOOP
    v_basis := CASE WHEN v_case.case_kind <> 'lease' THEN NULL
                    WHEN v_contract IS NOT NULL THEN registry.check_co_owner_consent_for_contract(v_contract)
                    ELSE registry.check_co_owner_consent(v_unit) END;
    v_one := CASE v_basis ->> 'status'
               WHEN 'evaluated' THEN (v_basis ->> 'met')::boolean
               WHEN 'no_roster' THEN true
               WHEN 'signer_not_on_roster' THEN false
               ELSE (SELECT bool_or(registry.practice_co_owner_consent_met(g.request_id, v_unit))
                       FROM registry.caller_unit_grants(v_unit) g
                      WHERE v_case.case_kind <> 'management' OR g.request_id = v_case.source_request_id)
             END;
    IF v_one IS FALSE THEN
      v_result := false;
      EXIT;
    END IF;
    IF v_one IS NULL THEN
      v_result := NULL;
    END IF;
  END LOOP;

  PERFORM set_config('app.org_id', v_prev, true);
  RETURN v_result;
END
$$;
REVOKE ALL ON FUNCTION registry.case_co_owner_consent_met(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_co_owner_consent_met(text) TO app_rw;

-- ============================================================================
-- 前提是否生效：案件成員也讀得到
--
-- 誰能呼叫：app_rw。範圍是 org.case_links 的讀取政策（FORCE RLS，定義者也受限制）：主辦組織，與現在有效的出租人、委託人、受託人。
--   承租人、轉租案件的屋主、別的組織與不存在的案件都是零列。原本只回主辦組織自己的案件（0311）。
-- 回什麼：每一個已連結的前提一列 (kind, effective)。不回前提案件的編號、組織與期間（ADR-0112 決議 3）。
-- 已生效的判斷與 p_today 的規則不變（0311）。
CREATE OR REPLACE FUNCTION registry.case_prerequisites(p_case_id text, p_today date)
RETURNS TABLE (kind text, effective boolean)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM control.require_today(p_today);
  RETURN QUERY
  SELECT l.kind,
         EXISTS (
           SELECT 1 FROM registry.case_terms mine
             JOIN registry.case_terms p ON p.case_id = l.prerequisite_case_id AND p.rental_unit_id = mine.rental_unit_id
            WHERE mine.case_id = l.case_id AND registry.case_in_force(p.case_kind, p.state, p.term_end, p_today))
    FROM org.case_links l
   WHERE l.case_id = p_case_id;
END
$$;
