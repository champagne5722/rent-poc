-- 業者主辦的合約計入共有人的同意書（MIL-227 資料段二丙，民法第 820 條第 1 項，個資法第 8、9、19 條）。
-- 由 runner 以 app_owner 執行。編號 0129：0128 是 origin/dev 的最後一支。
-- 這是安全相關的 migration：它讓業者的函式進屋主組織的脈絡讀同意書，並讓同意書綁到申請。
--
-- 背景：共有的物件由業者主辦合約（委託管理、包租、代管的租賃）時，registry.practice_co_owner_consent_met 傳空陣列，
-- 不計入共有人的同意書（0101）。簽約的屋主持分不足第 820 條第 1 項的門檻時，送簽永遠被擋，沒有出口。
-- 只改那一行不夠。三個缺口：
--   1. 同意書只能綁合約（0105 的 contract_id），業者主辦的合約屬於業者組織，屋主組織寫不出指向它的列。
--   2. 同意書留在屋主組織（RLS org_isolation），業者的脈絡讀不到，而且會靜默回空陣列。
--   3. 營運者的核對、撤下、讀原檔、失效都以合約為前提。
--
-- 這一段做什麼：
--   1. 同一張表加一種綁定：org.co_owner_consents 加 request_id 與 rental_unit_id，contract_id 改可為空，CHECK 限定恰好一種綁定。
--      產生欄位 subject_id（合約 ID，或「申請 ID:租賃單位 ID」）取代 contract_id 當序號鏈的鍵。
--      事件表 registry.co_owner_consent_resolutions 同樣放寬，失效表 registry.co_owner_consent_endings 同樣放寬（沒有序號鏈，不需要 subject_id）。
--   2. 規則只有一份。計入、核對、期間、撤回的規則，合約版本與申請版本共用內部函式：
--      registry.co_owner_counted_rows_for_subject（計入的列）、registry.co_owner_consent_for_subject_basis（門檻）、
--      org.register_co_owner_consent_core（上傳的檢查與寫入）。0113 的合約版本改成薄的包裝。第 820 條的算法不改。
--   3. 屋主端的申請版本：org.register_request_co_owner_consent、org.list_request_co_owner_consents、registry.request_co_owner_consent_summary。
--      撤下與讀原檔沿用 org.withdraw_co_owner_consent、org.read_co_owner_consent_file（以同意書 ID 為鍵，不依合約）。
--   4. 營運者的 recheck、preview、decide、end 依同意書列的綁定分支。審核項目的種類不變，payload 多 request_id 與 rental_unit_id。
--   5. 重新定義 registry.practice_co_owner_consent_met（簽名不變）：沒達標時進屋主組織的脈絡算計入的列，再還原，只回布林。
--      STABLE 改 VOLATILE（它呼叫 set_config）。
--
-- 信任模型（同 0113，三條仍然成立）：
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

-- 1. 表：同意書加一種綁定 -------------------------------------------------------------------------
ALTER TABLE org.co_owner_consents ALTER COLUMN contract_id DROP NOT NULL;
ALTER TABLE org.co_owner_consents
  ADD COLUMN request_id      text,
  ADD COLUMN rental_unit_id  text,
  ADD COLUMN subject_id      text GENERATED ALWAYS AS (coalesce(contract_id, request_id || ':' || rental_unit_id)) STORED;
ALTER TABLE org.co_owner_consents ALTER COLUMN subject_id SET NOT NULL;
ALTER TABLE org.co_owner_consents
  ADD CONSTRAINT co_owner_consents_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL)),
  ADD CONSTRAINT co_owner_consents_request_ids CHECK (
    request_id IS NULL
    OR (request_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$' AND rental_unit_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$')),
  ADD CONSTRAINT co_owner_consents_subject_seq_key UNIQUE (org_id, subject_id, seq);

-- 事件表：同樣放寬。subject_id 是產生欄位，所以不需要回填（加產生欄位是重寫表，不觸發只增不改的觸發器）。
ALTER TABLE registry.co_owner_consent_resolutions ALTER COLUMN contract_id DROP NOT NULL;
ALTER TABLE registry.co_owner_consent_resolutions
  ADD COLUMN request_id      text,
  ADD COLUMN rental_unit_id  text,
  ADD COLUMN subject_id      text GENERATED ALWAYS AS (coalesce(contract_id, request_id || ':' || rental_unit_id)) STORED;
ALTER TABLE registry.co_owner_consent_resolutions ALTER COLUMN subject_id SET NOT NULL;
ALTER TABLE registry.co_owner_consent_resolutions
  ADD CONSTRAINT co_owner_consent_resolutions_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL)),
  ADD CONSTRAINT co_owner_consent_resolutions_subject_seq_key UNIQUE (org_id, subject_id, seq);

-- 失效表：沒有序號鏈，只放寬欄位。對申請目標，contract_status 記申請的狀態（固定字串 request_<狀態>）。
ALTER TABLE registry.co_owner_consent_endings ALTER COLUMN contract_id DROP NOT NULL;
ALTER TABLE registry.co_owner_consent_endings
  ADD COLUMN request_id      text,
  ADD COLUMN rental_unit_id  text;
ALTER TABLE registry.co_owner_consent_endings
  ADD CONSTRAINT co_owner_consent_endings_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL));

-- 序號鏈改以 subject_id 為鍵：舊的外鍵與唯一鍵以 contract_id 為鍵，對申請目標（contract_id 為空）不檢查，所以換掉。
-- 屋主路徑的 (org_id, contract_id) → org.contracts 外鍵不動，所以草稿合約有同意書時仍然擋刪合約。
ALTER TABLE org.co_owner_consents DROP CONSTRAINT co_owner_consents_prev_resolved;
ALTER TABLE registry.co_owner_consent_resolutions DROP CONSTRAINT co_owner_consent_resolutions_org_id_contract_id_seq_fkey;
ALTER TABLE registry.co_owner_consent_resolutions DROP CONSTRAINT co_owner_consent_resolutions_org_id_contract_id_seq_key;
ALTER TABLE org.co_owner_consents DROP CONSTRAINT co_owner_consents_org_id_contract_id_seq_key;
ALTER TABLE registry.co_owner_consent_resolutions
  ADD CONSTRAINT co_owner_consent_resolutions_subject_fkey
  FOREIGN KEY (org_id, subject_id, seq) REFERENCES org.co_owner_consents (org_id, subject_id, seq);
ALTER TABLE org.co_owner_consents
  ADD CONSTRAINT co_owner_consents_prev_resolved
  FOREIGN KEY (org_id, subject_id, prev_seq) REFERENCES registry.co_owner_consent_resolutions (org_id, subject_id, seq);

-- 防呆：確認沒有以 contract_id 為鍵的唯一鍵或外鍵留在兩張表上（只剩 (org_id, contract_id) → org.contracts）。
DO $$
DECLARE
  v_left text;
BEGIN
  SELECT string_agg(c.conname, '、') INTO v_left
    FROM pg_constraint c
   WHERE c.conrelid IN ('org.co_owner_consents'::regclass, 'registry.co_owner_consent_resolutions'::regclass)
     AND c.contype IN ('u', 'f')
     AND (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'contract_id') = ANY (c.conkey)
     AND NOT (c.contype = 'f' AND c.confrelid = 'org.contracts'::regclass);
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION '以 contract_id 為鍵的限制還在：%', v_left;
  END IF;
END
$$;

-- 2. 內部函式：綁定的共用小工具 ----------------------------------------------------------------------
-- 2.1 稽核與審核項目的綁定欄位：合約只放 contract_id，申請只放 request_id 與 rental_unit_id。只有 ID。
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

-- 2.2 申請現在能不能收同意書（申請版本的「合約是草稿」）。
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
     OR registry.mandate_request_status_at(v_r.status, v_r.link_expires_at, v_r.submitted_at, v_r.accepted_at, v_r.contract_sent_at, now()) <> 'accepted' THEN
    RETURN 'not_open';
  END IF;
  RETURN 'open';
END
$$;
REVOKE ALL ON FUNCTION registry.co_owner_request_state(text, text, text) FROM PUBLIC;

-- 3. 內部函式：計入的列與門檻，以 subject_id 為鍵 ------------------------------------------------------
-- 3.1 co_owner_counted_rows_for_subject：0113 的 co_owner_counted_rows 的本體，鍵從 contract_id 改成 subject_id。
-- 取該目標序號最大、營運者寫的通過事件的那一份同意書。計入必須同時成立（規則同 0113，合約與申請共用這一份）：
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

-- 3.2 co_owner_counted_rows：合約版本，簽名不變。合約同意書的 subject_id 就是合約 ID。
CREATE OR REPLACE FUNCTION registry.co_owner_counted_rows(p_org text, p_contract_id text, p_survivor text, p_signer_row integer) RETURNS integer[]
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN registry.co_owner_counted_rows_for_subject(p_org, p_contract_id, p_survivor, p_signer_row);
END
$$;

-- 3.3 co_owner_consent_for_subject_basis：0113 的 co_owner_consent_for_contract_basis 的本體。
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

CREATE OR REPLACE FUNCTION registry.co_owner_consent_for_contract_basis(p_org text, p_contract_id text, p_unit_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN registry.co_owner_consent_for_subject_basis(p_org, p_contract_id, p_unit_id);
END
$$;

-- 3.4 co_owner_consent_summary_of：屋主端合計的形狀（0113 的 5.2）。合約版本與申請版本共用。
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

-- 3.5 registry.co_owner_consent_summary：合約版本改用 summary_of。回傳形狀與 0113 逐位元相同。
CREATE OR REPLACE FUNCTION registry.co_owner_consent_summary(p_contract_id text) RETURNS jsonb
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

-- 3.6 registry.request_co_owner_consent_summary：申請版本。屋主端看到目前同意的人數與應有部分合計。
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

-- 4. 營運者的重驗與預覽：依同意書列的綁定分支 --------------------------------------------------------
-- 4.1 co_owner_consent_recheck（重建 0113 的 4.4）。合約目標：與 0113 逐行相同的檢查。
--   申請目標：申請必須現在是 p_org 的、含這個單位、已接受而且合約尚未送出（co_owner_request_state），否則 problem 是 request_not_open。
--   兩種目標之後走同一段：co_owner_consent_basis、惰性對應、簽約人那一列。
-- problem 是 NULL（可以通過）或下列之一，優先順序依序：
--   not_found、contract_not_draft（合約）、request_not_open（申請）、not_owner、no_roster、signer_not_on_roster、rows_unmapped、signer_row。
-- 另回 unit_id、signer_row、rows、contract_id、request_id、rental_unit_id、kind、seq、address。
--   address：合約是物件地址，申請是租賃單位的存續錨點的地址（營運者核對「房屋門牌」用）。
-- 不信任同意書列的任何欄位當作結論：request_id 與 rental_unit_id 只當作鑰匙，申請是不是現在有效由 co_owner_request_state 判斷。
-- 誰能呼叫：只有其他定義者函式。
CREATE OR REPLACE FUNCTION registry.co_owner_consent_recheck(p_org text, p_consent_id text) RETURNS jsonb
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

-- 4.2 registry.preview_co_owner_consent（重建 0113 的 6.2）。與 0113 的差異：
--   1. 所有權部的來源從 recheck 回的 unit_id 取（合約與申請共用），不再自己走合約與物件。
--   2. 回傳多 request_id 與 rental_unit_id（申請目標有值，合約目標是 null），contract_id 在申請目標是 null。
-- 其他行為、誰能呼叫與不回的欄位同 0113。
CREATE OR REPLACE FUNCTION registry.preview_co_owner_consent(p_consent_id text) RETURNS jsonb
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

-- 5. 營運者的判定與失效、屋主的撤下與讀原檔 ---------------------------------------------------------------
-- 與 0113 的差異各只有三處，其他行逐字相同（簽名與權限不變，CREATE OR REPLACE 保留 app_rw 的 EXECUTE）：
--   1. 寫事件時帶綁定欄位（contract_id、request_id、rental_unit_id）。表的 CHECK 限定恰好一種綁定。
--   2. 稽核 payload 的綁定欄位經 registry.co_owner_consent_ref：合約只放 contract_id（與 0113 相同），申請只放 request_id 與 rental_unit_id。
--   3. end 的「合約」改成依綁定取合約或申請的狀態。

-- 5.1 registry.decide_co_owner_consent：核對通過或退回。誰能呼叫、參數與回傳同 0113 的 6.3。重驗由 co_owner_consent_recheck 負責，
--   多一個重驗問題碼 request_not_open（申請不是已接受，或合約已送出）。
CREATE OR REPLACE FUNCTION registry.decide_co_owner_consent(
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

-- 5.2 registry.end_co_owner_consent：營運者記錄共有人撤回同意。誰能呼叫、參數與回傳同 0113 的 6.4。
--   合約目標：contract_status 記合約的狀態，after_signing 是合約已簽約（completed）。
--   申請目標：contract_status 記 request_<申請的資料庫狀態>，after_signing 是申請已完成（合約已送出）。
--   申請不是 p_org 的（含不存在）回 not_found。失效之後不再計入門檻，不論申請現在是什麼狀態。
CREATE OR REPLACE FUNCTION registry.end_co_owner_consent(p_consent_id text, p_reason text, p_requested_on date)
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

-- 5.3 org.withdraw_co_owner_consent：撤下待核對的同意書。誰能呼叫、鎖的順序與回傳同 0113 的 7.2。
--   以同意書 ID 為鍵，不依合約，所以申請目標同樣適用。事件帶綁定欄位，稽核 payload 的綁定欄位經 co_owner_consent_ref。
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

  -- 鎖的順序（0113）：先寫稽核事件取得組織自己的稽核鏈的鎖，再鎖項目列，最後寫事件。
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

-- 5.4 org.read_co_owner_consent_file：讀原檔。誰能呼叫與回傳同 0105 的 6，稽核 payload 的綁定欄位經 co_owner_consent_ref。
CREATE OR REPLACE FUNCTION org.read_co_owner_consent_file(p_consent_id text)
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

-- 6. 上傳：共用的核心，合約版本與申請版本各有自己的前置檢查 ---------------------------------------------------
-- 6.1 org.register_co_owner_consent_core：0113 的 7.1 從「呼叫者組織是這個物件的已核對所有權人」起的本體。
-- 前置檢查（呼叫者是成員、目標存在而且現在能收同意書）由兩個入口各自做，之後都走這一份，所以所有權、待核對、所有權部、
-- 簽約人的列、涵蓋的列、快照、序號、審核項目與稽核事件的規則只有一份。
-- 參數：p_contract_id 與 p_request_id 恰好一個有值。p_unit_id 是用來找所有權部的租賃單位：合約是物件的單位，申請是上傳指定的單位。
--   p_request_id 有值時，p_unit_id 就是 rental_unit_id。
-- 回傳與 0105 相同：registered、not_found、not_owner、pending_exists、no_roster、signer_not_on_roster、rows_invalid。
-- 誰能呼叫：只有 org.register_co_owner_consent 與 org.register_request_co_owner_consent。app_rw 與 PUBLIC 沒有 EXECUTE。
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

  -- 同一個目標同一時間只有一份待核對（唯一鍵與複合外鍵是第二道）
  IF EXISTS (
    SELECT 1 FROM org.co_owner_consents c
     WHERE c.subject_id = v_subject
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

-- 6.2 org.register_co_owner_consent：合約版本。誰能呼叫、參數與回傳同 0105。
--   前置檢查（成員、合約是自己組織的租賃草稿）與 0113 逐行相同，之後交給核心。屋主路徑的行為不變。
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

-- 6.3 org.register_request_co_owner_consent：申請版本。屋主組織為業者主辦的申請上傳同意書。
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是這個組織的 admin 或 staff（函式自己查 control.org_memberships）。
--   平台營運者不能呼叫。申請必須是呼叫者組織（owner_org_id）的：別人的申請與不存在的申請，業者與別的屋主組織呼叫，回應逐位元相同。
-- 回傳（不丟錯，讓呼叫端刪掉剛寫的檔）：outcome 是下列之一，detail 只在 rows_invalid 時有值：
--   registered 成功。
--   not_found 申請不存在、不是呼叫者組織的、或不含這個租賃單位。三種情形的回應相同。
--   not_open 申請不是已接受（待業者接受、已結束、已失效、已完成），或合約已送出。
--   not_owner、pending_exists、no_roster、signer_not_on_roster、rows_invalid：同 org.register_co_owner_consent（共用核心）。
-- 為什麼：同意書留在屋主組織，業者讀不到。申請已接受而且合約尚未送出時，屋主才有出口補同意書。
--   告知同意不在這裡檢查（同 0105）：TypeScript 的上傳流程在寫檔之前先查。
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

-- 7. 列出同意書 -----------------------------------------------------------------------------------------
-- 7.1 org.co_owner_consent_rows_of：列出一個目標（subject_id）的同意書與狀態，新的在前。0113 的 8 的查詢本體，合約版本與申請版本共用。
-- 誰能呼叫：只有 org.list_co_owner_consents 與 org.list_request_co_owner_consents。app_rw 與 PUBLIC 沒有 EXECUTE。
-- p_org 必須等於 app.org_id（org.co_owner_consents 受 RLS 約束）。狀態與不回的欄位同 0113 的 8。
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

-- 7.2 org.list_co_owner_consents：合約版本。誰能呼叫、參數與回傳同 0113 的 8。
CREATE OR REPLACE FUNCTION org.list_co_owner_consents(p_contract_id text)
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

-- 7.3 org.list_request_co_owner_consents：申請版本。誰能呼叫同合約版本：app_rw，上傳者組織的 admin 或 staff，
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

-- 8. 業者的判定：計入屋主的同意書 ------------------------------------------------------------------------
-- registry.practice_co_owner_consent_met（重建 0101 的 6）。簽名、授權與「只回布林」不變。
-- 與 0101 的差異：
--   1. 驗證呼叫者的條件與 0101 逐行相同（業者是申請的 practice_org_id、申請對這個單位有效，或是業者因這份申請建的分租單位）。
--   2. 先用 0101 的方式算：屋主自己的持分。no_roster 回 true，evaluated 而且 met 回 true。
--   3. evaluated 而且沒達標時，進屋主組織的脈絡讀屋主上傳、營運者核對通過的同意書涵蓋的列，再還原脈絡。計入的列非空時，
--      用它再算一次門檻（co_owner_consent_basis，第 820 條的算法不變）。
--   4. 同意書綁的單位：p_unit_id 是申請含的單位就用它。業者建的分租單位沒有自己的同意書，用申請含的、同一個存續錨點的單位的同意書
--      （共有人的所有權部記在錨點上，同一個錨點下的單位算出的結果相同）。
--   5. STABLE 改 VOLATILE：函式呼叫 set_config。呼叫端只有 TypeScript 的 SQL 與滲透登記，沒有索引、IMMUTABLE 函式或其他函式依賴 STABLE。
-- 脈絡切換：只在這個函式內，只進 v_owner（由申請決定，呼叫者不能傳入），只包住 co_owner_counted_rows_for_subject 那一個呼叫，
--   之後立刻還原成呼叫前的值。切換與還原之間沒有 EXCEPTION 區塊：中途丟錯時，錯誤往外丟，整個交易（或呼叫端的子交易）回復，
--   set_config(…, true) 的交易內設定隨之回復，不會留在屋主的脈絡。
--   函式不取平台鏈與鍵的鎖。
-- 回什麼：只有 true 或 false。業者讀不到姓名、持分、人數、差距、檔名、狀態，也讀不到屋主有沒有上傳。
CREATE OR REPLACE FUNCTION registry.practice_co_owner_consent_met(p_request_id text, p_unit_id text) RETURNS boolean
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
