-- 同意簽署要求與聯絡表：結構、狀態函式與聯絡資料的刪除（GitHub #537，規格 #505 決議 59、72、73、78）。
-- 由 runner 以 app_owner 執行。這份 migration 只新增表、函式與觸發器，沒有呼叫端，不改任何既有的表與函式。
-- 這是安全相關的 migration：新增 org 表、RLS，並新增兩張 app_rw 沒有任何直接權限的個資表。
--
-- 背景：共有人同意書的電子簽署，每位共有人一次簽署，在資料庫是一列「同意簽署要求」。
-- 申請人輸入的手機號碼與選填 email 只為了補寄邀請而保存，放在另一張聯絡表。要求結束時，聯絡列必須在同一個交易內刪除。
-- 這張票不建立簽署任務，也不送邀請。建立要求與寫入聯絡列由 #543 做，連結欄位由 #542 寫，24 小時內沒有通道接受時刪聯絡列由 #544 做。
--
-- 做什麼：
--   1. org.consent_sign_requests：每位共有人一列。綁定目標恰有一種（合約，或委託申請加租賃單位）。
--      只存涵蓋那一列的列號與遮罩姓名，不存全名、手機號碼與 email。
--   2. org.consent_sign_request_contacts：每位共有人一列，存正規化的手機號碼與選填 email。
--   3. org.end_consent_sign_request：結束要求的唯一函式。狀態轉移是單向的。
--   4. org.list_consent_sign_requests：讀取函式，只回呼叫者組織自己的要求，不回個資與連結資料。
--   5. 兩個觸發器：結束狀態不能改回，以及要求結束的同一個交易內刪除聯絡列。
--
-- 權限：兩張表 app_rw 都沒有任何直接權限（連讀取也沒有），讀寫只經定義者函式。
--   寫入要求與聯絡列的函式由 #543 新增。這張票的測試用 app_owner 直接建資料。
--
-- 狀態與結束原因（原因碼是固定選項，不收自由文字。對應由 end_consent_sign_request 固定）：
--   pending       處理中（對外顯示「待對方處理」）。沒有原因碼。
--   signed        已簽署。沒有原因碼。
--   paper_chosen  對方選擇紙本。原因碼 electronic_refused（拒絕電子形式）或 do_not_contact（不要再聯絡我）。
--   declined      對方拒簽。原因碼 provider_declined（簽署服務商拒簽）。
--   expired       已逾期。原因碼 expired。
--   voided        已作廢。原因碼 applicant_voided（申請人作廢）或 task_creation_failed（建立任務失敗）。
--   failed        失敗（內部狀態，簽署完成但未能建立同意書，#545 使用）。原因碼 row_has_pending_review（同列已有待核對）。
--
-- 沒有寫稽核事件：稽核動作由第一張寫入它的票登記（#543、#545、#546 等），這張票的函式不寫稽核。
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. org.consent_sign_requests ----------------------------------------------------------------------
-- 綁定目標：contract_id（合約），或 request_id 加 rental_unit_id（委託申請加租賃單位，與 0129 的同意書相同）。
-- request_id 指向 registry 的申請，registry 不是這個組織的資料區，所以不建外鍵（同 org.co_owner_consents）。
-- covered_row_no 與 covered_holder_masked：建立當下涵蓋的所有權部那一列的列號與遮罩姓名（快照，不隨所有權部換版改動）。
-- signer_verification：建立簽署任務時的簽署人驗證設定（快照）。簽署服務商的事件不帶驗證結果，所以要自己保存（決議 68）。
-- link_*：連結的推導與寫入由 #542 做，這裡只建欄位。連結碼只存 SHA-256，不存明碼。
-- privacy_consented_at 與 e_form_consented_at：共有人在確認頁勾選兩項確認的時間，由 #547 寫。
CREATE TABLE org.consent_sign_requests (
  id                      text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                  text NOT NULL REFERENCES control.orgs (id),
  created_by              text NOT NULL REFERENCES control.parties (id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  contract_id             text,
  request_id              text,
  rental_unit_id          text,
  covered_row_no          integer NOT NULL CHECK (covered_row_no >= 1),
  covered_holder_masked   text NOT NULL CHECK (btrim(covered_holder_masked) <> '' AND char_length(covered_holder_masked) <= 100
                                               AND covered_holder_masked !~ '[\x01-\x1f\x7f]'),
  matter                  text NOT NULL CHECK (matter IN ('lease', 'management', 'master_lease')),
  period_start            date,
  period_end              date,
  template_version        text NOT NULL CHECK (template_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  signer_verification     text[] NOT NULL DEFAULT ARRAY[]::text[],
  status                  text NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'signed', 'paper_chosen', 'declined', 'expired', 'voided', 'failed')),
  end_reason              text CHECK (end_reason IN ('electronic_refused', 'do_not_contact', 'provider_declined', 'applicant_voided',
                                                     'expired', 'task_creation_failed', 'row_has_pending_review')),
  ended_at                timestamptz,
  sign_task_id            text,
  provider_task_ref       text CHECK (provider_task_ref IS NULL OR (btrim(provider_task_ref) <> '' AND char_length(provider_task_ref) <= 200)),
  link_code_sha256        text CHECK (link_code_sha256 ~ '^[0-9a-f]{64}$'),
  link_version            integer NOT NULL DEFAULT 1 CHECK (link_version >= 1),
  link_expires_at         timestamptz,
  privacy_consented_at    timestamptz,
  e_form_consented_at     timestamptz,
  UNIQUE (org_id, id),
  -- 外鍵含 org_id：合約與簽署任務只能是同一個組織的。綁申請時 contract_id 是空的，外鍵不檢查
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, sign_task_id) REFERENCES org.sign_tasks (org_id, id),
  -- 綁定目標恰有一種
  CONSTRAINT consent_sign_requests_one_binding CHECK (
    (contract_id IS NOT NULL AND request_id IS NULL AND rental_unit_id IS NULL)
    OR (contract_id IS NULL AND request_id IS NOT NULL AND rental_unit_id IS NOT NULL)),
  CONSTRAINT consent_sign_requests_binding_ids CHECK (
    (contract_id IS NULL OR contract_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$')
    AND (request_id IS NULL OR (request_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$' AND rental_unit_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'))),
  CONSTRAINT consent_sign_requests_period_order CHECK (period_start IS NULL OR period_end IS NULL OR period_end >= period_start),
  CONSTRAINT consent_sign_requests_verification CHECK (signer_verification <@ ARRAY['email', 'sms']::text[] AND cardinality(signer_verification) <= 2),
  -- 狀態、原因碼與結束時間必須一致：處理中與已簽署沒有原因碼，其餘各狀態只收對應的原因碼
  CONSTRAINT consent_sign_requests_status_reason CHECK (
    CASE status
      WHEN 'pending'      THEN end_reason IS NULL AND ended_at IS NULL
      WHEN 'signed'       THEN end_reason IS NULL AND ended_at IS NOT NULL
      WHEN 'paper_chosen' THEN coalesce(end_reason IN ('electronic_refused', 'do_not_contact'), false) AND ended_at IS NOT NULL
      WHEN 'declined'     THEN coalesce(end_reason = 'provider_declined', false) AND ended_at IS NOT NULL
      WHEN 'expired'      THEN coalesce(end_reason = 'expired', false) AND ended_at IS NOT NULL
      WHEN 'voided'       THEN coalesce(end_reason IN ('applicant_voided', 'task_creation_failed'), false) AND ended_at IS NOT NULL
      WHEN 'failed'       THEN coalesce(end_reason = 'row_has_pending_review', false) AND ended_at IS NOT NULL
      ELSE false
    END)
);

-- 讀取函式依綁定目標查
CREATE INDEX consent_sign_requests_by_contract ON org.consent_sign_requests (org_id, contract_id) WHERE contract_id IS NOT NULL;
CREATE INDEX consent_sign_requests_by_request ON org.consent_sign_requests (org_id, request_id, rental_unit_id) WHERE request_id IS NOT NULL;

-- 2. org.consent_sign_request_contacts ---------------------------------------------------------------
-- 每位共有人一列（一個要求一列）。phone 是正規化的手機號碼，採國際格式（例如 +886 開頭），email 選填。
-- 要求結束時由觸發器刪除（見 4）。外鍵含 org_id。
CREATE TABLE org.consent_sign_request_contacts (
  org_id      text NOT NULL REFERENCES control.orgs (id),
  request_id  text NOT NULL,
  phone       text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  email       text CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, request_id),
  FOREIGN KEY (org_id, request_id) REFERENCES org.consent_sign_requests (org_id, id)
);

-- 3. 結束狀態不能改回，快照欄位不能改 ----------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER）。任何路徑的 UPDATE 都經過它，包含後續票的定義者函式。
-- 連結、簽署任務、兩項確認的欄位可以改，所以只擋下面兩類：
--   1. 已結束的要求（status 不是 pending），狀態、原因碼與結束時間不能再變。
--   2. 建立時的快照欄位（編號、組織、綁定目標、涵蓋的列、同意事項、期間、範本版本、驗證設定、建立者與建立時間）任何時候都不能改。
CREATE FUNCTION org.consent_sign_requests_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.created_by, NEW.created_at, NEW.contract_id, NEW.request_id, NEW.rental_unit_id,
      NEW.covered_row_no, NEW.covered_holder_masked, NEW.matter, NEW.period_start, NEW.period_end,
      NEW.template_version, NEW.signer_verification)
     IS DISTINCT FROM
     (OLD.id, OLD.org_id, OLD.created_by, OLD.created_at, OLD.contract_id, OLD.request_id, OLD.rental_unit_id,
      OLD.covered_row_no, OLD.covered_holder_masked, OLD.matter, OLD.period_start, OLD.period_end,
      OLD.template_version, OLD.signer_verification) THEN
    RAISE EXCEPTION '同意簽署要求建立時的欄位不能修改';
  END IF;
  IF OLD.status <> 'pending'
     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.end_reason IS DISTINCT FROM OLD.end_reason OR NEW.ended_at IS DISTINCT FROM OLD.ended_at) THEN
    RAISE EXCEPTION '同意簽署要求已結束，狀態不能再變更';
  END IF;
  -- 結束後兩項確認的時間是證據，不能再改
  IF OLD.status <> 'pending'
     AND (NEW.privacy_consented_at IS DISTINCT FROM OLD.privacy_consented_at OR NEW.e_form_consented_at IS DISTINCT FROM OLD.e_form_consented_at) THEN
    RAISE EXCEPTION '同意簽署要求已結束，兩項確認的時間不能再改';
  END IF;
  -- 結束要求必須在列所屬組織的脈絡內：刪聯絡列受 RLS 限制，脈絡不符會讓聯絡列被靜默留下
  IF OLD.status = 'pending' AND NEW.status <> 'pending'
     AND coalesce(current_setting('app.org_id', true), '') <> NEW.org_id THEN
    RAISE EXCEPTION '結束同意簽署要求必須在所屬組織的脈絡內進行';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.consent_sign_requests_guard_update() FROM PUBLIC;

CREATE TRIGGER consent_sign_requests_guard_update BEFORE UPDATE ON org.consent_sign_requests
  FOR EACH ROW EXECUTE FUNCTION org.consent_sign_requests_guard_update();

-- 4. 要求結束的同一個交易內刪除聯絡列 -------------------------------------------------------------------
-- 任何路徑把要求從 pending 改成結束狀態（包含後續票的定義者函式），聯絡列都在同一個交易內刪除，交易還原時一起還原。
-- 以呼叫者的身分執行，受 RLS 限制：呼叫者的 app.org_id 必須是要求所屬的組織。所有走 withTx 的路徑都滿足。
CREATE FUNCTION org.consent_sign_requests_delete_contact() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM org.consent_sign_request_contacts WHERE org_id = NEW.org_id AND request_id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.consent_sign_requests_delete_contact() FROM PUBLIC;

CREATE TRIGGER consent_sign_requests_delete_contact AFTER UPDATE ON org.consent_sign_requests
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.status <> 'pending')
  EXECUTE FUNCTION org.consent_sign_requests_delete_contact();

-- 4.1 已結束的要求不能再寫入聯絡列 -----------------------------------------------------------------------
-- 刪除只在 pending 轉結束時發生。結束後遲到的寫入（競態或重試）會讓個資永遠留下，所以在寫入時擋下。
CREATE FUNCTION org.consent_sign_request_contacts_guard_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM org.consent_sign_requests r WHERE r.org_id = NEW.org_id AND r.id = NEW.request_id AND r.status = 'pending') THEN
    RAISE EXCEPTION '同意簽署要求已結束，不能再寫入聯絡資料';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.consent_sign_request_contacts_guard_insert() FROM PUBLIC;

CREATE TRIGGER consent_sign_request_contacts_guard_insert BEFORE INSERT ON org.consent_sign_request_contacts
  FOR EACH ROW EXECUTE FUNCTION org.consent_sign_request_contacts_guard_insert();

-- 5. 權限與 RLS ---------------------------------------------------------------------------------------
-- org schema 的預設權限會給 app_rw 四種 DML，這裡全部收回。讀寫只經下面的定義者函式。
REVOKE ALL ON org.consent_sign_requests, org.consent_sign_request_contacts FROM PUBLIC, app_rw;

ALTER TABLE org.consent_sign_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.consent_sign_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.consent_sign_requests
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

ALTER TABLE org.consent_sign_request_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.consent_sign_request_contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.consent_sign_request_contacts
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 6. org.end_consent_sign_request：結束要求 -------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內（app.org_id 必須有值）。呼叫端是伺服器的流程（簽署事件、確認頁、作廢、逾期），不限成員角色，
--   因為簽署完成與拒簽由簽署服務商的事件觸發，沒有登入的成員。函式只動 app.org_id 組織的列，不收組織參數。
-- 輸入：要求編號與結果。結果是 signed，或六種原因碼之一。狀態由結果固定對應，呼叫端不能指定：
--   signed -> signed；electronic_refused、do_not_contact -> paper_chosen；provider_declined -> declined；
--   expired -> expired；applicant_voided、task_creation_failed -> voided；row_has_pending_review -> failed。
--   不認得的結果、不合規的編號：丟 22023，不寫任何列。
-- 回傳：
--   ended        這次呼叫把處理中的要求結束。同一個交易內聯絡列已刪除（觸發器）。
--   not_pending  要求已經結束（重複的事件、同時的兩個流程），不改任何列。結束狀態不能轉回，也不能換成另一個結束狀態。
--   not_found    沒有這一列，或這一列屬於別的組織。兩者逐位元相同。
-- 同時的兩個呼叫：UPDATE 取列鎖，後到的看到已結束的列，回 not_pending。
CREATE FUNCTION org.end_consent_sign_request(p_request_id text, p_outcome text) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = org, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_status text;
  v_reason text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org.end_consent_sign_request 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '要求編號必須是 ULID' USING ERRCODE = '22023';
  END IF;
  CASE p_outcome
    WHEN 'signed' THEN v_status := 'signed'; v_reason := NULL;
    WHEN 'electronic_refused' THEN v_status := 'paper_chosen'; v_reason := p_outcome;
    WHEN 'do_not_contact' THEN v_status := 'paper_chosen'; v_reason := p_outcome;
    WHEN 'provider_declined' THEN v_status := 'declined'; v_reason := p_outcome;
    WHEN 'expired' THEN v_status := 'expired'; v_reason := p_outcome;
    WHEN 'applicant_voided' THEN v_status := 'voided'; v_reason := p_outcome;
    WHEN 'task_creation_failed' THEN v_status := 'voided'; v_reason := p_outcome;
    WHEN 'row_has_pending_review' THEN v_status := 'failed'; v_reason := p_outcome;
    ELSE RAISE EXCEPTION '不認得的結束結果' USING ERRCODE = '22023';
  END CASE;

  UPDATE org.consent_sign_requests r
     SET status = v_status, end_reason = v_reason, ended_at = now()
   WHERE r.org_id = v_org AND r.id = p_request_id AND r.status = 'pending';
  IF FOUND THEN
    RETURN 'ended';
  END IF;
  IF EXISTS (SELECT 1 FROM org.consent_sign_requests r WHERE r.org_id = v_org AND r.id = p_request_id) THEN
    RETURN 'not_pending';
  END IF;
  RETURN 'not_found';
END
$$;
REVOKE ALL ON FUNCTION org.end_consent_sign_request(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.end_consent_sign_request(text, text) TO app_rw;

-- 7. org.list_consent_sign_requests：列出某個綁定目標底下的要求 ------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內，呼叫者必須是 app.org_id 組織的成員（管理員、業務人員、唯讀成員都可以）。
--   營運者脈絡與非成員被拒（42501）。
-- 輸入：綁定目標。只填 p_contract_id（合約），或只填 p_request_id 加 p_rental_unit_id（委託申請加租賃單位）。
--   兩種都沒填、兩種都填、編號不是 ULID：丟 22023。
-- 回傳：呼叫者組織自己的要求，依建立時間與編號排序。欄位是要求編號、遮罩姓名、狀態、結束原因碼、建立時間與連結到期時間。
--   不回手機號碼、email、連結碼的雜湊與連結版本，不回全名與簽署任務編號。
--   別的組織的要求、不存在的綁定目標：都是零列，逐位元相同。
CREATE FUNCTION org.list_consent_sign_requests(p_contract_id text, p_request_id text, p_rental_unit_id text)
RETURNS TABLE (sign_request_id text, holder_masked text, status text, end_reason text, created_at timestamptz, link_expires_at timestamptz)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = org, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '只有組織成員能讀同意簽署要求' USING ERRCODE = '42501';
  END IF;
  IF NOT (
    (p_contract_id IS NOT NULL AND p_request_id IS NULL AND p_rental_unit_id IS NULL)
    OR (p_contract_id IS NULL AND p_request_id IS NOT NULL AND p_rental_unit_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION '綁定目標必須是合約，或委託申請加租賃單位，兩者只能填一種' USING ERRCODE = '22023';
  END IF;
  IF (p_contract_id IS NOT NULL AND p_contract_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$')
     OR (p_request_id IS NOT NULL AND (p_request_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' OR p_rental_unit_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$')) THEN
    RAISE EXCEPTION '綁定目標的編號必須是 ULID' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
    SELECT r.id, r.covered_holder_masked, r.status, r.end_reason, r.created_at, r.link_expires_at
      FROM org.consent_sign_requests r
     WHERE r.org_id = v_org
       AND ((p_contract_id IS NOT NULL AND r.contract_id = p_contract_id)
         OR (p_request_id IS NOT NULL AND r.request_id = p_request_id AND r.rental_unit_id = p_rental_unit_id))
     ORDER BY r.created_at, r.id;
END
$$;
REVOKE ALL ON FUNCTION org.list_consent_sign_requests(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.list_consent_sign_requests(text, text, text) TO app_rw;
