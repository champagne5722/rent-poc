-- 共有人同意書的營運者核對、退回、計入門檻與撤回（MIL-227 資料段二甲，民法第 820 條第 1 項，個資法第 8、9、19 條）。
-- 由 runner 以 app_owner 執行。編號 0113：0111、0112 在途的分支使用，0114 給 MIL-211 資料段二甲。
-- 這是安全相關的 migration：核對決定哪些共有人的同意計入送簽的門檻。
--
-- 背景：0105 讓屋主上傳與撤下同意書，沒有任何程式寫 verified 與 rejected 事件，所以共有物件的同意門檻不會因為同意書達標。
-- 這一段補上營運者的核對、固定原因碼的退回、撤回同意（ended）、計入門檻，以及屋主端的人數與應有部分合計。
--
-- 信任模型（三條，後面的函式都依它們）：
--   1. 計入門檻只認 registry.co_owner_consent_resolutions 裡 resolver_kind = 'operator' 而且 outcome = 'verified' 的事件。
--      app_rw 對事件表沒有任何權限，表的 CHECK 也擋下「非營運者寫通過或退回」，所以偽造的列與偽造的 org.co_owner_consents 都進不了門檻。
--   2. 營運者核對時自己重驗：涵蓋的列必須都在最新所有權部上、不含簽約人自己那一列。org.co_owner_consents 的欄位（app_rw 能直接 INSERT）一律不信任。
--      核對的前提也包括：一定有 review_items 的項目。項目只由 org.register_co_owner_consent 建立，app_rw 直接 INSERT 的同意書沒有項目，所以無法被核對。
--   3. 所有權部換新之後不重寫事件，每次算門檻時重新對應（惰性對應，用遮罩姓名加登記次序，規則同 ownership_change_plan）。對不上的列不計入。
--      不改 decide_ownership_check。
--
-- 這一段做什麼：
--   1. review_items 的種類多 co_owner_consent。subject 與項目 ID 都是同意書 ID，payload 只放登錄方組織 ID 與合約 ID。
--   2. 事件表加欄位：退回原因碼、範本版本、四項核對結果、是否明文授權簽約人出租、期間、範圍備註。加 CHECK 擋下非營運者寫通過與退回。
--   3. registry.co_owner_consent_endings：通過之後失效（撤回同意）的事件。只增不改。
--   4. 內部函式：惰性對應、計入的列、重驗。app_rw 沒有 EXECUTE。
--   5. 給送簽用：registry.check_co_owner_consent_for_contract（回傳形狀與 check_co_owner_consent 相同）。
--      給屋主看的：registry.co_owner_consent_summary（只回人數與應有部分合計，不回姓名與列號）。
--   6. 營運者函式（在 app_rw 的角色下呼叫，函式自己檢查平台營運者）：review_item、preview、decide、end。
--   7. 重新定義 0105 的 register_co_owner_consent 與 withdraw_co_owner_consent（上傳時建項目，撤下時結案項目），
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
--   3. 承租人與業者只得到布林（registry.practice_co_owner_consent_met 不變）。這個 migration 不新增任何給承租人或業者的函式。
--   4. 稽核事件的 payload 只放 ID、種類、原因碼與數量，不放姓名、檔名與範圍備註。

-- 1. 審核項目種類 -------------------------------------------------------------------------------
ALTER TABLE registry.review_items DROP CONSTRAINT review_items_type_check;
ALTER TABLE registry.review_items ADD CONSTRAINT review_items_type_check CHECK (type IN (
  'license', 'certificate', 'employment', 'consent',
  'entity_recheck', 'employment_recheck', 'entity_claim',
  'anchor_collision', 'anchor_collision_limit',
  'leasing_authority', 'anchor_rekey',
  'co_owner_consent'));

-- 一份同意書最多一個開啟中的項目
CREATE UNIQUE INDEX review_items_one_open_co_owner_consent ON registry.review_items (subject_id)
  WHERE status = 'open' AND type = 'co_owner_consent';

-- 2. 事件表加欄位 -------------------------------------------------------------------------------
-- reject_reason：退回原因，固定選項，不收自由文字（自由文字可能寫進姓名或字號）。
--   not_platform_template 不是平台範本、missing_lease_signature 缺同意出租的簽名、missing_pii_signature 缺同意平台處理個資的簽名、
--   contains_id_number_or_copy 含身分證字號或影本、address_mismatch 房屋門牌不符、covered_rows_mismatch 涵蓋的列不符、
--   unreadable 無法辨識、management_no_lease_grant 管理約定沒有明文授權簽約人出租。
-- template_version：營運者核對時看到的範本版本，必須是 TypeScript 常數列出的版本（資料庫只檢查格式）。
-- check_*：營運者勾選的核對結果。consent_letter 通過時四項必須都是 true，由 decide 函式與計入門檻的函式各檢查一次。
-- grants_lease：同意書本身就是同意出租，所以是 true。管理約定是營運者確認「明文授權簽約人出租這個租賃單位」。
-- period_start、period_end：文件寫的期間。沒有寫的是 NULL。結束日已過或開始日未到的同意不計入門檻。
-- scope_note：文件寫了更長的範圍或期間時，照文件記錄。營運者填寫，最多 200 字，不得含身分證字號的格式。app_rw 讀不到這張表。
ALTER TABLE registry.co_owner_consent_resolutions
  ADD COLUMN reject_reason     text,
  ADD COLUMN template_version  text,
  ADD COLUMN check_template    boolean,
  ADD COLUMN check_sign_lease  boolean,
  ADD COLUMN check_sign_pii    boolean,
  ADD COLUMN check_no_id_number boolean,
  ADD COLUMN grants_lease      boolean,
  ADD COLUMN period_start      date,
  ADD COLUMN period_end        date,
  ADD COLUMN scope_note        text;

ALTER TABLE registry.co_owner_consent_resolutions
  -- 通過與退回只能由營運者寫，撤下只能由成員寫
  ADD CONSTRAINT co_owner_consent_resolutions_actor CHECK (
    (outcome = 'withdrawn' AND resolver_kind = 'member') OR (outcome IN ('verified', 'rejected') AND resolver_kind = 'operator')),
  ADD CONSTRAINT co_owner_consent_resolutions_reject_reason CHECK (
    (outcome = 'rejected') = (reject_reason IS NOT NULL)
    AND (reject_reason IS NULL OR reject_reason IN (
      'not_platform_template', 'missing_lease_signature', 'missing_pii_signature', 'contains_id_number_or_copy',
      'address_mismatch', 'covered_rows_mismatch', 'unreadable', 'management_no_lease_grant'))),
  -- 通過：一定確認過沒有身分證字號與影本，而且記下是否授權出租。其他結果不帶核對欄位
  ADD CONSTRAINT co_owner_consent_resolutions_verified_fields CHECK (
    CASE WHEN outcome = 'verified'
         THEN check_no_id_number IS TRUE AND grants_lease IS NOT NULL
              AND (template_version IS NULL OR template_version ~ '^[A-Za-z0-9._-]{1,32}$')
         ELSE template_version IS NULL AND check_template IS NULL AND check_sign_lease IS NULL AND check_sign_pii IS NULL
              AND check_no_id_number IS NULL AND grants_lease IS NULL AND period_start IS NULL AND period_end IS NULL AND scope_note IS NULL
    END),
  ADD CONSTRAINT co_owner_consent_resolutions_period CHECK (
    (period_start IS NULL OR period_end IS NULL OR period_start <= period_end)
    AND (period_start IS NULL OR period_start >= DATE '2000-01-01')
    AND (period_end IS NULL OR period_end <= DATE '2100-12-31')),
  ADD CONSTRAINT co_owner_consent_resolutions_scope_note CHECK (
    scope_note IS NULL OR (btrim(scope_note) <> '' AND length(scope_note) <= 200 AND scope_note !~ '[A-Za-z][12][0-9]{8}')),
  -- 給 endings 的複合外鍵用：失效事件只能指向通過事件
  ADD CONSTRAINT co_owner_consent_resolutions_outcome_key UNIQUE (org_id, consent_id, outcome);

-- 3. registry.co_owner_consent_endings：通過之後失效 ------------------------------------------------
-- reason_code：lease_consent_withdrawn 共有人撤回出租同意、pii_consent_withdrawn 共有人撤回個資處理的同意（停止用這份同意書做新的門檻核對）。
-- requested_on：當事人通知平台的日期，由營運者填寫，不得晚於今天（臺北時間）。
-- contract_status：失效當下合約的狀態。completed 代表已簽約：已簽的合約不受影響，只留紀錄。其他狀態同意失效，不再計入門檻。
-- 只經 registry.end_co_owner_consent 寫入。app_rw 沒有任何權限。
CREATE TABLE registry.co_owner_consent_endings (
  org_id          text NOT NULL,
  consent_id      text NOT NULL,
  contract_id     text NOT NULL,
  outcome         text NOT NULL DEFAULT 'verified' CHECK (outcome = 'verified'),
  reason_code     text NOT NULL CHECK (reason_code IN ('lease_consent_withdrawn', 'pii_consent_withdrawn')),
  requested_on    date NOT NULL CHECK (requested_on >= DATE '2000-01-01'),
  contract_status text NOT NULL CHECK (btrim(contract_status) <> '' AND length(contract_status) <= 40),
  ended_by        text NOT NULL CHECK (ended_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  ended_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, consent_id),
  FOREIGN KEY (org_id, consent_id, outcome) REFERENCES registry.co_owner_consent_resolutions (org_id, consent_id, outcome)
);
REVOKE ALL ON registry.co_owner_consent_endings FROM PUBLIC, app_rw;

CREATE TRIGGER co_owner_consent_endings_no_update_delete BEFORE UPDATE OR DELETE ON registry.co_owner_consent_endings
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();
CREATE TRIGGER co_owner_consent_endings_no_truncate BEFORE TRUNCATE ON registry.co_owner_consent_endings
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_co_owner_consent_resolution_change();

-- 4. 內部函式 -------------------------------------------------------------------------------------
-- 4.1 惰性對應。輸入：存續錨點、同意書記下的遮罩姓名與登記次序（兩個等長陣列）。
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

-- 4.2 這份合約現在計入門檻的列號（不含簽約人自己那一列，由小到大，沒有重複）。沒有計入的回空陣列。
-- 取該合約序號最大的「營運者寫的通過事件」那一份同意書（兩份同意書只有最新一份計入）。計入必須同時成立：
--   1. 沒有失效事件（co_owner_consent_endings）。
--   2. 期間：開始日不晚於今天、結束日不早於今天（臺北時間）。沒寫的那一邊不檢查。
--   3. 核對結果：consent_letter 的四項核對都是 true。management_agreement 的 grants_lease 與 check_no_id_number 都是 true（L5：明文授權簽約人出租）。
--   4. 每一筆涵蓋的列用惰性對應找到現在的列，對不上的不計入。
-- 序號最大的通過事件失效時，不退回去用較舊的那一份：舊的已被取代。
-- 誰能呼叫：只有其他定義者函式。讀 org.co_owner_consents 受 RLS 約束，p_org 必須等於 app.org_id，否則讀不到，回空陣列。
CREATE FUNCTION registry.co_owner_counted_rows(p_org text, p_contract_id text, p_survivor text, p_signer_row integer) RETURNS integer[]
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
   WHERE c.org_id = p_org AND c.contract_id = p_contract_id AND r.outcome = 'verified' AND r.resolver_kind = 'operator'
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
REVOKE ALL ON FUNCTION registry.co_owner_counted_rows(text, text, text, integer) FROM PUBLIC;

-- 4.3 以合約算門檻。回 jsonb：與 registry.co_owner_consent_basis 相同，evaluated 時多 _counted（計入的人數，不含簽約人）。
-- 出面簽約的組織是 p_org（呼叫者自己），租賃單位由呼叫端傳入。簽約人的列用 basis 的 signer_row_no。
-- 誰能呼叫：只有其他定義者函式。
CREATE FUNCTION registry.co_owner_consent_for_contract_basis(p_org text, p_contract_id text, p_unit_id text) RETURNS jsonb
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
  v_counted := registry.co_owner_counted_rows(p_org, p_contract_id, registry.anchor_survivor(v_anchor), (v_basis ->> 'signer_row_no')::integer);
  IF cardinality(v_counted) > 0 THEN
    v_basis := registry.co_owner_consent_basis(p_org, p_unit_id, v_counted);
  END IF;
  RETURN v_basis || jsonb_build_object('_counted', cardinality(v_counted));
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_for_contract_basis(text, text, text) FROM PUBLIC;

-- 4.4 核對時的重驗。輸入：目標組織與同意書 ID（org.co_owner_consents 受 RLS 約束，p_org 必須等於 app.org_id）。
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
BEGIN
  SELECT c.* INTO v_c FROM org.co_owner_consents c WHERE c.id = p_consent_id AND c.org_id = p_org;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('problem', 'not_found');
  END IF;
  SELECT k.* INTO v_contract FROM org.contracts k WHERE k.id = v_c.contract_id AND k.org_id = p_org;
  IF NOT FOUND OR v_contract.contract_type <> 'lease' OR v_contract.property_id IS NULL THEN
    RETURN jsonb_build_object('problem', 'not_found');
  END IF;
  SELECT p.rental_unit_id, p.address INTO v_unit, v_address FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = p_org;
  IF v_contract.status <> 'draft' THEN
    RETURN jsonb_build_object('problem', 'contract_not_draft', 'contract_id', v_c.contract_id, 'kind', v_c.kind, 'seq', v_c.seq, 'address', v_address);
  END IF;
  v_basis := registry.co_owner_consent_basis(p_org, v_unit, ARRAY[]::integer[]);
  IF v_basis ->> 'status' <> 'evaluated' THEN
    RETURN jsonb_build_object('problem', CASE v_basis ->> 'status' WHEN 'not_applicable' THEN 'not_owner' ELSE v_basis ->> 'status' END,
                              'contract_id', v_c.contract_id, 'kind', v_c.kind, 'seq', v_c.seq, 'address', v_address);
  END IF;
  v_signer := (v_basis ->> 'signer_row_no')::integer;
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = v_unit;
  v_live := registry.co_owner_consent_live_rows(registry.anchor_survivor(v_anchor), v_c.covered_holders, v_c.covered_seqs);
  RETURN jsonb_build_object(
    'problem', CASE
                 WHEN EXISTS (SELECT 1 FROM unnest(v_live) AS u(n) WHERE u.n IS NULL) THEN 'rows_unmapped'
                 WHEN v_signer = ANY (v_live) THEN 'signer_row'
               END,
    'signer_row', v_signer, 'rows', to_jsonb(v_live),
    'contract_id', v_c.contract_id, 'kind', v_c.kind, 'seq', v_c.seq, 'address', v_address);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_recheck(text, text) FROM PUBLIC;

-- 5. 給送簽與屋主用 --------------------------------------------------------------------------------
-- 5.1 registry.check_co_owner_consent_for_contract：送簽前檢查共有人的同意門檻，同意書涵蓋的列由已核對的紀錄決定。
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

-- 5.2 registry.co_owner_consent_summary：屋主看到目前同意的人數與應有部分合計。
-- 誰能呼叫：app_rw。呼叫者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回什麼：status（not_applicable、no_roster、signer_not_on_roster、evaluated）。evaluated 時另回：
--   verified_count 已核對而且計入的共有人數（不含簽約人自己）、agreed_count 同意的人數（含簽約人）、total 所有權部的列數、
--   required_count 人數門檻、agreed_share 同意的應有部分合計 {num, den}、met 是否達標、share_over_half、share_over_two_thirds。
--   不回遮罩姓名、列號、候選的列與任何組織、節點、所有權部的 ID。其他共有人在不在平台上，回應逐位元相同。
-- 為什麼：屋主需要知道「已核對 N 位，合計應有部分 X，門檻 Y」。差距與候選名單（含遮罩姓名）由既有的送簽檢查提供，這裡不重複。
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
  v_basis    jsonb;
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
  v_basis := registry.co_owner_consent_for_contract_basis(v_org, p_contract_id, v_unit);
  IF v_basis ->> 'status' <> 'evaluated' THEN
    RETURN jsonb_build_object('status', v_basis ->> 'status');
  END IF;
  RETURN jsonb_build_object(
    'status', 'evaluated',
    'verified_count', (v_basis ->> '_counted')::integer,
    'agreed_count', (v_basis ->> 'agreed_count')::integer,
    'total', (v_basis ->> 'total')::integer,
    'required_count', (v_basis ->> 'required_count')::integer,
    'agreed_share', v_basis -> 'agreed_share',
    'met', (v_basis ->> 'met')::boolean,
    'share_over_half', (v_basis ->> 'share_over_half')::boolean,
    'share_over_two_thirds', (v_basis ->> 'share_over_two_thirds')::boolean);
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_consent_summary(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.co_owner_consent_summary(text) TO app_rw;

-- 6. 營運者函式 ------------------------------------------------------------------------------------
-- 四個函式都 GRANT 給 app_rw（應用程式只有這個角色），但函式自己檢查呼叫者必須是平台營運者。
-- 組織成員、承租人、業者與沒有 app.operator_id 的脈絡呼叫一律被拒（42501），app_rw 不能偽造營運者身分：
-- app.operator_id 與 app.ticket_id 由 withTx 的 operator 脈絡設定（與 registry.decide_ownership_check 相同的信任模型）。

-- 6.1 registry.co_owner_consent_review_item：審核台項目標頭。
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

-- 6.2 registry.preview_co_owner_consent：核對表單用的預覽。唯讀。
-- 誰能呼叫：app_rw，在目標組織的 operator 脈絡內（app.operator_id 是平台組織的成員，app.org_id 是登錄方組織）。其他被拒（42501）。
-- 回傳 jsonb：status（ok 或 not_found）。ok 時另回：
--   consent_id、contract_id、kind、seq、uploaded_at、resolution（NULL 是待核對，否則是事件的 outcome）、ended（是否已失效）、
--   problem（recheck 的結果，NULL 代表現在可以通過）、address（物件地址，核對「房屋門牌」用）、
--   entries（每一筆涵蓋的列：recorded_row_no 上傳當時的列號、current_row_no 現在的列號或 null、holder_masked、registration_seq、
--     share_num、share_den，share 取現在的所有權部，對不上是 null）。
-- 不回檔案 key 與 SHA-256。遮罩姓名是營運者本來就看得到的名單，核對時用來對照文件的簽名。
-- 不寫稽核事件（沒有讀原檔）。withTx 的 operator 脈絡已寫 operator.access。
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
    -- 合約已送簽、不是所有權人等：沒有現在的列號，entries 只回上傳當時的資料
    v_live := (SELECT jsonb_agg('null'::jsonb) FROM generate_series(1, cardinality(v_c.covered_row_nos)));
  END IF;
  SELECT r.id INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = registry.anchor_survivor((
           SELECT u.anchor_id FROM org.contracts k
             JOIN org.properties p ON p.id = k.property_id AND p.org_id = k.org_id
             JOIN registry.rental_units u ON u.id = p.rental_unit_id
            WHERE k.id = v_c.contract_id AND k.org_id = v_org))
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
    'consent_id', v_c.id, 'contract_id', v_c.contract_id, 'kind', v_c.kind, 'seq', v_c.seq, 'uploaded_at', v_c.uploaded_at,
    'resolution', (SELECT r.outcome FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_c.id),
    'ended', EXISTS (SELECT 1 FROM registry.co_owner_consent_endings n WHERE n.org_id = v_org AND n.consent_id = v_c.id),
    'problem', v_re -> 'problem',
    'address', v_re -> 'address',
    'entries', v_entries);
END
$$;
REVOKE ALL ON FUNCTION registry.preview_co_owner_consent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_co_owner_consent(text) TO app_rw;

-- 6.3 registry.decide_co_owner_consent：核對通過或退回。
-- 誰能呼叫：app_rw，在目標組織的 operator 脈絡內。非營運者被拒（42501）。判定人取自交易脈絡，沒有參數可以傳入。
-- 參數：p_verdict 是 verify 或 reject。
--   reject：p_reject_reason 必須是固定選項（見 2.），其他參數必須是 NULL。不收自由文字。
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
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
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
      INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by, reject_reason)
      VALUES (v_org, v_c.id, v_c.contract_id, v_c.seq, 'rejected', 'operator', v_op, p_reject_reason);
    EXCEPTION WHEN unique_violation THEN
      RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
      RETURN;
    END;
    UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'mismatch' WHERE r.id = v_item.id;
    PERFORM audit.append('co_owner_consent.reject', 'co_owner_consent', v_c.id,
                         jsonb_build_object('contract_id', v_c.contract_id, 'kind', v_c.kind, 'reason_code', p_reject_reason));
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
      (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by,
       template_version, check_template, check_sign_lease, check_sign_pii, check_no_id_number, grants_lease, period_start, period_end, scope_note)
    VALUES
      (v_org, v_c.id, v_c.contract_id, v_c.seq, 'verified', 'operator', v_op,
       p_template_version, p_is_template, p_sign_lease, p_sign_pii, p_no_id_number, v_grants, p_period_start, p_period_end, v_note);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_resolved'::text, NULL::text;
    RETURN;
  END;
  UPDATE registry.review_items r SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'match' WHERE r.id = v_item.id;
  PERFORM audit.append('co_owner_consent.verify', 'co_owner_consent', v_c.id,
                       jsonb_build_object('contract_id', v_c.contract_id, 'kind', v_c.kind, 'covered_count', cardinality(v_c.covered_row_nos),
                                          'template_version', p_template_version));
  RETURN QUERY SELECT 'verified'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_co_owner_consent(text, text, text, boolean, boolean, boolean, boolean, boolean, text, date, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_co_owner_consent(text, text, text, boolean, boolean, boolean, boolean, boolean, text, date, date, text) TO app_rw;

-- 6.4 registry.end_co_owner_consent：營運者記錄共有人撤回同意（通過之後失效）。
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
BEGIN
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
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
  SELECT k.* INTO v_contract FROM org.contracts k WHERE k.id = v_c.contract_id AND k.org_id = v_org;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::boolean;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO registry.co_owner_consent_endings (org_id, consent_id, contract_id, reason_code, requested_on, contract_status, ended_by)
    VALUES (v_org, v_c.id, v_c.contract_id, p_reason, p_requested_on, v_contract.status, v_op);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'already_ended'::text, NULL::boolean;
    RETURN;
  END;
  PERFORM audit.append('co_owner_consent.end', 'co_owner_consent', v_c.id,
                       jsonb_build_object('contract_id', v_c.contract_id, 'reason_code', p_reason, 'contract_status', v_contract.status));
  RETURN QUERY SELECT 'ended'::text, v_contract.status = 'completed';
END
$$;
REVOKE ALL ON FUNCTION registry.end_co_owner_consent(text, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.end_co_owner_consent(text, text, date) TO app_rw;

-- 7. 重新定義 0105 的上傳與撤下，與審核台佇列 -----------------------------------------------------------------
-- 與 0105 的差異各只有一處，其他行逐字相同（權限與簽名不變，CREATE OR REPLACE 保留 app_rw 的 EXECUTE）：
--   register_co_owner_consent：登記成功時在同交易建審核台項目。
--   withdraw_co_owner_consent：先寫稽核事件取得鏈的鎖，再鎖項目列、寫事件，並把項目結案（withdrawn）。鎖的順序同 decide 與 end（鏈，再項目列），所以撤下與營運者的判定不會死結。
-- 7.1 org.register_co_owner_consent：上傳
CREATE OR REPLACE FUNCTION org.register_co_owner_consent(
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
  v_anchor   text;
  v_survivor text;
  v_roster   registry.ownership_rosters;
  v_signer   integer;
  v_rows     jsonb;
  v_problem  text;
  v_seq      integer;
  v_nos      integer[];
  v_holders  text[];
  v_seqs     text[];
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

  -- 呼叫者組織是這個物件的已核對所有權人（與 registry.co_owner_consent_basis 相同的判斷）
  SELECT p.rental_unit_id INTO v_unit FROM org.properties p WHERE p.id = v_contract.property_id AND p.org_id = v_org;
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = v_unit;
  IF v_anchor IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  v_survivor := registry.anchor_survivor(v_anchor);
  IF NOT EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id = v_org AND registry.anchor_survivor(v.anchor_id) = v_survivor
  ) OR NOT registry.anchor_established(v_survivor) THEN
    RETURN QUERY SELECT 'not_owner'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 同一份合約同一時間只有一份待核對（唯一鍵與複合外鍵是第二道，見表的註解）
  IF EXISTS (
    SELECT 1 FROM org.co_owner_consents c
     WHERE c.contract_id = p_contract_id
       AND NOT EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = c.org_id AND r.consent_id = c.id)
  ) THEN
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 最新的所有權部（與 0099 取最新的方式相同）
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
    FROM registry.ownership_roster_links k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_roster.id AND k.org_id = v_org;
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

  SELECT coalesce(max(c.seq), 0) + 1 INTO v_seq FROM org.co_owner_consents c WHERE c.contract_id = p_contract_id;

  BEGIN
    INSERT INTO org.co_owner_consents
      (id, org_id, contract_id, seq, prev_seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs,
       object_key, sha256, byte_size, content_type, file_name, uploaded_by)
    VALUES
      (p_id, v_org, p_contract_id, v_seq, CASE WHEN v_seq = 1 THEN NULL ELSE v_seq - 1 END, p_kind, v_roster.id, v_nos, v_holders, v_seqs,
       p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, v_party);
  EXCEPTION WHEN unique_violation THEN
    -- 兩個上傳同時搶同一個序號：後到的看到對方，與 pending_exists 相同
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END;

  -- 審核台項目（0113）：項目 ID 與 subject 都是同意書 ID，payload 只放組織 ID 與合約 ID。只有這個函式建項目，
  -- 所以 app_rw 直接 INSERT 的同意書沒有項目，營運者無法核對它（decide_co_owner_consent 要求項目存在）。
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (p_id, 'co_owner_consent', 'co_owner_consent', p_id, jsonb_build_object('claimant_org_id', v_org, 'contract_id', p_contract_id));

  PERFORM audit.append('co_owner_consent.upload', 'co_owner_consent', p_id,
                       jsonb_build_object('contract_id', p_contract_id, 'kind', p_kind, 'covered_count', cardinality(v_nos), 'byte_size', p_byte_size));
  RETURN QUERY SELECT 'registered'::text, p_id, NULL::text;
END
$$;

REVOKE ALL ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) TO app_rw;

-- 7.2 org.withdraw_co_owner_consent：撤下待核對的同意書
CREATE OR REPLACE FUNCTION org.withdraw_co_owner_consent(p_consent_id text)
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

  -- 鎖的順序（0113）：營運者的 operator 脈絡一進交易就先寫 operator.access，鎖住組織自己的稽核鏈，之後才鎖項目列。
  -- 成員脈絡也必須先取稽核鏈的鎖，再鎖項目列，否則兩邊各拿一把等另一把，死結。所以先寫稽核事件，再鎖項目列、寫事件。
  -- 鎖到項目列之後發現別人已經先結案時，丟自訂的錯誤，由下面的 EXCEPTION 回復這個子交易：稽核事件與事件列都不留下，
  -- 回 not_pending。其他錯誤（含稽核函式自己的錯誤）照常往外丟。沒有項目的同意書（app_rw 直接 INSERT）不鎖，照常撤下。
  BEGIN
    PERFORM audit.append('co_owner_consent.withdraw', 'co_owner_consent', v_consent.id, jsonb_build_object('contract_id', v_consent.contract_id));
    PERFORM 1 FROM registry.review_items r WHERE r.id = v_consent.id AND r.type = 'co_owner_consent' AND r.payload ->> 'claimant_org_id' = v_org FOR UPDATE;
    IF EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = v_org AND r.consent_id = v_consent.id) THEN
      RAISE EXCEPTION '同意書已經有事件' USING ERRCODE = 'X0227';
    END IF;
    INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by)
    VALUES (v_org, v_consent.id, v_consent.contract_id, v_consent.seq, 'withdrawn', 'member', v_party);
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

-- 7.3 審核台佇列多列 co_owner_consent。與 0079 相同，只加一個 CASE 分支與一個 JOIN 條件。
-- 摘要只有登錄方組織名稱。簽名、授權與回傳形狀不變。
CREATE OR REPLACE FUNCTION registry.review_queue(p_status text DEFAULT 'open', p_limit int DEFAULT 200)
RETURNS TABLE (
  id           text,
  type         text,
  subject_type text,
  subject_id   text,
  status       text,
  created_at   timestamptz,
  resolved_at  timestamptz,
  resolution   text,
  summary      jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM registry.assert_operator();
  IF p_status NOT IN ('open', 'resolved') THEN
    RAISE EXCEPTION 'p_status 必須是 open 或 resolved' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, r.type, r.subject_type, r.subject_id, r.status, r.created_at, r.resolved_at, r.resolution,
         CASE r.type
           WHEN 'license' THEN jsonb_build_object(
             'entity_name', e.name, 'tax_id', e.tax_id, 'entity_type', e.entity_type,
             'kind', l.kind, 'permit_no', l.permit_no, 'state', l.state)
           WHEN 'entity_claim' THEN jsonb_build_object(
             'entity_name', e.name, 'tax_id', e.tax_id, 'entity_type', e.entity_type,
             'kinds', r.payload -> 'kinds')
           WHEN 'certificate' THEN jsonb_build_object(
             'party_name', pa.display_name, 'certificate_kind', pr.certificate_kind, 'state', pr.state)
           WHEN 'employment' THEN jsonb_build_object(
             'party_name', pa2.display_name, 'certificate_kind', em.certificate_kind, 'entity_name', e2.name,
             'state', em.state, 'consent_required', em.consent_required)
           WHEN 'consent' THEN jsonb_build_object(
             'party_name', pa2.display_name, 'certificate_kind', em.certificate_kind, 'entity_name', e2.name,
             'state', em.state, 'consent_required', em.consent_required)
           WHEN 'anchor_collision' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name)
           WHEN 'anchor_collision_limit' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'limit', r.payload -> 'limit', 'hits', r.payload -> 'hits')
           WHEN 'leasing_authority' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name,
             'held', coalesce((r.payload ->> 'held')::boolean, false))
           WHEN 'co_owner_consent' THEN jsonb_build_object('claimant_org_name', oc.name)
           WHEN 'anchor_rekey' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name)
           ELSE '{}'::jsonb
         END
    FROM registry.review_items r
    LEFT JOIN registry.practice_licenses l ON r.type = 'license' AND l.id = r.subject_id
    LEFT JOIN registry.practice_entities e ON e.id = CASE r.type WHEN 'license' THEN l.entity_id WHEN 'entity_claim' THEN r.subject_id END
    LEFT JOIN registry.practitioners pr ON r.type = 'certificate' AND pr.id = r.subject_id
    LEFT JOIN control.parties pa ON pa.id = pr.party_id
    LEFT JOIN registry.practitioner_employments em ON r.type IN ('employment', 'consent') AND em.id = r.subject_id
    LEFT JOIN registry.practitioners pr2 ON pr2.id = em.practitioner_id
    LEFT JOIN control.parties pa2 ON pa2.id = pr2.party_id
    LEFT JOIN registry.practice_entities e2 ON e2.id = em.entity_id
    LEFT JOIN control.orgs oc ON r.type IN ('anchor_collision', 'anchor_collision_limit', 'leasing_authority', 'anchor_rekey', 'co_owner_consent')
           AND oc.id = r.payload ->> 'claimant_org_id'
    LEFT JOIN registry.areas ar ON r.type IN ('anchor_collision', 'leasing_authority', 'anchor_rekey')
           AND ar.city_code = r.payload #>> '{claimed_key,city_code}' AND ar.town_code = r.payload #>> '{claimed_key,town_code}'
    LEFT JOIN registry.sections se ON r.type IN ('anchor_collision', 'leasing_authority', 'anchor_rekey')
           AND se.city_code = r.payload #>> '{claimed_key,city_code}' AND se.town_code = r.payload #>> '{claimed_key,town_code}'
           AND se.code = r.payload #>> '{claimed_key,section_code}'
   WHERE r.status = p_status
     AND (r.type <> 'license' OR l.permit_no IS NOT NULL)
   ORDER BY CASE WHEN p_status = 'open' THEN r.created_at END ASC,
            CASE WHEN p_status = 'resolved' THEN r.resolved_at END DESC,
            r.id
   LIMIT least(greatest(p_limit, 1), 500);
END
$$;

-- 8. org.list_co_owner_consents：多回退回原因碼、失效原因碼、結案時間與期間 --------------------------------------
-- 回傳形狀改變，所以先 DROP 再建立。誰能呼叫與 0105 相同：app_rw，上傳者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。
-- status：沒有事件是 pending_review，有失效事件是 ended（優先），否則是事件的 outcome（withdrawn、verified、rejected）。
-- reject_reason：退回時的固定原因碼，其他狀態是 NULL。ended_reason：失效時的固定原因碼。resolved_at：事件時間。
-- period_start、period_end：通過時記下的期間（營運者從文件抄的日期，沒有寫是 NULL）。
-- 不回範圍備註（scope_note）、範本版本、核對勾選、營運者 ID、object_key、SHA-256、遮罩姓名、登記次序與所有權部 ID。
DROP FUNCTION org.list_co_owner_consents(text);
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
  RETURN QUERY
    SELECT c.id, c.seq, c.kind,
           CASE WHEN n.consent_id IS NOT NULL THEN 'ended' ELSE coalesce(r.outcome, 'pending_review') END::text,
           c.covered_row_nos, c.content_type, c.byte_size, c.file_name, c.uploaded_at,
           r.reject_reason, n.reason_code, r.resolved_at, r.period_start, r.period_end
      FROM org.co_owner_consents c
      LEFT JOIN registry.co_owner_consent_resolutions r ON r.org_id = c.org_id AND r.consent_id = c.id
      LEFT JOIN registry.co_owner_consent_endings n ON n.org_id = c.org_id AND n.consent_id = c.id
     WHERE c.org_id = v_org AND c.contract_id = p_contract_id
     ORDER BY c.seq DESC;
END
$$;

REVOKE ALL ON FUNCTION org.list_co_owner_consents(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.list_co_owner_consents(text) TO app_rw;

-- 9. 已經待核對的同意書補上審核台項目 ---------------------------------------------------------------
-- 0105 到 0113 之間上傳而且還沒有事件的同意書，沒有項目，營運者看不到。逐組織補上。
-- org.co_owner_consents 有 FORCE RLS，所以每個組織先設 app.org_id（交易內有效，結束時還原）。
-- 直接 INSERT 而沒有經過上傳函式的列也會被補上項目。這沒有安全問題：營運者核對時自己重驗涵蓋的列，並且讀原檔確認內容。
DO $$
DECLARE
  v_org text;
BEGIN
  FOR v_org IN SELECT o.id FROM control.orgs o LOOP
    PERFORM set_config('app.org_id', v_org, true);
    INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
    SELECT c.id, 'co_owner_consent', 'co_owner_consent', c.id, jsonb_build_object('claimant_org_id', c.org_id, 'contract_id', c.contract_id)
      FROM org.co_owner_consents c
     WHERE c.org_id = v_org
       AND NOT EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = c.org_id AND r.consent_id = c.id)
       AND NOT EXISTS (SELECT 1 FROM registry.review_items i WHERE i.id = c.id);
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;
