-- #769 相關：前台詢問的重複送出判斷只比對還在處理中的詢問。
-- 0271 的規則是同一個 Email 對同一筆刊登 24 小時內重送時，沿用既有的那一筆、不新增。
-- 但刊登者已把那一筆標成「已結束」或已擬約之後，承租人再送一次也會被吞掉：
-- 前台顯示已送出，刊登者的列表卻看不到。這裡把比對範圍限縮在狀態為新詢問或已聯絡的詢問。
-- 其餘內容與 0271 相同。權限沿用（CREATE OR REPLACE 不改動既有的 GRANT）。

CREATE OR REPLACE FUNCTION org.submit_listing_inquiry(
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
     AND i.status IN ('new', 'contacted')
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
