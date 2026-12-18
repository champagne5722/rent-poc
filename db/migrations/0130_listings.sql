-- 刊登與詢問
--
-- - 刊登、刊登詢問（org）。
-- - 前台唯一能讀的發布快照、刊登路由、位置偏移的祕密、前台的匿名使用紀錄（control）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- #760：刊登（ADR-0101）與前台讀的發布快照（#570 定案）。
-- 刊登建在租賃單位，屬刊登者的組織（org.listings，RLS 隔離）。
-- 發布出去的內容由觸發器複製到 control.published_listings，前台只讀這張表，讀不到 org 與 registry 的任何列。

-- org.listings
-- status：draft（草稿）、published（刊登中）、unlisted（已下架）。
-- unlisted_reason：manual（刊登者手動）、case_signing（這個租賃單位的租賃案件送簽，ADR-0101 決議 7）、
--   case_ended（給刊登權的包租或委託租賃案件離開生效中，ADR-0106 決議 9）。自動下架在 0311。
-- source_case_id：業者憑哪一件案件刊登（包租或委託租賃）。屋主自己刊登時是空值。
-- broker_employment_id、broker_confirmed_at：經紀業者刊登時指定的經紀人與確認的時間（ADR-0106 決議 10，
--   經紀業條例第 22 條第 1 項第 4 款）。
-- 公開欄位（city 到 equipment）由應用程式在建立與修改時寫入。equipment 是由動產帶入的快照：發布時帶入，刊登中動產變動時更新。地址只存到路段（public_address）。
-- deposit 上限是兩個月租金（ADR-0101 決議 6）。
-- #763 後續：物件修改後，刊登的公開欄位跟著物件更新（條例第 13 條第 1 項，廣告內容必須與事實相符）。
-- 物件地址讀不到縣市與鄉鎮市區時，刊登中的刊登自動下架，下架原因是 property_changed。
-- 同步由應用程式在修改物件的同一個交易做（src/lib/listings/repository.ts 的 syncListingsWithProperty）。
-- 刊登者標的位置
-- 兩欄同時有值或同時沒有。範圍是臺灣、澎湖、金門與馬祖（應用程式先擋，訊息在 src/lib/listings/input.ts）。
CREATE TABLE org.listings (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  property_id     text NOT NULL,
  rental_unit_id  text NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unlisted')),
  title           text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 60),
  description     text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  rent            integer NOT NULL CHECK (rent BETWEEN 1 AND 10000000),
  deposit         integer NOT NULL CHECK (deposit >= 0),
  management_fee  integer NOT NULL DEFAULT 0 CHECK (management_fee >= 0),
  available_from  date,
  building_age    integer CHECK (building_age IS NULL OR building_age BETWEEN 0 AND 200),
  legal_use       text CHECK (legal_use IS NULL OR (btrim(legal_use) <> '' AND char_length(legal_use) <= 40)),
  city            text NOT NULL,
  district        text NOT NULL,
  public_address  text NOT NULL,
  property_type   text NOT NULL,
  size            double precision,
  equipment       jsonb NOT NULL DEFAULT '[]'::jsonb,
  lister_label    text NOT NULL,
  published_at    timestamptz,
  unlisted_at     timestamptz,
  unlisted_reason text CHECK (unlisted_reason IN ('manual', 'case_signing', 'case_ended', 'property_changed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  marked_lat      double precision,
  marked_lng      double precision,
  source_case_id       text,
  broker_employment_id text,
  broker_confirmed_at  timestamptz,
  UNIQUE (org_id, id),
  CONSTRAINT listings_property_fk FOREIGN KEY (org_id, property_id) REFERENCES org.properties (org_id, id),
  CONSTRAINT listings_source_case_fk FOREIGN KEY (org_id, source_case_id) REFERENCES org.cases (org_id, id),
  CONSTRAINT listings_broker_confirmed CHECK (
    (broker_employment_id IS NULL) = (broker_confirmed_at IS NULL) AND (broker_employment_id IS NULL OR source_case_id IS NOT NULL)
  ),
  CONSTRAINT listings_deposit_cap CHECK (deposit <= rent * 2),
  CONSTRAINT listings_unlisted_fields CHECK (
    (status = 'unlisted') = (unlisted_at IS NOT NULL AND unlisted_reason IS NOT NULL)
  ),
  CONSTRAINT listings_marked_location CHECK (
    (marked_lat IS NULL AND marked_lng IS NULL)
    OR (marked_lat IS NOT NULL AND marked_lng IS NOT NULL AND marked_lat BETWEEN 21.8 AND 26.5 AND marked_lng BETWEEN 118.1 AND 122.2)
  )
);
ALTER TABLE org.listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.listings FORCE ROW LEVEL SECURITY;

-- 同一個租賃單位同時最多一筆刊登中（ADR-0101 決議 1）。草稿不佔位置。
-- 這個索引只管組織內。跨組織由 control.published_listing_routes 的唯一鍵保證：屋主與受託的業者看得到同一個單位，
-- 但撞號時兩者得到的都是「已有刊登中的刊登」，不說是誰的。
CREATE UNIQUE INDEX listings_one_published_per_unit ON org.listings (org_id, rental_unit_id) WHERE status = 'published';

CREATE INDEX listings_property_idx ON org.listings (org_id, property_id);

CREATE POLICY org_isolation ON org.listings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- control.published_listings：前台唯一能讀的資料
-- 只有刊登中的刊登在這裡。下架即刪除，前台讀單筆時與不存在的回應相同（ADR-0028）。
-- 刊登屬於哪個組織不放在這裡，放在 control.published_listing_routes，app_rw 讀不到（詢問的路由用，#761）。
CREATE TABLE control.published_listings (
  listing_id     text PRIMARY KEY,
  title          text NOT NULL,
  description    text NOT NULL,
  rent           integer NOT NULL,
  deposit        integer NOT NULL,
  management_fee integer NOT NULL,
  available_from date,
  building_age   integer,
  legal_use      text,
  city           text NOT NULL,
  district       text NOT NULL,
  public_address text NOT NULL,
  property_type  text NOT NULL,
  size           double precision,
  equipment      jsonb NOT NULL,
  lister_label   text NOT NULL,
  published_at   timestamptz NOT NULL,
  approx_lat     double precision,
  approx_lng     double precision,
  CONSTRAINT published_listings_approx_location CHECK ((approx_lat IS NULL) = (approx_lng IS NULL))
);

CREATE INDEX published_listings_area ON control.published_listings (city, district, rent);

REVOKE ALL ON control.published_listings FROM PUBLIC, app_rw;

GRANT SELECT ON control.published_listings TO app_rw;

CREATE TABLE control.published_listing_routes (
  listing_id     text PRIMARY KEY REFERENCES control.published_listings (listing_id) ON DELETE CASCADE,
  org_id         text NOT NULL,
  rental_unit_id text NOT NULL,
  source_case_id text,
  CONSTRAINT published_listing_routes_one_per_unit UNIQUE (rental_unit_id)
);

REVOKE ALL ON control.published_listing_routes FROM PUBLIC, app_rw;

-- 修改守門：編號、組織、物件、租賃單位建立後不得改。修改時間由這裡設定。
CREATE FUNCTION org.listings_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.property_id IS DISTINCT FROM OLD.property_id OR NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id THEN
    RAISE EXCEPTION '刊登的編號、組織、物件與租賃單位建立後不得修改';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listings_guard() FROM PUBLIC;

CREATE TRIGGER listings_guard BEFORE UPDATE ON org.listings
  FOR EACH ROW EXECUTE FUNCTION org.listings_guard();

-- 刊登的發布、經紀人確認與下架時間有法律效果（廣告的刊登期間，條例第 22 條），網站不得寫過去或未來的時間（#856，ADR-0115）。
-- 只在欄位有值而且改變時檢查：其他欄位的修改不受影響。自動下架（0311）用資料庫時間，所以也通過。
CREATE FUNCTION org.guard_listing_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.published_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.published_at IS DISTINCT FROM OLD.published_at) THEN
    PERFORM control.require_clock_w(NEW.published_at, 'org.listings.published_at');
  END IF;
  IF NEW.broker_confirmed_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.broker_confirmed_at IS DISTINCT FROM OLD.broker_confirmed_at) THEN
    PERFORM control.require_clock_w(NEW.broker_confirmed_at, 'org.listings.broker_confirmed_at');
  END IF;
  IF NEW.unlisted_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.unlisted_at IS DISTINCT FROM OLD.unlisted_at) THEN
    PERFORM control.require_clock_w(NEW.unlisted_at, 'org.listings.unlisted_at');
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_listing_time() FROM PUBLIC;

CREATE TRIGGER listings_time_guard BEFORE INSERT OR UPDATE ON org.listings
  FOR EACH ROW EXECUTE FUNCTION org.guard_listing_time();

-- ============================================================================
-- #761：前台的詢問（#569 定案）。詢問屬刊登者的組織，前台只能經 org.submit_listing_inquiry 寫入，不能讀。
-- 平台只轉交詢問：不提議時段、不帶看、不代約、不代收定金（ADR-0101 決議 9）。viewing_note 是承租人送出詢問時寫的文字。

-- org.listing_inquiries
-- status：new（新詢問）、contacted（已聯絡）、drafted（已擬約）、closed（已結束）。
-- contract_id：從這筆詢問擬約時記下（#762）。
-- contact_purged_at：聯絡資料刪除的時間（#765）。刪除後姓名、手機、Email、留言是 NULL，
--   看屋時間與地點也必須一起刪除。
-- viewing_at、viewing_place：刊登者記下和承租人談好的看屋時間與會合地點（#869，ADR-0101 決議 9、ADR-0108 決議 8 的 2026-12-18 修訂）。
--   兩欄必須一起填或一起空。和 viewing_note 不同。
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
  viewing_at        timestamptz,
  viewing_place     text,
  UNIQUE (org_id, id),
  CONSTRAINT listing_inquiries_listing_fk FOREIGN KEY (org_id, listing_id) REFERENCES org.listings (org_id, id),
  CONSTRAINT listing_inquiries_contact CHECK (
    (contact_purged_at IS NULL AND name IS NOT NULL AND phone IS NOT NULL AND email IS NOT NULL)
    OR (contact_purged_at IS NOT NULL AND name IS NULL AND phone IS NULL AND email IS NULL AND message IS NULL AND viewing_note IS NULL
        AND viewing_at IS NULL AND viewing_place IS NULL)
  ),
  CONSTRAINT listing_inquiries_viewing CHECK (
    (viewing_at IS NULL AND viewing_place IS NULL)
    OR (viewing_at IS NOT NULL AND viewing_place IS NOT NULL AND btrim(viewing_place) <> '' AND char_length(viewing_place) <= 200)
  )
);
ALTER TABLE org.listing_inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.listing_inquiries FORCE ROW LEVEL SECURITY;

CREATE INDEX listing_inquiries_org_created ON org.listing_inquiries (org_id, created_at DESC);

CREATE INDEX listing_inquiries_listing ON org.listing_inquiries (org_id, listing_id);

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
REVOKE ALL ON FUNCTION org.listing_inquiries_guard() FROM PUBLIC;

CREATE TRIGGER listing_inquiries_guard BEFORE UPDATE ON org.listing_inquiries
  FOR EACH ROW EXECUTE FUNCTION org.listing_inquiries_guard();

-- org.submit_listing_inquiry：前台送出詢問。p_id 是呼叫端產生的 ULID
-- 必須在沒有組織脈絡的 control 交易呼叫。刊登不是刊登中（不存在、下架、格式錯誤）時回零列，
-- 呼叫端給相同的回應（ADR-0028）。
-- 防濫發：同一個 Email 對同一筆刊登 24 小時內只收一筆。重複時回原本那筆、created 是 false，
-- 回應與第一次相同，不讓送出的人分辨。
-- 回什麼：(詢問 ID、收件組織 ID、刊登標題、是否新建)。組織 ID 只給伺服端寫通知，不回給前台。
-- p_now：收件時間，沒帶時用資料庫時間。帶了就必須在資料庫時間前後 5 分鐘內，只有種子的身分（demo_seeder，ADR-0115）不受限（0001）。
-- #769 相關：前台詢問的重複送出判斷只比對還在處理中的詢問。
-- 規則是同一個 Email 對同一筆刊登 24 小時內重送時，沿用既有的那一筆、不新增。
-- 但刊登者已把那一筆標成「已結束」或已擬約之後，若仍沿用，承租人再送一次會被吞掉：
-- 前台顯示已送出，刊登者的列表卻看不到。所以比對範圍限縮在狀態為新詢問或已聯絡的詢問。
CREATE FUNCTION org.submit_listing_inquiry(
  p_id text, p_listing_id text, p_name text, p_phone text, p_email text, p_viewing_note text, p_message text, p_notice_version text,
  p_now timestamptz DEFAULT NULL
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
  v_at    timestamptz;
BEGIN
  PERFORM control.require_clock_w(p_now, 'org.submit_listing_inquiry');
  v_at := coalesce(p_now, now());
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
     AND i.created_at > v_at - interval '24 hours'
     AND i.status IN ('new', 'contacted')
   ORDER BY i.created_at DESC LIMIT 1;
  IF FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN QUERY SELECT v_id, v_org, v_title, false;
    RETURN;
  END IF;

  INSERT INTO org.listing_inquiries (id, org_id, listing_id, name, phone, email, viewing_note, message, notice_version, consented_at, created_at, updated_at)
  VALUES (
    p_id, v_org, p_listing_id, btrim(p_name), btrim(p_phone), lower(btrim(p_email)),
    nullif(btrim(p_viewing_note), ''), nullif(btrim(p_message), ''), p_notice_version, v_at, v_at, v_at
  )
  RETURNING id INTO v_id;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  RETURN QUERY SELECT v_id, v_org, v_title, true;
END
$$;
REVOKE ALL ON FUNCTION org.submit_listing_inquiry(text, text, text, text, text, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.submit_listing_inquiry(text, text, text, text, text, text, text, text, timestamptz) TO app_rw;

-- ============================================================================
-- #820：刊登的位置與公開刊登的大概位置（#818 定案，ADR-0109）。
-- 刊登者標的位置只存在 org.listings，RLS 隔離。前台只讀得到偏移過的大概位置。
-- 既有的刊登沒有位置，大概位置是 NULL。

-- 偏移用的密值
-- repo 是公開的，所以算法公開也不能被反推，靠的是這個只存在資料庫的隨機值。
-- app_rw 沒有任何權限，只有同步公開刊登的觸發器讀得到。密值換掉時，全部大概位置會跟著改變，舊位置與新位置能交叉比對，所以不換。
CREATE TABLE control.listing_location_secret (
  id     boolean PRIMARY KEY DEFAULT true CHECK (id),
  secret text NOT NULL CHECK (char_length(secret) >= 64)
);

REVOKE ALL ON control.listing_location_secret FROM PUBLIC, app_rw;

INSERT INTO control.listing_location_secret (secret) VALUES (gen_random_uuid()::text || gen_random_uuid()::text);

-- 大概位置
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
REVOKE ALL ON FUNCTION control.approx_listing_location(text, double precision, double precision) FROM PUBLIC;

-- 觸發器：刊登的狀態與內容同步到發布快照
-- 刊登中：寫入或更新快照。其他狀態或刪除：刪除快照。app_rw 不能直接寫快照，只能經這裡。
CREATE FUNCTION org.listings_sync_published() RETURNS trigger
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
    INSERT INTO control.published_listing_routes (listing_id, org_id, rental_unit_id, source_case_id)
    VALUES (NEW.id, NEW.org_id, NEW.rental_unit_id, NEW.source_case_id)
    ON CONFLICT (listing_id) DO UPDATE SET source_case_id = EXCLUDED.source_case_id;
  ELSE
    DELETE FROM control.published_listings WHERE listing_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listings_sync_published() FROM PUBLIC;

CREATE TRIGGER listings_sync_published AFTER INSERT OR UPDATE OR DELETE ON org.listings
  FOR EACH ROW EXECUTE FUNCTION org.listings_sync_published();

-- ============================================================================
-- #824：前台的匿名使用紀錄（#818 定案，ADR-0109 決議 5）。用來判讀找租屋頁的地圖有沒有幫助。
-- 每筆只有事件、時間（只到整點）、來源或結果、隨機的造訪編號，以及它是這次造訪的第幾個事件。
-- 不記 IP、姓名、組織、刊登與裝置。時間只到整點，也沒有遞增的編號，才不能用時間或順序接回某一筆詢問或某一次發布。

CREATE TABLE control.front_usage_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hour       timestamptz NOT NULL CHECK (hour = date_trunc('hour', hour)),
  event      text NOT NULL CHECK (event IN ('search_view', 'map_use', 'listing_open', 'inquiry_sent', 'publish_result')),
  detail     text,
  visit_id   uuid,
  step       smallint,
  CONSTRAINT front_usage_events_detail CHECK (
    CASE event
      WHEN 'listing_open' THEN detail IS NOT NULL AND detail IN ('list', 'map')
      WHEN 'publish_result' THEN detail IS NOT NULL AND detail ~ '^[a-z_]{1,40}$'
      ELSE detail IS NULL
    END
  ),
  -- 發布的結果來自後台，沒有造訪。其餘都屬於一次造訪
  CONSTRAINT front_usage_events_visit CHECK ((event = 'publish_result') = (visit_id IS NULL) AND (visit_id IS NULL) = (step IS NULL)),
  UNIQUE (visit_id, step)
);
CREATE INDEX front_usage_events_hour ON control.front_usage_events (hour);
REVOKE ALL ON control.front_usage_events FROM PUBLIC, app_rw;

-- 新增一筆。回 true 代表有記下來，false 代表超過上限而不記（呼叫端不用處理）。不合格的事件丟出例外。
-- 上限：一次造訪 200 筆、全站一小時 20,000 筆。灌入時只會讓這一小時的數字失真，不會把資料庫塞滿。
CREATE FUNCTION control.record_front_usage(p_event text, p_detail text, p_visit_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_hour timestamptz := date_trunc('hour', now());
  v_step integer;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'control.record_front_usage 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM control.front_usage_events e WHERE e.hour = v_hour LIMIT 20000) c) >= 20000 THEN
    RETURN false;
  END IF;
  IF p_visit_id IS NOT NULL THEN
    -- 同一次造訪的事件排隊寫入，順序才不會重複
    PERFORM pg_advisory_xact_lock(hashtextextended(p_visit_id::text, 824));
    SELECT coalesce(max(e.step), 0) + 1 INTO v_step FROM control.front_usage_events e WHERE e.visit_id = p_visit_id;
    IF v_step > 200 THEN
      RETURN false;
    END IF;
  END IF;
  INSERT INTO control.front_usage_events (hour, event, detail, visit_id, step) VALUES (v_hour, p_event, p_detail, p_visit_id, v_step);
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION control.record_front_usage(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.record_front_usage(text, text, uuid) TO app_rw;
