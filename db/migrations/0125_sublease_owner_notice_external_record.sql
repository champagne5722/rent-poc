-- 轉租通知屋主的第二種完成方式：記錄系統外的書面通知（MIL-259）。由 runner 以 app_owner 執行。編號 0125：0124 是 MIL-254 的。
-- 這是安全相關的 migration：在既有的 org.sublease_owner_notices 加欄位與限制，並改寫它的 BEFORE INSERT 觸發器。
-- 主控會讀全文。
--
-- 法律依據：條例第 29 條第 3 項。包租業應於轉租契約書簽訂後三十日內，以書面通知出租人（屋主）。
-- 條文只寫「書面」，沒有限定紙本或電子（調研 manager-signs-for-owner-law.md 第二題，把握度高）。
-- 平台寄 email 是一種做法。業者在系統外以書面通知屋主，再回平台記錄，是另一種做法。兩種做法掛在同一個節點與同一張表。
-- 平台只記錄業者說的事實，不判斷通知是否送達。「30 日以發出日還是到達日為準」是查過仍沒有答案的法律題，這個 migration 不處理。
--
-- 這一段做什麼：
--   1. org.sublease_owner_notices 加一種來源 external_record（業者記錄系統外的書面通知）。
--      一份轉租合約最多一筆。只增不改（既有的觸發器已擋 UPDATE、DELETE、TRUNCATE）。
--      email 來源的列，欄位限制與以前相同。external_record 的列沒有收件地址、主旨、內文與信，所以那五欄改成可為空，
--      再用一個 CHECK 規定「哪一種來源必須有哪些欄位」，兩種來源不會互相混。
--   2. external_record 的欄位：通知日期（notified_on，必填）、通知方式（notice_method，必填，固定四種）、
--      備註（note，選填，200 字以內）、憑證（evidence_*，選填，只收 PDF，四欄同有同無）。記錄人放在既有的 requested_by_party_id。
--   3. BEFORE INSERT 觸發器改寫。email 來源的檢查一字不改。external_record 另有檢查：
--        - 案件必須是轉租案件，合約必須是這個案件目前已簽完的轉租合約（與 email 來源相同）。
--        - 通知日期不得晚於台北日期的今天。
--        - 記錄人必須是目前請求的使用者（app.party_id）。
--        - 憑證的 key 必須以 org/<org_id>/sublease-notice/ 開頭（由 CHECK 擋）。
--
-- 讀取：
--   1. 仍然只有 org_isolation，沒有 member_read。屋主（owner）是別的組織的案件成員，對這張表是零列。
--   2. 屋主要看到「業者已記錄書面通知」與通知日期。程式走 withCaseMemberTx 的固定 repository 方法，只讀通知日期一欄。
--      備註、通知方式與憑證不給屋主：沒有任何 route 或函式把它們回給非主辦組織的人。
--
-- 這個 migration 不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。權限不變：app_rw 只有 SELECT 與 INSERT。
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. 欄位與限制 ----------------------------------------------------------------------------------
ALTER TABLE org.sublease_owner_notices DROP CONSTRAINT sublease_owner_notices_origin_check;
ALTER TABLE org.sublease_owner_notices
  ADD CONSTRAINT sublease_owner_notices_origin_check CHECK (origin IN ('contract_completed', 'resend', 'external_record'));

ALTER TABLE org.sublease_owner_notices ALTER COLUMN owner_party_id DROP NOT NULL;
ALTER TABLE org.sublease_owner_notices ALTER COLUMN recipient_email DROP NOT NULL;
ALTER TABLE org.sublease_owner_notices ALTER COLUMN subject DROP NOT NULL;
ALTER TABLE org.sublease_owner_notices ALTER COLUMN body_text DROP NOT NULL;
ALTER TABLE org.sublease_owner_notices ALTER COLUMN notification_email_id DROP NOT NULL;

-- notice_method：registered_mail 掛號信、certified_letter 存證信函、hand_delivery_signed 當面交付並簽收、other 其他
ALTER TABLE org.sublease_owner_notices
  ADD COLUMN notified_on            date,
  ADD COLUMN notice_method          text,
  ADD COLUMN note                   text,
  ADD COLUMN evidence_key           text,
  ADD COLUMN evidence_sha256        text,
  ADD COLUMN evidence_name          text,
  ADD COLUMN evidence_content_type  text;

ALTER TABLE org.sublease_owner_notices
  ADD CONSTRAINT sublease_owner_notices_method_check
    CHECK (notice_method IS NULL OR notice_method IN ('registered_mail', 'certified_letter', 'hand_delivery_signed', 'other')),
  ADD CONSTRAINT sublease_owner_notices_note_check
    CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 200)),
  ADD CONSTRAINT sublease_owner_notices_evidence_sha256_check
    CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT sublease_owner_notices_evidence_name_check
    CHECK (evidence_name IS NULL OR (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200)),
  ADD CONSTRAINT sublease_owner_notices_evidence_type_check
    CHECK (evidence_content_type IS NULL OR evidence_content_type = 'application/pdf'),
  ADD CONSTRAINT sublease_owner_notices_evidence_together
    CHECK ((evidence_key IS NULL) = (evidence_sha256 IS NULL)
       AND (evidence_key IS NULL) = (evidence_name IS NULL)
       AND (evidence_key IS NULL) = (evidence_content_type IS NULL)),
  ADD CONSTRAINT sublease_owner_notices_evidence_prefix
    CHECK (evidence_key IS NULL OR starts_with(evidence_key, 'org/' || org_id || '/sublease-notice/'));

-- 哪一種來源必須有哪些欄位。兩種來源不會互相混
ALTER TABLE org.sublease_owner_notices
  ADD CONSTRAINT sublease_owner_notices_shape CHECK (
    CASE WHEN origin = 'external_record' THEN
           recipient_email IS NULL AND subject IS NULL AND body_text IS NULL AND notification_email_id IS NULL AND owner_party_id IS NULL
           AND notified_on IS NOT NULL AND notice_method IS NOT NULL
         ELSE
           recipient_email IS NOT NULL AND subject IS NOT NULL AND body_text IS NOT NULL AND notification_email_id IS NOT NULL AND owner_party_id IS NOT NULL
           AND notified_on IS NULL AND notice_method IS NULL AND note IS NULL AND evidence_key IS NULL
    END);

-- 補寄與記錄一定有人按，自動排入一定沒有人
ALTER TABLE org.sublease_owner_notices DROP CONSTRAINT sublease_owner_notices_requester;
ALTER TABLE org.sublease_owner_notices
  ADD CONSTRAINT sublease_owner_notices_requester CHECK ((origin IN ('resend', 'external_record')) = (requested_by_party_id IS NOT NULL));

-- 同一份轉租合約最多記錄一筆。org_id 在唯一鍵內（陷阱 6）
CREATE UNIQUE INDEX sublease_owner_notices_one_external ON org.sublease_owner_notices (org_id, contract_id) WHERE origin = 'external_record';

-- 2. 觸發器 -------------------------------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），讀到的列受呼叫者組織的 RLS 限制。訊息不放 ID、姓名、email 與備註。
-- email 來源的檢查與 0114 相同。external_record 在案件與合約檢查之後，走自己的檢查就回傳。
CREATE OR REPLACE FUNCTION org.sublease_owner_notices_before_insert() RETURNS trigger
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
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_case_kind IS DISTINCT FROM 'sublease' THEN
    RAISE EXCEPTION '只有轉租案件能記通知屋主';
  END IF;
  IF NEW.master_case_id IS DISTINCT FROM v_linked THEN
    RAISE EXCEPTION '通知記的包租案件必須是轉租案件連到的包租案件';
  END IF;

  -- 合約必須是這個案件目前的合約，是轉租合約，而且已經簽完。簽完之前沒有簽約這件事，也就沒有通知的義務
  IF v_current IS DISTINCT FROM NEW.contract_id OR NOT EXISTS (
       SELECT 1 FROM org.contracts c
        WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id AND c.case_id = NEW.case_id
          AND c.contract_type = 'sublease' AND c.status = 'completed') THEN
    RAISE EXCEPTION '通知必須對應轉租案件目前已簽完的轉租合約';
  END IF;

  IF NEW.origin = 'external_record' THEN
    -- 通知日期不得晚於台北日期的今天
    IF NEW.notified_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
      RAISE EXCEPTION '通知日期不得晚於今天';
    END IF;
    -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.requested_by_party_id <> current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '記錄人必須是目前請求的使用者';
    END IF;
    RETURN NEW;
  END IF;

  -- 收件人必須是案件現在有效的 owner 成員，地址必須是他帳號的 email。呼叫端不能指定別的地址
  SELECT p.email INTO v_owner_mail
    FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
   WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.owner_party_id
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

-- 3. 權限與 RLS ---------------------------------------------------------------------------------
-- 不變：REVOKE ALL FROM PUBLIC、app_rw 只有 SELECT 與 INSERT、ENABLE 與 FORCE RLS、只有 org_isolation 政策。
-- 觸發器函式是 INVOKER，沒有 SECURITY DEFINER，與 0114 相同。
