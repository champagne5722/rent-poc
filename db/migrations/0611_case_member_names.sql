-- 組織替案件成員填的姓名存在成員列，不寫進跨組織共用的當事人
--
-- 之前：用 email 加成員時，填的姓名寫進 control.parties.display_name。那張表每個組織都讀得到，而且先寫的留著：
-- 別的組織用同一個 email 加成員時，看到的是前一個組織填的姓名；還沒註冊的人之後自己註冊，帳號名稱是別人先填的那一個。
-- 現在：
--   - org.case_members.display_name：案件所在的組織替這位成員填的姓名。看得到這一列成員的人才讀得到（主辦組織、本人、出租人、委託人、受託人）。
--   - control.parties.display_name 只當帳號名稱。用 email 新建當事人時一律由 email 推導（和本人自己註冊時相同），
--     由應用程式寫入（src/lib/case-store/repository.ts 的 findOrCreateParty）。
--   - 讀案件裡某個人的姓名一律經 org.case_party_name：成員列上填的姓名 → 當事人有帳號時的帳號名稱 → 空字串。
-- 已簽的契約不受影響：契約上的姓名在送簽時已經寫進合約欄位與簽署人列，不讀這裡。
--
-- 既有資料：
--   - 這個 migration 只補新欄位（下面的 DO 區塊），不改 control.parties 的任何一列。
--   - 既有當事人的名稱如果是別的組織在這個修正之前填的，仍留在 control.parties.display_name。
--     要不要改回由 email 推導的名稱，是不可逆的修改，留給使用者決定（PR 的待決定題目），不在這裡做。

ALTER TABLE org.case_members ADD COLUMN display_name text
  CONSTRAINT case_members_display_name_not_blank CHECK (display_name IS NULL OR btrim(display_name) <> '');

-- 在一件案件裡，某位當事人顯示成什麼姓名。
-- 誰能呼叫：app_rw。以呼叫者的身分執行（不是定義者），成員列照呼叫者的讀取政策篩選，所以讀不到成員列的人拿不到填的姓名。
-- 帳號名稱只在當事人有帳號時才回：沒有帳號的當事人，名稱是別人加成員時由 email 推導出來的，回了等於透露 email 的一部分。
CREATE FUNCTION org.case_party_name(p_case_id text, p_party_id text) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    (SELECT m.display_name FROM org.case_members m
      WHERE m.case_id = p_case_id AND m.party_id = p_party_id AND m.display_name IS NOT NULL
      ORDER BY lower(m.valid_period) DESC, m.id DESC LIMIT 1),
    (SELECT p.display_name FROM control.parties p
      WHERE p.id = p_party_id AND EXISTS (SELECT 1 FROM control.users u WHERE u.party_id = p.id)),
    '')
$$;
REVOKE ALL ON FUNCTION org.case_party_name(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_party_name(text, text) TO app_rw;

-- 同一個問題，不指定案件：目前的組織在自己的案件裡替這個人填的姓名（最近的一列），沒有填過時是他的帳號名稱。
-- 給收款帳戶持有人的選單用。只看目前組織自己的成員列，別的組織填的姓名不會出現。
CREATE FUNCTION org.org_party_name(p_party_id text) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(
    (SELECT m.display_name FROM org.case_members m
      WHERE m.org_id = current_setting('app.org_id', true) AND m.party_id = p_party_id AND m.display_name IS NOT NULL
      ORDER BY lower(m.valid_period) DESC, m.id DESC LIMIT 1),
    (SELECT p.display_name FROM control.parties p
      WHERE p.id = p_party_id AND EXISTS (SELECT 1 FROM control.users u WHERE u.party_id = p.id)),
    '')
$$;
REVOKE ALL ON FUNCTION org.org_party_name(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.org_party_name(text) TO app_rw;

-- 補既有的承租人與共同承租人列。只寫新欄位，能重跑（只補空值）。來源只用這個組織自己填過的：
--   1. 承租人：同一件案件的合約欄位裡，乙方 email 相同的那一份填的姓名（tenantName）。
--   2. 其餘：當事人不是本人註冊時建立的，而且這個組織是最早把他加成成員的（當事人就是那一次建立的，名稱是這個組織填的）。
-- 其他組織後來用同一個 email 加的列不補：那個名稱不是它填的。那些列在畫面上是空的，更正 email 或重新加入時會寫入自己填的姓名。
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（同 0541）。
DO $$
DECLARE
  v_org        record;
  v_row        record;
  v_first      jsonb := '{}'::jsonb;
  v_from_contract integer := 0;
  v_from_party integer := 0;
  v_count      integer;
BEGIN
  -- 每位當事人最早的承租人或共同承租人列在哪個組織
  FOR v_org IN SELECT id FROM control.orgs ORDER BY id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    FOR v_row IN
      SELECT m.party_id, min(m.created_at) AS first_at FROM org.case_members m
       WHERE m.org_id = v_org.id AND m.relation IN ('lessee', 'co_lessee') GROUP BY m.party_id
    LOOP
      IF NOT v_first ? v_row.party_id OR (v_first -> v_row.party_id ->> 'at')::timestamptz > v_row.first_at THEN
        v_first := v_first || jsonb_build_object(v_row.party_id, jsonb_build_object('org', v_org.id, 'at', v_row.first_at));
      END IF;
    END LOOP;
  END LOOP;

  FOR v_org IN SELECT id FROM control.orgs ORDER BY id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);

    UPDATE org.case_members m SET display_name = s.name
      FROM (SELECT m2.id,
                   (SELECT btrim(c.fields ->> 'tenantName') FROM org.contracts c
                     WHERE c.org_id = m2.org_id AND c.case_id = m2.case_id
                       AND lower(btrim(c.fields ->> 'tenantEmail')) = p.email
                       AND btrim(coalesce(c.fields ->> 'tenantName', '')) <> ''
                     ORDER BY c.id DESC LIMIT 1) AS name
              FROM org.case_members m2 JOIN control.parties p ON p.id = m2.party_id
             WHERE m2.org_id = v_org.id AND m2.relation = 'lessee' AND m2.display_name IS NULL) s
     WHERE m.org_id = v_org.id AND m.id = s.id AND s.name IS NOT NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_from_contract := v_from_contract + v_count;

    UPDATE org.case_members m SET display_name = btrim(p.display_name)
      FROM control.parties p
     WHERE m.org_id = v_org.id AND p.id = m.party_id AND m.relation IN ('lessee', 'co_lessee') AND m.display_name IS NULL
       AND btrim(p.display_name) <> ''
       AND v_first -> m.party_id ->> 'org' = v_org.id
       AND NOT EXISTS (SELECT 1 FROM control.users u WHERE u.party_id = p.id AND u.created_at <= p.created_at);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_from_party := v_from_party + v_count;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '案件成員的姓名：由合約欄位補 % 列，由建立當事人的組織補 % 列', v_from_contract, v_from_party;
END
$$;
