-- 包租生效後才分間，業者能一間一間轉租（#1260，ADR-0116 的 2026-12-24 補充，ADR-0030 決議 5）
--
-- 為什麼：包租案件的標的在離開草稿後凍結（ADR-0116 決議 5）。業者在包租生效後才在平台把整戶分成幾間時，
--   新的分租單位不在標的裡。原本的案件前提、刊登事實與自動下架都只比對同一個租賃單位，所以這些單位不能轉租，也不能刊登。
--
-- 這個檔做的事：
--   1. 附件二範圍的鏡像 registry.master_lease_consent_scopes：每件包租案件最後簽完的那一份附件二，明細表是不是每一列都是「全部」。
--   2. 共用的判斷 registry.master_lease_covers_unit：包租案件涵蓋這個租賃單位。案件前提、刊登事實、建立轉租案件都用它。
--   3. registry.case_prerequisites：轉租案件的前提（sublet_under）改用共用的判斷。代管租賃的前提（managed_under）不變。
--   4. registry.unit_case_facts：多回兩種列，讓刊登資格讀得到涵蓋分租單位的包租案件，與同一件包租之下另一邊的轉租。
--   5. 整戶與分租單位的轉租期間不得重疊（觸發器與送簽前的預先檢查）。
--   6. 自動下架：整戶與分租單位的轉租送簽時互相下架；包租案件結束或屆滿時，憑它刊登的每一筆都下架。
--   7. registry.caller_master_leases_covering：建立轉租案件時，伺服器用它找涵蓋這個單位的包租案件。
--   8. 包租案件的第一個標的不得單獨刪除，讓 registry.case_terms 的鏡像和標的一致（org.case_targets_guard）。
--
-- 不改（#216、ADR-0116 決議 5）：委託管理的清單凍結、registry.on_behalf_request、包租案件的標的。
--   涵蓋是推導出來的，不把新單位補寫進 org.case_targets。
--
-- 涵蓋的兩種情況（任一成立）：
--   甲：單位本身是這件包租案件的標的。不看附件二的範圍：被列在明細表的單位就是出租人同意轉租的對象，範圍是「一部」也一樣。
--   乙：業者事後分出、不在標的裡的單位。下列全部成立：
--     - 單位是分租單位（unit_type = 'sublet'），由包租案件的主辦組織建立（created_by_org），
--       建立時記的來源申請（created_via_request_id）就是包租案件的來源申請，而且申請現在讓業者看得到它（sublet_request_valid）。
--     - 包租案件的標的含同一個物件（存續的錨點）的整戶單位。
--     - 出租人最後簽完的那一份附件二，明細表至少一列，而且每一列都是「全部」。
--       範圍是「一部」、沒有選、沒有平台附件二的內容（上傳同意書的舊案件），或有任何一列不是「全部」，都不涵蓋。
--       讀已簽完的附件二的內容，不讀包租契約的欄位。
--   法律依據：租賃住宅條例第 9 條第 1 項（轉租全部或一部都要出租人書面同意）；住宅包租契約應約定事項第 11 點第 1 項第 3 款
--     （轉租不得逾出租人同意轉租之標的範圍及租賃期間）。條文沒有規定事後分間，所以乙選最不會違法的做法。

-- ============================================================================
-- 1. 附件二範圍的鏡像
--
-- 為什麼要鏡像：org.documents 有 FORCE RLS，案件前提要給別的組織的案件成員讀、自動下架在任何脈絡執行，換了脈絡就讀不到。
-- 一件包租案件一列，記最後簽完的那一份附件二（完成時間最晚，同時間取編號較大的）。附件二簽完後內容與狀態都不能再改（0310），
-- 所以完成時寫一次就準。只有觸發器與這個檔的補資料寫入，app_rw 沒有任何權限。
CREATE TABLE registry.master_lease_consent_scopes (
  case_id           text PRIMARY KEY,
  org_id            text NOT NULL REFERENCES control.orgs (id),
  -- 包租案件的來源申請（org.cases.source_request_id）。沒有申請的舊包租案件是空值，乙不成立
  source_request_id text,
  document_id       text NOT NULL,
  completed_at      timestamptz NOT NULL,
  every_unit_whole  boolean NOT NULL
);
REVOKE ALL ON registry.master_lease_consent_scopes FROM PUBLIC, app_rw;

-- 附件二的內容（src/lib/sublease-consent/types.ts 的 SubleaseConsent）：明細表至少一列，而且每一列的 scope 都是 whole。
CREATE FUNCTION registry.consent_every_unit_whole(p_field_values jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN jsonb_typeof(p_field_values -> 'units') = 'array' AND jsonb_array_length(p_field_values -> 'units') > 0 THEN
      NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_field_values -> 'units') u WHERE u ->> 'scope' IS DISTINCT FROM 'whole')
    ELSE false
  END
$$;
REVOKE ALL ON FUNCTION registry.consent_every_unit_whole(jsonb) FROM PUBLIC;

-- 附件二簽完時寫鏡像。以附件二的組織脈絡讀包租案件（和 org.register_sublease_consent_authority 相同的前提），讀不到時不寫：
-- 沒有鏡像就是乙不成立，只會少涵蓋，不會多涵蓋。
CREATE FUNCTION registry.mirror_master_lease_consent_scope() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_request text;
BEGIN
  IF NEW.document_type <> 'sublease_consent' OR NEW.status <> 'completed' OR NEW.completed_at IS NULL
     OR (TG_OP = 'UPDATE' AND OLD.status = 'completed') THEN
    RETURN NULL;
  END IF;
  SELECT k.source_request_id INTO v_request FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.case_kind = 'master_lease';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO registry.master_lease_consent_scopes AS s (case_id, org_id, source_request_id, document_id, completed_at, every_unit_whole)
  VALUES (NEW.case_id, NEW.org_id, v_request, NEW.id, NEW.completed_at, registry.consent_every_unit_whole(NEW.field_values))
  ON CONFLICT (case_id) DO UPDATE
    SET document_id = EXCLUDED.document_id, completed_at = EXCLUDED.completed_at, every_unit_whole = EXCLUDED.every_unit_whole,
        source_request_id = EXCLUDED.source_request_id
    WHERE (EXCLUDED.completed_at, EXCLUDED.document_id) > (s.completed_at, s.document_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_master_lease_consent_scope() FROM PUBLIC;

CREATE TRIGGER documents_mirror_consent_scope AFTER INSERT OR UPDATE OF status ON org.documents
  FOR EACH ROW EXECUTE FUNCTION registry.mirror_master_lease_consent_scope();

-- 補資料：既有已簽完的附件二。執行身分是 app_owner（scripts/migrate.mjs），org 的表是 FORCE RLS，所以逐一換組織脈絡，讀完換回空的。
-- 能重跑：已有的列只在更新的附件二時才換。空資料庫什麼都不做。NOTICE 只印筆數。
DO $$
DECLARE
  v_org  record;
  v_n    integer := 0;
  v_rows integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    INSERT INTO registry.master_lease_consent_scopes AS s (case_id, org_id, source_request_id, document_id, completed_at, every_unit_whole)
    SELECT DISTINCT ON (d.case_id) d.case_id, d.org_id, k.source_request_id, d.id, d.completed_at, registry.consent_every_unit_whole(d.field_values)
      FROM org.documents d
      JOIN org.cases k ON k.org_id = d.org_id AND k.id = d.case_id AND k.case_kind = 'master_lease'
     WHERE d.org_id = v_org.id AND d.document_type = 'sublease_consent' AND d.status = 'completed' AND d.completed_at IS NOT NULL
     ORDER BY d.case_id, d.completed_at DESC, d.id DESC
    ON CONFLICT (case_id) DO UPDATE
      SET document_id = EXCLUDED.document_id, completed_at = EXCLUDED.completed_at, every_unit_whole = EXCLUDED.every_unit_whole,
          source_request_id = EXCLUDED.source_request_id
      WHERE (EXCLUDED.completed_at, EXCLUDED.document_id) > (s.completed_at, s.document_id);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_n := v_n + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '附件二範圍的鏡像補了 % 筆', v_n;
END
$$;

-- ============================================================================
-- 2. 共用的判斷：包租案件涵蓋這個租賃單位（甲或乙，見檔頭）
--
-- 誰能呼叫：只有其他定義者函式與觸發器。app_rw 與 PUBLIC 沒有 EXECUTE（app_rw 用 registry.caller_master_leases_covering）。
-- 回什麼：true 或 false。不看包租案件的狀態與期間：有沒有生效由呼叫端另外判斷（registry.case_in_force）。
CREATE FUNCTION registry.master_lease_covers_unit(p_master_case_id text, p_unit_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
           SELECT 1 FROM registry.case_terms t
            WHERE t.case_id = p_master_case_id AND t.rental_unit_id = p_unit_id AND t.case_kind = 'master_lease')
      OR EXISTS (
           SELECT 1
             FROM registry.master_lease_consent_scopes c
             JOIN registry.rental_units s ON s.id = p_unit_id
             JOIN registry.case_terms w ON w.case_id = c.case_id AND w.case_kind = 'master_lease' AND w.org_id = c.org_id
             JOIN registry.rental_units wu ON wu.id = w.rental_unit_id
            WHERE c.case_id = p_master_case_id
              AND c.every_unit_whole
              AND s.unit_type = 'sublet'
              AND s.created_by_org = c.org_id
              AND s.created_via_request_id = c.source_request_id
              AND wu.unit_type = 'whole'
              AND registry.anchor_survivor(wu.anchor_id) = registry.anchor_survivor(s.anchor_id)
              AND registry.sublet_request_valid(c.source_request_id, s.id))
$$;
REVOKE ALL ON FUNCTION registry.master_lease_covers_unit(text, text) FROM PUBLIC;

-- 建立轉租案件時找包租案件（src/lib/case-store/repository.ts 的 findCoveringMasterLeaseCase）。
-- 誰能呼叫：app_rw，在組織脈絡內。回什麼：呼叫者組織主辦、涵蓋這個租賃單位的包租案件編號，不論狀態（生效與否由呼叫端判斷）。
--   別的組織的案件、不存在的單位、沒有組織脈絡，都是零列。
CREATE FUNCTION registry.caller_master_leases_covering(p_unit_id text) RETURNS SETOF text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT DISTINCT m.case_id
    FROM registry.case_terms m
   WHERE m.case_kind = 'master_lease'
     AND m.org_id = nullif(current_setting('app.org_id', true), '')
     AND registry.master_lease_covers_unit(m.case_id, p_unit_id)
$$;
REVOKE ALL ON FUNCTION registry.caller_master_leases_covering(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.caller_master_leases_covering(text) TO app_rw;

-- 同一個物件的租賃單位：錨點沿合併鏈走到同一個存續的錨點（含自己）。先用錨點縮小範圍，不逐一掃全部的單位。
CREATE FUNCTION registry.same_property_units(p_unit_id text) RETURNS SETOF text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH s AS (SELECT u.anchor_id, registry.anchor_survivor(u.anchor_id) AS survivor FROM registry.rental_units u WHERE u.id = p_unit_id),
  a AS (
    SELECT s.anchor_id AS id FROM s
    UNION SELECT s.survivor FROM s
    UNION SELECT m.id FROM registry.anchors m, s WHERE m.merged_into_id IS NOT NULL AND registry.anchor_survivor(m.id) = s.survivor
  )
  SELECT r.id FROM registry.rental_units r WHERE r.anchor_id IN (SELECT a.id FROM a)
$$;
REVOKE ALL ON FUNCTION registry.same_property_units(text) FROM PUBLIC;

-- 整戶與分租單位：同一個物件（存續的錨點）上，一個是整戶、另一個是分租單位。分租單位彼此不算。
CREATE FUNCTION registry.whole_and_sublet_pair(p_unit_a text, p_unit_b text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.rental_units a JOIN registry.rental_units b ON b.id = p_unit_b
     WHERE a.id = p_unit_a AND a.id <> b.id
       AND ((a.unit_type = 'whole' AND b.unit_type = 'sublet') OR (a.unit_type = 'sublet' AND b.unit_type = 'whole'))
       AND registry.anchor_survivor(a.anchor_id) = registry.anchor_survivor(b.anchor_id))
$$;
REVOKE ALL ON FUNCTION registry.whole_and_sublet_pair(text, text) FROM PUBLIC;

-- ============================================================================
-- 3. 前提是否生效（取代 0410 的版本）
--
-- 誰能呼叫與回什麼不變（0410）。已生效的判斷：前提案件生效中、最後一天還沒過，而且
--   轉租案件（sublet_under）：包租案件涵蓋轉租案件的租賃單位（registry.master_lease_covers_unit）。
--   代管租賃（managed_under）：和原本相同，委託管理案件的鏡像有同一個租賃單位。委託管理的清單凍結不變（#216）。
CREATE OR REPLACE FUNCTION registry.case_prerequisites(p_case_id text, p_today date)
RETURNS TABLE (kind text, effective boolean)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM control.require_today(p_today);
  RETURN QUERY
  SELECT l.kind,
         EXISTS (
           SELECT 1 FROM registry.case_terms mine
             JOIN registry.case_terms p ON p.case_id = l.prerequisite_case_id
            WHERE mine.case_id = l.case_id AND registry.case_in_force(p.case_kind, p.state, p.term_end, p_today)
              AND CASE WHEN l.kind = 'sublet_under' THEN registry.master_lease_covers_unit(p.case_id, mine.rental_unit_id)
                       ELSE p.rental_unit_id = mine.rental_unit_id END)
    FROM org.case_links l
   WHERE l.case_id = p_case_id;
END
$$;

-- ============================================================================
-- 4. 刊登資格要的事實（取代 0311 的版本，多一欄 via）
--
-- 誰能呼叫：app_rw，呼叫者組織必須持有這個單位。其他情況回零列（不變）。
-- 回什麼：(case_id, case_kind, state, term_end, own, via)，只回送簽以後的案件。別的組織的案件 case_id 是空值、own 是 false（不變）。
--   via 是空值：案件在這個租賃單位上（原本的列）。
--   via = 'master_lease_cover'：涵蓋這個單位、但單位不在標的裡的包租案件（乙）。
--   via = 'whole_unit'：這個單位是分租單位，同一件包租之下整戶的轉租案件。
--   via = 'sublet_unit'：這個單位是整戶，同一件包租之下分租單位的轉租案件。
--   後兩種只回呼叫者組織自己的轉租案件，而且包租案件同時涵蓋兩邊：只影響同一個業者在同一件包租之下的刊登。
CREATE FUNCTION registry.unit_case_facts_v2(p_unit_id text)
RETURNS TABLE (case_id text, case_kind text, state text, term_end date, own boolean, via text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH o AS (SELECT nullif(current_setting('app.org_id', true), '') AS org),
  f AS (
    SELECT t.case_id, t.org_id, t.case_kind, t.state, t.term_end, NULL::text AS via
      FROM registry.case_terms t
     WHERE t.rental_unit_id = p_unit_id
    UNION ALL
    SELECT DISTINCT m.case_id, m.org_id, m.case_kind, m.state, m.term_end, 'master_lease_cover'
      FROM registry.rental_units u
      JOIN registry.case_terms m ON m.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id)) AND m.case_kind = 'master_lease'
     WHERE u.id = p_unit_id AND u.unit_type = 'sublet'
       AND NOT EXISTS (SELECT 1 FROM registry.case_terms x WHERE x.case_id = m.case_id AND x.rental_unit_id = p_unit_id)
       AND registry.master_lease_covers_unit(m.case_id, p_unit_id)
    UNION ALL
    SELECT s.case_id, s.org_id, s.case_kind, s.state, s.term_end, CASE ou.unit_type WHEN 'whole' THEN 'whole_unit' ELSE 'sublet_unit' END
      FROM registry.case_terms s
      JOIN registry.rental_units ou ON ou.id = s.rental_unit_id
      JOIN org.case_links l ON l.org_id = s.org_id AND l.case_id = s.case_id AND l.kind = 'sublet_under'
     WHERE s.case_kind = 'sublease' AND s.org_id = (SELECT org FROM o)
       AND s.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
       AND registry.whole_and_sublet_pair(p_unit_id, s.rental_unit_id)
       AND registry.master_lease_covers_unit(l.prerequisite_case_id, p_unit_id)
       AND registry.master_lease_covers_unit(l.prerequisite_case_id, s.rental_unit_id)
  )
  SELECT CASE WHEN f.org_id = o.org THEN f.case_id END, f.case_kind, f.state, f.term_end, f.org_id = o.org, f.via
    FROM f CROSS JOIN o
   WHERE o.org IS NOT NULL AND f.state IN ('signing', 'active', 'move_out', 'settling')
     AND registry.org_holds_unit(p_unit_id)
   ORDER BY (f.org_id = o.org) DESC, f.case_id DESC
$$;

-- 回傳的欄位變了，所以先刪後建（同名、同權限）。
DROP FUNCTION registry.unit_case_facts(text);
ALTER FUNCTION registry.unit_case_facts_v2(text) RENAME TO unit_case_facts;
REVOKE ALL ON FUNCTION registry.unit_case_facts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unit_case_facts(text) TO app_rw;

-- ============================================================================
-- 5. 整戶與分租單位的轉租期間不得重疊
--
-- 同一個物件的整戶轉租與分租單位轉租，期間不得重疊，兩個方向都擋，不論是哪一個組織、連到哪一件包租。分租單位彼此不比對。
-- 同一個單位的兩件轉租維持現況，不比對（0311 的 case_term_available 註解）。
-- 佔著期間的狀態、起訖日的算法、「只改狀態不重新檢查」都和 0311、0326 相同。
-- 鎖整個物件（存續的錨點），整戶與分租單位同時送簽時一定排在一起，只有一個成功。
-- 訊息說是哪一邊佔著期間，不說是哪一家或哪一件案件。
CREATE FUNCTION registry.guard_sublease_whole_sublet_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_unit   registry.rental_units;
  v_anchor text;
BEGIN
  IF NEW.case_kind <> 'sublease' OR NEW.state NOT IN ('signing', 'active', 'move_out', 'settling') OR NEW.term_start IS NULL THEN
    RETURN NEW;
  END IF;
  -- 已經佔著期間的列，只改狀態時不重新檢查：簽完是法律事實，不得被擋下
  IF TG_OP = 'UPDATE' AND OLD.state IN ('signing', 'active', 'move_out', 'settling')
     AND NEW.term_start IS NOT DISTINCT FROM OLD.term_start AND NEW.term_end IS NOT DISTINCT FROM OLD.term_end THEN
    RETURN NEW;
  END IF;
  -- 鏡像每次跟著案件更新都會補寫一次（INSERT ... ON CONFLICT DO NOTHING，0311），BEFORE INSERT 照樣觸發。
  -- 這一列已經存在時那次寫入什麼都不做，期間的改變由 UPDATE 那一次檢查
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM registry.case_terms x WHERE x.case_id = NEW.case_id AND x.rental_unit_id = NEW.rental_unit_id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_unit FROM registry.rental_units WHERE id = NEW.rental_unit_id;
  v_anchor := registry.anchor_survivor(v_unit.anchor_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('case_terms:sublease_whole_sublet:' || v_anchor, 0));
  IF EXISTS (
       SELECT 1 FROM registry.case_terms o
        WHERE o.rental_unit_id IN (SELECT registry.same_property_units(NEW.rental_unit_id))
          AND o.case_kind = 'sublease' AND o.case_id <> NEW.case_id
          AND o.state IN ('signing', 'active', 'move_out', 'settling') AND o.term_start IS NOT NULL
          AND registry.whole_and_sublet_pair(NEW.rental_unit_id, o.rental_unit_id)
          AND daterange(o.term_start, o.term_end, '[]') && daterange(NEW.term_start, NEW.term_end, '[]')) THEN
    IF v_unit.unit_type = 'sublet' THEN
      RAISE EXCEPTION '這個物件的整戶在這段期間已經有轉租，整戶與分租單位的轉租期間不得重疊'
        USING ERRCODE = '23P01', CONSTRAINT = 'case_terms_sublease_whole_sublet_overlap';
    END IF;
    RAISE EXCEPTION '這個物件的分租單位在這段期間已經有轉租，整戶與分租單位的轉租期間不得重疊'
      USING ERRCODE = '23P01', CONSTRAINT = 'case_terms_sublease_whole_sublet_overlap';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_sublease_whole_sublet_overlap() FROM PUBLIC;

CREATE TRIGGER case_terms_sublease_whole_sublet_overlap BEFORE INSERT OR UPDATE ON registry.case_terms
  FOR EACH ROW EXECUTE FUNCTION registry.guard_sublease_whole_sublet_overlap();

-- 送簽前先問：這件案件用這段期間送簽，和哪一種案件的期間衝突。只看呼叫者組織自己的案件，其他案件一律回空值。
-- 回什麼（不說是哪一家或哪一件案件）：
--   空值                沒有衝突。
--   same_kind           同一個單位上同一種委託管理、包租或委託租賃（case_terms_no_overlap，0311）。
--   lease_master        同一個單位上租賃與包租並存（case_terms_lease_master_overlap，0326）。
--   whole_unit_sublet   這件是分租單位的轉租，同一個物件的整戶在這段期間已經有轉租（case_terms_sublease_whole_sublet_overlap）。
--   sublet_unit_sublet  這件是整戶的轉租，同一個物件的分租單位在這段期間已經有轉租（同上）。
CREATE FUNCTION registry.case_term_conflict(p_case_id text, p_term_start date, p_term_end date) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
           WHEN o.rental_unit_id <> mine.rental_unit_id THEN
             CASE (SELECT u.unit_type FROM registry.rental_units u WHERE u.id = mine.rental_unit_id) WHEN 'sublet' THEN 'whole_unit_sublet' ELSE 'sublet_unit_sublet' END
           WHEN o.case_kind = mine.case_kind THEN 'same_kind'
           ELSE 'lease_master'
         END
    FROM registry.case_terms mine
    JOIN registry.case_terms o ON o.case_id <> mine.case_id
     AND ((o.rental_unit_id = mine.rental_unit_id
           AND ((o.case_kind = mine.case_kind AND mine.case_kind IN ('management', 'master_lease', 'letting_mandate'))
                OR (mine.case_kind = 'lease' AND o.case_kind = 'master_lease')
                OR (mine.case_kind = 'master_lease' AND o.case_kind = 'lease')))
          OR (mine.case_kind = 'sublease' AND o.case_kind = 'sublease' AND o.rental_unit_id IN (SELECT registry.same_property_units(mine.rental_unit_id))
              AND registry.whole_and_sublet_pair(mine.rental_unit_id, o.rental_unit_id)))
   WHERE mine.case_id = p_case_id AND mine.org_id = nullif(current_setting('app.org_id', true), '')
     AND o.state IN ('signing', 'active', 'move_out', 'settling') AND o.term_start IS NOT NULL AND p_term_start IS NOT NULL
     AND daterange(o.term_start, o.term_end, '[]') && daterange(p_term_start, p_term_end, '[]')
   ORDER BY o.case_id
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.case_term_conflict(text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_term_conflict(text, date, date) TO app_rw;

-- 布林版（0311）改成問同一個規則，簽章與權限不變。
CREATE OR REPLACE FUNCTION registry.case_term_available(p_case_id text, p_term_start date, p_term_end date) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.case_term_conflict(p_case_id, p_term_start, p_term_end) IS NULL
$$;

-- ============================================================================
-- 6. 自動下架（取代 0311 的版本）
--
-- 下架原因多兩種（org.listings.unlisted_reason）：
--   whole_unit_sublet   整戶的轉租送簽，同一件包租之下分租單位的刊登下架。
--   sublet_unit_sublet  分租單位的轉租送簽，同一件包租之下整戶的刊登下架。
ALTER TABLE org.listings DROP CONSTRAINT listings_unlisted_reason_check;
ALTER TABLE org.listings ADD CONSTRAINT listings_unlisted_reason_check
  CHECK (unlisted_reason IN ('manual', 'case_signing', 'case_ended', 'property_changed', 'whole_unit_sublet', 'sublet_unit_sublet'));

-- 憑這件案件刊登的每一筆都下架，不論在哪一個單位。包租案件結束時，涵蓋的分租單位（乙）上憑它的刊登也一起下架：
-- 不再逐一問涵蓋的判斷，因為申請可能和包租同時失效，那時判斷已經回 false，刊登卻還掛著。
CREATE FUNCTION org.unlist_by_source_case(p_case_id text, p_reason text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, org, pg_temp
AS $$
DECLARE
  v_unit text;
BEGIN
  FOR v_unit IN SELECT DISTINCT r.rental_unit_id FROM control.published_listing_routes r WHERE r.source_case_id = p_case_id LOOP
    PERFORM org.unlist_unit(v_unit, p_reason, p_at, p_case_id, NULL);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION org.unlist_by_source_case(text, text, timestamptz) FROM PUBLIC;

--   a. 租賃或轉租案件送簽（或直接生效）：這個單位的刊登下架，不論是誰刊登的（不變）。
--   a2. 轉租案件送簽：同一件包租之下另一邊（整戶或分租單位）憑這件包租的刊登下架。只影響同一個業者在同一件包租之下的刊登。
--   b. 包租案件送簽：別的組織的刊登下架（不變）。
--   c. 給刊登權的案件離開生效中：憑這件案件刊登的刊登下架。包租案件含涵蓋的分租單位。
CREATE OR REPLACE FUNCTION registry.unlist_on_case_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_before text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.state ELSE 'draft' END;
  v_master text;
  v_row    record;
BEGIN
  IF NEW.state IS NOT DISTINCT FROM v_before THEN
    RETURN NULL;
  END IF;
  IF v_before = 'draft' AND NEW.state IN ('signing', 'active') THEN
    IF NEW.case_kind IN ('lease', 'sublease') THEN
      PERFORM org.unlist_unit(NEW.rental_unit_id, 'case_signing', NEW.changed_at, NULL, NULL);
    ELSIF NEW.case_kind = 'master_lease' THEN
      PERFORM org.unlist_unit(NEW.rental_unit_id, 'case_signing', NEW.changed_at, NULL, NEW.org_id);
    END IF;
    IF NEW.case_kind = 'sublease' THEN
      -- 以轉租案件的組織脈絡讀前提關係（案件狀態由主辦組織改）。讀不到就沒有另一邊可下架
      SELECT l.prerequisite_case_id INTO v_master FROM org.case_links l
       WHERE l.org_id = NEW.org_id AND l.case_id = NEW.case_id AND l.kind = 'sublet_under';
      IF v_master IS NOT NULL AND registry.master_lease_covers_unit(v_master, NEW.rental_unit_id) THEN
        FOR v_row IN
          SELECT ou.id, CASE u.unit_type WHEN 'whole' THEN 'whole_unit_sublet' ELSE 'sublet_unit_sublet' END AS reason
            FROM registry.rental_units u
            JOIN registry.rental_units ou ON ou.id IN (SELECT registry.same_property_units(u.id)) AND registry.whole_and_sublet_pair(u.id, ou.id)
           WHERE u.id = NEW.rental_unit_id AND registry.master_lease_covers_unit(v_master, ou.id)
        LOOP
          PERFORM org.unlist_unit(v_row.id, v_row.reason, NEW.changed_at, v_master, NULL);
        END LOOP;
      END IF;
    END IF;
  ELSIF v_before = 'active' AND NEW.case_kind = 'master_lease' THEN
    PERFORM org.unlist_by_source_case(NEW.case_id, 'case_ended', NEW.changed_at);
  ELSIF v_before = 'active' AND NEW.case_kind = 'letting_mandate' THEN
    PERFORM org.unlist_unit(NEW.rental_unit_id, 'case_ended', NEW.changed_at, NEW.case_id, NULL);
  END IF;
  RETURN NULL;
END
$$;

-- 包租期滿（取代 0311 的版本）：憑這件包租案件刊登的每一筆都下架，含涵蓋的分租單位。誰能呼叫與時間的規則不變。
CREATE OR REPLACE FUNCTION registry.unlist_expired_master_lease(p_case_id text, p_now timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.unlist_expired_master_lease');
  IF EXISTS (
       SELECT 1 FROM registry.case_terms t
        WHERE t.case_id = p_case_id AND t.org_id = nullif(current_setting('app.org_id', true), '') AND t.case_kind = 'master_lease'
          AND t.term_end < (p_now AT TIME ZONE 'Asia/Taipei')::date) THEN
    PERFORM org.unlist_by_source_case(p_case_id, 'case_ended', p_now);
  END IF;
END
$$;

-- ============================================================================
-- 7. 包租案件的第一個標的不得單獨刪除（取代 0310 的 org.case_targets_guard，其餘規則不變）
--
-- 為什麼：建立轉租案件改讀鏡像 registry.case_terms（registry.caller_master_leases_covering）。鏡像在案件每次更新時都會補回
--   案件自己的租賃單位（org.cases.rental_unit_id，0311 的 registry.sync_case_terms）。草稿期直接刪掉這個標的時，
--   標的清單沒有它，鏡像卻在下一次更新時補回來，這個單位就被判成涵蓋。
-- 業者選的那個單位本來就一定是標的（src/lib/case-store/commands.ts 的 addMasterLeaseUnits），應用程式沒有刪它的路徑。
--   改租賃單位時（只有沒有來源申請的案件得改，0085）由 org.cases_first_target 刪舊的標的，那時案件的租賃單位已經是新的，照常放行。
CREATE OR REPLACE FUNCTION org.case_targets_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '案件的標的寫入後不得修改' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = OLD.org_id AND k.id = OLD.case_id AND k.case_kind <> 'management' AND k.state NOT IN ('draft', 'aborted')) THEN
      RAISE EXCEPTION '案件離開草稿之後，標的不得增減' USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = OLD.org_id AND k.id = OLD.case_id AND k.case_kind = 'master_lease' AND k.rental_unit_id = OLD.rental_unit_id) THEN
      RAISE EXCEPTION '包租案件的第一個標的不得單獨刪除' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  SELECT k.case_kind INTO v_kind FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_kind = 'management'
     OR NOT EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.state <> 'draft') THEN
    RAISE EXCEPTION '案件離開草稿之後，標的不得增減' USING ERRCODE = '42501';
  END IF;
  IF v_kind IN ('lease', 'sublease', 'letting_mandate') THEN
    RAISE EXCEPTION '這種案件只能有一個標的' USING ERRCODE = '23514', CONSTRAINT = 'case_targets_one_unit';
  END IF;
  IF v_kind = 'master_lease' AND EXISTS (
       SELECT 1 FROM org.case_targets t WHERE t.org_id = NEW.org_id AND t.case_id = NEW.case_id AND t.asset_id <> NEW.asset_id) THEN
    RAISE EXCEPTION '包租案件的標的必須在同一個物件' USING ERRCODE = '23514', CONSTRAINT = 'case_targets_same_property';
  END IF;
  RETURN NEW;
END
$$;
