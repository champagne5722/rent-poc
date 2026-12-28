-- 帳務既有資料的盤點（#1721）
--
-- 在加上任何規則之前，先數出既有資料有幾筆不符。規則在 0621（第一階段）與之後的部署（第二階段，見 db/staged/）。
-- 這個檔只讀，不改任何資料：要不要補正、怎麼補正，由使用者決定（#1721 的待決定題目）。
--
-- org.ledger_guard_violations() 以呼叫者的身分執行，只數呼叫者讀得到的列（目前組織）。每一類標明數得準不準：
--
-- 數得準（certainty = 'exact'）
--   allocation_on_cancelled_period   有效的配置指向已取消的期別（筆數是配置的筆數）
--   period_over_allocated            有效配置合計超過應收金額的期別
--   receipt_dated_in_future          入帳日晚於登錄當天（台北）的入帳確認
--   deposit_balance_over_expected    押金餘額（liability.deposit 的貸方減借方）超過約定金額的案件。
--                                    用餘額，和 confirmReceipt 的檢查同一個算法：退還或扣抵之後補收不算超收
--   journal_after_case_ended         分錄的登錄時間比案件結束的時間晚超過 60 秒：確定是結束之後才寫的
--
-- 只能估計（certainty = 'estimate'）
--   journal_near_case_end            分錄的登錄時間在案件結束的時間前後 60 秒內（同一個時間不算，那是同一個交易）。
--                                    登錄時間是交易開始的時間，兩個交易重疊時分不出誰先提交，所以這是上限：
--                                    裡面有結束之後才提交的，也有正常在結束之前提交的
--   journal_in_ended_case_without_end_event  案件在終態、有分錄，但找不到進入終態的案件事件（直接寫入的舊資料）：分不出先後
--
-- 案件結束的時間取最後一筆「進入目前終態」的案件事件的 created_at（交易開始的時間）。
-- 60 秒的依據：交易內單一語句的上限是 15 秒（src/lib/pg/with-tx.ts），正常的請求交易遠短於 60 秒。
CREATE FUNCTION org.ledger_guard_violations() RETURNS TABLE (category text, certainty text, n bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH ended AS (
    SELECT k.org_id, k.id,
           (SELECT max(e.created_at) FROM org.case_events e
             WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.to_state = k.state AND e.from_state IS DISTINCT FROM e.to_state) AS ended_at
      FROM org.cases k
     WHERE k.state IN ('closed', 'aborted', 'terminated', 'expired')
  ), ended_journals AS (
    SELECT j.posted_at, x.ended_at
      FROM org.ledger_journals j
      JOIN ended x ON x.org_id = j.org_id AND x.id = j.case_id
  )
  SELECT 'allocation_on_cancelled_period'::text, 'exact'::text, count(*)
    FROM org.receipt_allocations a
    JOIN org.receivable_periods p ON p.org_id = a.org_id AND p.case_id = a.case_id AND p.id = a.period_id
   WHERE a.active AND p.state = 'cancelled'
  UNION ALL
  SELECT 'period_over_allocated', 'exact', count(*)
    FROM (SELECT p.id
            FROM org.receivable_periods p
            JOIN org.receipt_allocations a ON a.org_id = p.org_id AND a.case_id = p.case_id AND a.period_id = p.id AND a.active
           GROUP BY p.id, p.amount
          HAVING sum(a.amount) > p.amount) over_allocated
  UNION ALL
  SELECT 'receipt_dated_in_future', 'exact', count(*)
    FROM org.receipt_confirmations c
   WHERE c.value_date > (c.recorded_at AT TIME ZONE 'Asia/Taipei')::date
  UNION ALL
  SELECT 'deposit_balance_over_expected', 'exact', count(*)
    FROM org.deposit_ledgers d
   WHERE coalesce((SELECT b.balance FROM org.deposit_balances b WHERE b.org_id = d.org_id AND b.case_id = d.case_id), 0) > d.expected_amount
  UNION ALL
  SELECT 'journal_after_case_ended', 'exact', count(*)
    FROM ended_journals WHERE posted_at > ended_at + interval '60 seconds'
  UNION ALL
  SELECT 'journal_near_case_end', 'estimate', count(*)
    FROM ended_journals
   WHERE posted_at <> ended_at AND posted_at > ended_at - interval '60 seconds' AND posted_at <= ended_at + interval '60 seconds'
  UNION ALL
  SELECT 'journal_in_ended_case_without_end_event', 'estimate', count(*)
    FROM ended_journals WHERE ended_at IS NULL
$$;
REVOKE ALL ON FUNCTION org.ledger_guard_violations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.ledger_guard_violations() TO app_rw;

-- 部署時印出全部組織的合計。執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0533）。
-- 分錄的兩張表只給 app_rw 讀，這裡暫時加一條讀取政策，做完拿掉。
-- 部署紀錄是公開的，只印筆數與類別。要知道是哪幾筆，由有權限的人在資料庫查。空資料庫每一類都印 0。
CREATE POLICY inventory_read ON org.ledger_journals FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));
CREATE POLICY inventory_read ON org.ledger_entries FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));

DO $$
DECLARE
  v_org record;
  v_row record;
  v_total jsonb := '{}'::jsonb;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    FOR v_row IN SELECT category, n FROM org.ledger_guard_violations() LOOP
      v_total := v_total || jsonb_build_object(v_row.category, coalesce((v_total ->> v_row.category)::bigint, 0) + v_row.n);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  FOR v_row IN
    SELECT k.kind, k.label, coalesce((v_total ->> k.category)::bigint, 0) AS n
      FROM (VALUES
        (1, '數得準', 'allocation_on_cancelled_period', '有效的配置指向已取消的期別'),
        (2, '數得準', 'period_over_allocated', '有效配置合計超過應收金額的期別'),
        (3, '數得準', 'receipt_dated_in_future', '入帳日晚於登錄當天的入帳確認'),
        (4, '數得準', 'deposit_balance_over_expected', '押金餘額超過約定金額的案件'),
        (5, '數得準', 'journal_after_case_ended', '案件結束超過 60 秒之後才登錄的分錄'),
        (6, '只能估計', 'journal_near_case_end', '案件結束前後 60 秒內登錄的分錄（上限，含正常的）'),
        (7, '只能估計', 'journal_in_ended_case_without_end_event', '已結束、找不到結束事件的案件裡的分錄')
      ) AS k (ord, kind, category, label)
     ORDER BY k.ord
  LOOP
    RAISE NOTICE '帳務既有資料盤點（%）：% % 筆（只列出，不改寫）', v_row.kind, v_row.label, v_row.n;
  END LOOP;
END
$$;

DROP POLICY inventory_read ON org.ledger_journals;
DROP POLICY inventory_read ON org.ledger_entries;
