-- 紙本簽署二：確認連結與公開的確認入口（MIL-248，spec MIL-207）。由 runner 以 app_owner 執行。編號 0122：0121 是 MIL-242 的。
-- 這是安全相關的 migration：新增兩張 org 表與 RLS、一張 control 路由表、四個公開入口用的定義者函式。主控會讀全文。
--
-- 流程：業者在紙本上與對方簽章後，上傳掃描檔（MIL-249）。平台替每位對方產生一個確認連結，業者在系統外交給對方。
-- 平台不寄信。對方不必註冊，打開連結，讀個資告知與掃描檔，按確認或否認。
-- 全部的對方席位都確認，簽署模組才收到完成事件。任何一位否認，簽署模組收到拒簽事件。逾期不視為確認，不產生任何事件。
-- 事件由 TypeScript 在提交後送進簽署模組的 ingestDirectEvent。這份 migration 的函式只決定「要送什麼事件」與去重鍵。
-- 法律依據：調研 paper-signing-settlement-expiry-law.md 第 1.3、1.4、1.5 節（個資法第 8、9 條，民法第 115、170 條）。
--
-- 設計原則：
-- 1. 對方確認是證據，不是電子簽章。平台不證明對方身分，只記錄「持有連結的人按了確認」。
-- 2. 連結碼 32 位元組隨機，只存 SHA-256。明碼只在產生連結的那次回應出現，之後沒有任何地方能還原。
-- 3. 公開入口沒有組織脈絡。定義者函式用 control.paper_confirmation_routes 由碼的雜湊找出組織，
--    再把 app.org_id 設成那個組織（交易內有效）去讀寫 org 表，結束前還原。org 表的 RLS 照常生效。
-- 4. 無效、過期、已作廢、已用過、任務已結束、格式錯誤，函式一律回零列，沒有第二個欄位能區分原因。
-- 5. 公開讀取只回確認需要的最少資料：業者名稱、文件名、雙方的法定稱謂與姓名、租賃標的地址、簽署日、這個席位的稱謂。
--    不回物件是否在平台，不回別的對方的任何資料與確認狀態。
-- 6. 確認紀錄只增不改。確認或否認寫在列上的一組欄位，只能從空變成有值一次，之後什麼都不能改。作廢同理。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. org.paper_signings：每個紙本任務一列 -------------------------------------------------------------
-- signed_on：業者說的簽署日（台北日期），不得晚於今天。
-- declared_*：三項聲明，必須全部為真：掃描檔含簽章欄與附件、已向對方告知、有權上傳。declaration_version 是聲明文字的版本。
-- host_role：主辦方自己的當事人席位（party_a 或 party_b），代管租賃沒有（NULL，兩位當事人都是對方）。
--   對方席位 = 這個任務的簽署人中，角色是 party_a 或 party_b 而且不等於 host_role 的人。專任管理人員與經紀人不確認。
-- scan_key、scan_sha256、scan_byte_size：掃描檔（只收 PDF，10 MB 內）在 FileStore signed-document 的位置。
--   key 的規則由 src/lib/paper-signing/scan-key.ts 的 paperScanKey 組出：org/<org_id>/paper-scans/<本列 id>/scan.pdf。
--   資料庫保證前綴，檔案寫入由 MIL-249 的上傳流程負責。
CREATE TABLE org.paper_signings (
  id                             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                         text NOT NULL REFERENCES control.orgs (id),
  sign_task_id                   text NOT NULL,
  signed_on                      date NOT NULL,
  declared_scan_complete         boolean NOT NULL CHECK (declared_scan_complete),
  declared_counterparty_informed boolean NOT NULL CHECK (declared_counterparty_informed),
  declared_authorized            boolean NOT NULL CHECK (declared_authorized),
  declaration_version            text NOT NULL CHECK (declaration_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  host_role                      text CHECK (host_role IN ('party_a', 'party_b')),
  scan_key                       text NOT NULL,
  scan_sha256                    text NOT NULL CHECK (scan_sha256 ~ '^[0-9a-f]{64}$'),
  scan_byte_size                 bigint NOT NULL CHECK (scan_byte_size >= 1 AND scan_byte_size <= 10485760),
  uploaded_by                    text NOT NULL REFERENCES control.parties (id),
  created_at                     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 一個紙本任務一列。唯一鍵含 org_id（陷阱 6）
  UNIQUE (org_id, sign_task_id),
  -- 外鍵含 org_id（陷阱 5）：紙本簽署登記只能掛在同一個組織的簽署任務上
  FOREIGN KEY (org_id, sign_task_id) REFERENCES org.sign_tasks (org_id, id),
  CONSTRAINT paper_signings_scan_key_prefix CHECK (starts_with(scan_key, 'org/' || org_id || '/paper-scans/' || id || '/'))
);

-- 2. org.paper_confirmations：每個發出的確認連結一列 ----------------------------------------------------
-- 一個對方席位同時只有一個未作廢的連結（部分唯一索引）。作廢後重發會新增一列，舊列留著，舊碼立刻無效。
-- code_hash：連結碼的 SHA-256（16 進位）。不存明碼。
-- expires_at：發出後 7 天，由觸發器寫入，呼叫端不能指定。
-- snapshot：確認頁顯示的資料，發出時由業者端的伺服器程式組好。鍵集合固定（org.paper_snapshot_wellformed），
--   公開函式只讀固定的八個鍵，多出來的鍵不會外洩。
-- revoked_at、revoked_by：作廢。只能從空變成有值一次，而且只能在還沒有確認或否認的列上。
-- outcome、outcome_at、notice_version、statement_version、decline_reason、request_ua_sha256：確認或否認。
--   只經 org.answer_paper_confirmation 寫入，app_rw 沒有這幾欄的寫入權限。寫入後不能再改。
--   notice_version 是對方讀過的個資告知版本。statement_version 是確認文字的版本（確認才有，否認是空）。
--   request_ua_sha256 是請求的使用者代理字串的雜湊。不存 IP 與使用者代理原文。
CREATE FUNCTION org.paper_snapshot_wellformed(p_snapshot jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_typeof(p_snapshot) = 'object'
     AND (SELECT count(*) FROM jsonb_object_keys(p_snapshot)) = 8
     AND p_snapshot ?& ARRAY['document_name', 'practice_name', 'party_a_title', 'party_a_name',
                             'party_b_title', 'party_b_name', 'property_address', 'seat_title']
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(p_snapshot) AS e(k, v)
        WHERE jsonb_typeof(e.v) <> 'string' OR char_length(e.v #>> '{}') > 300
     )
$$;
-- 誰能呼叫：表的 CHECK 以寫入者的權限執行它，所以 app_rw 要有 EXECUTE。它是純函式，不讀任何表，也不是定義者函式。
REVOKE ALL ON FUNCTION org.paper_snapshot_wellformed(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.paper_snapshot_wellformed(jsonb) TO app_rw;

CREATE TABLE org.paper_confirmations (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  paper_signing_id  text NOT NULL,
  signer_id         text NOT NULL,
  code_hash         text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  issued_by         text NOT NULL REFERENCES control.parties (id),
  snapshot          jsonb NOT NULL CHECK (org.paper_snapshot_wellformed(snapshot)),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL DEFAULT now() + interval '7 days',
  revoked_at        timestamptz,
  revoked_by        text REFERENCES control.parties (id),
  outcome           text CHECK (outcome IN ('confirmed', 'declined')),
  outcome_at        timestamptz,
  notice_version    text CHECK (notice_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  statement_version text CHECK (statement_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  decline_reason    text CHECK (decline_reason IS NULL OR (btrim(decline_reason) <> '' AND char_length(decline_reason) <= 200)),
  request_ua_sha256 text CHECK (request_ua_sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (org_id, id),
  UNIQUE (org_id, code_hash),
  FOREIGN KEY (org_id, paper_signing_id) REFERENCES org.paper_signings (org_id, id),
  FOREIGN KEY (org_id, signer_id) REFERENCES org.signers (org_id, id),
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL)),
  -- 確認或否認的欄位同有同無。確認必須有確認文字的版本，否認不得有
  CHECK ((outcome IS NULL) = (outcome_at IS NULL)),
  CHECK ((outcome IS NULL) = (notice_version IS NULL)),
  CHECK ((outcome IS NULL) = (request_ua_sha256 IS NULL)),
  CHECK ((outcome IS NOT DISTINCT FROM 'confirmed') = (statement_version IS NOT NULL)),
  CHECK (decline_reason IS NULL OR outcome = 'declined'),
  -- 作廢的連結沒有結果，有結果的連結不能作廢
  CHECK (revoked_at IS NULL OR outcome IS NULL),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX paper_confirmations_one_live_per_seat
  ON org.paper_confirmations (org_id, paper_signing_id, signer_id) WHERE revoked_at IS NULL;

-- 3. control.paper_confirmation_routes：碼的雜湊對到組織 ------------------------------------------------
-- 公開入口沒有組織脈絡，靠這張表由碼的雜湊找出組織與連結列（同 control.sign_task_routes 的做法，ADR-0012 決議 5）。
-- 只由 org.paper_confirmations 的觸發器寫入。app_rw 沒有任何權限，只有定義者函式讀。
-- 列的內容只是雜湊與編號，沒有任何契約資料。碼是否有效仍以 org.paper_confirmations 的列為準：
-- 路由列指到的列必須有相同的 code_hash，所以偽造路由列也讀不到別的組織的資料。
CREATE TABLE control.paper_confirmation_routes (
  code_hash       text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  confirmation_id text NOT NULL CHECK (confirmation_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at      timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON control.paper_confirmation_routes FROM PUBLIC, app_rw;

-- 4. 觸發器 --------------------------------------------------------------------------------------------
-- 4.1 紙本簽署登記寫入前。以呼叫者的身分執行，讀到的列受呼叫者組織的 RLS 限制。訊息不放 ID、檔名與姓名。
CREATE FUNCTION org.paper_signings_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_task org.sign_tasks;
BEGIN
  SELECT t.* INTO v_task FROM org.sign_tasks t WHERE t.org_id = NEW.org_id AND t.id = NEW.sign_task_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到紙本簽署的簽署任務';
  END IF;
  IF v_task.provider <> 'paper' OR v_task.subject_type <> 'contract' THEN
    RAISE EXCEPTION '只有紙本方式送簽的合約能記紙本簽署登記';
  END IF;
  IF v_task.status <> 'in_progress' THEN
    RAISE EXCEPTION '簽署任務已結束，不能記紙本簽署登記';
  END IF;
  IF NEW.signed_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '簽署日不得晚於今天';
  END IF;
  -- 上傳者必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.uploaded_by <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '上傳者必須是目前請求的使用者';
  END IF;
  -- 至少要有一位對方。沒有對方的設定，之後沒有人能確認，任務會永遠停在簽署中
  IF NOT EXISTS (
    SELECT 1 FROM org.signers s
     WHERE s.org_id = NEW.org_id AND s.sign_task_id = NEW.sign_task_id
       AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM NEW.host_role
  ) THEN
    RAISE EXCEPTION '這個簽署任務沒有需要確認的對方';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.paper_signings_before_insert() FROM PUBLIC;

-- 4.2 確認連結寫入前。期限與時間由資料庫決定，結果欄位必須是空的。
CREATE FUNCTION org.paper_confirmations_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_signing org.paper_signings;
  v_status  text;
  v_role    text;
BEGIN
  SELECT ps.* INTO v_signing FROM org.paper_signings ps WHERE ps.org_id = NEW.org_id AND ps.id = NEW.paper_signing_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到紙本簽署登記';
  END IF;
  SELECT t.status INTO v_status FROM org.sign_tasks t WHERE t.org_id = NEW.org_id AND t.id = v_signing.sign_task_id;
  IF v_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION '簽署任務已結束，不能發確認連結';
  END IF;
  -- 席位必須是這個任務的簽署人，角色是當事人，而且不是主辦方自己
  SELECT s.role INTO v_role FROM org.signers s
   WHERE s.org_id = NEW.org_id AND s.id = NEW.signer_id AND s.sign_task_id = v_signing.sign_task_id;
  IF v_role IS NULL OR v_role NOT IN ('party_a', 'party_b') OR v_role IS NOT DISTINCT FROM v_signing.host_role THEN
    RAISE EXCEPTION '確認連結只能發給對方的席位';
  END IF;
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.issued_by <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '發出連結的人必須是目前請求的使用者';
  END IF;
  IF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL OR NEW.outcome IS NOT NULL OR NEW.outcome_at IS NOT NULL
     OR NEW.notice_version IS NOT NULL OR NEW.statement_version IS NOT NULL OR NEW.decline_reason IS NOT NULL
     OR NEW.request_ua_sha256 IS NOT NULL THEN
    RAISE EXCEPTION '新的確認連結不能帶作廢或結果';
  END IF;
  NEW.created_at := now();
  NEW.expires_at := now() + interval '7 days';
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.paper_confirmations_before_insert() FROM PUBLIC;

-- 4.3 確認連結的修改。只允許兩種一次性的變化，其餘欄位一律不能改：
--   作廢：還沒有結果也沒有作廢的列，寫入 revoked_at 與 revoked_by（目前請求的使用者）。時間由資料庫決定。
--   結果：還沒有結果也沒有作廢的列，寫入結果的六個欄位。
CREATE FUNCTION org.paper_confirmations_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_strip text[] := ARRAY['revoked_at', 'revoked_by', 'outcome', 'outcome_at', 'notice_version', 'statement_version',
                          'decline_reason', 'request_ua_sha256'];
  v_old   jsonb := to_jsonb(OLD) - v_strip;
  v_new   jsonb := to_jsonb(NEW) - v_strip;
BEGIN
  IF v_old IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION '確認紀錄只增不改：不能改作廢與結果以外的欄位';
  END IF;
  IF OLD.revoked_at IS NOT NULL OR OLD.outcome IS NOT NULL THEN
    RAISE EXCEPTION '確認紀錄只增不改：已作廢或已有結果的連結不能再改';
  END IF;
  IF NEW.outcome IS NULL AND NEW.revoked_at IS NOT NULL THEN
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.revoked_by <> current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '作廢的人必須是目前請求的使用者';
    END IF;
    NEW.revoked_at := now();
    RETURN NEW;
  END IF;
  IF NEW.outcome IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '確認紀錄只增不改：一次只能作廢或寫入結果';
END
$$;
REVOKE ALL ON FUNCTION org.paper_confirmations_before_update() FROM PUBLIC;

-- 4.4 紙本簽署登記與確認連結的刪除與清空。誰能呼叫：只有觸發器。
CREATE FUNCTION org.paper_signing_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：紙本簽署登記只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.paper_signing_forbid_change() FROM PUBLIC;

-- 4.5 確認連結寫入後，登記路由列。定義者函式，因為 app_rw 沒有路由表的權限。
-- 誰能呼叫：只有觸發器（PUBLIC 與 app_rw 都沒有 EXECUTE）。只寫自己這一列的雜湊、組織與編號。
CREATE FUNCTION org.paper_confirmations_after_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO control.paper_confirmation_routes (code_hash, org_id, confirmation_id)
  VALUES (NEW.code_hash, NEW.org_id, NEW.id);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.paper_confirmations_after_insert() FROM PUBLIC;

CREATE TRIGGER paper_signings_before_insert BEFORE INSERT ON org.paper_signings
  FOR EACH ROW EXECUTE FUNCTION org.paper_signings_before_insert();
CREATE TRIGGER paper_signings_immutable BEFORE UPDATE OR DELETE ON org.paper_signings
  FOR EACH ROW EXECUTE FUNCTION org.paper_signing_forbid_change();
CREATE TRIGGER paper_signings_no_truncate BEFORE TRUNCATE ON org.paper_signings
  FOR EACH STATEMENT EXECUTE FUNCTION org.paper_signing_forbid_change();

CREATE TRIGGER paper_confirmations_before_insert BEFORE INSERT ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_confirmations_before_insert();
CREATE TRIGGER paper_confirmations_after_insert AFTER INSERT ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_confirmations_after_insert();
CREATE TRIGGER paper_confirmations_before_update BEFORE UPDATE ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_confirmations_before_update();
CREATE TRIGGER paper_confirmations_no_delete BEFORE DELETE ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_signing_forbid_change();
CREATE TRIGGER paper_confirmations_no_truncate BEFORE TRUNCATE ON org.paper_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION org.paper_signing_forbid_change();

-- 5. 權限與 RLS ---------------------------------------------------------------------------------------
-- org schema 的預設權限會給 app_rw 四種 DML，這裡全部收回再逐項授予。
-- 紙本簽署登記：app_rw 只能 INSERT 與 SELECT。
-- 確認連結：app_rw 只能讀、寫入發出連結的七個欄位、改作廢的兩個欄位。結果的六個欄位 app_rw 沒有權限，
--   只有 org.answer_paper_confirmation 能寫。created_at 與 expires_at 由觸發器決定。
-- 只有 org_isolation，沒有成員讀取：屋主、承租人與其他成員讀不到這兩張表，只有主辦組織讀得到。
REVOKE ALL ON org.paper_signings, org.paper_confirmations FROM PUBLIC, app_rw;
GRANT SELECT, INSERT ON org.paper_signings TO app_rw;
GRANT SELECT ON org.paper_confirmations TO app_rw;
GRANT INSERT (id, org_id, paper_signing_id, signer_id, code_hash, issued_by, snapshot) ON org.paper_confirmations TO app_rw;
GRANT UPDATE (revoked_at, revoked_by) ON org.paper_confirmations TO app_rw;

ALTER TABLE org.paper_signings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.paper_signings FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.paper_signings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

ALTER TABLE org.paper_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.paper_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.paper_confirmations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 6. 公開入口的定義者函式 ---------------------------------------------------------------------------------
-- 四個函式共同的規則：
--   誰能呼叫：app_rw，而且交易必須是 control 脈絡（app.org_id、app.party_id、app.operator_id 都是空的），不是就丟 42501。
--     公開的 route 不論訪客有沒有登入都用 control 脈絡，所以登入的組織成員打開連結也看不到組織資料。
--     這道檢查擋的是應用程式走錯脈絡，不是惡意的 app_rw 連線（惡意連線自己能開 control 脈絡，碼仍然要猜 256 位元）。
--   輸入：連結碼的雜湊（p_code_hash）。格式不是 64 個小寫 16 進位字元，回零列。
--   不回應原因：碼查無、已過期、已作廢、已有結果、任務已結束，都回零列。
--   結束前還原 app.org_id 為空，所以呼叫之後同一個交易仍是 control 脈絡。
--   search_path 固定為 pg_catalog 與 pg_temp，函式內全部用 schema 限定的名稱。

-- 6.1 org.paper_confirmation_view：確認頁的資料
-- 回什麼：有效的連結回一列 (業者名稱、文件名、雙方稱謂與姓名、租賃標的地址、簽署日、這個席位的稱謂)，其餘零列。
-- 不得回傳：物件是否在平台、物件與合約的 ID、別的席位與別的對方的任何資料與確認狀態、組織 ID、掃描檔位置、期限。
-- 沒有稽核事件：只是讀頁面文字，沒有讀到掃描檔。
CREATE FUNCTION org.paper_confirmation_view(p_code_hash text)
RETURNS TABLE (
  practice_name text, document_name text,
  party_a_title text, party_a_name text, party_b_title text, party_b_name text,
  property_address text, signed_on date, seat_title text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text;
  v_cid  text;
  v_row  record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.paper_confirmation_view 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.confirmation_id INTO v_org, v_cid
    FROM control.paper_confirmation_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT c.snapshot, ps.signed_on INTO v_row
    FROM org.paper_confirmations c
    JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
    JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     AND c.revoked_at IS NULL AND c.outcome IS NULL AND now() < c.expires_at
     AND t.provider = 'paper' AND t.status = 'in_progress';
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT
    v_row.snapshot ->> 'practice_name', v_row.snapshot ->> 'document_name',
    v_row.snapshot ->> 'party_a_title', v_row.snapshot ->> 'party_a_name',
    v_row.snapshot ->> 'party_b_title', v_row.snapshot ->> 'party_b_name',
    v_row.snapshot ->> 'property_address', v_row.signed_on, v_row.snapshot ->> 'seat_title';
END
$$;
REVOKE ALL ON FUNCTION org.paper_confirmation_view(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.paper_confirmation_view(text) TO app_rw;

-- 6.2 org.answer_paper_confirmation：對方確認或否認
-- 輸入：p_answer 是 confirmed 或 declined。p_notice_version 是對方讀過的告知版本（必填）。
--   p_statement_version 確認時必填（確認文字的版本），否認時必須是空。p_reason 否認的選填原因（200 字內）。
--   p_ua_sha256 是使用者代理字串的 SHA-256。輸入形狀不對丟 22023，這個檢查在查碼之前，與碼是否有效無關。
-- 回什麼：有效的連結回一列 (連結 ID、結果、簽署任務編號、要送的事件、事件去重鍵)，其餘零列。
--   事件是 completed（全部的對方席位都已確認）、declined（這位否認），或空（還在等別的對方）。
--   不回別的對方的人數與狀態：事件只在最後一位確認或這一位否認時出現，空值不說明還缺誰。
-- 冪等：同一個碼用相同的答案再送一次，不新增、不改任何資料，回與第一次相同的列，所以呼叫端能重送事件（去重鍵相同，
--   簽署模組只處理一次）。這是讓「提交後、送事件前」中斷的請求能補送。答案不同或其他無效情況回零列。
-- 序列化：先鎖紙本簽署列，所以兩位對方同時確認時，後到的一定看得到先到的結果，完成事件只出現一次。
-- 去重鍵：declined 是「連結 ID:declined」。completed 是「最後一位確認的連結 ID:completed」（確認時間最晚者，同時間取 ID 大者）。
-- 只增不改：結果欄位只從空變成有值一次，由觸發器 org.paper_confirmations_before_update 保證。
CREATE FUNCTION org.answer_paper_confirmation(
  p_code_hash text, p_answer text, p_notice_version text, p_statement_version text, p_reason text, p_ua_sha256 text
)
RETURNS TABLE (confirmation_id text, outcome text, task_ref text, event_type text, event_key text, occurred_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text;
  v_cid     text;
  v_signing org.paper_signings;
  v_conf    org.paper_confirmations;
  v_task    org.sign_tasks;
  v_event   text;
  v_key     text;
  v_at      timestamptz;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.answer_paper_confirmation 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_answer IS NULL OR p_answer NOT IN ('confirmed', 'declined')
     OR p_notice_version IS NULL OR p_notice_version !~ '^[A-Za-z0-9._-]{1,40}$'
     OR (p_answer = 'confirmed' AND (p_statement_version IS NULL OR p_statement_version !~ '^[A-Za-z0-9._-]{1,40}$'))
     OR (p_answer = 'declined' AND p_statement_version IS NOT NULL)
     OR (p_reason IS NOT NULL AND (p_answer <> 'declined' OR btrim(p_reason) = '' OR char_length(p_reason) > 200))
     OR p_ua_sha256 IS NULL OR p_ua_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION '確認的輸入格式不對' USING ERRCODE = '22023';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.confirmation_id INTO v_org, v_cid
    FROM control.paper_confirmation_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  -- 先鎖紙本簽署列，同一個任務的各席位依序處理
  SELECT ps.* INTO v_signing
    FROM org.paper_signings ps
    JOIN org.paper_confirmations c ON c.org_id = ps.org_id AND c.paper_signing_id = ps.id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     FOR UPDATE OF ps;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  SELECT c.* INTO v_conf FROM org.paper_confirmations c WHERE c.org_id = v_org AND c.id = v_cid;
  SELECT t.* INTO v_task FROM org.sign_tasks t WHERE t.org_id = v_org AND t.id = v_signing.sign_task_id;
  IF v_task.provider <> 'paper' OR v_conf.revoked_at IS NOT NULL THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;

  IF v_conf.outcome IS NULL THEN
    -- 第一次回答。已過期或任務已結束不接受，逾期不視為確認，也不產生事件
    IF now() >= v_conf.expires_at OR v_task.status <> 'in_progress' THEN
      PERFORM pg_catalog.set_config('app.org_id', '', true);
      RETURN;
    END IF;
    v_at := pg_catalog.clock_timestamp();
    UPDATE org.paper_confirmations c
       SET outcome = p_answer, outcome_at = v_at, notice_version = p_notice_version,
           statement_version = p_statement_version, decline_reason = nullif(btrim(p_reason), ''),
           request_ua_sha256 = p_ua_sha256
     WHERE c.org_id = v_org AND c.id = v_cid;
    v_conf.outcome := p_answer;
  ELSIF v_conf.outcome <> p_answer THEN
    -- 已經用另一個答案回答過，這個碼不能再改答案
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;

  IF v_conf.outcome = 'declined' THEN
    v_event := 'declined';
    v_key := v_cid || ':declined';
  ELSIF NOT EXISTS (
    SELECT 1 FROM org.signers s
     WHERE s.org_id = v_org AND s.sign_task_id = v_signing.sign_task_id
       AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM v_signing.host_role
       AND NOT EXISTS (
         SELECT 1 FROM org.paper_confirmations c
          WHERE c.org_id = v_org AND c.paper_signing_id = v_signing.id AND c.signer_id = s.id
            AND c.revoked_at IS NULL AND c.outcome = 'confirmed')
  ) THEN
    v_event := 'completed';
    SELECT c.id INTO v_key FROM org.paper_confirmations c
     WHERE c.org_id = v_org AND c.paper_signing_id = v_signing.id AND c.revoked_at IS NULL AND c.outcome = 'confirmed'
     ORDER BY c.outcome_at DESC, c.id DESC LIMIT 1;
    v_key := v_key || ':completed';
  END IF;
  SELECT c.outcome_at INTO v_at FROM org.paper_confirmations c WHERE c.org_id = v_org AND c.id = v_cid;
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_cid, v_conf.outcome, v_task.provider_task_ref, v_event, v_key, v_at;
END
$$;
REVOKE ALL ON FUNCTION org.answer_paper_confirmation(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.answer_paper_confirmation(text, text, text, text, text, text) TO app_rw;

-- 6.3 org.read_paper_scan：對方讀掃描檔
-- 回什麼：有效的連結（同 org.paper_confirmation_view 的條件）回一列 (物件 key、SHA-256、位元組數)，其餘零列。
-- 稽核：每次呼叫在簽署任務所屬組織的鏈寫一筆 vault.read（行為者是系統，因為對方沒有帳號），先寫事件才回 key。
--   payload 只放紙本簽署登記 ID、連結 ID 與讀取者種類（counterparty），不放檔名與姓名。
-- 為什麼：掃描檔含雙方的個資。對方只能經有效的連結讀它，每次讀取都留紀錄。
CREATE FUNCTION org.read_paper_scan(p_code_hash text)
RETURNS TABLE (object_key text, sha256 text, byte_size bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text;
  v_cid text;
  v_row record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.read_paper_scan 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.confirmation_id INTO v_org, v_cid
    FROM control.paper_confirmation_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT ps.id AS signing_id, ps.scan_key, ps.scan_sha256, ps.scan_byte_size INTO v_row
    FROM org.paper_confirmations c
    JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
    JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     AND c.revoked_at IS NULL AND c.outcome IS NULL AND now() < c.expires_at
     AND t.provider = 'paper' AND t.status = 'in_progress';
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'paper_signing', v_row.signing_id,
                       jsonb_build_object('confirmation_id', v_cid, 'reader', 'counterparty'));
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.scan_key, v_row.scan_sha256, v_row.scan_byte_size;
END
$$;
REVOKE ALL ON FUNCTION org.read_paper_scan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_paper_scan(text) TO app_rw;
