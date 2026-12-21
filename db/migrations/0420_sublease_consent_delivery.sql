-- 轉租契約書送簽時把附件二交給每一位承租人與共同承租人（#1053，條例第 29 條第 2 項，ADR-0112 決議 5、ADR-0100 決議 3、4、5、7）
--
-- 安全相關：公開入口。持有連結的人不必登入，就讀得到出租人簽的附件二。
--
-- 內容：
--   1. org.case_events 的 type 多一種 sublease_consent_delivery。
--   2. org.sublease_consent_deliveries：每一次交付一列，連同這次交付的合約交付連結。
--   3. control.sublease_consent_link_routes：連結碼的雜湊對到組織。
--   4. org.sublease_consent_delivery_valid：這次交付還算不算數。寄信前、讀狀態與打開連結都用這一個判斷。
--   5. org.open_sublease_consent_link：公開入口讀連結與已簽檔案的唯一函式。
--
-- 設計原則（照紙本簽署的確認連結，0050 的第 1 到 6 點）：
-- 1. 連結碼 32 位元組隨機，資料庫只存 SHA-256。信的內文存在 org.notification_emails，所以內文只放代號，
--    派送當下才產生連結碼並換進要寄出的文字。明碼不進資料庫。
-- 2. 連結 7 天有效（兩處 interval '7 days'；交付信 src/lib/sublease-consent-delivery/content.ts 也寫 7 天，改天數三處一起改，delivery-suite.ts 有比對的測試），每位收件人各自一份。業者取得新的連結時，這位收件人先前的連結立刻作廢。
--    重寄時，信真的寄出之後才作廢先前的連結：寄送失敗時，收件人手上的連結仍能用。
--    收件人更換、合約被拒簽或撤回、案件放棄時，連結失效。重新送簽是另一份合約，要重新交付。
-- 3. 查無、過期、已作廢、已達下載上限，一律回零列，不回應原因。
-- 4. 每次下載在業者的稽核鏈寫一筆。每次交付最多下載 20 次，避免持有連結的人放大寫入（同 org.read_paper_scan）。
-- 5. 附件二不含包租的租金（ADR-0112 決議 5）。函式只回附件二，不回轉租契約書、包租契約書與稽核軌跡檔。

ALTER TABLE org.case_events DROP CONSTRAINT case_events_type_check;
ALTER TABLE org.case_events ADD CONSTRAINT case_events_type_check CHECK (type IN (
    'created', 'succeeded', 'migrated', 'input_rejected',
    'contract_sent', 'contract_completed', 'contract_declined', 'contract_voided',
    'aborted', 'move_out_started', 'move_out_cancelled', 'move_out_inspection_completed',
    'advanced_after_notice', 'closed', 'paper_contract_registered', 'terminated', 'expired',
    'handed_over', 'member_added', 'contract_attached', 'member_replaced',
    'document_sent', 'document_completed', 'document_declined', 'document_voided', 'document_attached',
    'lessor_notified', 'assignee_changed', 'sublease_consent_delivery'));

-- org.sublease_consent_deliveries
-- contract_id：這次交付屬於哪一份轉租契約書。拒簽或撤回後重新送簽是新的一份。
-- origin：系統自動產生的有四種：contract_sent 送簽時，case_activated 生效時補漏，member_added 送簽後加入共同承租人，member_replaced 更正 email。
--   resend 業者重寄，link 業者取得連結自己轉交。
-- reason：系統產生時沒有排入 email 的原因。no_file 沒有已簽的電子檔，no_email 收件人沒有可寄的 email，mail_off 平台目前不寄信。
-- recipient_party_id：收件人。空的代表合約上的承租人沒有 email，所以沒有當事人資料，也不是案件成員。
-- recipient_ended_at：收件人的 email 更正了。之後這次交付的連結與還沒寄出的信都作廢，改回同一個地址也不會復活。
-- code_hash 與 link_*：這次交付的連結。email 的連結在派送當下才產生，重試時換成新的。
CREATE TABLE org.sublease_consent_deliveries (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  contract_id           text NOT NULL,
  document_id           text,
  origin                text NOT NULL CHECK (origin IN ('contract_sent', 'case_activated', 'member_added', 'member_replaced', 'resend', 'link')),
  reason                text CHECK (reason IN ('no_file', 'no_email', 'mail_off')),
  recipient_party_id    text REFERENCES control.parties (id),
  recipient_email       text CHECK (recipient_email ~ '^[^@\s,;]+@[^@\s,;]+$'),
  recipient_ended_at    timestamptz,
  notification_email_id text,
  requested_by_party_id text REFERENCES control.parties (id),
  code_hash             text CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  link_issued_at        timestamptz,
  link_expires_at       timestamptz,
  link_revoked_at       timestamptz,
  download_count        integer NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  first_downloaded_at   timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, code_hash),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, document_id) REFERENCES org.documents (org_id, id),
  FOREIGN KEY (org_id, notification_email_id) REFERENCES org.notification_emails (org_id, id),
  CONSTRAINT sublease_consent_deliveries_email_together CHECK (
    (notification_email_id IS NULL) = (recipient_email IS NULL) AND (notification_email_id IS NULL OR recipient_party_id IS NOT NULL)),
  CONSTRAINT sublease_consent_deliveries_document CHECK ((document_id IS NULL) = (reason IS NOT DISTINCT FROM 'no_file')),
  CONSTRAINT sublease_consent_deliveries_shape CHECK (
    CASE origin
      WHEN 'resend' THEN requested_by_party_id IS NOT NULL AND notification_email_id IS NOT NULL AND reason IS NULL
      WHEN 'link' THEN requested_by_party_id IS NOT NULL AND notification_email_id IS NULL AND reason IS NULL AND code_hash IS NOT NULL
      ELSE requested_by_party_id IS NULL AND (notification_email_id IS NULL) = (reason IS NOT NULL) AND (reason IS NULL OR code_hash IS NULL)
    END),
  CONSTRAINT sublease_consent_deliveries_link_together CHECK (
    (code_hash IS NULL) = (link_issued_at IS NULL) AND (code_hash IS NULL) = (link_expires_at IS NULL)
    AND (link_revoked_at IS NULL OR code_hash IS NOT NULL)),
  CONSTRAINT sublease_consent_deliveries_downloads CHECK ((download_count = 0) = (first_downloaded_at IS NULL))
);
ALTER TABLE org.sublease_consent_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.sublease_consent_deliveries FORCE ROW LEVEL SECURITY;

-- 只有 org_isolation，沒有 member_read：只有主辦組織讀得到收件地址。屋主與承租人都是零列
CREATE POLICY org_isolation ON org.sublease_consent_deliveries
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 同一份合約、同一位收件人，送簽時與生效時各至多一筆
CREATE UNIQUE INDEX sublease_consent_deliveries_one_auto ON org.sublease_consent_deliveries (org_id, contract_id, (coalesce(recipient_party_id, '')), origin)
  WHERE origin IN ('contract_sent', 'case_activated');
-- 業者取得的連結，每位收件人同時只有一個。信裡的連結不受這個限制：寄出之前，先前的連結還要能用
CREATE UNIQUE INDEX sublease_consent_deliveries_one_live_link ON org.sublease_consent_deliveries (org_id, case_id, (coalesce(recipient_party_id, '')))
  WHERE origin = 'link' AND link_revoked_at IS NULL;
CREATE INDEX sublease_consent_deliveries_by_case ON org.sublease_consent_deliveries (org_id, case_id, id DESC);

-- 時間、期限與下載次數由資料庫決定，app_rw 沒有這幾欄的寫入權限
REVOKE ALL ON org.sublease_consent_deliveries FROM PUBLIC, app_rw;
GRANT SELECT ON org.sublease_consent_deliveries TO app_rw;
GRANT INSERT (id, org_id, case_id, contract_id, document_id, origin, reason, recipient_party_id, recipient_email, notification_email_id, requested_by_party_id, code_hash)
  ON org.sublease_consent_deliveries TO app_rw;
GRANT UPDATE (code_hash, link_revoked_at, recipient_ended_at) ON org.sublease_consent_deliveries TO app_rw;

-- control.sublease_consent_link_routes：連結碼的雜湊對到組織（同 control.paper_confirmation_routes）
-- 只由觸發器寫入，app_rw 沒有任何權限。碼是否有效以 org.sublease_consent_deliveries 的列為準：指到的列必須有相同的 code_hash。
CREATE TABLE control.sublease_consent_link_routes (
  code_hash   text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  org_id      text NOT NULL REFERENCES control.orgs (id),
  delivery_id text NOT NULL CHECK (delivery_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON control.sublease_consent_link_routes FROM PUBLIC, app_rw;

-- 寫入前。以呼叫者的身分執行，讀到的列受呼叫者組織的 RLS 限制。資料庫不信任呼叫端給的收件人與文件。訊息不放 ID 與個資。
-- 「誰是收件人」（有效的承租人與共同承租人）的規則寫在三處，改規則時三處一起改：
--   1. 這個觸發器的收件人檢查  2. org.sublease_consent_delivery_valid  3. src/lib/sublease-consent-delivery/target.ts 的 recipientsOf
CREATE FUNCTION org.sublease_consent_deliveries_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_mail text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id
                    AND k.case_kind = 'sublease' AND k.state NOT IN ('draft', 'aborted'))
     OR NOT EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id AND c.contract_type = 'sublease'
                       AND c.id = org.case_contract_id(NEW.org_id, NEW.case_id) AND c.status NOT IN ('draft', 'declined', 'voided')) THEN
    RAISE EXCEPTION '只有轉租契約書送簽後的案件能交付附件二';
  END IF;
  -- 只能交付這件轉租的包租案件上、出租人已簽完的附件二
  IF NEW.document_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM org.documents d
        WHERE d.org_id = NEW.org_id AND d.id = NEW.document_id AND d.document_type = 'sublease_consent' AND d.status = 'completed'
          AND d.case_id = org.case_prerequisite_id(NEW.org_id, NEW.case_id, 'sublet_under')) THEN
    RAISE EXCEPTION '交付的文件必須是包租案件已簽完的附件二';
  END IF;
  IF NEW.requested_by_party_id IS NOT NULL AND NEW.requested_by_party_id IS DISTINCT FROM current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '交付的人必須是目前請求的使用者';
  END IF;
  IF NEW.recipient_party_id IS NOT NULL THEN
    SELECT p.email INTO v_mail
      FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
     WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.recipient_party_id
       AND m.relation IN ('lessee', 'co_lessee') AND upper_inf(m.valid_period)
     LIMIT 1;
    IF v_mail IS NULL OR (NEW.recipient_email IS NOT NULL AND lower(btrim(v_mail)) <> lower(btrim(NEW.recipient_email))) THEN
      RAISE EXCEPTION '收件人必須是轉租案件現在的承租人或共同承租人';
    END IF;
  END IF;
  IF NEW.recipient_email IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM org.notification_emails e
                    WHERE e.org_id = NEW.org_id AND e.id = NEW.notification_email_id AND e.kind = 'sublease.consent_delivery'
                      AND e.sent_at IS NULL AND lower(btrim(e.to_email)) = lower(btrim(NEW.recipient_email))) THEN
      RAISE EXCEPTION '交付必須對應排入寄送的信';
    END IF;
  END IF;
  NEW.created_at := now();
  IF NEW.code_hash IS NOT NULL THEN
    NEW.link_issued_at := now();
    NEW.link_expires_at := now() + interval '7 days';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_deliveries_before_insert() FROM PUBLIC;

-- 修改前。只允許四種修改，一次一種，其餘欄位寫入後不得改：
--   換連結：email 的交付在派送時寫入連結碼，重試時換新的。寄出之後不能再換。
--   作廢：link_revoked_at 從空變成現在。
--   收件人更換：recipient_ended_at 從空變成現在。之後不能再換連結。
--   下載：次數加一。app_rw 沒有這一欄的權限，只有 org.open_sublease_consent_link 寫。
CREATE FUNCTION org.sublease_consent_deliveries_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_link text[] := ARRAY['code_hash', 'link_issued_at', 'link_expires_at', 'link_revoked_at'];
BEGIN
  IF NEW.code_hash IS DISTINCT FROM OLD.code_hash THEN
    IF to_jsonb(NEW) - v_link IS DISTINCT FROM to_jsonb(OLD) - v_link OR NEW.code_hash IS NULL OR OLD.notification_email_id IS NULL OR OLD.recipient_ended_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM org.notification_emails e WHERE e.org_id = OLD.org_id AND e.id = OLD.notification_email_id AND e.sent_at IS NOT NULL) THEN
      RAISE EXCEPTION '附件二的交付紀錄只增不改：只有還沒寄出的信能換連結';
    END IF;
    NEW.link_issued_at := now();
    NEW.link_expires_at := now() + interval '7 days';
    NEW.link_revoked_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.code_hash IS NOT NULL AND OLD.link_revoked_at IS NULL AND NEW.link_revoked_at IS NOT NULL
     AND to_jsonb(NEW) - 'link_revoked_at' IS NOT DISTINCT FROM to_jsonb(OLD) - 'link_revoked_at' THEN
    NEW.link_revoked_at := now();
    RETURN NEW;
  END IF;
  IF OLD.recipient_ended_at IS NULL AND NEW.recipient_ended_at IS NOT NULL
     AND to_jsonb(NEW) - 'recipient_ended_at' IS NOT DISTINCT FROM to_jsonb(OLD) - 'recipient_ended_at' THEN
    NEW.recipient_ended_at := now();
    RETURN NEW;
  END IF;
  IF NEW.download_count = OLD.download_count + 1
     AND to_jsonb(NEW) - 'download_count' IS NOT DISTINCT FROM to_jsonb(OLD) - 'download_count' THEN
    NEW.first_downloaded_at := coalesce(OLD.first_downloaded_at, now());
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '附件二的交付紀錄只增不改';
END
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_deliveries_before_update() FROM PUBLIC;

CREATE FUNCTION org.sublease_consent_deliveries_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '附件二的交付紀錄不得刪除';
END
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_deliveries_forbid_change() FROM PUBLIC;

-- 連結碼寫入後登記路由列。定義者函式，因為 app_rw 沒有路由表的權限。只有觸發器能呼叫，只寫這一列的雜湊、組織與編號。
CREATE FUNCTION org.sublease_consent_deliveries_route() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO control.sublease_consent_link_routes (code_hash, org_id, delivery_id) VALUES (NEW.code_hash, NEW.org_id, NEW.id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_deliveries_route() FROM PUBLIC;

CREATE TRIGGER sublease_consent_deliveries_before_insert BEFORE INSERT ON org.sublease_consent_deliveries
  FOR EACH ROW EXECUTE FUNCTION org.sublease_consent_deliveries_before_insert();
CREATE TRIGGER sublease_consent_deliveries_before_update BEFORE UPDATE ON org.sublease_consent_deliveries
  FOR EACH ROW EXECUTE FUNCTION org.sublease_consent_deliveries_before_update();
CREATE TRIGGER sublease_consent_deliveries_no_delete BEFORE DELETE ON org.sublease_consent_deliveries
  FOR EACH ROW EXECUTE FUNCTION org.sublease_consent_deliveries_forbid_change();
CREATE TRIGGER sublease_consent_deliveries_no_truncate BEFORE TRUNCATE ON org.sublease_consent_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION org.sublease_consent_deliveries_forbid_change();
CREATE TRIGGER sublease_consent_deliveries_route_insert AFTER INSERT ON org.sublease_consent_deliveries
  FOR EACH ROW WHEN (NEW.code_hash IS NOT NULL) EXECUTE FUNCTION org.sublease_consent_deliveries_route();
CREATE TRIGGER sublease_consent_deliveries_route_update AFTER UPDATE ON org.sublease_consent_deliveries
  FOR EACH ROW WHEN (NEW.code_hash IS DISTINCT FROM OLD.code_hash) EXECUTE FUNCTION org.sublease_consent_deliveries_route();

-- org.sublease_consent_delivery_valid：這次交付還算不算數。以呼叫者的身分執行，只讀，別的組織的交付回 false。
-- 合約仍是案件目前的那一份，而且在簽署中或已完成；案件沒有放棄；收件人沒有更換，仍是有效的承租人或共同承租人，email 也相同。
-- 收件人的規則同時寫在 before_insert 觸發器與 src/lib/sublease-consent-delivery/target.ts 的 recipientsOf，改規則時三處一起改。
-- 不看連結的期限與作廢，也不看有沒有寄出。
CREATE FUNCTION org.sublease_consent_delivery_valid(p_org_id text, p_delivery_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM org.sublease_consent_deliveries v
      JOIN org.cases k ON k.org_id = v.org_id AND k.id = v.case_id
      JOIN org.contracts c ON c.org_id = v.org_id AND c.id = v.contract_id
     WHERE v.org_id = p_org_id AND v.id = p_delivery_id AND v.recipient_ended_at IS NULL
       AND k.state NOT IN ('draft', 'aborted')
       AND c.id = org.case_contract_id(v.org_id, v.case_id) AND c.status NOT IN ('draft', 'declined', 'voided')
       AND (v.recipient_party_id IS NULL OR EXISTS (
         SELECT 1 FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
          WHERE m.org_id = v.org_id AND m.case_id = v.case_id AND m.party_id = v.recipient_party_id
            AND m.relation IN ('lessee', 'co_lessee') AND upper_inf(m.valid_period)
            AND (v.recipient_email IS NULL OR lower(btrim(p.email)) = lower(btrim(v.recipient_email))))))
$$;
REVOKE ALL ON FUNCTION org.sublease_consent_delivery_valid(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sublease_consent_delivery_valid(text, text) TO app_rw;

-- org.open_sublease_consent_link：持有連結的人打開連結
-- 誰能呼叫：app_rw，而且交易必須是 control 脈絡（沒有組織、使用者與營運者），不是就丟 42501。登入的人打開連結也不帶任何身分。
-- 輸入：p_code_hash 連結碼的 SHA-256。p_download 為真時算一次下載。
-- 回什麼：有效的連結回一列：業者名稱、租賃標的地址與檔案位置。其他情況零列，不說原因。檔案位置只給伺服器讀檔，不得放進回應。
-- 下載分兩次呼叫：先用 p_download 為假取得檔案位置，檔案讀得到而且內容相符，才用 p_download 為真算一次下載，回到零列時不給檔案。
-- 不得回傳：案件、組織與文件的編號、次承租人與出租人的資料、收件地址、下載次數與期限。
-- 稽核：算一次下載時寫 sublease_consent_delivery.download（行為者是系統，因為次承租人沒有帳號）。payload 只放交付編號。
CREATE FUNCTION org.open_sublease_consent_link(p_code_hash text, p_download boolean)
RETURNS TABLE (practice_name text, property_address text, object_key text, sha256 text, file_name text, content_type text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_limit constant integer := 20;
  v_org text;
  v_id  text;
  v_row record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.open_sublease_consent_link 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.delivery_id INTO v_org, v_id FROM control.sublease_consent_link_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT o.name AS practice_name, coalesce(d.field_values #>> '{units,0,address}', '') AS property_address, v.case_id,
         f.object_key, f.sha256, f.file_name, f.content_type
    INTO v_row
    FROM org.sublease_consent_deliveries v
    JOIN control.orgs o ON o.id = v.org_id
    JOIN org.documents d ON d.org_id = v.org_id AND d.id = v.document_id AND d.status = 'completed'
    JOIN org.sign_tasks t ON t.org_id = d.org_id AND t.subject_type = d.document_type AND t.subject_id = d.id
    JOIN org.sign_task_files f ON f.org_id = t.org_id AND f.sign_task_id = t.id
   -- 收件人是否更換直接比對這一列：等鎖的時候業者更正了 email，取得鎖之後會重新比對，不給舊收件人檔案
   WHERE v.org_id = v_org AND v.id = v_id AND v.code_hash = p_code_hash AND v.recipient_ended_at IS NULL
     AND org.sublease_consent_delivery_valid(v.org_id, v.id)
     AND v.link_revoked_at IS NULL AND now() < v.link_expires_at AND v.download_count < v_limit
     AND f.kind = 'signed_pdf' AND f.status = 'saved' AND f.object_key IS NOT NULL AND f.sha256 IS NOT NULL
   ORDER BY f.saved_at DESC LIMIT 1
     FOR UPDATE OF v;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  IF p_download THEN
    UPDATE org.sublease_consent_deliveries v SET download_count = v.download_count + 1 WHERE v.org_id = v_org AND v.id = v_id;
    PERFORM audit.append('sublease_consent_delivery.download', 'case', v_row.case_id, jsonb_build_object('delivery_id', v_id));
  END IF;
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.practice_name, v_row.property_address, v_row.object_key, v_row.sha256, v_row.file_name, v_row.content_type;
END
$$;
REVOKE ALL ON FUNCTION org.open_sublease_consent_link(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.open_sublease_consent_link(text, boolean) TO app_rw;
