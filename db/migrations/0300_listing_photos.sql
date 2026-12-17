-- #866：刊登的照片（ADR-0101 決議 6、ADR-0113）。
-- 照片是廣告的內容，所以屬於刊登，不屬於物件。每張存兩個重新編碼過的檔（card 與 full），原始檔不留存。
-- 前台只讀得到照片編號與順序。檔案位置含組織編號，只能經 org.published_listing_photo_file 取得。
--
-- 這支 migration 只新增表、函式與觸發器，不改 org.listings 與 org.listings_sync_published。

-- 1. 上限 ------------------------------------------------------------------------
-- 10 張是儲存量的設定值，不是法律要求。資料庫與 TypeScript（MAX_PHOTOS_PER_LISTING）各一份，測試核對兩邊相同。
CREATE FUNCTION org.listing_photo_limit() RETURNS integer
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$ SELECT 10 $$;

-- 2. org.listing_photos -------------------------------------------------------------
-- 順序是 (position, id)，第一張是封面。設封面時把 position 改成目前最小值減 1，所以得是負數。
CREATE TABLE org.listing_photos (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id      text NOT NULL REFERENCES control.orgs (id),
  listing_id  text NOT NULL,
  position    integer NOT NULL,
  card_key    text NOT NULL,
  card_sha256 text NOT NULL CHECK (card_sha256 ~ '^[0-9a-f]{64}$'),
  full_key    text NOT NULL,
  full_sha256 text NOT NULL CHECK (full_sha256 ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CONSTRAINT listing_photos_listing_fk FOREIGN KEY (org_id, listing_id) REFERENCES org.listings (org_id, id),
  CONSTRAINT listing_photos_key_prefix CHECK (
    starts_with(card_key, 'org/' || org_id || '/listing/' || listing_id || '/')
    AND starts_with(full_key, 'org/' || org_id || '/listing/' || listing_id || '/')
  )
);
CREATE INDEX listing_photos_by_listing ON org.listing_photos (org_id, listing_id, position, id);

REVOKE ALL ON org.listing_photos FROM PUBLIC;
REVOKE TRUNCATE ON org.listing_photos FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.listing_photos TO app_rw;

ALTER TABLE org.listing_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.listing_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.listing_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 3. 守門 ------------------------------------------------------------------------
-- 每一種寫入都先鎖刊登那一列。兩個作用：並行上傳排隊計數，不會超過上限；
-- 移除照片和發布同時發生時也排隊，前台不會留下已移除的照片。
CREATE FUNCTION org.listing_photos_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM 1 FROM org.listings l WHERE l.org_id = OLD.org_id AND l.id = OLD.listing_id FOR UPDATE;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'position') IS DISTINCT FROM (to_jsonb(OLD) - 'position') THEN
      RAISE EXCEPTION '刊登照片除了順序不得修改，請移除後重新上傳';
    END IF;
    PERFORM 1 FROM org.listings l WHERE l.org_id = OLD.org_id AND l.id = OLD.listing_id FOR UPDATE;
    RETURN NEW;
  END IF;
  PERFORM 1 FROM org.listings l WHERE l.org_id = NEW.org_id AND l.id = NEW.listing_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '刊登不存在';
  END IF;
  SELECT count(*)::integer INTO v_count FROM org.listing_photos p WHERE p.org_id = NEW.org_id AND p.listing_id = NEW.listing_id;
  IF v_count >= org.listing_photo_limit() THEN
    RAISE EXCEPTION '每筆刊登最多 % 張照片', org.listing_photo_limit();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER listing_photos_guard BEFORE INSERT OR UPDATE OR DELETE ON org.listing_photos
  FOR EACH ROW EXECUTE FUNCTION org.listing_photos_guard();

REVOKE ALL ON FUNCTION org.listing_photo_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.listing_photo_limit() TO app_rw;

-- 4. control.published_listing_photos：前台能讀的照片編號與順序 -----------------------------
-- 下架時公開刊登的那一列被刪除，照片跟著刪除（ON DELETE CASCADE）。
CREATE TABLE control.published_listing_photos (
  photo_id   text PRIMARY KEY,
  listing_id text NOT NULL REFERENCES control.published_listings (listing_id) ON DELETE CASCADE,
  position   integer NOT NULL
);
CREATE INDEX published_listing_photos_by_listing ON control.published_listing_photos (listing_id, position, photo_id);
REVOKE ALL ON control.published_listing_photos FROM PUBLIC, app_rw;
GRANT SELECT ON control.published_listing_photos TO app_rw;

-- 4.1 照片變動時同步。刊登不在刊登中就什麼都不做。
CREATE FUNCTION org.listing_photos_sync_published() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM control.published_listing_photos WHERE photo_id = OLD.id;
    RETURN OLD;
  END IF;
  INSERT INTO control.published_listing_photos AS p (photo_id, listing_id, position)
  SELECT NEW.id, l.listing_id, NEW.position FROM control.published_listings l WHERE l.listing_id = NEW.listing_id
  ON CONFLICT (photo_id) DO UPDATE SET position = EXCLUDED.position;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listing_photos_sync_published() FROM PUBLIC;
CREATE TRIGGER listing_photos_sync_published AFTER INSERT OR UPDATE OR DELETE ON org.listing_photos
  FOR EACH ROW EXECUTE FUNCTION org.listing_photos_sync_published();

-- 4.2 發布時帶出已有的照片。同一事件的觸發器依名稱順序執行，
-- 這個名稱排在 listings_sync_published 之後，所以公開刊登那一列已經存在。
CREATE FUNCTION org.listings_sync_published_photos() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO control.published_listing_photos (photo_id, listing_id, position)
  SELECT p.id, p.listing_id, p.position FROM org.listing_photos p WHERE p.org_id = NEW.org_id AND p.listing_id = NEW.id
  ON CONFLICT (photo_id) DO NOTHING;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listings_sync_published_photos() FROM PUBLIC;
CREATE TRIGGER listings_sync_published_photos AFTER UPDATE OF status ON org.listings
  FOR EACH ROW WHEN (NEW.status = 'published') EXECUTE FUNCTION org.listings_sync_published_photos();

-- 5. org.published_listing_photo_file：前台讀圖片檔 ----------------------------------------
-- 必須在沒有組織脈絡的 control 交易呼叫。照片不在公開刊登（不存在、下架、已移除）時回零列，呼叫端給相同的回應（ADR-0028）。
-- 檔案位置含組織編號，只給伺服端讀檔，不回給前台。
CREATE FUNCTION org.published_listing_photo_file(p_photo_id text, p_size text)
RETURNS TABLE (object_key text, sha256 text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.published_listing_photo_file 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_size IS NULL OR p_size NOT IN ('card', 'full') THEN
    RAISE EXCEPTION '照片尺寸只能是 card 或 full' USING ERRCODE = '22023';
  END IF;
  SELECT r.org_id INTO v_org
    FROM control.published_listing_photos p JOIN control.published_listing_routes r ON r.listing_id = p.listing_id
   WHERE p.photo_id = p_photo_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  RETURN QUERY
    SELECT CASE p_size WHEN 'card' THEN f.card_key ELSE f.full_key END, CASE p_size WHEN 'card' THEN f.card_sha256 ELSE f.full_sha256 END
      FROM org.listing_photos f WHERE f.org_id = v_org AND f.id = p_photo_id;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
END
$$;
REVOKE ALL ON FUNCTION org.published_listing_photo_file(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.published_listing_photo_file(text, text) TO app_rw;
