-- 第三人資料的聲明紀錄：一張只增表與兩個定義者函式（GitHub #464，規格 #416）。
-- 由 runner 以 app_owner 執行。這份 migration 只新增表、函式與常數，不改任何既有判斷。
--
-- 背景：管理員登記沒有帳號的第三人（家人、共有人、法定代理關係的雙方、信託的關係人）之前，必須留下聲明：
-- 這位第三人的資料是經本人或其法定代理人同意取得，或有法定依據。這張票只提供紀錄與檢查，沒有畫面。
-- 規則「沒有聲明時，後續票不得登記無帳號的第三人」由登記的各票呼叫 registry.has_third_party_declaration 強制。
-- 謄本來源的所有權人不需要聲明（第二類謄本任何人得申請，土地登記規則第 24-1 條第 3 項）。
--
-- 做什麼：
--   1. registry.third_party_declarations：只增表。欄位有聲明者、日期、依據種類、說明、對象種類、對象編號、所屬組織。
--      觸發器擋 UPDATE、DELETE、TRUNCATE，app_rw 沒有任何直接權限，讀寫只經定義者函式。
--   2. registry.third_party_subject_kind_ok：對象種類的列舉，放在函式裡。表的 CHECK 與記錄函式共用這一份。
--      現在有 titleholder（所有權人）、legal_representation（法定代理關係）、trust_party（信託關係人）。
--      #543 要加 signing_request（同意簽署要求）時，用 CREATE OR REPLACE 這個函式，不必改表。
--   3. registry.record_third_party_declaration：記錄聲明，同一交易寫稽核事件。
--   4. registry.has_third_party_declaration：檢查某個對象有沒有聲明。
--
-- 為什麼放在 registry：與 #463 的所有權人相同，隔離靠函式內的檢查，函式只認 app.org_id，不收組織參數。
--   表是 registry 的定義者專用表，app_rw 沒有任何權限，所以別的組織讀不到列。
--
-- 依據種類（保守預設，不得寫成已確定。法務清單 #209 還沒有答案，結論回來不需要聲明時，由後續票拿掉，表不必改）：
--   consent_obtained  已取得本人或其法定代理人同意。說明得為空。
--   legal_basis       法定依據。必須附一句說明，說明存在這張表，不放進稽核事件。
--
-- 誰能寫：app.org_id 組織的管理員與業務人員（能發起電子簽署的成員，依據 #505 留言第 3 題）。唯讀成員、營運者脈絡、非成員被拒（42501）。
-- 誰能查：app.org_id 組織的成員（任一角色）。營運者脈絡被拒。只查得到自己組織的聲明，別的組織的聲明對這個函式不存在。
--
-- 稽核事件 third_party_declaration.record 寫在動作所屬組織的鏈。payload 只放聲明編號、對象種類、對象編號與依據種類，
--   不放說明，也不放第三人的任何資料。

-- 1. 共用的觸發器函式 ------------------------------------------------------------------------------
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.forbid_third_party_declaration_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '聲明紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_third_party_declaration_change() FROM PUBLIC;

-- 2. 對象種類的列舉 ---------------------------------------------------------------------------------
-- 誰能呼叫：只有其他函式與表的 CHECK。不讀任何表。後續票用 CREATE OR REPLACE 擴充。
CREATE FUNCTION registry.third_party_subject_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_kind IS NOT NULL AND p_kind IN ('titleholder', 'legal_representation', 'trust_party')
$$;
REVOKE ALL ON FUNCTION registry.third_party_subject_kind_ok(text) FROM PUBLIC;

-- 3. 表 --------------------------------------------------------------------------------------------
-- declared_on 是台北日期。declared_by 是聲明者的 party 編號，由函式從 app.party_id 取得。
-- basis_note：依據是法定依據時必填（1 到 200 字，無控制字元），其他依據必須是空。
CREATE TABLE registry.third_party_declarations (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text NOT NULL REFERENCES control.orgs (id),
  declared_by  text NOT NULL REFERENCES control.parties (id),
  declared_on  date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Taipei')::date),
  basis        text NOT NULL CHECK (basis IN ('consent_obtained', 'legal_basis')),
  basis_note   text,
  subject_kind text NOT NULL,
  subject_id   text NOT NULL CHECK (subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT third_party_declarations_subject_kind_valid CHECK (registry.third_party_subject_kind_ok(subject_kind)),
  CONSTRAINT third_party_declarations_note_valid CHECK (
    CASE basis
      WHEN 'legal_basis' THEN basis_note IS NOT NULL AND btrim(basis_note) <> '' AND basis_note = btrim(basis_note)
                              AND char_length(basis_note) <= 200 AND basis_note !~ '[\x01-\x1f\x7f]'
      ELSE basis_note IS NULL
    END)
);
-- 檢查函式依 (組織, 對象種類, 對象編號) 查
CREATE INDEX third_party_declarations_subject_idx ON registry.third_party_declarations (org_id, subject_kind, subject_id);
REVOKE ALL ON registry.third_party_declarations FROM PUBLIC, app_rw;

CREATE TRIGGER third_party_declarations_no_update_delete BEFORE UPDATE OR DELETE ON registry.third_party_declarations
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_third_party_declaration_change();
CREATE TRIGGER third_party_declarations_no_truncate BEFORE TRUNCATE ON registry.third_party_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_third_party_declaration_change();

-- 4. registry.record_third_party_declaration：記錄聲明 -----------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的 admin 或 staff。營運者脈絡與非成員被拒（42501）。
-- 同一交易寫入聲明與稽核事件。組織是 app.org_id，聲明者是 app.party_id，沒有參數可以指定。
-- 回一列 (outcome, detail)：
--   recorded  寫入成功，detail 為空。
--   invalid   值不合規，detail 是原因碼，不寫任何列：
--               subject_kind_invalid 對象種類不在列舉內、subject_id_invalid 對象編號不是 ULID、basis_invalid 依據種類不在兩種之內、
--               note_required 法定依據沒有說明、note_not_allowed 同意取得卻附了說明、note_invalid 說明太長或含控制字元。
--   id_taken  編號已被使用。編號是呼叫端產生的 ULID，不可猜，所以這個回應不洩漏別人的資料。
-- 同一個對象可有多筆聲明（只增，不覆蓋）。這個函式不檢查對象存在：聲明在登記之前，對象編號由登記的票先產生。
CREATE FUNCTION registry.record_third_party_declaration(
  p_id           text,
  p_subject_kind text,
  p_subject_id   text,
  p_basis        text,
  p_basis_note   text
) RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_note  text := nullif(btrim(p_basis_note), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.record_third_party_declaration 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff')
  ) THEN
    RAISE EXCEPTION '只有組織的管理員與業務人員能記錄第三人資料的聲明' USING ERRCODE = '42501';
  END IF;

  IF NOT registry.third_party_subject_kind_ok(p_subject_kind) THEN
    RETURN QUERY SELECT 'invalid'::text, 'subject_kind_invalid'::text;
    RETURN;
  END IF;
  IF p_subject_id IS NULL OR p_subject_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RETURN QUERY SELECT 'invalid'::text, 'subject_id_invalid'::text;
    RETURN;
  END IF;
  IF p_basis IS NULL OR p_basis NOT IN ('consent_obtained', 'legal_basis') THEN
    RETURN QUERY SELECT 'invalid'::text, 'basis_invalid'::text;
    RETURN;
  END IF;
  IF p_basis = 'legal_basis' AND v_note IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_required'::text;
    RETURN;
  END IF;
  IF p_basis = 'consent_obtained' AND v_note IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_not_allowed'::text;
    RETURN;
  END IF;
  IF v_note IS NOT NULL AND (char_length(v_note) > 200 OR v_note ~ '[\x01-\x1f\x7f]') THEN
    RETURN QUERY SELECT 'invalid'::text, 'note_invalid'::text;
    RETURN;
  END IF;
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '聲明編號必須是 ULID' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO registry.third_party_declarations (id, org_id, declared_by, basis, basis_note, subject_kind, subject_id)
    VALUES (p_id, v_org, v_party, p_basis, v_note, p_subject_kind, p_subject_id);
  EXCEPTION WHEN unique_violation THEN
    RETURN QUERY SELECT 'id_taken'::text, NULL::text;
    RETURN;
  END;

  PERFORM audit.append('third_party_declaration.record', 'third_party_declaration', p_id,
                       jsonb_build_object('declaration_id', p_id, 'subject_kind', p_subject_kind,
                                          'subject_id', p_subject_id, 'basis', p_basis));
  RETURN QUERY SELECT 'recorded'::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.record_third_party_declaration(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_third_party_declaration(text, text, text, text, text) TO app_rw;

-- 5. registry.has_third_party_declaration：檢查某個對象有沒有聲明 -----------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的成員（任一角色）。營運者脈絡與非成員被拒（42501）。
-- 回傳 boolean：app.org_id 組織對這個對象有至少一筆聲明時是 true。別的組織的聲明、不存在的對象與不合規的對象種類，一律是 false，
-- 三者逐位元相同。只讀，不寫稽核事件。登記無帳號第三人的各票必須在寫入前呼叫，回傳 false 時拒絕登記。
CREATE FUNCTION registry.has_third_party_declaration(p_subject_kind text, p_subject_id text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能查第三人資料的聲明' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM registry.third_party_declarations d
     WHERE d.org_id = v_org AND d.subject_kind = p_subject_kind AND d.subject_id = p_subject_id
  );
END
$$;
REVOKE ALL ON FUNCTION registry.has_third_party_declaration(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.has_third_party_declaration(text, text) TO app_rw;
