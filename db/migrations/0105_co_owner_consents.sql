-- 共有人同意書的上傳與保存（MIL-227 資料段一，民法第 820 條第 1 項，個資法第 8、9、19 條）。
-- 由 runner 以 app_owner 執行。編號 0105：0101 給 MIL-210 資料段二，0104 預留給另一張票。
-- 這是安全相關的 migration：同意書有第三人（其他共有人）的姓名與簽名。
--
-- 情境：王先生與弟弟各持有二分之一，王先生一個人送簽會被擋下（0099）。他請弟弟簽一張紙本同意書，拍照或掃描後上傳，
-- 並選這份同意書涵蓋所有權部的哪幾列。平台營運者核對通過後，這份同意計入門檻（資料段二）。這一段只做「上傳、保存、讀原檔、撤下」。
--
-- 這一段做什麼：
--   1. org.co_owner_consents：同意書。每次上傳一列，只增不改。涵蓋的列用三個等長的陣列記（列號、遮罩姓名、登記次序）。
--   2. registry.co_owner_consent_resolutions：同意書不再待核對的事件（撤下、之後的通過與退回）。只經定義者函式寫入，app_rw 沒有任何權限。
--   3. 純函式 registry.co_owner_covered_rows_problem：涵蓋的列的檢查。TypeScript 有同一份（src/lib/co-owner-consent/rules.ts），兩邊跑同一份案例表。
--   4. 四個 app_rw 能執行的定義者函式：上傳、撤下、讀原檔、列出。
--
-- 這一段不做（資料段二）：營運者核對、審核項目的型別、通過的同意計入門檻、所有權部改變後的失效。
-- 不蒐集其他共有人的 email 與電話（P2）：表沒有這類欄位。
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
--   3. 資料段二的核對函式必須自己重驗（涵蓋的列在最新所有權部上、不含簽約人自己的列），不得信任表內欄位。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 同意書只屬於上傳者組織（RLS org_isolation）。同一個物件的其他共有人、承租人、業者、別的組織讀不到，也不知道有沒有上傳。
--   2. 上傳函式只讀簽約人自己組織的對應（ownership_roster_links 的 org_id = 呼叫者），不讀其他列有沒有對應到平台上的組織。
--      所以涵蓋的列有沒有人在平台上，回應逐位元相同。
--   3. 這個 migration 不新增任何給承租人或業者的函式。
--   4. 稽核事件的 payload 只放 ID 與數量，不放姓名與檔名。

-- 1. 純函式：涵蓋的列的檢查 -----------------------------------------------------------------------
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
-- 誰能呼叫：表的 CHECK 以寫入者的權限執行它，所以 app_rw 要有 EXECUTE。它是純函式，不讀任何表，也不是定義者函式。
REVOKE ALL ON FUNCTION org.co_owner_row_nos_wellformed(integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.co_owner_row_nos_wellformed(integer[]) TO app_rw;

-- 2. org.co_owner_consents：同意書 -------------------------------------------------------------------
-- roster_id：上傳當下的最新所有權部。covered_*：涵蓋的列，三個陣列等長。遮罩姓名與登記次序是上傳當下的快照，
--   所有權部換新後用它們對應（T5，MIL-225 的 ownership_change_plan 同樣的規則）。
-- kind：consent_letter 同意書，management_agreement 共有人之間的管理約定（L5：只有明文授權簽約人出租這個租賃單位才算達標，營運者核對）。
-- object_key 與 sha256 不給 app_rw 讀。covered_holders、covered_seqs 與 roster_id 也不給：它們是核對與對應用的內部欄位，
--   上傳者要看自己選了哪幾列，用 covered_row_nos 對照他讀得到的所有權部。
CREATE TABLE org.co_owner_consents (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  contract_id      text NOT NULL,
  seq              integer NOT NULL CHECK (seq >= 1),
  prev_seq         integer,
  kind             text NOT NULL CHECK (kind IN ('consent_letter', 'management_agreement')),
  roster_id        text NOT NULL CHECK (roster_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  covered_row_nos  integer[] NOT NULL CHECK (org.co_owner_row_nos_wellformed(covered_row_nos)),
  covered_holders  text[] NOT NULL,
  covered_seqs     text[] NOT NULL,
  object_key       text NOT NULL,
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size        bigint NOT NULL CHECK (byte_size >= 1 AND byte_size <= 10485760),
  content_type     text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  file_name        text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  uploaded_by      text NOT NULL CHECK (uploaded_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, contract_id, seq),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  CONSTRAINT co_owner_consents_seq_chain CHECK ((seq = 1 AND prev_seq IS NULL) OR (seq > 1 AND prev_seq = seq - 1)),
  CONSTRAINT co_owner_consents_arrays_match CHECK (
    cardinality(covered_holders) = cardinality(covered_row_nos) AND cardinality(covered_seqs) = cardinality(covered_row_nos)),
  -- key 以 org/<org_id>/co-owner-consents/ 開頭：組織前綴由資料庫保證（同 org.ownership_submissions）
  CONSTRAINT co_owner_consents_key_has_org CHECK (starts_with(object_key, 'org/' || org_id || '/co-owner-consents/'))
);

REVOKE ALL ON org.co_owner_consents FROM PUBLIC, app_rw;
GRANT INSERT ON org.co_owner_consents TO app_rw;
GRANT SELECT (id, org_id, contract_id, seq, kind, covered_row_nos, byte_size, content_type, file_name, uploaded_at)
  ON org.co_owner_consents TO app_rw;

ALTER TABLE org.co_owner_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.co_owner_consents FORCE  ROW LEVEL SECURITY;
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

-- 3. registry.co_owner_consent_resolutions：同意書不再待核對的事件 ------------------------------------
-- outcome：withdrawn 上傳者撤下（這一段寫）。verified 通過、rejected 退回（資料段二寫）。一份同意書最多一個事件。
-- 之後「通過後失效（ended）」是另一種事件，由資料段二另建表，因為它發生在 verified 之後。
-- resolver_kind：member 是上傳者組織的成員，operator 是平台營運者。resolved_by 是成員的 party ID 或營運者的 user ID。
-- 只經定義者函式寫入。app_rw 沒有任何權限。
CREATE TABLE registry.co_owner_consent_resolutions (
  org_id        text NOT NULL,
  consent_id    text NOT NULL,
  contract_id   text NOT NULL,
  seq           integer NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('withdrawn', 'verified', 'rejected')),
  resolver_kind text NOT NULL CHECK (resolver_kind IN ('member', 'operator')),
  resolved_by   text NOT NULL CHECK (resolved_by ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  resolved_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, consent_id),
  UNIQUE (org_id, contract_id, seq),
  FOREIGN KEY (org_id, consent_id) REFERENCES org.co_owner_consents (org_id, id),
  FOREIGN KEY (org_id, contract_id, seq) REFERENCES org.co_owner_consents (org_id, contract_id, seq)
);
REVOKE ALL ON registry.co_owner_consent_resolutions FROM PUBLIC, app_rw;

-- 前一份必須已有事件，才能上傳下一份（同一份合約同一時間只有一份待核對）
ALTER TABLE org.co_owner_consents
  ADD CONSTRAINT co_owner_consents_prev_resolved
  FOREIGN KEY (org_id, contract_id, prev_seq) REFERENCES registry.co_owner_consent_resolutions (org_id, contract_id, seq);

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

-- 4. org.register_co_owner_consent：上傳 ---------------------------------------------------------------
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
--   簽約人的列用活的對應找（與 0099 的 co_owner_consent_basis 相同）。函式不讀其他列的對應，所以其他共有人在不在平台上，回應逐位元相同。
-- 稽核 payload 只放合約 ID、種類、涵蓋的列數與檔案大小。
-- 告知同意不在這裡檢查：org.consent_records 的政策只給 app_rw，定義者函式（app_owner）讀不到。
--   告知（co_owner_consent_pii）的檢查在 TypeScript 的上傳流程，寫檔之前先查最新一筆同意紀錄是同意而且是目前版本。
-- audit.append 對 app_owner 的授權在 0079 已經做了。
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

  PERFORM audit.append('co_owner_consent.upload', 'co_owner_consent', p_id,
                       jsonb_build_object('contract_id', p_contract_id, 'kind', p_kind, 'covered_count', cardinality(v_nos), 'byte_size', p_byte_size));
  RETURN QUERY SELECT 'registered'::text, p_id, NULL::text;
END
$$;

REVOKE ALL ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.register_co_owner_consent(text, text, text, jsonb, text, text, bigint, text, text) TO app_rw;

-- 5. org.withdraw_co_owner_consent：撤下待核對的同意書 -----------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是這個組織的 admin 或 staff。平台營運者不能呼叫。
-- 回傳：outcome 是 withdrawn（成功）、not_found（同意書不存在或不是呼叫者組織的，兩者相同）或 not_pending（已有事件：已撤下、通過或退回）。
--   成功時 object_key 是要刪的檔案 key，由呼叫端在提交後刪 FileStore 的檔（個資不再有用途時不保留）。
-- 為什麼：只有待核對的同意書能撤下。通過的同意不能由上傳者撤回（L4：第一階段不做撤回同意的流程，已通過的由營運者標失效）。
--   事件寫在 registry 表，原列不動。同交易寫稽核事件 co_owner_consent.withdraw，payload 只放合約 ID。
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

  BEGIN
    INSERT INTO registry.co_owner_consent_resolutions (org_id, consent_id, contract_id, seq, outcome, resolver_kind, resolved_by)
    VALUES (v_org, v_consent.id, v_consent.contract_id, v_consent.seq, 'withdrawn', 'member', v_party);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END;
  PERFORM audit.append('co_owner_consent.withdraw', 'co_owner_consent', v_consent.id, jsonb_build_object('contract_id', v_consent.contract_id));
  RETURN QUERY SELECT 'withdrawn'::text, v_consent.object_key;
END
$$;

REVOKE ALL ON FUNCTION org.withdraw_co_owner_consent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.withdraw_co_owner_consent(text) TO app_rw;

-- 6. org.read_co_owner_consent_file：讀原檔 -----------------------------------------------------------------
-- 誰能呼叫：app_rw。兩種呼叫者：上傳者組織的 admin 或 staff（app.org_id 是自己的組織），或平台營運者
--   （app.operator_id 是平台組織的成員，app.org_id 是目標組織，ADR-0026 決議 7）。其他脈絡與沒有權限的成員被拒（42501）。
-- 回傳：同意書 ID、物件 key、SHA-256、檔案類型與檔名。同意書不存在、不是 app.org_id 那個組織的、或已撤下，都是 0 列、沒有稽核事件，三者相同。
-- 為什麼：object_key 與 sha256 app_rw 不能直接讀，這個函式是唯一入口。同交易寫稽核事件 vault.read
--   （鏈是 app.org_id 的組織，行為者取自脈絡），先有紀錄才拿得到 key。payload 只放合約 ID 與讀取者種類。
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
                       jsonb_build_object('contract_id', v_consent.contract_id, 'reader', CASE WHEN v_op IS NOT NULL THEN 'operator' ELSE 'member' END));
  RETURN QUERY SELECT v_consent.id, v_consent.object_key, v_consent.sha256, v_consent.content_type, v_consent.file_name;
END
$$;

REVOKE ALL ON FUNCTION org.read_co_owner_consent_file(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_co_owner_consent_file(text) TO app_rw;

-- 7. org.list_co_owner_consents：列出一份合約的同意書與狀態 ---------------------------------------------------
-- 誰能呼叫：app_rw。上傳者組織的 admin 或 staff，或平台營運者（在目標組織的 operator 脈絡內）。其他被拒（42501）。
-- 回傳：呼叫者組織這份合約的每份同意書，新的在前。status 由事件表推出：沒有事件是 pending_review，否則是事件的 outcome（withdrawn、verified、rejected）。
--   不回 object_key、SHA-256、遮罩姓名、登記次序與所有權部 ID。合約不存在或不是呼叫者組織的：0 列，與沒有同意書相同。
-- 為什麼：狀態在 registry 表，app_rw 讀不到，所以經這個函式。事件表的 resolved_by 與營運者的理由不回。
CREATE FUNCTION org.list_co_owner_consents(p_contract_id text)
RETURNS TABLE (id text, seq integer, kind text, status text, covered_row_nos integer[], content_type text, byte_size bigint, file_name text, uploaded_at timestamptz)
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
    SELECT c.id, c.seq, c.kind, coalesce(r.outcome, 'pending_review')::text, c.covered_row_nos, c.content_type, c.byte_size, c.file_name, c.uploaded_at
      FROM org.co_owner_consents c
      LEFT JOIN registry.co_owner_consent_resolutions r ON r.org_id = c.org_id AND r.consent_id = c.id
     WHERE c.org_id = v_org AND c.contract_id = p_contract_id
     ORDER BY c.seq DESC;
END
$$;

REVOKE ALL ON FUNCTION org.list_co_owner_consents(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.list_co_owner_consents(text) TO app_rw;
