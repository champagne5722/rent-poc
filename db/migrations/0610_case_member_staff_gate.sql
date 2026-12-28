-- 靠在職身分才有的案件成員列，當事人離開組織之後不再算數
--
-- 案件成員列有兩種來源：
--   1. 本人就是當事人：承租人、共同承租人、委託人、代管租賃的出租人（屋主）、來自申請的包租案件的出租人（屋主）、轉租案件的屋主。
--   2. 因為是組織的成員才被記上：建約的人被記成出租人（自管租賃、轉租）或受託人，包租案件的承租人（業者的簽署人），
--      有席位的簽章人員（任職於執業主體），以及沒有來源申請的包租案件的出租人（分不出是屋主還是業者的人，一律照這一種）。
--      轉租案件的屋主取自所連包租案件的出租人，所以所連的包租案件沒有來源申請時，屋主那一列也照這一種。
-- 第 2 種列只在當事人仍是「記上這一列當時所靠的那個組織」的成員時算數。成員資格一刪除，同一個交易起就不算。
--
-- 靠哪個組織，看記上當時，不看現在：
--   - 出租人、受託人、包租案件的承租人：案件所在的組織（案件的 org_id 建立後不變）。
--   - 有席位的簽章人員：這一列建立的那一刻，執業主體屬於哪個組織。執業主體之後改歸屬（統編認領）不影響已經記上的席位。
--     歸屬的歷程記在 registry.practice_entity_org_periods，由執業主體表的觸發器寫入。
--
-- 判斷在讀取當下，不改任何一列：成員列、期間與契約上印的人都不變，這個檔沒有對 org.case_members 的任何寫入。
-- 組織的其他成員照常經 org_isolation 處理案件。已經被移出組織的人不需要另外補資料，下一次讀取就套用同一條規則。
--
-- 規則只在 org.case_member_staff_org 一處。資料庫的讀取政策與應用程式問「我在這件案件是什麼關係」，都經
-- org.case_relations_of_current_party（寫入的入口用會鎖住成員資格的 org.lock_case_relations_of_current_party），
-- 兩邊是同一個判斷。新增一種「因在職而成為成員」的關係時改 org.case_member_staff_org，
-- 並在 src/lib/pg/case-member-staff-gate.guard.test.ts 的對照表補一列。
--
-- 和舊版程式並存：這個檔只新增函式與一張 registry 的表、收緊讀取政策，不改任何既有欄位。舊版程式寫入成員列的方式不變；
-- 舊版程式讀取時受同一組政策限制。
--
-- 查不到依據、要人核對的列，由 registry.case_member_basis_review() 列給平台營運者。最下面印出各類的筆數（只有數字）。

-- ============================================================================
-- 1. 執業主體歸屬的歷程

-- 每個執業主體在哪一段時間屬於哪個組織。只有下面的觸發器與這個檔的補資料寫入。app_rw 沒有任何權限。
-- since 是 '-infinity' 的一列：從登錄起就屬於這個組織。
CREATE TABLE registry.practice_entity_org_periods (
  entity_id text NOT NULL REFERENCES registry.practice_entities (id) ON DELETE CASCADE,
  org_id    text NOT NULL REFERENCES control.orgs (id),
  since     timestamptz NOT NULL,
  until     timestamptz,
  PRIMARY KEY (entity_id, since),
  CHECK (until IS NULL OR until > since)
);
CREATE UNIQUE INDEX practice_entity_org_periods_open ON registry.practice_entity_org_periods (entity_id) WHERE until IS NULL;
REVOKE ALL ON registry.practice_entity_org_periods FROM PUBLIC, app_rw;

CREATE FUNCTION registry.track_practice_entity_org() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_at timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO registry.practice_entity_org_periods (entity_id, org_id, since) VALUES (NEW.id, NEW.org_id, '-infinity');
    RETURN NULL;
  END IF;
  UPDATE registry.practice_entity_org_periods h SET until = v_at WHERE h.entity_id = NEW.id AND h.until IS NULL;
  INSERT INTO registry.practice_entity_org_periods (entity_id, org_id, since) VALUES (NEW.id, NEW.org_id, v_at);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.track_practice_entity_org() FROM PUBLIC;

CREATE TRIGGER practice_entities_track_org_added AFTER INSERT ON registry.practice_entities
  FOR EACH ROW EXECUTE FUNCTION registry.track_practice_entity_org();
CREATE TRIGGER practice_entities_track_org_changed AFTER UPDATE OF org_id ON registry.practice_entities
  FOR EACH ROW WHEN (OLD.org_id IS DISTINCT FROM NEW.org_id) EXECUTE FUNCTION registry.track_practice_entity_org();

-- 既有的執業主體。沒有改過歸屬的：從登錄起就屬於現在的組織。
-- 改過歸屬的（審核台判給認領方）：每一次改歸屬之後屬於當次的認領方；第一次改歸屬之前屬於誰，登錄資料沒有留下，不補。
-- 那一段時間記上的席位查不到依據，一律不算數，並列進待核對。
INSERT INTO registry.practice_entity_org_periods (entity_id, org_id, since, until)
SELECT e.id, e.org_id, '-infinity', NULL
  FROM registry.practice_entities e
 WHERE NOT EXISTS (SELECT 1 FROM registry.review_items r
                    WHERE r.type = 'entity_claim' AND r.subject_id = e.id AND r.resolution = 'claim_to_claimant');
INSERT INTO registry.practice_entity_org_periods (entity_id, org_id, since, until)
SELECT t.entity_id,
       -- 最後一段用執業主體現在的組織，和執業主體表一致
       CASE WHEN t.next_at IS NULL THEN t.current_org ELSE t.claimant END,
       t.at, t.next_at
  FROM (SELECT e.id AS entity_id, e.org_id AS current_org, r.payload ->> 'claimant_org_id' AS claimant, r.resolved_at AS at,
               lead(r.resolved_at) OVER (PARTITION BY e.id ORDER BY r.resolved_at, r.id) AS next_at
          FROM registry.practice_entities e
          JOIN registry.review_items r ON r.type = 'entity_claim' AND r.subject_id = e.id AND r.resolution = 'claim_to_claimant') t
 WHERE (t.next_at IS NULL OR t.next_at > t.at)
   AND EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = CASE WHEN t.next_at IS NULL THEN t.current_org ELSE t.claimant END);

-- ============================================================================
-- 2. 這一列靠哪個組織的成員資格

-- 回傳值：NULL 是本人就是當事人，不靠任何組織。空字串是查不到依據，一律不算數。其餘是組織編號。
-- p_since 是這一列建立的時間（org.case_members.created_at），只有席位用得到。
-- 誰能呼叫：只有定義者函式。
-- 為什麼是定義者：要讀別的組織的案件種類與來源申請。org.cases 是 FORCE RLS，函式在交易內暫時把 app.org_id 設成那個組織，讀完立刻還原
-- （同 org.case_relations_of_sign_task）。同時設 app.in_member_lookup，org.cases 的 member_read 不會再繞回成員表。
-- 案件交給別的組織經手之後（ADR-0122）照樣讀得到：換手的界線只限制網站的連線，不限制函式擁有者。
CREATE FUNCTION org.case_member_staff_org(p_org_id text, p_case_id text, p_relation text, p_entity_id text, p_since timestamptz) RETURNS text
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
  v_sourced     boolean;
  v_found       boolean;
  v_unsourced_master boolean;
BEGIN
  -- 簽章席位：記上當時執業主體所屬的組織。經紀人的執業主體是經紀業者，不是案件所在的組織。
  -- 沒有席位欄的簽章關係查不到是哪個執業主體，不算數
  IF p_relation IN ('practitioner', 'broker') THEN
    IF p_entity_id IS NULL OR p_since IS NULL THEN
      RETURN '';
    END IF;
    RETURN coalesce((SELECT h.org_id FROM registry.practice_entity_org_periods h
                      WHERE h.entity_id = p_entity_id AND h.since <= p_since AND (h.until IS NULL OR p_since < h.until)), '');
  END IF;
  IF p_relation = 'mandatary' THEN
    RETURN p_org_id;
  END IF;
  IF p_relation IN ('co_lessee', 'mandator') THEN
    RETURN NULL;
  END IF;
  IF p_relation NOT IN ('lessor', 'lessee', 'owner') THEN
    RETURN '';
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.in_member_lookup', '1', true);
  SELECT k.case_kind, k.business_type, k.source_request_id IS NOT NULL, true INTO v_kind, v_business, v_sourced, v_found
    FROM org.cases k WHERE k.org_id = p_org_id AND k.id = p_case_id;
  -- 轉租案件的屋主：所連的包租案件有沒有來源申請。沒有連到包租案件時查不出來，照原本當成屋主本人
  IF v_found AND p_relation = 'owner' AND v_kind = 'sublease' THEN
    SELECT w.source_request_id IS NULL INTO v_unsourced_master
      FROM org.case_links l JOIN org.cases w ON w.org_id = l.org_id AND w.id = l.prerequisite_case_id
     WHERE l.org_id = p_org_id AND l.case_id = p_case_id AND l.kind = 'sublet_under';
  END IF;
  PERFORM set_config('app.org_id', v_prev_org, true), set_config('app.in_member_lookup', v_prev_lookup, true);
  IF v_found IS NOT TRUE THEN
    RETURN '';
  END IF;
  IF p_relation = 'owner' THEN
    RETURN CASE WHEN v_unsourced_master THEN p_org_id END;
  END IF;
  IF p_relation = 'lessor' THEN
    RETURN CASE
      -- 自管租賃與轉租的出租人是建約的人
      WHEN v_kind = 'sublease' THEN p_org_id
      WHEN v_kind = 'lease' AND v_business = 'self_managed' THEN p_org_id
      -- 包租的出租人：案件來自申請時是屋主本人（由申請帶入）。沒有來源申請時分不出來，照員工關係處理
      WHEN v_kind = 'master_lease' AND NOT v_sourced THEN p_org_id
      WHEN v_kind IN ('lease', 'master_lease', 'management', 'letting_mandate') THEN NULL
      ELSE ''
    END;
  END IF;
  -- 包租案件的承租人是包租業者，成員列記的是業者的簽署人
  RETURN CASE
    WHEN v_kind = 'master_lease' THEN p_org_id
    WHEN v_kind IN ('lease', 'sublease', 'management', 'letting_mandate') THEN NULL
    ELSE ''
  END;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_staff_org(text, text, text, text, timestamptz) FROM PUBLIC;

-- 這一列成員資格現在算不算數。參數是成員列所在的組織與成員列的編號，讀取政策逐列呼叫。
-- 只收編號、自己讀那一列：呼叫的人不能拿任意的當事人、組織或時間來問。列不存在時不算數。
-- p_hold：算數而且靠組織的成員資格時，把那一筆成員資格鎖到交易結束（FOR SHARE）。寫入的入口用：移除成員要等這個交易結束，
-- 所以移除成立之後不會再有靠這筆資格的寫入；移除先開始時，這裡等它提交後才回答。
-- 誰能呼叫：app_rw（讀取政策以查詢者的身分執行）。只回布林。
-- 為什麼是定義者：同 org.case_member_staff_org。讀成員列時同樣暫時換到那個組織、設 app.in_member_lookup，讀完立刻還原。
CREATE FUNCTION org.case_member_live(p_org_id text, p_member_id text, p_hold boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prev_org    text := coalesce(current_setting('app.org_id', true), '');
  v_prev_lookup text := coalesce(current_setting('app.in_member_lookup', true), '');
  v_row         org.case_members;
  v_staff_org   text;
BEGIN
  -- 這裡讀成員列時走 org_isolation。萬一成員自己的讀取政策在這一層又被評估，回 false 就好，不再往下問
  IF current_setting('app.in_member_live', true) = '1' THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.in_member_lookup', '1', true), set_config('app.in_member_live', '1', true);
  SELECT m.* INTO v_row FROM org.case_members m WHERE m.org_id = p_org_id AND m.id = p_member_id;
  PERFORM set_config('app.org_id', v_prev_org, true), set_config('app.in_member_lookup', v_prev_lookup, true), set_config('app.in_member_live', '', true);
  IF v_row.id IS NULL THEN
    RETURN false;
  END IF;
  v_staff_org := org.case_member_staff_org(v_row.org_id, v_row.case_id, v_row.relation, v_row.entity_id, v_row.created_at);
  IF v_staff_org IS NULL THEN
    RETURN true;
  END IF;
  IF v_staff_org = '' THEN
    RETURN false;
  END IF;
  IF p_hold THEN
    PERFORM 1 FROM control.org_memberships om
      WHERE om.org_id = v_staff_org AND om.user_id IN (SELECT u.id FROM control.users u WHERE u.party_id = v_row.party_id)
      ORDER BY om.id
      FOR SHARE OF om;
    RETURN FOUND;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
     WHERE u.party_id = v_row.party_id AND om.org_id = v_staff_org);
END
$$;
REVOKE ALL ON FUNCTION org.case_member_live(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_live(text, text, boolean) TO app_rw;

-- ============================================================================
-- 3. 讀取政策與「目前身分在這件案件的關係」

-- 成員讀自己的列：多一個條件。
-- 這一條是所有「以成員身分讀別的組織的資料」的起點：member_read 等政策經 org.case_relations_of_current_party 讀成員表，
-- 定義者函式（例如 org.party_has_tenant_membership）也受 FORCE RLS 限制，走的是同一條政策。
-- 第一個條件和原本相同，查詢仍能用 party_id 的索引。CASE 保證只對自己的列呼叫函式（AND 兩邊的執行順序沒有保證）。
ALTER POLICY self_read ON org.case_members
  USING (party_id = current_setting('app.party_id', true)
         AND CASE WHEN party_id = current_setting('app.party_id', true)
                  THEN org.case_member_live(org_id, id)
                  ELSE false END);

-- 出租人、委託人、受託人讀整個案件的成員：自己那幾列不算數的不放行。
-- 同一個人在同一件案件有兩種關係時（例如既是屋主、又留著離開前的受託人列），不會因為另一種關係還有效，就把不算數的那一列讀回來。
-- 別人的列照舊：成員列原樣留著，案件裡的人仍看得到誰曾經被記上。
ALTER POLICY peer_read ON org.case_members
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'mandator', 'mandatary']
         AND CASE WHEN party_id = current_setting('app.party_id', true)
                  THEN org.case_member_live(org_id, id)
                  ELSE true END);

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
  SELECT coalesce(array_agg(DISTINCT m.relation), ARRAY[]::text[]) INTO result
    FROM org.case_members m
   WHERE m.case_id = p_case_id
     AND m.party_id = current_setting('app.party_id', true)
     AND m.valid_period @> now()
     AND org.case_member_live(m.org_id, m.id);
  PERFORM set_config('app.in_member_lookup', previous, true);
  RETURN result;
END;
$$;

-- 同一個判斷，另外把靠到的成員資格鎖到交易結束。回案件所在的組織與有效的關係；不是成員時零列。
-- 誰能呼叫：app_rw。只給案件成員寫入別的組織資料的入口（withCaseMemberTx）用，鎖的順序排在經手紀錄之前。
CREATE FUNCTION org.lock_case_relations_of_current_party(p_case_id text)
RETURNS TABLE (org_id text, relations text[])
LANGUAGE plpgsql
VOLATILE
SET search_path = org, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  previous text := coalesce(current_setting('app.in_member_lookup', true), '');
BEGIN
  IF previous = '1' OR coalesce(current_setting('app.party_id', true), '') = '' THEN
    RETURN;
  END IF;
  PERFORM set_config('app.in_member_lookup', '1', true);
  RETURN QUERY
  SELECT m.org_id, array_agg(DISTINCT m.relation)
    FROM org.case_members m
   WHERE m.case_id = p_case_id
     AND m.party_id = current_setting('app.party_id', true)
     AND m.valid_period @> now()
     AND org.case_member_live(m.org_id, m.id, true)
   GROUP BY m.org_id;
  PERFORM set_config('app.in_member_lookup', previous, true);
END;
$$;
REVOKE ALL ON FUNCTION org.lock_case_relations_of_current_party(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_case_relations_of_current_party(text) TO app_rw;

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
                    AND org.case_member_live(m.org_id, m.id))
    INTO v_member;
  PERFORM set_config('app.org_id', coalesce(v_prev, ''), true);
  RETURN v_member;
END
$$;

-- ============================================================================
-- 4. 待核對：查不到依據、要人看過的成員列

-- 每一列是一筆成員列與原因。只放編號，不放姓名與 Email。
--   unsourced_master_lease_lessor  沒有來源申請的包租案件的出租人。照員工關係處理：不是案件所在組織的成員就讀不到
--   unsourced_master_lease_owner   轉租案件的屋主，所連的包租案件沒有來源申請。同上
--   seat_without_basis             簽章席位查不到記上當時執業主體屬於哪個組織（沒有席位欄，或早於第一次改歸屬）。一律不算數
--   managed_lessor_not_mandator    代管租賃的出租人不是所連委託案件的委託人。這個檔沒有改它的規則（仍當屋主本人），只列出來
-- 誰能呼叫：只有定義者函式（下面的營運者入口與這個檔最後的盤點）。
-- org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回原本的（同 0541）。
CREATE FUNCTION registry.case_member_basis_rows()
RETURNS TABLE (reason text, org_id text, case_id text, member_id text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prev        text := coalesce(current_setting('app.org_id', true), '');
  v_prev_lookup text := coalesce(current_setting('app.in_member_lookup', true), '');
  v_org         record;
BEGIN
  -- 只走 org_isolation：成員的讀取政策在這裡用不到
  PERFORM set_config('app.in_member_lookup', '1', true);
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    RETURN QUERY
    SELECT 'unsourced_master_lease_lessor'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
     WHERE m.org_id = v_org.id AND m.relation = 'lessor' AND k.case_kind = 'master_lease' AND k.source_request_id IS NULL
    UNION ALL
    SELECT 'unsourced_master_lease_owner'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
      JOIN org.case_links l ON l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'sublet_under'
      JOIN org.cases w ON w.org_id = l.org_id AND w.id = l.prerequisite_case_id
     WHERE m.org_id = v_org.id AND m.relation = 'owner' AND k.case_kind = 'sublease' AND w.source_request_id IS NULL
    UNION ALL
    SELECT 'seat_without_basis'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m
     WHERE m.org_id = v_org.id AND m.relation IN ('practitioner', 'broker')
       AND (m.entity_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM registry.practice_entity_org_periods h
                            WHERE h.entity_id = m.entity_id AND h.since <= m.created_at AND (h.until IS NULL OR m.created_at < h.until)))
    UNION ALL
    SELECT 'managed_lessor_not_mandator'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
     WHERE m.org_id = v_org.id AND m.relation = 'lessor' AND k.case_kind = 'lease' AND k.business_type = 'managed'
       AND NOT EXISTS (SELECT 1 FROM org.case_links l
                         JOIN org.case_members w ON w.org_id = l.org_id AND w.case_id = l.prerequisite_case_id
                        WHERE l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'managed_under'
                          AND w.relation = 'mandator' AND w.party_id = m.party_id);
  END LOOP;
  PERFORM set_config('app.org_id', v_prev, true), set_config('app.in_member_lookup', v_prev_lookup, true);
END
$$;
REVOKE ALL ON FUNCTION registry.case_member_basis_rows() FROM PUBLIC;

-- 平台營運者的入口。先呼叫 assert_operator()。
CREATE FUNCTION registry.case_member_basis_review()
RETURNS TABLE (reason text, org_id text, case_id text, member_id text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM registry.assert_operator();
  RETURN QUERY SELECT r.reason, r.org_id, r.case_id, r.member_id FROM registry.case_member_basis_rows() r;
END
$$;
REVOKE ALL ON FUNCTION registry.case_member_basis_review() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_member_basis_review() TO app_rw;

-- 盤點既有資料：各類有幾筆（只印數字）。
DO $$
DECLARE
  v_unsourced integer;
  v_seat      integer;
  v_managed   integer;
BEGIN
  SELECT count(*) FILTER (WHERE r.reason IN ('unsourced_master_lease_lessor', 'unsourced_master_lease_owner')),
         count(*) FILTER (WHERE r.reason = 'seat_without_basis'),
         count(*) FILTER (WHERE r.reason = 'managed_lessor_not_mandator')
    INTO v_unsourced, v_seat, v_managed
    FROM registry.case_member_basis_rows() r;
  RAISE NOTICE '待核對的案件成員列：沒有來源申請的包租案件的出租人與轉租屋主 % 筆，查不到依據的簽章席位 % 筆，不是委託人的代管租賃出租人 % 筆', v_unsourced, v_seat, v_managed;
END
$$;
