-- 組織替案件成員填的姓名只存在自己的成員列；當事人的名稱不由別人決定
--
-- 之前：用 email 加成員時，填的姓名寫進 control.parties.display_name。那張表不分組織，而且先寫的留著：
-- 別的組織用同一個 email 加成員時讀到前一個組織填的姓名；還沒註冊的人之後自己註冊，帳號名稱是別人先填的那一個。
--
-- 現在：
--   1. org.case_members.display_name：案件所在的組織替這位成員填的姓名。讀得到這一列成員的人才讀得到（成員列既有的讀取政策）。
--   2. control.parties.display_name 只當帳號名稱。應用程式的連線寫入時一律是 email 的 @ 前段（下面的觸發器），
--      別的組織填什麼都不會進來。代辦帳號的名稱由定義者函式寫入（registry 的代辦確認），不受影響。
--   3. 既有的名稱查不出是誰填的：不是 email 的 @ 前段、也不是代辦帳號的，一律搬到 control.party_unverified_names
--      （網站的連線讀不到），當事人的名稱改回 email 的 @ 前段。不猜是哪個組織填的，也不補進任何成員列。
--   4. 讀案件裡某個人的姓名一律經 org.case_party_name。
--
-- 既有成員列一列都不改（不觸發成員列的版本紀錄與鏡像）。既有承租人的姓名在讀取時取自同一件案件的合約欄位
-- （主辦組織自己填的乙方姓名）；既有共同承租人沒有主辦組織自己留下的姓名，顯示空白，由主辦組織重新填寫。
-- 已簽的契約不受影響：契約上的姓名在送簽時已經寫進合約欄位與簽署人列，不讀這裡。
--
-- 舊版程式在流量切換前仍在服務：新增的欄位可為空，舊版不寫它；舊版寫進當事人的姓名被觸發器換成 email 的 @ 前段，
-- 舊版畫面在這段時間顯示的是 email 的 @ 前段。說明與還原步驟見 docs/deployment.md 的「案件成員的姓名」。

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

-- 在一件案件裡，某位當事人顯示成什麼姓名。
-- 誰能呼叫：app_rw。以呼叫者的身分執行（不是定義者）：成員列與合約照呼叫者的讀取政策篩選，讀不到的人拿不到填的姓名。
-- 順序：
--   1. 這件案件的成員列上填的姓名（最近的一列）。
--   2. 這個人在這件案件是承租人或共同承租人、成員列沒有姓名：同一件案件的合約欄位裡，乙方 email 相同的那一份填的乙方姓名。
--      沒有就是空字串，不回帳號名稱：被組織用 email 加進來的人，有沒有帳號、帳號叫什麼，不得從這裡看出來。
--   3. 其他人（建約的人、屋主、受託人、執業人員、記錄的人）：帳號名稱。
CREATE FUNCTION org.case_party_name(p_case_id text, p_party_id text) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    (SELECT m.display_name FROM org.case_members m
      WHERE m.case_id = p_case_id AND m.party_id = p_party_id AND m.display_name IS NOT NULL
      ORDER BY lower(m.valid_period) DESC, m.id DESC LIMIT 1),
    CASE WHEN EXISTS (SELECT 1 FROM org.case_members m
                       WHERE m.case_id = p_case_id AND m.party_id = p_party_id AND m.relation IN ('lessee', 'co_lessee'))
      -- 合約從成員列的 org_id 與 case_id 找（contracts_case 索引），不整張掃
      THEN (SELECT btrim(c.fields ->> 'tenantName')
              FROM org.case_members m
              JOIN org.contracts c ON c.org_id = m.org_id AND c.case_id = m.case_id
              JOIN control.parties a ON a.id = m.party_id
             WHERE m.case_id = p_case_id AND m.party_id = p_party_id AND m.relation IN ('lessee', 'co_lessee')
               AND lower(btrim(c.fields ->> 'tenantEmail')) = a.email
               AND btrim(coalesce(c.fields ->> 'tenantName', '')) <> ''
             ORDER BY c.id DESC LIMIT 1)
      ELSE (SELECT a.display_name FROM control.parties a WHERE a.id = p_party_id)
    END,
    '')
$$;
REVOKE ALL ON FUNCTION org.case_party_name(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_party_name(text, text) TO app_rw;

-- 同一個問題，不指定案件：目前的組織在自己的案件裡替這個人填的姓名（最近的一列）。給收款帳戶持有人的選單用。
-- 沒有填過時：他是目前組織的成員，或在目前組織的案件裡有承租以外的關係，才回帳號名稱；只當過承租人或共同承租人的回空字串。
-- 只看目前組織自己的成員列，別的組織填的姓名不會出現。
CREATE FUNCTION org.org_party_name(p_party_id text) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    (SELECT m.display_name FROM org.case_members m
      WHERE m.org_id = current_setting('app.org_id', true) AND m.party_id = p_party_id AND m.display_name IS NOT NULL
      ORDER BY lower(m.valid_period) DESC, m.id DESC LIMIT 1),
    CASE WHEN EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                       WHERE om.org_id = current_setting('app.org_id', true) AND u.party_id = p_party_id)
           OR EXISTS (SELECT 1 FROM org.case_members m
                       WHERE m.org_id = current_setting('app.org_id', true) AND m.party_id = p_party_id
                         AND m.relation NOT IN ('lessee', 'co_lessee'))
      THEN (SELECT a.display_name FROM control.parties a WHERE a.id = p_party_id)
    END,
    '')
$$;
REVOKE ALL ON FUNCTION org.org_party_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.org_party_name(text) TO app_rw;
