-- MIL-222：物件成立之前，擋下分租單位、設備與照片（資料段，spec MIL-220，ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。使用者 2026-11-11 的定案：審核過了才往下建立分租單位或案件。
-- 這份 migration 只依賴 0088 與 0090 的物件（registry.anchor_established、registry.submittable_unit_ids）。
-- 不依賴 0092。檔名排在 0092 之前，但 0092 先併入 dev，runner 對已執行的檔案只比對 SHA-256，補號不影響。
--
-- 判定只有一個：一個組織能在一個物件上往下建，條件是物件已成立，而且這個組織自己的所有權節點是已核對。
--   TypeScript 側是 src/lib/properties/stage.ts 的 propertyStage 等於 property。
--   資料庫側是下面的內部函式 registry.org_established_on。兩邊不各寫一套。
--
-- 這份 migration 做五件事：
--   1. 新增內部函式 registry.org_established_on：判定的唯一來源。
--   2. 重建 registry.submittable_unit_ids：改用內部函式，結果與 0090 完全相同。
--   3. 重建 registry.create_sublet_unit：在鎖住錨點之前，先確認呼叫者的物件已成立而且節點已核對。
--   4. 新增內部函式 registry.org_ownership_changed_on：這個組織對物件是不是所有權已變更。
--   5. 新增觸發器 properties_build_guard：直接寫 org.properties 時，設備與分租單位同樣被擋，所有權已變更的一方唯讀。
--
-- 被擋的寫入路徑（全部）：
--   新增分租單位    registry.create_sublet_unit（第 3 項），以及 INSERT org.properties 指向分租單位（第 5 項）。
--   改分租單位      UPDATE org.properties 的 name、address、type、size、default_rent、note，當列指向分租單位，或 rental_unit_id 改成分租單位（第 5 項）。
--   新增與修改設備  INSERT 帶非空的 equipment，或 UPDATE 改 equipment（第 5 項）。設備是 org.properties 的欄位。
--   照片            專案目前沒有物件照片的資料表與寫入路徑。結構守門在 src/lib/pg/property-build-gate.test.ts：
--                   任何新的表只要參照 org.properties，就必須登記到那份測試的清單，並寫明有沒有閘。
-- 不被擋的路徑：修改申請的內容與建號、上傳謄本、收回申請、封存（UPDATE archived_at）、刪除（收回申請的物件列）。
--   這些都不碰設備與分租單位。整戶單位（後綴 0000）的名稱、地址等欄位在登錄申請階段維持可改。
--   所有權已變更的一方例外：它對這個物件唯讀，整戶單位的這些欄位也不能改（第 4、5 項）。封存仍然能做。

-- 1. 內部函式：這個組織能不能在這個物件上往下建 ------------------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合兩項：
--   a. 物件已成立：沿合併鏈走到存續的錨點，成立時間有值（registry.anchor_established）。
--   b. p_org 自己在 p_anchor_id 的所有權節點是已核對（verified）。
--   物件還沒成立、自己的節點還在核對、核對沒通過、被個案擋住、節點已失效、別人成立的物件，都回 false，而且看不出是哪一種。
-- 為什麼：判定用「自己的節點」，不用「物件在平台上已成立」，否則屋主 B 能拿別人成立的物件通過閘（ADR-0028 決議 1）。
--   封存是單一物件列的狀態，不在這裡。submittable_unit_ids 在函式外多一個封存條件。
-- p_org 必須是呼叫者自己的組織。org.ownership_nodes 的 RLS 只讓 app.org_id 看到自己的列，傳別的組織得到 false。
CREATE FUNCTION registry.org_established_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND EXISTS (
       SELECT 1 FROM org.ownership_nodes n
        WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'verified')
$$;
REVOKE ALL ON FUNCTION registry.org_established_on(text, text) FROM PUBLIC;

-- 2. 能送出申請的租賃單位（重建，只換判定的來源）-----------------------------------------------
-- 與 0090 逐行相同，差異只有一處：原本的「anchor_established 加 EXISTS 節點已核對」兩個條件，改成呼叫
-- registry.org_established_on(v_org, ru.anchor_id)。簽名、回傳、授權、營運者被拒（42501）都不變。
-- 兩者在所有資料上等價（見 src/lib/pg/property-build-gate.test.ts）。
CREATE OR REPLACE FUNCTION registry.submittable_unit_ids(p_unit_ids text[])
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

-- 3. 新增分租單位（重建，只加閘）-------------------------------------------------------------
-- 與 0032 逐行相同，差異只有一處：找到來源單位、檢查完錨點狀態（已合併或停用）之後，多一道閘。
-- 誰能呼叫：app_rw，在組織脈絡內，與 0032 相同。
-- 檢查順序：來源單位不是呼叫者組織的或不存在，先回 P0002（租賃單位不存在），與 0032 相同。錨點已合併或停用回 55000，
--   這兩種都只看呼叫者自己的單位，不洩漏別人的資料。通過之後才檢查閘：
--   物件還沒成立，或呼叫者自己的所有權節點不是已核對（含核對中、未通過、被個案擋住、已失效），丟 PE001。
--   別人的單位與不存在的單位得到相同的 P0002，所以閘不能用來探測別人的物件。
-- PE001 是這份 migration 定義的 SQLSTATE，只用在「物件尚未成立」。TypeScript 側對應 PropertyNotEstablishedError。
-- 被擋時什麼都沒寫：閘在鎖錨點之後、驗房號、取號與新增單位之前。
CREATE OR REPLACE FUNCTION registry.create_sublet_unit(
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
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.create_sublet_unit 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.status, u.status INTO v_anchor, v_anchor_status, v_unit_status
    FROM registry.rental_units u
    JOIN registry.anchors a ON a.id = u.anchor_id
   WHERE u.id = p_source_unit_id
     AND EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
     FOR UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION '租賃單位不存在' USING ERRCODE = 'P0002';
  END IF;
  IF v_anchor_status NOT IN ('pending_verification', 'keyed') OR v_unit_status <> 'active' THEN
    RAISE EXCEPTION '產權已合併或停用，不能新增分租單位' USING ERRCODE = '55000';
  END IF;
  IF NOT registry.org_established_on(v_org, v_anchor) THEN
    RAISE EXCEPTION '物件尚未成立，不能新增分租單位' USING ERRCODE = 'PE001';
  END IF;

  IF v_label = '' OR char_length(v_label) > 40 THEN
    RAISE EXCEPTION '房號必須是 1 到 40 個字' USING ERRCODE = '22023';
  END IF;
  IF v_floor IS NOT NULL AND char_length(v_floor) > 20 THEN
    RAISE EXCEPTION '樓層不得超過 20 個字' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(max(u.suffix::integer), 0) + 1 INTO v_next
    FROM registry.rental_units u
   WHERE u.anchor_id = v_anchor;
  IF v_next > 9999 THEN
    RAISE EXCEPTION '這個產權的單位後綴已用完' USING ERRCODE = '54000';
  END IF;

  INSERT INTO registry.rental_units (id, anchor_id, suffix, label, floor, unit_type, status)
  VALUES (p_new_unit_id, v_anchor, lpad(v_next::text, 4, '0'), v_label, v_floor, 'sublet', 'active');

  RETURN QUERY SELECT v_anchor, p_new_unit_id, lpad(v_next::text, 4, '0');
END
$$;
REVOKE ALL ON FUNCTION registry.create_sublet_unit(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_sublet_unit(text, text, text, text) TO app_rw;

-- 4. 內部函式：這個組織對這個物件是不是「所有權已變更」---------------------------------------
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 回什麼：true 需要同時符合三項：物件已成立、p_org 在這個錨點有已失效（lapsed）的節點、而且沒有未失效的節點。
--   與 TypeScript 的 propertyStage 等於 ownership_changed 逐項相同。
--   已成立但自己的節點還在核對（例如被個案擋住的後來一方）是登錄申請，不是所有權已變更，所以回 false。
--   重新送件之後有了新的節點，也回 false。
-- 為什麼：所有權已變更的一方對物件唯讀（MIL-222 決定 5），而登錄申請的內容維持能修改。兩者要分得開。
CREATE FUNCTION registry.org_ownership_changed_on(p_org text, p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.anchor_established(p_anchor_id)
     AND EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status = 'lapsed')
     AND NOT EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.org_id = p_org AND n.status <> 'lapsed')
$$;
REVOKE ALL ON FUNCTION registry.org_ownership_changed_on(text, text) FROM PUBLIC;

-- 5. 觸發器：直接寫 org.properties 時，設備與分租單位同樣被擋，所有權已變更的一方唯讀 -------------------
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
--   （0032 的持有計數）只維護 holder_count，不擋改單位。所以 app_rw 能直接改。正式流程（修正建號、合併）不改這個欄位，
--   合併改的是 registry 的單位與錨點，不是物件列。為了讓直接改欄位也過閘，這裡檢查它。
-- 為什麼：設備是 org.properties 的欄位，分租單位的物件列也是這張表。API 之外有人用 app_rw 直接寫，閘照樣成立。
--   已經存在的資料不受影響，只有新的寫入被擋：既有的登錄申請若帶設備，那份設備維持原樣，只是不能再改。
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

  IF v_gated AND NOT registry.org_established_on(NEW.org_id, v_anchor) THEN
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
