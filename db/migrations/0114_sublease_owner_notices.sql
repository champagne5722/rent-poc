-- 轉租簽約後通知屋主的留存（MIL-211 資料段二甲，租賃住宅市場發展及管理條例第 29 條第 3 項，個資法第 20 條第 1 項第 1 款）。
-- 由 runner 以 app_owner 執行。編號 0114：0111、0112 是別的票的，0113 給 MIL-227 資料段二甲。
-- 這是安全相關的 migration：新表的內文含次承租人的姓名與通訊地址，收件人是另一個組織的屋主。主控會讀全文。
--
-- 法律依據：條例第 29 條第 3 項。包租業應於轉租契約書簽訂後三十日內，把轉租標的範圍、租賃期間及次承租人資訊，
-- 以書面通知出租人（屋主）。通知含次承租人的姓名與通訊地址，不含身分證字號、電話與 email（個資法第 20 條第 1 項第 1 款：
-- 法律明文規定的利用）。電子形式要算書面，必須留存寄出的時間、收件地址與內文，而且取得出來（調研第 5 題）。
--
-- 這一段做什麼：
--   1. org.sublease_owner_notices：每一次通知屋主留一列。只增不改。列內存收件地址、主旨、內文的原文，
--      並指向 org.notification_emails 的那一封信。寄出時間（sent_at）在那一封信上，由派送者寫入，這張表不重複記。
--   2. BEFORE INSERT 觸發器守門。資料庫不信任呼叫端傳來的收件人：
--        - 案件必須是轉租案件，合約必須是這個案件目前的合約，而且已經簽完。
--        - 收件人必須是這個案件現在有效的 owner 成員，收件地址必須等於那個人帳號的 email。
--        - 內文與主旨必須與實際排入寄送的那一封信一致。
--      所以即使應用程式寫錯，也不能把次承租人的資料記成寄給別人。
--   3. 只增不改：UPDATE、DELETE、TRUNCATE 都由觸發器與權限擋下。
--
-- 不洩漏：
--   1. 只有 org_isolation，沒有 member_read。屋主（owner）是別的組織的案件成員，對這張表是零列。
--      承租人、共同承租人、出租人（業者的人員）也一樣：成員讀取一律不開，只有主辦組織讀得到。
--   2. 站內通知與稽核事件不放次承租人的資料。內文只在這張表與 org.notification_emails，兩張表都只有 org_isolation。
--   3. 這個 migration 不新增任何給屋主或承租人的函式。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. org.sublease_owner_notices ----------------------------------------------------------------
-- origin：contract_completed 是轉租合約簽完時自動排入。resend 是業者在案件頁補寄，requested_by_party_id 記是誰按的。
-- master_case_id：寄出當下，轉租案件連到的包租案件。舊的轉租案件沒有連結時是 NULL。
CREATE TABLE org.sublease_owner_notices (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  sublease_case_id      text NOT NULL,
  master_case_id        text,
  contract_id           text NOT NULL,
  owner_party_id        text NOT NULL REFERENCES control.parties (id),
  recipient_email       text NOT NULL CHECK (recipient_email ~ '^[^@\s,;]+@[^@\s,;]+$'),
  subject               text NOT NULL CHECK (btrim(subject) <> '' AND subject !~ '[\r\n]' AND char_length(subject) <= 200),
  body_text             text NOT NULL CHECK (btrim(body_text) <> '' AND char_length(body_text) <= 5000),
  notification_email_id text NOT NULL,
  origin                text NOT NULL CHECK (origin IN ('contract_completed', 'resend')),
  requested_by_party_id text REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 外鍵都含 org_id（陷阱 5）：通知只能掛在同一個組織的案件、合約與信上
  FOREIGN KEY (org_id, sublease_case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, master_case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, notification_email_id) REFERENCES org.notification_emails (org_id, id),
  -- 補寄一定有人按，自動排入一定沒有人
  CONSTRAINT sublease_owner_notices_requester CHECK ((origin = 'resend') = (requested_by_party_id IS NOT NULL))
);

-- 同一份轉租合約只自動排入一次。補寄不限次數。org_id 在唯一鍵內（陷阱 6）
CREATE UNIQUE INDEX sublease_owner_notices_one_auto ON org.sublease_owner_notices (org_id, contract_id) WHERE origin = 'contract_completed';
CREATE INDEX sublease_owner_notices_by_case ON org.sublease_owner_notices (org_id, sublease_case_id, created_at DESC, id DESC);

-- 2. 觸發器 -------------------------------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件、合約、信都看不到，
-- 查不到就一律拒絕。訊息不放 ID、姓名與 email。
CREATE FUNCTION org.sublease_owner_notices_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind  text;
  v_linked     text;
  v_current    text;
  v_owner_mail text;
  v_email      org.notification_emails;
BEGIN
  SELECT k.case_kind, k.linked_master_lease_case_id, k.current_contract_id
    INTO v_case_kind, v_linked, v_current
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.sublease_case_id;
  IF v_case_kind IS DISTINCT FROM 'sublease' THEN
    RAISE EXCEPTION '只有轉租案件能記通知屋主';
  END IF;
  IF NEW.master_case_id IS DISTINCT FROM v_linked THEN
    RAISE EXCEPTION '通知記的包租案件必須是轉租案件連到的包租案件';
  END IF;

  -- 合約必須是這個案件目前的合約，是轉租合約，而且已經簽完。簽完之前沒有簽約這件事，也就沒有通知的義務
  IF v_current IS DISTINCT FROM NEW.contract_id OR NOT EXISTS (
       SELECT 1 FROM org.contracts c
        WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id AND c.case_id = NEW.sublease_case_id
          AND c.contract_type = 'sublease' AND c.status = 'completed') THEN
    RAISE EXCEPTION '通知必須對應轉租案件目前已簽完的轉租合約';
  END IF;

  -- 收件人必須是案件現在有效的 owner 成員，地址必須是他帳號的 email。呼叫端不能指定別的地址
  SELECT p.email INTO v_owner_mail
    FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
   WHERE m.org_id = NEW.org_id AND m.case_id = NEW.sublease_case_id AND m.party_id = NEW.owner_party_id
     AND m.relation = 'owner' AND m.valid_period @> now();
  IF v_owner_mail IS NULL OR lower(btrim(v_owner_mail)) <> lower(btrim(NEW.recipient_email)) THEN
    RAISE EXCEPTION '收件人必須是轉租案件現在有效的屋主，地址必須是屋主帳號的 email';
  END IF;

  -- 留存的內容必須與實際排入寄送的那一封信一致，而且信還沒有寄出
  SELECT * INTO v_email FROM org.notification_emails e WHERE e.org_id = NEW.org_id AND e.id = NEW.notification_email_id;
  IF v_email.id IS NULL
     OR v_email.kind <> 'sublease.owner_notice'
     OR lower(btrim(v_email.to_email)) <> lower(btrim(NEW.recipient_email))
     OR v_email.subject <> NEW.subject
     OR v_email.body_text <> NEW.body_text
     OR v_email.sent_at IS NOT NULL THEN
    RAISE EXCEPTION '留存的收件地址、主旨與內文必須與排入寄送的信一致';
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION org.sublease_owner_notices_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：通知屋主的紀錄只增不改', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER sublease_owner_notices_before_insert BEFORE INSERT ON org.sublease_owner_notices
  FOR EACH ROW EXECUTE FUNCTION org.sublease_owner_notices_before_insert();
CREATE TRIGGER sublease_owner_notices_immutable BEFORE UPDATE OR DELETE ON org.sublease_owner_notices
  FOR EACH ROW EXECUTE FUNCTION org.sublease_owner_notices_forbid_change();
CREATE TRIGGER sublease_owner_notices_no_truncate BEFORE TRUNCATE ON org.sublease_owner_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.sublease_owner_notices_forbid_change();

-- 3. 權限 ---------------------------------------------------------------------------------------
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.sublease_owner_notices FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON org.sublease_owner_notices FROM app_rw;
GRANT SELECT, INSERT ON org.sublease_owner_notices TO app_rw;

-- 4. RLS ----------------------------------------------------------------------------------------
-- 只有 org_isolation。不開 member_read：屋主、承租人、出租人的成員讀取一律是零列（滲透測試登記為沒有成員讀取）。
ALTER TABLE org.sublease_owner_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.sublease_owner_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.sublease_owner_notices
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
