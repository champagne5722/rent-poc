-- 組織替案件成員填的姓名只存在自己的成員列；當事人的名稱不由別人決定
--
-- 之前：用 email 加成員時，填的姓名寫進 control.parties.display_name。那張表不分組織，而且先寫的留著：
-- 別的組織用同一個 email 加成員時讀到前一個組織填的姓名；還沒註冊的人之後自己註冊，帳號名稱是別人先填的那一個。
--
-- 現在：
--   1. org.case_members.display_name：案件所在的組織（主辦組織）替這位成員填的姓名，只給主辦組織看。
--   2. control.parties.display_name 只當帳號名稱。應用程式的連線寫入時一律是 email 的 @ 前段（下面的觸發器），
--      別的組織填什麼都不會進來。代辦帳號的名稱由定義者函式寫入（registry 的代辦確認），不受影響。
--   3. 既有的名稱查不出是誰填的：不是 email 的 @ 前段、也不是代辦帳號的，一律搬到 control.party_unverified_names
--      （網站的連線讀不到），當事人的名稱改回 email 的 @ 前段。不猜是哪個組織填的，也不補進任何成員列。
--   4. 讀案件裡某個人的姓名，來源只有一處：org.case_member_name（一列成員）。
--      org.case_party_name（案件加當事人）與 org.org_party_name（收款帳戶持有人的選單）只負責挑是哪一列，姓名都由它回答。
--
-- 既有成員列一列都不改（不觸發成員列的版本紀錄與鏡像）。既有承租人的姓名在讀取時取自同一件案件的合約欄位
-- （主辦組織自己填的乙方姓名），更正過 email 的沿同一件案件的更正紀錄找回去；既有共同承租人沒有主辦組織自己留下的姓名，
-- 顯示空白，由主辦組織重新填寫。已簽的契約不受影響：契約上的姓名在送簽時已經寫進合約欄位與簽署人列，不讀這裡。
-- 上線前送簽的點交證明不改檔，這裡只印出可能受影響的筆數（第 4 段）。處理方式與還原步驟見 docs/deployment.md 的「案件成員的姓名」。

-- ============================================================================
-- 1. 成員列上的姓名

ALTER TABLE org.case_members ADD COLUMN display_name text
  CONSTRAINT case_members_display_name_not_blank CHECK (display_name IS NULL OR btrim(display_name) <> '');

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
--   主辦組織：成員列上填的姓名。承租人沒有填的，取同一件案件合約上的乙方姓名。承租人與共同承租人都沒有時是空字串，
--     不回帳號名稱：被組織用 email 加進來的人，有沒有帳號、帳號叫什麼，不得從這裡看出來。其他關係沒有填的，是帳號名稱。
--   別的組織與承租人端：只有自己是當事人、已經完成的合約上寫的姓名。自己那一列沒有合約時是自己的帳號名稱。
--     其他情況是空值（NULL），代表沒有權限看；程式把它顯示成「沒有權限看姓名」（src/lib/case-store/party-name-sql.ts）。
--     成員列上填的姓名在任何情況都不回。
-- 這個交易是不是以主辦組織的身分讀：app.org_id 是案件所在的組織，而且 app.member_view 沒有設定。
--   案件成員的交易（withCaseMemberTx）也把 app.org_id 換成案件所在的組織，所以另外設 app.member_view = '1'（只在交易內有效）。
-- 這裡的函式都以呼叫者的身分執行（不是定義者）：成員列、合約與事件照呼叫者的讀取政策篩選。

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

-- 一列成員在同一件案件的合約上寫的姓名：出租人看甲方，承租人看乙方（email 含更正之前的），委託人與受託人看委託合約的兩方。
-- 其他關係（共同承租人、所有權人、執業人員）不在合約的當事人欄位，回空值。
-- p_reader 是空值：主辦組織自己讀，不限合約狀態。有值：只看這個人是當事人、已經完成的合約。
-- 同一個人結束過一段又回來：先取這一段期間建立的合約，再取已完成的，再取較新的。
CREATE FUNCTION org.case_member_contract_name(p_member_id text, p_reader text) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_row     record;
  v_side    text;
  v_rows    text[];
  v_parties text[];
  v_emails  text[];
  v_root    timestamptz;
  v_after   timestamptz;
  v_reader  text;
  v_tenant  text[];
  v_name    text;
BEGIN
  SELECT m.org_id, m.case_id, m.relation, upper(m.valid_period) AS until INTO v_row FROM org.case_members m WHERE m.id = p_member_id;
  v_side := CASE v_row.relation WHEN 'lessor' THEN 'landlord' WHEN 'lessee' THEN 'tenant' WHEN 'mandator' THEN 'mandator' WHEN 'mandatary' THEN 'mandatary' END;
  IF v_side IS NULL THEN RETURN NULL; END IF;

  SELECT array_agg(t.trail_member_id), array_agg(t.trail_party_id), array_agg(lower(a.email)), min(t.trail_from)
    INTO v_rows, v_parties, v_emails, v_root
    FROM org.case_member_trail(p_member_id) t JOIN control.parties a ON a.id = t.trail_party_id;
  -- 同一個人上一段同樣的關係什麼時候結束
  SELECT max(upper(o.valid_period)) INTO v_after FROM org.case_members o
   WHERE o.case_id = v_row.case_id AND o.relation = v_row.relation AND o.party_id = ANY (v_parties)
     AND NOT o.id = ANY (v_rows) AND upper(o.valid_period) <= v_root;

  IF p_reader IS NOT NULL THEN
    SELECT lower(a.email) INTO v_reader FROM control.parties a WHERE a.id = p_reader;
    IF v_reader IS NULL THEN RETURN NULL; END IF;
    -- 讀的人是承租人時，合約上可能是他更正之前的 email
    SELECT array_agg(lower(a.email)) INTO v_tenant
      FROM org.case_members m CROSS JOIN LATERAL org.case_member_trail(m.id) t JOIN control.parties a ON a.id = t.trail_party_id
     WHERE m.case_id = v_row.case_id AND m.party_id = p_reader AND m.relation = 'lessee';
  END IF;

  SELECT btrim(c.fields ->> (v_side || 'Name')) INTO v_name FROM org.contracts c
   WHERE c.org_id = v_row.org_id AND c.case_id = v_row.case_id
     AND lower(btrim(c.fields ->> (v_side || 'Email'))) = ANY (v_emails)
     AND btrim(coalesce(c.fields ->> (v_side || 'Name'), '')) <> ''
     AND (p_reader IS NULL
          OR (c.status = 'completed'
              AND (v_reader IN (lower(btrim(c.fields ->> 'landlordEmail')), lower(btrim(c.fields ->> 'mandatorEmail')), lower(btrim(c.fields ->> 'mandataryEmail')))
                   OR lower(btrim(c.fields ->> 'tenantEmail')) = ANY (coalesce(v_tenant, '{}') || v_reader))))
   ORDER BY (c.created_at >= coalesce(v_after, '-infinity') AND c.created_at < coalesce(v_row.until, 'infinity')) DESC,
            (c.status = 'completed') DESC, c.created_at DESC, c.id DESC
   LIMIT 1;
  RETURN v_name;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_contract_name(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_contract_name(text, text) TO app_rw;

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
  SELECT m.org_id, m.party_id, m.relation, m.display_name INTO v_row FROM org.case_members m WHERE m.id = p_member_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF v_row.org_id = current_setting('app.org_id', true) AND coalesce(current_setting('app.member_view', true), '') = '' THEN
    IF v_row.display_name IS NOT NULL THEN RETURN v_row.display_name; END IF;
    IF v_row.relation = 'lessee' THEN RETURN coalesce(org.case_member_contract_name(p_member_id, NULL), ''); END IF;
    IF v_row.relation = 'co_lessee' THEN RETURN ''; END IF;
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = v_row.party_id);
  END IF;

  IF v_reader IS NULL THEN RETURN NULL; END IF;
  v_name := org.case_member_contract_name(p_member_id, v_reader);
  IF v_name IS NULL AND v_row.party_id = v_reader THEN
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = v_reader);
  END IF;
  RETURN v_name;
END
$$;
REVOKE ALL ON FUNCTION org.case_member_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_member_name(text) TO app_rw;

-- 在一件案件裡，某位當事人顯示成什麼姓名。只負責挑是哪一列成員，姓名由 org.case_member_name 回答。
-- p_relation、p_at：這筆紀錄是以什麼關係、什麼時候做的（例如點交的確認）。有給就先挑關係相同、當時有效的那一列。
-- 其餘依序：現在有效的、承租人、共同承租人、其他關係、起點較晚的。
-- 不是這件案件成員的人（主辦組織的承辦人員、記錄的人）：在案件所在組織的交易裡是帳號名稱，其他交易是空值。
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
  IF EXISTS (SELECT 1 FROM org.cases c WHERE c.id = p_case_id AND c.org_id = current_setting('app.org_id', true)) THEN
    RETURN (SELECT a.display_name FROM control.parties a WHERE a.id = p_party_id);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_party_name(text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_party_name(text, text, text, timestamptz) TO app_rw;

-- 同一個問題，不指定案件：目前的組織在自己主辦的案件裡怎麼稱呼這個人。給收款帳戶持有人的選單用。
-- 逐列問 org.case_member_name（所以合約上的姓名與更正紀錄都算），取第一個不是空白的：現在有效的先、承租人先、起點較晚的先。
-- 都沒有時：他是目前組織的成員才回帳號名稱，否則是空字串。只看目前組織自己的成員列，別的組織填的姓名不會出現。
CREATE FUNCTION org.org_party_name(p_party_id text) RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org    text := current_setting('app.org_id', true);
  v_member text;
  v_name   text;
BEGIN
  FOR v_member IN
    SELECT m.id FROM org.case_members m WHERE m.org_id = v_org AND m.party_id = p_party_id
     ORDER BY (m.valid_period @> now()) DESC, CASE m.relation WHEN 'lessee' THEN 0 WHEN 'co_lessee' THEN 1 ELSE 2 END, lower(m.valid_period) DESC, m.id DESC
  LOOP
    v_name := org.case_member_name(v_member);
    IF v_name <> '' THEN RETURN v_name; END IF;
  END LOOP;
  RETURN coalesce(
    (SELECT a.display_name FROM control.parties a
      WHERE a.id = p_party_id
        AND EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id WHERE om.org_id = v_org AND u.party_id = p_party_id)),
    '');
END
$$;
REVOKE ALL ON FUNCTION org.org_party_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.org_party_name(text) TO app_rw;

-- ============================================================================
-- 4. 上線前送簽的點交證明：不改檔，只印筆數
--
-- 點交證明送簽時，承租人與共同承租人的簽署人姓名取自當時的當事人名稱，那個名稱可能是別的組織先填的，已經印在 PDF 上。
-- 可能受影響：已送簽（簽署中或已完成）的證明，有任何一位乙方簽署人，其姓名不是同一件案件的合約上同一個 email 的乙方姓名。
-- 包租案件的乙方是業者，簽署人姓名取自登錄資料，不算。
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
