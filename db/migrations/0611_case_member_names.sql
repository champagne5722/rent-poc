-- 組織替案件成員填的姓名放在主辦組織自己的表，由組織隔離擋住；當事人的名稱不由別人決定
--
-- 之前：用 email 加成員時，填的姓名寫進 control.parties.display_name。那張表不分組織，而且先寫的留著：
-- 別的組織用同一個 email 加成員時讀到前一個組織填的姓名；還沒註冊的人之後自己註冊，帳號名稱是別人先填的那一個。
--
-- 現在：
--   1. org.case_member_names：主辦組織替一列成員填的姓名。只有主辦組織自己開的交易讀得到、寫得進（下面的 org_isolation）。
--      不放在 org.case_members：那一列同案的出租人、委託人、受託人與本人都讀得到（peer_read、self_read）。
--   2. control.parties.display_name 只當帳號名稱。應用程式的連線寫入時一律是 email 的 @ 前段（下面的觸發器），
--      別的組織填什麼都不會進來。代辦帳號的名稱由定義者函式寫入（registry 的代辦確認），不受影響。
--   3. 既有的名稱查不出是誰填的：不是 email 的 @ 前段、也不是代辦帳號的，一律搬到 control.party_unverified_names
--      （網站的連線讀不到），當事人的名稱改回 email 的 @ 前段。不猜是哪個組織填的，也不補進任何一張表。
--   4. 讀案件裡某個人的姓名，來源只有一處：org.case_member_name（一列成員）。
--      org.case_party_name（案件加當事人）與 org.org_party_name（收款帳戶持有人的選單）只負責挑是哪一列，姓名都由它回答。
--      印在點交證明上的姓名另有規則（簽的人都看得到）：org.case_member_document_name。
--   5. 點交證明送簽處理中，承租人與共同承租人的成員列和姓名不得改（第 4 段）。
--   6. 收款帳戶的持有人是當事人時，帳戶不另存姓名，讀取時問 org.org_party_name（第 6 段）。
--   7. 轉租通知（內文有次承租人的姓名與通訊地址）的收件人，屋主的關係要現在還算數（第 7 段）。
--
-- 既有成員列一列都不改（不觸發成員列的版本紀錄與鏡像）。既有成員的姓名在讀取時取自同一件案件的合約欄位
-- （主辦組織自己填的甲方、乙方姓名），更正過 email 的沿同一件案件的更正紀錄找回去；既有共同承租人沒有主辦組織自己留下的姓名，
-- 顯示「未填姓名」，由主辦組織重新填寫。已簽的契約不受影響：契約上的姓名在送簽時已經寫進合約欄位與簽署人列，不讀這裡。
-- 上線前送簽的點交證明不改檔，這裡只印出可能受影響的筆數（第 5 段）。處理方式與還原步驟見 docs/deployment.md 的「案件成員的姓名」。

-- ============================================================================
-- 1. 主辦組織替成員填的姓名

-- 誰能讀寫：只有主辦組織自己開的交易。條件有兩個，都要成立：
--   app.org_id      這個交易現在的組織（每張 org 表都看它）。
--   app.home_org_id 這個交易是哪個組織自己開的。只有 withTx 的 org 與 operator 脈絡在開交易時設定（src/lib/pg/with-tx.ts）。
-- 中途把 app.org_id 換成案件所在組織的交易（案件成員的寫入 withCaseMemberTx、接手的組織 withCaseHandlerTx、定義者函式）
-- 不會跟著換 app.home_org_id，所以讀不到也寫不進。新增這一類交易時不必記得另外設旗標：沒有設就是讀不到。
-- 案件換手之後，前一手讀不到（和其他案件資料相同，0532）；接手的組織本來就讀不到前一手填的。
-- 沒有 self_read、peer_read：案件成員與別的組織一律讀不到這張表，不論查哪一欄、經哪個函式。
CREATE TABLE org.case_member_names (
  -- 成員列的編號（org.case_members.id）：一列成員最多一個姓名
  id           text PRIMARY KEY,
  org_id       text NOT NULL REFERENCES control.orgs (id),
  case_id      text NOT NULL,
  display_name text NOT NULL CONSTRAINT case_member_names_not_blank CHECK (btrim(display_name) <> ''),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, id) REFERENCES org.case_members (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id)
);
ALTER TABLE org.case_member_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_member_names FORCE ROW LEVEL SECURITY;
CREATE INDEX case_member_names_by_case ON org.case_member_names (org_id, case_id);

CREATE POLICY org_isolation ON org.case_member_names
  USING (org_id = current_setting('app.org_id', true)
         AND org_id = current_setting('app.home_org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
              AND org_id = current_setting('app.home_org_id', true)
              AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- 這個交易是不是這個組織自己開的（和上面的政策同一個條件）。讀姓名的函式用它決定走主辦組織的規則還是別人的規則。
CREATE FUNCTION org.is_own_org(p_org_id text) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(p_org_id = current_setting('app.org_id', true) AND p_org_id = current_setting('app.home_org_id', true), false)
$$;
REVOKE ALL ON FUNCTION org.is_own_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.is_own_org(text) TO app_rw;

-- ============================================================================
-- 2. 當事人的名稱只由 email 推導

-- 查不出來源的既有名稱。只留著備查與還原，沒有任何程式讀它。
-- 誰能讀寫：只有 app_owner。app_rw 沒有任何權限。
CREATE TABLE control.party_unverified_names (
  party_id     text PRIMARY KEY REFERENCES control.parties (id),
  display_name text NOT NULL,
  moved_at     timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON control.party_unverified_names FROM PUBLIC, app_rw;

-- 應用程式的連線新增當事人時，名稱一律是 email 的 @ 前段（和本人自己註冊時相同）。
-- 例外只有資料庫擁有者的身分：migration，以及擁有者的定義者函式（代辦確認建立代辦帳號，名稱是屋主確認過的）。
-- 網站的連線沒有修改當事人的權限（0010），所以新增是唯一的寫入路徑。
CREATE FUNCTION control.account_name_from_email() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'app_owner' AND NOT (SELECT r.rolsuper FROM pg_roles r WHERE r.rolname = current_user) THEN
    NEW.display_name := split_part(NEW.email, '@', 1);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION control.account_name_from_email() FROM PUBLIC;

CREATE TRIGGER parties_account_name BEFORE INSERT ON control.parties
  FOR EACH ROW EXECUTE FUNCTION control.account_name_from_email();

-- 既有資料。能重跑：已經搬過的不再搬，名稱已經是 email 的 @ 前段的不動。只印筆數。
-- names-data:start
DO $$
DECLARE
  v_moved integer;
BEGIN
  INSERT INTO control.party_unverified_names (party_id, display_name)
  SELECT p.id, p.display_name FROM control.parties p
   WHERE p.display_name <> split_part(p.email, '@', 1)
     AND NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.party_id = p.id)
  ON CONFLICT (party_id) DO NOTHING;

  UPDATE control.parties p SET display_name = split_part(p.email, '@', 1)
   WHERE p.display_name <> split_part(p.email, '@', 1)
     AND NOT EXISTS (SELECT 1 FROM registry.proxy_owners po WHERE po.party_id = p.id);
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  RAISE NOTICE '當事人名稱：來源查不出、改回 email 的 @ 前段 % 筆', v_moved;
END
$$;
-- names-data:end

-- ============================================================================
-- 3. 讀姓名
--
-- 誰看得到什麼（規則只寫在 org.case_member_name）：
--   主辦組織自己的交易：自己替這一列填的姓名（org.case_member_names）。沒有填的，取同一件案件自己的合約上那一方的姓名
--     （出租人看甲方、承租人看乙方、委託人看委託人；業者那一方是公司名稱，不取）。都沒有時：承租人與共同承租人是空字串，
--     不回帳號名稱（被組織用 email 加進來的人，有沒有帳號、帳號叫什麼，不得從這裡看出來）；自己組織的人與其他關係是帳號名稱。
--   別的組織、承租人端與中途切到主辦組織的交易：
--     看自己那一列是自己的帳號名稱。看別人，只有「自己簽過、已經完成的合約」上寫的姓名；其他情況是空值（NULL），
--     程式把它顯示成「沒有權限看姓名」（src/lib/case-store/party-name-sql.ts）。主辦組織填的姓名不在他們讀得到的任何一張表。
--   「自己簽過的合約」依契約類型實際的兩方判斷（org.contract_party_sides）：租賃、包租、轉租是甲方與乙方，委託管理與委託租賃是委託人與受託人。
--     業者那一方的 Email 欄位是代表公司簽署的人。合約上留著的其他欄位不算。
-- 這裡的函式都以呼叫者的身分執行（不是定義者）：成員列、姓名、合約與事件照呼叫者的讀取政策篩選，函式拿不到呼叫者本來讀不到的列。
-- 函式不收「讀的人是誰」這類參數：讀的人一律取自交易的設定。

-- 契約類型的兩方：案件成員的哪一種關係對到合約的哪一組欄位（<side>Name、<side>Email），以及那一方是不是業者（執業主體）。
-- 和 src/lib/contract-types 的定義相同（party、practiceRoleOf）；src/lib/case-store/contract-party-sides.test.ts 逐類型比對。
CREATE FUNCTION org.contract_party_sides(p_contract_type text)
RETURNS TABLE (relation text, side text, is_practice boolean)
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT x.relation, x.side, x.is_practice
    FROM (VALUES
      ('lease', 'lessor', 'landlord', false), ('lease', 'lessee', 'tenant', false),
      ('master_lease', 'lessor', 'landlord', false), ('master_lease', 'lessee', 'tenant', true),
      ('sublease', 'lessor', 'landlord', true), ('sublease', 'lessee', 'tenant', false),
      ('management', 'mandator', 'mandator', false), ('management', 'mandatary', 'mandatary', true),
      ('letting_mandate', 'mandator', 'mandator', false), ('letting_mandate', 'mandatary', 'mandatary', true)
    ) AS x (contract_type, relation, side, is_practice)
   WHERE x.contract_type = p_contract_type
$$;
REVOKE ALL ON FUNCTION org.contract_party_sides(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.contract_party_sides(text) TO app_rw;

-- 一列成員沿同一件案件的更正紀錄（member_replaced）往回走到最早的那一列，含自己。沒有更正過就只有自己。
-- 更正 email 會關掉舊的一列、用新的當事人開一列，事件的發生時間就是新列的起點，所以落在這一列有效期間裡的「更正成這個人」就是它的來源。
CREATE FUNCTION org.case_member_trail(p_member_id text)
RETURNS TABLE (trail_member_id text, trail_party_id text, trail_from timestamptz)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row  record;
  v_from record;
  v_seen text[] := '{}';
BEGIN
  SELECT m.id, m.case_id, m.party_id, m.relation, lower(m.valid_period) AS since, upper(m.valid_period) AS until
    INTO v_row FROM org.case_members m WHERE m.id = p_member_id;
  WHILE FOUND LOOP
    trail_member_id := v_row.id;
    trail_party_id := v_row.party_id;
    trail_from := v_row.since;
    RETURN NEXT;
    v_seen := v_seen || v_row.id;
    EXIT WHEN v_row.relation NOT IN ('lessee', 'co_lessee');
    SELECT e.payload ->> 'fromPartyId' AS party_id, e.occurred_at INTO v_from FROM org.case_events e
     WHERE e.case_id = v_row.case_id AND e.type = 'member_replaced'
       AND e.payload ->> 'relation' = v_row.relation AND e.payload ->> 'toPartyId' = v_row.party_id
       AND e.occurred_at >= v_row.since AND (v_row.until IS NULL OR e.occurred_at < v_row.until)
     ORDER BY e.occurred_at, e.id LIMIT 1;
    EXIT WHEN NOT FOUND;
    SELECT m.id, m.case_id, m.party_id, m.relation, lower(m.valid_period) AS since, upper(m.valid_period) AS until
      INTO v_row FROM org.case_members m
     WHERE m.case_id = v_row.case_id AND m.relation = v_row.relation AND m.party_id = v_from.party_id
       AND lower(m.valid_period) <= v_from.occurred_at AND NOT m.id = ANY (v_seen)
     ORDER BY lower(m.valid_period) DESC, m.id DESC LIMIT 1;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_trail(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_trail(text) TO app_rw;

-- 一列成員在同一件案件的合約上寫的姓名：照 org.contract_party_sides 找這個關係對到的那一方，Email 相同的才算（含更正之前的）。
-- 共同承租人、所有權人、執業人員不在合約的當事人欄位，回空值。
-- 主辦組織自己的交易：自己的合約，不限狀態；p_completed_only 為真時只看已完成的。業者那一方（公司名稱）不取。
-- 其他交易：只看已經完成、而且讀的人（app.party_id）是那份合約實際兩方之一的合約。讀的人是承租人時，合約上可能是他更正之前的 Email。
-- 讀的人在那一方的成員列要還算數（org.case_member_live，0610）：因為在職才代表主辦組織簽的人，離開組織之後不再算自己簽過，
-- 同案另有別的身分（例如共同承租人）也一樣。
-- p_completed_only 只會讓結果更少，不能放寬。
-- 同一個人結束過一段又回來：先取這一段期間建立的合約，再取已完成的，再取較新的。
CREATE FUNCTION org.case_member_contract_name(p_member_id text, p_completed_only boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row     record;
  v_own     boolean;
  v_reader  text := nullif(current_setting('app.party_id', true), '');
  v_rows    text[];
  v_parties text[];
  v_emails  text[];
  v_root    timestamptz;
  v_after   timestamptz;
  v_mine    text[];
  v_name    text;
BEGIN
  SELECT m.org_id, m.case_id, m.relation, upper(m.valid_period) AS until INTO v_row FROM org.case_members m WHERE m.id = p_member_id;
  IF NOT FOUND OR v_row.relation NOT IN ('lessor', 'lessee', 'mandator', 'mandatary') THEN RETURN NULL; END IF;
  v_own := org.is_own_org(v_row.org_id);

  IF NOT v_own THEN
    IF v_reader IS NULL THEN RETURN NULL; END IF;
    -- 讀的人的 Email：帳號的，加上他在這件案件當承租人時更正之前的
    SELECT array_agg(DISTINCT x.email) INTO v_mine
      FROM (SELECT lower(a.email) AS email FROM control.parties a WHERE a.id = v_reader
            UNION ALL
            SELECT lower(a.email) FROM org.case_members m CROSS JOIN LATERAL org.case_member_trail(m.id) t JOIN control.parties a ON a.id = t.trail_party_id
             WHERE m.case_id = v_row.case_id AND m.party_id = v_reader AND m.relation = 'lessee') x;
    IF v_mine IS NULL THEN RETURN NULL; END IF;
  END IF;

  SELECT array_agg(t.trail_member_id), array_agg(t.trail_party_id), array_agg(lower(a.email)), min(t.trail_from)
    INTO v_rows, v_parties, v_emails, v_root
    FROM org.case_member_trail(p_member_id) t JOIN control.parties a ON a.id = t.trail_party_id;
  -- 同一個人上一段同樣的關係什麼時候結束
  SELECT max(upper(o.valid_period)) INTO v_after FROM org.case_members o
   WHERE o.case_id = v_row.case_id AND o.relation = v_row.relation AND o.party_id = ANY (v_parties)
     AND NOT o.id = ANY (v_rows) AND upper(o.valid_period) <= v_root;

  SELECT btrim(c.fields ->> (s.side || 'Name')) INTO v_name
    FROM org.contracts c JOIN LATERAL org.contract_party_sides(c.contract_type) s ON s.relation = v_row.relation
   WHERE c.org_id = v_row.org_id AND c.case_id = v_row.case_id
     AND lower(btrim(c.fields ->> (s.side || 'Email'))) = ANY (v_emails)
     AND btrim(coalesce(c.fields ->> (s.side || 'Name'), '')) <> ''
     AND (NOT coalesce(p_completed_only, false) OR c.status = 'completed')
     AND CASE WHEN v_own THEN NOT s.is_practice
              ELSE c.status = 'completed'
                   AND EXISTS (SELECT 1 FROM org.contract_party_sides(c.contract_type) r
                                 JOIN org.case_members me ON me.case_id = v_row.case_id AND me.party_id = v_reader AND me.relation = r.relation
                                WHERE lower(btrim(c.fields ->> (r.side || 'Email'))) = ANY (v_mine)
                                  AND org.case_member_live(me.org_id, me.id)) END
   ORDER BY (c.created_at >= coalesce(v_after, '-infinity') AND c.created_at < coalesce(v_row.until, 'infinity')) DESC,
            (c.status = 'completed') DESC, c.created_at DESC, c.id DESC
   LIMIT 1;
  RETURN v_name;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_contract_name(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_contract_name(text, boolean) TO app_rw;

-- 姓名的唯一來源：一列成員顯示成什麼姓名（規則見上面「誰看得到什麼」）。
-- 每一列各自回答：同一個人在同一件案件有兩種關係，或結束過一段又回來，各用那一列自己的姓名，不互相蓋過。
CREATE FUNCTION org.case_member_name(p_member_id text) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row    record;
  v_reader text := nullif(current_setting('app.party_id', true), '');
  v_name   text;
BEGIN
  SELECT m.org_id, m.party_id, m.relation INTO v_row FROM org.case_members m WHERE m.id = p_member_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF org.is_own_org(v_row.org_id) THEN
    SELECT n.display_name INTO v_name FROM org.case_member_names n WHERE n.org_id = v_row.org_id AND n.id = p_member_id;
    IF v_name IS NOT NULL THEN RETURN v_name; END IF;
    v_name := org.case_member_contract_name(p_member_id);
    IF v_name IS NOT NULL THEN RETURN v_name; END IF;
    -- 承租人與共同承租人不回帳號名稱；例外是自己組織的人（包租案件的業者自己是承租人）
    IF v_row.relation IN ('lessee', 'co_lessee')
       AND NOT EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                        WHERE om.org_id = v_row.org_id AND u.party_id = v_row.party_id) THEN
      RETURN '';
    END IF;
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = v_row.party_id);
  END IF;

  IF v_reader IS NULL THEN RETURN NULL; END IF;
  IF v_row.party_id = v_reader THEN
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = v_reader);
  END IF;
  RETURN org.case_member_contract_name(p_member_id);
END
$$;
REVOKE ALL ON FUNCTION org.case_member_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_name(text) TO app_rw;

-- 印在點交證明上的姓名（簽署文件是簽的人共同的文件，上面的姓名簽的人都看得到）。只有主辦組織自己的交易問得到，其他交易回空值。
-- 有已經完成的合約，用合約上的姓名（簽的人本來就看過）。沒有的（例如共同承租人），用主辦組織填的；
-- 填的畫面寫明「會印在點交證明上，簽的人都看得到」。都沒有時是空字串，送簽前檢查會擋下並指到補填的地方。
CREATE FUNCTION org.case_member_document_name(p_member_id text) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org  text;
  v_name text;
BEGIN
  SELECT m.org_id INTO v_org FROM org.case_members m WHERE m.id = p_member_id;
  IF NOT FOUND OR NOT org.is_own_org(v_org) THEN RETURN NULL; END IF;
  v_name := org.case_member_contract_name(p_member_id, true);
  IF v_name IS NOT NULL THEN RETURN v_name; END IF;
  RETURN coalesce((SELECT n.display_name FROM org.case_member_names n WHERE n.org_id = v_org AND n.id = p_member_id), '');
END
$$;
REVOKE ALL ON FUNCTION org.case_member_document_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_document_name(text) TO app_rw;

-- 在一件案件裡，某位當事人顯示成什麼姓名。只負責挑是哪一列成員，姓名由 org.case_member_name 回答。
-- p_relation、p_at：這筆紀錄是以什麼關係、什麼時候做的（例如點交的確認）。有給就先挑關係相同、當時有效的那一列。
-- 其餘依序：現在有效的、承租人、共同承租人、其他關係、起點較晚的。
-- 不是這件案件成員的人（主辦組織處理修繕、補充點交、代記確認、記催告的人）：主辦組織自己開的交易與本人看到帳號名稱，其他交易是空值。
-- 只看 app.org_id 不夠：承租人端與接手的組織會中途把它換成案件所在的組織，所以和其他姓名一樣問 org.is_own_org。
CREATE FUNCTION org.case_party_name(p_case_id text, p_party_id text, p_relation text DEFAULT NULL, p_at timestamptz DEFAULT NULL) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_member text;
BEGIN
  SELECT m.id INTO v_member FROM org.case_members m
   WHERE m.case_id = p_case_id AND m.party_id = p_party_id
   ORDER BY coalesce(m.relation = p_relation, false) DESC, coalesce(m.valid_period @> p_at, false) DESC, (m.valid_period @> now()) DESC,
            CASE m.relation WHEN 'lessee' THEN 0 WHEN 'co_lessee' THEN 1 ELSE 2 END, lower(m.valid_period) DESC, m.id DESC
   LIMIT 1;
  IF FOUND THEN RETURN org.case_member_name(v_member); END IF;
  IF p_party_id = nullif(current_setting('app.party_id', true), '')
     OR EXISTS (SELECT 1 FROM org.cases c WHERE c.id = p_case_id AND org.is_own_org(c.org_id)) THEN
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = p_party_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_party_name(text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_party_name(text, text, text, timestamptz) TO app_rw;

-- 同一個問題，不指定案件：目前的組織在自己主辦的案件裡怎麼稱呼這個人。給收款帳戶的持有人與選單用。
-- 逐列問 org.case_member_name（所以合約上的姓名與更正紀錄都算），取第一個不是空白的：現在有效的先、承租人先、起點較晚的先。
-- 都沒有時：他是目前組織的成員，或在目前組織的案件裡沒有成員列（例如離開組織的同事，帳戶還在），回帳號名稱；否則是空字串。
-- 帳號名稱只給目前組織自己開的交易與本人：中途切過來的交易（承租人端、接手的組織）是空字串。
-- 只看目前組織自己的成員列，別的組織填的姓名不會出現。
CREATE FUNCTION org.org_party_name(p_party_id text) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_member  text;
  v_name    text;
  v_in_case boolean;
BEGIN
  FOR v_member IN
    SELECT m.id FROM org.case_members m WHERE m.org_id = v_org AND m.party_id = p_party_id
     ORDER BY (m.valid_period @> now()) DESC, CASE m.relation WHEN 'lessee' THEN 0 WHEN 'co_lessee' THEN 1 ELSE 2 END, lower(m.valid_period) DESC, m.id DESC
  LOOP
    v_name := org.case_member_name(v_member);
    IF v_name <> '' THEN RETURN v_name; END IF;
  END LOOP;
  v_in_case := FOUND;
  RETURN coalesce(
    (SELECT a.display_name FROM control.parties a
      WHERE a.id = p_party_id
        AND (p_party_id = nullif(current_setting('app.party_id', true), '') OR org.is_own_org(v_org))
        AND (NOT v_in_case
             OR EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id WHERE om.org_id = v_org AND u.party_id = p_party_id))),
    '');
END
$$;
REVOKE ALL ON FUNCTION org.org_party_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.org_party_name(text) TO app_rw;

-- ============================================================================
-- 4. 點交證明送簽處理中，承租人、共同承租人與他們的姓名不得改
--
-- 簽署人的姓名印在證明上、交給簽署服務，送出後改不了。送簽分兩個交易，中間呼叫簽署服務（和合約相同，0521）：
-- 第一個交易寫入一列 org.outbox（create_sign_task、sending），這裡用那一列判斷「送簽處理中」。
-- 送簽的兩個交易都先鎖案件，再核對簽署人和讀取當時相同（src/lib/inspection-certificates/send-flow.ts 的 verifyCertificateSend）。
-- 改的一方（改姓名、更正 Email、加入共同承租人）也先鎖案件，兩邊因此排隊：
--   改的一方先提交：送簽核對時看得到改動，不送，請人重新確認。
--   送簽的第一個交易先提交：改的一方等到鎖之後，在這裡看到送簽處理中，擋下（CS004）。
-- 這裡另外對案件列取 FOR SHARE：沒有先鎖案件就寫入的程式，也會等送簽的交易提交後才判斷。
-- 超過 10 分鐘沒有結果的列算中斷，不再擋（同 0521）；中斷的那次送簽之後才回來時，第二個交易再核對一次，不同就不成立。
-- 讀 org.outbox 與點交證明用呼叫者的身分與 RLS：改得到這些列的交易，app.org_id 必然是案件的組織。
-- 錯誤代碼固定是 CS004，應用程式把它轉成 409 與說明（src/lib/contract-sending.ts）。

-- 誰能呼叫：app_rw，只讀自己組織的列。VOLATILE（預設）：每次呼叫取新的快照，等到鎖之後才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.certificate_sending(p_org_id text, p_case_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM org.outbox o JOIN org.inspection_certificates ic ON ic.org_id = o.org_id AND ic.id = o.subject_id
     WHERE o.org_id = p_org_id AND o.subject_type = 'handover_certificate' AND ic.case_id = p_case_id
       AND o.action = 'create_sign_task' AND o.status = 'sending'
       AND o.updated_at > clock_timestamp() - interval '10 minutes');
END
$$;
REVOKE ALL ON FUNCTION org.certificate_sending(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.certificate_sending(text, text) TO app_rw;

CREATE FUNCTION org.refuse_while_certificate_sending(p_org_id text, p_case_id text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM org.cases c WHERE c.org_id = p_org_id AND c.id = p_case_id FOR SHARE;
  IF org.certificate_sending(p_org_id, p_case_id) THEN
    RAISE EXCEPTION '點交證明送簽處理中，承租人與共同承租人不得改' USING ERRCODE = 'CS004';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.refuse_while_certificate_sending(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.refuse_while_certificate_sending(text, text) TO app_rw;

-- 成員列只看承租人與共同承租人：出租人與簽章人員在證明上的姓名取自合約與登錄，不取這裡。
CREATE FUNCTION org.case_tenants_certificate_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.relation IN ('lessee', 'co_lessee') THEN
    PERFORM org.refuse_while_certificate_sending(OLD.org_id, OLD.case_id);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.relation IN ('lessee', 'co_lessee') THEN
    PERFORM org.refuse_while_certificate_sending(NEW.org_id, NEW.case_id);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.case_tenants_certificate_guard() FROM PUBLIC;
CREATE TRIGGER case_members_block_certificate_sending BEFORE INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.case_tenants_certificate_guard();

CREATE FUNCTION org.case_member_names_certificate_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM org.refuse_while_certificate_sending(OLD.org_id, OLD.case_id);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM org.refuse_while_certificate_sending(NEW.org_id, NEW.case_id);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_names_certificate_guard() FROM PUBLIC;
CREATE TRIGGER case_member_names_block_certificate_sending BEFORE INSERT OR UPDATE OR DELETE ON org.case_member_names
  FOR EACH ROW EXECUTE FUNCTION org.case_member_names_certificate_guard();

-- ============================================================================
-- 5. 上線前送簽的點交證明：不改檔，只印筆數
--
-- 點交證明送簽時，承租人與共同承租人的簽署人姓名取自當時的當事人名稱，那個名稱可能是別的組織先填的，已經印在 PDF 上。
-- 可能受影響：已送簽（簽署中或已完成）的證明，有任何一位乙方簽署人，其姓名不是同一件案件的合約上同一個 email 的乙方姓名。
-- 包租案件的乙方是業者，簽署人姓名取自登錄資料，不算。
-- 這個數字只用來找出要人工核對的範圍，不能證明每一份都正確：
--   不計入：送簽後已失效（撤回、作廢、逾期）的證明，簽署人當時也收到過檔案。
--   可能少算：別的組織先填的姓名剛好和合約上的相同。可能多算：主辦組織在簽約後合法更正過姓名。
-- 0 筆不代表所有歷史檔案都沒有問題。
-- 部署紀錄是公開的，只印筆數。執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0531）。
-- certificate-notice:start
DO $$
DECLARE
  v_org      record;
  v_n        integer;
  v_check    integer;
  v_sent     integer := 0;
  v_affected integer := 0;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT count(*), count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM org.sign_tasks t JOIN org.signers s ON s.org_id = t.org_id AND s.sign_task_id = t.id
              WHERE t.org_id = ic.org_id AND t.subject_type = 'handover_certificate' AND t.subject_id = ic.id AND s.role = 'party_b'
                AND NOT EXISTS (SELECT 1 FROM org.contracts c
                                 WHERE c.org_id = ic.org_id AND c.case_id = ic.case_id
                                   AND lower(btrim(c.fields ->> 'tenantEmail')) = lower(btrim(s.email))
                                   AND btrim(c.fields ->> 'tenantName') = btrim(s.name))))
      INTO v_n, v_check
      FROM org.inspection_certificates ic JOIN org.cases k ON k.org_id = ic.org_id AND k.id = ic.case_id
     WHERE ic.org_id = v_org.id AND ic.state IN ('signing', 'completed') AND k.case_kind <> 'master_lease';
    v_sent := v_sent + v_n;
    v_affected := v_affected + v_check;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '點交證明：上線前已送簽 % 筆，其中承租人姓名可能不是主辦組織自己填的 % 筆（不改檔）', v_sent, v_affected;
END
$$;
-- certificate-notice:end

-- ============================================================================
-- 6. 收款帳戶的持有人姓名
--
-- 之前：從選單挑持有人時，把當事人的名稱抄進 org.payment_accounts.holder_name，自動補的現金帳戶名稱也帶著它。
-- 那個名稱可能是別的組織先填的（第 2 段），抄進來之後看不出來源，和目前的姓名相同也不能證明是自己填的。
-- 現在：
--   持有人是當事人（holder_party_id 有值）：帳戶不存姓名，讀取時一律問 org.org_party_name，和持有人選單同一個來源。
--     主辦組織之後補填或更正姓名，帳戶跟著顯示，有分錄引用而鎖定的帳戶也一樣（鎖的是持有人是誰）。
--   持有人不是當事人（holder_kind 是 other）：姓名是這個組織自己打的，照舊存在 holder_name，不動。
-- 既有資料：原來的姓名與現金帳戶名稱搬到 control.payment_account_unverified_names 備查。
-- 帳戶編號、持有人是誰、銀行識別、停用時間、鎖定與分錄都不動。銀行帳戶的名稱是使用者自己打的，也不動。

ALTER TABLE org.payment_accounts ALTER COLUMN holder_name DROP NOT NULL;

-- 查不出來源的持有人姓名，與帶著它的現金帳戶名稱。只留著備查與還原，沒有任何程式讀它。
-- 誰能讀寫：只有 app_owner。app_rw 沒有任何權限。
CREATE TABLE control.payment_account_unverified_names (
  account_id   text PRIMARY KEY,
  holder_name  text NOT NULL,
  account_name text NOT NULL,
  moved_at     timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON control.payment_account_unverified_names FROM PUBLIC, app_rw;

-- 能重跑：已經搬過的不再搬。只印筆數。逐一換組織脈絡（做法同第 5 段），另設 app.home_org_id，讓 org.org_party_name 照主辦組織的規則回答。
-- 有分錄引用的帳戶不得改持有人欄位（payment_account_before_update）。這裡不是換持有人，所以在這一段停用那個觸發器。
-- account-names-data:start
ALTER TABLE org.payment_accounts DISABLE TRIGGER payment_account_before_update;
DO $$
DECLARE
  v_org   record;
  v_n     integer;
  v_moved integer := 0;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true), set_config('app.home_org_id', v_org.id, true);
    INSERT INTO control.payment_account_unverified_names (account_id, holder_name, account_name)
    SELECT a.id, a.holder_name, a.name FROM org.payment_accounts a
     WHERE a.org_id = v_org.id AND a.holder_party_id IS NOT NULL AND a.holder_name IS NOT NULL
    ON CONFLICT (account_id) DO NOTHING;

    -- 現金帳戶的自動名稱是「<姓名> 現金收取」，換成同一個來源的姓名；沒有姓名時是「現金收取」
    UPDATE org.payment_accounts a
       SET holder_name = NULL,
           name = CASE WHEN a.account_kind = 'cash' AND a.name LIKE '% 現金收取' THEN btrim(left(org.org_party_name(a.holder_party_id), 50) || ' 現金收取') ELSE a.name END
     WHERE a.org_id = v_org.id AND a.holder_party_id IS NOT NULL AND a.holder_name IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_moved := v_moved + v_n;
  END LOOP;
  PERFORM set_config('app.org_id', '', true), set_config('app.home_org_id', '', true);
  RAISE NOTICE '收款帳戶：不再存持有人姓名 % 筆', v_moved;
END
$$;
ALTER TABLE org.payment_accounts ENABLE TRIGGER payment_account_before_update;
-- account-names-data:end

-- 持有人是當事人就不得存姓名，不是當事人就必須有姓名
ALTER TABLE org.payment_accounts ADD CONSTRAINT payment_accounts_holder_name_source
  CHECK ((holder_party_id IS NULL) = (holder_name IS NOT NULL));

-- ============================================================================
-- 7. 轉租通知的收件人，屋主的關係要現在還算數
--
-- 通知的內文有次承租人的姓名與通訊地址。之前選收件人、寫入與寄出都只看成員列的期間：沒有來源申請的舊包租案件，
-- 出租人記的可能是業者自己的人，轉租案件沿用他當屋主；他離開組織之後列還在，仍收得到通知。
-- 「現在還算不算數」只有 org.case_member_live（0610）一個判斷，這裡不另寫：選收件人（程式）、寫入（觸發器）、寄出之前（程式）三處都問它。

-- 這個人現在是不是這件轉租案件的屋主，而且帳號的 email 就是這個地址。寫入的觸發器與寄出之前的檢查共用。
-- 不握住成員資格的鎖（p_hold 是 false）：合約完成的交易走到這裡時已經鎖了案件與稽核鏈，再等成員資格會違反鎖的順序（0610 第 0 節），
-- 可能和移除成員互等。不握也擋得住：選好收件人之後才成立的移除，寄出之前會再問一次。
-- 誰能呼叫：app_rw。以呼叫者的身分執行，讀得到哪些列由讀取政策決定，只回布林。
CREATE FUNCTION org.sublease_notice_recipient_valid(p_org_id text, p_case_id text, p_party_id text, p_email text) RETURNS boolean
LANGUAGE sql
VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
     WHERE m.org_id = p_org_id AND m.case_id = p_case_id AND m.party_id = p_party_id
       AND m.relation = 'owner' AND m.valid_period @> now()
       AND lower(btrim(p.email)) = lower(btrim(p_email))
       AND org.case_member_live(m.org_id, m.id, false))
$$;
REVOKE ALL ON FUNCTION org.sublease_notice_recipient_valid(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.sublease_notice_recipient_valid(text, text, text, text) TO app_rw;

-- 和 0040 相同，只有收件人的檢查改問上面的函式。
CREATE OR REPLACE FUNCTION org.sublease_owner_notices_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind  text;
  v_linked     text;
  v_current    text;
  v_email      org.notification_emails;
BEGIN
  SELECT k.case_kind, org.case_prerequisite_id(k.org_id, k.id, 'sublet_under'), org.case_contract_id(k.org_id, k.id)
    INTO v_case_kind, v_linked, v_current
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_case_kind IS DISTINCT FROM 'sublease' THEN
    RAISE EXCEPTION '只有轉租案件能記通知屋主';
  END IF;
  IF NEW.master_case_id IS DISTINCT FROM v_linked THEN
    RAISE EXCEPTION '通知記的包租案件必須是轉租案件連到的包租案件';
  END IF;

  -- 合約必須是這個案件目前的合約，是轉租合約，而且已經簽完。簽完之前沒有簽約這件事，也就沒有通知的義務
  IF v_current IS DISTINCT FROM NEW.contract_id OR NOT EXISTS (
       SELECT 1 FROM org.contracts c
        WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id AND c.case_id = NEW.case_id
          AND c.contract_type = 'sublease' AND c.status = 'completed') THEN
    RAISE EXCEPTION '通知必須對應轉租案件目前已簽完的轉租合約';
  END IF;

  IF NEW.origin = 'external_record' THEN
    -- 通知日期不得晚於台北日期的今天
    IF NEW.notified_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
      RAISE EXCEPTION '通知日期不得晚於今天';
    END IF;
    -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.requested_by_party_id <> current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '記錄人必須是目前請求的使用者';
    END IF;
    RETURN NEW;
  END IF;

  -- 收件人必須是案件現在有效、而且算數的 owner 成員，地址必須是他帳號的 email。呼叫端不能指定別的地址
  IF NOT org.sublease_notice_recipient_valid(NEW.org_id, NEW.case_id, NEW.owner_party_id, NEW.recipient_email) THEN
    RAISE EXCEPTION '收件人必須是轉租案件現在有效的屋主，地址必須是屋主帳號的 email';
  END IF;

  -- 留存的內容必須與實際排入寄送的那一封信一致，而且信還沒有寄出
  SELECT * INTO v_email FROM org.notification_emails e WHERE e.org_id = NEW.org_id AND e.id = NEW.notification_email_id;
  IF v_email.id IS NULL
     OR v_email.kind <> 'sublease.owner_notice'
     OR lower(btrim(v_email.to_email)) <> lower(btrim(NEW.recipient_email))
     OR v_email.subject <> NEW.subject
     OR v_email.body_text <> NEW.body_text
     OR v_email.sent_at IS NOT NULL THEN
    RAISE EXCEPTION '留存的收件地址、主旨與內文必須與排入寄送的信一致';
  END IF;
  RETURN NEW;
END
$$;
