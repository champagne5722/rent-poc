-- #760：刊登（ADR-0101）與前台讀的發布快照（#570 定案）。
-- 刊登建在租賃單位，屬刊登者的組織（org.listings，RLS 隔離）。
-- 發布出去的內容由觸發器複製到 control.published_listings，前台只讀這張表，讀不到 org 與 registry 的任何列。
--
-- 開發階段不保留舊資料：這支 migration 只新增表與函式。

-- 1. org.listings -----------------------------------------------------------------
-- status：draft（草稿）、published（刊登中）、unlisted（已下架）。
-- unlisted_reason：manual（刊登者手動）、case_signing（這個租賃單位的租賃案件送簽，ADR-0101 決議 7）。
-- 公開欄位（city 到 equipment）由應用程式在建立與修改時寫入。地址只存到路段（public_address）。
-- deposit 上限是兩個月租金（ADR-0101 決議 6）。
CREATE TABLE org.listings (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  property_id      text NOT NULL,
  rental_unit_id   text NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unlisted')),
  title            text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 60),
  description      text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  rent             integer NOT NULL CHECK (rent BETWEEN 1 AND 10000000),
  deposit          integer NOT NULL CHECK (deposit >= 0),
  management_fee   integer NOT NULL DEFAULT 0 CHECK (management_fee >= 0),
  available_from   date,
  building_age     integer CHECK (building_age IS NULL OR building_age BETWEEN 0 AND 200),
  legal_use        text CHECK (legal_use IS NULL OR (btrim(legal_use) <> '' AND char_length(legal_use) <= 40)),
  city             text NOT NULL,
  district         text NOT NULL,
  public_address   text NOT NULL,
  property_type    text NOT NULL,
  size             double precision,
  equipment        jsonb NOT NULL DEFAULT '[]'::jsonb,
  lister_label     text NOT NULL,
  published_at     timestamptz,
  unlisted_at      timestamptz,
  unlisted_reason  text CHECK (unlisted_reason IN ('manual', 'case_signing')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CONSTRAINT listings_property_fk FOREIGN KEY (org_id, property_id) REFERENCES org.properties (org_id, id),
  CONSTRAINT listings_deposit_cap CHECK (deposit <= rent * 2),
  CONSTRAINT listings_unlisted_fields CHECK (
    (status = 'unlisted') = (unlisted_at IS NOT NULL AND unlisted_reason IS NOT NULL)
  )
);
-- 同一個租賃單位同時最多一筆刊登中（ADR-0101 決議 1）。草稿不佔位置。
-- 唯一鍵含 org_id（陷阱 6）：跨組織的唯一鍵會洩漏別的組織有刊登。Phase 1 只有屋主的組織能刊登，
-- 一個租賃單位只屬一個屋主的組織，所以組織內唯一就等於全域唯一。業者刊登開放時，跨組織的檢查改在定義者函式做。
CREATE UNIQUE INDEX listings_one_published_per_unit ON org.listings (org_id, rental_unit_id) WHERE status = 'published';
CREATE INDEX listings_property_idx ON org.listings (org_id, property_id);

ALTER TABLE org.listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.listings FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.listings
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 2. control.published_listings：前台唯一能讀的資料 ------------------------------------
-- 只有刊登中的刊登在這裡。下架即刪除，前台讀單筆時與不存在的回應相同（ADR-0028）。
-- 刊登屬於哪個組織不放在這裡，放在 control.published_listing_routes，app_rw 讀不到（詢問的路由用，#761）。
SET LOCAL ROLE app_owner;
CREATE TABLE control.published_listings (
  listing_id      text PRIMARY KEY,
  title           text NOT NULL,
  description     text NOT NULL,
  rent            integer NOT NULL,
  deposit         integer NOT NULL,
  management_fee  integer NOT NULL,
  available_from  date,
  building_age    integer,
  legal_use       text,
  city            text NOT NULL,
  district        text NOT NULL,
  public_address  text NOT NULL,
  property_type   text NOT NULL,
  size            double precision,
  equipment       jsonb NOT NULL,
  lister_label    text NOT NULL,
  published_at    timestamptz NOT NULL
);
CREATE INDEX published_listings_area ON control.published_listings (city, district, rent);
REVOKE ALL ON control.published_listings FROM PUBLIC, app_rw;
GRANT SELECT ON control.published_listings TO app_rw;

CREATE TABLE control.published_listing_routes (
  listing_id text PRIMARY KEY REFERENCES control.published_listings (listing_id) ON DELETE CASCADE,
  org_id     text NOT NULL
);
REVOKE ALL ON control.published_listing_routes FROM PUBLIC, app_rw;

-- 3. 觸發器：刊登的狀態與內容同步到發布快照 ----------------------------------------------
-- 刊登中：寫入或更新快照。其他狀態或刪除：刪除快照。app_rw 不能直接寫快照，只能經這裡。
CREATE FUNCTION org.listings_sync_published() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM control.published_listings WHERE listing_id = OLD.id;
    RETURN OLD;
  END IF;
  IF NEW.status = 'published' THEN
    INSERT INTO control.published_listings AS p (
      listing_id, title, description, rent, deposit, management_fee, available_from, building_age, legal_use,
      city, district, public_address, property_type, size, equipment, lister_label, published_at
    ) VALUES (
      NEW.id, NEW.title, NEW.description, NEW.rent, NEW.deposit, NEW.management_fee, NEW.available_from,
      NEW.building_age, NEW.legal_use, NEW.city, NEW.district, NEW.public_address, NEW.property_type, NEW.size,
      NEW.equipment, NEW.lister_label, NEW.published_at
    )
    ON CONFLICT (listing_id) DO UPDATE SET
      title = EXCLUDED.title, description = EXCLUDED.description, rent = EXCLUDED.rent, deposit = EXCLUDED.deposit,
      management_fee = EXCLUDED.management_fee, available_from = EXCLUDED.available_from,
      building_age = EXCLUDED.building_age, legal_use = EXCLUDED.legal_use, city = EXCLUDED.city,
      district = EXCLUDED.district, public_address = EXCLUDED.public_address, property_type = EXCLUDED.property_type,
      size = EXCLUDED.size, equipment = EXCLUDED.equipment, lister_label = EXCLUDED.lister_label,
      published_at = EXCLUDED.published_at;
    INSERT INTO control.published_listing_routes (listing_id, org_id) VALUES (NEW.id, NEW.org_id)
    ON CONFLICT (listing_id) DO NOTHING;
  ELSE
    DELETE FROM control.published_listings WHERE listing_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.listings_sync_published() FROM PUBLIC;
RESET ROLE;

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

CREATE TRIGGER listings_guard BEFORE UPDATE ON org.listings
  FOR EACH ROW EXECUTE FUNCTION org.listings_guard();
CREATE TRIGGER listings_sync_published AFTER INSERT OR UPDATE OR DELETE ON org.listings
  FOR EACH ROW EXECUTE FUNCTION org.listings_sync_published();
