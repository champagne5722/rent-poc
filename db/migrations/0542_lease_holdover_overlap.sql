-- 原租約已到期、房子還沒點交歸還時，同一個單位不得再簽給別人（#1705，補充 #1605 的終點規則，規格 #1585「承租人不搬」）
--
-- 為什麼：registry.last_occupied_day（0514）只看租期迄日、終止日與退租點交完成日，不看今天，也不看房子還了沒。
--   案件仍是生效中或退租中、沒有退租點交完成日時，終點一過就不再佔用，送簽前檢查、暫時佔用（0522）與守衛都不擋。
--
-- 規則（只用在租賃對租賃、轉租對轉租，含整戶與分租單位）：
--   1. 還沒歸還（registry.holdover_range）：案件是生效中或退租中，沒有退租點交完成日，終點早於今天（台北）。從終點的隔天起一直佔著，沒有終點。
--      今天還沒過終點時照 0514，所以接在迄日之後的下一份仍能先簽。
--   2. 同一個主辦組織裡，同一位承租人不擋自己（registry.same_tenant）。續約關係（org.case_renewals）只有屋主自租有，代管的租約與轉租續約是另開一件案件，所以比對承租人。
--      別的組織一律擋，填對承租人的 Email 也一樣：不然持有同一個單位的人能用擋或不擋試出原承租人是誰（ADR-0028）。
--   3. 同一個主辦組織裡，同一位承租人在同一個單位已有之後的、簽完的案件時，前一件只佔到後面那一件起日的前一天，接下來由後面那一件決定。
--      沒有這一條，續約生效後仍停在生效中的舊約會一直擋住下一位承租人。中間有空檔時（到期後才補簽），空檔仍然佔著。
--   4. 只有「新佔用」時才看：已經佔著期間的案件改狀態、取消退租，都不因為這條規則被擋（簽完是法律事實）。
-- 出路不變：完成退租點交，或登錄催告後推進到結算中。
-- 委託管理、包租、委託租賃，與租賃對包租的規則不變。
--
-- 三處共用 registry.find_overlapping_terms，所以答案相同。擋下的 DETAIL 多一個 holdover，舊版程式不讀它，仍會說「某日起已經有租約」。
-- registry.last_occupied_day 不改，所以既有案件的終點、取消退租的檢查與既有重疊的清單都不變。

-- ============================================================================
-- 1. 還沒歸還，與同一位承租人

-- 還沒歸還時佔著的那一段：從終點的隔天起，沒有迄日；同一位承租人已有之後簽完的案件時，到那一件起日的前一天。不算還沒歸還時是空的。
-- 終點早於起租日時（起租前就終止），承租人沒有住進去，不算還沒歸還。
-- 之後的案件只看同一個主辦組織的：別的組織先簽好的案件不影響這裡的答案，所以試不出兩邊的承租人是不是同一位。
-- 今天讀 control.clock_now()：網站一律是資料庫時間，只有種子能撥。
CREATE FUNCTION registry.holdover_range(t registry.case_terms) RETURNS daterange
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
    WHEN NOT coalesce(
      t.case_kind IN ('lease', 'sublease') AND t.state IN ('active', 'move_out') AND t.handed_back_on IS NULL
      AND registry.last_occupied_day(t) >= t.term_start
      AND registry.last_occupied_day(t) < (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date, false) THEN 'empty'::daterange
    ELSE (
      -- 之後的案件已經走完點交或催告：房子還了，前一件也不再佔著
      SELECT CASE WHEN coalesce(bool_or(n.handed_back_on IS NOT NULL OR n.state IN ('settling', 'closed')), false) THEN 'empty'::daterange
                  ELSE registry.occupied_range(registry.last_occupied_day(t) + 1, min(n.term_start) - 1) END
        FROM registry.case_terms n
        JOIN registry.rental_units nu ON nu.id = n.rental_unit_id
        JOIN registry.rental_units tu ON tu.id = t.rental_unit_id
       WHERE n.rental_unit_id IN (SELECT registry.same_property_units(t.rental_unit_id))
         AND (n.rental_unit_id = t.rental_unit_id OR (nu.unit_type = 'whole' AND tu.unit_type = 'whole'))
         AND n.case_id <> t.case_id AND n.case_kind = t.case_kind AND n.org_id = t.org_id
         -- 簽完的才算。起租前就終止的不算，它沒有接手
         AND n.state IN ('active', 'move_out', 'settling', 'closed')
         AND n.term_start > t.term_start
         AND NOT isempty(registry.occupied_range(n.term_start, registry.last_occupied_day(n)))
         AND EXISTS (SELECT 1 FROM registry.case_lessee_parties a JOIN registry.case_lessee_parties b ON b.party_id = a.party_id
                      WHERE a.case_id = t.case_id AND b.case_id = n.case_id))
    END
$$;
REVOKE ALL ON FUNCTION registry.holdover_range(registry.case_terms) FROM PUBLIC;

-- 正要送簽的 p_case_id，承租人和 p_other_case_id 現在的承租人是不是同一人。只比對同一個主辦組織、而且這個組織還在經手的案件。
-- 別的組織（或已經交出去）的案件一律回 false，不管填的 Email 對不對。
-- 送簽前承租人還不是案件成員，所以讀案件目前契約的乙方 Email（寫法同 src/lib/party-email.ts），再加上這件案件自己的更正紀錄。
-- 讀 org.contracts 受 RLS 限制：送簽前檢查、暫時佔用與守衛的交易，app.org_id 都是 p_case_id 所在的組織。讀不到時當成不同人。
CREATE FUNCTION registry.same_tenant(p_case_id text, p_other_case_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.contracts c
      JOIN control.parties p ON p.email = lower(btrim(c.fields ->> 'tenantEmail'))
      JOIN registry.case_lessee_parties o ON o.case_id = p_other_case_id
     WHERE c.org_id = current_setting('app.org_id', true)
       AND c.id = org.case_contract_id(current_setting('app.org_id', true), p_case_id)
       AND EXISTS (SELECT 1 FROM registry.case_terms t WHERE t.case_id = p_other_case_id AND t.org_id = c.org_id AND NOT org.formerly_handled(t.org_id, t.case_id))
       AND (o.party_id = p.id
            OR (EXISTS (SELECT 1 FROM registry.case_lessee_parties m WHERE m.case_id = p_case_id AND m.party_id = p.id)
                AND EXISTS (SELECT 1 FROM registry.case_lessee_parties m WHERE m.case_id = p_case_id AND m.party_id = o.party_id))))
$$;
REVOKE ALL ON FUNCTION registry.same_tenant(text, text) FROM PUBLIC;

-- ============================================================================
-- 2. 比對規則（取代 0534 的版本）
--
-- 原本的重疊照舊，欄位與順序不變。多一種：期間沒有重疊，但對方還沒歸還，holdover 是 true。
-- 原本的重疊排在前面。p_with_holdover 是 false 時不算還沒歸還的（既有重疊的清單用）。
DROP FUNCTION registry.find_overlapping_terms(text, text, text, date, date);
CREATE FUNCTION registry.find_overlapping_terms(p_case_id text, p_case_kind text, p_unit_id text, p_start date, p_end date, p_with_holdover boolean DEFAULT true)
RETURNS TABLE (other_case_id text, rule text, other_unit_id text, overlap_start date, overlap_end date, held boolean, holdover boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT o.case_id, k.rule, o.rental_unit_id, lower(y.r),
         -- 這個組織經手過、今天不再經手的案件，重疊的迄日回空的（0534）
         CASE WHEN NOT org.formerly_handled(o.org_id, o.case_id) THEN upper(y.r) - 1 END, o.held, y.holdover
    FROM (
      SELECT t.org_id, t.case_id, t.case_kind, t.rental_unit_id, t.term_start, registry.last_occupied_day(t) AS term_end, false AS held, t AS term
        FROM registry.case_terms t
       WHERE registry.occupies_term(t.state) AND t.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
      UNION ALL
      SELECT (SELECT t.org_id FROM registry.case_terms t WHERE t.case_id = h.case_id LIMIT 1), h.case_id, h.case_kind, h.rental_unit_id, h.term_start, h.term_end, true, NULL
        FROM registry.case_term_holds h
       WHERE h.held_at > clock_timestamp() - org.sending_time_limit() AND h.rental_unit_id IN (SELECT registry.same_property_units(p_unit_id))
    ) o
    JOIN registry.rental_units mu ON mu.id = p_unit_id
    JOIN registry.rental_units ou ON ou.id = o.rental_unit_id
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
    CROSS JOIN LATERAL (
      SELECT registry.occupied_range(o.term_start, o.term_end) * registry.occupied_range(p_start, p_end) AS r
    ) x
    CROSS JOIN LATERAL (
      SELECT x.r, false AS holdover WHERE NOT isempty(x.r)
      UNION ALL
      SELECT z.r, true
        FROM (SELECT registry.holdover_range(o.term) * registry.occupied_range(p_start, p_end) AS r
               WHERE p_with_holdover AND isempty(x.r) AND NOT o.held AND k.rule IN ('same_unit', 'whole_sublet')) z
       WHERE NOT isempty(z.r) AND NOT registry.same_tenant(p_case_id, o.case_id)
    ) y
   WHERE o.case_id <> p_case_id
     AND k.rule IS NOT NULL
   ORDER BY y.holdover, lower(y.r), o.case_id
$$;
REVOKE ALL ON FUNCTION registry.find_overlapping_terms(text, text, text, date, date, boolean) FROM PUBLIC;

-- 給應用程式組說明的內容（取代 0514 的版本）。還沒歸還時多 holdover: true，迄日是空的：對方何時搬走沒有人知道。
-- 其他欄位不變，仍然不含案件編號、組織與當事人，也不說是到期還是提前終止（結束的種類不給後手看，#1585）。
DROP FUNCTION registry.term_overlap_detail(text, text, text, date, date);
CREATE FUNCTION registry.term_overlap_detail(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date, p_holdover boolean) RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT jsonb_build_object('case_kind', p_case_kind, 'rule', p_rule)
         || CASE WHEN p_rule IN ('same_unit', 'whole_sublet') THEN jsonb_build_object(
           'occupied_by', CASE u.unit_type WHEN 'whole' THEN 'whole_unit' ELSE 'sublet_unit' END,
           'unit_label', CASE u.unit_type WHEN 'sublet' THEN coalesce(u.label, u.suffix) END,
           'start', to_char(p_start, 'YYYY-MM-DD'),
           'end', CASE WHEN NOT p_holdover THEN to_char(p_end, 'YYYY-MM-DD') END) ELSE '{}'::jsonb END
         || CASE WHEN p_holdover THEN '{"holdover": true}'::jsonb ELSE '{}'::jsonb END
    FROM registry.rental_units u WHERE u.id = p_other_unit_id
$$;
REVOKE ALL ON FUNCTION registry.term_overlap_detail(text, text, text, date, date, boolean) FROM PUBLIC;

-- 擋下的例外（取代 0522 的版本）：約束名稱不變，還沒歸還時訊息不同。
DROP FUNCTION registry.refuse_term_overlap(text, text, text, date, date);
CREATE FUNCTION registry.refuse_term_overlap(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date, p_holdover boolean) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_noun text := CASE p_case_kind WHEN 'sublease' THEN '轉租' ELSE '租約' END;
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23P01',
    MESSAGE = CASE
      WHEN p_holdover THEN format('原%s已到期或終止，房子還沒點交歸還，同一個單位不得再簽給別人', v_noun)
      WHEN p_rule = 'same_kind' THEN '這個租賃單位在這段期間已經有同一種委託或包租'
      WHEN p_rule = 'lease_master' THEN '這個租賃單位在這段期間已經有租約或包租，租約與包租的期間不得並存'
      WHEN p_rule = 'same_unit' THEN format('這個租賃單位在這段期間已經有%s，%s的期間不得重疊', v_noun, v_noun)
      ELSE format('這個物件的%s在這段期間已經有%s，整戶與分租單位的%s期間不得重疊',
                  (SELECT CASE u.unit_type WHEN 'whole' THEN '整戶' ELSE '分租單位' END FROM registry.rental_units u WHERE u.id = p_other_unit_id), v_noun, v_noun)
    END,
    CONSTRAINT = CASE p_rule
      WHEN 'same_kind' THEN 'case_terms_no_overlap'
      WHEN 'lease_master' THEN 'case_terms_lease_master_overlap'
      WHEN 'same_unit' THEN format('case_terms_%s_same_unit_overlap', p_case_kind)
      ELSE format('case_terms_%s_whole_sublet_overlap', p_case_kind)
    END,
    DETAIL = registry.term_overlap_detail(p_case_kind, p_rule, p_other_unit_id, p_start, p_end, p_holdover)::text;
END
$$;
REVOKE ALL ON FUNCTION registry.refuse_term_overlap(text, text, text, date, date, boolean) FROM PUBLIC;

-- ============================================================================
-- 3. 三處改用新的欄位

-- 守衛（取代 0522 的版本）：什麼時候檢查不變。已經佔著期間的案件（取消退租讓終點延後）不看還沒歸還。
CREATE OR REPLACE FUNCTION registry.guard_case_term_overlap() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_from     date := NEW.term_start;
  v_end      date := registry.last_occupied_day(NEW);
  v_old_end  date;
  v_occupied boolean := TG_OP = 'UPDATE' AND registry.occupies_term(OLD.state);
  v_hit      record;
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
  IF v_occupied AND NEW.term_start IS NOT DISTINCT FROM OLD.term_start THEN
    v_old_end := registry.last_occupied_day(OLD);
    IF v_old_end IS NULL OR v_end <= v_old_end THEN
      RETURN NEW;
    END IF;
    v_from := greatest(NEW.term_start, v_old_end + 1);
  END IF;
  PERFORM registry.lock_case_properties(NEW.case_id, NEW.rental_unit_id);
  SELECT o.* INTO v_hit FROM registry.find_overlapping_terms(NEW.case_id, NEW.case_kind, NEW.rental_unit_id, v_from, v_end) o
   WHERE NOT (o.holdover AND v_occupied) LIMIT 1;
  IF FOUND THEN
    PERFORM registry.refuse_term_overlap(NEW.case_kind, v_hit.rule, v_hit.other_unit_id, v_hit.overlap_start, v_hit.overlap_end, v_hit.holdover);
  END IF;
  RETURN NEW;
END
$$;

-- 送簽時的暫時佔用（取代 0522 的版本）：只多帶 holdover。
CREATE OR REPLACE FUNCTION registry.hold_case_term() RETURNS trigger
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
   ORDER BY o.holdover, o.overlap_start, o.other_case_id
   LIMIT 1;
  IF FOUND THEN
    PERFORM registry.refuse_term_overlap(v_hit.case_kind, v_hit.rule, v_hit.other_unit_id, v_hit.overlap_start, v_hit.overlap_end, v_hit.holdover);
  END IF;
  INSERT INTO registry.case_term_holds (outbox_id, case_id, rental_unit_id, case_kind, term_start, term_end, held_at)
  SELECT NEW.id, mine.case_id, mine.rental_unit_id, mine.case_kind, v_start, v_end, coalesce(NEW.updated_at, clock_timestamp())
    FROM registry.case_terms mine WHERE mine.case_id = v_case AND mine.org_id = NEW.org_id;
  RETURN NULL;
END
$$;

-- 送簽前檢查（取代 0534 的版本）：只多帶 holdover。
CREATE OR REPLACE FUNCTION registry.case_term_overlap(p_case_id text, p_term_start date, p_term_end date) RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT registry.term_overlap_detail(mine.case_kind, o.rule, o.other_unit_id, o.overlap_start, o.overlap_end, o.holdover)
    FROM registry.case_terms mine
    CROSS JOIN LATERAL registry.find_overlapping_terms(mine.case_id, mine.case_kind, mine.rental_unit_id, p_term_start, p_term_end) o
   WHERE mine.case_id = p_case_id AND mine.org_id = nullif(current_setting('app.org_id', true), '')
     AND NOT org.is_handed_over('case', mine.case_id)
   ORDER BY o.holdover, o.overlap_start, o.other_case_id
   LIMIT 1
$$;

-- 既有重疊的清單（取代 0522 的版本）：意思不變，只列期間真的重疊的，不列還沒歸還的。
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
    CROSS JOIN LATERAL registry.find_overlapping_terms(a.case_id, a.case_kind, a.rental_unit_id, a.term_start, registry.last_occupied_day(a), false) o
   WHERE registry.occupies_term(a.state) AND a.case_id < o.other_case_id AND NOT o.held
   ORDER BY 4, 1, 2
$$;

-- ============================================================================
-- 4. 印出部署當下算「還沒歸還」的件數

-- 部署紀錄是公開的，所以只印筆數與類別。要知道是哪幾件，由有權限的人在資料庫查：
-- SELECT DISTINCT case_id FROM registry.case_terms t WHERE registry.holdover_range(t) @> (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date
DO $$
DECLARE
  v_row record;
BEGIN
  FOR v_row IN
    SELECT k.kind, k.label, (SELECT count(DISTINCT t.case_id) FROM registry.case_terms t WHERE t.case_kind = k.kind AND registry.holdover_range(t) @> (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date) AS n
      FROM (VALUES ('lease', '租賃'), ('sublease', '轉租')) AS k (kind, label)
  LOOP
    RAISE NOTICE '已到期或終止、還沒點交歸還的%案件 % 件，完成點交或推進到結算中之前，同一個單位不能簽給別人', v_row.label, v_row.n;
  END LOOP;
END
$$;
