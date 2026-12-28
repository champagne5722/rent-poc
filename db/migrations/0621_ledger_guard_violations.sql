-- 既有資料有幾筆不符合 0620 的規則（#1721）
--
-- 0620 的觸發器只擋之後的寫入，既有的列不動。這個檔提供一個只讀的函式數出不符的筆數，並在部署時印出來。
-- 不改任何資料：要不要補正、怎麼補正，由使用者決定（#1721 的待決定題目）。
--
-- org.ledger_guard_violations() 以呼叫者的身分執行，只數呼叫者讀得到的列（目前組織）。類別：
--   allocation_on_cancelled_period  有效的配置指向已取消的期別（筆數是配置的筆數）
--   period_over_allocated           有效配置合計超過應收金額的期別
--   receipt_after_case_ended        案件進入終態之後才登錄的入帳確認
--   receipt_dated_in_future         入帳日晚於登錄當天（台北）的入帳確認
--   deposit_over_expected           押金入帳確認合計超過約定金額的案件
-- 前四類對應 0620 的四種寫入；最後一類由應用程式檢查（confirmReceipt），不是資料庫的規則，列出來供核對。
--
-- 數不到的情況：入帳與結案同時送出、兩個交易重疊時，入帳的登錄時間（交易開始的時間）早於結案，
-- 從資料分不出它是在結案之後才提交的。receipt_after_case_ended 只數得到登錄時間晚於結案的那一種。
CREATE FUNCTION org.ledger_guard_violations() RETURNS TABLE (category text, n bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 'allocation_on_cancelled_period'::text, count(*)
    FROM org.receipt_allocations a
    JOIN org.receivable_periods p ON p.org_id = a.org_id AND p.case_id = a.case_id AND p.id = a.period_id
   WHERE a.active AND p.state = 'cancelled'
  UNION ALL
  SELECT 'period_over_allocated', count(*)
    FROM (SELECT p.id
            FROM org.receivable_periods p
            JOIN org.receipt_allocations a ON a.org_id = p.org_id AND a.case_id = p.case_id AND a.period_id = p.id AND a.active
           GROUP BY p.id, p.amount
          HAVING sum(a.amount) > p.amount) over_allocated
  UNION ALL
  SELECT 'receipt_after_case_ended', count(*)
    FROM org.receipt_confirmations c
    JOIN org.cases k ON k.org_id = c.org_id AND k.id = c.case_id
   WHERE k.state IN ('closed', 'aborted', 'terminated', 'expired')
     AND c.recorded_at > (SELECT max(e.created_at) FROM org.case_events e
                           WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.to_state = k.state AND e.from_state IS DISTINCT FROM e.to_state)
  UNION ALL
  SELECT 'receipt_dated_in_future', count(*)
    FROM org.receipt_confirmations c
   WHERE c.value_date > (c.recorded_at AT TIME ZONE 'Asia/Taipei')::date
  UNION ALL
  SELECT 'deposit_over_expected', count(*)
    FROM org.deposit_ledgers d
   WHERE (SELECT coalesce(sum(c.amount), 0) FROM org.receipt_confirmations c
           WHERE c.org_id = d.org_id AND c.case_id = d.case_id AND c.purpose = 'security_deposit') > d.expected_amount
$$;
REVOKE ALL ON FUNCTION org.ledger_guard_violations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.ledger_guard_violations() TO app_rw;

-- 部署時印出全部組織的合計。執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0533）。
-- 部署紀錄是公開的，只印筆數與類別。要知道是哪幾筆，由有權限的人在資料庫查。空資料庫每一類都印 0。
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
    SELECT k.label, coalesce((v_total ->> k.category)::bigint, 0) AS n
      FROM (VALUES
        (1, 'allocation_on_cancelled_period', '有效的配置指向已取消的期別'),
        (2, 'period_over_allocated', '有效配置合計超過應收金額的期別'),
        (3, 'receipt_after_case_ended', '案件結束之後才登錄的入帳確認'),
        (4, 'receipt_dated_in_future', '入帳日晚於登錄當天的入帳確認'),
        (5, 'deposit_over_expected', '押金入帳合計超過約定金額的案件')
      ) AS k (ord, category, label)
     ORDER BY k.ord
  LOOP
    RAISE NOTICE '帳務既有資料不符：% % 筆（只列出，不改寫）', v_row.label, v_row.n;
  END LOOP;
END
$$;
