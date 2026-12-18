-- 簽署
--
-- - 簽署任務、簽署人、已簽檔案、outbox（org）與 webhook 路由（control）。
-- - 簽章紀錄（org，只增不改）。
-- - 紙本簽署與公開的確認入口（org、control）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 簽署任務、簽署人、文件紀錄、outbox 與簽署任務路由（MIL-85，ADR-0010、ADR-0012、ADR-0020）。
--
-- subject_id 存簽署標的的 ULID（合約）。簽署標的是多型的（type 加 id），所以沒有外鍵指向合約。
-- 服務商任務編號只留在 org.sign_tasks 與 control.sign_task_routes，簽署模組是唯一持有者（ADR-0010）。

-- org.sign_tasks：簽署任務
-- 服務商 paper 是紙本簽署：沒有外部服務，任務編號由平台產生，路由列的主鍵仍是 (provider, provider_task_ref)（MIL-247）。
-- 簽署模組認得共有人同意書與共有人簽署人（GitHub #536，規格 #505 決議 17、18、19）。
-- 這一節只放寬與新增 CHECK，不新增表與函式，不改任何資料列。
--
-- 做了三件事：
--   1. org.sign_tasks 加 subject_type 的 CHECK，清單是五種簽署標的（含新的 co_owner_consent）。
--      原本這個欄位沒有 CHECK，常數 SIGNING_SUBJECT_TYPES 以外的種類寫得進去。
--   2. org.outbox 加 subject_type 的 CHECK。send_email 列的 subject_type 由通知模組決定（notification_email），
--      不是簽署標的，所以只對簽署動作的列檢查。清單與 org.sign_tasks 相同。
--   3. org.signers 的 role CHECK 加 co_owner。
--
-- 沒有改的部分：
--   - org.signature_records 與 org.signing_lapses 的形狀 CHECK不動。共有人不是執業人員，
--     這兩張表不得出現 co_owner_consent。它們的 subject_type CHECK 沒有這個值，形狀 CHECK 也不放行。
--   - 簽署人表的姓名欄只存遮罩姓名，email 欄存別名。這一節不改欄位，只放寬 role。
--   - 每個簽署任務只有一位簽署人，沿用 (org_id, sign_task_id, position) 唯一鍵，不改依序簽署的假設。
--
-- 既有資料：sign_tasks 與 outbox 現有的列只有 contract 與 handover_certificate 兩種，新 CHECK 一次通過。
-- org.sign_tasks
CREATE TABLE org.sign_tasks (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  provider          text NOT NULL CHECK (provider IN ('dottedsign', 'mock', 'paper')),
  provider_task_ref text NOT NULL,
  subject_type      text NOT NULL,
  subject_id        text NOT NULL CHECK (subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  status            text NOT NULL DEFAULT 'in_progress'
                      CHECK (status IN ('in_progress', 'completed', 'declined', 'voided')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz,
  UNIQUE (org_id, id),
  -- 一個簽署標的最多一個簽署任務（ADR-0010 決議 2）。唯一鍵含 org_id（ADR-0012 陷阱 6）。
  -- 服務商任務編號跨組織的唯一性由 control.sign_task_routes 的主鍵保證
  UNIQUE (org_id, subject_type, subject_id),
  UNIQUE (org_id, provider, provider_task_ref),
  CONSTRAINT sign_tasks_subject_type_check
    CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'co_owner_consent', 'sublease_consent', 'property_disclosure'))
);
-- 簽署任務的建立時間是送簽當下的時間，網站不得寫過去或未來的時間（#856，ADR-0115）
-- UPDATE OF created_at：app_rw 對這張表有 UPDATE，不擋的話建立後可以改成任意時間（guard_row_time 只在欄位改變時檢查）
CREATE TRIGGER sign_tasks_time_guard BEFORE INSERT OR UPDATE OF created_at ON org.sign_tasks
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_time();
-- 簽署任務屬於哪個組織、簽哪一個標的，建立後不得修改（#856，ADR-0115 補充 8）。
-- 服務商事件的時間下界取自簽署任務的建立時間；能改標的，網站就能把任務改指向另一份舊任務的標的，借用它的建立時間寫回溯的事件
CREATE FUNCTION org.sign_tasks_subject_freeze() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id THEN
    RAISE EXCEPTION '簽署任務的組織與簽署標的建立後不得修改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.sign_tasks_subject_freeze() FROM PUBLIC;

CREATE TRIGGER sign_tasks_subject_freeze BEFORE UPDATE OF org_id, subject_type, subject_id ON org.sign_tasks
  FOR EACH ROW EXECUTE FUNCTION org.sign_tasks_subject_freeze();

-- 服務商事件時間的下界（#856，ADR-0115 補充 2 與 8）：簽署任務、合約或文件、案件三者建立時間中最晚的。
-- 事件不可能早於它們之中任何一個。任務、合約、案件的建立時間各有 5 分鐘規則，網站不能回溯。
-- 找不到任務時回空值（呼叫端退回 5 分鐘規則）。org.contracts、org.documents 與 org.cases 在本檔之後才建，函式本文執行時才解析。
CREATE FUNCTION org.sign_task_floor(p_org_id text, p_task_id text) RETURNS timestamptz
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_floor timestamptz;
BEGIN
  SELECT greatest(t.created_at, c.created_at, d.created_at, k.created_at) INTO v_floor
    FROM org.sign_tasks t
    LEFT JOIN org.contracts c ON t.subject_type = 'contract' AND c.org_id = t.org_id AND c.id = t.subject_id
    LEFT JOIN org.documents d ON t.subject_type IN ('sublease_consent', 'property_disclosure') AND d.org_id = t.org_id AND d.id = t.subject_id
    LEFT JOIN org.cases k ON k.org_id = t.org_id AND k.id = coalesce(c.case_id, d.case_id)
   WHERE t.org_id = p_org_id AND t.id = p_task_id;
  RETURN v_floor;
END
$$;
REVOKE ALL ON FUNCTION org.sign_task_floor(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sign_task_floor(text, text) TO app_rw;

ALTER TABLE org.sign_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.sign_tasks FORCE ROW LEVEL SECURITY;

CREATE POLICY member_read ON org.sign_tasks FOR SELECT
  USING (subject_type = 'contract'
         AND EXISTS (SELECT 1 FROM org.contracts c
                      WHERE c.id = sign_tasks.subject_id
                        AND c.case_id IS NOT NULL
                        AND org.case_relations_of_current_party(c.case_id) && ARRAY['lessor', 'mandator', 'mandatary']));

CREATE POLICY org_isolation ON org.sign_tasks
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- org.signers：簽署人
-- 當前簽署人由資料推導：順序最前面的待簽者。電話與身分證字號不得寫入這張表。
-- concurrent_roles：兼任角色，角色字串的 jsonb 陣列，沒有兼任時是 NULL（ADR-0018 決議 9）。
-- 新增角色時放寬 role 的 CHECK。
-- org.signers
-- 先加新的 CHECK 再刪舊的，新舊並存的期間沒有只靠較弱約束的時點。
CREATE TABLE org.signers (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  sign_task_id     text NOT NULL,
  position         integer NOT NULL CHECK (position >= 0),
  role             text NOT NULL CHECK (role IN ('party_a', 'party_b', 'practitioner', 'co_owner')),
  name             text NOT NULL,
  email            text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signed', 'declined')),
  signed_at        timestamptz,
  concurrent_roles jsonb CHECK (concurrent_roles IS NULL OR jsonb_typeof(concurrent_roles) = 'array'),
  UNIQUE (org_id, id),
  UNIQUE (org_id, sign_task_id, position),
  FOREIGN KEY (org_id, sign_task_id) REFERENCES org.sign_tasks (org_id, id)
);
ALTER TABLE org.signers ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.signers FORCE ROW LEVEL SECURITY;

CREATE POLICY member_read ON org.signers FOR SELECT
  USING (EXISTS (SELECT 1 FROM org.sign_tasks t WHERE t.id = signers.sign_task_id));

ALTER TABLE org.signing_lapses ADD CONSTRAINT signing_lapses_org_id_signer_id_fkey
  FOREIGN KEY (org_id, signer_id) REFERENCES org.signers (org_id, id);

CREATE POLICY org_isolation ON org.signers
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 簽署人的簽署時間與失效紀錄的事件時間是服務商的事件時間（#856，ADR-0115）：
-- 不得早於該簽署任務的建立時間，不得晚於資料庫時間 300 秒（control.require_provider_time）。
CREATE FUNCTION org.guard_signer_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_since timestamptz;
BEGIN
  IF NEW.signed_at IS NULL OR (TG_OP = 'UPDATE' AND NEW.signed_at IS NOT DISTINCT FROM OLD.signed_at) THEN
    RETURN NEW;
  END IF;
  v_since := org.sign_task_floor(NEW.org_id, NEW.sign_task_id);
  PERFORM control.require_provider_time(NEW.signed_at, v_since, 'org.signers');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_signer_time() FROM PUBLIC;

CREATE TRIGGER signers_time_guard BEFORE INSERT OR UPDATE OF signed_at ON org.signers
  FOR EACH ROW EXECUTE FUNCTION org.guard_signer_time();

CREATE FUNCTION org.guard_signing_lapse_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_since timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.event_at IS NOT DISTINCT FROM OLD.event_at THEN
    RETURN NEW;
  END IF;
  v_since := org.sign_task_floor(NEW.org_id,
    (SELECT t.id FROM org.sign_tasks t WHERE t.org_id = NEW.org_id AND t.subject_type = NEW.subject_type AND t.subject_id = coalesce(NEW.contract_id, NEW.other_subject_id)));
  PERFORM control.require_provider_time(NEW.event_at, v_since, 'org.signing_lapses');
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_signing_lapse_time() FROM PUBLIC;

CREATE TRIGGER signing_lapses_time_guard BEFORE INSERT OR UPDATE OF event_at ON org.signing_lapses
  FOR EACH ROW EXECUTE FUNCTION org.guard_signing_lapse_time();

-- org.sign_task_files：簽署任務的文件紀錄 (ADR-0010 決議 10)
-- 已簽 PDF 與 Audit Trail File 以簽署任務為鍵。保存結果一律入庫：成功記檔案資訊，失敗記錯誤訊息供補抓。
-- 檔案本體在 data/ 下，這裡只記相對路徑。MIL-87 的 FileStore 完成後改記儲存位置。
-- FileStore 與文件保存（MIL-87，ADR-0012、ADR-0020）。
--
-- 1. org.sign_task_files 改存物件 key 與 SHA-256，不再存本機路徑。key 必須以 org/<org_id>/ 開頭，
--    不同組織的檔案因此不會撞名，資料庫層也擋得住寫錯前綴。
-- 2. org.outbox 的 action 加 save_sign_task_files：全員完成的同一個交易寫入，提交後派送，失敗留待重試。
-- org.sign_task_files
CREATE TABLE org.sign_task_files (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text NOT NULL REFERENCES control.orgs (id),
  sign_task_id text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('signed_pdf', 'audit_trail')),
  status       text NOT NULL CHECK (status IN ('saved', 'failed')),
  file_name    text NOT NULL,
  byte_size    integer,
  content_type text,
  error        text,
  saved_at     timestamptz NOT NULL DEFAULT now(),
  object_key   text,
  sha256       text,
  UNIQUE (org_id, id),
  UNIQUE (org_id, sign_task_id, kind),
  FOREIGN KEY (org_id, sign_task_id) REFERENCES org.sign_tasks (org_id, id),
  CONSTRAINT sign_task_files_sha256_format CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  -- key 以 org/<org_id>/ 開頭：組織前綴由資料庫保證，不只靠程式
  CONSTRAINT sign_task_files_key_has_org CHECK (
    object_key IS NULL OR starts_with(object_key, 'org/' || org_id || '/')
  ),
  -- 保存成功的列一定有 key、SHA-256 與大小
  CONSTRAINT sign_task_files_saved_complete CHECK (
    status <> 'saved' OR (object_key IS NOT NULL AND sha256 IS NOT NULL AND byte_size IS NOT NULL)
  )
);
ALTER TABLE org.sign_task_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.sign_task_files FORCE ROW LEVEL SECURITY;

-- 成員只讀已簽 PDF（kind = 'signed_pdf'），不讀 Audit Trail File。
-- 可讀的關係與 contracts 的 member_read 相同，owner 讀不到（P0-09 AC5）。
CREATE POLICY member_read ON org.sign_task_files FOR SELECT
  USING (kind = 'signed_pdf'
         AND org.case_relations_of_sign_task(org_id, sign_task_id)
             && ARRAY['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary']);

CREATE POLICY org_isolation ON org.sign_task_files
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- org.outbox：對外呼叫的紀錄與重試（ADR-0020 決議 5、6）
-- 業務資料與 outbox 列同交易寫入，提交後在同一請求內派送一次。排程的 drain-outbox（MIL-86）只負責重試。
-- 列只記意圖與結果，不存文件與簽署人個資：撤回、重寄的參數從簽署任務取，建立任務的文件只在記憶體。
--
-- status：
--   pending  等待派送或重試
--   sending  已認領、正在呼叫服務商。停太久的列由程式視為失敗（recoverStaleOutbox）
--   done     完成
--   failed   不自動重試的失敗（建立簽署任務。點點簽沒有冪等鍵，重試會多建任務）
--   dead     重試用完，轉人工處理清單（撤回、重寄）
--   skipped  派送時已不需要（例如撤回之前簽署任務已完成）
-- send_email 列的 subject_type 由通知模組決定（notification_email），不是簽署標的，所以只對簽署動作的列檢查標的種類。
-- 清單與 org.sign_tasks 相同（#536）。action 的清單與 src/lib/signing-module/outbox.ts 的 OUTBOX_ACTIONS 相同，新增動作時兩處一起改。
-- org.outbox
-- outbox 新增動作 send_email
-- subject_type 固定 'notification_email'，subject_id 是 org.notification_emails.id。
-- 它的清單必須包含所有票新增的動作，否則先執行的那份新增的動作會被擋掉。
-- org.outbox
CREATE TABLE org.outbox (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  action            text NOT NULL CHECK (action IN (
    'create_sign_task',
    'void_sign_task',
    'resend_sign_task',
    'save_sign_task_files',
    'send_email'
  )),
  subject_type      text NOT NULL,
  subject_id        text NOT NULL CHECK (subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'sending', 'done', 'failed', 'dead', 'skipped')),
  -- 已派送的次數，認領時加一
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error        text,
  -- 建立任務成功但平台沒記下來時，留下服務商任務編號供人工清理孤兒任務
  provider_task_ref text,
  next_attempt_at   timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz,
  completed_at      timestamptz,
  UNIQUE (org_id, id),
  CONSTRAINT outbox_sign_subject_type_check
  CHECK (
    action = 'send_email'
    OR subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'co_owner_consent', 'sublease_consent', 'property_disclosure')
  )
);
ALTER TABLE org.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.outbox FORCE ROW LEVEL SECURITY;

-- 同一個簽署標的、同一種動作，同時只有一列在進行。防止同時送簽多建任務，也讓撤回與重寄不重複排隊
CREATE UNIQUE INDEX outbox_one_open_per_action
  ON org.outbox (org_id, subject_type, subject_id, action)
  WHERE status IN ('pending', 'sending');

-- drain-outbox 認領到期的列
CREATE INDEX outbox_due ON org.outbox (org_id, next_attempt_at) WHERE status = 'pending';

CREATE POLICY org_isolation ON org.outbox
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- control.sign_task_routes：服務商任務編號對應組織（ADR-0012 決議 5）
-- webhook 沒有組織脈絡，靠這張表查出 org_id，再開組織交易。與簽署任務同交易寫入。
-- control 不掛組織 RLS，權限逐表授予：app_rw 只能讀與新增，不能改、不能刪（路由列寫入後不變）。
-- 不能改用定義者函式查 org.sign_tasks：FORCE 讓函式 owner 也受 RLS 限制，結果是空值。
-- 主鍵 (provider, provider_task_ref) 保證服務商任務編號跨組織唯一，撞號由資料庫擋下。
CREATE TABLE control.sign_task_routes (
  provider          text NOT NULL CHECK (provider IN ('dottedsign', 'mock', 'paper')),
  provider_task_ref text NOT NULL,
  org_id            text NOT NULL REFERENCES control.orgs (id),
  sign_task_id      text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_task_ref),
  UNIQUE (sign_task_id),
  FOREIGN KEY (org_id, sign_task_id) REFERENCES org.sign_tasks (org_id, id)
);

REVOKE ALL ON control.sign_task_routes FROM PUBLIC;

REVOKE ALL ON control.sign_task_routes FROM app_rw;

GRANT SELECT, INSERT ON control.sign_task_routes TO app_rw;

-- ============================================================================
-- 簽章紀錄（MIL-70；ADR-0018 決議 12、ADR-0012）。
--
-- 簽章紀錄只為執業人員席位寫一列，送簽時在簽署模組的送簽交易內寫 snapshot_at_send，
-- 簽署事件時在簽署進度的交易內補 snapshot_at_sign。

-- org.signature_records
-- signer_id 參照 org.signers.id（ULID 文字）。
-- 兩個快照欄位存 jsonb。concurrent_roles 是角色字串的 jsonb 陣列，沒有兼任時是空陣列。
-- 沒有 ON DELETE CASCADE：簽章紀錄只在送簽後才有，送簽後的合約不是草稿，不會被刪。
-- 紀錄存在時，刪除合約由資料庫擋下，而不是讓依據無聲消失。
-- org.signature_records
-- 形狀：段一只放行合約。合約的列必須有 contract_id，不得有 other_subject_id。
-- 同一個標的內，一個席位（rule_id）一列。含 org_id。舊的 (org_id, contract_id, rule_id) 唯一鍵保留不動。
-- 簽章紀錄：放行點交證明
-- 先加新的形狀 CHECK，再刪舊的，最後改名。新舊並存的期間兩條都生效，沒有只靠較弱約束的時點。
-- 點交證明的 ID 必須是同一個組織的點交證明。other_subject_id 為空時（合約的列）外鍵不檢查
-- 標的分兩種欄位：合約放 contract_id，其他標的放 other_subject_id，subject_id 是產生欄位。形狀的 CHECK 保證只有一種有值，
-- 所以點交證明的列不能冒充合約，合約的列也不能指向點交證明。兩個外鍵都含 org_id，別的組織的 ID 寫不進來。
-- 之後加第三種標的（結算單、退還證明）時，另加自己的欄位與外鍵，再擴充形狀 CHECK。沒有放行的種類寫不進來，不會留下沒有外鍵保護的 ID。
CREATE TABLE org.signature_records (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  contract_id      text,
  signer_id        text NOT NULL,
  rule_id          text NOT NULL,
  statute_ref      text NOT NULL,
  rule_version     integer NOT NULL,
  practitioner_id  text NOT NULL,
  employment_id    text NOT NULL,
  entity_id        text NOT NULL,
  license_kind     text NOT NULL,
  concurrent_roles jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(concurrent_roles) = 'array'),
  snapshot_at_send jsonb NOT NULL CHECK (jsonb_typeof(snapshot_at_send) = 'object'),
  snapshot_at_sign jsonb CHECK (snapshot_at_sign IS NULL OR jsonb_typeof(snapshot_at_sign) = 'object'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  subject_type     text NOT NULL DEFAULT 'contract'
    CONSTRAINT signature_records_subject_type_check
    CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'property_disclosure')),
  other_subject_id text
    CONSTRAINT signature_records_other_subject_id_check
    CHECK (other_subject_id IS NULL OR other_subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  subject_id       text GENERATED ALWAYS AS (COALESCE(contract_id, other_subject_id)) STORED NOT NULL,
  UNIQUE (org_id, id),
  -- 同一份合約內，一個席位（rule_id）一列
  UNIQUE (org_id, contract_id, rule_id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, signer_id) REFERENCES org.signers (org_id, id),
  CONSTRAINT signature_records_subject_rule_key UNIQUE (org_id, subject_type, subject_id, rule_id),
  CONSTRAINT signature_records_subject_shape
  CHECK (
    (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL)
    OR (subject_type IN ('handover_certificate', 'property_disclosure') AND contract_id IS NULL AND other_subject_id IS NOT NULL)
  )
);
ALTER TABLE org.signature_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.signature_records FORCE ROW LEVEL SECURITY;

CREATE INDEX signature_records_contract ON org.signature_records (org_id, contract_id);

CREATE POLICY org_isolation ON org.signature_records
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 簽章紀錄與簽署失效紀錄支援合約以外的簽署標的（MIL-138 段一，ADR-0051 決議 1，MIL-131）。
--
-- 為什麼改：點交證明是簽署標的。執業人員簽章寫簽章紀錄，簽署失效寫失效紀錄。
-- 這兩張表原本只能指向合約，所以要先改表，點交證明的寫入路徑才接得上（段二）。
--
-- 做法：兩張表各加三個欄位。
--   subject_type     標的種類。值沿用 SIGNING_SUBJECT_TYPES。既有的列補成 'contract'（欄位預設值）。
--   other_subject_id 合約以外的標的 ID。段一一律是空的。
--   subject_id       產生欄位，等於 COALESCE(contract_id, other_subject_id)。唯一鍵用它。
-- contract_id 保留，仍有複合外鍵 (org_id, contract_id) 指向 org.contracts。
-- 合約的列因此仍受外鍵保護：標的 ID 指向不存在的合約，或別的組織的合約，資料庫擋下。

-- 寫入後不得修改（資料庫層，不只靠 repository 沒有開放修改）
-- 例外只有 snapshot_at_sign 從 NULL 補成一次值。刪除一律擋下。
-- 比較用 IS DISTINCT FROM：欄位為空時也要正確判斷。
-- 寫入後不得修改：守門多檢查兩個新欄位（subject_id 由兩個欄位產生，不用另外比對）。
CREATE FUNCTION org.signature_records_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '簽章紀錄不得刪除';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
     OR OLD.org_id IS DISTINCT FROM NEW.org_id
     OR OLD.subject_type IS DISTINCT FROM NEW.subject_type
     OR OLD.contract_id IS DISTINCT FROM NEW.contract_id
     OR OLD.other_subject_id IS DISTINCT FROM NEW.other_subject_id
     OR OLD.signer_id IS DISTINCT FROM NEW.signer_id
     OR OLD.rule_id IS DISTINCT FROM NEW.rule_id
     OR OLD.statute_ref IS DISTINCT FROM NEW.statute_ref
     OR OLD.rule_version IS DISTINCT FROM NEW.rule_version
     OR OLD.practitioner_id IS DISTINCT FROM NEW.practitioner_id
     OR OLD.employment_id IS DISTINCT FROM NEW.employment_id
     OR OLD.entity_id IS DISTINCT FROM NEW.entity_id
     OR OLD.license_kind IS DISTINCT FROM NEW.license_kind
     OR OLD.concurrent_roles IS DISTINCT FROM NEW.concurrent_roles
     OR OLD.snapshot_at_send IS DISTINCT FROM NEW.snapshot_at_send
     OR OLD.created_at IS DISTINCT FROM NEW.created_at
     OR (OLD.snapshot_at_sign IS NOT NULL AND OLD.snapshot_at_sign IS DISTINCT FROM NEW.snapshot_at_sign)
  THEN
    RAISE EXCEPTION '簽章紀錄寫入後不得修改';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION org.signature_records_guard() FROM PUBLIC;

CREATE TRIGGER signature_records_immutable
  BEFORE UPDATE ON org.signature_records
  FOR EACH ROW EXECUTE FUNCTION org.signature_records_guard();

CREATE TRIGGER signature_records_no_delete
  BEFORE DELETE ON org.signature_records
  FOR EACH ROW EXECUTE FUNCTION org.signature_records_guard();

-- ============================================================================
-- 紙本簽署二：確認連結與公開的確認入口（MIL-248，spec MIL-207）。
-- 安全相關：新增兩張 org 表與 RLS、一張 control 路由表、四個公開入口用的定義者函式。
--
-- 流程：業者在紙本上與對方簽章後，上傳掃描檔（MIL-249）。平台替每位對方產生一個確認連結，業者在系統外交給對方。
-- 平台不寄信。對方不必註冊，打開連結，讀個資告知與掃描檔，按確認或否認。
-- 全部的對方席位都確認，簽署模組才收到完成事件。任何一位否認，簽署模組收到拒簽事件。逾期不視為確認，不產生任何事件。
-- 事件由 TypeScript 在提交後送進簽署模組的 ingestDirectEvent。這一節的函式只決定「要送什麼事件」與去重鍵。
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

-- org.paper_signings：每個紙本任務一列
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
ALTER TABLE org.paper_signings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.paper_signings FORCE ROW LEVEL SECURITY;

-- org.paper_confirmations：每個發出的確認連結一列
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
-- 誰能呼叫：表的 CHECK 以寫入者的權限執行它，所以 app_rw 要有 EXECUTE。它是純函式，不讀任何表，也不是定義者函式。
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
REVOKE ALL ON FUNCTION org.paper_snapshot_wellformed(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.paper_snapshot_wellformed(jsonb) TO app_rw;

-- 計數欄
-- 既有的列從 0 起算。app_rw 對這一欄沒有 INSERT 與 UPDATE 權限。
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
  scan_read_count   integer NOT NULL DEFAULT 0 CHECK (scan_read_count >= 0),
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
ALTER TABLE org.paper_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.paper_confirmations FORCE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX paper_confirmations_one_live_per_seat
  ON org.paper_confirmations (org_id, paper_signing_id, signer_id) WHERE revoked_at IS NULL;

-- control.paper_confirmation_routes：碼的雜湊對到組織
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

-- 觸發器
-- 紙本簽署登記寫入前。以呼叫者的身分執行，讀到的列受呼叫者組織的 RLS 限制。訊息不放 ID、檔名與姓名。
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

-- 確認連結寫入前。期限與時間由資料庫決定，結果欄位必須是空的。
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

-- 紙本簽署登記與確認連結的刪除與清空。誰能呼叫：只有觸發器。
CREATE FUNCTION org.paper_signing_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：紙本簽署登記只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.paper_signing_forbid_change() FROM PUBLIC;

-- 確認連結寫入後，登記路由列。定義者函式，因為 app_rw 沒有路由表的權限。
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

CREATE TRIGGER paper_confirmations_no_delete BEFORE DELETE ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_signing_forbid_change();

CREATE TRIGGER paper_confirmations_no_truncate BEFORE TRUNCATE ON org.paper_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION org.paper_signing_forbid_change();

-- 權限與 RLS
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

CREATE POLICY org_isolation ON org.paper_signings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY org_isolation ON org.paper_confirmations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 公開入口的定義者函式
-- 四個函式共同的規則：
--   誰能呼叫：app_rw，而且交易必須是 control 脈絡（app.org_id、app.party_id、app.operator_id 都是空的），不是就丟 42501。
--     公開的 route 不論訪客有沒有登入都用 control 脈絡，所以登入的組織成員打開連結也看不到組織資料。
--     這道檢查擋的是應用程式走錯脈絡，不是惡意的 app_rw 連線（惡意連線自己能開 control 脈絡，碼仍然要猜 256 位元）。
--   輸入：連結碼的雜湊（p_code_hash）。格式不是 64 個小寫 16 進位字元，回零列。
--   不回應原因：碼查無、已過期、已作廢、已有結果、任務已結束，都回零列。
--   結束前還原 app.org_id 為空，所以呼叫之後同一個交易仍是 control 脈絡。
--   search_path 固定為 pg_catalog 與 pg_temp，函式內全部用 schema 限定的名稱。
--
-- org.paper_confirmation_view：確認頁的資料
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

-- org.answer_paper_confirmation：對方確認或否認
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

-- ============================================================================
-- 紙本簽署三：對方讀掃描檔的次數上限（MIL-249，spec MIL-207）。
-- 安全相關：改一張 org 表的更新觸發器與一個公開入口的定義者函式。
--
-- 問題：org.read_paper_scan 每次呼叫都在簽署任務所屬組織的稽核鏈寫一筆 vault.read。
-- 持有連結碼的人重複讀取會放大寫入（MIL-248 回報題 3）。
-- 做法：每個確認連結最多讀 20 次，記在確認連結列的計數欄 scan_read_count。不新增表。
--   超過上限回零列，與無效連結相同（呼叫端回同一個 404），而且不寫稽核事件。
--   其他三個公開函式不寫入任何資料，不加上限。不做依 IP 的頻率限制：碼是 256 位元，無效的請求不寫任何東西。
--
-- 設計原則：
-- 1. 計數只增不減，一次只加一。誰也不能把它歸零或改成別的值：app_rw 沒有這個欄位的寫入權限，
--    只有 org.read_paper_scan（定義者函式）寫它，觸發器再擋一層。
-- 2. 計數與讀取同一個交易。先鎖連結列，所以兩個同時的請求依序處理，上限不會被並行突破。
-- 3. 只有有效的讀取才計數：無效、已過期、已作廢、已有結果、任務已結束都不計，也不寫稽核事件。
-- 4. 上限 20 寫在函式裡。

-- 確認連結的修改觸發器
-- 取代 org.paper_confirmations_before_update。允許三種一次性或單調的變化，其餘欄位一律不能改：
--   作廢：還沒有結果也沒有作廢的列，寫入 revoked_at 與 revoked_by（目前請求的使用者）。時間由資料庫決定。
--   結果：還沒有結果也沒有作廢的列，寫入結果的六個欄位。
--   讀取計數：scan_read_count 加一，而且同一次修改不得改任何其他欄位。已作廢或已有結果的連結不能再計數。
CREATE FUNCTION org.paper_confirmations_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_strip text[] := ARRAY['revoked_at', 'revoked_by', 'outcome', 'outcome_at', 'notice_version', 'statement_version',
                          'decline_reason', 'request_ua_sha256', 'scan_read_count'];
  v_old   jsonb := to_jsonb(OLD) - v_strip;
  v_new   jsonb := to_jsonb(NEW) - v_strip;
BEGIN
  IF v_old IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION '確認紀錄只增不改：不能改作廢與結果以外的欄位';
  END IF;
  IF OLD.revoked_at IS NOT NULL OR OLD.outcome IS NOT NULL THEN
    RAISE EXCEPTION '確認紀錄只增不改：已作廢或已有結果的連結不能再改';
  END IF;
  IF NEW.scan_read_count IS DISTINCT FROM OLD.scan_read_count THEN
    -- 讀取計數：一次只加一，而且不得同時作廢或寫入結果
    IF NEW.scan_read_count <> OLD.scan_read_count + 1
       OR (to_jsonb(OLD) - 'scan_read_count') IS DISTINCT FROM (to_jsonb(NEW) - 'scan_read_count') THEN
      RAISE EXCEPTION '確認紀錄只增不改：讀取計數一次只能加一，而且不能同時改別的欄位';
    END IF;
    RETURN NEW;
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

CREATE TRIGGER paper_confirmations_before_update BEFORE UPDATE ON org.paper_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.paper_confirmations_before_update();

-- org.read_paper_scan：對方讀掃描檔
-- 回什麼：有效的連結（同 org.paper_confirmation_view 的條件）回一列 (物件 key、SHA-256、位元組數)，其餘零列。
-- 稽核：每次呼叫在簽署任務所屬組織的鏈寫一筆 vault.read（行為者是系統，因為對方沒有帳號），先寫事件才回 key。
--   payload 只放紙本簽署登記 ID、連結 ID 與讀取者種類（counterparty），不放檔名與姓名。
-- 為什麼：掃描檔含雙方的個資。對方只能經有效的連結讀它，每次讀取都留紀錄。
-- org.read_paper_scan：加上讀取次數上限
--
--   a. 讀連結列時加 FOR UPDATE OF c，並多讀 scan_read_count。
--   b. 計數已達 20 時回零列，不計數、不寫稽核事件。沒達 20 時先計數，再寫稽核事件，再回 key。
-- 回什麼：有效的連結回一列 (物件 key、SHA-256、位元組數)，其餘零列。
-- 鎖的順序：只鎖連結列，再寫稽核鏈。org.answer_paper_confirmation 先鎖紙本簽署列再改連結列，不寫稽核鏈，所以沒有循環等待。
CREATE FUNCTION org.read_paper_scan(p_code_hash text)
RETURNS TABLE (object_key text, sha256 text, byte_size bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  -- 每個確認連結最多讀 20 次
  v_limit constant integer := 20;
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
  SELECT ps.id AS signing_id, ps.scan_key, ps.scan_sha256, ps.scan_byte_size, c.scan_read_count INTO v_row
    FROM org.paper_confirmations c
    JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
    JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     AND c.revoked_at IS NULL AND c.outcome IS NULL AND now() < c.expires_at
     AND t.provider = 'paper' AND t.status = 'in_progress'
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  -- 已讀滿上限：與無效連結相同，零列，不計數，不寫稽核事件
  IF v_row.scan_read_count >= v_limit THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  UPDATE org.paper_confirmations c SET scan_read_count = c.scan_read_count + 1 WHERE c.org_id = v_org AND c.id = v_cid;
  PERFORM audit.append('vault.read', 'paper_signing', v_row.signing_id,
                       jsonb_build_object('confirmation_id', v_cid, 'reader', 'counterparty'));
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.scan_key, v_row.scan_sha256, v_row.scan_byte_size;
END
$$;
REVOKE ALL ON FUNCTION org.read_paper_scan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_paper_scan(text) TO app_rw;
