-- 已結束案件的分錄盤點（#1781）：0625 的規則上線前，有幾筆分錄是結案之後才寫進去的
--
-- 只讀，不改任何資料，也不因為既有資料而失敗。0625 已經提交，之後不會再多出不符的分錄，所以這裡數到的是全部。
-- 每一筆分錄只歸在一類，三類相加等於總數：
--   能證實在結案之前    分錄的稽核事件排在結案的稽核事件之前
--   能證實在結案之後    排在之後，而且兩者不是同一個交易
--   分不清              其他全部
--
-- 為什麼稽核鏈的順序能證明先後：寫稽核事件要先鎖住鏈頭，鎖到交易提交才放（audit.write_event，0010）。
--   同一條鏈上，序號較大的事件一定是在序號較小的那個交易提交之後才寫的，除非兩筆在同一個交易。登錄時間做不到這件事：
--   它是交易開始的時間，兩個交易重疊時看不出誰先提交（所以不用「相差幾秒」來猜）。
-- 是不是同一個交易：分錄的 posted_at 與結案事件的 created_at 都是交易開始的時間，同一個交易一定相等。不相等就是不同交易；
--   相等時不能反推，歸在分不清。
-- 分不清的原因：找不到分錄或結案的稽核事件（例如直接寫表的舊資料）、兩筆不在同一條鏈（案件換過手）、時間相等。
--
-- 執行身分是 app_owner。org 的表是 FORCE RLS，分錄只給 app_rw 讀，所以暫時各加一條讀取政策，做完拿掉（做法同 0533）。
-- 稽核事件由 audit_owner 自己讀，只把需要的四欄放進這個交易的暫存表，不對 app_owner 開放稽核表。
-- 部署紀錄是公開的，只印筆數與類別。要知道是哪幾筆，由有權限的人在資料庫照同一個條件查。
SET LOCAL ROLE audit_owner;

CREATE TEMPORARY TABLE ended_case_audit ON COMMIT DROP AS
SELECT e.chain_id, e.seq, e.object_id AS case_id,
       -- 分錄的稽核帶分錄編號；結案的稽核沒有，留空值
       CASE WHEN e.action = 'ledger.entry' THEN e.payload ->> 'journal_id' END AS journal_id,
       e.action <> 'ledger.entry' AS is_end
  FROM audit.events e
 WHERE e.object_type = 'case'
   AND e.action IN ('ledger.entry', 'case.settlement_record', 'case.release', 'case.abandon', 'case.unsettled_close');
GRANT SELECT ON ended_case_audit TO app_owner;

SET LOCAL ROLE app_owner;

CREATE POLICY inventory_read ON org.cases FOR SELECT TO app_owner USING (true);
CREATE POLICY inventory_read ON org.case_events FOR SELECT TO app_owner USING (true);
CREATE POLICY inventory_read ON org.ledger_journals FOR SELECT TO app_owner USING (true);

DO $$
DECLARE
  v_total  bigint;
  v_before bigint;
  v_after  bigint;
BEGIN
  WITH ending AS (
    -- 一件案件結案時可能寫不只一筆稽核（同一個交易），所以取頭尾。落在不同的鏈時不比
    SELECT a.case_id, min(a.chain_id) AS chain_id, min(a.seq) AS first_seq, max(a.seq) AS last_seq
      FROM pg_temp.ended_case_audit a WHERE a.is_end GROUP BY a.case_id HAVING count(DISTINCT a.chain_id) = 1
  ), ended AS (
    -- 沒有結案事件時 ended_at 是空值，下面的比較不會成立
    SELECT k.org_id, k.id,
           (SELECT array_agg(e.created_at) FROM org.case_events e
             WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.to_state = k.state AND e.from_state IS DISTINCT FROM e.to_state) AS ended_at
      FROM org.cases k
     WHERE k.state IN ('closed', 'aborted', 'terminated', 'expired')
  ), judged AS (
    SELECT j.id,
           coalesce(bool_or(a.seq < x.first_seq), false) AS before_end,
           coalesce(bool_or(a.seq > x.last_seq AND j.posted_at <> ALL (c.ended_at)), false) AS after_end
      FROM org.ledger_journals j
      JOIN ended c ON c.org_id = j.org_id AND c.id = j.case_id
      LEFT JOIN ending x ON x.case_id = j.case_id
      LEFT JOIN pg_temp.ended_case_audit a ON a.journal_id = j.id AND a.case_id = j.case_id AND a.chain_id = x.chain_id
     GROUP BY j.id
  )
  SELECT count(*), count(*) FILTER (WHERE before_end AND NOT after_end), count(*) FILTER (WHERE after_end AND NOT before_end)
    INTO v_total, v_before, v_after
    FROM judged;

  RAISE NOTICE '已結束案件的分錄共 % 筆（只列出，沒有改動）', v_total;
  RAISE NOTICE '能證實在結案之前寫入 % 筆', v_before;
  RAISE NOTICE '能證實在結案之後才寫入 % 筆', v_after;
  RAISE NOTICE '分不清先後 % 筆', v_total - v_before - v_after;
END
$$;

DROP POLICY inventory_read ON org.cases;
DROP POLICY inventory_read ON org.case_events;
DROP POLICY inventory_read ON org.ledger_journals;
