-- 登錄是申請，核對通過物件才成立（MIL-221 資料段第一部分，spec MIL-220，ADR-0031）。
-- 由 runner 以 app_owner 執行。編號固定 0088：0089 是既有資料的轉換，0090 給別的票。
--
-- 背景：使用者 2026-11-11 的定案。登錄只是一份「登錄申請」，不佔建號。平台核對通過，物件才成立、才持有建號。
-- 例子：陳先生先填了王先生的建號但沒交謄本。王先生之後登錄同一個建號並交謄本，核對通過，物件成立在王先生名下。
-- 陳先生擋不住他，兩人看到的畫面也沒有任何差別。
--
-- 安全重點（ADR-0028 決議 1 不變：任何呼叫者都不得從回應分辨別的組織是否登錄過同一個建號）：
--   1. 登錄、修改建號、上傳謄本、收回的回應，只取決於呼叫者自己組織的資料。這些函式沒有任何跨組織的讀取。
--      未成立的錨點把主張的建號存在自己的欄位，不同組織的申請能有相同的建號，所以登錄當下沒有可比對的對象。
--   2. 誰能讓物件成立：只有 decide_ownership_check（營運者判定通過且沒有衝突）。
--      decide_ownership_conflict 的兩種成立決定讓後來的一方併入先前已成立的物件，不另建已成立的錨點。
--      資料庫再加一道觸發器：established_at 由空變有值時，必須是平台營運者的脈絡。
--   3. 已成立的物件不得刪除，只能封存。資料庫用觸發器擋，TypeScript 的 removeProperty 也不送出刪除。
--
-- 這份檔的內容：
--   1. registry.anchors.established_at 與唯一索引（只套用已成立的物件）。
--   2. 內部函式：anchor_established（沿合併鏈判斷是否已成立）。
--   3. 觸發器：成立時間的守門、已成立的物件不得刪除。
--   4. 補建號函式 assign_anchor_key（簽名去掉 p_alert_id，移除跨組織的讀取、每日上限與撞號的寫入）。
--   5. 送出謄本函式 submit_ownership_transcript（改讀錨點自己的鍵）。
--   6. 讀取函式 get_anchors_for_units（多一欄 established）與 get_unit_details（去掉宣稱鍵的分支）。
--   7. 判定函式 decide_ownership_check（通過且沒有衝突時物件成立）。
--   8. 衝突個案多一個決定值 later_withdrawn，decide_ownership_conflict（後來的成立改成併入先前的物件）。
--   9. 收回申請函式 withdraw_registration。
--  10. 刪除不再使用的東西：effective_anchor_key、raise_collision_limit_alert、platform_settings、平台鏈的撞號寫入口。
--
-- 這份檔建立與換掉的函式，例外訊息與註解一律稱「物件」。

-- 1. 欄位與唯一索引 -----------------------------------------------------------------
-- established_at 空值是登錄申請，有值是已成立的物件。status 的意義不變（不重新定義 keyed）。
-- 未成立的錨點把主張的建號存在自己的五欄，能與別人的相同。已成立的物件才持有建號：唯一索引只套用已成立的列。
ALTER TABLE registry.anchors ADD COLUMN established_at timestamptz;
ALTER TABLE registry.anchors ADD CONSTRAINT anchors_established_has_key
  CHECK (established_at IS NULL OR city_code IS NOT NULL);

DROP INDEX registry.anchors_key_unique;
CREATE UNIQUE INDEX anchors_key_unique
  ON registry.anchors (city_code, town_code, section_code, building_no, sub_no)
  WHERE established_at IS NOT NULL AND status IN ('pending_verification', 'keyed');
-- 申請的鍵可以重複，所以另有一個一般索引：補建號函式找「自己組織已有這個鍵的物件」時用
CREATE INDEX anchors_by_key ON registry.anchors (city_code, town_code, section_code, building_no, sub_no)
  WHERE city_code IS NOT NULL;

-- 審核項目結案的原因多兩種：申請被收回（withdrawn）、既有資料轉換時關閉（converted，0089 使用）
ALTER TABLE registry.review_items DROP CONSTRAINT review_items_resolution_check;
ALTER TABLE registry.review_items ADD CONSTRAINT review_items_resolution_check CHECK (resolution IN
  ('match', 'mismatch', 'not_found', 'revoked', 'claim_to_claimant', 'claim_keep_registrant', 'superseded',
   'withdrawn', 'converted'));

-- 2. 內部函式：是否已成立 -------------------------------------------------------------
-- 沿 merged_into_id 走到存續的錨點，回傳存續錨點有沒有成立時間。後來的一方併入先前的物件之後，
-- 它的錨點自己沒有成立時間，由存續的錨點代表。
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表。
CREATE FUNCTION registry.anchor_established(p_anchor_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, merged_into_id, established_at, depth) AS (
    SELECT a.id, a.merged_into_id, a.established_at, 0 FROM registry.anchors a WHERE a.id = p_anchor_id
    UNION ALL
    SELECT n.id, n.merged_into_id, n.established_at, c.depth + 1
      FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  )
  SELECT coalesce((SELECT ch.established_at IS NOT NULL FROM chain ch ORDER BY ch.depth DESC LIMIT 1), false)
$$;
REVOKE ALL ON FUNCTION registry.anchor_established(text) FROM PUBLIC;

-- 3. 觸發器 ---------------------------------------------------------------------------
-- 3.1 成立時間的守門。誰能讓物件成立：只有平台營運者的脈絡（decide_ownership_check 已檢查一次，這裡是第二道）。
--   新增的列不得有成立時間。成立時間一旦有值，不得清空或修改。已成立的物件的鍵不得改，除非是平台營運者
--   （修正建號經審核台核准時，由營運者的函式改，MIL-219）。
--   既有資料的轉換（0089）由 migration 暫停這個觸發器。
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.guard_anchor_established() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.established_at IS NOT NULL THEN
      RAISE EXCEPTION '新增的物件不得有成立時間' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.established_at IS NULL AND NEW.established_at IS NOT NULL THEN
    PERFORM registry.assert_platform_operator();
  ELSIF OLD.established_at IS NOT NULL AND NEW.established_at IS DISTINCT FROM OLD.established_at THEN
    RAISE EXCEPTION '已成立的物件不得修改成立時間' USING ERRCODE = '55000';
  END IF;

  IF OLD.established_at IS NOT NULL AND NEW.established_at IS NOT NULL
     AND (NEW.city_code IS DISTINCT FROM OLD.city_code OR NEW.town_code IS DISTINCT FROM OLD.town_code
          OR NEW.section_code IS DISTINCT FROM OLD.section_code OR NEW.building_no IS DISTINCT FROM OLD.building_no
          OR NEW.sub_no IS DISTINCT FROM OLD.sub_no) THEN
    PERFORM registry.assert_platform_operator();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_anchor_established() FROM PUBLIC;
CREATE TRIGGER anchors_established_guard BEFORE INSERT OR UPDATE ON registry.anchors
  FOR EACH ROW EXECUTE FUNCTION registry.guard_anchor_established();

-- 3.2 已成立的物件不得刪除，只能封存。物件列的所屬錨點（沿合併鏈）已成立時，DELETE 失敗。
-- 收回申請（withdraw_registration）只刪未成立的申請，不受影響。
-- 誰能呼叫：只有觸發器。定義者函式：app_rw 沒有 registry 的權限，要經它才讀得到錨點。
CREATE FUNCTION registry.guard_established_property_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_anchor text;
BEGIN
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = OLD.rental_unit_id;
  IF v_anchor IS NOT NULL AND registry.anchor_established(v_anchor) THEN
    RAISE EXCEPTION '已成立的物件不得刪除，只能封存' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_established_property_delete() FROM PUBLIC;
CREATE TRIGGER properties_established_no_delete BEFORE DELETE ON org.properties
  FOR EACH ROW EXECUTE FUNCTION registry.guard_established_property_delete();

-- 4. 補建號 -----------------------------------------------------------------------------
-- 簽名去掉 p_alert_id（不再有每日上限警示），所以先刪掉 8 個參數的舊函式。
-- 誰能呼叫：app_rw，且必須在組織脈絡內。呼叫者組織必須有物件指向 p_anchor_id 的單位。
--   別的組織的物件與不存在的物件，錯誤完全相同（P0002）。
-- 狀態：待驗證與已建號的物件都能呼叫。已合併或停用的物件、有待核對節點（文件正在核對）的物件回 55000。
-- 回傳一列 (outcome, item_id, property_id)：
--   keyed        鍵存進呼叫者自己的錨點（登錄申請）。item_id、property_id 都是 NULL。
--   own_existing 自己組織已有鍵相同的物件。property_id 是自己的物件，什麼都不寫。
--   rekey_queued 物件已成立：不改鍵，排一張 anchor_rekey 項目。想改成的鍵與目前的鍵相同時不排項目，回傳相同。
-- 不再有 collision_queued：這個函式不讀別的組織的任何東西，所以沒有「撞到別人」的分支。
-- 回傳值只有呼叫者自己的 ID。
-- 並行：同一個組織對同一個鍵的登錄用組織層級的鎖排隊（原本靠全域唯一索引排隊，索引放寬後要自己排）。
--   後到的看得到先到的列，回 own_existing。
DROP FUNCTION registry.assign_anchor_key(text, text, text, text, text, text, text, text);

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
  v_established timestamptz;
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
  SELECT a.status, a.established_at INTO v_status, v_established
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
  IF v_status NOT IN ('pending_verification', 'keyed') THEN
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
  IF v_established IS NOT NULL OR EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status = 'verified') THEN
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

-- 5. 送出謄本（改寫 0079）-----------------------------------------------------------------
-- 簽名、授權與回傳形狀不變。唯一的改動：送件當下的鍵直接讀錨點自己的五欄，不再呼叫 effective_anchor_key
-- （未成立的錨點把主張的鍵存在自己的欄位，沒有宣稱鍵的分支）。
-- 誰能呼叫與回傳值同 0079：回傳值只有呼叫者自己組織的 ID 與狀態。
CREATE OR REPLACE FUNCTION registry.submit_ownership_transcript(
  p_anchor_id     text,
  p_node_id       text,
  p_submission_id text,
  p_item_id       text,
  p_claimed_owner text,
  p_acquired_at   timestamptz,
  p_has_trust     boolean,
  p_trust_owner   text,
  p_trust_parties text,
  p_trust_status  text,
  p_trust_clause  text,
  p_object_key    text,
  p_sha256        text,
  p_byte_size     bigint,
  p_content_type  text,
  p_file_name     text
)
RETURNS TABLE (outcome text, node_id text, submission_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_party   text := nullif(current_setting('app.party_id', true), '');
  v_astatus text;
  v_key     record;
  v_node    org.ownership_nodes;
  v_seq     integer;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.submit_ownership_transcript 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_node_id IS NULL OR p_submission_id IS NULL OR p_item_id IS NULL THEN
    RAISE EXCEPTION '節點、送件與審核單號必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  -- 鎖住物件，同時確認呼叫者組織有物件指向它（org.properties 的 RLS 在這裡仍然生效）。同一個物件的送件在這裡排隊
  SELECT a.status INTO v_astatus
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
  IF v_astatus NOT IN ('pending_verification', 'keyed') THEN
    RAISE EXCEPTION '物件目前不能送出謄本' USING ERRCODE = '55000';
  END IF;

  SELECT a.city_code, a.town_code, a.section_code, a.building_no, a.sub_no INTO v_key
    FROM registry.anchors a WHERE a.id = p_anchor_id;
  IF v_key.building_no IS NULL THEN
    RAISE EXCEPTION '物件還沒有建號，請先填建號' USING ERRCODE = '22023';
  END IF;
  IF btrim(coalesce(p_claimed_owner, '')) = '' OR p_acquired_at IS NULL OR p_acquired_at > now() THEN
    RAISE EXCEPTION '所有權人不得為空，取得時間不得晚於現在' USING ERRCODE = '22023';
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.anchor_id = p_anchor_id AND n.status <> 'lapsed' FOR UPDATE;
  IF FOUND THEN
    IF v_node.status = 'pending_verification' THEN
      RETURN QUERY SELECT 'already_pending'::text, v_node.id, NULL::text, v_node.status;
      RETURN;
    ELSIF v_node.status = 'verified' THEN
      RETURN QUERY SELECT 'already_verified'::text, v_node.id, NULL::text, v_node.status;
      RETURN;
    END IF;
  ELSE
    INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES (p_node_id, v_org, p_anchor_id);
    v_node.id := p_node_id;
  END IF;

  SELECT coalesce(max(s.seq), 0) + 1 INTO v_seq FROM org.ownership_submissions s WHERE s.node_id = v_node.id;
  INSERT INTO org.ownership_submissions (
    id, org_id, node_id, seq, claimed_owner_name, acquired_at,
    city_code, town_code, section_code, building_no, sub_no,
    has_trust, trust_registered_owner, trust_related_parties, trust_registration_status, trust_lease_clause,
    object_key, sha256, byte_size, content_type, file_name, uploaded_by
  ) VALUES (
    p_submission_id, v_org, v_node.id, v_seq, btrim(p_claimed_owner), p_acquired_at,
    v_key.city_code, v_key.town_code, v_key.section_code, v_key.building_no, v_key.sub_no,
    coalesce(p_has_trust, false),
    CASE WHEN p_has_trust THEN btrim(p_trust_owner) END, CASE WHEN p_has_trust THEN btrim(p_trust_parties) END,
    CASE WHEN p_has_trust THEN btrim(p_trust_status) END, CASE WHEN p_has_trust THEN btrim(p_trust_clause) END,
    p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, v_party);

  -- 補件：驗證失敗的節點回到待驗證，上一次的結果清掉
  UPDATE org.ownership_nodes n
     SET status = 'pending_verification', current_submission_id = p_submission_id,
         key_match = NULL, holder_match = NULL, holder_masked = NULL, checked_at = NULL,
         updated_at = now(), status_changed_at = CASE WHEN n.status <> 'pending_verification' THEN now() ELSE n.status_changed_at END
   WHERE n.id = v_node.id;

  -- 同一個節點先前待處理的項目被這一張取代（正常情況不存在，因為補件前節點已判定）
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolution = 'superseded'
   WHERE r.type = 'leasing_authority' AND r.subject_id = v_node.id AND r.status = 'open';
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (
    p_item_id, 'leasing_authority', 'ownership_node', v_node.id,
    jsonb_build_object(
      'claimant_org_id', v_org,
      'submission_id', p_submission_id,
      'claimed_key', jsonb_build_object(
        'city_code', v_key.city_code, 'town_code', v_key.town_code, 'section_code', v_key.section_code,
        'building_no', v_key.building_no, 'sub_no', v_key.sub_no)));

  RETURN QUERY SELECT 'submitted'::text, v_node.id, p_submission_id, 'pending_verification'::text;
END
$$;

-- 6. 讀取函式 ------------------------------------------------------------------------------
-- get_anchors_for_units：沒有宣稱鍵的分支了（錨點自己存主張的鍵）。多一欄 established：存續錨點是否已成立。
-- 回傳形狀多一欄，所以先刪再建。anchor_id 維持單位自己的錨點，其餘欄位的來源與 0085 相同（沿合併鏈取存續錨點）。
-- 誰能呼叫與隔離方式不變：app_rw，只回呼叫者組織有物件指向的單位。established 只描述呼叫者自己的物件。
DROP FUNCTION registry.get_anchors_for_units(text[]);

CREATE FUNCTION registry.get_anchors_for_units(p_unit_ids text[])
RETURNS TABLE (
  unit_id          text,
  anchor_id        text,
  status           text,
  city_code        text,
  town_code        text,
  section_code     text,
  building_no      text,
  sub_no           text,
  city_name        text,
  town_name        text,
  section_name     text,
  section_sub_name text,
  latitude         double precision,
  longitude        double precision,
  established      boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE own AS (
    SELECT u.id AS unit_id, a.id AS anchor_id, a.merged_into_id
      FROM registry.rental_units u
      JOIN registry.anchors a ON a.id = u.anchor_id
     WHERE u.id = ANY (p_unit_ids)
       AND EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
  ),
  chain (unit_id, id, merged_into_id, depth) AS (
    SELECT o.unit_id, o.anchor_id, o.merged_into_id, 0 FROM own o
    UNION ALL
    SELECT c.unit_id, n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  survivor AS (
    SELECT DISTINCT ON (unit_id) unit_id, id FROM chain ORDER BY unit_id, depth DESC
  )
  SELECT o.unit_id, o.anchor_id, sa.status, sa.city_code, sa.town_code, sa.section_code, sa.building_no, sa.sub_no,
         ar.city_name, ar.town_name, se.name, se.sub_name, sa.latitude, sa.longitude, (sa.established_at IS NOT NULL)
    FROM own o
    JOIN survivor sv ON sv.unit_id = o.unit_id
    JOIN registry.anchors sa ON sa.id = sv.id
    LEFT JOIN registry.areas ar ON ar.city_code = sa.city_code AND ar.town_code = sa.town_code
    LEFT JOIN registry.sections se
           ON se.city_code = sa.city_code AND se.town_code = sa.town_code AND se.code = sa.section_code
$$;

REVOKE ALL ON FUNCTION registry.get_anchors_for_units(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_anchors_for_units(text[]) TO app_rw;

-- get_unit_details：顯示編碼要用的縣市與鄉鎮市區編碼，直接取存續錨點的欄位。欄位與 0076 相同。
CREATE OR REPLACE FUNCTION registry.get_unit_details(p_unit_ids text[])
RETURNS TABLE (
  unit_id           text,
  suffix            text,
  label             text,
  floor             text,
  unit_type         text,
  status            text,
  display_unit_id   text,
  display_city_code text,
  display_town_code text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (origin, id, merged_into_id, depth) AS (
    SELECT u.id, u.id, u.merged_into_id, 0
      FROM registry.rental_units u
     WHERE u.id = ANY (p_unit_ids)
       AND EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
    UNION ALL
    SELECT c.origin, n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.rental_units n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  survivor AS (
    SELECT DISTINCT ON (origin) origin, id FROM chain ORDER BY origin, depth DESC
  )
  SELECT u.id, u.suffix, u.label, u.floor, u.unit_type, u.status, s.id, a.city_code, a.town_code
    FROM survivor s
    JOIN registry.rental_units u  ON u.id = s.origin
    JOIN registry.rental_units su ON su.id = s.id
    JOIN registry.anchors a       ON a.id = su.anchor_id
$$;

-- 7. 判定（改寫 0085）---------------------------------------------------------------------
-- 簽名、授權與回傳形狀不變。多一步：通過且沒有衝突時，物件成立。
--   同一個交易內，把送件當下的鍵（營運者比對過的那一組）寫進錨點、狀態轉 keyed、設 established_at。
--   送件的鍵與錨點目前的鍵相同（核對中不能改鍵），所以寫的是同一組值。
--   錨點已成立時（失效後重新核對）不再改它。
-- 誰能成立物件：只有這個函式與 decide_ownership_conflict 的兩種成立決定，兩者都先檢查平台營運者，
--   而且 registry.guard_anchor_established 在資料庫再檢查一次。
-- 兩份申請同時通過：同一個鍵的建議鎖（ownership_key_lock）讓判定排隊，後到的在鎖之後看到先到的已驗證列，
--   走衝突個案（held），不會寫第二個已成立的錨點。唯一索引只是最後一道保險：撞到時丟固定訊息（55000），
--   不外露索引的錯誤。這在鎖正常運作時不會發生。
-- 通過後的站內通知文字由 TypeScript 的 messages.ts 提供。
CREATE OR REPLACE FUNCTION registry.decide_ownership_check(
  p_item_id     text,
  p_key_match   boolean,
  p_holder_match boolean,
  p_holder_masked text,
  p_reason      text,
  p_decision_id text
)
RETURNS TABLE (outcome text, node_id text, property_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op       text := registry.assert_platform_operator();
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_item     registry.review_items;
  v_node     org.ownership_nodes;
  v_sub      org.ownership_submissions;
  v_earlier  registry.verified_ownership_keys;
  v_conflict boolean := false;
  v_outcome  text;
  v_property text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_check 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR btrim(coalesce(p_holder_masked, '')) = '' OR length(p_holder_masked) > 40
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由' USING ERRCODE = '22023';
  END IF;
  IF NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '登記名義人只填謄本上遮罩後的姓名，不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.payload ->> 'claimant_org_id' <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, v_item.subject_id, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_item.subject_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;
  SELECT s.* INTO v_sub FROM org.ownership_submissions s WHERE s.id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到審核項目的送件' USING ERRCODE = 'P0002';
  END IF;

  -- 已有未決的個案：只能經 decide_ownership_conflict 決定
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
    RETURN;
  END IF;

  IF p_key_match AND p_holder_match THEN
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    -- 條件是「別的組織」：同一個組織不會有兩份鍵相同的申請（補建號函式回自己既有的物件）
    SELECT v.* INTO v_earlier
      FROM registry.verified_ownership_keys v
     WHERE v.org_id <> v_org
       AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
       AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no
     ORDER BY v.verified_at, v.node_id
     LIMIT 1;
    v_conflict := FOUND;
  END IF;

  IF v_conflict THEN
    PERFORM registry.open_ownership_conflict(
      p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier.node_id);
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
    RETURN;
  END IF;

  v_outcome := CASE WHEN p_key_match AND p_holder_match THEN 'verified' ELSE 'failed' END;

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_sub.id, p_key_match, p_holder_match, v_outcome,
          btrim(p_holder_masked), btrim(p_reason), v_op);

  UPDATE org.ownership_nodes n
     SET status = CASE WHEN v_outcome = 'verified' THEN 'verified' ELSE 'failed' END,
         key_match = p_key_match, holder_match = p_holder_match, holder_masked = btrim(p_holder_masked),
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;

  IF v_outcome = 'verified' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);

    -- 物件成立：申請持有建號。MIL-223 在這裡之後接所有權部紀錄與共有顯示
    BEGIN
      UPDATE registry.anchors a
         SET city_code = v_sub.city_code, town_code = v_sub.town_code, section_code = v_sub.section_code,
             building_no = v_sub.building_no, sub_no = v_sub.sub_no,
             status = 'keyed', established_at = now(), updated_at = now()
       WHERE a.id = v_node.anchor_id AND a.established_at IS NULL AND a.status IN ('pending_verification', 'keyed');
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION '這個鍵已有已成立的物件，物件無法成立' USING ERRCODE = '55000';
    END;
  END IF;

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN v_outcome = 'verified' THEN 'match' ELSE 'mismatch' END
   WHERE r.id = p_item_id;

  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;

  RETURN QUERY SELECT v_outcome, v_node.id, v_property, v_outcome;
END
$$;

-- 8. 衝突個案 -----------------------------------------------------------------------------
-- 8.1 決定值多一個 later_withdrawn：後來的一方收回登錄申請，個案隨之結案（withdraw_registration 寫入）。
--   營運者不能選這個值：decide_ownership_conflict 只收原本三種。
ALTER TABLE registry.ownership_conflicts DROP CONSTRAINT ownership_conflicts_decision_check;
ALTER TABLE registry.ownership_conflicts ADD CONSTRAINT ownership_conflicts_decision_check
  CHECK (decision IN ('later_prevails', 'later_rejected', 'coexist', 'later_withdrawn'));

-- 8.2 平台鏈的寫入口多收一個固定動作 ownership.conflict.withdraw。
-- 其餘不變：誰能呼叫只有 app_owner，行為者是營運者或 system，物件是衝突個案。
-- 同一段順便刪除撞號的平台鏈寫入口（0076）：登錄不再比對，沒有呼叫者。動作字串 property.anchor_collision 留在稽核動作清單，
--   因為已寫入的事件刪不掉，鏈驗證要認得它。
SET LOCAL ROLE audit_owner;

CREATE OR REPLACE FUNCTION audit.append_platform_ownership_conflict(p_action text, p_operator text, p_conflict_id text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  IF p_action NOT IN ('ownership.conflict.open', 'ownership.conflict.contact', 'ownership.conflict.decide', 'ownership.conflict.withdraw') THEN
    RAISE EXCEPTION '不支援的平台事件：%', p_action;
  END IF;
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.kind = 'platform';
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法寫入平台鏈';
  END IF;
  PERFORM audit.write_event(
    v_platform, CASE WHEN p_operator IS NULL THEN 'system' ELSE 'operator' END, p_operator,
    p_action, 'ownership_conflict', p_conflict_id, coalesce(p_payload, '{}'::jsonb));
END
$$;

DROP FUNCTION audit.append_platform_anchor_collision(text, text, text);

-- 回到 app_owner（不是 RESET ROLE：runner 用 SET LOCAL ROLE 切成 app_owner，RESET 會回到管理者）
SET LOCAL ROLE app_owner;

-- 8.3 決定（改寫 0085）。簽名、授權、輸入檢查與回傳形狀不變。改了兩件事：
--   1. later_prevails 不再讓後來的一方「換建號」：後來的一方的錨點併入先前已成立的物件（與 coexist 相同的併入），
--      再讓先前一方的節點失效。之後這個鍵上只有一個已成立的物件。「加入為共有人」（coexist）的資料動作不變。
--      自動判定共有與所有權變更留給 MIL-225。
--   2. 不再結案撞號項目：登錄不再建立 anchor_collision 項目。
-- 誰能呼叫：app_rw，在 operator 脈絡內，app.org_id 是「後來的一方」的組織。app.operator_id 必須是平台組織的成員。
-- 兩種成立的決定都不寫 established_at：先前的物件已成立，後來的一方透過存續錨點成為已成立。
CREATE OR REPLACE FUNCTION registry.decide_ownership_conflict(
  p_item_id        text,
  p_decision       text,
  p_reason         text,
  p_basis          text,
  p_decision_id    text,
  p_later_notice   jsonb,
  p_earlier_notice jsonb
) RETURNS TABLE (outcome text, affected_case_count integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op            text := registry.assert_platform_operator();
  v_org           text := nullif(current_setting('app.org_id', true), '');
  v_ticket        text := coalesce(current_setting('app.ticket_id', true), '');
  v_c             registry.ownership_conflicts;
  v_item          registry.review_items;
  v_node          org.ownership_nodes;
  v_earlier       registry.verified_ownership_keys;
  v_others        integer;
  v_key_match     boolean := true;
  v_holder_match  boolean := true;
  v_cases         integer := 0;
  v_property      text;
  v_e_property    text;
  v_survivor      text;
  v_survivor_unit text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_conflict 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('later_prevails', 'later_rejected', 'coexist') OR p_decision_id IS NULL
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '決定需要三種決定之一、決定編號與 500 字以內的理由' USING ERRCODE = '22023';
  END IF;
  IF (p_decision = 'later_rejected') <> (p_basis IS NOT NULL)
     OR (p_basis IS NOT NULL AND p_basis NOT IN ('key_mismatch', 'holder_mismatch', 'both_mismatch')) THEN
    RAISE EXCEPTION '只有後來的不成立需要填不符的項目（key_mismatch、holder_mismatch、both_mismatch）' USING ERRCODE = '22023';
  END IF;
  PERFORM registry.assert_conflict_notice(
    p_later_notice, CASE WHEN p_decision = 'later_rejected' THEN 'property.verification_failed' ELSE 'property.verification_passed' END);
  IF p_decision = 'later_prevails' THEN
    PERFORM registry.assert_conflict_notice(p_earlier_notice, 'property.verification_lapsed');
  ELSIF p_earlier_notice IS NOT NULL THEN
    RAISE EXCEPTION '只有後來的成立需要通知先前的一方' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0;
    RETURN;
  END IF;
  IF v_c.later_org_id <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_c.status <> 'open' THEN
    RETURN QUERY SELECT 'already_decided'::text, 0;
    RETURN;
  END IF;

  PERFORM registry.ownership_key_lock(v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no);
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' AND r.status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '審核項目不在待處理狀態' USING ERRCODE = '55000';
  END IF;
  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_c.later_node_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;

  SELECT v.* INTO v_earlier FROM registry.verified_ownership_keys v WHERE v.node_id = v_c.earlier_node_id;
  IF p_decision = 'coexist' AND NOT FOUND THEN
    RAISE EXCEPTION '先前的一方已不是已驗證，不能並存' USING ERRCODE = '55000';
  END IF;
  IF p_decision = 'later_prevails' THEN
    SELECT count(*) INTO v_others FROM registry.verified_ownership_keys v
     WHERE v.org_id <> v_org
       AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
       AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
    IF v_others > 1 THEN
      RAISE EXCEPTION '這個鍵有多個並存的已驗證節點，尚不支援讓後來的成立' USING ERRCODE = '0A000';
    END IF;
  END IF;

  IF p_decision = 'later_rejected' THEN
    v_key_match := p_basis = 'holder_mismatch';
    v_holder_match := p_basis = 'key_mismatch';
  END IF;

  -- 後來的一方：與一般判定相同的寫法
  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_c.later_submission_id, v_key_match, v_holder_match,
          CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
          v_c.later_holder_masked, btrim(p_reason), v_op);
  UPDATE org.ownership_nodes n
     SET status = CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
         key_match = v_key_match, holder_match = v_holder_match, holder_masked = v_c.later_holder_masked,
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN p_decision = 'later_rejected' THEN 'mismatch' ELSE 'match' END
   WHERE r.id = p_item_id;
  PERFORM audit.append('rental_right.judge', 'ownership_node', v_node.id,
    jsonb_build_object('outcome', CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
                       'key_match', v_key_match, 'holder_match', v_holder_match));
  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_later_notice ->> 'id', v_org, p_later_notice ->> 'kind', p_later_notice ->> 'title', p_later_notice ->> 'body',
          CASE WHEN v_property IS NULL THEN NULL ELSE '/properties/' || v_property END);

  -- 先前的一方失效。暫時進入它的組織，補一筆 operator.access（工單號只含它自己的節點 ID，不含這一邊的任何 ID）
  IF p_decision = 'later_prevails' AND v_earlier.node_id IS NOT NULL THEN
    PERFORM set_config('app.org_id', v_earlier.org_id, true);
    PERFORM set_config('app.ticket_id', 'desk:lapse:' || v_earlier.node_id, true);
    PERFORM audit.record_operator_access();

    SELECT count(*)::integer INTO v_cases
      FROM org.cases cs
     WHERE cs.rental_unit_id IN (SELECT u.id FROM registry.rental_units u WHERE u.anchor_id = v_earlier.anchor_id)
       AND cs.state NOT IN ('closed', 'aborted', 'terminated', 'expired');
    PERFORM registry.lapse_ownership_node(v_earlier.node_id);
    PERFORM audit.append('rental_right.revoke', 'ownership_node', v_earlier.node_id, jsonb_build_object('outcome', 'lapsed'));
    SELECT p.id INTO v_e_property
      FROM registry.rental_units u
      JOIN org.properties p ON p.rental_unit_id = u.id
     WHERE u.anchor_id = v_earlier.anchor_id
     ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
     LIMIT 1;
    INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
    VALUES (p_earlier_notice ->> 'id', v_earlier.org_id, p_earlier_notice ->> 'kind', p_earlier_notice ->> 'title', p_earlier_notice ->> 'body',
            CASE WHEN v_e_property IS NULL THEN NULL ELSE '/properties/' || v_e_property END);

    PERFORM set_config('app.org_id', v_org, true);
    PERFORM set_config('app.ticket_id', v_ticket, true);
  END IF;

  -- 個案轉已決定。必須在寫 verified_ownership_keys 的並存標記之前：觸發器要看到「並存」的決定。已決定的個案不再改
  UPDATE registry.ownership_conflicts c
     SET status = 'decided', decision = p_decision, decision_basis = p_basis, decision_reason = btrim(p_reason),
         affected_case_count = v_cases, decided_by = v_op, decided_at = now()
   WHERE c.id = v_c.id;

  IF p_decision = 'later_prevails' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no);

  ELSIF p_decision = 'coexist' THEN
    -- 這個鍵上還沒有標記的列（第一次並存時只有先前的一方）標成這次的決定；已在並存群組內的列保持原標記
    UPDATE registry.verified_ownership_keys v SET coexist_conflict_id = v_c.id
     WHERE v.coexist_conflict_id IS NULL
       AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
       AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_conflict_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no, v_c.id);
  END IF;

  -- 後來的錨點併入先前的錨點存續的那一個（先前的錨點本身已被合併時，沿鏈走到最後）。被合併的 ID 持續有效。
  -- 兩種成立的決定都這樣做：後來的一方不另建已成立的錨點，這個鍵上只有一個已成立的物件。
  IF p_decision IN ('later_prevails', 'coexist') THEN
    WITH RECURSIVE chain (id, merged_into_id, depth) AS (
      SELECT a.id, a.merged_into_id, 0 FROM registry.anchors a WHERE a.id = v_c.earlier_anchor_id
      UNION ALL
      SELECT n.id, n.merged_into_id, c.depth + 1 FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id WHERE c.depth < 10
    )
    SELECT ch.id INTO v_survivor FROM chain ch ORDER BY ch.depth DESC LIMIT 1;
    IF v_survivor <> v_node.anchor_id
       AND (SELECT a.merged_into_id FROM registry.anchors a WHERE a.id = v_node.anchor_id) IS NULL THEN
      SELECT u.id INTO v_survivor_unit FROM registry.rental_units u WHERE u.anchor_id = v_survivor AND u.unit_type = 'whole';
      UPDATE registry.anchors a SET status = 'merged', merged_into_id = v_survivor, updated_at = now() WHERE a.id = v_node.anchor_id;
      IF v_survivor_unit IS NOT NULL THEN
        UPDATE registry.rental_units u
           SET status = 'merged', merged_into_id = v_survivor_unit, updated_at = now()
         WHERE u.anchor_id = v_node.anchor_id AND u.unit_type = 'whole' AND u.merged_into_id IS NULL;
      END IF;
    END IF;
  END IF;

  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.decide', v_op, v_c.id,
    jsonb_build_object('item_id', p_item_id, 'decision', p_decision, 'later_org_id', v_org, 'earlier_org_id', v_c.earlier_org_id,
                       'affected_case_count', v_cases));
  RETURN QUERY SELECT p_decision, v_cases;
END
$$;

-- 9. 收回登錄申請 ------------------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡不能呼叫（42501）。
--   只有申請所屬的組織能收回：別的組織的物件與不存在的物件，回應完全相同（not_found）。
-- 輸入：p_property_id 是申請的物件 ID（整戶或分租單位都可以，一併收回同一份申請的所有物件列）。
-- 回傳一列 (outcome)：
--   withdrawn  已收回。
--   not_found  找不到物件（含別的組織的）。
--   established 物件已成立（含併入已成立物件的申請）。不能收回，只能封存。這是呼叫者自己的資料，可以回固定的 409。
--   in_use     申請已被案件、合約、委託管理申請或住宅包租申請引用（MIL-206 的 mandate_request_units 與 confirmed_unit_id）。
--              已被收回或不接受的申請不算引用。
-- 做什麼（同一個交易）：
--   1. 待核對與驗證失敗的節點轉已失效（lapse_ownership_node），開啟中的 leasing_authority 項目結案（resolution = withdrawn）。
--   2. 申請是某個開啟中個案的後來一方時，個案以 later_withdrawn 結案，平台鏈寫 ownership.conflict.withdraw
--      （payload 只放後來一方的組織 ID）。先前的一方不收到任何通知，什麼都看不到。
--   3. 刪除呼叫者組織在這份申請上的物件列。租賃單位由既有觸發器轉 retired。
--   4. 錨點沒有別的持有者時轉 retired（鍵留在列上，唯一索引不含 retired）。
-- 回傳值與稽核事件不因別人的申請或物件而不同：個案存在與否只影響營運者看得到的紀錄。
-- 鎖的順序：呼叫者先在自己組織的鏈寫收回事件（TypeScript 側），再進這個函式寫平台鏈。
CREATE FUNCTION registry.withdraw_registration(p_property_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org         text := nullif(current_setting('app.org_id', true), '');
  v_party       text := nullif(current_setting('app.party_id', true), '');
  v_anchor      text;
  v_astatus     text;
  v_prop_ids    text[];
  v_node        record;
  v_key         record;
  v_conflict_id text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.withdraw_registration 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;

  -- 鎖住物件列。org.properties 的 RLS 只讓這裡看到呼叫者組織的列
  SELECT u.anchor_id INTO v_anchor
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE p.id = p_property_id
     FOR UPDATE OF p;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;

  SELECT a.status INTO v_astatus FROM registry.anchors a WHERE a.id = v_anchor FOR UPDATE;
  IF registry.anchor_established(v_anchor) OR v_astatus NOT IN ('pending_verification', 'keyed') THEN
    RETURN QUERY SELECT 'established'::text;
    RETURN;
  END IF;

  SELECT array_agg(p.id) INTO v_prop_ids
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE u.anchor_id = v_anchor;

  IF EXISTS (SELECT 1 FROM org.cases c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (SELECT 1 FROM org.contracts c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_request_units m
         JOIN registry.mandate_requests r ON r.id = m.request_id
         JOIN registry.rental_units u ON u.id = m.rental_unit_id
        WHERE u.anchor_id = v_anchor AND r.status NOT IN ('withdrawn', 'declined'))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_requests r
         JOIN registry.rental_units u ON u.id = r.confirmed_unit_id
        WHERE u.anchor_id = v_anchor AND r.status NOT IN ('withdrawn', 'declined')) THEN
    RETURN QUERY SELECT 'in_use'::text;
    RETURN;
  END IF;

  FOR v_node IN
    SELECT n.id FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor AND n.status <> 'lapsed' ORDER BY n.id FOR UPDATE
  LOOP
    -- 同一個鍵的判定與失效互相排隊：鍵取自這個節點最後一次送件
    SELECT s.city_code, s.town_code, s.section_code, s.building_no, s.sub_no INTO v_key
      FROM org.ownership_submissions s WHERE s.node_id = v_node.id ORDER BY s.seq DESC LIMIT 1;
    IF FOUND THEN
      PERFORM registry.ownership_key_lock(v_key.city_code, v_key.town_code, v_key.section_code, v_key.building_no, v_key.sub_no);
    END IF;

    v_conflict_id := NULL;
    UPDATE registry.ownership_conflicts c
       SET status = 'decided', decision = 'later_withdrawn', decision_reason = '申請人已收回登錄申請',
           affected_case_count = 0, decided_by = coalesce(v_party, v_org), decided_at = now()
     WHERE c.later_node_id = v_node.id AND c.status = 'open'
    RETURNING c.id INTO v_conflict_id;
    IF v_conflict_id IS NOT NULL THEN
      PERFORM audit.append_platform_ownership_conflict(
        'ownership.conflict.withdraw', NULL, v_conflict_id, jsonb_build_object('later_org_id', v_org));
    END IF;

    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolution = 'withdrawn'
     WHERE r.type = 'leasing_authority' AND r.subject_id = v_node.id AND r.status = 'open';
    PERFORM registry.lapse_ownership_node(v_node.id);
  END LOOP;

  DELETE FROM org.properties p WHERE p.id = ANY (v_prop_ids);

  IF NOT EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = v_anchor AND u.holder_count > 0) THEN
    UPDATE registry.anchors a SET status = 'retired', updated_at = now() WHERE a.id = v_anchor;
  END IF;

  RETURN QUERY SELECT 'withdrawn'::text;
END
$$;

REVOKE ALL ON FUNCTION registry.withdraw_registration(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.withdraw_registration(text) TO app_rw;

-- 10. 刪除不再使用的東西 --------------------------------------------------------------------
-- 登錄不再比對別人，所以：
--   - effective_anchor_key：宣稱鍵的分支消失，呼叫處已改讀錨點欄位（上面的 submit_ownership_transcript 與 assign_anchor_key）。
--   - raise_collision_limit_alert 與 platform_settings：每日上限原本防探測，探測消失後沒有用途。
--     失去上限之後的通用限流另開票。
--   - 平台鏈的撞號寫入口（audit.append_platform_anchor_collision）在 8.2 已刪。
-- 審核項目的 anchor_collision、anchor_collision_limit 兩種類型留在 CHECK：歷史已結案的列要能讀。
DROP FUNCTION registry.effective_anchor_key(text, text);
DROP FUNCTION registry.raise_collision_limit_alert(text, integer, text);
DROP TABLE registry.platform_settings;
