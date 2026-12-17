-- 物件、租賃單位與動產
--
-- - 段碼與行政區參照表、物件、租賃單位（registry）。段碼資料在 0031_section_code_data.sql。
-- - 組織自存的營運資料、動產類別、種類、動產與照片（org）。
-- - 往下建分租單位與設備的閘。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 段碼與行政區參照表、錨點鍵的外鍵與 CHECK、補建號與讀取函式（MIL-143，ADR-0025 決議 1 到 5）。
-- 資料在 0031_section_code_data.sql，由 scripts/registry/seed-to-migration.mjs 從 seed 檔產出。執行期不呼叫外部服務。

-- 參照表
-- 不掛組織 RLS，app_rw 沒有任何直接權限。畫面的選單走伺服器端的 seed 檔，資料庫這兩張表負責外鍵、CHECK 與補建號的檢查。
--
-- 縣市與鄉鎮市區編碼表。縣市 1 碼英文字母，鄉鎮市區 2 碼數字，與縣市合用才唯一
CREATE TABLE registry.areas (
  city_code text NOT NULL CHECK (city_code ~ '^[A-Z]$'),
  town_code text NOT NULL CHECK (town_code ~ '^[0-9]{2}$'),
  city_name text NOT NULL,
  town_name text NOT NULL,
  PRIMARY KEY (city_code, town_code)
);

-- 段碼表。鍵是縣市、鄉鎮市區（跨越段取主行政區）、段碼。段碼 4 碼數字文字，保留前導零
CREATE TABLE registry.sections (
  city_code        text NOT NULL,
  town_code        text NOT NULL,
  code             text NOT NULL CHECK (code ~ '^[0-9]{4}$'),
  name             text NOT NULL,
  sub_name         text NOT NULL DEFAULT '',
  -- 跨越段的別名行政區。畫面從這些鄉鎮也選得到，鍵仍存主行政區
  alias_town_codes text[] NOT NULL DEFAULT '{}',
  -- 註銷列匯入為已註銷：畫面不得選取，既有錨點不改鍵
  canceled         boolean NOT NULL DEFAULT false,
  PRIMARY KEY (city_code, town_code, code),
  FOREIGN KEY (city_code, town_code) REFERENCES registry.areas (city_code, town_code)
);

REVOKE ALL ON registry.areas, registry.sections FROM PUBLIC, app_rw;

-- 參照表只增改，不刪列（ADR-0025 決議 2）。段被註銷時改 canceled，不刪
CREATE FUNCTION registry.forbid_reference_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '段碼參照表只增改，不刪列（%）', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_reference_delete() FROM PUBLIC;

CREATE TRIGGER areas_no_delete BEFORE DELETE ON registry.areas
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_reference_delete();

CREATE TRIGGER sections_no_delete BEFORE DELETE ON registry.sections
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_reference_delete();

-- ============================================================================
-- registry 骨架、物件與設備詞彙庫（MIL-81，ADR-0012、ADR-0013、ADR-0025）。

-- registry：全域登錄的物件（錨點）與租賃單位
-- 不掛組織 RLS（ADR-0012 決議 8）。app_rw 沒有任何直接權限，只能呼叫下面的 SECURITY DEFINER 函式。
-- 欄位格式依 ADR-0025 決議 3（縣市 1 碼、鄉鎮市區 2 碼、段 4 碼、建號 5 碼、分號 3 碼，沒有分號存 000），
-- 待驗證的錨點五欄都可以為空。
-- 錨點鍵的 CHECK 與外鍵
-- 縣市 1 碼字母、鄉鎮市區 2 碼數字、段碼 4 碼、建號 5 碼、分號 3 碼（沒有分號存 000）。
-- 欄位為空（待驗證）時 CHECK 與外鍵都不檢查，所以另加「全有或全無」。
-- 欄位與唯一索引
-- established_at 空值是登錄申請，有值是已成立的物件。status 的 keyed 只表示主張了建號，不表示已成立。
-- 未成立的錨點把主張的建號存在自己的五欄，能與別人的相同。已成立的物件才持有建號：唯一索引只套用已成立的列。
CREATE TABLE registry.anchors (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  city_code          text,
  town_code          text,
  section_code       text,
  building_no        text,
  sub_no             text,
  status             text NOT NULL DEFAULT 'pending_verification'
                       CHECK (status IN ('pending_verification', 'keyed', 'merged', 'retired')),
  merged_into_id     text REFERENCES registry.anchors (id),
  address            text,
  address_normalized text,
  latitude           double precision,
  longitude          double precision,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz,
  established_at     timestamptz,
  CONSTRAINT anchors_city_code_format    CHECK (city_code ~ '^[A-Z]$'),
  CONSTRAINT anchors_town_code_format    CHECK (town_code ~ '^[0-9]{2}$'),
  CONSTRAINT anchors_section_code_format CHECK (section_code ~ '^[0-9]{4}$'),
  CONSTRAINT anchors_building_no_format  CHECK (building_no ~ '^[0-9]{5}$'),
  CONSTRAINT anchors_sub_no_format       CHECK (sub_no ~ '^[0-9]{3}$'),
  CONSTRAINT anchors_key_all_or_none CHECK (
    (city_code IS NULL) = (town_code IS NULL)
    AND (city_code IS NULL) = (section_code IS NULL)
    AND (city_code IS NULL) = (building_no IS NULL)
    AND (city_code IS NULL) = (sub_no IS NULL)
  ),
  CONSTRAINT anchors_keyed_has_key CHECK (status <> 'keyed' OR city_code IS NOT NULL),
  CONSTRAINT anchors_coordinates CHECK (
    (latitude IS NULL) = (longitude IS NULL)
    AND (latitude IS NULL OR latitude BETWEEN -90 AND 90)
    AND (longitude IS NULL OR longitude BETWEEN -180 AND 180)
  ),
  CONSTRAINT anchors_area_fk FOREIGN KEY (city_code, town_code)
    REFERENCES registry.areas (city_code, town_code),
  CONSTRAINT anchors_section_fk FOREIGN KEY (city_code, town_code, section_code)
    REFERENCES registry.sections (city_code, town_code, code),
  CONSTRAINT anchors_established_has_key
    CHECK (established_at IS NULL OR city_code IS NOT NULL)
);

-- 值集合
-- whole 是整戶，後綴固定 0000。sublet 是分租，後綴從 0001 起（ADR-0013 決議 6）。
-- merged 與 retired 的語意見 ADR-0013 決議 8 與 ADR-0025 決議 14。
-- 持有計數
-- 為什麼要計數：org.properties 有 RLS，SECURITY DEFINER 函式只看得到呼叫者組織的物件，
-- 數不出「別的組織還有沒有物件指向這個單位」。計數由觸發器在每次物件列異動時維護，
-- 不論哪個組織的交易觸發，更新的都是 registry 的單位列本身。
-- 封存的物件仍是一列，仍算持有。單位只在最後一個物件列被刪除時轉 retired。
-- 之後有組織建物件指向 retired 的單位（合併或移交，ADR-0025 決議 13），單位回到 active。
-- 欄位
-- created_via_request_id：業者因為這份申請在受託的物件上建了這個分租單位。屋主自己建的與舊資料是空值。
CREATE TABLE registry.rental_units (
  id                     text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  anchor_id              text NOT NULL REFERENCES registry.anchors (id),
  -- 平台依錨點發序號。0000 是整戶，分租單位從 0001 起（ADR-0013 決議 6）。房號只放 label
  suffix                 text NOT NULL,
  label                  text,
  floor                  text,
  -- 值的集合由 B 線定案並補 CHECK。這張票只用 whole（整戶）與 active
  unit_type              text NOT NULL,
  status                 text NOT NULL DEFAULT 'active',
  merged_into_id         text REFERENCES registry.rental_units (id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz,
  holder_count           integer NOT NULL DEFAULT 0 CHECK (holder_count >= 0),
  created_by_org         text REFERENCES control.orgs (id),
  created_via_request_id text,
  UNIQUE (anchor_id, suffix),
  CONSTRAINT rental_units_suffix_format CHECK (suffix ~ '^[0-9]{4}$'),
  CONSTRAINT rental_units_type_values   CHECK (unit_type IN ('whole', 'sublet')),
  CONSTRAINT rental_units_status_values CHECK (status IN ('active', 'merged', 'retired')),
  CONSTRAINT rental_units_whole_suffix  CHECK ((unit_type = 'whole') = (suffix = '0000')),
  CONSTRAINT rental_units_via_request_needs_org
    CHECK (created_via_request_id IS NULL OR created_by_org IS NOT NULL)
);

REVOKE ALL ON registry.anchors, registry.rental_units FROM PUBLIC, app_rw;

-- org.properties：物件
-- 物件是一個組織對一個租賃單位持有的營運資料（GLOSSARY）。rental_unit_id 不得為空。
-- 封存
-- 物件有任何合約時，刪除改為封存（P0-06 AC8，ADR-0025 決議 14）。封存不可逆，這一節不做解除。
-- org.properties：來源欄位、政策與觸發器
-- source_request_id 空值是組織自己登錄的列。有值是接受申請時建立的列，由申請決定可見性。
-- 外鍵指向 registry，不指向 org 表，不受「外鍵必須含 org_id」的檢查。
CREATE TABLE org.properties (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  -- org 到 registry 的外鍵：app_rw 沒有 registry 權限也能寫入有效 ID，無效 ID 被擋下（ADR-0013 決議 11）
  rental_unit_id    text NOT NULL REFERENCES registry.rental_units (id),
  name              text NOT NULL,
  address           text NOT NULL,
  type              text NOT NULL DEFAULT '整層住家' CHECK (type IN ('整層住家', '套房', '雅房')),
  size              double precision,
  default_rent      integer,
  note              text NOT NULL DEFAULT '',
  equipment         jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz,
  archived_at       timestamptz,
  source_request_id text,
  -- 供其他 org 表建 (org_id, property_id) 複合外鍵，避免外鍵穿透 RLS（ADR-0012 陷阱 5）
  UNIQUE (org_id, id)
);
ALTER TABLE org.properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.properties FORCE ROW LEVEL SECURITY;

CREATE INDEX properties_org_created ON org.properties (org_id, id DESC);

CREATE INDEX properties_rental_unit ON org.properties (org_id, rental_unit_id);

-- org.equipment_vocabulary：設備詞彙庫
-- 組織層級的設備項目字典：平台預設項目（is_custom = false）加組織自訂項目（GLOSSARY）。
-- 每個組織各有一份。平台預設由 repository 在交易內補齊，常數是 src/lib/types.ts 的 EQUIPMENT_OPTIONS。
-- 業務唯一鍵含 org_id：兩個組織能有同名的項目，也不會因撞號洩漏別的組織有這個項目（陷阱 6）。
-- org.equipment_vocabulary 加類別與停用
-- 每個種類必須屬於一個類別，而且類別與種類屬於同一組織（複合外鍵含 org_id）。
CREATE TABLE org.equipment_vocabulary (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id      text NOT NULL REFERENCES control.orgs (id),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  is_custom   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  category_id text NOT NULL,
  is_disabled boolean NOT NULL DEFAULT false,
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);
ALTER TABLE org.equipment_vocabulary ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.equipment_vocabulary FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation ON org.equipment_vocabulary
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 分租單位、封存與單位停用（MIL-145，ADR-0013 決議 5、6，ADR-0025 決議 12 到 14）。

CREATE FUNCTION registry.track_unit_holders() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.rental_unit_id IS NOT DISTINCT FROM OLD.rental_unit_id THEN
    RETURN NEW;
  END IF;

  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE registry.rental_units
       SET holder_count = holder_count - 1,
           status = CASE WHEN holder_count - 1 = 0 AND status = 'active' THEN 'retired' ELSE status END,
           updated_at = now()
     WHERE id = OLD.rental_unit_id;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE registry.rental_units
       SET holder_count = holder_count + 1,
           status = CASE WHEN status = 'retired' THEN 'active' ELSE status END,
           updated_at = CASE WHEN status = 'retired' THEN now() ELSE updated_at END
     WHERE id = NEW.rental_unit_id;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION registry.track_unit_holders() FROM PUBLIC;

CREATE TRIGGER properties_track_unit_holders
  AFTER INSERT OR DELETE OR UPDATE OF rental_unit_id ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.track_unit_holders();

-- ============================================================================
-- #508：動產類別與種類（規格 #461）。
-- 動產分兩層：上層是類別（org.movable_categories），下層是種類（沿用設備詞彙庫 org.equipment_vocabulary）。
-- 平台預設的六個類別與 10 個預設種類的歸屬，由 repository 在組織第一次用到時補齊，
-- 不另建平台層的資料表。

-- org.movable_categories
-- nature：physical（實體）或 service（服務）。建立後不得修改（觸發器）。
-- is_custom：false 是平台預設，true 是組織自訂。
-- is_disabled：停用後新登記時不出現，既有的動產不變。類別與種類都不得刪除，只能停用。
-- 業務唯一鍵含 org_id：兩個組織能有同名的類別，也不會因撞名洩漏別的組織有這個類別。
CREATE TABLE org.movable_categories (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id      text NOT NULL REFERENCES control.orgs (id),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  nature      text NOT NULL CHECK (nature IN ('physical', 'service')),
  is_custom   boolean NOT NULL DEFAULT false,
  is_disabled boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name),
  UNIQUE (org_id, id)
);
ALTER TABLE org.movable_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_categories FORCE ROW LEVEL SECURITY;

ALTER TABLE org.equipment_vocabulary ADD CONSTRAINT equipment_vocabulary_category_fk
  FOREIGN KEY (org_id, category_id) REFERENCES org.movable_categories (org_id, id);

CREATE INDEX equipment_vocabulary_category_idx ON org.equipment_vocabulary (org_id, category_id);

-- 觸發器
-- 類別的性質建立後不得修改。改了會讓既有的數量統計前後不一致（規格 #461）。
--     營運端調整預設類別性質的例外路徑不在這裡，屬 #366 的「平台內容」。
CREATE FUNCTION org.movable_categories_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.nature IS DISTINCT FROM OLD.nature THEN
    RAISE EXCEPTION '動產類別的性質建立後不得修改';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movable_categories_guard_update() FROM PUBLIC;

CREATE TRIGGER movable_categories_guard_update BEFORE UPDATE ON org.movable_categories
  FOR EACH ROW EXECUTE FUNCTION org.movable_categories_guard_update();

-- 種類所屬的類別建立後不得修改。類別決定性質，性質決定動產的數量欄位與計入數量（#461 定案 D7）。
CREATE FUNCTION org.equipment_vocabulary_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    RAISE EXCEPTION '種類所屬的類別建立後不得修改';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.equipment_vocabulary_guard_update() FROM PUBLIC;

CREATE TRIGGER equipment_vocabulary_guard_update BEFORE UPDATE ON org.equipment_vocabulary
  FOR EACH ROW EXECUTE FUNCTION org.equipment_vocabulary_guard_update();

-- 類別與種類都不得永久刪除，只能停用。刪除與清空由觸發器擋下。
CREATE FUNCTION org.movable_catalog_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產的類別與種類不得刪除或清空，只能停用';
END
$$;
REVOKE ALL ON FUNCTION org.movable_catalog_forbid_delete() FROM PUBLIC;

CREATE TRIGGER movable_categories_no_delete BEFORE DELETE ON org.movable_categories
  FOR EACH ROW EXECUTE FUNCTION org.movable_catalog_forbid_delete();

CREATE TRIGGER movable_categories_no_truncate BEFORE TRUNCATE ON org.movable_categories
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_catalog_forbid_delete();

CREATE TRIGGER equipment_vocabulary_no_delete BEFORE DELETE ON org.equipment_vocabulary
  FOR EACH ROW EXECUTE FUNCTION org.movable_catalog_forbid_delete();

CREATE TRIGGER equipment_vocabulary_no_truncate BEFORE TRUNCATE ON org.equipment_vocabulary
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_catalog_forbid_delete();

-- 權限與 RLS
-- 保留 DELETE 權限（別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movable_categories FROM PUBLIC;

REVOKE TRUNCATE ON org.movable_categories FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.movable_categories TO app_rw;

REVOKE TRUNCATE ON org.equipment_vocabulary FROM app_rw;

CREATE POLICY org_isolation ON org.movable_categories
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- #509：動產（規格 #461）。
-- 動產存在組織資料區，每筆屬於登記它的組織。種類沿用設備詞彙庫（org.equipment_vocabulary），類別由種類決定，不存在動產上。
-- 位置（租賃單位）、持有、照片由後續的票加上（#510、#511、#513）。這一節只做主表、守門與修改規則。

-- org.movables
-- status：in_use（使用中）或 retired（不再使用），只能從使用中到不再使用（觸發器）。
-- retired_reason：replaced 汰換、scrapped 報廢、removed_out 移出、entry_error 登錄錯誤。不再使用時必填。
-- replaces_id 與 split_from_id：建立時設定，之後不得改。複合外鍵含 org_id，所以必須是同一組織的動產。
-- created_by_party_id 與 updated_by_party_id：由觸發器取自交易脈絡的 app.party_id，不接受寫入端指定。
CREATE TABLE org.movables (
  id                  text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id              text NOT NULL REFERENCES control.orgs (id),
  kind_id             text NOT NULL,
  name                text CHECK (name IS NULL OR (btrim(name) <> '' AND char_length(name) <= 100)),
  quantity            integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 9999),
  condition_note      text CHECK (condition_note IS NULL OR (btrim(condition_note) <> '' AND char_length(condition_note) <= 100)),
  acquired_on         date,
  location_note       text CHECK (location_note IS NULL OR (btrim(location_note) <> '' AND char_length(location_note) <= 100)),
  status              text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'retired')),
  retired_reason      text CHECK (retired_reason IN ('replaced', 'scrapped', 'removed_out', 'entry_error')),
  retired_on          date,
  replaces_id         text,
  split_from_id       text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by_party_id text,
  updated_by_party_id text,
  UNIQUE (org_id, id),
  CONSTRAINT movables_kind_fk FOREIGN KEY (org_id, kind_id) REFERENCES org.equipment_vocabulary (org_id, id),
  CONSTRAINT movables_replaces_fk FOREIGN KEY (org_id, replaces_id) REFERENCES org.movables (org_id, id),
  CONSTRAINT movables_split_from_fk FOREIGN KEY (org_id, split_from_id) REFERENCES org.movables (org_id, id),
  CONSTRAINT movables_retired_fields CHECK (
    (status = 'in_use' AND retired_reason IS NULL AND retired_on IS NULL)
    OR (status = 'retired' AND retired_reason IS NOT NULL AND retired_on IS NOT NULL)
  )
);
ALTER TABLE org.movables ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movables FORCE ROW LEVEL SECURITY;

CREATE INDEX movables_kind_idx ON org.movables (org_id, kind_id);

CREATE INDEX movables_status_idx ON org.movables (org_id, status);

-- 觸發器
-- 寫入守門。新增與修改共用一支函式。
--   - 新增：使用狀態必須是使用中。
--   - 修改：不再使用的動產整筆唯讀（也就不能恢復，也不能改數量）。
--     id、組織、種類、取代的動產、拆分來源、建立時間與建立者建立後不得改。
--   - 兩者：取得日期不得晚於今天（台北時間）。性質是服務的類別，數量必須是 1。
--   - 標成不再使用時，日期沒填就用今天。原因與日期必須成對，由 movables_retired_fields 擋下。
--   - 修改者與修改時間由這裡設定，寫入端指定的值會被蓋掉。
CREATE FUNCTION org.movables_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today  date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  actor  text := nullif(current_setting('app.party_id', true), '');
  nature text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'in_use' THEN
      RAISE EXCEPTION '動產登記時的使用狀態必須是使用中';
    END IF;
    NEW.created_at := now();
    NEW.created_by_party_id := actor;
  ELSE
    IF OLD.status = 'retired' THEN
      RAISE EXCEPTION '不再使用的動產整筆唯讀';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id THEN
      RAISE EXCEPTION '動產的編號與組織建立後不得修改';
    END IF;
    IF NEW.kind_id IS DISTINCT FROM OLD.kind_id THEN
      RAISE EXCEPTION '動產的種類建立後不得修改';
    END IF;
    IF NEW.replaces_id IS DISTINCT FROM OLD.replaces_id OR NEW.split_from_id IS DISTINCT FROM OLD.split_from_id THEN
      RAISE EXCEPTION '動產的取代來源與拆分來源建立後不得修改';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by_party_id IS DISTINCT FROM OLD.created_by_party_id THEN
      RAISE EXCEPTION '動產的建立時間與建立者不得修改';
    END IF;
    IF NEW.status = 'retired' AND NEW.retired_on IS NULL THEN
      NEW.retired_on := today;
    END IF;
  END IF;

  IF NEW.acquired_on IS NOT NULL AND NEW.acquired_on > today THEN
    RAISE EXCEPTION '動產的取得日期不得晚於今天';
  END IF;

  SELECT c.nature INTO nature
    FROM org.equipment_vocabulary v
    JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
   WHERE v.org_id = NEW.org_id AND v.id = NEW.kind_id;
  IF nature = 'service' AND NEW.quantity <> 1 THEN
    RAISE EXCEPTION '性質是服務的類別沒有數量欄位，數量必須是 1';
  END IF;

  NEW.updated_at := now();
  NEW.updated_by_party_id := actor;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movables_guard() FROM PUBLIC;

CREATE TRIGGER movables_guard BEFORE INSERT OR UPDATE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_guard();

-- 動產不得永久刪除，只能標成不再使用（原因選登錄錯誤）。刪除與清空由觸發器擋下。
CREATE FUNCTION org.movables_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產不得刪除或清空，登錯的請標成不再使用，原因選登錄錯誤';
END
$$;
REVOKE ALL ON FUNCTION org.movables_forbid_delete() FROM PUBLIC;

CREATE TRIGGER movables_no_delete BEFORE DELETE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_forbid_delete();

CREATE TRIGGER movables_no_truncate BEFORE TRUNCATE ON org.movables
  FOR EACH STATEMENT EXECUTE FUNCTION org.movables_forbid_delete();

-- 權限與 RLS
-- 保留 DELETE 權限（別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movables FROM PUBLIC;

REVOKE TRUNCATE ON org.movables FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.movables TO app_rw;

CREATE POLICY org_isolation ON org.movables
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- #513：動產照片（規格 #461）。
-- 沿用現有的照片機制：檔案存在檔案儲存，資料表只存物件鍵與 SHA-256。只收 JPEG 與 PNG，單檔 10 MB 的檢查在上傳端。
-- 動產的照片不是證據紀錄，所以與修繕、點交的照片不同：使用者得移除。每件動產最多 5 張，不再使用的動產不得新增或移除。
-- 承租人與別的組織讀不到：只有 org_isolation 政策，沒有案件成員的讀取政策。

-- 上限
-- 5 張是儲存量的設定值，不是法律要求。資料庫與 TypeScript（MAX_PHOTOS_PER_MOVABLE）各一份，測試核對兩邊相同。
-- 由觸發器在 app_rw 的身分下呼叫，所以授予 app_rw 執行權（它不是定義者函式，沒有提升權限）。
CREATE FUNCTION org.movable_photo_limit() RETURNS integer
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$ SELECT 5 $$;
REVOKE ALL ON FUNCTION org.movable_photo_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.movable_photo_limit() TO app_rw;

-- org.movable_photos
-- object_key 必須以 org/<org_id>/movable/<動產編號>/ 開頭。組織與動產的複合外鍵含 org_id。
-- uploaded_by_party_id：由觸發器取自交易脈絡的 app.party_id，不接受寫入端指定。
CREATE TABLE org.movable_photos (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  movable_id           text NOT NULL,
  object_key           text NOT NULL,
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content_type         text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  byte_size            integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 10485760),
  file_name            text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 200),
  uploaded_by_party_id text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, object_key),
  CONSTRAINT movable_photos_movable_fk FOREIGN KEY (org_id, movable_id) REFERENCES org.movables (org_id, id),
  CONSTRAINT movable_photos_key_prefix CHECK (starts_with(object_key, 'org/' || org_id || '/movable/' || movable_id || '/'))
);
ALTER TABLE org.movable_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_photos FORCE ROW LEVEL SECURITY;

CREATE INDEX movable_photos_by_movable ON org.movable_photos (org_id, movable_id, id);

-- 觸發器
-- 新增：動產必須是使用中，張數不得超過上限。
-- 先鎖動產那一列（FOR UPDATE），同一件動產的並行新增因此排隊。後到的交易等前一個提交，再重新計數，所以第 5 張與第 6 張同時上傳時只有一張成功。
-- 標記不再使用的 UPDATE 也持有這把鎖，兩者同時發生時，後到的交易重新讀到最新狀態。
CREATE FUNCTION org.movable_photos_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status text;
  v_count  integer;
BEGIN
  SELECT m.status INTO v_status FROM org.movables m
   WHERE m.org_id = NEW.org_id AND m.id = NEW.movable_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION '動產不存在';
  END IF;
  IF v_status <> 'in_use' THEN
    RAISE EXCEPTION '不再使用的動產不得新增照片';
  END IF;
  SELECT count(*)::integer INTO v_count FROM org.movable_photos p
   WHERE p.org_id = NEW.org_id AND p.movable_id = NEW.movable_id;
  IF v_count >= org.movable_photo_limit() THEN
    RAISE EXCEPTION '每件動產最多 % 張照片', org.movable_photo_limit();
  END IF;
  NEW.uploaded_by_party_id := nullif(current_setting('app.party_id', true), '');
  NEW.created_at := now();
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movable_photos_before_insert() FROM PUBLIC;

CREATE TRIGGER movable_photos_before_insert BEFORE INSERT ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_before_insert();

-- 移除：動產必須是使用中。
CREATE FUNCTION org.movable_photos_before_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT m.status INTO v_status FROM org.movables m
   WHERE m.org_id = OLD.org_id AND m.id = OLD.movable_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'in_use' THEN
    RAISE EXCEPTION '不再使用的動產不得移除照片';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION org.movable_photos_before_delete() FROM PUBLIC;

CREATE TRIGGER movable_photos_before_delete BEFORE DELETE ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_before_delete();

-- 資料列不得修改。要換照片就移除再新增。
CREATE FUNCTION org.movable_photos_forbid_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產照片不得修改，請移除後重新上傳';
END
$$;
REVOKE ALL ON FUNCTION org.movable_photos_forbid_update() FROM PUBLIC;

CREATE TRIGGER movable_photos_no_update BEFORE UPDATE ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_forbid_update();

-- 權限與 RLS
-- 保留 UPDATE 權限（別的組織的列 RLS 讓它改不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movable_photos FROM PUBLIC;

REVOKE TRUNCATE ON org.movable_photos FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.movable_photos TO app_rw;

CREATE POLICY org_isolation ON org.movable_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 業者的閘與權源接點（MIL-210 後半資料段二，ADR-0029、ADR-0028 決議 1）。
-- 安全相關：它改業者能不能在受託的物件上往下建，並補資料段一留下的兩個缺口。
--
--
-- 取鎖：這一節的函式都不取平台鏈與鍵的鎖。create_sublet_unit 只鎖錨點列。
--   需要同時取平台鏈與鍵的新函式，一律先取平台鏈（MIL-225 的已知限制）。
--
-- 判定「有效」只用 registry.request_valid_for_unit。分租單位的判定（registry.sublet_request_valid）也呼叫它，不另寫一套條件。
-- 新的判定都不認呼叫者自己能寫入的資料列：
--   - 申請、申請含的單位、已驗證的鍵、錨點與租賃單位：app_rw 沒有權限，只有定義者函式寫入。
--   - registry.rental_units.created_by_org 與 created_via_request_id：只由 create_pending_anchor 與 create_sublet_unit 寫入。
--   - 舊資料的補判定讀 org.ownership_nodes，只認非待驗證的節點。app_rw 只能新增待驗證的節點，轉移只由定義者函式執行，所以呼叫者寫不出來。
--     這一條只用在 created_by_org 是空值的舊單位，新單位一律有 created_by_org，補判定不適用。

CREATE INDEX rental_units_created_via_request ON registry.rental_units (created_via_request_id) WHERE created_via_request_id IS NOT NULL;

-- 建立待驗證錨點與 0000 整戶單位，與物件同一個交易呼叫（P0-06 AC5）。
-- ID 由應用程式產生後傳入（ADR-0012 決議 9）。回應只有這兩個 ID，不含任何別的組織的資料。
-- 必須在組織脈絡內呼叫：沒有 app.org_id 的入口（登入、webhook）不得建錨點。
-- create_pending_anchor
-- 整戶單位寫入 created_by_org，值取自 app.org_id，呼叫端不能指定。
CREATE FUNCTION registry.create_pending_anchor(
  p_anchor_id          text,
  p_unit_id            text,
  p_address            text,
  p_address_normalized text DEFAULT NULL,
  p_latitude           double precision DEFAULT NULL,
  p_longitude          double precision DEFAULT NULL
)
RETURNS TABLE (anchor_id text, unit_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_pending_anchor 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  INSERT INTO registry.anchors (id, status, address, address_normalized, latitude, longitude)
  VALUES (p_anchor_id, 'pending_verification', p_address, p_address_normalized, p_latitude, p_longitude);

  INSERT INTO registry.rental_units (id, anchor_id, suffix, unit_type, created_by_org)
  VALUES (p_unit_id, p_anchor_id, '0000', 'whole', v_org);

  RETURN QUERY SELECT p_anchor_id, p_unit_id;
END
$$;
REVOKE ALL ON FUNCTION registry.create_pending_anchor(text, text, text, text, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_pending_anchor(text, text, text, text, double precision, double precision) TO app_rw;

-- 能送出申請的租賃單位
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡被拒（42501）。
-- 回什麼：p_unit_ids 之中，同時符合下列四項的租賃單位 ID（p_unit_ids 是 NULL 時，看呼叫者組織全部的租賃單位）。
--   a. 租賃單位是呼叫者組織自己登錄的（org.properties 的 RLS 生效），而且沒封存。
--   b. 物件已成立：沿合併鏈走到存續的錨點，成立時間有值（registry.anchor_established）。
--   c. 呼叫者組織自己對這個物件的所有權節點是已核對（verified）。
--   別人成立的物件、自己的節點還在核對、核對沒通過、被個案擋住、節點已失效，都不在結果裡，而且結果看不出是哪一種。
-- 為什麼：判定用「自己的節點」，不用「物件在平台上已成立」，否則屋主 B 能拿別人成立的物件通過閘（ADR-0028 決議 1）。
--   送出、選單、進度三處都呼叫這個函式，規則不分岔。分租單位與整戶共用同一個錨點，所以已成立物件的分租單位都能選。
-- 不含別的組織的資料，別人的租賃單位 ID 與不存在的 ID 得到相同的結果（零列）。
-- submittable_unit_ids：只認自己的節點。
CREATE FUNCTION registry.submittable_unit_ids(p_unit_ids text[])
RETURNS SETOF text
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.submittable_unit_ids 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT DISTINCT p.rental_unit_id
    FROM org.properties p
    JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
   WHERE (p_unit_ids IS NULL OR p.rental_unit_id = ANY (p_unit_ids))
     AND p.archived_at IS NULL
     AND registry.org_established_on(v_org, ru.anchor_id);
END
$$;
REVOKE ALL ON FUNCTION registry.submittable_unit_ids(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submittable_unit_ids(text[]) TO app_rw;

-- created_sublet_request：呼叫者自己因為哪份申請建了這個分租單位。
-- 誰能呼叫：app_rw（觸發器 properties_source_guard 在 app_rw 的身分下呼叫，所以必須授權）。
-- 回什麼：單位是呼叫者組織（app.org_id）自己建的，而且建的時候靠申請持有，回那份申請的 ID。其餘一律回空值：
--   別的組織建的、屋主自己建的、整戶單位、舊資料、不存在的單位，彼此不可區分。
--   不看申請現在有沒有效：有效性由讀取政策判定。
-- 為什麼：業者新增分租單位的物件列，來源由資料庫帶入，呼叫端不能指定（INSERT 帶來源會被觸發器擋下）。
CREATE FUNCTION registry.created_sublet_request(p_unit_id text) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT u.created_via_request_id
    FROM registry.rental_units u
   WHERE u.id = p_unit_id
     AND nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND u.created_by_org = nullif(current_setting('app.org_id', true), '')
$$;
REVOKE ALL ON FUNCTION registry.created_sublet_request(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.created_sublet_request(text) TO app_rw;

-- 觸發器 properties_a_origin_guard：app_rw 新增或改指向的物件列，單位必須是自己建的。
-- 誰能觸發：任何對 org.properties 的 INSERT，與改 rental_unit_id 的 UPDATE。只檢查 current_user 是 app_rw 的寫入：
--   定義者函式裡的寫入（接受申請時建來源列）是 app_owner，不受影響。
-- 做什麼：單位不是自己建的，丟 23503，訊息、細節、表與限制名稱都與「單位不存在」的外鍵錯誤逐字相同（空值留給 NOT NULL 限制），
--   所以別的組織的單位與不存在的單位得到相同的回應。
-- 為什麼取這個名字：同一個表的觸發器依名稱順序執行。這一個必須在 properties_build_guard 之前，
--   否則別人的單位會先得到 PE001（物件尚未成立），與不存在的單位不同。
-- 外鍵的訊息與細節取自 PostgreSQL：
--   insert or update on table "properties" violates foreign key constraint "properties_rental_unit_id_fkey"
--   Key (rental_unit_id)=(<ID>) is not present in table "rental_units".
CREATE FUNCTION registry.guard_property_origin() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_rw' OR NEW.rental_unit_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.rental_unit_id IS NOT DISTINCT FROM OLD.rental_unit_id THEN
    RETURN NEW;
  END IF;
  IF registry.caller_created_unit(NEW.rental_unit_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '23503',
    MESSAGE = 'insert or update on table "properties" violates foreign key constraint "properties_rental_unit_id_fkey"',
    DETAIL = format('Key (rental_unit_id)=(%s) is not present in table "rental_units".', NEW.rental_unit_id),
    SCHEMA = 'org',
    TABLE = 'properties',
    CONSTRAINT = 'properties_rental_unit_id_fkey';
END
$$;
REVOKE ALL ON FUNCTION registry.guard_property_origin() FROM PUBLIC;

CREATE TRIGGER properties_a_origin_guard BEFORE INSERT OR UPDATE OF rental_unit_id ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_property_origin();

-- 觸發器：直接寫 org.properties 時，設備與分租單位同樣被擋，所有權已變更的一方唯讀
-- 誰能觸發：任何對 org.properties 的 INSERT 與 UPDATE，包含 app_rw 與營運者脈絡。觸發器函式只由觸發器呼叫。
-- 觸發器函式是定義者函式：app_rw 沒有 registry 與其他列的權限，要經它才讀得到錨點與節點。
-- 第一類，需要 org_established_on（已成立而且自己的節點已核對）的寫入：
--   INSERT：equipment 不是空陣列，或這一列指向分租單位（後綴不是 0000）。
--   UPDATE：equipment 改變。這一列指向分租單位，而且 name、address、type、size、default_rent、note 任一欄改變。
--           rental_unit_id 改變，而且新的單位是分租單位（用新的單位所屬的錨點判定）。
--   條件不符時丟 PE001。
-- 第二類，所有權已變更的一方唯讀：
--   UPDATE 改變 name、address、type、size、default_rent、note 任一欄，而且 org_ownership_changed_on 回 true，丟 PE001。
--   整戶單位也一樣。登錄申請（物件還沒成立）與被個案擋住的後來一方不受影響，它們不是「所有權已變更」。
-- 不需要閘的寫入：封存（archived_at）、updated_at、刪除，在任何階段都能做。
-- 用列自己的 org_id 判定，不用 app.org_id。org.properties 的 RLS 保證兩者相同。
-- rental_unit_id：app_rw 對 org.properties 有整列的 UPDATE 權限，沒有欄位限制，既有的觸發器
--   只維護 holder_count，不擋改單位。所以 app_rw 能直接改。正式流程（修正建號、合併）不改這個欄位，
--   合併改的是 registry 的單位與錨點，不是物件列。為了讓直接改欄位也過閘，這裡檢查它。
-- 為什麼：設備是 org.properties 的欄位，分租單位的物件列也是這張表。API 之外有人用 app_rw 直接寫，閘照樣成立。
--   已經存在的資料不受影響，只有新的寫入被擋：既有的登錄申請若帶設備，那份設備維持原樣，只是不能再改。
-- guard_property_build。
-- 閘是 org_may_build_on。
-- 業者在受託的物件上建的分租單位列（有有效的申請）通過，申請無效時丟 PE001。
-- 判定只有一個：一個組織能在一個物件上往下建，條件是物件已成立，而且這個組織自己的所有權節點是已核對，
-- 或有效的申請涵蓋這個錨點（registry.org_may_build_on）。TypeScript 側是 src/lib/properties/stage.ts 的 propertyStage 等於 property。
-- 照片：參照 org.properties 的新表必須登記到 src/lib/pg/property-build-gate.test.ts 的清單，並寫明有沒有閘。
-- 不被擋的路徑：修改申請的內容與建號、上傳謄本、收回申請、封存、刪除（收回申請的物件列）。
CREATE FUNCTION registry.guard_property_build() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_anchor  text;
  v_suffix  text;
  v_gated   boolean;
  v_content boolean := false;
BEGIN
  SELECT u.anchor_id, u.suffix INTO v_anchor, v_suffix FROM registry.rental_units u WHERE u.id = NEW.rental_unit_id;
  IF v_anchor IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_gated := NEW.equipment IS DISTINCT FROM '[]'::jsonb OR v_suffix <> '0000';
  ELSE
    v_content := NEW.name IS DISTINCT FROM OLD.name OR NEW.address IS DISTINCT FROM OLD.address OR NEW.type IS DISTINCT FROM OLD.type
      OR NEW.size IS DISTINCT FROM OLD.size OR NEW.default_rent IS DISTINCT FROM OLD.default_rent OR NEW.note IS DISTINCT FROM OLD.note;
    v_gated := NEW.equipment IS DISTINCT FROM OLD.equipment
      OR (v_suffix <> '0000' AND (v_content OR NEW.rental_unit_id IS DISTINCT FROM OLD.rental_unit_id));
  END IF;

  IF v_gated AND NOT registry.org_may_build_on(NEW.org_id, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位與設備' USING ERRCODE = 'PE001';
  END IF;
  IF v_content AND registry.org_ownership_changed_on(NEW.org_id, v_anchor) THEN
    RAISE EXCEPTION '所有權已變更，物件只能讀取' USING ERRCODE = 'PE001';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_property_build() FROM PUBLIC;

CREATE TRIGGER properties_build_guard BEFORE INSERT OR UPDATE ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_property_build();

-- ============================================================================
-- 加入的共有人在自己的物件上新增分租單位與修正建號（MIL-225 資料段四，spec MIL-220，ADR-0025、ADR-0028 決議 1）。
--
-- 安全相關：它放行「錨點已併入存續錨點」的呼叫者。
--
-- 背景：後來的共有人（弟弟）通過核對時，他自己的錨點狀態轉 merged，併入先成立的一方（王先生）的錨點。租賃單位維持 active，節點維持 verified。之後兩個函式把 merged 當成「不能動」，
--   弟弟在自己的物件上新增分租單位與修正建號都得到 55000，與只有自己一個人的屋主不同。
--
--   1. registry.create_sublet_unit。
--   2. registry.assign_anchor_key。
--
-- 放行的條件（只在錨點狀態是 merged 時多一條路，其餘與原本相同）：
--   a. 呼叫者自己的節點已核對，而且物件已成立（registry.org_established_on：只認自己的節點）。
--   b. 這個錨點的整戶單位還是 active。早期的合併（兩方並存的舊決定）併入錨點時，同時把整戶單位轉 merged。
--      現在的合併（共有人加入與個案決定）只動錨點，不動租賃單位，所以整戶單位仍是 active。
--      這一條排除舊的合併（ADR-0025 決議 11）與停用。
--   c. 來源單位（create_sublet_unit）仍然必須是 active。
--
-- 不洩漏（ADR-0028 決議 1，story 24）：
--   1. 新的分租單位掛在共有人自己的錨點（被併入的那一個），後綴取這個錨點的下一號。它不掛在存續的錨點，
--      所以先成立的一方（王先生）的任何讀取回應在弟弟新增前後逐位元相同，兩位共有人也不共用編號。
--   2. 失效的一方（節點 lapsed）仍被擋，create_sublet_unit 的錯誤碼統一成 PE001（與一般屋主的失效相同）。
--      別的組織與業者：回應。來源單位不是呼叫者的，P0002；業者在 merged 的錨點上，55000。
--   3. 新增的判定都不認呼叫者自己能寫入的資料列：org.ownership_nodes 是 FORCE ROW LEVEL SECURITY，
--      app_rw 只能新增待驗證的節點，已核對與已失效只由定義者函式轉移。判定要求節點是 verified。
--
-- 取鎖：這兩個函式都不取平台鏈與鍵的鎖，只鎖錨點列。需要同時取平台鏈與鍵的函式，一律先取平台鏈。
--   不對節點取鎖：lapse_ownership_node 先鎖節點再動錨點的呼叫者很多，這裡再先鎖錨點再鎖節點會有死結的可能。
--   節點在這兩個函式判定之後才失效時，後面新增物件列的觸發器 properties_build_guard 再檢查一次（org_may_build_on），
--   丟 PE001，TypeScript 讓整個交易回滾，單位也不留下。

-- 新增分租單位
-- 在來源單位所屬的錨點下建新的 sublet 單位，後綴取該錨點下一號（含 retired 與 merged 的單位，永不重用）。
-- 來源單位必須有呼叫者組織的物件指向它：別的組織的單位與不存在的單位，得到完全相同的錯誤，
-- 所以使用者不得把單位掛到別的組織的錨點（ADR-0025 決議 13）。
-- 鎖住錨點列，兩個交易同時發號時排隊，後到的看得到先到的列。
-- 物件列由呼叫端在同一個交易建立，單位的持有計數由觸發器加一。
-- 找到來源單位、檢查完錨點狀態（已合併或停用）之後，多一道閘。
-- 誰能呼叫：app_rw，在組織脈絡內。
-- 檢查順序：來源單位不是呼叫者組織的或不存在，先回 P0002（租賃單位不存在）。錨點已合併或停用回 55000，
--   這兩種都只看呼叫者自己的單位，不洩漏別人的資料。通過之後才檢查閘：
--   物件還沒成立，或呼叫者自己的所有權節點不是已核對（含核對中、未通過、被個案擋住、已失效），丟 PE001。
--   別人的單位與不存在的單位得到相同的 P0002，所以閘不能用來探測別人的物件。
-- PE001 是這一節定義的 SQLSTATE，只用在「物件尚未成立」。TypeScript 側對應 PropertyNotEstablishedError。
-- 被擋時什麼都沒寫：閘在鎖錨點之後、驗房號、取號與新增單位之前。
-- create_sublet_unit。
-- 來源單位的歸屬檢查，用 registry.org_holds_unit(u.id)。
-- 業者在受託的物件上新增分租單位（MIL-212 條件 13）：申請有效時能。
-- 閘：registry.org_may_build_on(v_org, v_anchor) 為 false 丟 PE001，申請無效時就是這個結果。
-- 這個函式的要點：
--   a. 閘改用 org_may_build_on（自己的節點已核對，或有效的申請涵蓋這個錨點）。
--   b. 新單位寫 created_by_org（呼叫者組織）。
--   c. 呼叫者自己的節點沒有核對、靠申請持有時，寫 created_via_request_id：建立當下那份有效的申請（最早接受的一份）。
--      呼叫者自己的節點已核對時是空值，這個分租單位是呼叫者自己的，不跟著任何申請。
-- 誰能呼叫：app_rw，在組織脈絡內。申請無效時，來源單位對業者不可見，與別人的單位一樣得到 P0002。
-- create_sublet_unit
-- 錨點狀態的檢查。
--   狀態不是 pending_verification 或 keyed，丟 55000。
--   例外：狀態是 merged 時，呼叫者在這個錨點有自己的節點，而且整戶單位還是 active，才繼續往下判定。
--   繼續之後：org_may_build_on 為假丟 PE001。呼叫者的節點已失效時在這裡得到 PE001，不是 55000。
CREATE FUNCTION registry.create_sublet_unit(
  p_source_unit_id text,
  p_new_unit_id    text,
  p_label          text,
  p_floor          text DEFAULT NULL
)
RETURNS TABLE (anchor_id text, unit_id text, suffix text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org           text := nullif(current_setting('app.org_id', true), '');
  v_anchor        text;
  v_anchor_status text;
  v_unit_status   text;
  v_label         text := btrim(coalesce(p_label, ''));
  v_floor         text := nullif(btrim(coalesce(p_floor, '')), '');
  v_next          integer;
  v_via           text;
  v_joined        boolean;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_sublet_unit 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.status, u.status INTO v_anchor, v_anchor_status, v_unit_status
    FROM registry.rental_units u
    JOIN registry.anchors a ON a.id = u.anchor_id
   WHERE u.id = p_source_unit_id
     AND registry.org_holds_unit(u.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租賃單位不存在' USING ERRCODE = 'P0002';
  END IF;

  -- 錨點已併入存續的錨點：只有加入的共有人（自己有節點，整戶單位沒有被合併）繼續往下判定。業者沒有自己的節點，得到 55000
  v_joined := v_anchor_status = 'merged'
    AND EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor AND n.org_id = v_org)
    AND EXISTS (SELECT 1 FROM registry.rental_units w WHERE w.anchor_id = v_anchor AND w.unit_type = 'whole' AND w.status = 'active');
  IF NOT (v_anchor_status IN ('pending_verification', 'keyed') OR v_joined) OR v_unit_status <> 'active' THEN
    RAISE EXCEPTION '產權已合併或停用，不能新增分租單位' USING ERRCODE = '55000';
  END IF;
  IF NOT registry.org_may_build_on(v_org, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位' USING ERRCODE = 'PE001';
  END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN
    RAISE EXCEPTION '房號必須是 1 到 40 個字' USING ERRCODE = '22023';
  END IF;
  IF v_floor IS NOT NULL AND char_length(v_floor) > 20 THEN
    RAISE EXCEPTION '樓層不得超過 20 個字' USING ERRCODE = '22023';
  END IF;

  -- 自己的節點已核對：分租單位是自己的。否則靠申請，記建立當下有效的那一份（多份時取最早接受的）
  IF NOT registry.org_established_on(v_org, v_anchor) THEN
    SELECT r.id INTO v_via
      FROM registry.mandate_requests r
      JOIN registry.mandate_request_units mu ON mu.request_id = r.id
      JOIN registry.rental_units ru ON ru.id = mu.rental_unit_id
     WHERE r.practice_org_id = v_org
       AND registry.anchor_survivor(ru.anchor_id) = registry.anchor_survivor(v_anchor)
       AND registry.request_valid_for_unit(r.id, mu.rental_unit_id)
     ORDER BY r.accepted_at, r.id
     LIMIT 1;
  END IF;

  -- 後綴只數這個錨點自己的單位。加入的共有人的錨點與存續的錨點各算各的，不共用編號
  SELECT coalesce(max(u.suffix::integer), 0) + 1 INTO v_next
    FROM registry.rental_units u
   WHERE u.anchor_id = v_anchor;
  IF v_next > 9999 THEN
    RAISE EXCEPTION '這個產權的單位後綴已用完' USING ERRCODE = '54000';
  END IF;

  INSERT INTO registry.rental_units (id, anchor_id, suffix, label, floor, unit_type, status, created_by_org, created_via_request_id)
  VALUES (p_new_unit_id, v_anchor, lpad(v_next::text, 4, '0'), v_label, v_floor, 'sublet', 'active', v_org, v_via);

  RETURN QUERY SELECT v_anchor, p_new_unit_id, lpad(v_next::text, 4, '0');
END
$$;
REVOKE ALL ON FUNCTION registry.create_sublet_unit(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_sublet_unit(text, text, text, text) TO app_rw;

-- 補建號
-- 回傳結果，由呼叫端決定交易要不要回滾。
--
-- 誰能呼叫：app_rw，且必須在組織脈絡內。呼叫者組織必須有物件指向 p_anchor_id 的單位：
--   別的組織的錨點與不存在的錨點，錯誤完全相同（P0002）。
-- 回傳一列 (outcome, item_id, property_id)：
--   keyed            鍵沒人用，錨點轉已建號。item_id、property_id 都是 NULL。
--   collision_queued 鍵已被別的組織登錄。錨點維持待驗證，宣稱的鍵存進審核項目 p_item_id（審核單號）。
--   own_existing     鍵已被自己組織登錄。property_id 是自己的物件，不建審核項目，不算進額度。
--   rate_limited     24 小時內的撞號回應已達上限。什麼都不寫，由呼叫端記錄（record_collision_limit_hit）。
-- 為什麼回傳而不是 RAISE：RAISE 會讓同一個交易的稽核事件回滾，撞號必須留下稽核。
-- 回傳值只有呼叫者自己的 ID，不含對方組織的名稱、統編、人員、物件與 ID。
-- 頻率限制在這裡檢查：先用組織為單位的 advisory lock 排隊，再數，再寫，並行請求無法同時通過。
-- 兩個交易搶同一個鍵時，後到的在 UPDATE 遇到唯一索引衝突（23505），改走撞號流程，不外露索引的錯誤。
-- 補建號：核對中不能修正，通過核對後改送審核台
-- 依核對的進度分成兩種情況：
--   物件有待驗證的節點（文件正在核對）：回 55000，與已合併或停用的物件同一種錯誤。
--     原因：營運者拿送件當下的鍵比對謄本，核對中改鍵會讓比對失去意義。這只取決於呼叫者自己組織的節點，與別的組織無關。
--   物件有已驗證的節點：不改鍵。排一張 anchor_rekey 項目，回 rekey_queued。想改成的鍵與目前的鍵相同時不排項目，回傳相同。
-- 誰能呼叫：app_rw，且必須在組織脈絡內。呼叫者組織必須有物件指向 p_anchor_id 的單位。
--   別的組織的物件與不存在的物件，錯誤完全相同（P0002）。
-- 狀態：待驗證與已建號的物件都能呼叫。已合併或停用的物件、有待核對節點（文件正在核對）的物件回 55000。
--   keyed        鍵存進呼叫者自己的錨點（登錄申請）。item_id、property_id 都是 NULL。
--   own_existing 自己組織已有鍵相同的物件。property_id 是自己的物件，什麼都不寫。
--   rekey_queued 物件已成立：不改鍵，排一張 anchor_rekey 項目。想改成的鍵與目前的鍵相同時不排項目，回傳相同。
-- 不再有 collision_queued：這個函式不讀別的組織的任何東西，所以沒有「撞到別人」的分支。
-- 回傳值只有呼叫者自己的 ID。
-- 並行：同一個組織對同一個鍵的登錄用組織層級的鎖排隊（原本靠全域唯一索引排隊，索引放寬後要自己排）。
--   後到的看得到先到的列，回 own_existing。
-- assign_anchor_key
-- 兩個判定：
--   a. 錨點狀態是 merged 時，呼叫者的節點已核對、物件已成立（registry.org_established_on），而且整戶單位還是 active，
--      才繼續往下。
--   b. 「已成立」的判定從錨點自己的 established_at 改成沿合併鏈的 registry.anchor_established。合併的錨點自己的
--      established_at 是空值，要看存續的錨點。沒有合併的錨點，兩者相同。
-- 結果：加入的共有人送修正建號，得到與一般屋主相同的回應。物件已成立，所以不直接改鍵：想改的鍵與錨點目前的鍵不同時，
--   排一張 anchor_rekey 項目（對象是共有人自己的錨點），回 rekey_queued；相同時什麼都不排，回傳相同。
--   這個函式不改任何錨點的鍵。核准時改存續錨點的鍵由 MIL-219 處理。
-- 不洩漏（MIL-196，ADR-0028 決議 1、2、6、9，ADR-0027 決議 1）：呼叫者不得從回傳值、錯誤、狀態或自己讀得到的任何一張表，
-- 分辨別的組織是否登錄過同一個鍵。所以這個函式不比對別的組織，也不因鍵重複而回不同的結果。建號必填。
-- 呼叫者組織必須有物件指向這個錨點的單位：別的組織的錨點與不存在的錨點，錯誤完全相同（P0002）。
-- 用回傳值而不是 RAISE 表示結果，因為 RAISE 會讓同一個交易的稽核事件回滾。
CREATE FUNCTION registry.assign_anchor_key(
  p_anchor_id   text,
  p_city_code   text,
  p_town_code   text,
  p_section     text,
  p_building_no text,
  p_sub_no      text,
  p_item_id     text
)
RETURNS TABLE (outcome text, item_id text, property_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org         text := nullif(current_setting('app.org_id', true), '');
  v_status      text;
  v_building    text;
  v_sub         text;
  v_canceled    boolean;
  v_own         text;
  v_cur         record;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.assign_anchor_key 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_item_id IS NULL THEN
    RAISE EXCEPTION '審核單號必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 鎖住物件，同時確認呼叫者組織有物件指向它（org.properties 的 RLS 在這裡仍然生效）
  SELECT a.status INTO v_status
    FROM registry.anchors a
   WHERE a.id = p_anchor_id
     AND EXISTS (
       SELECT 1 FROM registry.rental_units u
         JOIN org.properties p ON p.rental_unit_id = u.id
        WHERE u.anchor_id = a.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;
  IF v_status = 'merged' THEN
    -- 加入的共有人：自己的節點已核對，物件已成立，整戶單位沒有被合併。業者、失效的一方與舊的合併都不符合
    IF NOT (
      registry.org_established_on(v_org, p_anchor_id)
      AND EXISTS (SELECT 1 FROM registry.rental_units w WHERE w.anchor_id = p_anchor_id AND w.unit_type = 'whole' AND w.status = 'active')
    ) THEN
      RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
    END IF;
  ELSIF v_status NOT IN ('pending_verification', 'keyed') THEN
    RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
  END IF;
  -- 文件正在核對：不能修正（org.ownership_nodes 的 RLS 只讓這裡看到呼叫者自己組織的節點）
  IF EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'pending_verification') THEN
    RAISE EXCEPTION '物件目前不能修正建號' USING ERRCODE = '55000';
  END IF;

  IF p_city_code IS NULL OR p_city_code !~ '^[A-Z]$'
     OR p_town_code IS NULL OR p_town_code !~ '^[0-9]{2}$'
     OR p_section IS NULL OR p_section !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION '縣市、鄉鎮市區或段碼的格式有誤' USING ERRCODE = '22023';
  END IF;
  IF p_building_no IS NULL OR p_building_no !~ '^[0-9]{1,5}$' OR p_building_no ~ '^0+$' THEN
    RAISE EXCEPTION '建號必須是 1 到 5 位數字，且不得全為零' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_sub_no, '') <> '' AND p_sub_no !~ '^[0-9]{1,3}$' THEN
    RAISE EXCEPTION '分號必須是 1 到 3 位數字' USING ERRCODE = '22023';
  END IF;
  v_building := lpad(p_building_no, 5, '0');
  v_sub := lpad(coalesce(nullif(p_sub_no, ''), '0'), 3, '0');

  SELECT s.canceled INTO v_canceled
    FROM registry.sections s
   WHERE s.city_code = p_city_code AND s.town_code = p_town_code AND s.code = p_section;
  IF NOT FOUND THEN
    RAISE EXCEPTION '段小段不存在，鍵必須用主行政區的段碼' USING ERRCODE = '22023';
  END IF;
  IF v_canceled THEN
    RAISE EXCEPTION '段碼已註銷，必須改選現行的段' USING ERRCODE = '22023';
  END IF;

  -- 已成立的物件：修正建號送審核台，不直接改鍵。想改的鍵不在這裡查有沒有人用，所以結果與別人無關
  IF registry.anchor_established(p_anchor_id) OR EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'verified') THEN
    SELECT a.city_code, a.town_code, a.section_code, a.building_no, a.sub_no INTO v_cur
      FROM registry.anchors a WHERE a.id = p_anchor_id;
    IF NOT (v_cur.city_code IS NOT DISTINCT FROM p_city_code AND v_cur.town_code IS NOT DISTINCT FROM p_town_code
            AND v_cur.section_code IS NOT DISTINCT FROM p_section AND v_cur.building_no IS NOT DISTINCT FROM v_building
            AND v_cur.sub_no IS NOT DISTINCT FROM v_sub) THEN
      UPDATE registry.review_items r
         SET status = 'resolved', resolved_at = now(), resolution = 'superseded'
       WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.status = 'open';
      INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
      VALUES (
        p_item_id, 'anchor_rekey', 'anchor', p_anchor_id,
        jsonb_build_object(
          'claimant_org_id', v_org,
          'claimed_key', jsonb_build_object(
            'city_code', p_city_code, 'town_code', p_town_code, 'section_code', p_section,
            'building_no', v_building, 'sub_no', v_sub)));
    END IF;
    RETURN QUERY SELECT 'rekey_queued'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 同一個組織對同一個鍵的登錄排隊。後到的看得到先到的列
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'registry.own_key:' || v_org || '/' || p_city_code || '/' || p_town_code || '/' || p_section || '/' || v_building || '/' || v_sub, 0));

  -- 自己組織已有鍵相同的物件（含自己的申請、已成立的物件、併入別人物件的申請）：回自己的物件。
  -- org.properties 的 RLS 只讓呼叫者看到自己組織的列，所以找得到的一定是自己的。別的組織的錨點在這裡是 0 列。
  -- 整戶、未封存的優先
  SELECT p.id INTO v_own
    FROM registry.anchors a
    JOIN registry.rental_units u ON u.anchor_id = a.id
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE a.id <> p_anchor_id
     AND a.status IN ('pending_verification', 'keyed', 'merged')
     AND a.city_code = p_city_code AND a.town_code = p_town_code AND a.section_code = p_section
     AND a.building_no = v_building AND a.sub_no = v_sub
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;
  IF v_own IS NOT NULL THEN
    RETURN QUERY SELECT 'own_existing'::text, NULL::text, v_own;
    RETURN;
  END IF;

  UPDATE registry.anchors
     SET city_code = p_city_code, town_code = p_town_code, section_code = p_section,
         building_no = v_building, sub_no = v_sub, status = 'keyed', updated_at = now()
   WHERE id = p_anchor_id;
  RETURN QUERY SELECT 'keyed'::text, NULL::text, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION registry.assign_anchor_key(text, text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.assign_anchor_key(text, text, text, text, text, text, text) TO app_rw;

-- ============================================================================
-- 已成立物件的修正建號：平台營運者核准或駁回（MIL-219 資料段，ADR-0031，spec MIL-220）。
--
-- 安全相關：它在營運者的脈絡內改已成立物件的建號（物件的唯一鍵）。
--
-- 背景：已核對的物件送出「修正建號」之後，資料庫排一張 anchor_rekey 審核項目（assign_anchor_key），
--   但沒有人能決定，項目永遠開著。使用者 2026-11-29 定案：修正建號要補傳新謄本，營運者核對新謄本才生效。
--   不寫是誰申請的，不通知其他人。
--
-- 做法（骨幹是既有的「核對」節點，審核項目沿用 registry.review_items）：
--   1. registry.attach_rekey_transcript：申請人為開著的 anchor_rekey 項目補傳新謄本。檔案資訊存在項目的 payload，
--      不進 org.ownership_submissions，所以節點的「最新送件」與所有「取最後一次送件的鍵來鎖」的函式都不受影響。
--   2. registry.anchor_rekey_detail、registry.read_rekey_transcript：營運者讀項目的內容與新謄本原檔（讀檔寫 vault.read 事件）。
--   3. registry.decide_anchor_rekey：營運者核准或駁回。只有這個函式能改已成立物件的建號。
--   4. registry.anchor_rekey_state：申請人讀自己組織最新一筆修正建號的結果與駁回原因。
--   5. registry.anchor_rekey_blocker：內部函式，核准前的檢查。預覽與決定共用，只有其他函式能呼叫。
--
-- 不新增規則（ADR-0031 與 spec 的四條規則照舊）：新建號與別的已成立物件相同時，不得讓兩筆物件同時成立。
--   這個函式不開個案：核准被擋下（blocked，key_in_use），項目維持開啟，營運者只能駁回。
--   申請人想用這個建號時，改走登錄申請，那條路由四條規則處理（個案或加入為共有人）。
--
-- 核准的前提（任一項不成立回 blocked，項目不動，營運者只能駁回）：
--   no_transcript      申請人還沒補傳新謄本。
--   merged_anchor      這個錨點已併入別人的錨點（加入的共有人）。改存續錨點的鍵會影響其他共有人。
--   not_established    錨點不是已成立的物件。
--   node_not_verified  申請組織在這個物件沒有已核對的節點（例如所有權已變更失效）。
--   has_co_owner       有別的節點併入這個錨點，或這個鍵的已驗證列有並存標記。
--   roster_co_owned    最新所有權部有多於一列。新謄本的共有人名單無法在這裡更新。
--   conflict_open      有開啟中的衝突個案，這個物件是先前的一方。
--   in_use             有進行中的簽署（待簽署的合約）或有效的委託管理申請（依讀取時的狀態，已過期的不算）。已簽完的合約不改。
--   section_invalid    新建號的段不存在或已註銷。
--   key_in_use         別的已成立物件或別的已驗證節點已持有新建號。只有營運者讀得到這個原因。
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 申請人（修正建號、補傳謄本、讀結果）的函式都不讀別的組織的任何東西。新建號有沒有人用，申請人從回應看不出來：
--      assign_anchor_key 不查，attach 不查，state 只回自己組織的項目。
--   2. 只有決定函式讀別的組織的鍵（verified_ownership_keys 與已成立的錨點），結果只回給營運者。
--      申請人看到的只有「已核准」或「已駁回加營運者寫的原因」。原因是營運者寫的文字：函式擋下證號與過長的文字，
--      但營運者不得在原因寫別人的資料。畫面段必須在輸入框旁提醒。
--   3. 決定寫的稽核事件在申請組織的鏈（行為者是營運者），payload 只放項目 ID、錨點 ID 與申請組織自己的建號。
--
-- 取鎖的順序（與 assign_anchor_key、decide_ownership_check 相容）：新建號與舊建號的鍵鎖（字串排序）、錨點列、項目列。
--   assign_anchor_key 先鎖錨點再更新項目，所以這裡不可先鎖項目。鍵鎖必須先於錨點：
--   decide_ownership_check 等函式先取鍵鎖再動錨點。這裡不寫平台鏈，所以不取平台鏈的鎖。
--   attach_rekey_transcript 只鎖項目列。
--
-- 這一節建立的函式，例外訊息與註解一律稱「物件」。
--
-- 審核項目結案的原因不需要新增：核准用 match，駁回用 mismatch，申請被新申請取代用 superseded。

-- registry.attach_rekey_transcript：申請人補傳新謄本
-- 誰能呼叫：app_rw，在組織成員脈絡內（有 app.party_id，沒有 app.operator_id）。呼叫者組織必須有物件指向 p_anchor_id：
--   別的組織的物件與不存在的物件，錯誤完全相同（P0002，與 assign_anchor_key 相同）。
-- 做什麼：把檔案資訊記在呼叫者組織自己開著的 anchor_rekey 項目的 payload.transcript。已有檔案時換成新的（舊檔留在檔案儲存，清理另排）。
--   不讀別的組織的任何東西，也不檢查新建號有沒有人用。
-- 回傳一列 (outcome, transcript_id)：
--   attached          成功。
--   no_open_request   這個物件沒有開著的修正建號項目（沒送出修正，或已被決定）。
--   not_verified      呼叫者組織在這個物件沒有已核對的節點。
-- 為什麼檔案資訊放 payload：org.ownership_submissions 的最後一筆送件被多個函式當成「這個節點的鍵」來取鎖。
--   新建號的謄本放進去，核准之前鎖會鎖到沒人持有的鍵，核准之後又與錨點的鍵不同。
CREATE FUNCTION registry.attach_rekey_transcript(
  p_anchor_id     text,
  p_transcript_id text,
  p_object_key    text,
  p_sha256        text,
  p_byte_size     bigint,
  p_content_type  text,
  p_file_name     text
)
RETURNS TABLE (outcome text, transcript_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_item  registry.review_items;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.attach_rekey_transcript 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_transcript_id IS NULL OR p_transcript_id !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_byte_size IS NULL OR p_byte_size < 1
     OR p_content_type IS NULL OR p_content_type NOT IN ('application/pdf', 'image/png', 'image/jpeg')
     OR p_file_name IS NULL OR btrim(p_file_name) = '' OR char_length(p_file_name) > 200
     OR p_object_key IS NULL OR NOT starts_with(p_object_key, 'org/' || v_org || '/rekey-transcripts/') THEN
    RAISE EXCEPTION '謄本檔案的資訊有誤' USING ERRCODE = '22023';
  END IF;

  -- 呼叫者組織必須有物件指向這個錨點（org.properties 的 RLS 在這裡仍然生效）。不鎖錨點：這個函式不讀也不改錨點
  IF NOT EXISTS (
    SELECT 1 FROM registry.anchors a
     WHERE a.id = p_anchor_id
       AND EXISTS (
         SELECT 1 FROM registry.rental_units u
           JOIN org.properties p ON p.rental_unit_id = u.id
          WHERE u.anchor_id = a.id)
  ) THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;

  -- 先鎖項目列。決定函式在鎖錨點之後才鎖項目，這裡沒有鎖錨點，所以不會互相等待
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.status = 'open' AND r.payload ->> 'claimant_org_id' = v_org
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_open_request'::text, NULL::text;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'verified') THEN
    RETURN QUERY SELECT 'not_verified'::text, NULL::text;
    RETURN;
  END IF;

  UPDATE registry.review_items r
     SET payload = r.payload
       || jsonb_build_object(
            'transcript_id', p_transcript_id,
            'transcript', jsonb_build_object(
              'id', p_transcript_id, 'object_key', p_object_key, 'sha256', p_sha256, 'byte_size', p_byte_size,
              'content_type', p_content_type, 'file_name', btrim(p_file_name), 'uploaded_by', v_party, 'uploaded_at', now()))
   WHERE r.id = v_item.id;
  RETURN QUERY SELECT 'attached'::text, p_transcript_id;
END
$$;
REVOKE ALL ON FUNCTION registry.attach_rekey_transcript(text, text, text, text, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.attach_rekey_transcript(text, text, text, text, bigint, text, text) TO app_rw;

-- registry.anchor_rekey_state：申請人讀自己組織最新一筆修正建號
-- 誰能呼叫：app_rw，在組織成員脈絡內。呼叫者組織必須有物件指向 p_anchor_id，否則 P0002（與物件不存在相同）。
-- 回傳一列（一定有一列）：
--   state            none（沒送過）、pending（等營運者決定）、approved、rejected。被新申請取代的舊項目不算，視為 none。
--   claimed_key      申請的新建號（city_code、town_code、section_code、building_no、sub_no）。none 時是 NULL。
--   has_transcript   pending 時：新謄本補傳了沒有。其他狀態沿用項目的紀錄。
--   transcript_file_name  補傳的檔名，沒有是 NULL。
--   reject_reason    rejected 時營運者寫的原因，其他是 NULL。
--   decided_at       approved 或 rejected 的時間，其他是 NULL。
-- 只讀呼叫者自己組織的項目（payload.claimant_org_id）。別的組織的修正建號與建號有沒有人用，這裡讀不到也看不出來。
CREATE FUNCTION registry.anchor_rekey_state(p_anchor_id text)
RETURNS TABLE (state text, claimed_key jsonb, has_transcript boolean, transcript_file_name text, reject_reason text, decided_at timestamptz)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := nullif(current_setting('app.org_id', true), '');
  v_item registry.review_items;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.party_id', true), '') IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.anchor_rekey_state 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.anchors a
     WHERE a.id = p_anchor_id
       AND EXISTS (
         SELECT 1 FROM registry.rental_units u
           JOIN org.properties p ON p.rental_unit_id = u.id
          WHERE u.anchor_id = a.id)
  ) THEN
    RAISE EXCEPTION '物件不存在' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.type = 'anchor_rekey' AND r.subject_id = p_anchor_id AND r.payload ->> 'claimant_org_id' = v_org
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND OR (v_item.status = 'resolved' AND v_item.resolution NOT IN ('match', 'mismatch')) THEN
    RETURN QUERY SELECT 'none'::text, NULL::jsonb, false, NULL::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT
    CASE WHEN v_item.status = 'open' THEN 'pending' WHEN v_item.resolution = 'match' THEN 'approved' ELSE 'rejected' END,
    v_item.payload -> 'claimed_key',
    v_item.payload -> 'transcript' IS NOT NULL,
    v_item.payload #>> '{transcript,file_name}',
    CASE WHEN v_item.resolution = 'mismatch' THEN v_item.payload ->> 'reject_reason' END,
    v_item.resolved_at;
END
$$;
REVOKE ALL ON FUNCTION registry.anchor_rekey_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.anchor_rekey_state(text) TO app_rw;

-- registry.anchor_rekey_detail：營運者讀項目的內容
-- 誰能呼叫：app_rw，在申請組織的 operator 脈絡內（app.operator_id 是平台組織的成員，app.org_id 是申請組織）。其他被拒（42501）。
-- 回傳 jsonb：項目不存在或不是這個組織的回 NULL。否則：
--   item_id、status、resolution、created_at、resolved_at、anchor_id、
--   current_key（物件現在的建號）、claimed_key（申請的新建號）、
--   holder_masked（申請組織已核對的遮罩登記名義人，核對新謄本的登記名義人時對照用）、
--   has_transcript、transcript_file_name、reject_reason（已駁回時）、
--   blocker（現在核准會被擋下的原因，可以核准是 NULL；已結案的項目是 NULL）。
-- blocker 是預覽，沒有取鎖。核准時函式在鎖內再算一次，以那一次為準。
-- 不回檔案的 key 與 SHA-256、別的組織的任何資料。blocker 是 key_in_use 時，只代表「別的已成立物件持有」，不指出是誰。
CREATE FUNCTION registry.anchor_rekey_detail(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_item   registry.review_items;
  v_anchor registry.anchors;
  v_holder text;
BEGIN
  PERFORM registry.assert_platform_operator();
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
    RAISE EXCEPTION 'registry.anchor_rekey_detail 必須在申請組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT a.* INTO v_anchor FROM registry.anchors a WHERE a.id = v_item.subject_id;
  SELECT n.holder_masked INTO v_holder FROM org.ownership_nodes n WHERE n.anchor_id = v_item.subject_id AND n.status = 'verified';
  RETURN jsonb_build_object(
    'item_id', v_item.id, 'status', v_item.status, 'resolution', v_item.resolution,
    'created_at', v_item.created_at, 'resolved_at', v_item.resolved_at,
    'anchor_id', v_item.subject_id,
    'current_key', jsonb_build_object(
      'city_code', v_anchor.city_code, 'town_code', v_anchor.town_code, 'section_code', v_anchor.section_code,
      'building_no', v_anchor.building_no, 'sub_no', v_anchor.sub_no),
    'claimed_key', v_item.payload -> 'claimed_key',
    'holder_masked', v_holder,
    'has_transcript', v_item.payload -> 'transcript' IS NOT NULL,
    'transcript_file_name', v_item.payload #>> '{transcript,file_name}',
    'reject_reason', CASE WHEN v_item.resolution = 'mismatch' THEN v_item.payload ->> 'reject_reason' END,
    'blocker', CASE WHEN v_item.status = 'open' THEN registry.anchor_rekey_blocker(v_item.id) END);
END
$$;
REVOKE ALL ON FUNCTION registry.anchor_rekey_detail(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.anchor_rekey_detail(text) TO app_rw;

-- registry.read_rekey_transcript：營運者讀新謄本原檔
-- 誰能呼叫：app_rw，在申請組織的 operator 脈絡內。其他被拒（42501）。
-- 回傳 (object_key, sha256, content_type, file_name)。項目不存在、不是這個組織的、還沒補傳謄本回 0 列，而且不寫事件。
-- 同交易寫稽核事件 vault.read（鏈是申請組織，行為者是營運者）。先有紀錄才拿得到 key。payload 只放項目 ID。
CREATE FUNCTION registry.read_rekey_transcript(p_item_id text)
RETURNS TABLE (object_key text, sha256 text, content_type text, file_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := nullif(current_setting('app.org_id', true), '');
  v_item registry.review_items;
BEGIN
  PERFORM registry.assert_platform_operator();
  IF v_org IS NULL OR EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND o.kind = 'platform') THEN
    RAISE EXCEPTION 'registry.read_rekey_transcript 必須在申請組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO v_item
    FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'anchor_rekey' AND r.payload ->> 'claimant_org_id' = v_org AND r.payload -> 'transcript' IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM audit.append('vault.read', 'anchor_rekey_item', v_item.id, jsonb_build_object('reader', 'operator'));
  RETURN QUERY SELECT
    v_item.payload #>> '{transcript,object_key}', v_item.payload #>> '{transcript,sha256}',
    v_item.payload #>> '{transcript,content_type}', v_item.payload #>> '{transcript,file_name}';
END
$$;
REVOKE ALL ON FUNCTION registry.read_rekey_transcript(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.read_rekey_transcript(text) TO app_rw;
