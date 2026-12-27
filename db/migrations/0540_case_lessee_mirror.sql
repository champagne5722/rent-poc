-- 案件承租人的鏡像，給 0542「原租約已到期、房子還沒點交歸還」認同一位承租人用（#1705）
--
-- 分三個檔：0540 建鏡像與觸發器，0541 補既有案件，0542 才換上新的規則。規則生效時鏡像已經補好，部署中途不會把續約誤擋。

-- 每一件租賃或轉租案件現在的承租人，加上和他有更正 Email 紀錄相連的當事人（更正 Email 會換成新的當事人，仍是同一人）。
-- 為什麼要鏡像：同一個單位的案件可能屬於別的組織，org.case_members 有 FORCE RLS，換了脈絡就讀不到。
-- 有效的承租人連不成同一人時（#1268 之前換過人的舊資料）認不出是誰，不留任何一列，這件案件就沒有「同一位承租人」。
-- 只有觸發器與 0541 寫入。只認承租人（lessee），不含共同承租人（co_lessee）：共同承租人改當承租人簽約時算換了人，和續約的規則相同（#1475）。只放編號，不放姓名與 Email。app_rw 沒有任何權限。
CREATE TABLE registry.case_lessee_parties (
  case_id  text NOT NULL,
  party_id text NOT NULL,
  PRIMARY KEY (case_id, party_id)
);
REVOKE ALL ON registry.case_lessee_parties FROM PUBLIC, app_rw;

-- 重新算出一件案件的鏡像。讀取時自己換到案件所在的組織，做完換回來（同 0532 的 org.capture_case_record）：脈絡不對時讀不到成員，會把鏡像清空。
-- 和 src/lib/case-store/corrections.ts 的 samePerson 同一個意思：更正紀錄不論方向，連得起來就是同一人。
CREATE FUNCTION registry.refresh_case_lessee_parties(p_org_id text, p_case_id text) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', p_org_id, true);
  DELETE FROM registry.case_lessee_parties WHERE case_id = p_case_id;
  INSERT INTO registry.case_lessee_parties (case_id, party_id)
  WITH RECURSIVE active AS (
    SELECT m.party_id FROM org.case_members m
      JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id AND k.case_kind IN ('lease', 'sublease')
     WHERE m.org_id = p_org_id AND m.case_id = p_case_id AND m.relation = 'lessee' AND upper_inf(m.valid_period)
  ), corrected AS (
    SELECT e.payload ->> 'fromPartyId' AS a, e.payload ->> 'toPartyId' AS b FROM org.case_events e
     WHERE e.org_id = p_org_id AND e.case_id = p_case_id AND e.type = 'member_replaced' AND e.payload ->> 'relation' = 'lessee'
  ), same AS (
    SELECT min(party_id) AS party_id FROM active
    UNION
    SELECT CASE s.party_id WHEN c.a THEN c.b ELSE c.a END FROM same s JOIN corrected c ON s.party_id IN (c.a, c.b)
  )
  SELECT p_case_id, s.party_id FROM same s
   WHERE s.party_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM active a WHERE a.party_id NOT IN (SELECT x.party_id FROM same x WHERE x.party_id IS NOT NULL));
  PERFORM set_config('app.org_id', previous, true);
END
$$;
REVOKE ALL ON FUNCTION registry.refresh_case_lessee_parties(text, text) FROM PUBLIC;

CREATE FUNCTION registry.mirror_case_lessee() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
  PERFORM registry.refresh_case_lessee_parties(v_row.org_id, v_row.case_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_case_lessee() FROM PUBLIC;

CREATE TRIGGER case_members_mirror_lessee_added AFTER INSERT ON org.case_members
  FOR EACH ROW WHEN (NEW.relation = 'lessee') EXECUTE FUNCTION registry.mirror_case_lessee();
CREATE TRIGGER case_members_mirror_lessee_changed AFTER UPDATE ON org.case_members
  FOR EACH ROW WHEN (NEW.relation = 'lessee' OR OLD.relation = 'lessee') EXECUTE FUNCTION registry.mirror_case_lessee();
CREATE TRIGGER case_members_mirror_lessee_removed AFTER DELETE ON org.case_members
  FOR EACH ROW WHEN (OLD.relation = 'lessee') EXECUTE FUNCTION registry.mirror_case_lessee();
-- 更正 Email 時先換成員、後寫事件，所以寫事件時再算一次
CREATE TRIGGER case_events_mirror_lessee AFTER INSERT ON org.case_events
  FOR EACH ROW WHEN (NEW.type = 'member_replaced') EXECUTE FUNCTION registry.mirror_case_lessee();
