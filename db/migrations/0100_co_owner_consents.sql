-- 共有人同意門檻與同意書
--
-- - 民法第 820 條第 1 項的門檻計算。
-- - 同意書的上傳、核對、退回、失效與計入門檻（org、registry）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 送簽前檢查共有人的同意門檻（MIL-226 資料段，民法第 820 條第 1 項）。
--
-- 規則（2026-11-29 定案）：
--   1. 門檻（分別共有，民法第 820 條第 1 項）：同意的共有人人數嚴格過半，而且應有部分合計嚴格大於 1/2；或者應有部分合計嚴格大於 2/3（人數不計）。全程用整數分數。
--      出租共有物屬於管理行為，適用第 820 條第 1 項，不適用土地法第 34 條之 1（它只涵蓋處分、變更與設定負擔，沒有列出租）。
--      公同共有（民法第 828 條第 3 項）：必須全體公同共有人同意。第 828 條第 2 項讓第 820 條準用於公同共有，可能允許過半數，
--      但本系統採較嚴的全體同意，只會多要同意。之後得放寬（ADR-0031 的 2026-12-18 補充）。
--      「契約另有約定」（第 820 條第 1 項前段）不在這次範圍。
--   2. 以存續錨點上最新的所有權部為準（printed_on DESC, recorded_at DESC, id DESC 的第一份）。
--   3. 出面簽約的人是哪一列：用活的對應找（含 carried）。同意的來源只有這一列，加上同意書涵蓋的列。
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

-- 內部函式：一組同意是否達標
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

-- 內部函式：分數差距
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

-- 內部函式：純計算
-- 輸入：p_rows 是整份所有權部的列（jsonb 陣列，每個元素有 row_no、holder_masked、share_num、share_den）、
-- p_signer_row 是出面簽約人的列號、p_covered 是已核對的同意書涵蓋的列號（不在列裡的忽略，與簽約人重複的去重）。
-- 輸出：與 TypeScript 的 ConsentEvaluation 同值的 jsonb（snake_case）。
-- 最小集合：把還沒同意的列依應有部分由大到小排（同值依列號），取最前面的 m 位，第一個達標的 m 就是最少還需要的人數。
-- 排序用 share_num / share_den 的 numeric 商。分母不超過 999999，不同的分數至少差 1e-12，numeric 商的有效位數足夠，排序與整數交叉相乘一致。
-- 候選：出現在任一種達標的 m 位集合裡的列。前 m 位一定在，其餘的列與前 m - 1 位一起算。最小集合只有一種，等於候選剛好 m 位。
-- 誰能呼叫：只有其他函式與測試。不讀任何表。簽約人不在列裡時丟 22023。
CREATE FUNCTION registry.evaluate_consent(p_rows jsonb, p_signer_row integer, p_covered integer[], p_all_required boolean DEFAULT false) RETURNS jsonb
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
  v_required := CASE WHEN p_all_required THEN v_total ELSE v_total / 2 + 1 END;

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
  v_rule := CASE WHEN p_all_required THEN CASE WHEN v_k = v_total THEN 'all' END ELSE registry.consent_rule_met(v_k, v_total, v_sn, v_sd) END;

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
    -- 公同共有（p_all_required）：必須全體同意，還沒同意的每一位都要加進來，最小集合只有一種
    v_m := CASE WHEN p_all_required THEN v_cnt ELSE 1 END;
    WHILE NOT p_all_required AND v_m < v_cnt LOOP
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
REVOKE ALL ON FUNCTION registry.evaluate_consent(jsonb, integer, integer[], boolean) FROM PUBLIC;

-- 內部函式：讀最新的所有權部並計算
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
    FROM registry.live_holdings k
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
    || registry.evaluate_consent(v_rows, v_signer, p_covered, v_roster.ownership_type = 'joint');
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_basis(text, text, integer[]) FROM PUBLIC;

-- 給送簽用：出面簽約的組織取自呼叫者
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

-- ============================================================================
-- 共有人同意書的上傳與保存（MIL-227 資料段一，民法第 820 條第 1 項，個資法第 8、9、19 條）。
--
-- 安全相關：同意書有第三人（其他共有人）的姓名與簽名。
--
-- 情境：王先生與弟弟各持有二分之一，王先生一個人送簽會被擋下。他請弟弟簽一張紙本同意書，拍照或掃描後上傳，
-- 並選這份同意書涵蓋所有權部的哪幾列。平台營運者核對通過後，這份同意計入門檻。
--
-- 內容：
--   1. org.co_owner_consents：同意書。每次上傳一列，只增不改。涵蓋的列用三個等長的陣列記（列號、遮罩姓名、登記次序）。
--   2. registry.co_owner_consent_resolutions：同意書不再待核對的事件（撤下、之後的通過與退回）。只經定義者函式寫入，app_rw 沒有任何權限。
--   3. 純函式 registry.co_owner_covered_rows_problem：涵蓋的列的檢查。TypeScript 有同一份（src/lib/co-owner-consent/rules.ts），兩邊跑同一份案例表。
--   4. 四個 app_rw 能執行的定義者函式：上傳、撤下、讀原檔、列出。
--
-- 為什麼狀態放在另一張表：決定 6 要求只增不改，而狀態會變。同一份合約同一時間只有一份待核對的同意書，
-- 部分唯一索引做不到（狀態在別的表），所以用「序號 + 前一份必須已有事件」的複合外鍵：
--   同意書有序號 seq（同一份合約從 1 起），第 n + 1 份必須指向第 n 份的事件，第 n 份沒有事件就插不進去。
--   (org_id, contract_id, seq) 唯一，所以兩個上傳同時搶同一個序號時，後到的違反唯一鍵。
--
-- app_rw 能直接 INSERT org.co_owner_consents（與 org.ownership_submissions 相同，滲透測試的通用探測需要）。
-- 這代表資料庫不保證表內每一列都經過 register_co_owner_consent 的檢查。安全性靠三點：
--   1. 計入門檻只認 registry 事件表裡營運者寫的「通過」事件。app_rw 不能寫事件，所以偽造的列永遠停在待核對，不影響任何門檻。
--   2. 原檔只經 org.read_co_owner_consent_file 讀，函式同交易寫稽核事件。object_key 與 sha256 app_rw 讀不到。
--   3. 核對函式自己重驗（涵蓋的列在最新所有權部上、不含簽約人自己的列），不得信任表內欄位。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 同意書只屬於上傳者組織（RLS org_isolation）。同一個物件的其他共有人、承租人、業者、別的組織讀不到，也不知道有沒有上傳。
--   2. 上傳函式只讀簽約人自己組織的對應（registry.holdings 的 org_id = 呼叫者），不讀其他列有沒有對應到平台上的組織。
--      所以涵蓋的列有沒有人在平台上，回應逐位元相同。
--   3. 這一節不新增任何給承租人或業者的函式。
--   4. 稽核事件的 payload 只放 ID 與數量，不放姓名與檔名。

-- 純函式：涵蓋的列的檢查
-- 輸入：p_rows 是最新所有權部的列（jsonb 陣列，每個元素有 row_no、holder_masked）、p_signer_row 是簽約人自己的列號、
-- p_selected 是使用者選的列（jsonb 陣列，每個元素 {"row_no": 整數, "holder_masked": 文字}）。
-- 回傳 NULL（沒有問題）或下列之一，優先順序依序：
--   malformed 格式不對、none_selected 沒選、duplicate_row 同一列選兩次、signer_row 選了簽約人自己的列、
--   row_not_on_roster 列不在所有權部、name_mismatch 遮罩姓名與那一列不同（所有權部已更新，或選錯列）。
-- 誰能呼叫：只有其他函式與測試。不讀任何表。
CREATE FUNCTION registry.co_owner_covered_rows_problem(p_rows jsonb, p_signer_row integer, p_selected jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_item  jsonb;
  v_no    numeric;
  v_nos   integer[] := ARRAY[]::integer[];
  v_names text[] := ARRAY[]::text[];
BEGIN
  IF p_selected IS NULL OR jsonb_typeof(p_selected) <> 'array' THEN
    RETURN 'malformed';
  END IF;
  FOR v_item IN SELECT e.value FROM jsonb_array_elements(p_selected) AS e(value) LOOP
    IF jsonb_typeof(v_item) <> 'object'
       OR jsonb_typeof(v_item -> 'row_no') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_item -> 'holder_masked') IS DISTINCT FROM 'string' THEN
      RETURN 'malformed';
    END IF;
    v_no := (v_item ->> 'row_no')::numeric;
    IF v_no <> trunc(v_no) OR v_no < 1 OR v_no > 1000000 THEN
      RETURN 'malformed';
    END IF;
    v_nos := v_nos || v_no::integer;
    v_names := v_names || (v_item ->> 'holder_masked');
  END LOOP;
  IF cardinality(v_nos) = 0 THEN
    RETURN 'none_selected';
  END IF;
  IF (SELECT count(DISTINCT n) FROM unnest(v_nos) AS u(n)) <> cardinality(v_nos) THEN
    RETURN 'duplicate_row';
  END IF;
  IF p_signer_row = ANY (v_nos) THEN
    RETURN 'signer_row';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_nos) AS u(n)
     WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) AS r(value) WHERE (r.value ->> 'row_no')::integer = u.n)
  ) THEN
    RETURN 'row_not_on_roster';
  END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(v_nos, v_names) AS u(n, nm)
      JOIN jsonb_array_elements(p_rows) AS r(value) ON (r.value ->> 'row_no')::integer = u.n
     WHERE r.value ->> 'holder_masked' IS DISTINCT FROM u.nm
  ) THEN
    RETURN 'name_mismatch';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_covered_rows_problem(jsonb, integer, jsonb) FROM PUBLIC;

-- 列號陣列的檢查，給表的 CHECK 用：1 到 49 個，每個至少是 1，不重複，沒有 NULL，由小到大。
-- 49 是所有權部最多 50 列扣掉簽約人自己那一列。
-- 誰能呼叫：表的 CHECK 以寫入者的權限執行它，所以 app_rw 要有 EXECUTE。它是純函式，不讀任何表，也不是定義者函式。
CREATE FUNCTION org.co_owner_row_nos_wellformed(p_nos integer[]) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_nos IS NOT NULL
     AND cardinality(p_nos) BETWEEN 1 AND 49
     AND NOT EXISTS (SELECT 1 FROM unnest(p_nos) AS u(n) WHERE u.n IS NULL OR u.n < 1)
     AND (SELECT count(DISTINCT u.n) FROM unnest(p_nos) AS u(n)) = cardinality(p_nos)
     AND p_nos = (SELECT array_agg(u.n ORDER BY u.n) FROM unnest(p_nos) AS u(n))
$$;
REVOKE ALL ON FUNCTION org.co_owner_row_nos_wellformed(integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.co_owner_row_nos_wellformed(integer[]) TO app_rw;

-- org.co_owner_consents：同意書
-- roster_id：上傳當下的最新所有權部。covered_*：涵蓋的列，三個陣列等長。遮罩姓名與登記次序是上傳當下的快照，
--   所有權部換新後用它們對應（T5，MIL-225 的 ownership_change_plan 同樣的規則）。
-- kind：consent_letter 同意書，management_agreement 共有人之間的管理約定（L5：只有明文授權簽約人出租這個租賃單位才算達標，營運者核對）。
-- object_key 與 sha256 不給 app_rw 讀。covered_holders、covered_seqs 與 roster_id 也不給：它們是核對與對應用的內部欄位，
--   上傳者要看自己選了哪幾列，用 covered_row_nos 對照他讀得到的所有權部。
-- 前一份必須已有事件，才能上傳下一份（同一份合約同一時間只有一份待核對）
-- 表：同意書加一種綁定
-- 序號鏈改以 subject_id 為鍵：舊的外鍵與唯一鍵以 contract_id 為鍵，對申請目標（contract_id 為空）不檢查，所以換掉。
-- 屋主路徑的 (org_id, contract_id) → org.contracts 外鍵不動，所以草稿合約有同意書時仍然擋刪合約。
-- 不蒐集其他共有人的 email 與電話：表沒有這類欄位。
CREATE TABLE org.co_owner_consents (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  contract_id     text,
  seq             integer NOT NULL CHECK (seq >= 1),
  prev_seq        integer,
  kind            text NOT NULL CHECK (kind IN ('consent_letter', 'management_agreement')),
  roster_id       text NOT NULL CHECK (roster_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  covered_row_nos integer[] NOT NULL CHECK (org.co_owner_row_nos_wellformed(covered_row_nos)),
  covered_holders text[] NOT NULL,
  covered_seqs    text[] NOT NULL,
  object_key      text NOT NULL,
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size       bigint NOT NULL CHECK (byte_size >= 1 AND byte_size <= 10485760),
  content_type    text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  file_name       text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  uploaded_by     text NOT NULL CHECK (uploaded_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  request_id      text,
  rental_unit_id  text,
  subject_id      text GENERATED ALWAYS AS (coalesce(contract_id, request_id || ':' || rental_unit_id)) STORED NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  CONSTRAINT co_owner_consents_seq_chain CHECK ((seq = 1 AND prev_seq IS NULL) OR (seq > 1 AND prev_seq = seq - 1)),
  CONSTRAINT co_owner_consents_arrays_match CHECK (
    cardinality(covered_holders) = cardinality(covered_row_nos) AND cardinality(covered_seqs) = cardinality(covered_row_nos)),
  -- key 以 org/<org_id>/co-owner-consents/ 開頭：組織前綴由資料庫保證（同 org.ownership_submissions）
  CONSTRAINT co_owner_consents_key_has_org CHECK (starts_with(object_key, 'org/' || org_id || '/co-owner-consents/')),
  CONSTRAINT co_owner_consents_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL)),
  CONSTRAINT co_owner_consents_request_ids CHECK (
    request_id IS NULL
    OR (request_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$' AND rental_unit_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$')),
  CONSTRAINT co_owner_consents_subject_seq_key UNIQUE (org_id, subject_id, seq)
);
ALTER TABLE org.co_owner_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.co_owner_consents FORCE ROW LEVEL SECURITY;

REVOKE ALL ON org.co_owner_consents FROM PUBLIC, app_rw;

GRANT INSERT ON org.co_owner_consents TO app_rw;

GRANT SELECT (id, org_id, contract_id, seq, kind, covered_row_nos, byte_size, content_type, file_name, uploaded_at)
  ON org.co_owner_consents TO app_rw;

CREATE POLICY org_isolation ON org.co_owner_consents
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 只增不改：擋下 UPDATE、DELETE、TRUNCATE（沿用 org.forbid_ownership_submission_change 的做法）。
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION org.forbid_co_owner_consent_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '共有人同意書只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION org.forbid_co_owner_consent_change() FROM PUBLIC;

CREATE TRIGGER co_owner_consents_no_update_delete BEFORE UPDATE OR DELETE ON org.co_owner_consents
  FOR EACH ROW EXECUTE FUNCTION org.forbid_co_owner_consent_change();

CREATE TRIGGER co_owner_consents_no_truncate BEFORE TRUNCATE ON org.co_owner_consents
  FOR EACH STATEMENT EXECUTE FUNCTION org.forbid_co_owner_consent_change();

-- registry.co_owner_consent_resolutions：同意書不再待核對的事件
-- outcome：withdrawn 上傳者撤下。verified 通過、rejected 退回，只由營運者寫。一份同意書最多一個事件。
-- 之後「通過後失效（ended）」是另一種事件，由資料段二另建表，因為它發生在 verified 之後。
-- resolver_kind：member 是上傳者組織的成員，operator 是平台營運者。resolved_by 是成員的 party ID 或營運者的 user ID。
-- 只經定義者函式寫入。app_rw 沒有任何權限。
-- reject_reason：退回原因，固定選項，不收自由文字（自由文字可能寫進姓名或字號）。
--   not_platform_template 不是平台範本、missing_lease_signature 缺同意出租的簽名、missing_pii_signature 缺同意平台處理個資的簽名、
--   contains_id_number_or_copy 含身分證字號或影本、address_mismatch 房屋門牌不符、covered_rows_mismatch 涵蓋的列不符、
--   unreadable 無法辨識、management_no_lease_grant 管理約定沒有明文授權簽約人出租。
-- template_version：營運者核對時看到的範本版本，必須是 TypeScript 常數列出的版本（資料庫只檢查格式）。
-- check_*：營運者勾選的核對結果。consent_letter 通過時四項必須都是 true，由 decide 函式與計入門檻的函式各檢查一次。
-- grants_lease：同意書本身就是同意出租，所以是 true。管理約定是營運者確認「明文授權簽約人出租這個租賃單位」。
-- period_start、period_end：文件寫的期間。沒有寫的是 NULL。結束日已過或開始日未到的同意不計入門檻。
-- scope_note：文件寫了更長的範圍或期間時，照文件記錄。營運者填寫，最多 200 字，不得含身分證字號的格式。app_rw 讀不到這張表。
CREATE TABLE registry.co_owner_consent_resolutions (
  org_id             text NOT NULL,
  consent_id         text NOT NULL,
  contract_id        text,
  seq                integer NOT NULL,
  outcome            text NOT NULL CHECK (outcome IN ('withdrawn', 'verified', 'rejected')),
  resolver_kind      text NOT NULL CHECK (resolver_kind IN ('member', 'operator')),
  resolved_by        text NOT NULL CHECK (resolved_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  resolved_at        timestamptz NOT NULL DEFAULT now(),
  reject_reason      text,
  template_version   text,
  check_template     boolean,
  check_sign_lease   boolean,
  check_sign_pii     boolean,
  check_no_id_number boolean,
  grants_lease       boolean,
  period_start       date,
  period_end         date,
  scope_note         text,
  request_id         text,
  rental_unit_id     text,
  subject_id         text GENERATED ALWAYS AS (coalesce(contract_id, request_id || ':' || rental_unit_id)) STORED NOT NULL,
  PRIMARY KEY (org_id, consent_id),
  FOREIGN KEY (org_id, consent_id) REFERENCES org.co_owner_consents (org_id, id),
  -- 通過與退回只能由營運者寫，撤下只能由成員寫
  CONSTRAINT co_owner_consent_resolutions_actor CHECK (
    (outcome = 'withdrawn' AND resolver_kind = 'member') OR (outcome IN ('verified', 'rejected') AND resolver_kind = 'operator')),
  CONSTRAINT co_owner_consent_resolutions_reject_reason CHECK (
    (outcome = 'rejected') = (reject_reason IS NOT NULL)
    AND (reject_reason IS NULL OR reject_reason IN (
      'not_platform_template', 'missing_lease_signature', 'missing_pii_signature', 'contains_id_number_or_copy',
      'address_mismatch', 'covered_rows_mismatch', 'unreadable', 'management_no_lease_grant'))),
  -- 通過：一定確認過沒有身分證字號與影本，而且記下是否授權出租。其他結果不帶核對欄位
  CONSTRAINT co_owner_consent_resolutions_verified_fields CHECK (
    CASE WHEN outcome = 'verified'
         THEN check_no_id_number IS TRUE AND grants_lease IS NOT NULL
              AND (template_version IS NULL OR template_version ~ '^[A-Za-z0-9._-]{1,32}$')
         ELSE template_version IS NULL AND check_template IS NULL AND check_sign_lease IS NULL AND check_sign_pii IS NULL
              AND check_no_id_number IS NULL AND grants_lease IS NULL AND period_start IS NULL AND period_end IS NULL AND scope_note IS NULL
    END),
  CONSTRAINT co_owner_consent_resolutions_period CHECK (
    (period_start IS NULL OR period_end IS NULL OR period_start <= period_end)
    AND (period_start IS NULL OR period_start >= DATE '2000-01-01')
    AND (period_end IS NULL OR period_end <= DATE '2100-12-31')),
  CONSTRAINT co_owner_consent_resolutions_scope_note CHECK (
    scope_note IS NULL OR (btrim(scope_note) <> '' AND length(scope_note) <= 200 AND scope_note !~ '[A-Za-z][12][0-9]{8}')),
  -- 給 endings 的複合外鍵用：失效事件只能指向通過事件
  CONSTRAINT co_owner_consent_resolutions_outcome_key UNIQUE (org_id, consent_id, outcome),
  CONSTRAINT co_owner_consent_resolutions_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL)),
  CONSTRAINT co_owner_consent_resolutions_subject_seq_key UNIQUE (org_id, subject_id, seq),
  CONSTRAINT co_owner_consent_resolutions_subject_fkey
    FOREIGN KEY (org_id, subject_id, seq) REFERENCES org.co_owner_consents (org_id, subject_id, seq)
);

ALTER TABLE org.co_owner_consents ADD CONSTRAINT co_owner_consents_prev_resolved
  FOREIGN KEY (org_id, subject_id, prev_seq) REFERENCES registry.co_owner_consent_resolutions (org_id, subject_id, seq);

REVOKE ALL ON registry.co_owner_consent_resolutions FROM PUBLIC, app_rw;

CREATE FUNCTION registry.forbid_co_owner_consent_resolution_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '共有人同意書的事件只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_co_owner_consent_resolution_change() FROM PUBLIC;

CREATE TRIGGER co_owner_consent_resolutions_no_update_delete BEFORE UPDATE OR DELETE ON registry.co_owner_consent_resolutions
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();

CREATE TRIGGER co_owner_consent_resolutions_no_truncate BEFORE TRUNCATE ON registry.co_owner_consent_resolutions
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();

-- ============================================================================
-- 共有人同意書的營運者核對、退回、計入門檻與撤回（MIL-227 資料段二甲，民法第 820 條第 1 項，個資法第 8、9、19 條）。
--
-- 安全相關：核對決定哪些共有人的同意計入送簽的門檻。
--
-- 背景：屋主上傳與撤下同意書之後，營運者的核對、固定原因碼的退回、撤回同意（ended）、計入門檻，以及屋主端的人數與應有部分合計。
--
-- 信任模型（三條，後面的函式都依它們）：
--   1. 計入門檻只認 registry.co_owner_consent_resolutions 裡 resolver_kind = 'operator' 而且 outcome = 'verified' 的事件。
--      app_rw 對事件表沒有任何權限，表的 CHECK 也擋下「非營運者寫通過或退回」，所以偽造的列與偽造的 org.co_owner_consents 都進不了門檻。
--   2. 營運者核對時自己重驗：涵蓋的列必須都在最新所有權部上、不含簽約人自己那一列。org.co_owner_consents 的欄位（app_rw 能直接 INSERT）一律不信任。
--      核對的前提也包括：一定有 review_items 的項目。項目只由 org.register_co_owner_consent 建立，app_rw 直接 INSERT 的同意書沒有項目，所以無法被核對。
--   3. 所有權部換新之後不重寫事件，每次算門檻時重新對應（惰性對應，用遮罩姓名加登記次序，規則同 ownership_change_plan）。對不上的列不計入。
--      不改 decide_ownership_check。
--
-- 內容：
--   1. review_items 的種類多 co_owner_consent。subject 與項目 ID 都是同意書 ID，payload 只放登錄方組織 ID 與合約 ID。
--   2. 事件表加欄位：退回原因碼、範本版本、四項核對結果、是否明文授權簽約人出租、期間、範圍備註。加 CHECK 擋下非營運者寫通過與退回。
--   3. registry.co_owner_consent_endings：通過之後失效（撤回同意）的事件。只增不改。
--   4. 內部函式：惰性對應、計入的列、重驗。app_rw 沒有 EXECUTE。
--   5. 給送簽用：registry.check_co_owner_consent_for_contract（回傳形狀與 check_co_owner_consent 相同）。
--      給屋主看的：registry.co_owner_consent_summary（只回人數與應有部分合計，不回姓名與列號）。
--   6. 營運者函式（在 app_rw 的角色下呼叫，函式自己檢查平台營運者）：review_item、preview、decide、end。
--   7. 重新定義 register_co_owner_consent 與 withdraw_co_owner_consent（上傳時建項目，撤下時結案項目），
--      list_co_owner_consents 多回退回原因碼與失效原因碼，review_queue 多列一種項目。
--
-- 鎖的順序：先組織自己的稽核鏈，再 registry.review_items 的項目列，最後寫事件。
--   營運者的 operator 脈絡一進交易就寫 operator.access，已經鎖住目標組織的鏈。decide 與 end 之後鎖項目列。
--   成員的撤下用同一個順序：先寫稽核事件取得鏈的鎖，再鎖項目列（見 7.2，鎖到之後發現已結案就回復子交易）。
--   上傳只新增列，沒有人會等它。沒有函式取平台鏈或鍵的鎖，所以沒有新增「組織鏈，再平台鏈」的順序。
--   同時操作同一份同意書只會有一個成功，另一個得到 already_resolved、not_pending 或 already_ended。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 同意書只屬於上傳者組織（RLS org_isolation）。同一個物件的其他共有人在別的組織，讀不到，上傳與核對前後他們的任何回應逐位元相同。
--      check_co_owner_consent_for_contract 與 co_owner_consent_summary 只讀呼叫者自己組織的合約與同意書。
--   2. 給屋主與送簽用的函式不回遮罩姓名與列號的新資料：summary 只回人數與分數。for_contract 的回傳形狀與 check_co_owner_consent 相同。
--   3. 承租人與業者只得到布林（registry.practice_co_owner_consent_met）。這一節不新增任何給承租人或業者的函式。
--   4. 稽核事件的 payload 只放 ID、種類、原因碼與數量，不放姓名、檔名與範圍備註。

-- 一份同意書最多一個開啟中的項目
CREATE UNIQUE INDEX review_items_one_open_co_owner_consent ON registry.review_items (subject_id)
  WHERE status = 'open' AND type = 'co_owner_consent';

-- registry.co_owner_consent_endings：通過之後失效
-- reason_code：lease_consent_withdrawn 共有人撤回出租同意、pii_consent_withdrawn 共有人撤回個資處理的同意（停止用這份同意書做新的門檻核對）。
-- requested_on：當事人通知平台的日期，由營運者填寫，不得晚於今天（臺北時間）。
-- contract_status：失效當下合約的狀態。completed 代表已簽約：已簽的合約不受影響，只留紀錄。其他狀態同意失效，不再計入門檻。
-- 只經 registry.end_co_owner_consent 寫入。app_rw 沒有任何權限。
-- 失效表：沒有序號鏈，只放寬欄位。對申請目標，contract_status 記申請的狀態（固定字串 request_<狀態>）。
CREATE TABLE registry.co_owner_consent_endings (
  org_id          text NOT NULL,
  consent_id      text NOT NULL,
  contract_id     text,
  outcome         text NOT NULL DEFAULT 'verified' CHECK (outcome = 'verified'),
  reason_code     text NOT NULL CHECK (reason_code IN ('lease_consent_withdrawn', 'pii_consent_withdrawn')),
  requested_on    date NOT NULL CHECK (requested_on >= DATE '2000-01-01'),
  contract_status text NOT NULL CHECK (btrim(contract_status) <> '' AND length(contract_status) <= 40),
  ended_by        text NOT NULL CHECK (ended_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ended_at        timestamptz NOT NULL DEFAULT now(),
  request_id      text,
  rental_unit_id  text,
  PRIMARY KEY (org_id, consent_id),
  FOREIGN KEY (org_id, consent_id, outcome) REFERENCES registry.co_owner_consent_resolutions (org_id, consent_id, outcome),
  CONSTRAINT co_owner_consent_endings_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL))
);

REVOKE ALL ON registry.co_owner_consent_endings FROM PUBLIC, app_rw;

CREATE TRIGGER co_owner_consent_endings_no_update_delete BEFORE UPDATE OR DELETE ON registry.co_owner_consent_endings
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();

CREATE TRIGGER co_owner_consent_endings_no_truncate BEFORE TRUNCATE ON registry.co_owner_consent_endings
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();

-- 內部函式
-- 惰性對應。輸入：存續錨點、同意書記下的遮罩姓名與登記次序（兩個等長陣列）。
-- 輸出：同樣長度的陣列，每個位置是那一筆在「現在最新的所有權部」上的列號，對不上是 NULL。
-- 對不上的情況：最新所有權部沒有同名同次序的列、同名同次序的列多於一列（無法分辨）、兩筆對到同一列。
-- 規則同 registry.ownership_change_plan（遮罩姓名加登記次序，應有部分不比），所有權部換新時列號可能改變，所以回的是現在的列號。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。只讀。
CREATE FUNCTION registry.co_owner_consent_live_rows(p_survivor text, p_holders text[], p_seqs text[]) RETURNS integer[]
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n      integer := coalesce(cardinality(p_holders), 0);
  v_roster text;
  v_hit    integer[];
  v_raw    integer[] := ARRAY[]::integer[];
  v_out    integer[] := ARRAY[]::integer[];
  v_i      integer;
BEGIN
  IF p_holders IS NULL OR p_seqs IS NULL OR cardinality(p_seqs) <> v_n THEN
    RAISE EXCEPTION '遮罩姓名與登記次序必須等長' USING ERRCODE = '22023';
  END IF;
  SELECT r.id INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = p_survivor
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  FOR v_i IN 1 .. v_n LOOP
    v_hit := NULL;
    IF v_roster IS NOT NULL THEN
      SELECT array_agg(w.row_no ORDER BY w.row_no) INTO v_hit
        FROM registry.ownership_roster_rows w
       WHERE w.roster_id = v_roster AND w.holder_masked = p_holders[v_i] AND w.registration_seq IS NOT DISTINCT FROM p_seqs[v_i];
    END IF;
    v_raw := array_append(v_raw, CASE WHEN cardinality(v_hit) = 1 THEN v_hit[1] END);
  END LOOP;
  FOR v_i IN 1 .. v_n LOOP
    v_out := array_append(v_out, CASE WHEN v_raw[v_i] IS NOT NULL AND (SELECT count(*) FROM unnest(v_raw) AS u(n) WHERE u.n = v_raw[v_i]) = 1 THEN v_raw[v_i] END);
  END LOOP;
  RETURN v_out;
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_live_rows(text, text[], text[]) FROM PUBLIC;

-- 給送簽與屋主用
-- registry.check_co_owner_consent_for_contract：送簽前檢查共有人的同意門檻，同意書涵蓋的列由已核對的紀錄決定。
-- 誰能呼叫：app_rw，在組織脈絡內。出面簽約的組織取自 app.org_id，不收組織參數，也不收涵蓋的列：呼叫者傳什麼都不能讓自己達標。
--   沒有 app.org_id、合約不存在、不是呼叫者組織的、不是租賃合約、沒有物件、物件不是呼叫者組織的：一律回 {"status":"not_applicable"}，
--   與 check_co_owner_consent 對不是所有權人的呼叫者的回應相同，所以不能用它探測別人的合約。
-- 回什麼：與 registry.check_co_owner_consent 相同的 jsonb（沒有計入任何同意書時逐位元相同）。計入的列由惰性對應決定（見 4.2）。
--   舊的 check_co_owner_consent 留給建立合約時算權利範圍（傳空陣列）。
-- 為什麼：同意書的列在 app_rw 讀不到的欄位裡，而且計入條件包含營運者的通過事件，只有定義者函式能算。
--   別的組織（包含同一個物件的其他共有人）呼叫時看不到這份合約，所以他們的回應不受這份同意書影響。
CREATE FUNCTION registry.check_co_owner_consent_for_contract(p_contract_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL OR p_contract_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org;
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;
  IF v_unit IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  RETURN registry.co_owner_consent_for_contract_basis(v_org, p_contract_id, v_unit) - '_counted';
END
$$;
REVOKE ALL ON FUNCTION registry.check_co_owner_consent_for_contract(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.check_co_owner_consent_for_contract(text) TO app_rw;

-- 營運者函式
-- 四個函式都 GRANT 給 app_rw（應用程式只有這個角色），但函式自己檢查呼叫者必須是平台營運者。
-- 組織成員、承租人、業者與沒有 app.operator_id 的脈絡呼叫一律被拒（42501），app_rw 不能偽造營運者身分：
-- app.operator_id 與 app.ticket_id 由 withTx 的 operator 脈絡設定（與 registry.decide_ownership_check 相同的信任模型）。
--
-- registry.co_owner_consent_review_item：審核台項目標頭。
-- 誰能呼叫：app_rw，而且 app.org_id 必須是平台組織、app.operator_id 是平台組織的成員（assert_operator）。
-- 回傳：項目 ID（等於同意書 ID）、狀態、結案原因、登錄方組織 ID 與名稱。營運者拿組織 ID 開 operator 脈絡讀同意書。
--   項目不存在或不是 co_owner_consent 回 NULL。不回合約、檔案與姓名。
CREATE FUNCTION registry.co_owner_consent_review_item(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_item registry.review_items;
BEGIN
  PERFORM registry.assert_operator();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'co_owner_consent';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'id', v_item.id, 'status', v_item.status, 'resolution', v_item.resolution,
    'consent_id', v_item.subject_id, 'created_at', v_item.created_at, 'resolved_at', v_item.resolved_at,
    'claimant_org_id', v_item.payload ->> 'claimant_org_id',
    'claimant_org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_item.payload ->> 'claimant_org_id'));
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_review_item(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.co_owner_consent_review_item(text) TO app_rw;

-- ============================================================================
-- 業者主辦的合約計入共有人的同意書（MIL-227 資料段二丙，民法第 820 條第 1 項，個資法第 8、9、19 條）。
--
-- 安全相關：它讓業者的函式進屋主組織的脈絡讀同意書，並讓同意書綁到申請。
--
-- 背景：共有的物件由業者主辦合約（委託管理、包租、代管的租賃）時，registry.practice_co_owner_consent_met 傳空陣列，
-- 不計入共有人的同意書。簽約的屋主持分不足第 820 條第 1 項的門檻時，送簽永遠被擋，沒有出口。
-- 只改那一行不夠。三個缺口：
--   1. 同意書只能綁合約，業者主辦的合約屬於業者組織，屋主組織寫不出指向它的列。
--   2. 同意書留在屋主組織（RLS org_isolation），業者的脈絡讀不到，而且會靜默回空陣列。
--   3. 營運者的核對、撤下、讀原檔、失效都以合約為前提。
--
-- 內容：
--   1. 同一張表加一種綁定：org.co_owner_consents 加 request_id 與 rental_unit_id，contract_id 改可為空，CHECK 限定恰好一種綁定。
--      產生欄位 subject_id（合約 ID，或「申請 ID:租賃單位 ID」）取代 contract_id 當序號鏈的鍵。
--      事件表 registry.co_owner_consent_resolutions 同樣放寬，失效表 registry.co_owner_consent_endings 同樣放寬（沒有序號鏈，不需要 subject_id）。
--   2. 規則只有一份。計入、核對、期間、撤回的規則，合約版本與申請版本共用內部函式：
--      registry.co_owner_counted_rows_for_subject（計入的列）、registry.co_owner_consent_for_subject_basis（門檻）、
--      org.register_co_owner_consent_core（上傳的檢查與寫入）。合約版本只是薄的包裝。第 820 條的算法不改。
--   3. 屋主端的申請版本：org.register_request_co_owner_consent、org.list_request_co_owner_consents、registry.request_co_owner_consent_summary。
--      撤下與讀原檔沿用 org.withdraw_co_owner_consent、org.read_co_owner_consent_file（以同意書 ID 為鍵，不依合約）。
--   4. 營運者的 recheck、preview、decide、end 依同意書列的綁定分支。審核項目的種類不變，payload 多 request_id 與 rental_unit_id。
--   5. registry.practice_co_owner_consent_met：沒達標時進屋主組織的脈絡算計入的列，再還原，只回布林。
--      STABLE 改 VOLATILE（它呼叫 set_config）。
--
-- 信任模型：
--   1. 計入門檻只認 registry 事件表裡營運者寫的通過事件。app_rw 對事件表沒有任何權限。
--   2. 營運者核對時自己重驗：request_id 與 rental_unit_id 一律不信任，由 co_owner_request_state 重新判斷申請現在是不是屋主組織的、
--      含這個單位、已接受而且合約尚未送出。app_rw 能直接 INSERT org.co_owner_consents，直接 INSERT 的列沒有審核項目，不能被核對。
--   3. 所有權部換新後不重寫事件，每次計入時重新對應。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 同意書仍然只屬於屋主組織（RLS 不放寬）。不新增任何讓業者讀 org.co_owner_consents 的政策，不複製衍生資料到別的表。
--      request_id、rental_unit_id、subject_id 不加進 app_rw 能 SELECT 的欄位。事件表與失效表仍然沒有 app_rw 的任何權限。
--   2. 業者只得到布林：registry.practice_co_owner_consent_met 的回傳型別仍是 boolean。業者讀不到共有人的姓名、持分、人數、差距、
--      檔名與狀態，也讀不到屋主有沒有上傳。送簽被擋的固定句不變。
--   3. 脈絡切換只發生在 practice_co_owner_consent_met 內，只進申請決定的屋主組織（不由呼叫者傳入），只包住「讀計入的列」那一個呼叫，
--      結束時還原。切換之後沒有 EXCEPTION 區塊：中途丟錯時整個交易（或呼叫端的子交易）回復，set_config(…, true) 隨之回復。
--   4. 別人的申請、不存在的申請、別的屋主組織、別的業者與承租人呼叫屋主端函式，回應逐位元相同（not_found 或零列）。
--   5. 稽核事件的 payload 只放 ID、種類、原因碼與數量。

-- 內部函式：綁定的共用小工具
-- 稽核與審核項目的綁定欄位：合約只放 contract_id，申請只放 request_id 與 rental_unit_id。只有 ID。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。純函式，不讀任何表。
CREATE FUNCTION registry.co_owner_consent_ref(p_contract_id text, p_request_id text, p_rental_unit_id text) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_contract_id IS NOT NULL
              THEN jsonb_build_object('contract_id', p_contract_id)
              ELSE jsonb_build_object('request_id', p_request_id, 'rental_unit_id', p_rental_unit_id)
         END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_ref(text, text, text) FROM PUBLIC;

-- 申請現在能不能收同意書（申請版本的「合約是草稿」）。
-- 回 text：not_found（申請不存在、不是 p_org 的、不含這個租賃單位，三者相同）、not_open（申請不是已接受，或合約已送出）、open。
-- 已接受以讀取當下為準（registry.mandate_request_status_at）：接受後 30 天沒送出合約會失效，失效、結束、已完成都是 not_open。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。只讀，不取鎖。
-- 物件上有沒有已核對的節點不在這裡判斷：上傳函式回 not_owner，重驗由 co_owner_consent_basis 回 not_owner。
CREATE FUNCTION registry.co_owner_request_state(p_org text, p_request_id text, p_unit_id text) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_r registry.mandate_requests;
BEGIN
  IF p_org IS NULL OR p_request_id IS NULL OR p_unit_id IS NULL THEN
    RETURN 'not_found';
  END IF;
  SELECT r.* INTO v_r FROM registry.mandate_requests r WHERE r.id = p_request_id AND r.owner_org_id = p_org;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM registry.mandate_request_units u WHERE u.request_id = v_r.id AND u.rental_unit_id = p_unit_id) THEN
    RETURN 'not_found';
  END IF;
  IF v_r.contract_sent_at IS NOT NULL
     OR registry.mandate_request_status_at(v_r.status, v_r.link_expires_at, v_r.submitted_at, v_r.accepted_at, v_r.contract_sent_at, control.clock_now()) <> 'accepted' THEN
    RETURN 'not_open';
  END IF;
  RETURN 'open';
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_request_state(text, text, text) FROM PUBLIC;

-- 內部函式：計入的列與門檻，以 subject_id 為鍵
-- co_owner_counted_rows_for_subject：co_owner_counted_rows 的本體，鍵從 contract_id 改成 subject_id。
-- 取該目標序號最大、營運者寫的通過事件的那一份同意書。計入必須同時成立（合約與申請共用這一份）：
--   1. 沒有失效事件。2. 期間（臺北時間今天）。3. 核對結果。4. 每一筆涵蓋的列用惰性對應找到現在的列。
-- 序號最大的通過事件失效時，不退回去用較舊的那一份。
-- 誰能呼叫：只有其他定義者函式。讀 org.co_owner_consents 受 RLS 約束，p_org 必須等於 app.org_id，否則讀不到，回空陣列。
--   業者的 practice_co_owner_consent_met 因此先切換 app.org_id（見 6）。
CREATE FUNCTION registry.co_owner_counted_rows_for_subject(p_org text, p_subject_id text, p_survivor text, p_signer_row integer) RETURNS integer[]
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_c     org.co_owner_consents;
  v_e     registry.co_owner_consent_resolutions;
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_live  integer[];
BEGIN
  SELECT c.* INTO v_c
    FROM org.co_owner_consents c
    JOIN registry.co_owner_consent_resolutions r ON r.org_id = c.org_id AND r.consent_id = c.id
   WHERE c.org_id = p_org AND c.subject_id = p_subject_id AND r.outcome = 'verified' AND r.resolver_kind = 'operator'
   ORDER BY c.seq DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN ARRAY[]::integer[];
  END IF;
  SELECT r.* INTO v_e FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_c.org_id AND r.consent_id = v_c.id;
  IF EXISTS (SELECT 1 FROM registry.co_owner_consent_endings n WHERE n.org_id = v_c.org_id AND n.consent_id = v_c.id) THEN
    RETURN ARRAY[]::integer[];
  END IF;
  IF (v_e.period_start IS NOT NULL AND v_e.period_start > v_today) OR (v_e.period_end IS NOT NULL AND v_e.period_end < v_today) THEN
    RETURN ARRAY[]::integer[];
  END IF;
  IF v_c.kind = 'consent_letter' THEN
    IF NOT (v_e.check_template IS TRUE AND v_e.check_sign_lease IS TRUE AND v_e.check_sign_pii IS TRUE AND v_e.check_no_id_number IS TRUE) THEN
      RETURN ARRAY[]::integer[];
    END IF;
  ELSIF v_c.kind = 'management_agreement' THEN
    IF NOT (v_e.grants_lease IS TRUE AND v_e.check_no_id_number IS TRUE) THEN
      RETURN ARRAY[]::integer[];
    END IF;
  ELSE
    RETURN ARRAY[]::integer[];
  END IF;
  v_live := registry.co_owner_consent_live_rows(p_survivor, v_c.covered_holders, v_c.covered_seqs);
  RETURN coalesce(
    (SELECT array_agg(DISTINCT u.n ORDER BY u.n) FROM unnest(v_live) AS u(n) WHERE u.n IS NOT NULL AND u.n IS DISTINCT FROM p_signer_row),
    ARRAY[]::integer[]);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_counted_rows_for_subject(text, text, text, integer) FROM PUBLIC;

-- 這份合約現在計入門檻的列號（不含簽約人自己那一列，由小到大，沒有重複）。沒有計入的回空陣列。
-- 取該合約序號最大的「營運者寫的通過事件」那一份同意書（兩份同意書只有最新一份計入）。計入必須同時成立：
--   1. 沒有失效事件（co_owner_consent_endings）。
--   2. 期間：開始日不晚於今天、結束日不早於今天（臺北時間）。沒寫的那一邊不檢查。
--   3. 核對結果：consent_letter 的四項核對都是 true。management_agreement 的 grants_lease 與 check_no_id_number 都是 true（L5：明文授權簽約人出租）。
--   4. 每一筆涵蓋的列用惰性對應找到現在的列，對不上的不計入。
-- 序號最大的通過事件失效時，不退回去用較舊的那一份：舊的已被取代。
-- 誰能呼叫：只有其他定義者函式。讀 org.co_owner_consents 受 RLS 約束，p_org 必須等於 app.org_id，否則讀不到，回空陣列。
-- co_owner_counted_rows：合約版本。合約同意書的 subject_id 就是合約 ID。
CREATE FUNCTION registry.co_owner_counted_rows(p_org text, p_contract_id text, p_survivor text, p_signer_row integer) RETURNS integer[]
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN registry.co_owner_counted_rows_for_subject(p_org, p_contract_id, p_survivor, p_signer_row);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_counted_rows(text, text, text, integer) FROM PUBLIC;

-- co_owner_consent_for_subject_basis：co_owner_consent_for_contract_basis 的本體。
-- p_org 是出面簽約的組織（屋主），p_subject_id 是合約 ID 或「申請 ID:租賃單位 ID」。回 jsonb：同 co_owner_consent_basis，
-- evaluated 時多 _counted。誰能呼叫：只有其他定義者函式。
CREATE FUNCTION registry.co_owner_consent_for_subject_basis(p_org text, p_subject_id text, p_unit_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_basis   jsonb;
  v_anchor  text;
  v_counted integer[];
BEGIN
  v_basis := registry.co_owner_consent_basis(p_org, p_unit_id, ARRAY[]::integer[]);
  IF v_basis ->> 'status' <> 'evaluated' THEN
    RETURN v_basis;
  END IF;
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = p_unit_id;
  v_counted := registry.co_owner_counted_rows_for_subject(p_org, p_subject_id, registry.anchor_survivor(v_anchor), (v_basis ->> 'signer_row_no')::integer);
  IF cardinality(v_counted) > 0 THEN
    v_basis := registry.co_owner_consent_basis(p_org, p_unit_id, v_counted);
  END IF;
  RETURN v_basis || jsonb_build_object('_counted', cardinality(v_counted));
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_for_subject_basis(text, text, text) FROM PUBLIC;

-- 以合約算門檻。回 jsonb：與 registry.co_owner_consent_basis 相同，evaluated 時多 _counted（計入的人數，不含簽約人）。
-- 出面簽約的組織是 p_org（呼叫者自己），租賃單位由呼叫端傳入。簽約人的列用 basis 的 signer_row_no。
-- 誰能呼叫：只有其他定義者函式。
CREATE FUNCTION registry.co_owner_consent_for_contract_basis(p_org text, p_contract_id text, p_unit_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN registry.co_owner_consent_for_subject_basis(p_org, p_contract_id, p_unit_id);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_for_contract_basis(text, text, text) FROM PUBLIC;

-- co_owner_consent_summary_of：屋主端合計的形狀。合約版本與申請版本共用。
-- 只回人數與分數，不回姓名與列號。誰能呼叫：只有其他定義者函式。純函式。
CREATE FUNCTION registry.co_owner_consent_summary_of(p_basis jsonb) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_basis ->> 'status' <> 'evaluated'
              THEN jsonb_build_object('status', p_basis ->> 'status')
              ELSE jsonb_build_object(
                     'status', 'evaluated',
                     'verified_count', (p_basis ->> '_counted')::integer,
                     'agreed_count', (p_basis ->> 'agreed_count')::integer,
                     'total', (p_basis ->> 'total')::integer,
                     'required_count', (p_basis ->> 'required_count')::integer,
                     'agreed_share', p_basis -> 'agreed_share',
                     'met', (p_basis ->> 'met')::boolean,
                     'share_over_half', (p_basis ->> 'share_over_half')::boolean,
                     'share_over_two_thirds', (p_basis ->> 'share_over_two_thirds')::boolean)
         END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_summary_of(jsonb) FROM PUBLIC;

-- registry.co_owner_consent_summary：屋主看到目前同意的人數與應有部分合計。
-- 誰能呼叫：app_rw。呼叫者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回什麼：status（not_applicable、no_roster、signer_not_on_roster、evaluated）。evaluated 時另回：
--   verified_count 已核對而且計入的共有人數（不含簽約人自己）、agreed_count 同意的人數（含簽約人）、total 所有權部的列數、
--   required_count 人數門檻、agreed_share 同意的應有部分合計 {num, den}、met 是否達標、share_over_half、share_over_two_thirds。
--   不回遮罩姓名、列號、候選的列與任何組織、節點、所有權部的 ID。其他共有人在不在平台上，回應逐位元相同。
-- 為什麼：屋主需要知道「已核對 N 位，合計應有部分 X，門檻 Y」。差距與候選名單（含遮罩姓名）由既有的送簽檢查提供，這裡不重複。
-- registry.co_owner_consent_summary：合約版本。
CREATE FUNCTION registry.co_owner_consent_summary(p_contract_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_op       text := nullif(current_setting('app.operator_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.co_owner_consent_summary 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'registry.co_owner_consent_summary 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_contract_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org;
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;
  IF v_unit IS NULL THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  RETURN registry.co_owner_consent_summary_of(registry.co_owner_consent_for_contract_basis(v_org, p_contract_id, v_unit));
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_summary(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.co_owner_consent_summary(text) TO app_rw;

-- registry.request_co_owner_consent_summary：申請版本。屋主端看到目前同意的人數與應有部分合計。
-- 誰能呼叫：app_rw。呼叫者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回什麼：同 co_owner_consent_summary。申請不存在、不是呼叫者組織的、不含這個單位時，回 {"status":"not_applicable"}，三者逐位元相同。
--   申請已不是已接受時仍然回合計（只讀）。不回遮罩姓名、列號、候選的列與任何組織、節點、所有權部的 ID。
CREATE FUNCTION registry.request_co_owner_consent_summary(p_request_id text, p_unit_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_op    text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.request_co_owner_consent_summary 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'registry.request_co_owner_consent_summary 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  IF registry.co_owner_request_state(v_org, p_request_id, p_unit_id) = 'not_found' THEN
    RETURN jsonb_build_object('status', 'not_applicable');
  END IF;
  RETURN registry.co_owner_consent_summary_of(registry.co_owner_consent_for_subject_basis(v_org, p_request_id || ':' || p_unit_id, p_unit_id));
END
$$;
REVOKE ALL ON FUNCTION registry.request_co_owner_consent_summary(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_co_owner_consent_summary(text, text) TO app_rw;

-- 核對時的重驗。輸入：目標組織與同意書 ID（org.co_owner_consents 受 RLS 約束，p_org 必須等於 app.org_id）。
-- 回 jsonb：problem 是 NULL（可以通過）或下列之一，優先順序依序：
--   not_found            同意書不存在、不是這個組織的，或合約不是租賃合約或沒有物件。
--   contract_not_draft   合約已送簽。同意書只在草稿階段核對通過。
--   not_owner            這個組織在物件上沒有已核對的所有權節點，或物件還沒成立。
--   no_roster            物件沒有所有權部。
--   signer_not_on_roster 最新的所有權部沒有這個組織活的對應。
--   rows_unmapped        涵蓋的列有對不上的（所有權部已換新、同名同次序多列，或兩筆對到同一列）。
--   signer_row           涵蓋的列包含簽約人自己那一列。
-- 另回 signer_row、rows（每一筆涵蓋的列現在的列號，與同意書記下的順序相同，對不上是 null）、contract_id、kind、seq、address。
-- 不信任同意書列的任何欄位當作結論：遮罩姓名與登記次序只當作對應的鑰匙，結論由現在的所有權部決定。
-- 誰能呼叫：只有其他定義者函式。
-- 營運者的重驗與預覽：依同意書列的綁定分支
-- co_owner_consent_recheck。合約目標：見上。
--   申請目標：申請必須現在是 p_org 的、含這個單位、已接受而且合約尚未送出（co_owner_request_state），否則 problem 是 request_not_open。
--   兩種目標之後走同一段：co_owner_consent_basis、惰性對應、簽約人那一列。
-- problem 是 NULL（可以通過）或下列之一，優先順序依序：
--   not_found、contract_not_draft（合約）、request_not_open（申請）、not_owner、no_roster、signer_not_on_roster、rows_unmapped、signer_row。
-- 另回 unit_id、signer_row、rows、contract_id、request_id、rental_unit_id、kind、seq、address。
--   address：合約是物件地址，申請是租賃單位的存續錨點的地址（營運者核對「房屋門牌」用）。
-- 不信任同意書列的任何欄位當作結論：request_id 與 rental_unit_id 只當作鑰匙，申請是不是現在有效由 co_owner_request_state 判斷。
CREATE FUNCTION registry.co_owner_consent_recheck(p_org text, p_consent_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_c        org.co_owner_consents;
  v_contract org.contracts;
  v_unit     text;
  v_anchor   text;
  v_address  text;
  v_basis    jsonb;
  v_signer   integer;
  v_live     integer[];
  v_ref      jsonb;
  v_closed   text;
  v_state    text;
BEGIN
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = p_org;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('problem', 'not_found');
  END IF;
  IF v_c.contract_id IS NOT NULL THEN
    SELECT k.* INTO v_contract FROM org.contracts k WHERE k.id = v_c.contract_id AND k.org_id = p_org;
    IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
      RETURN jsonb_build_object('problem', 'not_found');
    END IF;
    SELECT p.rental_unit_id, p.address INTO v_unit, v_address FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = p_org;
    IF v_contract.status <> 'draft' THEN
      v_closed := 'contract_not_draft';
    END IF;
  ELSE
    v_unit := v_c.rental_unit_id;
    v_state := registry.co_owner_request_state(p_org, v_c.request_id, v_unit);
    IF v_state = 'not_found' THEN
      RETURN jsonb_build_object('problem', 'not_found');
    END IF;
    SELECT a.address INTO v_address
      FROM registry.rental_units u JOIN registry.anchors a ON a.id = registry.anchor_survivor(u.anchor_id)
     WHERE u.id = v_unit;
    IF v_state <> 'open' THEN
      v_closed := 'request_not_open';
    END IF;
  END IF;
  v_ref := jsonb_build_object('contract_id', v_c.contract_id, 'request_id', v_c.request_id, 'rental_unit_id', v_c.rental_unit_id,
                              'kind', v_c.kind, 'seq', v_c.seq, 'address', v_address, 'unit_id', v_unit);
  IF v_closed IS NOT NULL THEN
    RETURN v_ref || jsonb_build_object('problem', v_closed);
  END IF;
  v_basis := registry.co_owner_consent_basis(p_org, v_unit, ARRAY[]::integer[]);
  IF v_basis ->> 'status' <> 'evaluated' THEN
    RETURN v_ref || jsonb_build_object('problem', CASE v_basis ->> 'status' WHEN 'not_applicable' THEN 'not_owner' ELSE v_basis ->> 'status' END);
  END IF;
  v_signer := (v_basis ->> 'signer_row_no')::integer;
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = v_unit;
  v_live := registry.co_owner_consent_live_rows(registry.anchor_survivor(v_anchor), v_c.covered_holders, v_c.covered_seqs);
  RETURN v_ref || jsonb_build_object(
    'problem', CASE
                 WHEN EXISTS (SELECT 1 FROM unnest(v_live) AS u(n) WHERE u.n IS NULL) THEN 'rows_unmapped'
                 WHEN v_signer = ANY (v_live) THEN 'signer_row'
               END,
    'signer_row', v_signer, 'rows', to_jsonb(v_live));
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_recheck(text, text) FROM PUBLIC;

-- registry.preview_co_owner_consent：核對表單用的預覽。唯讀。
-- 誰能呼叫：app_rw，在目標組織的 operator 脈絡內（app.operator_id 是平台組織的成員，app.org_id 是登錄方組織）。其他被拒（42501）。
-- 回傳 jsonb：status（ok 或 not_found）。ok 時另回：
--   consent_id、contract_id、kind、seq、uploaded_at、resolution（NULL 是待核對，否則是事件的 outcome）、ended（是否已失效）、
--   problem（recheck 的結果，NULL 代表現在可以通過）、address（物件地址，核對「房屋門牌」用）、
--   entries（每一筆涵蓋的列：recorded_row_no 上傳當時的列號、current_row_no 現在的列號或 null、holder_masked、registration_seq、
--     share_num、share_den，share 取現在的所有權部，對不上是 null）。
-- 不回檔案 key 與 SHA-256。遮罩姓名是營運者本來就看得到的名單，核對時用來對照文件的簽名。
-- 不寫稽核事件（沒有讀原檔）。withTx 的 operator 脈絡已寫 operator.access。
-- registry.preview_co_owner_consent：
--   1. 所有權部的來源從 recheck 回的 unit_id 取（合約與申請共用），不再自己走合約與物件。
--   2. 回傳多 request_id 與 rental_unit_id（申請目標有值，合約目標是 null），contract_id 在申請目標是 null。
CREATE FUNCTION registry.preview_co_owner_consent(p_consent_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_c       org.co_owner_consents;
  v_re      jsonb;
  v_live    jsonb;
  v_roster  text;
  v_entries jsonb;
BEGIN
  PERFORM registry.assert_platform_operator();
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.preview_co_owner_consent 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_re := registry.co_owner_consent_recheck(v_org, v_c.id);
  IF v_re ->> 'problem' = 'not_found' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_live := v_re -> 'rows';
  IF v_live IS NULL THEN
    -- 已送簽、申請已不是已接受、不是所有權人等：沒有現在的列號，entries 只回上傳當時的資料
    v_live := (SELECT jsonb_agg('null'::jsonb) FROM generate_series(1, cardinality(v_c.covered_row_nos)));
  END IF;
  SELECT r.id INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = registry.anchor_survivor((SELECT u.anchor_id FROM registry.rental_units u WHERE u.id = v_re ->> 'unit_id'))
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'recorded_row_no', v_c.covered_row_nos[g.i],
           'current_row_no', v_live -> (g.i - 1),
           'holder_masked', v_c.covered_holders[g.i],
           'registration_seq', v_c.covered_seqs[g.i],
           'share_num', w.share_num,
           'share_den', w.share_den) ORDER BY g.i), '[]'::jsonb)
    INTO v_entries
    FROM generate_series(1, cardinality(v_c.covered_row_nos)) AS g(i)
    LEFT JOIN registry.ownership_roster_rows w
           ON w.roster_id = v_roster AND jsonb_typeof(v_live -> (g.i - 1)) = 'number' AND w.row_no = (v_live ->> (g.i - 1))::integer;
  RETURN jsonb_build_object(
    'status', 'ok',
    'consent_id', v_c.id, 'contract_id', v_c.contract_id, 'request_id', v_c.request_id, 'rental_unit_id', v_c.rental_unit_id,
    'kind', v_c.kind, 'seq', v_c.seq, 'uploaded_at', v_c.uploaded_at,
    'resolution', (SELECT r.outcome FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_c.id),
    'ended', EXISTS (SELECT 1 FROM registry.co_owner_consent_endings n WHERE n.org_id = v_org AND n.consent_id = v_c.id),
    'problem', v_re -> 'problem',
    'address', v_re -> 'address',
    'entries', v_entries);
END
$$;
REVOKE ALL ON FUNCTION registry.preview_co_owner_consent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_co_owner_consent(text) TO app_rw;

-- registry.decide_co_owner_consent：核對通過或退回。
-- 誰能呼叫：app_rw，在目標組織的 operator 脈絡內。非營運者被拒（42501）。判定人取自交易脈絡，沒有參數可以傳入。
-- 參數：p_verdict 是 verify 或 reject。
--   reject：p_reject_reason 必須是固定選項（見 registry.co_owner_consent_resolutions 的說明），其他參數必須是 NULL。不收自由文字。
--   verify：p_reject_reason 必須是 NULL。其他參數是核對結果：
--     p_is_template 是平台範本、p_sign_lease 同意出租處有簽名、p_sign_pii 同意平台處理個資處有簽名、p_no_id_number 不含身分證字號與影本、
--     p_grants_lease 管理約定明文授權簽約人出租這個租賃單位、p_template_version 範本版本、p_period_start 與 p_period_end 文件寫的期間、
--     p_scope_note 文件寫了更長的範圍或期間時的記錄。
--   consent_letter 通過的條件：四項核對（p_is_template、p_sign_lease、p_sign_pii、p_no_id_number）都是 true，而且有範本版本。
--     p_grants_lease 不看，一律記 true（同意書本身就是同意出租）。
--   management_agreement 通過的條件：p_grants_lease 與 p_no_id_number 都是 true。管理約定不是平台範本，其他三項記下營運者填的值。
-- 通過時函式自己重驗（registry.co_owner_consent_recheck）：合約是草稿、簽約的組織是已核對的所有權人、涵蓋的每一列都對得到最新所有權部、
--   不含簽約人自己那一列。重驗不過回 outcome（見下）而不寫事件，營運者改用退回。
-- 回傳 (outcome, detail)：
--   verified、rejected  成功。同交易寫事件、項目結案（match 與 mismatch）與稽核事件（co_owner_consent.verify、co_owner_consent.reject）。
--   not_found           項目或同意書不存在、不是這個組織的、沒有項目（直接 INSERT 的同意書沒有項目，不能核對）。
--   already_resolved    已有事件（已撤下、通過或退回）。同時操作的另一方先成功時也是這個結果。
--   checks_failed       通過的條件沒滿足。detail 是第一個不滿足的項目：template_version、not_template、sign_lease、sign_pii、id_number、no_lease_grant、period、note。
--   contract_not_draft、not_owner、no_roster、signer_not_on_roster、rows_unmapped、signer_row  重驗的結果，同 co_owner_consent_recheck。
-- 為什麼：計入門檻只認營運者寫的通過事件。通過前重驗，是因為 app_rw 能直接 INSERT org.co_owner_consents，列裡的欄位不可信。
--   稽核 payload 只放合約 ID、種類、原因碼與列數，不放範圍備註、版本以外的核對文字、姓名與檔名。
-- 營運者的判定與失效、屋主的撤下與讀原檔
-- 判定與失效的共同規則：
--   1. 寫事件時帶綁定欄位，表的 CHECK 限定恰好一種綁定。
--   2. 稽核 payload 的綁定欄位經 registry.co_owner_consent_ref：合約只放 contract_id，申請只放 request_id 與 rental_unit_id。
--   3. end 依綁定取合約或申請的狀態。
--
-- registry.decide_co_owner_consent：核對通過或退回。重驗由 co_owner_consent_recheck 負責，
--   多一個重驗問題碼 request_not_open（申請不是已接受，或合約已送出）。
CREATE FUNCTION registry.decide_co_owner_consent(
  p_consent_id      text,
  p_verdict         text,
  p_reject_reason   text,
  p_is_template     boolean,
  p_sign_lease      boolean,
  p_sign_pii        boolean,
  p_no_id_number    boolean,
  p_grants_lease    boolean,
  p_template_version text,
  p_period_start    date,
  p_period_end      date,
  p_scope_note      text
)
RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op     text := registry.assert_platform_operator();
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_item   registry.review_items;
  v_c      org.co_owner_consents;
  v_re     jsonb;
  v_note   text := nullif(btrim(coalesce(p_scope_note, '')), '');
  v_grants boolean;
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.is_platform) THEN
    RAISE EXCEPTION 'registry.decide_co_owner_consent 必須在登錄方組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_consent_id IS NULL OR p_verdict IS NULL OR p_verdict NOT IN ('verify', 'reject') THEN
    RAISE EXCEPTION '判定必須是 verify 或 reject，並帶同意書 ID' USING ERRCODE = '22023';
  END IF;
  IF p_verdict = 'reject' THEN
    IF p_reject_reason IS NULL OR p_reject_reason NOT IN (
         'not_platform_template', 'missing_lease_signature', 'missing_pii_signature', 'contains_id_number_or_copy',
         'address_mismatch', 'covered_rows_mismatch', 'unreadable', 'management_no_lease_grant') THEN
      RAISE EXCEPTION '退回必須帶固定的原因碼' USING ERRCODE = '22023';
    END IF;
    IF p_is_template IS NOT NULL OR p_sign_lease IS NOT NULL OR p_sign_pii IS NOT NULL OR p_no_id_number IS NOT NULL OR p_grants_lease IS NOT NULL
       OR p_template_version IS NOT NULL OR p_period_start IS NOT NULL OR p_period_end IS NOT NULL OR p_scope_note IS NOT NULL THEN
      RAISE EXCEPTION '退回不收核對結果、期間與範圍備註' USING ERRCODE = '22023';
    END IF;
  ELSIF p_reject_reason IS NOT NULL THEN
    RAISE EXCEPTION '通過不帶退回原因' USING ERRCODE = '22023';
  END IF;

  -- 先鎖項目列。撤下、失效與另一位營運者的判定都先鎖它，所以同一份同意書只有一個動作成功
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_consent_id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.status <> 'open' OR EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_c.id) THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
    RETURN;
  END IF;

  IF p_verdict = 'reject' THEN
    BEGIN
      INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by, reject_reason)
      VALUES (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, v_c.seq, 'rejected', 'operator', v_op, p_reject_reason);
    EXCEPTION WHEN unique_violation THEN
      RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
      RETURN;
    END;
    UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'mismatch' WHERE r.id = v_item.id;
    PERFORM audit.append('co_owner_consent.reject', 'co_owner_consent', v_c.id,
                         registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                         || jsonb_build_object('kind', v_c.kind, 'reason_code', p_reject_reason));
    RETURN QUERY SELECT 'rejected'::text, NULL::text;
    RETURN;
  END IF;

  -- 通過：先檢查營運者填的核對結果
  v_grants := CASE v_c.kind WHEN 'consent_letter' THEN true ELSE p_grants_lease END;
  IF v_c.kind = 'consent_letter' THEN
    IF p_template_version IS NULL OR p_template_version !~ '^[A-Za-z0-9._-]{1,32}$' THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'template_version'::text; RETURN;
    ELSIF p_is_template IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'not_template'::text; RETURN;
    ELSIF p_sign_lease IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'sign_lease'::text; RETURN;
    ELSIF p_sign_pii IS DISTINCT FROM true THEN
      RETURN QUERY SELECT 'checks_failed'::text, 'sign_pii'::text; RETURN;
    END IF;
  ELSIF p_grants_lease IS DISTINCT FROM true THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'no_lease_grant'::text; RETURN;
  ELSIF p_template_version IS NOT NULL AND p_template_version !~ '^[A-Za-z0-9._-]{1,32}$' THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'template_version'::text; RETURN;
  END IF;
  IF p_no_id_number IS DISTINCT FROM true THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'id_number'::text; RETURN;
  END IF;
  IF (p_period_start IS NOT NULL AND p_period_start < DATE '2000-01-01') OR (p_period_end IS NOT NULL AND p_period_end > DATE '2100-12-31')
     OR (p_period_start IS NOT NULL AND p_period_end IS NOT NULL AND p_period_start > p_period_end) THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'period'::text; RETURN;
  END IF;
  IF p_scope_note IS NOT NULL AND (v_note IS NULL OR length(p_scope_note) > 200 OR p_scope_note ~ '[A-Za-z][12][0-9]{8}') THEN
    RETURN QUERY SELECT 'checks_failed'::text, 'note'::text; RETURN;
  END IF;

  -- 自己重驗，不信任同意書列的欄位
  v_re := registry.co_owner_consent_recheck(v_org, v_c.id);
  IF v_re ->> 'problem' IS NOT NULL THEN
    RETURN QUERY SELECT CASE WHEN v_re ->> 'problem' = 'not_found' THEN 'not_found' ELSE v_re ->> 'problem' END, NULL::text;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO registry.co_owner_consent_resolutions
      (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by,
       template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease, period_start, period_end, scope_note)
    VALUES
      (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, v_c.seq, 'verified', 'operator', v_op,
       p_template_version, p_is_template, p_sign_lease, p_sign_pii, p_no_id_number, v_grants, p_period_start, p_period_end, v_note);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
    RETURN;
  END;
  UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'match' WHERE r.id = v_item.id;
  PERFORM audit.append('co_owner_consent.verify', 'co_owner_consent', v_c.id,
                       registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                       || jsonb_build_object('kind', v_c.kind, 'covered_count', cardinality(v_c.covered_row_nos), 'template_version', p_template_version));
  RETURN QUERY SELECT 'verified'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_co_owner_consent(text, text, text, boolean, boolean, boolean, boolean, boolean, text, date, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_co_owner_consent(text, text, text, boolean, boolean, boolean, boolean, boolean, text, date, date, text) TO app_rw;

-- registry.end_co_owner_consent：營運者記錄共有人撤回同意（通過之後失效）。
-- 誰能呼叫：app_rw，在目標組織的 operator 脈絡內。非營運者被拒（42501）。
-- 參數：p_reason 是 lease_consent_withdrawn（撤回出租同意）或 pii_consent_withdrawn（撤回個資處理的同意），p_requested_on 是當事人通知平台的日期。
-- 回傳 (outcome, after_signing)：
--   ended           成功。同交易寫失效事件與稽核事件（co_owner_consent.end）。after_signing 是合約已簽約（completed）。
--   not_found       同意書不存在、不是這個組織的。
--   not_verified    同意書沒有通過事件（待核對、已撤下或已退回）。
--   already_ended   已失效。同時操作的另一方先成功時也是這個結果。
-- 效果：失效之後這份同意書不再計入門檻，而且序號較舊的同意書也不補上（4.2）。已簽的合約不受影響，只留紀錄（調研第七節「弟弟請求」第 7 點）。
--   簽約前撤回的效果（同意失效）與簽約後只記錄的區別，由 after_signing 讓呼叫端與畫面顯示。
-- 為什麼：撤回的當事人是其他共有人，不是屋主，所以由營運者依當事人通知記錄。payload 只放 ID、原因碼與合約狀態。
-- registry.end_co_owner_consent：營運者記錄共有人撤回同意。
--   合約目標：contract_status 記合約的狀態，after_signing 是合約已簽約（completed）。
--   申請目標：contract_status 記 request_<申請的資料庫狀態>，after_signing 是申請已完成（合約已送出）。
--   申請不是 p_org 的（含不存在）回 not_found。失效之後不再計入門檻，不論申請現在是什麼狀態。
CREATE FUNCTION registry.end_co_owner_consent(p_consent_id text, p_reason text, p_requested_on date)
RETURNS TABLE (outcome text, after_signing boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op       text := registry.assert_platform_operator();
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_c        org.co_owner_consents;
  v_contract org.contracts;
  v_request  registry.mandate_requests;
  v_status   text;
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.is_platform) THEN
    RAISE EXCEPTION 'registry.end_co_owner_consent 必須在登錄方組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_consent_id IS NULL OR p_reason IS NULL OR p_reason NOT IN ('lease_consent_withdrawn', 'pii_consent_withdrawn') THEN
    RAISE EXCEPTION '失效必須帶同意書 ID 與固定的原因碼' USING ERRCODE = '22023';
  END IF;
  IF p_requested_on IS NULL OR p_requested_on < DATE '2000-01-01' OR p_requested_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '請求日期必須是今天（臺北時間）或更早' USING ERRCODE = '22023';
  END IF;

  -- 先鎖項目列，順序同 decide 與撤下。沒有項目的同意書不可能有通過事件，所以不會走到這裡之後
  PERFORM 1 FROM registry.review_items r WHERE r.id = p_consent_id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org FOR UPDATE;
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.co_owner_consent_resolutions r
     WHERE r.org_id = v_org AND r.consent_id = v_c.id AND r.outcome = 'verified' AND r.resolver_kind = 'operator'
  ) THEN
    RETURN QUERY SELECT 'not_verified'::text, NULL::boolean;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.co_owner_consent_endings n WHERE n.org_id = v_org AND n.consent_id = v_c.id) THEN
    RETURN QUERY SELECT 'already_ended'::text, NULL::boolean;
    RETURN;
  END IF;
  IF v_c.contract_id IS NOT NULL THEN
    SELECT k.* INTO v_contract FROM org.contracts k WHERE k.id = v_c.contract_id AND k.org_id = v_org;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
      RETURN;
    END IF;
    v_status := v_contract.status;
  ELSE
    SELECT r.* INTO v_request FROM registry.mandate_requests r WHERE r.id = v_c.request_id AND r.owner_org_id = v_org;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
      RETURN;
    END IF;
    v_status := 'request_' || v_request.status;
  END IF;

  BEGIN
    INSERT INTO registry.co_owner_consent_endings (org_id, consent_id, contract_id, request_id, rental_unit_id, reason_code, requested_on, contract_status, ended_by)
    VALUES (v_org, v_c.id, v_c.contract_id, v_c.request_id, v_c.rental_unit_id, p_reason, p_requested_on, v_status, v_op);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_ended'::text, NULL::boolean;
    RETURN;
  END;
  PERFORM audit.append('co_owner_consent.end', 'co_owner_consent', v_c.id,
                       registry.co_owner_consent_ref(v_c.contract_id, v_c.request_id, v_c.rental_unit_id)
                       || jsonb_build_object('reason_code', p_reason, 'contract_status', v_status));
  RETURN QUERY SELECT 'ended'::text, v_status IN ('completed', 'request_completed');
END
$$;
REVOKE ALL ON FUNCTION registry.end_co_owner_consent(text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.end_co_owner_consent(text, text, date) TO app_rw;

-- org.withdraw_co_owner_consent：撤下待核對的同意書
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是這個組織的 admin 或 staff。平台營運者不能呼叫。
-- 回傳：outcome 是 withdrawn（成功）、not_found（同意書不存在或不是呼叫者組織的，兩者相同）或 not_pending（已有事件：已撤下、通過或退回）。
--   成功時 object_key 是要刪的檔案 key，由呼叫端在提交後刪 FileStore 的檔（個資不再有用途時不保留）。
-- 為什麼：只有待核對的同意書能撤下。通過的同意不能由上傳者撤回（L4：第一階段不做撤回同意的流程，已通過的由營運者標失效）。
--   事件寫在 registry 表，原列不動。同交易寫稽核事件 co_owner_consent.withdraw，payload 只放合約 ID。
-- org.withdraw_co_owner_consent：撤下待核對的同意書。
--   以同意書 ID 為鍵，不依合約，所以申請目標同樣適用。事件帶綁定欄位，稽核 payload 的綁定欄位經 co_owner_consent_ref。
-- 鎖的順序同 decide 與 end：先寫稽核事件取得鏈的鎖，再鎖項目列、寫事件並把項目結案（withdrawn）。否則撤下與營運者的判定各拿一把等另一把，會死結。
CREATE FUNCTION org.withdraw_co_owner_consent(p_consent_id text)
RETURNS TABLE (outcome text, object_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_consent org.co_owner_consents;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'org.withdraw_co_owner_consent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能撤下共有人同意書' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_consent FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id) THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END IF;

  -- 鎖的順序：先寫稽核事件取得組織自己的稽核鏈的鎖，再鎖項目列，最後寫事件。
  -- 鎖到項目列之後發現別人已經先結案時，丟自訂的錯誤，由下面的 EXCEPTION 回復這個子交易，回 not_pending。
  BEGIN
    PERFORM audit.append('co_owner_consent.withdraw', 'co_owner_consent', v_consent.id,
                         registry.co_owner_consent_ref(v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id));
    PERFORM 1 FROM registry.review_items r WHERE r.id = v_consent.id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org FOR UPDATE;
    IF EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id) THEN
      RAISE EXCEPTION '同意書已經有事件' USING ERRCODE = 'X0227';
    END IF;
    INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, request_id, rental_unit_id, seq, outcome, resolver_kind, resolved_by)
    VALUES (v_org, v_consent.id, v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id, v_consent.seq, 'withdrawn', 'member', v_party);
    UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_party, resolution = 'withdrawn'
     WHERE r.id = v_consent.id AND r.type = 'co_owner_consent' AND r.status = 'open';
  EXCEPTION WHEN SQLSTATE 'X0227' OR unique_violation THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END;
  RETURN QUERY SELECT 'withdrawn'::text, v_consent.object_key;
END
$$;
REVOKE ALL ON FUNCTION org.withdraw_co_owner_consent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.withdraw_co_owner_consent(text) TO app_rw;

-- org.read_co_owner_consent_file：讀原檔
-- 誰能呼叫：app_rw。兩種呼叫者：上傳者組織的 admin 或 staff（app.org_id 是自己的組織），或平台營運者
--   （app.operator_id 是平台組織的成員，app.org_id 是目標組織，ADR-0026 決議 7）。其他脈絡與沒有權限的成員被拒（42501）。
-- 回傳：同意書 ID、物件 key、SHA-256、檔案類型與檔名。同意書不存在、不是 app.org_id 那個組織的、或已撤下，都是 0 列、沒有稽核事件，三者相同。
-- 為什麼：object_key 與 sha256 app_rw 不能直接讀，這個函式是唯一入口。同交易寫稽核事件 vault.read
--   （鏈是 app.org_id 的組織，行為者取自脈絡），先有紀錄才拿得到 key。payload 只放合約 ID 與讀取者種類。
-- org.read_co_owner_consent_file：讀原檔。稽核 payload 的綁定欄位經 co_owner_consent_ref。
CREATE FUNCTION org.read_co_owner_consent_file(p_consent_id text)
RETURNS TABLE (consent_id text, object_key text, sha256 text, content_type text, file_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_op      text := nullif(current_setting('app.operator_id', true), '');
  v_consent org.co_owner_consents;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.read_co_owner_consent_file 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'org.read_co_owner_consent_file 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT c.* INTO v_consent FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = v_org;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id AND r.outcome = 'withdrawn'
  ) THEN
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'co_owner_consent', v_consent.id,
                       registry.co_owner_consent_ref(v_consent.contract_id, v_consent.request_id, v_consent.rental_unit_id)
                       || jsonb_build_object('reader', CASE WHEN v_op IS NOT NULL THEN 'operator' ELSE 'member' END));
  RETURN QUERY SELECT v_consent.id, v_consent.object_key, v_consent.sha256, v_consent.content_type, v_consent.file_name;
END
$$;
REVOKE ALL ON FUNCTION org.read_co_owner_consent_file(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_co_owner_consent_file(text) TO app_rw;

-- org.register_co_owner_consent：上傳
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是這個組織的 admin 或 staff（函式自己查 control.org_memberships，不信任呼叫端）。
--   平台營運者不能呼叫。
-- 做什麼：檢查合約、所有權、沒有待核對的同意書、所有權部與涵蓋的列，通過就寫一列，並寫稽核事件 co_owner_consent.upload。
-- 回傳（不丟錯，讓呼叫端刪掉剛寫的檔）：outcome 是下列之一，detail 只在 rows_invalid 時有值（涵蓋的列的問題碼）：
--   registered 成功。
--   not_found 合約不存在、不是呼叫者組織的、不是租賃合約、或沒有物件。四種情形的回應相同（別的組織的合約被 RLS 擋掉）。
--   not_draft 合約已送簽。同意書只在草稿階段上傳（送簽前才檢查門檻）。
--   not_owner 呼叫者組織在這個物件上沒有已核對的所有權節點，或物件還沒成立。業者主辦的合約不走這裡（MIL-211、MIL-212）。
--   pending_exists 這份合約已有一份待核對的同意書，要先撤下。
--   no_roster 物件沒有所有權部（舊物件），沒有可選的列。
--   signer_not_on_roster 最新的所有權部沒有呼叫者組織活的對應（P5，fail closed）。
--   rows_invalid 涵蓋的列有問題，detail 是 registry.co_owner_covered_rows_problem 的問題碼。
-- 為什麼：呼叫者只能為自己組織的合約上傳（RLS 與 app.org_id）。涵蓋的列必須在最新的所有權部上，不含簽約人自己那一列。
--   簽約人的列用活的對應找（與 co_owner_consent_basis 相同）。函式不讀其他列的對應，所以其他共有人在不在平台上，回應逐位元相同。
-- 稽核 payload 只放合約 ID、種類、涵蓋的列數與檔案大小。
-- 告知同意不在這裡檢查：org.consent_records 的政策只給 app_rw，定義者函式（app_owner）讀不到。
--   告知（co_owner_consent_pii）的檢查在 TypeScript 的上傳流程，寫檔之前先查最新一筆同意紀錄是同意而且是目前版本。
-- org.register_co_owner_consent：合約版本。
--   前置檢查（成員、合約是自己組織的租賃草稿）之後交給核心。
-- 登記成功時在同交易建審核台項目。
CREATE FUNCTION org.register_co_owner_consent(
  p_id           text,
  p_contract_id  text,
  p_kind         text,
  p_covered      jsonb,
  p_object_key   text,
  p_sha256       text,
  p_byte_size    bigint,
  p_content_type text,
  p_file_name    text
)
RETURNS TABLE (outcome text, out_consent_id text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_party    text := nullif(current_setting('app.party_id', true), '');
  v_contract org.contracts;
  v_unit     text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'org.register_co_owner_consent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能上傳共有人同意書' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_contract_id IS NULL OR p_covered IS NULL THEN
    RAISE EXCEPTION '同意書 ID、合約 ID 與涵蓋的列必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 合約：RLS 只讓呼叫者看到自己組織的合約
  SELECT c.* INTO v_contract FROM org.contracts c WHERE c.id = p_contract_id AND c.org_id = v_org;
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_contract.status <> 'draft' THEN
    RETURN QUERY SELECT 'not_draft'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;

  RETURN QUERY SELECT * FROM org.register_co_owner_consent_core(
    v_org, v_party, p_id, p_contract_id, NULL, v_unit, p_kind, p_covered, p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name);
END
$$;
REVOKE ALL ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) TO app_rw;

-- org.register_request_co_owner_consent：申請版本。屋主組織為業者主辦的申請上傳同意書。
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是這個組織的 admin 或 staff（函式自己查 control.org_memberships）。
--   平台營運者不能呼叫。申請必須是呼叫者組織（owner_org_id）的：別人的申請與不存在的申請，業者與別的屋主組織呼叫，回應逐位元相同。
-- 回傳（不丟錯，讓呼叫端刪掉剛寫的檔）：outcome 是下列之一，detail 只在 rows_invalid 時有值：
--   registered 成功。
--   not_found 申請不存在、不是呼叫者組織的、或不含這個租賃單位。三種情形的回應相同。
--   not_open 申請不是已接受（待業者接受、已結束、已失效、已完成），或合約已送出。
--   not_owner、pending_exists、no_roster、signer_not_on_roster、rows_invalid：同 org.register_co_owner_consent（共用核心）。
-- 為什麼：同意書留在屋主組織，業者讀不到。申請已接受而且合約尚未送出時，屋主才有出口補同意書。
--   告知同意不在這裡檢查：TypeScript 的上傳流程在寫檔之前先查。
CREATE FUNCTION org.register_request_co_owner_consent(
  p_id           text,
  p_request_id   text,
  p_unit_id      text,
  p_kind         text,
  p_covered      jsonb,
  p_object_key   text,
  p_sha256       text,
  p_byte_size    bigint,
  p_content_type text,
  p_file_name    text
)
RETURNS TABLE (outcome text, out_consent_id text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_state text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'org.register_request_co_owner_consent 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能上傳共有人同意書' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_request_id IS NULL OR p_unit_id IS NULL OR p_covered IS NULL THEN
    RAISE EXCEPTION '同意書 ID、申請 ID、租賃單位 ID 與涵蓋的列必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  v_state := registry.co_owner_request_state(v_org, p_request_id, p_unit_id);
  IF v_state = 'not_found' THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_state <> 'open' THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT * FROM org.register_co_owner_consent_core(
    v_org, v_party, p_id, NULL, p_request_id, p_unit_id, p_kind, p_covered, p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name);
END
$$;
REVOKE ALL ON FUNCTION org.register_request_co_owner_consent(text, text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.register_request_co_owner_consent(text, text, text, text, jsonb, text, text, bigint, text, text) TO app_rw;

-- 列出同意書
-- org.co_owner_consent_rows_of：列出一個目標（subject_id）的同意書與狀態，新的在前。合約版本與申請版本共用。
-- 誰能呼叫：只有 org.list_co_owner_consents 與 org.list_request_co_owner_consents。app_rw 與 PUBLIC 沒有 EXECUTE。
-- p_org 必須等於 app.org_id（org.co_owner_consents 受 RLS 約束）。不回的欄位見 org.list_co_owner_consents。
CREATE FUNCTION org.co_owner_consent_rows_of(p_org text, p_subject_id text)
RETURNS TABLE (id text, seq integer, kind text, status text, covered_row_nos integer[], content_type text, byte_size bigint, file_name text, uploaded_at timestamptz,
               reject_reason text, ended_reason text, resolved_at timestamptz, period_start date, period_end date)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.id, c.seq, c.kind,
         CASE WHEN n.consent_id IS NOT NULL THEN 'ended' ELSE coalesce(r.outcome, 'pending_review') END::text,
         c.covered_row_nos, c.content_type, c.byte_size, c.file_name, c.uploaded_at,
         r.reject_reason, n.reason_code, r.resolved_at, r.period_start, r.period_end
    FROM org.co_owner_consents c
    LEFT JOIN registry.co_owner_consent_resolutions r ON r.org_id = c.org_id AND r.consent_id = c.id
    LEFT JOIN registry.co_owner_consent_endings n ON n.org_id = c.org_id AND n.consent_id = c.id
   WHERE c.org_id = p_org AND c.subject_id = p_subject_id
   ORDER BY c.seq DESC
$$;
REVOKE ALL ON FUNCTION org.co_owner_consent_rows_of(text, text) FROM PUBLIC;

-- org.list_co_owner_consents：列出一份合約的同意書與狀態
-- 誰能呼叫：app_rw。上傳者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回傳：呼叫者組織這份合約的每份同意書，新的在前。status 由事件表推出：沒有事件是 pending_review，否則是事件的 outcome（withdrawn、verified、rejected）。
--   不回 object_key、SHA-256、遮罩姓名、登記次序與所有權部 ID。合約不存在或不是呼叫者組織的：0 列，與沒有同意書相同。
-- 為什麼：狀態在 registry 表，app_rw 讀不到，所以經這個函式。事件表的 resolved_by 與營運者的理由不回。
-- org.list_co_owner_consents：多回退回原因碼、失效原因碼、結案時間與期間
-- 誰能呼叫：app_rw，上傳者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。
-- status：沒有事件是 pending_review，有失效事件是 ended（優先），否則是事件的 outcome（withdrawn、verified、rejected）。
-- reject_reason：退回時的固定原因碼，其他狀態是 NULL。ended_reason：失效時的固定原因碼。resolved_at：事件時間。
-- period_start、period_end：通過時記下的期間（營運者從文件抄的日期，沒有寫是 NULL）。
-- 不回範圍備註（scope_note）、範本版本、核對勾選、營運者 ID、object_key、SHA-256、遮罩姓名、登記次序與所有權部 ID。
-- org.list_co_owner_consents：合約版本。
CREATE FUNCTION org.list_co_owner_consents(p_contract_id text)
RETURNS TABLE (id text, seq integer, kind text, status text, covered_row_nos integer[], content_type text, byte_size bigint, file_name text, uploaded_at timestamptz,
               reject_reason text, ended_reason text, resolved_at timestamptz, period_start date, period_end date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_op    text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.list_co_owner_consents 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'org.list_co_owner_consents 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT * FROM org.co_owner_consent_rows_of(v_org, p_contract_id);
END
$$;
REVOKE ALL ON FUNCTION org.list_co_owner_consents(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.list_co_owner_consents(text) TO app_rw;

-- org.list_request_co_owner_consents：申請版本。誰能呼叫同合約版本：app_rw，上傳者組織的 admin 或 staff，
--   或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回傳同合約版本。申請不存在、不是呼叫者組織的、不含這個單位：0 列，與沒有同意書相同。
--   申請已不是已接受時仍然回列表（只讀）。不回 request_id、rental_unit_id 與其他內部欄位。
CREATE FUNCTION org.list_request_co_owner_consents(p_request_id text, p_unit_id text)
RETURNS TABLE (id text, seq integer, kind text, status text, covered_row_nos integer[], content_type text, byte_size bigint, file_name text, uploaded_at timestamptz,
               reject_reason text, ended_reason text, resolved_at timestamptz, period_start date, period_end date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_op    text := nullif(current_setting('app.operator_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.list_request_co_owner_consents 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF v_op IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF v_party IS NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION 'org.list_request_co_owner_consents 必須由組織的管理員、業務人員或平台營運者呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_unit_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM org.co_owner_consent_rows_of(v_org, p_request_id || ':' || p_unit_id);
END
$$;
REVOKE ALL ON FUNCTION org.list_request_co_owner_consents(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.list_request_co_owner_consents(text, text) TO app_rw;

-- 給業者主辦的送簽用：回布林
-- 包租與委託管理由業者主辦，屋主是另一個組織。出面簽約的人是申請的 owner_org_id（屋主組織）。
-- 誰能呼叫：app_rw。呼叫者的組織必須是申請的 practice_org_id，申請必須現在對這個租賃單位有效，
--   而且屋主已綁定。任何一項不符都回 false，不丟錯，與未達門檻的回應相同。
-- 回什麼：只有 true 或 false。true 是達標，或舊物件沒有所有權部（與屋主端相同，不擋）。false 是未達標、屋主不在最新所有權部、
--   屋主在這個物件上沒有已核對的節點，或呼叫不合格。業者得不到差距、遮罩姓名、列號與任何組織資料。
-- 為什麼：業者不是共有人，不該知道所有權部的內容，只需要知道能不能送簽。
-- 共有人的同意：業者的判定
-- 申請的條件是 registry.request_valid_for_unit，與讀取政策、閘用同一個判定。申請已失效（接受後 30 天沒送出合約）、已結束或屋主賣掉房子時回 false。
-- 單位可以是業者因為這份申請建的分租單位（sublet_request_valid）：共有人的所有權部記在錨點上，同一個錨點下的單位算出的結果相同。
-- 誰能呼叫：app_rw，業者組織。回什麼：只有布林。別的組織、不存在的申請與單位都是 false。不回人數、差距與候選名單。
-- 業者的判定：計入屋主的同意書
-- registry.practice_co_owner_consent_met。
-- 判定的步驟：
--   1. 驗證呼叫者的條件（業者是申請的 practice_org_id、申請對這個單位有效，或是業者因這份申請建的分租單位）。
--   2. 先算屋主自己的持分。no_roster 回 true，evaluated 而且 met 回 true。
--   3. evaluated 而且沒達標時，進屋主組織的脈絡讀屋主上傳、營運者核對通過的同意書涵蓋的列，再還原脈絡。計入的列非空時，
--      用它再算一次門檻（co_owner_consent_basis，第 820 條的算法只有一份）。
--   4. 同意書綁的單位：p_unit_id 是申請含的單位就用它。業者建的分租單位沒有自己的同意書，用申請含的、同一個存續錨點的單位的同意書
--      （共有人的所有權部記在錨點上，同一個錨點下的單位算出的結果相同）。
--   5. 函式是 VOLATILE，因為它呼叫 set_config。
-- 脈絡切換：只在這個函式內，只進 v_owner（由申請決定，呼叫者不能傳入），只包住 co_owner_counted_rows_for_subject 那一個呼叫，
--   之後立刻還原成呼叫前的值。切換與還原之間沒有 EXCEPTION 區塊：中途丟錯時，錯誤往外丟，整個交易（或呼叫端的子交易）回復，
--   set_config(…, true) 的交易內設定隨之回復，不會留在屋主的脈絡。
--   函式不取平台鏈與鍵的鎖。
-- 回什麼：只有 true 或 false。業者讀不到姓名、持分、人數、差距、檔名、狀態，也讀不到屋主有沒有上傳。
CREATE FUNCTION registry.practice_co_owner_consent_met(p_request_id text, p_unit_id text) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_owner   text;
  v_basis   jsonb;
  v_prev    text;
  v_bind    text;
  v_counted integer[];
BEGIN
  SELECT r.owner_org_id INTO v_owner
    FROM registry.mandate_requests r
   WHERE r.id = p_request_id
     AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
     AND r.owner_org_id IS NOT NULL
     AND (
       registry.request_valid_for_unit(r.id, p_unit_id)
       OR (
         EXISTS (SELECT 1 FROM registry.rental_units s WHERE s.id = p_unit_id AND s.created_by_org = r.practice_org_id)
         AND registry.sublet_request_valid(r.id, p_unit_id)));
  IF v_owner IS NULL THEN
    RETURN false;
  END IF;
  v_basis := registry.co_owner_consent_basis(v_owner, p_unit_id, ARRAY[]::integer[]);
  IF v_basis ->> 'status' = 'no_roster' THEN
    RETURN true;
  END IF;
  IF v_basis ->> 'status' <> 'evaluated' THEN
    RETURN false;
  END IF;
  IF (v_basis ->> 'met')::boolean THEN
    RETURN true;
  END IF;

  -- 沒達標：看屋主有沒有營運者核對通過、仍然計入的同意書
  SELECT mu.rental_unit_id INTO v_bind
    FROM registry.mandate_request_units mu
   WHERE mu.request_id = p_request_id AND mu.rental_unit_id = p_unit_id;
  IF v_bind IS NULL THEN
    SELECT mu.rental_unit_id INTO v_bind
      FROM registry.mandate_request_units mu
      JOIN registry.rental_units cu ON cu.id = mu.rental_unit_id
      JOIN registry.rental_units s ON s.id = p_unit_id
     WHERE mu.request_id = p_request_id AND registry.anchor_survivor(cu.anchor_id) = registry.anchor_survivor(s.anchor_id)
     ORDER BY mu.rental_unit_id
     LIMIT 1;
  END IF;
  IF v_bind IS NULL THEN
    RETURN false;
  END IF;

  v_prev := coalesce(current_setting('app.org_id', true), '');
  PERFORM set_config('app.org_id', v_owner, true);
  v_counted := registry.co_owner_counted_rows_for_subject(
    v_owner, p_request_id || ':' || v_bind, registry.anchor_survivor((SELECT u.anchor_id FROM registry.rental_units u WHERE u.id = p_unit_id)),
    (v_basis ->> 'signer_row_no')::integer);
  PERFORM set_config('app.org_id', v_prev, true);

  IF cardinality(v_counted) = 0 THEN
    RETURN false;
  END IF;
  RETURN (registry.co_owner_consent_basis(v_owner, p_unit_id, v_counted) ->> 'met')::boolean;
END
$$;
REVOKE ALL ON FUNCTION registry.practice_co_owner_consent_met(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.practice_co_owner_consent_met(text, text) TO app_rw;

-- 上傳：共用的核心，合約版本與申請版本各有自己的前置檢查
-- org.register_co_owner_consent_core：從「呼叫者組織是這個物件的已核對所有權人」起的共同本體。
-- 前置檢查（呼叫者是成員、目標存在而且現在能收同意書）由兩個入口各自做，之後都走這一份，所以所有權、待核對、所有權部、
-- 簽約人的列、涵蓋的列、快照、序號、審核項目與稽核事件的規則只有一份。
-- 參數：p_contract_id 與 p_request_id 恰好一個有值。p_unit_id 是用來找所有權部的租賃單位：合約是物件的單位，申請是上傳指定的單位。
--   p_request_id 有值時，p_unit_id 就是 rental_unit_id。
-- 回傳：registered、not_found、not_owner、pending_exists、no_roster、signer_not_on_roster、rows_invalid。
-- 誰能呼叫：只有 org.register_co_owner_consent 與 org.register_request_co_owner_consent。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 共有人同意書的並行上傳加鎖（MIL-227 資料修補）。
--
-- 問題：org.register_co_owner_consent_core沒有鎖。同一個目標同時有兩個上傳時：
--   1. 交易乙的「有沒有待核對」檢查先跑，看不到交易甲還沒提交的列。
--   2. 交易甲提交 seq n。
--   3. 交易乙算出 max(seq) + 1 = n + 1，prev_seq 是 n。seq n 還沒有核對事件，違反外鍵 co_owner_consents_prev_resolved。
--   4. 函式只接 unique_violation，外鍵錯誤往上丟，使用者收到 500。
-- 資料不會壞（外鍵擋下，整個交易回滾）。
--
-- 修法：所有權檢查之後、待核對檢查之前，取交易層級的 advisory lock。鍵是目標（合約 ID，或「申請 ID:租賃單位 ID」）。
-- 同一個目標的上傳排隊。後到的交易等前者提交，之後看到對方的待核對列，回 pending_exists。
-- 合約版本（org.register_co_owner_consent）與申請版本（org.register_request_co_owner_consent）都走這個函式，一次修好。
-- 本體只多一行鎖。
-- 既有的 unique_violation 處理留著當第二道。不接 foreign_key_violation，因為會掩蓋別的外鍵錯誤。
CREATE FUNCTION org.register_co_owner_consent_core(
  p_org          text,
  p_party        text,
  p_id           text,
  p_contract_id  text,
  p_request_id   text,
  p_unit_id      text,
  p_kind         text,
  p_covered      jsonb,
  p_object_key   text,
  p_sha256       text,
  p_byte_size    bigint,
  p_content_type text,
  p_file_name    text
)
RETURNS TABLE (outcome text, out_consent_id text, detail text)
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_anchor   text;
  v_survivor text;
  v_subject  text := coalesce(p_contract_id, p_request_id || ':' || p_unit_id);
  v_roster   registry.ownership_rosters;
  v_signer   integer;
  v_rows     jsonb;
  v_problem  text;
  v_seq      integer;
  v_nos      integer[];
  v_holders  text[];
  v_seqs     text[];
  v_ref      jsonb := registry.co_owner_consent_ref(p_contract_id, p_request_id, CASE WHEN p_request_id IS NOT NULL THEN p_unit_id END);
BEGIN
  -- 呼叫者組織是這個物件的已核對所有權人（與 registry.co_owner_consent_basis 相同的判斷）
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = p_unit_id;
  IF v_anchor IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  v_survivor := registry.anchor_survivor(v_anchor);
  IF NOT EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id = p_org AND registry.anchor_survivor(v.anchor_id) = v_survivor
  ) OR NOT registry.anchor_established(v_survivor) THEN
    RETURN QUERY SELECT 'not_owner'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 同一個目標的上傳排隊：後到的交易等前者提交，才看得到對方的待核對列與序號（MIL-227 資料修補）
  PERFORM pg_advisory_xact_lock(hashtextextended('org.co_owner_consent:' || p_org || ':' || v_subject, 0));

  -- 同一個目標同一時間只有一份待核對（唯一鍵與複合外鍵是第二道）
  IF EXISTS (
    SELECT 1 FROM org.co_owner_consents c
     WHERE c.subject_id = v_subject
       AND NOT EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = c.org_id AND r.consent_id = c.id)
  ) THEN
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 最新的所有權部（取法同 registry.co_owner_consent_basis）
  SELECT r.* INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = v_survivor
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_roster'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT min(k.row_no) INTO v_signer
    FROM registry.live_holdings k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_roster.id AND k.org_id = p_org;
  IF v_signer IS NULL THEN
    RETURN QUERY SELECT 'signer_not_on_roster'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('row_no', w.row_no, 'holder_masked', w.holder_masked) ORDER BY w.row_no)
    INTO v_rows
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id;
  v_problem := registry.co_owner_covered_rows_problem(v_rows, v_signer, p_covered);
  IF v_problem IS NOT NULL THEN
    RETURN QUERY SELECT 'rows_invalid'::text, NULL::text, v_problem;
    RETURN;
  END IF;

  -- 快照：列號由小到大，遮罩姓名與登記次序取自所有權部（不取自呼叫端）
  SELECT array_agg(w.row_no ORDER BY w.row_no), array_agg(w.holder_masked ORDER BY w.row_no), array_agg(w.registration_seq ORDER BY w.row_no)
    INTO v_nos, v_holders, v_seqs
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id
     AND w.row_no IN (SELECT (e.value ->> 'row_no')::integer FROM jsonb_array_elements(p_covered) AS e(value));

  SELECT coalesce(max(c.seq), 0) + 1 INTO v_seq FROM org.co_owner_consents c WHERE c.subject_id = v_subject;

  BEGIN
    INSERT INTO org.co_owner_consents
      (id, org_id, contract_id, request_id, rental_unit_id, seq, prev_seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs,
       object_key, sha256, byte_size, content_type, file_name, uploaded_by)
    VALUES
      (p_id, p_org, p_contract_id, p_request_id, CASE WHEN p_request_id IS NOT NULL THEN p_unit_id END,
       v_seq, CASE WHEN v_seq = 1 THEN NULL ELSE v_seq - 1 END, p_kind, v_roster.id, v_nos, v_holders, v_seqs,
       p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, p_party);
  EXCEPTION WHEN unique_violation THEN
    -- 兩個上傳同時搶同一個序號：後到的看到對方，與 pending_exists 相同
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END;

  -- 審核台項目：項目 ID 與 subject 都是同意書 ID，payload 只放組織 ID 與綁定的 ID。只有上傳的兩個入口建項目，
  -- 所以 app_rw 直接 INSERT 的同意書沒有項目，營運者無法核對它（decide_co_owner_consent 要求項目存在）。
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (p_id, 'co_owner_consent', 'co_owner_consent', p_id, jsonb_build_object('claimant_org_id', p_org) || v_ref);

  PERFORM audit.append('co_owner_consent.upload', 'co_owner_consent', p_id,
                       v_ref || jsonb_build_object('kind', p_kind, 'covered_count', cardinality(v_nos), 'byte_size', p_byte_size));
  RETURN QUERY SELECT 'registered'::text, p_id, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION org.register_co_owner_consent_core(text, text, text, text, text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
