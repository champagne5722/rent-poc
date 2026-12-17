-- 案件期間的鏡像：跨組織的期間不重疊、前提是否生效、刊登資格與自動下架（#855，ADR-0104、ADR-0106、ADR-0112）
--
-- 為什麼要鏡像：同一個租賃單位上的案件分屬不同組織，org.cases 有 FORCE RLS，換了脈絡就讀不到。
-- 鏡像只有觸發器寫入，app_rw 沒有任何權限。讀取只經這裡的定義者函式，函式只回判斷的結果，不回別的組織是誰。

CREATE TABLE registry.case_terms (
  case_id        text NOT NULL,
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_kind      text NOT NULL CHECK (case_kind IN ('lease', 'management', 'master_lease', 'sublease', 'letting_mandate')),
  state          text NOT NULL,
  term_start     date,
  term_end       date,
  -- 案件最近一次改變的時間，由應用程式傳入（org.cases.updated_at）。自動下架用它當下架時間
  changed_at     timestamptz NOT NULL,
  PRIMARY KEY (case_id, rental_unit_id)
);

CREATE INDEX case_terms_by_unit ON registry.case_terms (rental_unit_id, case_kind);

REVOKE ALL ON registry.case_terms FROM PUBLIC, app_rw;

-- 案件現在生效中：狀態是生效中，而且期間的最後一天（含）還沒過。
-- 沒有迄日時，委託管理、租賃與轉租仍有效，包租與委託租賃視為無效。和 src/lib/case-model 的 isCaseInForce 同一套規則，
-- src/lib/pg/case-terms.test.ts 逐種比對。
CREATE FUNCTION registry.case_in_force(p_case_kind text, p_state text, p_term_end date, p_today date) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_state = 'active'
     AND CASE WHEN p_term_end IS NULL THEN p_case_kind NOT IN ('master_lease', 'letting_mandate') ELSE p_today <= p_term_end END
$$;
REVOKE ALL ON FUNCTION registry.case_in_force(text, text, date, date) FROM PUBLIC;

-- 維護鏡像。org.cases 的第一個標的由案件的列直接寫入，其餘標的照同一件案件的既有鏡像列補上，
-- 所以不必讀有 RLS 的表，也不受組織脈絡影響。
CREATE FUNCTION registry.sync_case_terms() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM registry.case_terms WHERE case_id = OLD.id;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    UPDATE registry.case_terms
       SET state = NEW.state, term_start = NEW.term_start, term_end = NEW.term_end, changed_at = coalesce(NEW.updated_at, now())
     WHERE case_id = NEW.id;
  END IF;
  IF NEW.rental_unit_id IS NOT NULL THEN
    INSERT INTO registry.case_terms (case_id, rental_unit_id, org_id, case_kind, state, term_start, term_end, changed_at)
    VALUES (NEW.id, NEW.rental_unit_id, NEW.org_id, NEW.case_kind, NEW.state, NEW.term_start, NEW.term_end, coalesce(NEW.updated_at, NEW.created_at, now()))
    ON CONFLICT (case_id, rental_unit_id) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_case_terms() FROM PUBLIC;

-- 名稱排在 cases_target_insert 之前：標的的觸發器靠這裡寫好的列補其餘單位
CREATE TRIGGER cases_mirror_terms AFTER INSERT OR UPDATE OR DELETE ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.sync_case_terms();

CREATE FUNCTION registry.sync_case_target_terms() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 保留最後一列：委託管理案件換清單時先刪後加，其餘標的要照它補
    DELETE FROM registry.case_terms t WHERE t.case_id = OLD.case_id AND t.rental_unit_id = OLD.rental_unit_id
       AND EXISTS (SELECT 1 FROM registry.case_terms o WHERE o.case_id = OLD.case_id AND o.rental_unit_id <> OLD.rental_unit_id);
    RETURN NULL;
  END IF;
  IF NEW.rental_unit_id IS NOT NULL THEN
    INSERT INTO registry.case_terms (case_id, rental_unit_id, org_id, case_kind, state, term_start, term_end, changed_at)
    SELECT t.case_id, NEW.rental_unit_id, t.org_id, t.case_kind, t.state, t.term_start, t.term_end, t.changed_at
      FROM registry.case_terms t WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id LIMIT 1
    ON CONFLICT (case_id, rental_unit_id) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.sync_case_target_terms() FROM PUBLIC;

CREATE TRIGGER case_targets_mirror_terms AFTER INSERT OR DELETE ON org.case_targets
  FOR EACH ROW EXECUTE FUNCTION registry.sync_case_target_terms();

-- ============================================================================
-- 期間不得重疊（ADR-0104 決議 4，ADR-0106 決議 4、5）
--
-- 委託管理、包租、委託租賃三種案件，同一個租賃單位上同一種的期間不得重疊，跨組織成立。草稿不佔期間，送簽時才檢查。
-- 續約得先簽好：新的起日接在舊的迄日之後，就不重疊。沒有起日的列不比對（只有舊資料會這樣，送簽前起日必填）。
-- 訊息不說是哪一家：屋主對同一種業務本來就只能委託一家。
CREATE FUNCTION registry.guard_case_term_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF NEW.case_kind NOT IN ('management', 'master_lease', 'letting_mandate')
     OR NEW.state NOT IN ('signing', 'active', 'move_out', 'settling') OR NEW.term_start IS NULL THEN
    RETURN NEW;
  END IF;
  -- 已經佔著期間的列，只改狀態時不重新檢查：簽完是法律事實，不得被擋下
  IF TG_OP = 'UPDATE' AND OLD.state IN ('signing', 'active', 'move_out', 'settling')
     AND NEW.term_start IS NOT DISTINCT FROM OLD.term_start AND NEW.term_end IS NOT DISTINCT FROM OLD.term_end THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('case_terms:' || NEW.case_kind || ':' || NEW.rental_unit_id, 0));
  IF EXISTS (
       SELECT 1 FROM registry.case_terms o
        WHERE o.rental_unit_id = NEW.rental_unit_id AND o.case_kind = NEW.case_kind AND o.case_id <> NEW.case_id
          AND o.state IN ('signing', 'active', 'move_out', 'settling') AND o.term_start IS NOT NULL
          AND daterange(o.term_start, o.term_end, '[]') && daterange(NEW.term_start, NEW.term_end, '[]')) THEN
    RAISE EXCEPTION '這個租賃單位在這段期間已經有同一種委託或包租' USING ERRCODE = '23P01', CONSTRAINT = 'case_terms_no_overlap';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_term_overlap() FROM PUBLIC;

CREATE TRIGGER case_terms_no_overlap BEFORE INSERT OR UPDATE ON registry.case_terms
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_term_overlap();

-- 送簽前先問：這件案件用這段期間送簽，會不會和別的案件重疊。只回布林，只看呼叫者組織自己的案件。
CREATE FUNCTION registry.case_term_available(p_case_id text, p_term_start date, p_term_end date) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM registry.case_terms mine
      JOIN registry.case_terms o ON o.rental_unit_id = mine.rental_unit_id AND o.case_kind = mine.case_kind AND o.case_id <> mine.case_id
     WHERE mine.case_id = p_case_id AND mine.org_id = nullif(current_setting('app.org_id', true), '')
       AND mine.case_kind IN ('management', 'master_lease', 'letting_mandate')
       AND o.state IN ('signing', 'active', 'move_out', 'settling') AND o.term_start IS NOT NULL AND p_term_start IS NOT NULL
       AND daterange(o.term_start, o.term_end, '[]') && daterange(p_term_start, p_term_end, '[]'))
$$;
REVOKE ALL ON FUNCTION registry.case_term_available(text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_term_available(text, date, date) TO app_rw;

-- ============================================================================
-- 前提是否生效
--
-- 誰能呼叫：app_rw，在組織脈絡內，案件必須是呼叫者組織自己的。其他情況回零列。
-- 回什麼：每一個已連結的前提一列 (kind, effective)。不回前提案件的編號、組織與期間（ADR-0112 決議 3）。
-- 已生效要三件事都成立：生效中、最後一天還沒過、涵蓋同一個租賃單位。
CREATE FUNCTION registry.case_prerequisites(p_case_id text, p_today date)
RETURNS TABLE (kind text, effective boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT l.kind,
         EXISTS (
           SELECT 1 FROM registry.case_terms mine
             JOIN registry.case_terms p ON p.case_id = l.prerequisite_case_id AND p.rental_unit_id = mine.rental_unit_id
            WHERE mine.case_id = l.case_id AND registry.case_in_force(p.case_kind, p.state, p.term_end, p_today))
    FROM org.case_links l
   WHERE l.case_id = p_case_id AND l.org_id = nullif(current_setting('app.org_id', true), '')
$$;
REVOKE ALL ON FUNCTION registry.case_prerequisites(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_prerequisites(text, date) TO app_rw;

-- 這個租賃單位現在有沒有生效的委託租賃案件（不限哪一家經紀業者）。
-- 誰能呼叫：app_rw，呼叫者組織必須持有這個單位（自己的物件列，或有效的申請）。其他情況回 false。
CREATE FUNCTION registry.unit_is_brokered(p_unit_id text, p_today date) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.org_holds_unit(p_unit_id) AND EXISTS (
    SELECT 1 FROM registry.case_terms t
     WHERE t.rental_unit_id = p_unit_id AND t.case_kind = 'letting_mandate'
       AND registry.case_in_force(t.case_kind, t.state, t.term_end, p_today))
$$;
REVOKE ALL ON FUNCTION registry.unit_is_brokered(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unit_is_brokered(text, date) TO app_rw;

-- 把有生效委託租賃案件的經紀業者帶入居間（ADR-0106 決議 8）：建立租賃案件時呼叫。
-- 誰能呼叫：app_rw，案件必須是呼叫者組織的租賃草稿。其他情況回 false。
-- 回什麼：有沒有帶入。不回是哪一家經紀業者。
CREATE FUNCTION registry.link_brokering_case(p_case_id text, p_today date) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_broker text;
BEGIN
  SELECT b.case_id INTO v_broker
    FROM registry.case_terms mine
    JOIN registry.case_terms b ON b.rental_unit_id = mine.rental_unit_id AND b.case_kind = 'letting_mandate'
     AND registry.case_in_force(b.case_kind, b.state, b.term_end, p_today)
   WHERE mine.case_id = p_case_id AND mine.org_id = v_org AND mine.case_kind = 'lease' AND mine.state = 'draft'
   ORDER BY b.case_id DESC LIMIT 1;
  IF v_broker IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES (v_org, p_case_id, 'brokered_under', v_broker)
  ON CONFLICT (org_id, case_id, kind) DO NOTHING;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION registry.link_brokering_case(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.link_brokering_case(text, date) TO app_rw;

-- ============================================================================
-- 刊登資格要的事實（ADR-0106 決議 6）
--
-- 誰能呼叫：app_rw，呼叫者組織必須持有這個單位。其他情況回零列。
-- 回什麼：這個租賃單位上每一件送簽以後的案件 (case_id, case_kind, state, term_end, own)。
--   別的組織的案件，case_id 是空值，own 是 false：呼叫者只知道「這裡有一件這種狀態的案件」，不知道是誰的。
CREATE FUNCTION registry.unit_case_facts(p_unit_id text)
RETURNS TABLE (case_id text, case_kind text, state text, term_end date, own boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE WHEN t.org_id = o.org THEN t.case_id END, t.case_kind, t.state, t.term_end, t.org_id = o.org
    FROM registry.case_terms t
    CROSS JOIN (SELECT nullif(current_setting('app.org_id', true), '') AS org) o
   WHERE t.rental_unit_id = p_unit_id AND o.org IS NOT NULL AND t.state IN ('signing', 'active', 'move_out', 'settling')
     AND registry.org_holds_unit(p_unit_id)
   ORDER BY (t.org_id = o.org) DESC, t.case_id DESC
$$;
REVOKE ALL ON FUNCTION registry.unit_case_facts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unit_case_facts(text) TO app_rw;

-- ============================================================================
-- 自動下架（ADR-0101 決議 7、ADR-0106 決議 9，跨組織）
--
--   a. 租賃或轉租案件送簽（或直接生效）：這個單位的刊登下架，不論是誰刊登的。
--   b. 包租案件送簽：別的組織的刊登下架（屋主把房子租出去了）。同一家業者續約時，它自己的刊登不下架。
--   c. 給刊登權的案件（包租、委託租賃）離開生效中：憑這件案件刊登的刊登下架。包租進入退租中也算。
-- 在案件狀態改變的同一個交易執行。撤回與拒簽不會重新上架，刊登者得再手動發布。
CREATE FUNCTION org.unlist_unit(p_unit_id text, p_reason text, p_at timestamptz, p_only_source_case text, p_except_org text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, org, pg_temp
AS $$
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
  v_row  record;
BEGIN
  FOR v_row IN
    SELECT r.listing_id, r.org_id FROM control.published_listing_routes r
     WHERE r.rental_unit_id = p_unit_id
       AND (p_only_source_case IS NULL OR r.source_case_id = p_only_source_case)
       AND (p_except_org IS NULL OR r.org_id <> p_except_org)
  LOOP
    PERFORM set_config('app.org_id', v_row.org_id, true);
    UPDATE org.listings l SET status = 'unlisted', unlisted_at = p_at, unlisted_reason = p_reason
     WHERE l.id = v_row.listing_id AND l.org_id = v_row.org_id AND l.status = 'published';
  END LOOP;
  PERFORM set_config('app.org_id', v_prev, true);
END
$$;
REVOKE ALL ON FUNCTION org.unlist_unit(text, text, timestamptz, text, text) FROM PUBLIC;

CREATE FUNCTION registry.unlist_on_case_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_before text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.state ELSE 'draft' END;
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
  ELSIF v_before = 'active' AND NEW.case_kind IN ('master_lease', 'letting_mandate') THEN
    PERFORM org.unlist_unit(NEW.rental_unit_id, 'case_ended', NEW.changed_at, NEW.case_id, NULL);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.unlist_on_case_change() FROM PUBLIC;

CREATE TRIGGER case_terms_unlist AFTER INSERT OR UPDATE OF state ON registry.case_terms
  FOR EACH ROW EXECUTE FUNCTION registry.unlist_on_case_change();

-- 包租期滿不改案件狀態（ADR-0016 決議 8），但刊登權在最後一天過後就沒有了。每日的計時器在組織脈絡內呼叫，只處理自己組織的案件。
CREATE FUNCTION registry.unlist_expired_master_lease(p_case_id text, p_now timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_row registry.case_terms;
BEGIN
  FOR v_row IN
    SELECT t.* FROM registry.case_terms t
     WHERE t.case_id = p_case_id AND t.org_id = nullif(current_setting('app.org_id', true), '') AND t.case_kind = 'master_lease'
       AND t.term_end < (p_now AT TIME ZONE 'Asia/Taipei')::date
  LOOP
    PERFORM org.unlist_unit(v_row.rental_unit_id, 'case_ended', p_now, v_row.case_id, NULL);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION registry.unlist_expired_master_lease(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.unlist_expired_master_lease(text, timestamptz) TO app_rw;
