-- #761：前台的詢問（#569 定案）。詢問屬刊登者的組織，前台只能經 org.submit_listing_inquiry 寫入，不能讀。
-- 平台只轉交詢問：不排時段、不帶看、不代收定金（ADR-0101 決議 9）。viewing_note 只是小林寫的文字。

-- 1. org.listing_inquiries -----------------------------------------------------------
-- status：new（新詢問）、contacted（已聯絡）、drafted（已擬約）、closed（已結束）。
-- contract_id：從這筆詢問擬約時記下（#762）。
-- contact_purged_at：聯絡資料刪除的時間（#765）。刪除後姓名、手機、Email、留言是 NULL。
CREATE TABLE org.listing_inquiries (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  listing_id        text NOT NULL,
  name              text CHECK (name IS NULL OR (btrim(name) <> '' AND char_length(name) <= 40)),
  phone             text CHECK (phone IS NULL OR phone ~ '^[0-9+()\- ]{8,20}$'),
  email             text CHECK (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  viewing_note      text CHECK (viewing_note IS NULL OR char_length(viewing_note) <= 200),
  message           text CHECK (message IS NULL OR char_length(message) <= 1000),
  notice_version    text NOT NULL,
  consented_at      timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'drafted', 'closed')),
  contract_id       text,
  contact_purged_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CONSTRAINT listing_inquiries_listing_fk FOREIGN KEY (org_id, listing_id) REFERENCES org.listings (org_id, id),
  CONSTRAINT listing_inquiries_contact CHECK (
    (contact_purged_at IS NULL AND name IS NOT NULL AND phone IS NOT NULL AND email IS NOT NULL)
    OR (contact_purged_at IS NOT NULL AND name IS NULL AND phone IS NULL AND email IS NULL AND message IS NULL AND viewing_note IS NULL)
  )
);
CREATE INDEX listing_inquiries_org_created ON org.listing_inquiries (org_id, created_at DESC);
CREATE INDEX listing_inquiries_listing ON org.listing_inquiries (org_id, listing_id);

ALTER TABLE org.listing_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.listing_inquiries FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.listing_inquiries
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 修改守門：詢問的來源與小林填的內容不得改（刪除聯絡資料除外）。修改時間由這裡設定。
CREATE FUNCTION org.listing_inquiries_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.listing_id IS DISTINCT FROM OLD.listing_id
     OR NEW.notice_version IS DISTINCT FROM OLD.notice_version OR NEW.consented_at IS DISTINCT FROM OLD.consented_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '詢問的來源、告知紀錄與建立時間不得修改';
  END IF;
  IF NEW.contact_purged_at IS NULL AND (
       NEW.name IS DISTINCT FROM OLD.name OR NEW.phone IS DISTINCT FROM OLD.phone OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.viewing_note IS DISTINCT FROM OLD.viewing_note OR NEW.message IS DISTINCT FROM OLD.message) THEN
    RAISE EXCEPTION '詢問的內容不得修改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER listing_inquiries_guard BEFORE UPDATE ON org.listing_inquiries
  FOR EACH ROW EXECUTE FUNCTION org.listing_inquiries_guard();

-- 2. org.submit_listing_inquiry：前台送出詢問。p_id 是呼叫端產生的 ULID ---------------------------------------------
-- 必須在沒有組織脈絡的 control 交易呼叫。刊登不是刊登中（不存在、下架、格式錯誤）時回零列，
-- 呼叫端給相同的回應（ADR-0028）。
-- 防濫發：同一個 Email 對同一筆刊登 24 小時內只收一筆。重複時回原本那筆、created 是 false，
-- 回應與第一次相同，不讓送出的人分辨。
-- 回什麼：(詢問 ID、收件組織 ID、刊登標題、是否新建)。組織 ID 只給伺服端寫通知，不回給前台。
CREATE FUNCTION org.submit_listing_inquiry(
  p_id text, p_listing_id text, p_name text, p_phone text, p_email text, p_viewing_note text, p_message text, p_notice_version text
)
RETURNS TABLE (inquiry_id text, org_id text, listing_title text, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text;
  v_title text;
  v_id    text;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.submit_listing_inquiry 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RAISE EXCEPTION '詢問 ID 必須是 ULID' USING ERRCODE = '22023';
  END IF;
  IF p_listing_id IS NULL OR p_listing_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, l.title INTO v_org, v_title
    FROM control.published_listing_routes r JOIN control.published_listings l ON l.listing_id = r.listing_id
   WHERE r.listing_id = p_listing_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT i.id INTO v_id FROM org.listing_inquiries i
   WHERE i.org_id = v_org AND i.listing_id = p_listing_id AND lower(i.email) = lower(btrim(p_email))
     AND i.created_at > now() - interval '24 hours'
   ORDER BY i.created_at DESC LIMIT 1;
  IF FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN QUERY SELECT v_id, v_org, v_title, false;
    RETURN;
  END IF;

  INSERT INTO org.listing_inquiries (id, org_id, listing_id, name, phone, email, viewing_note, message, notice_version, consented_at)
  VALUES (
    p_id, v_org, p_listing_id, btrim(p_name), btrim(p_phone), lower(btrim(p_email)),
    nullif(btrim(p_viewing_note), ''), nullif(btrim(p_message), ''), p_notice_version, now()
  )
  RETURNING id INTO v_id;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  RETURN QUERY SELECT v_id, v_org, v_title, true;
END
$$;
REVOKE ALL ON FUNCTION org.submit_listing_inquiry(text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.submit_listing_inquiry(text, text, text, text, text, text, text, text) TO app_rw;
