-- 租賃與包租之間、包租與包租之間，房子還沒點交歸還時也不得再簽新的一份（#1710，延伸 #1705 的 0542）
--
-- 為什麼：0542 的「還沒歸還」只用在租賃對租賃、轉租對轉租。租約到期、承租人還沒搬走，屋主能把同一個單位包租給業者；
--   包租到期、業者還沒點交歸還，屋主能把同一個單位租給別人，或包租給另一家業者。
--
-- 這個檔沿用 0542 的同一份規則，只放寬適用的案件種類，不另寫一套：
--   1. 還沒歸還（registry.holdover_range）：多算包租案件。條件與區間和租賃相同，續約中間的空檔仍然佔著。
--   2. 同一方不擋自己（registry.same_tenant）：包租的承租方是包租業者，也就是主辦組織，所以同一個主辦組織的兩件包租是同一家業者。
--      一律要同一種案件。租賃與包租的承租方不同，互相之間沒有例外。別的組織一律擋，和 0542 相同。
--   3. 比對（registry.find_overlapping_terms）：還沒歸還時，租賃與包租、包租與包租也看整戶與分租單位，分租單位彼此不比對，和 0514 的租賃相同。
--      期間真的重疊的比對不變：這兩種仍只看同一個單位。
-- 三處（送簽前檢查、暫時佔用、守衛）的函式不改，它們都問同一份規則。已經佔著期間的案件不因為這條規則被擋（0542 的守衛）。
-- 不變：委託管理、委託租賃；包租與它底下的轉租不互相比對；包租結束不結束轉租（ADR-0104 決議 4）。
-- 出路用現有的：完成退租點交、登錄催告後推進到結算中，或期滿的包租由屋主結束此案件（案件變成已結案，不再佔著期間）。
-- 取代函式會保留 0542 撤銷過的權限，這裡照慣例再寫一次 REVOKE，避免以後改成先刪再建時漏掉。
-- 不改任何既有案件。函式的簽章不變，所以部署時舊版程式照常運作：它讀不到新的說明，仍會說「已經有包租」。

-- ============================================================================
-- 1. 還沒歸還，與同一方

-- 取代 0542 的版本：多算包租。包租之後的案件不必比對承租人，同一個主辦組織就是同一家業者。其他說明見 0542。
CREATE OR REPLACE FUNCTION registry.holdover_range(t registry.case_terms) RETURNS daterange
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
    WHEN NOT coalesce(
      t.case_kind IN ('lease', 'sublease', 'master_lease') AND t.state IN ('active', 'move_out') AND t.handed_back_on IS NULL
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
         AND (t.case_kind = 'master_lease'
              OR EXISTS (SELECT 1 FROM registry.case_lessee_parties a JOIN registry.case_lessee_parties b ON b.party_id = a.party_id
                          WHERE a.case_id = t.case_id AND b.case_id = n.case_id)))
    END
$$;
REVOKE ALL ON FUNCTION registry.holdover_range(registry.case_terms) FROM PUBLIC;

-- 正要送簽的 p_case_id，承租方和 p_other_case_id 現在的承租方是不是同一方（取代 0542 的版本）。
-- 只比對同一種案件、同一個主辦組織、而且這個組織還在經手的案件，其他一律回 false。
--   包租：承租方是主辦組織自己，所以到這裡就是同一家業者。不看契約上的 Email。
--   租賃與轉租：比對承租人，和 0542 相同。送簽前承租人還不是案件成員，所以讀案件目前契約的乙方 Email，再加上這件案件自己的更正紀錄。
CREATE OR REPLACE FUNCTION registry.same_tenant(p_case_id text, p_other_case_id text) RETURNS boolean
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.case_terms mine
      JOIN registry.case_terms t ON t.case_id = p_other_case_id AND t.org_id = mine.org_id AND t.case_kind = mine.case_kind
     WHERE mine.case_id = p_case_id AND mine.org_id = current_setting('app.org_id', true)
       AND NOT org.formerly_handled(t.org_id, t.case_id)
       AND (mine.case_kind = 'master_lease' OR EXISTS (
         SELECT 1 FROM org.contracts c
           JOIN control.parties p ON p.email = lower(btrim(c.fields ->> 'tenantEmail'))
           JOIN registry.case_lessee_parties o ON o.case_id = p_other_case_id
          WHERE c.org_id = mine.org_id AND c.id = org.case_contract_id(mine.org_id, p_case_id)
            AND (o.party_id = p.id
                 OR (EXISTS (SELECT 1 FROM registry.case_lessee_parties m WHERE m.case_id = p_case_id AND m.party_id = p.id)
                     AND EXISTS (SELECT 1 FROM registry.case_lessee_parties m WHERE m.case_id = p_case_id AND m.party_id = o.party_id))))))
$$;
REVOKE ALL ON FUNCTION registry.same_tenant(text, text) FROM PUBLIC;

-- ============================================================================
-- 2. 比對規則（取代 0542 的版本）
--
-- 簽章、欄位與排序不變。k.rule 是期間真的重疊時用的規則，不變；k.holdover_rule 是還沒歸還時用的規則。
-- 還沒歸還時，租賃與包租、包租與包租的整戶與分租單位也算同一間房子：分租單位裡還有人，整戶就交不出去，反過來也一樣。
CREATE OR REPLACE FUNCTION registry.find_overlapping_terms(p_case_id text, p_case_kind text, p_unit_id text, p_start date, p_end date, p_with_holdover boolean DEFAULT true)
RETURNS TABLE (other_case_id text, rule text, other_unit_id text, overlap_start date, overlap_end date, held boolean, holdover boolean)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT o.case_id, y.rule, o.rental_unit_id, lower(y.r),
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
             END AS rule,
             CASE
               WHEN o.rental_unit_id <> p_unit_id AND mu.unit_type = 'sublet' AND ou.unit_type = 'sublet' THEN NULL
               WHEN p_case_kind = 'master_lease' AND o.case_kind = 'master_lease' THEN 'same_kind'
               WHEN (p_case_kind, o.case_kind) IN (('lease', 'master_lease'), ('master_lease', 'lease')) THEN 'lease_master'
             END AS cross_rule
    ) k0
    CROSS JOIN LATERAL (
      SELECT k0.rule, CASE WHEN k0.rule IN ('same_unit', 'whole_sublet') THEN k0.rule ELSE k0.cross_rule END AS holdover_rule
    ) k
    CROSS JOIN LATERAL (
      SELECT registry.occupied_range(o.term_start, o.term_end) * registry.occupied_range(p_start, p_end) AS r
    ) x
    CROSS JOIN LATERAL (
      SELECT k.rule, x.r, false AS holdover WHERE k.rule IS NOT NULL AND NOT isempty(x.r)
      UNION ALL
      SELECT k.holdover_rule, z.r, true
        FROM (SELECT registry.holdover_range(o.term) * registry.occupied_range(p_start, p_end) AS r
               WHERE p_with_holdover AND NOT o.held AND k.holdover_rule IS NOT NULL AND (k.rule IS NULL OR isempty(x.r))) z
       WHERE NOT isempty(z.r) AND NOT registry.same_tenant(p_case_id, o.case_id)
    ) y
   WHERE o.case_id <> p_case_id
   ORDER BY y.holdover, lower(y.r), o.case_id
$$;
REVOKE ALL ON FUNCTION registry.find_overlapping_terms(text, text, text, date, date, boolean) FROM PUBLIC;

-- 給應用程式組說明的內容（取代 0542 的版本）：還沒歸還時，每一種規則都回哪一個單位，不然看不出整戶還是哪一間房佔著。
-- 期間真的重疊時，欄位不變。仍然不含案件編號、組織與當事人，也不說是到期還是提前終止。
CREATE OR REPLACE FUNCTION registry.term_overlap_detail(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date, p_holdover boolean) RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT jsonb_build_object('case_kind', p_case_kind, 'rule', p_rule)
         || CASE WHEN p_rule IN ('same_unit', 'whole_sublet') OR p_holdover THEN jsonb_build_object(
           'occupied_by', CASE u.unit_type WHEN 'whole' THEN 'whole_unit' ELSE 'sublet_unit' END,
           'unit_label', CASE u.unit_type WHEN 'sublet' THEN coalesce(u.label, u.suffix) END,
           'start', to_char(p_start, 'YYYY-MM-DD'),
           'end', CASE WHEN NOT p_holdover THEN to_char(p_end, 'YYYY-MM-DD') END) ELSE '{}'::jsonb END
         || CASE WHEN p_holdover THEN '{"holdover": true}'::jsonb ELSE '{}'::jsonb END
    FROM registry.rental_units u WHERE u.id = p_other_unit_id
$$;
REVOKE ALL ON FUNCTION registry.term_overlap_detail(text, text, text, date, date, boolean) FROM PUBLIC;

-- 擋下的例外（取代 0542 的版本）：約束名稱不變，還沒歸還的訊息寫明原本是租約、轉租或包租。
CREATE OR REPLACE FUNCTION registry.refuse_term_overlap(p_case_kind text, p_rule text, p_other_unit_id text, p_start date, p_end date, p_holdover boolean) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  -- 還沒歸還的那一件是包租：包租對包租，或租賃遇到包租
  v_held text := CASE WHEN p_rule = 'same_kind' OR (p_rule = 'lease_master' AND p_case_kind = 'lease') THEN '包租' WHEN p_case_kind = 'sublease' THEN '轉租' ELSE '租約' END;
  v_noun text := CASE p_case_kind WHEN 'sublease' THEN '轉租' ELSE '租約' END;
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23P01',
    MESSAGE = CASE
      WHEN p_holdover THEN format('原%s已到期或終止，房子還沒點交歸還，同一個單位不得再簽給別人', v_held)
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
-- 3. 印出部署當下算「還沒歸還」的件數

-- 部署紀錄是公開的，所以只印筆數與類別（同 0542）。包租從這一版起才擋；租賃的件數和 0542 相同，從這一版起也擋包租。
-- 要知道是哪幾件，由有權限的人在資料庫查：
-- SELECT DISTINCT case_id FROM registry.case_terms t WHERE t.case_kind = 'master_lease' AND registry.holdover_range(t) @> (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date
DO $$
DECLARE
  v_row record;
BEGIN
  FOR v_row IN
    SELECT k.label, k.effect, (SELECT count(DISTINCT t.case_id) FROM registry.case_terms t WHERE t.case_kind = k.kind AND registry.holdover_range(t) @> (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date) AS n
      FROM (VALUES ('master_lease', '包租', '租給別人，也不能包租給別家業者'), ('lease', '租賃', '包租給業者')) AS k (kind, label, effect)
  LOOP
    RAISE NOTICE '已到期或終止、還沒點交歸還的%案件 % 件，歸還或結束之前，同一個單位不能%', v_row.label, v_row.n, v_row.effect;
  END LOOP;
END
$$;
