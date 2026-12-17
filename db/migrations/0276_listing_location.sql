-- #820：刊登的位置與公開刊登的大概位置（#818 定案，ADR-0109）。
-- 刊登者標的位置只存在 org.listings，RLS 隔離。前台只讀得到偏移過的大概位置。
-- 既有的刊登沒有位置，大概位置是 NULL。

-- 1. 刊登者標的位置 -----------------------------------------------------------------
-- 兩欄同時有值或同時沒有。範圍是臺灣、澎湖、金門與馬祖（應用程式先擋，訊息在 src/lib/listings/input.ts）。
ALTER TABLE org.listings
  ADD COLUMN marked_lat double precision,
  ADD COLUMN marked_lng double precision,
  ADD CONSTRAINT listings_marked_location CHECK (
    (marked_lat IS NULL AND marked_lng IS NULL)
    OR (marked_lat IS NOT NULL AND marked_lng IS NOT NULL AND marked_lat BETWEEN 21.8 AND 26.5 AND marked_lng BETWEEN 118.1 AND 122.2)
  );

ALTER TABLE control.published_listings
  ADD COLUMN approx_lat double precision,
  ADD COLUMN approx_lng double precision,
  ADD CONSTRAINT published_listings_approx_location CHECK ((approx_lat IS NULL) = (approx_lng IS NULL));

-- 2. 偏移用的密值 --------------------------------------------------------------------
-- repo 是公開的，所以算法公開也不能被反推，靠的是這個只存在資料庫的隨機值。
-- app_rw 沒有任何權限，只有同步公開刊登的觸發器讀得到。密值換掉時，全部大概位置會跟著改變，舊位置與新位置能交叉比對，所以不換。
CREATE TABLE control.listing_location_secret (
  id     boolean PRIMARY KEY DEFAULT true CHECK (id),
  secret text NOT NULL CHECK (char_length(secret) >= 64)
);
REVOKE ALL ON control.listing_location_secret FROM PUBLIC, app_rw;
INSERT INTO control.listing_location_secret (secret) VALUES (gen_random_uuid()::text || gen_random_uuid()::text);

-- 3. 大概位置 ------------------------------------------------------------------------
-- 偏移量由密值、刊登者的組織與位置所在的小格（約 50 公尺見方）決定，在圓內均勻分布。
-- 同一個組織在同一小格的偏移量永遠相同，所以多次修改、重新刊登與同一棟的多間租屋，都不能用平均推回原位置。
-- 組織必須算進去：不算時，任何刊登者都能用自己的刊登逐格試出偏移量，再套到別人的刊登。
-- 上限 198 公尺，不是 200：留給小數 5 位的進位與球面近似的誤差，原位置一定在半徑 200 公尺的圓內。
CREATE FUNCTION control.approx_listing_location(p_org_id text, p_lat double precision, p_lng double precision)
RETURNS TABLE (lat double precision, lng double precision)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_secret text;
  v_hash   text;
  v_radius double precision;
  v_angle  double precision;
BEGIN
  IF p_lat IS NULL OR p_lng IS NULL THEN
    RETURN QUERY SELECT NULL::double precision, NULL::double precision;
    RETURN;
  END IF;
  SELECT s.secret INTO STRICT v_secret FROM control.listing_location_secret s;
  v_hash := encode(sha256(convert_to(
    concat_ws('|', v_secret, p_org_id, floor(p_lat / 0.00045)::bigint, floor(p_lng / 0.0005)::bigint), 'UTF8')), 'hex');
  v_radius := 198 * sqrt(('x' || substr(v_hash, 1, 12))::bit(48)::bigint / 281474976710656.0::double precision);
  v_angle := 2 * pi() * (('x' || substr(v_hash, 13, 12))::bit(48)::bigint / 281474976710656.0::double precision);
  RETURN QUERY SELECT
    round((p_lat + v_radius * cos(v_angle) / 111195)::numeric, 5)::double precision,
    round((p_lng + v_radius * sin(v_angle) / (111195 * cos(radians(p_lat))))::numeric, 5)::double precision;
END
$$;
REVOKE ALL ON FUNCTION control.approx_listing_location(text, double precision, double precision) FROM PUBLIC, app_rw;

-- 4. 同步公開刊登時帶出大概位置 -----------------------------------------------------------
-- 整個函式重寫是因為 PostgreSQL 不能只改一部分。和 0270 的差別只有 v_lat、v_lng 與 approx_lat、approx_lng。
CREATE OR REPLACE FUNCTION org.listings_sync_published() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_lat double precision;
  v_lng double precision;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM control.published_listings WHERE listing_id = OLD.id;
    RETURN OLD;
  END IF;
  IF NEW.status = 'published' THEN
    SELECT a.lat, a.lng INTO v_lat, v_lng FROM control.approx_listing_location(NEW.org_id, NEW.marked_lat, NEW.marked_lng) a;
    INSERT INTO control.published_listings AS p (
      listing_id, title, description, rent, deposit, management_fee, available_from, building_age, legal_use,
      city, district, public_address, property_type, size, equipment, lister_label, published_at, approx_lat, approx_lng
    ) VALUES (
      NEW.id, NEW.title, NEW.description, NEW.rent, NEW.deposit, NEW.management_fee, NEW.available_from,
      NEW.building_age, NEW.legal_use, NEW.city, NEW.district, NEW.public_address, NEW.property_type, NEW.size,
      NEW.equipment, NEW.lister_label, NEW.published_at, v_lat, v_lng
    )
    ON CONFLICT (listing_id) DO UPDATE SET
      title = EXCLUDED.title, description = EXCLUDED.description, rent = EXCLUDED.rent, deposit = EXCLUDED.deposit,
      management_fee = EXCLUDED.management_fee, available_from = EXCLUDED.available_from,
      building_age = EXCLUDED.building_age, legal_use = EXCLUDED.legal_use, city = EXCLUDED.city,
      district = EXCLUDED.district, public_address = EXCLUDED.public_address, property_type = EXCLUDED.property_type,
      size = EXCLUDED.size, equipment = EXCLUDED.equipment, lister_label = EXCLUDED.lister_label,
      published_at = EXCLUDED.published_at, approx_lat = EXCLUDED.approx_lat, approx_lng = EXCLUDED.approx_lng;
    INSERT INTO control.published_listing_routes (listing_id, org_id) VALUES (NEW.id, NEW.org_id)
    ON CONFLICT (listing_id) DO NOTHING;
  ELSE
    DELETE FROM control.published_listings WHERE listing_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listings_sync_published() FROM PUBLIC;
