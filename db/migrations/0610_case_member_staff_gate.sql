-- 靠在職身分才有的案件成員列，當事人離開組織之後不再算數
--
-- 案件成員列有兩種來源：
--   1. 本人就是當事人：承租人、共同承租人、委託人、代管與包租的出租人（屋主）、轉租案件的屋主。
--   2. 因為是組織的成員才被記上：建約的人被記成出租人（自管租賃、轉租）或受託人，
--      包租案件的承租人（業者的簽署人），以及有席位的簽章人員（任職於執業主體）。
-- 第 2 種列只在當事人仍是那個組織的成員時算數。成員資格一刪除（src/lib/orgs/members.ts 的 removeMember），同一個交易起就不算。
-- 判斷在讀取當下，不改任何一列：成員列、期間與契約上印的人都不變，組織的其他成員照常經 org_isolation 處理案件。
-- 已經被移出組織的人不需要另外補資料，下一次讀取就套用同一條規則。
--
-- 規則只在 org.case_member_staff_org 一處。新增一種「因在職而成為成員」的關係時改它，
-- 並在 src/lib/pg/case-member-staff-gate.guard.test.ts 的對照表補一列。
--
-- 範圍：
--   - 屋主那一方的成員列（委託人、代管與包租的出租人、轉租的屋主）一律當成本人就是當事人，這個 migration 不改它們的規則。
--   - 包租案件的出租人一律當成屋主本人。最下面印出沒有來源申請的包租案件件數（MIL-211 之前的舊資料，現在的程式建不出來），
--     不是 0 時要另外處理。

-- 這一列靠哪個組織的成員資格。NULL：本人就是當事人，不靠任何組織。空字串：查不到依據（執業主體或案件不存在），一律不算數。
-- 誰能呼叫：只有定義者函式與下面的 org.case_member_live。
-- 為什麼是定義者：要讀別的組織的案件種類。org.cases 是 FORCE RLS，函式在交易內暫時把 app.org_id 設成那個組織，讀完立刻還原
-- （同 org.case_relations_of_sign_task）。同時設 app.in_member_lookup，org.cases 的 member_read 不會再繞回成員表。
CREATE FUNCTION org.case_member_staff_org(p_org_id text, p_case_id text, p_relation text, p_entity_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prev_org    text := coalesce(current_setting('app.org_id', true), '');
  v_prev_lookup text := coalesce(current_setting('app.in_member_lookup', true), '');
  v_kind        text;
  v_business    text;
  v_found       boolean;
BEGIN
  -- 有席位的簽章人員：任職的執業主體所屬的組織。經紀人的執業主體是經紀業者，不是案件所在的組織
  IF p_entity_id IS NOT NULL THEN
    RETURN coalesce((SELECT e.org_id FROM registry.practice_entities e WHERE e.id = p_entity_id), '');
  END IF;
  IF p_relation = 'mandatary' THEN
    RETURN p_org_id;
  END IF;
  IF p_relation NOT IN ('lessor', 'lessee') THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.in_member_lookup', '1', true);
  SELECT k.case_kind, k.business_type, true INTO v_kind, v_business, v_found
    FROM org.cases k WHERE k.org_id = p_org_id AND k.id = p_case_id;
  PERFORM set_config('app.org_id', v_prev_org, true), set_config('app.in_member_lookup', v_prev_lookup, true);
  IF v_found IS NOT TRUE THEN
    RETURN '';
  END IF;
  IF p_relation = 'lessor' THEN
    -- 自管租賃與轉租的出租人是建約的人。代管租賃與包租的出租人是屋主本人
    RETURN CASE
      WHEN v_kind = 'sublease' THEN p_org_id
      WHEN v_kind = 'lease' AND v_business = 'self_managed' THEN p_org_id
    END;
  END IF;
  -- 包租案件的承租人是包租業者，成員列記的是業者的簽署人
  RETURN CASE WHEN v_kind = 'master_lease' THEN p_org_id END;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_staff_org(text, text, text, text) FROM PUBLIC;

-- 這一列成員資格現在算不算數。參數是成員列的欄位，讀取政策逐列呼叫。
-- 誰能呼叫：app_rw（讀取政策以查詢者的身分執行）。只回布林。
CREATE FUNCTION org.case_member_live(p_org_id text, p_case_id text, p_party_id text, p_relation text, p_entity_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_staff_org text := org.case_member_staff_org(p_org_id, p_case_id, p_relation, p_entity_id);
BEGIN
  IF v_staff_org IS NULL THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
     WHERE u.party_id = p_party_id AND om.org_id = v_staff_org);
END
$$;
REVOKE ALL ON FUNCTION org.case_member_live(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_live(text, text, text, text, text) TO app_rw;

-- 成員讀自己的列：多一個條件。
-- 這一條是所有「以成員身分讀別的組織的資料」的起點：member_read 等政策經 org.case_relations_of_current_party 讀成員表，
-- 定義者函式（例如 org.party_has_tenant_membership）也受 FORCE RLS 限制，走的是同一條政策。
-- 第一個條件和原本相同，查詢仍能用 party_id 的索引。CASE 保證只對自己的列呼叫函式（AND 兩邊的執行順序沒有保證）。
ALTER POLICY self_read ON org.case_members
  USING (party_id = current_setting('app.party_id', true)
         AND CASE WHEN party_id = current_setting('app.party_id', true)
                  THEN org.case_member_live(org_id, case_id, party_id, relation, entity_id)
                  ELSE false END);

-- 目前身分在這個案件有效的關係：和 0040 相同，只多「這一列現在算數」。
-- 交易的 app.org_id 是案件所在的組織時（經手方切過去處理），成員列經 org_isolation 讀得到，不經 self_read，所以這裡也要問。
CREATE OR REPLACE FUNCTION org.case_relations_of_current_party(p_case_id text) RETURNS text[]
LANGUAGE plpgsql
VOLATILE
SET search_path = org, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.in_member_lookup', true), '');
  result   text[];
BEGIN
  IF previous = '1' OR coalesce(current_setting('app.party_id', true), '') = '' THEN
    RETURN ARRAY[]::text[];
  END IF;
  PERFORM set_config('app.in_member_lookup', '1', true);
  SELECT coalesce(array_agg(m.relation), ARRAY[]::text[]) INTO result
    FROM org.case_members m
   WHERE m.case_id = p_case_id
     AND m.party_id = current_setting('app.party_id', true)
     AND m.valid_period @> now()
     AND org.case_member_live(m.org_id, m.case_id, m.party_id, m.relation, m.entity_id);
  PERFORM set_config('app.in_member_lookup', previous, true);
  RETURN result;
END;
$$;

-- 屋主讀別的組織替自己刊登的內容：和 0331 相同，只多「這一列現在算數」。
-- 這個函式先把 app.org_id 換成刊登者的組織才查成員，成員列經 org_isolation 讀得到，不經 self_read。
CREATE OR REPLACE FUNCTION registry.listing_viewer_is_owner(p_viewer_org text, p_viewer_party text, p_listing_org text, p_source_case_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_prev   text := current_setting('app.org_id', true);
  v_member boolean;
BEGIN
  IF p_viewer_org IS NULL OR p_listing_org IS NULL OR p_viewer_org = p_listing_org OR p_source_case_id IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM registry.case_terms t
                  WHERE t.case_id = p_source_case_id AND t.org_id = p_listing_org AND t.case_kind IN ('master_lease', 'letting_mandate')) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.request_cases rc JOIN registry.mandate_requests r ON r.id = rc.request_id
              WHERE rc.case_id = p_source_case_id AND rc.org_id = p_listing_org AND r.owner_org_id = p_viewer_org) THEN
    RETURN true;
  END IF;
  IF nullif(p_viewer_party, '') IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.org_id', p_listing_org, true);
  SELECT EXISTS (SELECT 1 FROM org.case_members m
                  WHERE m.org_id = p_listing_org AND m.case_id = p_source_case_id AND m.party_id = p_viewer_party
                    AND m.relation IN ('lessor', 'mandator', 'owner')
                    AND org.case_member_live(m.org_id, m.case_id, m.party_id, m.relation, m.entity_id))
    INTO v_member;
  PERFORM set_config('app.org_id', coalesce(v_prev, ''), true);
  RETURN v_member;
END
$$;

-- 沒有來源申請的包租案件有幾件（只印件數）。這種案件的出租人可能是業者自己的人，上面的規則把他當成屋主本人。
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（同 0541）。
DO $$
DECLARE
  v_org   record;
  v_count integer := 0;
  v_n     integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT count(*) INTO v_n FROM org.cases k WHERE k.org_id = v_org.id AND k.case_kind = 'master_lease' AND k.source_request_id IS NULL;
    v_count := v_count + v_n;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '沒有來源申請的包租案件：% 件', v_count;
END
$$;
