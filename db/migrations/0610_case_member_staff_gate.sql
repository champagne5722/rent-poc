-- 靠在職身分才有的案件成員列，當事人離開組織之後不再算數；組織成員的動作和移除成員分得出先後
--
-- 案件成員列有兩種來源：
--   1. 本人就是當事人：承租人、共同承租人、委託人、代管租賃的出租人（屋主）、來自申請的包租案件的出租人（屋主）、轉租案件的屋主。
--   2. 因為是組織的成員才被記上：建約的人被記成出租人（自管租賃、轉租）或受託人，包租案件的承租人（業者的簽署人），
--      有席位的簽章人員（任職於執業主體），以及沒有來源申請的包租案件的出租人（分不出是屋主還是業者的人，一律照這一種）。
--      轉租案件的屋主只有一種例外：所連的包租案件沒有來源申請，而且他就是那件包租案件記的出租人時，跟著那一列照這一種。
--      只知道「所連的包租案件沒有來源申請」、不是同一個人時，仍是屋主本人，列進待核對但不擋。
-- 第 2 種列只在當事人仍是「記上這一列當時所靠的那個組織」的成員時算數。成員資格一刪除，同一個交易起就不算。
--
-- 靠哪個組織，看記上當時，不看現在：
--   - 出租人、受託人、包租案件的承租人：案件所在的組織（案件的 org_id 建立後不變）。
--   - 有席位的簽章人員：派這個席位的組織。寫入成員列的同一個交易就記進 registry.case_seat_basis，不事後拿時間去推。
--     執業主體之後改歸屬（統編認領）不影響已經記上的席位。
--
-- 判斷在讀取當下，不改任何一列：成員列、期間與契約上印的人都不變，這個檔沒有對 org.case_members 的任何寫入。
-- 組織的其他成員照常經 org_isolation 處理案件。已經被移出組織的人不需要另外補資料，下一次讀取就套用同一條規則。
--
-- 規則只在 org.case_member_staff_org 一處。資料庫的讀取政策與應用程式問「我在這件案件是什麼關係」，都經
-- org.case_relations_of_current_party（寫入的入口用會握住成員資格的 org.lock_case_relations_of_current_party），
-- 兩邊是同一個判斷。新增一種「因在職而成為成員」的關係時改 org.case_member_staff_org，
-- 並在 src/lib/pg/case-member-staff-gate.guard.test.ts 的對照表補一列。
--
-- 組織成員的每一個動作（withTx 帶組織與當事人的交易）一開始就確認成員資格，並握住到交易結束，見第 0 節。
-- 這個檔只新增函式、觸發器與一張 registry 的表、收緊讀取政策，不改任何既有欄位。
--
-- 查不到依據、要人核對的列，由 registry.case_member_basis_review() 列給平台營運者。最下面印出各類的筆數（只有數字）。

-- ============================================================================
-- 0. 組織成員資格：動作和移除成員分出先後

-- 請求的身分（session、成員資格與角色）在另一個交易先查過。查過之後、真正動資料的交易開始之前，這個人可能已經被移除或改了角色。
-- 所以動資料的交易自己再確認一次，並握住「這個人在這個組織」的鎖到交易結束：
--   - 移除或改角色先成立：動作的交易查不到成員資格，或角色和請求當下不同，被拒絕。
--   - 動作先開始：移除與改角色等它結束才成立，動作算數。
--   - 移除或改角色已經開始、還沒提交：動作等它有結果。
-- 用交易層級的 advisory lock，不鎖成員資格那一列：鎖列會讓只讀取的交易也要寫交易紀錄，而且同一個人的許多請求會互相改同一列。
-- 動作拿共用的鎖，彼此不等；移除拿獨占的鎖，由下面的觸發器拿，所以不論從哪裡刪除都一樣。
-- 鎖的順序：成員資格排在最前面，之後才是經手紀錄、合約、案件等（ADR-0122）。移除成員的交易不鎖案件資料，稽核鏈在刪除之後才鎖，所以不會互等。
CREATE FUNCTION control.org_membership_lock_key(p_org_id text, p_user_id text) RETURNS bigint
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT hashtextextended('control.org_membership:' || p_org_id || ':' || p_user_id, 0)
$$;
REVOKE ALL ON FUNCTION control.org_membership_lock_key(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.org_membership_lock_key(text, text) TO app_rw;

-- 刪除成員資格、改角色（或改成別人、別的組織的）之前，等握著這筆資格的交易都結束。
CREATE FUNCTION control.org_membership_ends() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(control.org_membership_lock_key(OLD.org_id, OLD.user_id));
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION control.org_membership_ends() FROM PUBLIC;
CREATE TRIGGER org_memberships_end_waits BEFORE DELETE OR UPDATE OF org_id, user_id, role ON control.org_memberships
  FOR EACH ROW EXECUTE FUNCTION control.org_membership_ends();

-- 確認這個當事人現在是這個組織的成員、角色和請求當下相同，並握住到交易結束。
-- 不是成員丟 OM001，角色不同丟 OM002，交易不得繼續。
-- 誰能呼叫：app_rw。唯一的呼叫者是 withTx 的開頭（src/lib/pg/with-tx.ts）。只回有或沒有，成員資格本來就對 app_rw 開放讀取。
-- p_role：請求當下的角色。正式的入口一定帶；NULL 只給測試直接準備資料時用，不比對角色。
-- p_managing：這個交易要移除成員或改角色。改成先依編號鎖住這個組織所有管理員的列，再確認自己還在、仍是請求當下的角色。
--   兩位管理員同時互相移除（或一位把另一位降級）時，後到的在這裡等，等到之後發現自己已經被移除或不再是管理員而被拒絕；
--   如果和其他動作一樣先握住自己的資格，兩邊各握一個、等對方放開，就會互等。
CREATE FUNCTION control.hold_org_membership(p_org_id text, p_party_id text, p_role text, p_managing boolean) RETURNS void
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_user text;
  v_role text;
BEGIN
  SELECT u.id INTO v_user FROM control.users u WHERE u.party_id = p_party_id;
  IF v_user IS NOT NULL THEN
    IF p_managing THEN
      PERFORM 1 FROM control.org_memberships m WHERE m.org_id = p_org_id AND m.role = 'admin' ORDER BY m.id FOR UPDATE;
    ELSE
      PERFORM pg_advisory_xact_lock_shared(control.org_membership_lock_key(p_org_id, v_user));
    END IF;
    -- 等到鎖之後才查：另一個敘述用新的快照，看得到剛提交的移除與改角色
    SELECT m.role INTO v_role FROM control.org_memberships m WHERE m.org_id = p_org_id AND m.user_id = v_user;
    IF v_role IS NOT NULL AND (p_role IS NULL OR v_role = p_role) THEN
      RETURN;
    END IF;
    IF v_role IS NOT NULL THEN
      RAISE EXCEPTION '角色和請求當下不同' USING ERRCODE = 'OM002';
    END IF;
  END IF;
  RAISE EXCEPTION '不是這個組織的成員' USING ERRCODE = 'OM001';
END
$$;
REVOKE ALL ON FUNCTION control.hold_org_membership(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.hold_org_membership(text, text, text, boolean) TO app_rw;

-- ============================================================================
-- 1. 簽章席位是哪個組織派的

-- 每個簽章席位一列（org_id 是成員列所在的組織），寫入成員列的同一個交易由觸發器寫入。app_rw 沒有任何權限。
-- assigned_by_org_id 是空的，或根本沒有這一列：分不出是哪個組織派的。一律不算數，列進待核對；草稿的合約重新指派一次就會有依據。
CREATE TABLE registry.case_seat_basis (
  org_id             text NOT NULL,
  member_id          text NOT NULL,
  assigned_by_org_id text REFERENCES control.orgs (id),
  PRIMARY KEY (org_id, member_id),
  FOREIGN KEY (org_id, member_id) REFERENCES org.case_members (org_id, id) ON DELETE CASCADE
);
REVOKE ALL ON registry.case_seat_basis FROM PUBLIC, app_rw;

-- 派的組織：動作的組織（經手的組織切到別的組織處理案件時是 app.actor_org_id）。執業主體當下也要屬於它，否則記成分不出來。
-- 經紀人的席位由經紀業者指派（org.assign_broker），寫入時已切到案件所在的組織，所以看執業主體所屬的組織，
-- 並和指派紀錄（registry.brokering_assignments）的經紀業者核對。
-- 讀執業主體時鎖住那一列（FOR SHARE），和改歸屬（registry.resolve_entity_claim 的 FOR UPDATE）分出先後：
-- 改歸屬還沒提交就等它；這裡先鎖到時，改歸屬等這個交易結束。改歸屬的交易不鎖案件資料，不會互等。
CREATE FUNCTION registry.record_case_seat_basis() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_entity_org text;
  v_assigner   text;
BEGIN
  IF NEW.relation NOT IN ('practitioner', 'broker') OR NEW.entity_id IS NULL THEN
    DELETE FROM registry.case_seat_basis b WHERE b.org_id = NEW.org_id AND b.member_id = NEW.id;
    RETURN NULL;
  END IF;
  SELECT e.org_id INTO v_entity_org FROM registry.practice_entities e WHERE e.id = NEW.entity_id FOR SHARE;
  IF NEW.relation = 'broker' THEN
    SELECT a.broker_org_id INTO v_assigner FROM registry.brokering_assignments a WHERE a.case_id = NEW.case_id AND a.entity_id = NEW.entity_id;
    v_assigner := coalesce(v_assigner, v_entity_org);
  ELSE
    v_assigner := coalesce(nullif(current_setting('app.actor_org_id', true), ''), nullif(current_setting('app.org_id', true), ''), NEW.org_id);
  END IF;
  INSERT INTO registry.case_seat_basis (org_id, member_id, assigned_by_org_id)
  VALUES (NEW.org_id, NEW.id, CASE WHEN v_entity_org = v_assigner THEN v_assigner END)
  ON CONFLICT (org_id, member_id) DO UPDATE SET assigned_by_org_id = excluded.assigned_by_org_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.record_case_seat_basis() FROM PUBLIC;
CREATE TRIGGER case_members_seat_basis_added AFTER INSERT ON org.case_members
  FOR EACH ROW WHEN (NEW.relation IN ('practitioner', 'broker')) EXECUTE FUNCTION registry.record_case_seat_basis();
CREATE TRIGGER case_members_seat_basis_changed AFTER UPDATE OF party_id, relation, slot, entity_id, employment_id ON org.case_members
  FOR EACH ROW WHEN (NEW.relation IN ('practitioner', 'broker') OR OLD.relation IN ('practitioner', 'broker')) EXECUTE FUNCTION registry.record_case_seat_basis();

-- 指派之前確認這些執業主體現在都屬於目前的組織，並鎖到交易結束。指派任何席位都先經過這裡：
-- 合約的簽章人員由 route 在寫入之前呼叫，經紀人由下面的 org.assign_broker 呼叫。
-- 擋下「查過之後才改歸屬」。不屬於自己的和不存在的都是 false，分不出來。
-- 誰能呼叫：app_rw。只回布林，只問得到自己組織的。
CREATE FUNCTION registry.hold_own_practice_entities(p_entity_ids text[]) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := coalesce(nullif(current_setting('app.actor_org_id', true), ''), nullif(current_setting('app.org_id', true), ''));
  v_id    text;
  v_owner text;
BEGIN
  FOR v_id IN SELECT DISTINCT i FROM unnest(p_entity_ids) AS i ORDER BY i LOOP
    SELECT e.org_id INTO v_owner FROM registry.practice_entities e WHERE e.id = v_id FOR SHARE;
    IF v_owner IS DISTINCT FROM v_org OR v_org IS NULL THEN
      RETURN false;
    END IF;
    v_owner := NULL;
  END LOOP;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION registry.hold_own_practice_entities(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.hold_own_practice_entities(text[]) TO app_rw;

-- 指派經紀人：和 0534 相同，只多「讀能不能簽章之前，先鎖住執業主體並核對歸屬」（和合約的指派同一個函式）。
-- 原本先用一般的讀取確認執業主體屬於自己，寫席位時才由上面的觸發器鎖；兩者之間改歸屬提交的話，席位寫得進去卻沒有依據。
-- 改成先鎖：改歸屬還沒提交就等它；已經改了就丟 SB001，整個交易回滾，原本的席位不動。之後的讀取與觸發器看到的歸屬不會再變。
CREATE OR REPLACE FUNCTION org.assign_broker(p_case_id text, p_employment_id text, p_by_party_id text, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'org', 'pg_temp'
AS $function$
DECLARE
  v_prev   text := coalesce(current_setting('app.org_id', true), '');
  v_case   registry.brokered_cases;
  v_seat   record;
BEGIN
  PERFORM control.require_clock_w(p_at, 'org.assign_broker');
  IF NOT registry.hold_own_practice_entities(ARRAY(SELECT m.entity_id FROM registry.practitioner_employments m WHERE m.id = p_employment_id)) THEN
    RAISE EXCEPTION '執業主體不屬於指派的組織' USING ERRCODE = 'SB001';
  END IF;
  SELECT b.* INTO v_case FROM registry.brokered_cases b
    JOIN registry.case_terms t ON t.case_id = b.case_id AND t.state = 'draft'
   WHERE b.case_id = p_case_id AND b.broker_org_id = v_prev
     AND NOT org.is_handed_over('case', b.mandate_case_id) AND NOT org.is_handed_over('case', b.case_id) LIMIT 1;
  SELECT m.id, m.entity_id, p.party_id INTO v_seat
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id AND p.certificate_kind = 'real_estate_broker' AND p.state = 'verified'
    JOIN registry.practice_entities e ON e.id = m.entity_id AND e.org_id = v_prev
    JOIN registry.practice_licenses l ON l.entity_id = e.id AND l.kind = 'brokerage' AND l.state = 'verified'
   WHERE m.id = p_employment_id AND m.state = 'verified' AND (m.ended_on IS NULL OR m.ended_on >= (p_at AT TIME ZONE 'Asia/Taipei')::date);
  IF v_case.case_id IS NULL OR v_seat.id IS NULL THEN
    RAISE EXCEPTION '不能指派經紀人' USING ERRCODE = '42501';
  END IF;
  INSERT INTO registry.brokering_assignments (case_id, org_id, broker_org_id, mandate_case_id, entity_id, employment_id, assigned_by, assigned_at)
  VALUES (v_case.case_id, v_case.org_id, v_prev, v_case.mandate_case_id, v_seat.entity_id, v_seat.id, p_by_party_id, p_at)
  ON CONFLICT (case_id) DO UPDATE SET entity_id = excluded.entity_id, employment_id = excluded.employment_id,
    assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at;

  PERFORM set_config('app.org_id', v_case.org_id, true);
  DELETE FROM org.case_members m WHERE m.org_id = v_case.org_id AND m.case_id = v_case.case_id AND m.relation = 'broker' AND m.slot = 'lease.broker';
  INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id)
  VALUES (registry.new_ulid(), v_case.org_id, v_case.case_id, v_seat.party_id, 'broker', 'lease.broker', v_seat.entity_id, v_seat.id);
  PERFORM set_config('app.org_id', v_prev, true);
END
$function$;

-- 既有的席位。執業主體從來沒有改過歸屬的：派的組織就是現在的組織。
-- 改過歸屬的（審核台判給認領方）：登錄資料沒有記原本屬於誰，記下的時間又是各自交易開始的時間，分不出席位是改歸屬之前還是之後派的。不補，一律列進待核對。
-- 只新增這張表的列，不改寫任何成員列。org.case_members 是 FORCE RLS，所以逐一換組織脈絡讀。
DO $$
DECLARE
  v_prev        text := coalesce(current_setting('app.org_id', true), '');
  v_prev_lookup text := coalesce(current_setting('app.in_member_lookup', true), '');
  v_org         record;
BEGIN
  PERFORM set_config('app.in_member_lookup', '1', true);
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    INSERT INTO registry.case_seat_basis (org_id, member_id, assigned_by_org_id)
    SELECT m.org_id, m.id, e.org_id
      FROM org.case_members m JOIN registry.practice_entities e ON e.id = m.entity_id
     WHERE m.org_id = v_org.id AND m.relation IN ('practitioner', 'broker')
       AND NOT EXISTS (SELECT 1 FROM registry.review_items r
                        WHERE r.type = 'entity_claim' AND r.subject_id = e.id AND r.resolution = 'claim_to_claimant');
  END LOOP;
  PERFORM set_config('app.org_id', v_prev, true), set_config('app.in_member_lookup', v_prev_lookup, true);
END
$$;

-- ============================================================================
-- 2. 這一列靠哪個組織的成員資格

-- 回傳值：NULL 是本人就是當事人，不靠任何組織。空字串是查不到依據，一律不算數。其餘是組織編號。
-- p_member_id 是成員列的編號，只有席位用得到（查 registry.case_seat_basis）。p_party_id 是那一列的當事人，只有轉租案件的屋主用得到。
-- 誰能呼叫：只有定義者函式。
-- 為什麼是定義者：要讀別的組織的案件種類與來源申請。org.cases 是 FORCE RLS，函式在交易內暫時把 app.org_id 設成那個組織，讀完立刻還原
-- （同 org.case_relations_of_sign_task）。同時設 app.in_member_lookup，org.cases 的 member_read 不會再繞回成員表。
-- 案件交給別的組織經手之後（ADR-0122）照樣讀得到：換手的界線只限制網站的連線，不限制函式擁有者。
CREATE FUNCTION org.case_member_staff_org(p_org_id text, p_case_id text, p_relation text, p_member_id text, p_party_id text) RETURNS text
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
  v_prev_live   text := coalesce(current_setting('app.in_member_live', true), '');
  v_is_legacy_lessor boolean := false;
BEGIN
  -- 簽章席位：派的組織。經紀人的是經紀業者，不是案件所在的組織。沒有記到的（含沒有席位欄的簽章關係）不算數
  IF p_relation IN ('practitioner', 'broker') THEN
    RETURN coalesce((SELECT b.assigned_by_org_id FROM registry.case_seat_basis b WHERE b.org_id = p_org_id AND b.member_id = p_member_id), '');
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
  -- 轉租案件的屋主：是不是「所連的、沒有來源申請的包租案件」記的那一位出租人（不論那一列還有沒有效）。是同一個人才跟著那一列的規則。
  -- 讀成員列時走 org_isolation；app.in_member_live 讓成員自己的讀取政策在這一層不再往下問
  IF v_found AND p_relation = 'owner' AND v_kind = 'sublease' THEN
    PERFORM set_config('app.in_member_live', '1', true);
    v_is_legacy_lessor := EXISTS (
      SELECT 1 FROM org.case_links l
        JOIN org.cases w ON w.org_id = l.org_id AND w.id = l.prerequisite_case_id AND w.source_request_id IS NULL
        JOIN org.case_members b ON b.org_id = w.org_id AND b.case_id = w.id AND b.relation = 'lessor' AND b.party_id = p_party_id
       WHERE l.org_id = p_org_id AND l.case_id = p_case_id AND l.kind = 'sublet_under');
    PERFORM set_config('app.in_member_live', v_prev_live, true);
  END IF;
  PERFORM set_config('app.org_id', v_prev_org, true), set_config('app.in_member_lookup', v_prev_lookup, true);
  IF v_found IS NOT TRUE THEN
    RETURN '';
  END IF;
  IF p_relation = 'owner' THEN
    RETURN CASE WHEN v_is_legacy_lessor THEN p_org_id END;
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
REVOKE ALL ON FUNCTION org.case_member_staff_org(text, text, text, text, text) FROM PUBLIC;

-- 這一列成員資格現在算不算數。參數是成員列所在的組織與成員列的編號，讀取政策逐列呼叫。
-- 只收編號、自己讀那一列：呼叫的人不能拿任意的當事人、組織或時間來問。列不存在時不算數。
-- p_hold：靠組織的成員資格時，先握住那一筆成員資格到交易結束（第 0 節的同一把鎖）再回答。讀取與寫入都握：
-- 移除成員要等這個交易結束，所以一個交易裡不會前一句讀得到、後一句讀不到，移除成立之後也不會再有靠這筆資格的讀寫；
-- 移除先開始時，這裡等它提交後才回答。只有營運者的盤點（第 4 節）不握：它看的是別人的列，不該擋住移除。
-- 誰能呼叫：app_rw（讀取政策以查詢者的身分執行）。只回布林。
-- 為什麼是定義者：同 org.case_member_staff_org。讀成員列時同樣暫時換到那個組織、設 app.in_member_lookup，讀完立刻還原。
CREATE FUNCTION org.case_member_live(p_org_id text, p_member_id text, p_hold boolean DEFAULT true)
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
  v_staff_org := org.case_member_staff_org(v_row.org_id, v_row.case_id, v_row.relation, v_row.id, v_row.party_id);
  IF v_staff_org IS NULL THEN
    RETURN true;
  END IF;
  IF v_staff_org = '' THEN
    RETURN false;
  END IF;
  IF p_hold THEN
    PERFORM pg_advisory_xact_lock_shared(control.org_membership_lock_key(v_staff_org, u.id)) FROM control.users u WHERE u.party_id = v_row.party_id;
  END IF;
  -- 握住之後才查：新的敘述看得到剛提交的移除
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

-- 同一個判斷（同樣握住靠到的成員資格到交易結束），另外回案件所在的組織；不是成員時零列。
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
     AND org.case_member_live(m.org_id, m.id)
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
--   unsourced_master_lease_owner   轉租案件的屋主，所連的包租案件沒有來源申請，而且不是那件包租案件記的出租人。仍當屋主本人，不擋，只列出來
--   legacy_lessor_as_owner         轉租案件的屋主，就是那件沒有來源申請的包租案件記的出租人。跟著那一列照員工關係處理
--   seat_without_basis             簽章席位分不出是哪個組織派的（沒有席位欄、執業主體改過歸屬的舊席位、派的組織和執業主體對不起來）。一律不算數
--   managed_lessor_not_mandator    代管租賃的出租人不是所連委託案件的委託人。這個檔沒有改它的規則（仍當屋主本人），只列出來
-- readable：照現在的規則與成員資格，這一列的依據算不算數。只看關係的依據與在職資格，不看這一列的有效期間、案件狀態與動作表，
-- 所以它是盤點用的線索，不能直接當成「這個人現在從日常入口讀得到」的證明；要確認時以那個人的身分實際讀一次。
-- 誰能呼叫：只有定義者函式（下面的營運者入口與這個檔最後的盤點）。
-- org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回原本的（同 0541）。
CREATE FUNCTION registry.case_member_basis_rows()
RETURNS TABLE (reason text, org_id text, case_id text, member_id text, readable boolean)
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
    SELECT x.reason, x.org_id, x.case_id, x.member_id, org.case_member_live(x.org_id, x.member_id, false) FROM (
    SELECT 'unsourced_master_lease_lessor'::text AS reason, m.org_id, m.case_id, m.id AS member_id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
     WHERE m.org_id = v_org.id AND m.relation = 'lessor' AND k.case_kind = 'master_lease' AND k.source_request_id IS NULL
    UNION ALL
    SELECT DISTINCT CASE WHEN EXISTS (SELECT 1 FROM org.case_members b WHERE b.org_id = w.org_id AND b.case_id = w.id AND b.relation = 'lessor' AND b.party_id = m.party_id)
                         THEN 'legacy_lessor_as_owner' ELSE 'unsourced_master_lease_owner' END, m.org_id, m.case_id, m.id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
      JOIN org.case_links l ON l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'sublet_under'
      JOIN org.cases w ON w.org_id = l.org_id AND w.id = l.prerequisite_case_id
     WHERE m.org_id = v_org.id AND m.relation = 'owner' AND k.case_kind = 'sublease' AND w.source_request_id IS NULL
    UNION ALL
    SELECT 'seat_without_basis'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m
     WHERE m.org_id = v_org.id AND m.relation IN ('practitioner', 'broker')
       AND NOT EXISTS (SELECT 1 FROM registry.case_seat_basis b WHERE b.org_id = m.org_id AND b.member_id = m.id AND b.assigned_by_org_id IS NOT NULL)
    UNION ALL
    SELECT 'managed_lessor_not_mandator'::text, m.org_id, m.case_id, m.id
      FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
     WHERE m.org_id = v_org.id AND m.relation = 'lessor' AND k.case_kind = 'lease' AND k.business_type = 'managed'
       AND NOT EXISTS (SELECT 1 FROM org.case_links l
                         JOIN org.case_members w ON w.org_id = l.org_id AND w.case_id = l.prerequisite_case_id
                        WHERE l.org_id = k.org_id AND l.case_id = k.id AND l.kind = 'managed_under'
                          AND w.relation = 'mandator' AND w.party_id = m.party_id)) x;
  END LOOP;
  PERFORM set_config('app.org_id', v_prev, true), set_config('app.in_member_lookup', v_prev_lookup, true);
END
$$;
REVOKE ALL ON FUNCTION registry.case_member_basis_rows() FROM PUBLIC;

-- 平台營運者的入口。先呼叫 assert_operator()。
CREATE FUNCTION registry.case_member_basis_review()
RETURNS TABLE (reason text, org_id text, case_id text, member_id text, readable boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM registry.assert_operator();
  RETURN QUERY SELECT r.reason, r.org_id, r.case_id, r.member_id, r.readable FROM registry.case_member_basis_rows() r;
END
$$;
REVOKE ALL ON FUNCTION registry.case_member_basis_review() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_member_basis_review() TO app_rw;

-- 盤點既有資料：各類有幾筆（只印數字）。
DO $$
DECLARE
  v_lessor  integer;
  v_owner   integer;
  v_legacy  integer;
  v_seat    integer;
  v_managed integer;
BEGIN
  SELECT count(*) FILTER (WHERE r.reason = 'unsourced_master_lease_lessor'),
         count(*) FILTER (WHERE r.reason = 'unsourced_master_lease_owner'),
         count(*) FILTER (WHERE r.reason = 'legacy_lessor_as_owner'),
         count(*) FILTER (WHERE r.reason = 'seat_without_basis'),
         count(*) FILTER (WHERE r.reason = 'managed_lessor_not_mandator')
    INTO v_lessor, v_owner, v_legacy, v_seat, v_managed
    FROM registry.case_member_basis_rows() r;
  RAISE NOTICE '待核對的案件成員列：沒有來源申請的包租案件的出租人 % 筆，轉租屋主（不擋）% 筆，轉租屋主就是那位出租人 % 筆，分不出誰派的簽章席位 % 筆，不是委託人的代管租賃出租人 % 筆', v_lessor, v_owner, v_legacy, v_seat, v_managed;
END
$$;
