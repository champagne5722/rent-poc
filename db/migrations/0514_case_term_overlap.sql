-- 同一個單位的租約或轉租期間重疊時，送簽前擋下（#1605，規格 #1585「期間重疊」）
--
-- 為什麼：0311、0326、0430 只比對委託管理、包租、委託租賃的同一種案件，租賃與包租，以及整戶與分租單位的轉租。
--   同一個單位能簽兩份期間重疊的租約，或兩份期間重疊的轉租，兩位承租人會拿著同一段期間的契約。
--   另外，佔用期間的終點一律取租期迄日，提前終止或已經點交之後，後面的期間仍被佔住。
--
-- 這個檔做的事：
--   1. 鏡像 registry.case_terms 多兩欄：終止日與退租點交完成日。由觸發器維護，應用程式不寫。
--   2. 期間的終點：租期迄日、終止日、退租點交完成日中最早的一天（含當天）。委託管理與委託租賃沒有後兩個日期，終點不變。
--   3. 比對規則收成一份（registry.find_overlapping_terms），守衛、送簽前檢查與既有重疊的清單共用：
--        same_kind     委託管理、包租、委託租賃：同一個單位、同一種（0311，不變）。
--        lease_master  租賃與包租：同一個單位（0326，不變）。
--        same_unit     租賃對租賃、轉租對轉租：同一個單位（新）。同一個物件的整戶算同一個單位：
--                      重複登錄的錨點合併後，同一個物件會有兩個整戶單位，實際上是同一間房子。
--        whole_sublet  租賃對租賃（新）、轉租對轉租（0430）：整戶與分租單位。分租單位彼此不比對。
--   4. 三個守衛合成一個（registry.guard_case_term_overlap），鎖整個物件，兩件同時送簽時只有一件成功。
--   5. 既有重疊的清單 registry.existing_term_overlaps。補資料與印出筆數在 0515。不改既有的案件資料，只有新的送簽才擋。
--
-- 佔著期間的狀態不變：簽署中、生效中、退租中、結算中。草稿不佔。沒有起日的列不比對。
-- 只檢查「新佔用的那一段」：剛離開草稿時檢查整段；已經佔著期間、只改狀態或終點提前時不檢查（簽完是法律事實，不得被擋下）；
--   終點延後時（取消退租）只檢查延後的那一段。
-- 部署時 migration 先於流量切換，所以 registry.case_term_conflict 與 case_term_available 的簽章與回傳值維持 0430 的樣子，舊版程式照常運作。

-- ============================================================================
-- 1. 鏡像的兩個日期
ALTER TABLE registry.case_terms
  -- 提前終止的終止日（最近一次發起退租的事件）。取消退租後是空值
  ADD COLUMN terminated_on  date,
  -- 退租點交完成日（台北日期）：承租人都確認，或視為完成
  ADD COLUMN handed_back_on date;

-- 佔著期間的狀態與最後一天，各只寫在這裡。
CREATE FUNCTION registry.occupies_term(p_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_state IN ('signing', 'active', 'move_out', 'settling')
$$;
REVOKE ALL ON FUNCTION registry.occupies_term(text) FROM PUBLIC;

CREATE FUNCTION registry.last_occupied_day(t registry.case_terms) RETURNS date
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT least(t.term_end, t.terminated_on, t.handed_back_on)
$$;
REVOKE ALL ON FUNCTION registry.last_occupied_day(registry.case_terms) FROM PUBLIC;

-- 佔著期間的日期範圍，頭尾都含。沒有起日、或終點早於起日時是空的範圍，不佔任何一天，也不會出現日期範圍的錯誤。
-- 沒有終點代表一直佔著。
CREATE FUNCTION registry.occupied_range(p_start date, p_end date) RETURNS daterange
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN p_start IS NULL OR p_end < p_start THEN 'empty'::daterange ELSE daterange(p_start, p_end, '[]') END
$$;
REVOKE ALL ON FUNCTION registry.occupied_range(date, date) FROM PUBLIC;

-- 發起退租事件裡的終止日。不是提前終止、沒有日期、或日期不存在時是空值（和 src/lib/case-ledger/terminate.ts 的 getTerminationDate 相同）。
CREATE FUNCTION registry.termination_date_of(p_payload jsonb) RETURNS date
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_payload ->> 'endReason' IS DISTINCT FROM 'early_termination' OR coalesce(p_payload ->> 'terminationDate', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN (p_payload ->> 'terminationDate')::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.termination_date_of(jsonb) FROM PUBLIC;

-- 發起與取消退租：寫入或清掉終止日。取消退租讓終點延後，守衛在這裡檢查延後的那一段。
CREATE FUNCTION registry.mirror_case_termination() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  UPDATE registry.case_terms t
     SET terminated_on = CASE NEW.type WHEN 'move_out_started' THEN registry.termination_date_of(NEW.payload) END
   WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id AND t.case_kind IN ('lease', 'sublease', 'master_lease');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_case_termination() FROM PUBLIC;

CREATE TRIGGER case_events_mirror_termination AFTER INSERT ON org.case_events
  FOR EACH ROW WHEN (NEW.type IN ('move_out_started', 'move_out_cancelled') AND NEW.from_state IS DISTINCT FROM NEW.to_state)
  EXECUTE FUNCTION registry.mirror_case_termination();

-- 退租點交完成：寫入完成日。完成之後不能取消退租，所以不會清掉。
CREATE FUNCTION registry.mirror_case_handed_back() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  UPDATE registry.case_terms t
     SET handed_back_on = (CASE NEW.state WHEN 'confirmed' THEN NEW.confirmed_at ELSE NEW.deemed_completed_at END AT TIME ZONE 'Asia/Taipei')::date
   WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id AND t.case_kind IN ('lease', 'sublease', 'master_lease');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_case_handed_back() FROM PUBLIC;

CREATE TRIGGER inspection_records_mirror_handed_back AFTER INSERT OR UPDATE OF state ON org.inspection_records
  FOR EACH ROW WHEN (NEW.kind = 'move_out' AND NEW.state IN ('confirmed', 'deemed_completed'))
  EXECUTE FUNCTION registry.mirror_case_handed_back();

-- 其餘標的照同一件案件的既有鏡像列補上（取代 0311 的版本，多抄兩個日期）。
CREATE OR REPLACE FUNCTION registry.sync_case_target_terms() RETURNS trigger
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
    INSERT INTO registry.case_terms (case_id, rental_unit_id, org_id, case_kind, state, term_start, term_end, terminated_on, handed_back_on, changed_at)
    SELECT t.case_id, NEW.rental_unit_id, t.org_id, t.case_kind, t.state, t.term_start, t.term_end, t.terminated_on, t.handed_back_on, t.changed_at
      FROM registry.case_terms t WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id LIMIT 1
    ON CONFLICT (case_id, rental_unit_id) DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;

-- ============================================================================
-- 2. 比對規則，只寫在這裡
--
-- 這一種案件在這個單位上佔 p_start 到 p_end 時，和哪些佔著期間的案件重疊。最早的重疊在前。
-- 誰能呼叫：只有這個檔的函式。app_rw 沒有執行權限：回傳含別的組織的案件編號。
CREATE FUNCTION registry.find_overlapping_terms(p_case_id text, p_case_kind text, p_unit_id text, p_start date, p_end date)
RETURNS TABLE (other_case_id text, rule text, other_unit_id text, overlap_start date, overlap_end date)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT o.case_id, k.rule, o.rental_unit_id, lower(x.r), upper(x.r) - 1
    FROM registry.case_terms o
    JOIN registry.rental_units mu ON mu.id = p_unit_id
    JOIN registry.rental_units ou ON ou.id = o.rental_unit_id
    CROSS JOIN LATERAL (
      SELECT registry.occupied_range(o.term_start, registry.last_occupied_day(o)) * registry.occupied_range(p_start, p_end) AS r
    ) x
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN p_case_kind IN ('lease', 'sublease') AND o.case_kind = p_case_kind THEN
                 CASE WHEN o.rental_unit_id = p_unit_id OR (mu.unit_type = 'whole' AND ou.unit_type = 'whole') THEN 'same_unit'
                      WHEN mu.unit_type <> ou.unit_type THEN 'whole_sublet' END
               WHEN o.rental_unit_id <> p_unit_id THEN NULL
               WHEN o.case_kind = p_case_kind THEN 'same_kind'
               WHEN (p_case_kind, o.case_kind) IN (('lease', 'master_lease'), ('master_lease', 'lease')) THEN 'lease_master'
             END AS rule
    ) k
   WHERE o.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
     AND o.case_id <> p_case_id
     AND registry.occupies_term(o.state)
     AND k.rule IS NOT NULL
     AND NOT isempty(x.r)
   ORDER BY lower(x.r), o.case_id
$$;
REVOKE ALL ON FUNCTION registry.find_overlapping_terms(text, text, text, date, date) FROM PUBLIC;

-- 給應用程式組說明的內容（src/lib/case-term-overlap.ts 的 CaseTermOverlap）。守衛的 DETAIL 與送簽前檢查回同一種，所以說明是同一句。
-- 兩份租約或兩份轉租：案件種類、規則、整戶或分租單位、分租單位的房號與重疊的期間。不含案件編號、組織與當事人。
-- same_kind 與 lease_master 的說明用不到期間與單位，對方又可能是別的組織，所以只回案件種類與規則。
CREATE FUNCTION registry.term_overlap_detail(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date) RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT jsonb_build_object('case_kind', p_case_kind, 'rule', p_rule)
         || CASE WHEN p_rule IN ('same_unit', 'whole_sublet') THEN jsonb_build_object(
           'occupied_by', CASE u.unit_type WHEN 'whole' THEN 'whole_unit' ELSE 'sublet_unit' END,
           'unit_label', CASE u.unit_type WHEN 'sublet' THEN coalesce(u.label, u.suffix) END,
           'start', to_char(p_start, 'YYYY-MM-DD'),
           'end', to_char(p_end, 'YYYY-MM-DD')) ELSE '{}'::jsonb END
    FROM registry.rental_units u WHERE u.id = p_other_unit_id
$$;
REVOKE ALL ON FUNCTION registry.term_overlap_detail(text, text, text, date, date) FROM PUBLIC;

-- ============================================================================
-- 3. 守衛（取代 0311 的版本，合併 0326 與 0430 的兩個守衛）
--
-- 鎖整個物件（存續的錨點）：整戶與分租單位同時送簽時一定排在一起，後到的看得到先到的。
-- 約束名稱沿用原本三個，租賃與轉租的新規則各有自己的名稱。訊息給紀錄看，使用者看到的說明由應用程式從 DETAIL 組。
DROP TRIGGER case_terms_lease_master_overlap ON registry.case_terms;
DROP TRIGGER case_terms_sublease_whole_sublet_overlap ON registry.case_terms;
DROP FUNCTION registry.guard_lease_master_overlap();
DROP FUNCTION registry.guard_sublease_whole_sublet_overlap();

CREATE OR REPLACE FUNCTION registry.guard_case_term_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_from    date := NEW.term_start;
  v_end     date := registry.last_occupied_day(NEW);
  v_old_end date;
  v_noun    text := CASE NEW.case_kind WHEN 'sublease' THEN '轉租' ELSE '租約' END;
  v_hit     record;
BEGIN
  IF NOT registry.occupies_term(NEW.state) OR NEW.term_start IS NULL THEN
    RETURN NEW;
  END IF;
  -- 鏡像每次跟著案件更新都會補寫一次（INSERT ... ON CONFLICT DO NOTHING，0311），BEFORE INSERT 照樣觸發。
  -- 這一列已經存在時那次寫入什麼都不做，期間的改變由 UPDATE 那一次檢查
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM registry.case_terms x WHERE x.case_id = NEW.case_id AND x.rental_unit_id = NEW.rental_unit_id) THEN
    RETURN NEW;
  END IF;
  -- 已經佔著期間、起日不變：終點提前或不變時不檢查，延後時只檢查延後的那一段
  IF TG_OP = 'UPDATE' AND registry.occupies_term(OLD.state) AND NEW.term_start IS NOT DISTINCT FROM OLD.term_start THEN
    v_old_end := registry.last_occupied_day(OLD);
    IF v_old_end IS NULL OR v_end <= v_old_end THEN
      RETURN NEW;
    END IF;
    v_from := greatest(NEW.term_start, v_old_end + 1);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('case_terms:property:' || registry.anchor_survivor(u.anchor_id), 0))
     FROM registry.rental_units u WHERE u.id = NEW.rental_unit_id;
  SELECT o.* INTO v_hit FROM registry.find_overlapping_terms(NEW.case_id, NEW.case_kind, NEW.rental_unit_id, v_from, v_end) o LIMIT 1;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '23P01',
    MESSAGE = CASE v_hit.rule
      WHEN 'same_kind' THEN '這個租賃單位在這段期間已經有同一種委託或包租'
      WHEN 'lease_master' THEN '這個租賃單位在這段期間已經有租約或包租，租約與包租的期間不得並存'
      WHEN 'same_unit' THEN format('這個租賃單位在這段期間已經有%s，%s的期間不得重疊', v_noun, v_noun)
      ELSE format('這個物件的%s在這段期間已經有%s，整戶與分租單位的%s期間不得重疊',
                  (SELECT CASE u.unit_type WHEN 'whole' THEN '整戶' ELSE '分租單位' END FROM registry.rental_units u WHERE u.id = v_hit.other_unit_id), v_noun, v_noun)
    END,
    CONSTRAINT = CASE v_hit.rule
      WHEN 'same_kind' THEN 'case_terms_no_overlap'
      WHEN 'lease_master' THEN 'case_terms_lease_master_overlap'
      WHEN 'same_unit' THEN format('case_terms_%s_same_unit_overlap', NEW.case_kind)
      ELSE format('case_terms_%s_whole_sublet_overlap', NEW.case_kind)
    END,
    DETAIL = registry.term_overlap_detail(NEW.case_kind, v_hit.rule, v_hit.other_unit_id, v_hit.overlap_start, v_hit.overlap_end)::text;
END
$$;

-- ============================================================================
-- 4. 送簽前先問：這件案件用這段期間送簽，會和誰重疊
--
-- 誰能呼叫：app_rw，在組織脈絡內，只看呼叫者組織自己的案件，其他案件一律回空值。
-- 回什麼：沒有重疊是空值；有重疊時是最早的那一段，內容見 registry.term_overlap_detail。不說是哪一家或哪一件案件。
CREATE FUNCTION registry.case_term_overlap(p_case_id text, p_term_start date, p_term_end date) RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.term_overlap_detail(mine.case_kind, o.rule, o.other_unit_id, o.overlap_start, o.overlap_end)
    FROM registry.case_terms mine
    CROSS JOIN LATERAL registry.find_overlapping_terms(mine.case_id, mine.case_kind, mine.rental_unit_id, p_term_start, p_term_end) o
   WHERE mine.case_id = p_case_id AND mine.org_id = nullif(current_setting('app.org_id', true), '')
   ORDER BY o.overlap_start, o.other_case_id
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.case_term_overlap(text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_term_overlap(text, date, date) TO app_rw;

-- 衝突的種類（取代 0430 的版本）：改問同一份規則，回傳值不變。租賃對租賃、轉租對轉租的同一個單位回 same_kind。
-- 部署期間的舊版程式用它，registry.case_term_available（0430）包著它。
CREATE OR REPLACE FUNCTION registry.case_term_conflict(p_case_id text, p_term_start date, p_term_end date) RETURNS text
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE c.o ->> 'rule'
           WHEN 'same_unit' THEN 'same_kind'
           WHEN 'whole_sublet' THEN CASE c.o ->> 'occupied_by' WHEN 'whole_unit' THEN 'whole_unit_sublet' ELSE 'sublet_unit_sublet' END
           ELSE c.o ->> 'rule'
         END
    FROM (SELECT registry.case_term_overlap(p_case_id, p_term_start, p_term_end) AS o) c
$$;

-- ============================================================================
-- 5. 既有重疊的清單
--
-- 每一對案件一列。誰能呼叫：只有 app_owner（0515、有權限的人在資料庫查、測試），app_rw 沒有執行權限：回傳含別的組織的案件編號。
CREATE FUNCTION registry.existing_term_overlaps() RETURNS TABLE (case_a text, case_b text, kinds text, overlap_start date, overlap_end date)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT DISTINCT a.case_id, o.other_case_id,
         CASE o.rule
           WHEN 'lease_master' THEN '租賃與包租'
           WHEN 'whole_sublet' THEN CASE a.case_kind WHEN 'lease' THEN '租賃，整戶與分租單位' ELSE '轉租，整戶與分租單位' END
           ELSE CASE a.case_kind WHEN 'lease' THEN '租賃與租賃' WHEN 'sublease' THEN '轉租與轉租' WHEN 'management' THEN '委託管理'
                                 WHEN 'master_lease' THEN '包租' ELSE '委託租賃' END
         END,
         o.overlap_start, o.overlap_end
    FROM registry.case_terms a
    CROSS JOIN LATERAL registry.find_overlapping_terms(a.case_id, a.case_kind, a.rental_unit_id, a.term_start, registry.last_occupied_day(a)) o
   WHERE registry.occupies_term(a.state) AND a.case_id < o.other_case_id
   ORDER BY 4, 1, 2
$$;
REVOKE ALL ON FUNCTION registry.existing_term_overlaps() FROM PUBLIC;
