-- #1639：兩份期間重疊的契約幾乎同時送簽時，後到的在寄出邀請前就擋下（ADR-0013 的 #1605 修訂、ADR-0020 補充 1）。
--
-- 為什麼：送簽分兩個交易，中間呼叫簽署服務商。案件在第二個交易才離開草稿、佔住期間（0514）。
--   兩份期間重疊的契約幾乎同時送簽時，兩份都通過第一個交易，兩邊的簽署人都收到邀請，之後才有一份被撤回。
--
-- 做法：送簽的第一個交易寫入「送簽處理中」（org.outbox 的 create_sign_task、sending）時，在同一個交易登記這件案件要佔的期間，
--   叫「暫時佔用」。別的案件送簽、或送簽前檢查時，比對規則把暫時佔用當成已經佔著的期間。
--
-- 這個檔做的事：
--   1. 送簽處理中的時限收成一個數字（org.sending_time_limit），0521 的 org.contract_sending 改用它。
--   2. 物件的鎖收成一個函式（registry.lock_case_properties）：一件案件的全部物件依固定順序上鎖。守衛與暫時佔用共用。
--   3. 暫時佔用的表 registry.case_term_holds，由 org.outbox 的觸發器登記與放開。
--   4. 比對規則仍然只有一份（registry.find_overlapping_terms），改成也讀暫時佔用。
--   5. control.sign_task_reclaims：平台撤回的服務商任務編號，讓之後送來的撤回事件不進人工處理清單。
--
-- 為什麼用 org.outbox 的觸發器，不由應用程式呼叫：判斷、登記與「送簽處理中」一定在同一個交易，線上與紙本走同一條路，
--   呼叫端不能傳別的期間或別的案件。部署時 migration 先於程式上線，舊版程式送簽時也登記，擋下時回同一句說明
--  （23P01 與 DETAIL 和守衛相同，src/lib/case-term-overlap.ts）。
-- 部署當下已經在送簽處理中的列沒有暫時佔用。這種情況由 0514 的守衛在第二個交易擋下，並撤回任務（#1589）。

-- ============================================================================
-- 1. 送簽處理中的時限
--
-- 和 src/lib/signing-module/outbox.ts 的 OUTBOX_STALE_MS 相同，由 overlapping-send-suite.ts 比對。改一邊必須改另一邊。
-- 用 STABLE，不用 IMMUTABLE：IMMUTABLE 的結果會當成常數留在既有連線的執行計畫裡，之後的 migration 改時限時，那些連線仍用舊的。
CREATE FUNCTION org.sending_time_limit() RETURNS interval
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT interval '10 minutes'
$$;
REVOKE ALL ON FUNCTION org.sending_time_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sending_time_limit() TO app_rw;

-- 規則與 0521 相同，只有時限改讀上面的函式。仍然是 VOLATILE（預設）：每次呼叫取新的快照。
CREATE OR REPLACE FUNCTION org.contract_sending(p_org_id text, p_contract_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM org.outbox o
     WHERE o.org_id = p_org_id AND o.subject_type = 'contract' AND o.subject_id = p_contract_id
       AND o.action = 'create_sign_task' AND o.status = 'sending'
       AND o.updated_at > clock_timestamp() - org.sending_time_limit());
END
$$;

-- ============================================================================
-- 2. 物件的鎖
--
-- 鎖住這件案件的全部物件（存續的錨點），和 p_unit_id 的物件。鎖在交易結束時放開。
-- 依鎖的編號排序：委託管理一件案件可以有多個物件，兩件案件各自依不同的順序上鎖會互等。
CREATE FUNCTION registry.lock_case_properties(p_case_id text, p_unit_id text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_key bigint;
BEGIN
  FOR v_key IN
    SELECT DISTINCT hashtextextended('case_terms:property:' || registry.anchor_survivor(u.anchor_id), 0) AS k
      FROM registry.rental_units u
     WHERE u.id IN (SELECT t.rental_unit_id FROM registry.case_terms t WHERE t.case_id = p_case_id UNION ALL SELECT p_unit_id)
     ORDER BY k
  LOOP
    PERFORM pg_advisory_xact_lock(v_key);
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION registry.lock_case_properties(text, text) FROM PUBLIC;

-- ============================================================================
-- 3. 暫時佔用
--
-- 一次送簽在一個租賃單位上一列。只有觸發器寫入，app_rw 沒有任何權限。期間取自這次要送的契約，不是案件上的日期。
-- held_at 跟著 org.outbox 那一列的 updated_at，所以「送簽處理中」與暫時佔用同時過期。過期的列不算，之後由那一列離開 sending 時刪除。
CREATE TABLE registry.case_term_holds (
  outbox_id      text NOT NULL,
  case_id        text NOT NULL,
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  case_kind      text NOT NULL,
  term_start     date NOT NULL,
  -- 沒有迄日代表一直佔著
  term_end       date,
  held_at        timestamptz NOT NULL,
  PRIMARY KEY (outbox_id, rental_unit_id)
);
CREATE INDEX case_term_holds_by_unit ON registry.case_term_holds (rental_unit_id);
REVOKE ALL ON registry.case_term_holds FROM PUBLIC, app_rw;

-- ============================================================================
-- 4. 比對規則（取代 0514 的版本）
--
-- 規則不變，只是「佔著期間的」多了還沒過期的暫時佔用。held 說明是不是暫時佔用，給既有重疊的清單略過。
-- 同一件案件自己的暫時佔用不算（o.case_id <> p_case_id）：重送與第二個交易寫回都不受影響。
-- 已經佔著期間、只改狀態或終點提前的案件不走到這裡（守衛先返回），所以不會被別人的暫時佔用擋下。
-- 取消退租讓終點延後時會走到這裡，延後的那一段也比對暫時佔用：對方的邀請可能已經寄出，
--   放行的話，對方的送簽一定在第二個交易失敗，承租人收到一份馬上被撤回的邀請。
DROP FUNCTION registry.find_overlapping_terms(text, text, text, date, date);
CREATE FUNCTION registry.find_overlapping_terms(p_case_id text, p_case_kind text, p_unit_id text, p_start date, p_end date)
RETURNS TABLE (other_case_id text, rule text, other_unit_id text, overlap_start date, overlap_end date, held boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT o.case_id, k.rule, o.rental_unit_id, lower(x.r), upper(x.r) - 1, o.held
    FROM (
      SELECT t.case_id, t.case_kind, t.rental_unit_id, t.term_start, registry.last_occupied_day(t) AS term_end, false AS held
        FROM registry.case_terms t
       WHERE registry.occupies_term(t.state) AND t.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
      UNION ALL
      SELECT h.case_id, h.case_kind, h.rental_unit_id, h.term_start, h.term_end, true
        FROM registry.case_term_holds h
       WHERE h.held_at > clock_timestamp() - org.sending_time_limit() AND h.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
    ) o
    JOIN registry.rental_units mu ON mu.id = p_unit_id
    JOIN registry.rental_units ou ON ou.id = o.rental_unit_id
    CROSS JOIN LATERAL (
      SELECT registry.occupied_range(o.term_start, o.term_end) * registry.occupied_range(p_start, p_end) AS r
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
   WHERE o.case_id <> p_case_id
     AND k.rule IS NOT NULL
     AND NOT isempty(x.r)
   ORDER BY lower(x.r), o.case_id
$$;
REVOKE ALL ON FUNCTION registry.find_overlapping_terms(text, text, text, date, date) FROM PUBLIC;

-- 擋下的例外，守衛與暫時佔用共用（內容與 0514 相同）：訊息給紀錄看，使用者看到的說明由應用程式從 DETAIL 組。
CREATE FUNCTION registry.refuse_term_overlap(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_noun text := CASE p_case_kind WHEN 'sublease' THEN '轉租' ELSE '租約' END;
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23P01',
    MESSAGE = CASE p_rule
      WHEN 'same_kind' THEN '這個租賃單位在這段期間已經有同一種委託或包租'
      WHEN 'lease_master' THEN '這個租賃單位在這段期間已經有租約或包租，租約與包租的期間不得並存'
      WHEN 'same_unit' THEN format('這個租賃單位在這段期間已經有%s，%s的期間不得重疊', v_noun, v_noun)
      ELSE format('這個物件的%s在這段期間已經有%s，整戶與分租單位的%s期間不得重疊',
                  (SELECT CASE u.unit_type WHEN 'whole' THEN '整戶' ELSE '分租單位' END FROM registry.rental_units u WHERE u.id = p_other_unit_id), v_noun, v_noun)
    END,
    CONSTRAINT = CASE p_rule
      WHEN 'same_kind' THEN 'case_terms_no_overlap'
      WHEN 'lease_master' THEN 'case_terms_lease_master_overlap'
      WHEN 'same_unit' THEN format('case_terms_%s_same_unit_overlap', p_case_kind)
      ELSE format('case_terms_%s_whole_sublet_overlap', p_case_kind)
    END,
    DETAIL = registry.term_overlap_detail(p_case_kind, p_rule, p_other_unit_id, p_start, p_end)::text;
END
$$;
REVOKE ALL ON FUNCTION registry.refuse_term_overlap(text, text, text, date, date) FROM PUBLIC;

-- 守衛（取代 0514 的版本）：什麼時候檢查不變。改成先依固定順序鎖住案件的全部物件，例外由上面的函式丟出。
CREATE OR REPLACE FUNCTION registry.guard_case_term_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_from    date := NEW.term_start;
  v_end     date := registry.last_occupied_day(NEW);
  v_old_end date;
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
  PERFORM registry.lock_case_properties(NEW.case_id, NEW.rental_unit_id);
  SELECT o.* INTO v_hit FROM registry.find_overlapping_terms(NEW.case_id, NEW.case_kind, NEW.rental_unit_id, v_from, v_end) o LIMIT 1;
  IF FOUND THEN
    PERFORM registry.refuse_term_overlap(NEW.case_kind, v_hit.rule, v_hit.other_unit_id, v_hit.overlap_start, v_hit.overlap_end);
  END IF;
  RETURN NEW;
END
$$;

-- 契約欄位裡的日期。空白、格式不符或日期不存在時是空值（和 src/lib/case-store/contract-subscription.ts 的 validDate 相同）。
CREATE FUNCTION registry.contract_date(p_value text) RETURNS date
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF coalesce(p_value, '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RETURN NULL;
  END IF;
  RETURN p_value::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.contract_date(text) FROM PUBLIC;

-- 登記：先鎖物件，再比對，沒有重疊才寫入。有重疊時丟出和守衛相同的例外，送簽的第一個交易回滾，所以不留 outbox 列，也不呼叫服務商。
-- 鎖住之後才比對：每一個陳述式取新的快照，看得到先到的那一件剛提交的登記。
-- 期間的欄位：委託管理與委託租賃是 termStart、termEnd，租賃、包租與轉租是 startDate、endDate。和 contract-subscription.ts 送簽寫回案件時相同，改一邊必須改另一邊。
-- 合約沒有案件、或沒有起日、或迄日早於起日時不佔任何一天，不登記。
-- 讀 org.contracts 受 RLS 限制：寫入 outbox 的交易，app.org_id 必然是這一列的組織。
CREATE FUNCTION registry.hold_case_term() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_case  text;
  v_start date;
  v_end   date;
  v_hit   record;
BEGIN
  SELECT c.case_id,
         registry.contract_date(c.fields ->> CASE WHEN c.contract_type IN ('management', 'letting_mandate') THEN 'termStart' ELSE 'startDate' END),
         registry.contract_date(c.fields ->> CASE WHEN c.contract_type IN ('management', 'letting_mandate') THEN 'termEnd' ELSE 'endDate' END)
    INTO v_case, v_start, v_end
    FROM org.contracts c WHERE c.id = NEW.subject_id AND c.org_id = NEW.org_id;
  IF v_case IS NULL OR isempty(registry.occupied_range(v_start, v_end)) THEN
    RETURN NULL;
  END IF;
  PERFORM registry.lock_case_properties(v_case);
  SELECT mine.case_kind, o.* INTO v_hit
    FROM registry.case_terms mine
    CROSS JOIN LATERAL registry.find_overlapping_terms(mine.case_id, mine.case_kind, mine.rental_unit_id, v_start, v_end) o
   WHERE mine.case_id = v_case AND mine.org_id = NEW.org_id
   ORDER BY o.overlap_start, o.other_case_id
   LIMIT 1;
  IF FOUND THEN
    PERFORM registry.refuse_term_overlap(v_hit.case_kind, v_hit.rule, v_hit.other_unit_id, v_hit.overlap_start, v_hit.overlap_end);
  END IF;
  INSERT INTO registry.case_term_holds (outbox_id, case_id, rental_unit_id, case_kind, term_start, term_end, held_at)
  SELECT NEW.id, mine.case_id, mine.rental_unit_id, mine.case_kind, v_start, v_end, coalesce(NEW.updated_at, clock_timestamp())
    FROM registry.case_terms mine WHERE mine.case_id = v_case AND mine.org_id = NEW.org_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.hold_case_term() FROM PUBLIC;

-- 放開：outbox 列離開 sending（成立、失敗、被拒絕、中斷後清理、待人工處理）或被刪除時，刪掉那一次送簽自己的登記。
-- 用 outbox 列的編號刪，不用案件的編號：中斷的送簽晚回來時，不會放開同一件案件重送之後的登記。
CREATE FUNCTION registry.follow_case_term_hold() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = 'sending' THEN
    UPDATE registry.case_term_holds SET held_at = NEW.updated_at WHERE outbox_id = NEW.id;
  ELSE
    DELETE FROM registry.case_term_holds WHERE outbox_id = OLD.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.follow_case_term_hold() FROM PUBLIC;

CREATE TRIGGER outbox_hold_case_term AFTER INSERT ON org.outbox
  FOR EACH ROW WHEN (NEW.action = 'create_sign_task' AND NEW.subject_type = 'contract' AND NEW.status = 'sending')
  EXECUTE FUNCTION registry.hold_case_term();
CREATE TRIGGER outbox_follow_case_term_hold AFTER UPDATE OR DELETE ON org.outbox
  FOR EACH ROW WHEN (OLD.action = 'create_sign_task' AND OLD.subject_type = 'contract' AND OLD.status = 'sending')
  EXECUTE FUNCTION registry.follow_case_term_hold();

-- 既有重疊的清單（取代 0514 的版本）：只列已經佔著期間的案件，不列暫時佔用。
CREATE OR REPLACE FUNCTION registry.existing_term_overlaps() RETURNS TABLE (case_a text, case_b text, kinds text, overlap_start date, overlap_end date)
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
   WHERE registry.occupies_term(a.state) AND a.case_id < o.other_case_id AND NOT o.held
   ORDER BY 4, 1, 2
$$;

-- ============================================================================
-- 5. 平台撤回的服務商任務
--
-- 平台沒有記下的任務（#1589）撤回之後，服務商會送來撤回事件。那個任務沒有路由列（control.sign_task_routes），
-- 事件會重試到用完，進人工處理清單。這張表記下平台撤回的任務編號，處理事件時查得到就略過。
-- 只略過撤回事件。這些任務的其他事件、不在這張表的編號，照舊進人工處理清單。
-- control 不掛組織 RLS，webhook 沒有組織脈絡也查得到。app_rw 只能讀與新增，不能改、不能刪。
CREATE TABLE control.sign_task_reclaims (
  provider          text NOT NULL CHECK (provider IN ('dottedsign', 'mock', 'paper')),
  provider_task_ref text NOT NULL,
  org_id            text NOT NULL REFERENCES control.orgs (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_task_ref)
);
REVOKE ALL ON control.sign_task_reclaims FROM PUBLIC;
REVOKE ALL ON control.sign_task_reclaims FROM app_rw;
GRANT SELECT, INSERT ON control.sign_task_reclaims TO app_rw;
