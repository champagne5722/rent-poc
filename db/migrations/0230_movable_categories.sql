-- #508：動產類別與種類（規格 #461）。
-- 動產分兩層：上層是類別（org.movable_categories），下層是種類（沿用設備詞彙庫 org.equipment_vocabulary）。
-- 平台預設的六個類別與 10 個預設種類的歸屬，由 repository 在組織第一次用到時補齊（同 0003 的預設項目），
-- 不另建平台層的資料表。
--
-- 注意：這支 migration 對 org.equipment_vocabulary 新增必填的 category_id。表裡已有資料時會失敗。
-- 開發階段不保留舊資料，不寫搬移與回填。第一次把這支 migration 套到有資料的資料庫之前，必須先清庫。

-- 1. org.movable_categories ----------------------------------------------------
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

-- 2. org.equipment_vocabulary 加類別與停用 ---------------------------------------
-- 每個種類必須屬於一個類別，而且類別與種類屬於同一組織（複合外鍵含 org_id）。
ALTER TABLE org.equipment_vocabulary
  ADD COLUMN category_id text NOT NULL,
  ADD COLUMN is_disabled boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT equipment_vocabulary_category_fk
    FOREIGN KEY (org_id, category_id) REFERENCES org.movable_categories (org_id, id);
CREATE INDEX equipment_vocabulary_category_idx ON org.equipment_vocabulary (org_id, category_id);

-- 3. 觸發器 ---------------------------------------------------------------------
-- 3.1 類別的性質建立後不得修改。改了會讓既有的數量統計前後不一致（規格 #461）。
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
CREATE TRIGGER movable_categories_guard_update BEFORE UPDATE ON org.movable_categories
  FOR EACH ROW EXECUTE FUNCTION org.movable_categories_guard_update();

-- 3.2 種類所屬的類別建立後不得修改。類別決定性質，性質決定動產的數量欄位與計入數量（#461 定案 D7）。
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
CREATE TRIGGER equipment_vocabulary_guard_update BEFORE UPDATE ON org.equipment_vocabulary
  FOR EACH ROW EXECUTE FUNCTION org.equipment_vocabulary_guard_update();

-- 3.3 類別與種類都不得永久刪除，只能停用。刪除與清空由觸發器擋下。
CREATE FUNCTION org.movable_catalog_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產的類別與種類不得刪除或清空，只能停用';
END
$$;
CREATE TRIGGER movable_categories_no_delete BEFORE DELETE ON org.movable_categories
  FOR EACH ROW EXECUTE FUNCTION org.movable_catalog_forbid_delete();
CREATE TRIGGER movable_categories_no_truncate BEFORE TRUNCATE ON org.movable_categories
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_catalog_forbid_delete();
CREATE TRIGGER equipment_vocabulary_no_delete BEFORE DELETE ON org.equipment_vocabulary
  FOR EACH ROW EXECUTE FUNCTION org.movable_catalog_forbid_delete();
CREATE TRIGGER equipment_vocabulary_no_truncate BEFORE TRUNCATE ON org.equipment_vocabulary
  FOR EACH STATEMENT EXECUTE FUNCTION org.movable_catalog_forbid_delete();

-- 4. 權限與 RLS -----------------------------------------------------------------
-- 與 0111 相同：保留 DELETE 權限（別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movable_categories FROM PUBLIC;
REVOKE TRUNCATE ON org.movable_categories FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.movable_categories TO app_rw;
REVOKE TRUNCATE ON org.equipment_vocabulary FROM app_rw;

ALTER TABLE org.movable_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movable_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.movable_categories
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
