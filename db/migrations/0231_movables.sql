-- #509：動產（規格 #461）。
-- 動產存在組織資料區，每筆屬於登記它的組織。種類沿用設備詞彙庫（org.equipment_vocabulary），類別由種類決定，不存在動產上。
-- 位置（租賃單位）、持有、照片由後續的票加上（#510、#511、#513）。這張票只做主表、守門與修改規則。
--
-- 開發階段不保留舊資料：這支 migration 只新增表與函式，不搬移、不回填。

-- 1. org.movables ---------------------------------------------------------------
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
CREATE INDEX movables_kind_idx ON org.movables (org_id, kind_id);
CREATE INDEX movables_status_idx ON org.movables (org_id, status);

-- 2. 觸發器 ---------------------------------------------------------------------
-- 2.1 寫入守門。新增與修改共用一支函式。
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
CREATE TRIGGER movables_guard BEFORE INSERT OR UPDATE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_guard();

-- 2.2 動產不得永久刪除，只能標成不再使用（原因選登錄錯誤）。刪除與清空由觸發器擋下。
CREATE FUNCTION org.movables_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '動產不得刪除或清空，登錯的請標成不再使用，原因選登錄錯誤';
END
$$;
CREATE TRIGGER movables_no_delete BEFORE DELETE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_forbid_delete();
CREATE TRIGGER movables_no_truncate BEFORE TRUNCATE ON org.movables
  FOR EACH STATEMENT EXECUTE FUNCTION org.movables_forbid_delete();

-- 3. 權限與 RLS -----------------------------------------------------------------
-- 與 0230 相同：保留 DELETE 權限（別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下），收回 TRUNCATE。
REVOKE ALL ON org.movables FROM PUBLIC;
REVOKE TRUNCATE ON org.movables FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.movables TO app_rw;

ALTER TABLE org.movables ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.movables FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.movables
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));
