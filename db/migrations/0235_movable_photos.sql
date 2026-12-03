-- #513：動產照片（規格 #461）。
-- 沿用現有的照片機制：檔案存在檔案儲存，資料表只存物件鍵與 SHA-256。只收 JPEG 與 PNG，單檔 10 MB 的檢查在上傳端。
-- 動產的照片不是證據紀錄，所以與修繕、點交的照片不同：使用者得移除。每件動產最多 5 張，不再使用的動產不得新增或移除。
-- 承租人與別的組織讀不到：只有 org_isolation 政策，沒有案件成員的讀取政策。
--
-- 開發階段不保留舊資料：這支 migration 只新增表與函式，不搬移、不回填。

-- 1. 上限 ------------------------------------------------------------------------
-- 5 張是儲存量的設定值，不是法律要求。資料庫與 TypeScript（MAX_PHOTOS_PER_MOVABLE）各一份，測試核對兩邊相同。
CREATE FUNCTION org.movable_photo_limit() RETURNS integer
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$ SELECT 5 $$;

-- 2. org.movable_photos ------------------------------------------------------------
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
CREATE INDEX movable_photos_by_movable ON org.movable_photos (org_id, movable_id, id);

-- 3. 觸發器 ------------------------------------------------------------------------
-- 3.1 新增：動產必須是使用中，張數不得超過上限。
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
CREATE TRIGGER movable_photos_before_insert BEFORE INSERT ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_before_insert();

-- 3.2 移除：動產必須是使用中。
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
CREATE TRIGGER movable_photos_before_delete BEFORE DELETE ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_before_delete();

-- 3.3 資料列不得修改。要換照片就移除再新增。
CREATE FUNCTION org.movable_photos_forbid_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產照片不得修改，請移除後重新上傳';
END
$$;
CREATE TRIGGER movable_photos_no_update BEFORE UPDATE ON org.movable_photos
  FOR EACH ROW EXECUTE FUNCTION org.movable_photos_forbid_update();

-- 4. 權限與 RLS -----------------------------------------------------------------
-- 與 0231 相同：保留 UPDATE 權限（別的組織的列 RLS 讓它改不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movable_photos FROM PUBLIC;
REVOKE TRUNCATE ON org.movable_photos FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.movable_photos TO app_rw;

ALTER TABLE org.movable_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.movable_photos
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 上限函式由觸發器在 app_rw 的身分下呼叫，所以授予 app_rw 執行權（它不是定義者函式，沒有提升權限）。
REVOKE ALL ON FUNCTION org.movable_photo_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.movable_photo_limit() TO app_rw;
