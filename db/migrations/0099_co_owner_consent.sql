-- 送簽前檢查共有人的同意門檻（MIL-226 資料段，民法第 820 條第 1 項）。
-- 由 runner 以 app_owner 執行。
--
-- 規則（主控 2026-11-29 定案，事實檔 batch-consent-facts.md F 節）：
--   1. 門檻：同意的共有人人數嚴格過半，而且應有部分合計嚴格大於 1/2；或者應有部分合計嚴格大於 2/3（人數不計）。全程用整數分數。
--   2. 以存續錨點上最新的所有權部為準（printed_on DESC, recorded_at DESC, id DESC 的第一份）。
--   3. 出面簽約的人是哪一列：用活的對應找（含 carried）。同意的來源只有這一列，加上同意書涵蓋的列（MIL-227 的接點，這一段傳空陣列）。
--   4. 其他共有人在不在平台上不影響結果。對應只用來找出面簽約人自己的那一列，函式不讀其他列的對應。
--   5. 沒有所有權部的舊物件：回 no_roster，呼叫端不擋。出面簽約人不在最新所有權部的列上：回 signer_not_on_roster，呼叫端擋下。
--
-- 函式一覽：
--   registry.consent_rule_met           內部。判斷一組同意是否達標。不讀任何表。
--   registry.consent_gap                內部。分數差距（約分）。不讀任何表。
--   registry.evaluate_consent           內部。純計算：列加上簽約人加上同意書涵蓋的列，算出是否達標、差距與最小集合。與 TypeScript 的
--                                       evaluateConsent（src/lib/ownership/consent-threshold.ts）跑同一份案例表。不讀任何表。
--   registry.co_owner_consent_basis     內部。以出面簽約的組織與租賃單位讀最新的所有權部，呼叫 evaluate_consent。只讀，不取鎖。
--                                       p_covered 是已核對的同意書涵蓋的列。app_rw 沒有 EXECUTE，MIL-227 的包裝函式從自己的表算出這個陣列再呼叫。
--   registry.check_co_owner_consent     給送簽用。出面簽約的組織取自呼叫者的脈絡（app.org_id）。app_rw 可執行。
--   registry.practice_co_owner_consent_met  給業者主辦的送簽用（包租與委託管理）。回布林。app_rw 可執行。
--
-- 為什麼 app_rw 的函式不收同意書涵蓋的列：呼叫者能傳什麼，就能讓自己達標。同意書涵蓋哪些列，必須由平台已核對的紀錄決定（MIL-227）。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 回傳只有出面簽約人的列號、各列的遮罩姓名與應有部分、是否達標與差距。不回任何組織或節點的 ID，也不回其他列有沒有對應。
--   2. 同樣的所有權部，其他共有人在平台上與不在平台上，回應逐位元相同：函式沒有讀其他列的對應。
--   3. 呼叫者在這個物件上沒有已核對的節點時，回 not_applicable，與單位不存在、物件不成立的回應相同。
--      前面的送簽核對（MIL-205）已經擋下這種呼叫者，這裡不重複說明原因。
--   4. 業者與承租人只得到布林：practice_co_owner_consent_met 只回 true 或 false。

-- 1. 內部函式：一組同意是否達標 ---------------------------------------------------------------
-- 回 majority（人數與應有部分都嚴格過半）、two_thirds（應有部分嚴格大於 2/3）或 NULL。兩者都成立時回 majority。
-- 人數用整數比較（2k > n），分數用交叉相乘，不除。
-- 誰能呼叫：只有其他函式。不讀任何表。
CREATE FUNCTION registry.consent_rule_met(p_count integer, p_total integer, p_sn numeric, p_sd numeric) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_count * 2 > p_total AND p_sn * 2 > p_sd THEN 'majority'
    WHEN p_sn * 3 > p_sd * 2 THEN 'two_thirds'
  END
$$;
REVOKE ALL ON FUNCTION registry.consent_rule_met(integer, integer, numeric, numeric) FROM PUBLIC;

-- 2. 內部函式：分數差距 -----------------------------------------------------------------------
-- max(0, 門檻 - 現有)，約分，回 {"num": 文字, "den": 文字}。文字是為了與 TypeScript 的 BigInt 對齊。
-- 誰能呼叫：只有其他函式。不讀任何表。
CREATE FUNCTION registry.consent_gap(p_tn numeric, p_td numeric, p_sn numeric, p_sd numeric) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n numeric := p_tn * p_sd - p_sn * p_td;
  v_d numeric := p_td * p_sd;
  v_g numeric;
BEGIN
  IF v_n <= 0 THEN
    RETURN jsonb_build_object('num', '0', 'den', '1');
  END IF;
  v_g := gcd(v_n, v_d);
  RETURN jsonb_build_object('num', div(v_n, v_g)::text, 'den', div(v_d, v_g)::text);
END
$$;
REVOKE ALL ON FUNCTION registry.consent_gap(numeric, numeric, numeric, numeric) FROM PUBLIC;

-- 3. 內部函式：純計算 -------------------------------------------------------------------------
-- 輸入：p_rows 是整份所有權部的列（jsonb 陣列，每個元素有 row_no、holder_masked、share_num、share_den）、
-- p_signer_row 是出面簽約人的列號、p_covered 是已核對的同意書涵蓋的列號（不在列裡的忽略，與簽約人重複的去重）。
-- 輸出：與 TypeScript 的 ConsentEvaluation 同值的 jsonb（snake_case）。
-- 最小集合：把還沒同意的列依應有部分由大到小排（同值依列號），取最前面的 m 位，第一個達標的 m 就是最少還需要的人數。
-- 排序用 share_num / share_den 的 numeric 商。分母不超過 999999，不同的分數至少差 1e-12，numeric 商的有效位數足夠，排序與整數交叉相乘一致。
-- 候選：出現在任一種達標的 m 位集合裡的列。前 m 位一定在，其餘的列與前 m - 1 位一起算。最小集合只有一種，等於候選剛好 m 位。
-- 誰能呼叫：只有其他函式與測試。不讀任何表。簽約人不在列裡時丟 22023。
CREATE FUNCTION registry.evaluate_consent(p_rows jsonb, p_signer_row integer, p_covered integer[]) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_total      integer;
  v_required   integer;
  v_a_nums     numeric[];
  v_a_dens     numeric[];
  v_k          integer;
  v_sum        numeric[];
  v_sn         numeric;
  v_sd         numeric;
  v_rule       text;
  v_o_no       integer[];
  v_o_name     text[];
  v_o_num      numeric[];
  v_o_den      numeric[];
  v_cnt        integer;
  v_m          integer := 0;
  v_flags      boolean[] := ARRAY[]::boolean[];
  v_cand       jsonb := '[]'::jsonb;
  v_cand_count integer := 0;
  v_i          integer;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) < 1 THEN
    RAISE EXCEPTION '所有權部至少要有一列' USING ERRCODE = '22023';
  END IF;
  v_total := jsonb_array_length(p_rows);
  v_required := v_total / 2 + 1;

  WITH rws AS (
    SELECT (e.value ->> 'row_no')::integer AS row_no,
           e.value ->> 'holder_masked' AS holder_masked,
           (e.value ->> 'share_num')::numeric AS share_num,
           (e.value ->> 'share_den')::numeric AS share_den
      FROM jsonb_array_elements(p_rows) AS e(value)
  )
  SELECT array_agg(r.share_num ORDER BY r.row_no), array_agg(r.share_den ORDER BY r.row_no), count(*)::integer
    INTO v_a_nums, v_a_dens, v_k
    FROM rws r
   WHERE r.row_no = p_signer_row OR r.row_no = ANY (coalesce(p_covered, ARRAY[]::integer[]));
  IF v_k = 0 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) AS e(value) WHERE (e.value ->> 'row_no')::integer = p_signer_row) THEN
    RAISE EXCEPTION '出面簽約的列不在所有權部裡' USING ERRCODE = '22023';
  END IF;

  v_sum := registry.sum_fractions(v_a_nums, v_a_dens);
  v_sn := v_sum[1];
  v_sd := v_sum[2];
  v_rule := registry.consent_rule_met(v_k, v_total, v_sn, v_sd);

  IF v_rule IS NULL THEN
    WITH rws AS (
      SELECT (e.value ->> 'row_no')::integer AS row_no,
             e.value ->> 'holder_masked' AS holder_masked,
             (e.value ->> 'share_num')::numeric AS share_num,
             (e.value ->> 'share_den')::numeric AS share_den
        FROM jsonb_array_elements(p_rows) AS e(value)
    )
    SELECT array_agg(r.row_no ORDER BY r.share_num / r.share_den DESC, r.row_no),
           array_agg(r.holder_masked ORDER BY r.share_num / r.share_den DESC, r.row_no),
           array_agg(r.share_num ORDER BY r.share_num / r.share_den DESC, r.row_no),
           array_agg(r.share_den ORDER BY r.share_num / r.share_den DESC, r.row_no),
           count(*)::integer
      INTO v_o_no, v_o_name, v_o_num, v_o_den, v_cnt
      FROM rws r
     WHERE NOT (r.row_no = p_signer_row OR r.row_no = ANY (coalesce(p_covered, ARRAY[]::integer[])));

    -- 還沒同意的全部加進來一定達標（總數過半、合計是 1），所以迴圈一定在 v_cnt 以內結束
    v_m := 1;
    WHILE v_m < v_cnt LOOP
      v_sum := registry.sum_fractions(v_a_nums || v_o_num[1:v_m], v_a_dens || v_o_den[1:v_m]);
      EXIT WHEN registry.consent_rule_met(v_k + v_m, v_total, v_sum[1], v_sum[2]) IS NOT NULL;
      v_m := v_m + 1;
    END LOOP;

    FOR v_i IN 1 .. v_cnt LOOP
      IF v_i <= v_m THEN
        v_flags := v_flags || true;
      ELSE
        v_sum := registry.sum_fractions(v_a_nums || v_o_num[1:v_m - 1] || ARRAY[v_o_num[v_i]], v_a_dens || v_o_den[1:v_m - 1] || ARRAY[v_o_den[v_i]]);
        v_flags := v_flags || (registry.consent_rule_met(v_k + v_m, v_total, v_sum[1], v_sum[2]) IS NOT NULL);
      END IF;
    END LOOP;

    SELECT coalesce(jsonb_agg(jsonb_build_object('row_no', t.row_no, 'holder_masked', t.name, 'share_num', t.num::integer, 'share_den', t.den::integer) ORDER BY t.row_no), '[]'::jsonb),
           count(*)::integer
      INTO v_cand, v_cand_count
      FROM unnest(v_o_no, v_o_name, v_o_num, v_o_den, v_flags) AS t(row_no, name, num, den, flag)
     WHERE t.flag;
  END IF;

  RETURN jsonb_build_object(
    'met', v_rule IS NOT NULL,
    'by_rule', v_rule,
    'agreed_count', v_k,
    'total', v_total,
    'required_count', v_required,
    'agreed_share', jsonb_build_object('num', v_sn::text, 'den', v_sd::text),
    'share_over_half', v_sn * 2 > v_sd,
    'share_over_two_thirds', v_sn * 3 > v_sd * 2,
    'count_gap', greatest(0, v_required - v_k),
    'share_gap_to_half', registry.consent_gap(1, 2, v_sn, v_sd),
    'share_gap_to_two_thirds', registry.consent_gap(2, 3, v_sn, v_sd),
    'minimal_more', CASE WHEN v_rule IS NULL THEN v_m ELSE 0 END,
    'candidates', v_cand,
    'minimal_rows', CASE WHEN v_rule IS NOT NULL THEN '[]'::jsonb WHEN v_cand_count = v_m THEN v_cand ELSE 'null'::jsonb END
  );
END
$$;
REVOKE ALL ON FUNCTION registry.evaluate_consent(jsonb, integer, integer[]) FROM PUBLIC;

-- 4. 內部函式：讀最新的所有權部並計算 ----------------------------------------------------------
-- 回 jsonb，status 是下列之一：
--   not_applicable          單位不存在、簽約的組織在這個物件上沒有活的已核對節點、或物件還沒成立。三種情形的回應逐位元相同。
--   no_roster               物件已成立，但存續錨點沒有所有權部（舊物件）。
--   signer_not_on_roster    有所有權部，但最新的那一份沒有簽約的組織活的對應（P5）。
--   evaluated               另含 ownership_type、signer_row_no、signer_row（簽約人自己那一列：列號、遮罩姓名、應有部分，契約的權利範圍用），
--                           以及 evaluate_consent 的全部欄位。
-- 活的對應：對應的節點在 verified_ownership_keys 有列（含 carried）。節點失效時那一列被刪掉，舊的對應就不算。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。呼叫者決定 p_signer_org：app_rw 的包裝取自 app.org_id，
--   業者的包裝取自申請的 owner_org_id。
-- 只讀，不取鎖。必須取鍵的鎖時，先取平台鏈再取鍵（MIL-225 資料段二的順序）。
CREATE FUNCTION registry.co_owner_consent_basis(p_signer_org text, p_unit_id text, p_covered integer[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_anchor   text;
  v_survivor text;
  v_roster   registry.ownership_rosters;
  v_signer   integer;
  v_rows     jsonb;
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
    FROM registry.ownership_roster_links k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_roster.id AND k.org_id = p_signer_org;
  IF v_signer IS NULL THEN
    RETURN jsonb_build_object('status', 'signer_not_on_roster');
  END IF;

  SELECT jsonb_agg(jsonb_build_object('row_no', w.row_no, 'holder_masked', w.holder_masked, 'share_num', w.share_num, 'share_den', w.share_den) ORDER BY w.row_no)
    INTO v_rows
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id;

  RETURN jsonb_build_object(
           'status', 'evaluated',
           'ownership_type', v_roster.ownership_type,
           'signer_row_no', v_signer,
           'signer_row', (SELECT e.value FROM jsonb_array_elements(v_rows) AS e(value) WHERE (e.value ->> 'row_no')::integer = v_signer))
    || registry.evaluate_consent(v_rows, v_signer, p_covered);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_basis(text, text, integer[]) FROM PUBLIC;

-- 5. 給送簽用：出面簽約的組織取自呼叫者 ------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。沒有 app.org_id 時回 not_applicable。
-- 回什麼：co_owner_consent_basis 的 jsonb，同意書涵蓋的列固定是空陣列。
-- 為什麼：租賃合約由屋主組織自己送簽，出面簽約的人就是呼叫者的組織。呼叫者不能指定別的組織，也不能傳同意書涵蓋的列。
--   不是這個物件的已核對所有權人的呼叫者，得到與單位不存在相同的 not_applicable，所以不能用它探測別人的物件。
CREATE FUNCTION registry.check_co_owner_consent(p_unit_id text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
  SELECT registry.co_owner_consent_basis(nullif(current_setting('app.org_id', true), ''), p_unit_id, ARRAY[]::integer[])
$$;
REVOKE ALL ON FUNCTION registry.check_co_owner_consent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.check_co_owner_consent(text) TO app_rw;

-- 6. 給業者主辦的送簽用：回布林 ---------------------------------------------------------------
-- 包租與委託管理由業者主辦，屋主是另一個組織。出面簽約的人是申請的 owner_org_id（屋主組織）。
-- 誰能呼叫：app_rw。呼叫者的組織必須是申請的 practice_org_id，申請必須是已接受（accepted）而且含這個租賃單位，
--   而且屋主已綁定。任何一項不符都回 false，不丟錯，與未達門檻的回應相同。
-- 回什麼：只有 true 或 false。true 是達標，或舊物件沒有所有權部（與屋主端相同，不擋）。false 是未達標、屋主不在最新所有權部、
--   屋主在這個物件上沒有已核對的節點，或呼叫不合格。業者得不到差距、遮罩姓名、列號與任何組織資料。
-- 為什麼：業者不是共有人，不該知道所有權部的內容，只需要知道能不能送簽。申請的過期時間在讀取時判定（mandate_request_status_at），
--   這個函式不重判，由接線的呼叫端（MIL-211、MIL-212）在送簽前確認申請沒有過期。
CREATE FUNCTION registry.practice_co_owner_consent_met(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_owner  text;
  v_basis  jsonb;
BEGIN
  SELECT r.owner_org_id INTO v_owner
    FROM registry.mandate_requests r
   WHERE r.id = p_request_id
     AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
     AND r.status = 'accepted'
     AND r.owner_org_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.mandate_request_units u WHERE u.request_id = r.id AND u.rental_unit_id = p_unit_id);
  IF v_owner IS NULL THEN
    RETURN false;
  END IF;
  v_basis := registry.co_owner_consent_basis(v_owner, p_unit_id, ARRAY[]::integer[]);
  RETURN CASE v_basis ->> 'status'
    WHEN 'no_roster' THEN true
    WHEN 'evaluated' THEN (v_basis ->> 'met')::boolean
    ELSE false
  END;
END
$$;
REVOKE ALL ON FUNCTION registry.practice_co_owner_consent_met(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.practice_co_owner_consent_met(text, text) TO app_rw;
