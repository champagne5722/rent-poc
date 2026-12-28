-- 入帳日與押金金額填錯時擋下（#1721 拆出的第一張）
--
-- 應用程式的檢查在 src/lib/ledger/receipt-guards.ts，這裡是資料庫自己的防線，兩邊用同一個函式算下限。
-- 只擋之後新增的入帳確認，不改既有的帳。既有資料先數一遍再加規則，不符的筆數在部署紀錄印出來。
--
-- 編號從 0622 起：同一張票拆成三張 PR 各自進 dev，避開彼此的檔名。三個檔互不依賴，先後都能執行。

-- ============================================================================
-- 1. 入帳日最早能是哪一天

-- 每件案件回一列：
--   signed_on   簽約日。線上簽署是出租人與承租人兩方都簽完的那一天（台北日期），執業人員不算，兼任當事人的執業人員算那一方
--               （和包租契約書印的簽約日同一個規則，#1315）。紙本是業者在紙本簽署登記填的簽署日，不是對方按確認的那一天。
--               只看案件目前的合約，而且合約與簽署任務都已完成。找不到時是 NULL。
--   term_start  租約開始日。取案件的租期，沒有時取最早的應收期別起日（和取消應收期別的 leaseTermBounds 同一個來源）。
--   earliest    入帳日的下限（含）。簽約日與租約開始日兩者較早的那一天；兩個日期缺一個時是 NULL，代表下限不知道是哪一天。
--
-- 為什麼取較早的：
--   新租約先簽約、後起租，較早的是簽約日，所以簽約到起租之間收的押金記得進去。
--   租約先開始、之後才在這裡簽的（補登的舊約、到期後補簽的續約），較早的是原租約開始日，那段期間收的租金記得進去。
--   不用寬鬆的天數，兩個日期都來自這件案件自己的紀錄。
--
-- 以呼叫者的身分執行，讀到的列受 RLS 限制。
CREATE FUNCTION org.case_receipt_floor(p_case_id text) RETURNS TABLE (signed_on date, term_start date, earliest date)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  -- least() 會略過 NULL，所以兩個都有才算
  SELECT f.signed_on, f.term_start, CASE WHEN f.signed_on IS NOT NULL AND f.term_start IS NOT NULL THEN least(f.signed_on, f.term_start) END
    FROM (
      SELECT (SELECT CASE t.provider
                       WHEN 'paper' THEN (SELECT ps.signed_on FROM org.paper_signings ps WHERE ps.org_id = t.org_id AND ps.sign_task_id = t.id)
                       ELSE (
                         SELECT CASE WHEN bool_or(s.a) AND bool_or(s.b) AND bool_and(s.signed_at IS NOT NULL)
                                     THEN (max(s.signed_at) AT TIME ZONE 'Asia/Taipei')::date END
                           FROM (SELECT g.signed_at,
                                        g.role = 'party_a' OR coalesce(g.concurrent_roles, '[]'::jsonb) ? 'party_a' AS a,
                                        g.role = 'party_b' OR coalesce(g.concurrent_roles, '[]'::jsonb) ? 'party_b' AS b
                                   FROM org.signers g WHERE g.org_id = t.org_id AND g.sign_task_id = t.id) s
                          WHERE s.a OR s.b)
                     END
                FROM org.contracts c
                JOIN org.sign_tasks t ON t.org_id = c.org_id AND t.subject_type = 'contract' AND t.subject_id = c.id
               WHERE c.org_id = k.org_id AND c.id = org.case_contract_id(k.org_id, k.id) AND c.status = 'completed' AND t.status = 'completed') AS signed_on,
             coalesce(k.term_start, (SELECT min(p.period_start) FROM org.receivable_periods p WHERE p.org_id = k.org_id AND p.case_id = k.id)) AS term_start
        FROM org.cases k
       WHERE k.org_id = current_setting('app.org_id', true) AND k.id = p_case_id
    ) f
$$;
REVOKE ALL ON FUNCTION org.case_receipt_floor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_receipt_floor(text) TO app_rw;

-- 這個入帳日對這件案件有沒有問題。沒有問題回 NULL。應用程式、盤點與資料庫的規則都用這一個判斷。
--   signing_date_missing     沒有簽約日的紀錄，無法判斷（讀不到案件時也是這一個，不放行）
--   term_start_missing       早於簽約日，而租約開始日不知道是哪一天：可能是先起租、後簽約的舊約，分不清
--   value_date_before_lease  確定早於簽約日與租約開始日
-- 簽約日當天或之後的，不論租約何時開始都在界線內，所以缺租約開始日也照收。
CREATE FUNCTION org.receipt_date_problem(p_case_id text, p_value_date date) RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN f.signed_on IS NULL THEN 'signing_date_missing'
              WHEN p_value_date >= f.signed_on THEN NULL
              WHEN f.term_start IS NULL THEN 'term_start_missing'
              WHEN p_value_date < f.term_start THEN 'value_date_before_lease' END
    FROM (VALUES (1)) AS one LEFT JOIN org.case_receipt_floor(p_case_id) f ON true
$$;
REVOKE ALL ON FUNCTION org.receipt_date_problem(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.receipt_date_problem(text, date) TO app_rw;

-- ============================================================================
-- 2. 既有資料的盤點：只讀，不改寫

-- 只數呼叫者讀得到的列（目前組織）。verdict 標明這個數字是什麼：
--   mismatch  確定不符規則
--   unknown   資料不夠，分不清符不符
-- 沖銷過的入帳也算在內：入帳確認只增不改，沖銷不會改它的入帳日。
CREATE FUNCTION org.receipt_limit_violations() RETURNS TABLE (category text, verdict text, n bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH receipts AS (
    SELECT r.value_date, (r.recorded_at AT TIME ZONE 'Asia/Taipei')::date AS recorded_on, j.effective_date, org.receipt_date_problem(r.case_id, r.value_date) AS problem
      FROM org.receipt_confirmations r
      JOIN org.ledger_journals j ON j.org_id = r.org_id AND j.id = r.journal_id
     WHERE r.org_id = current_setting('app.org_id', true)
  )
  SELECT 'value_date_after_recorded_day'::text, 'mismatch'::text, count(*) FROM receipts WHERE value_date > recorded_on
  UNION ALL
  SELECT 'value_date_before_lease', 'mismatch', count(*) FROM receipts WHERE problem = 'value_date_before_lease'
  UNION ALL
  SELECT 'journal_date_differs', 'mismatch', count(*) FROM receipts WHERE effective_date <> value_date
  UNION ALL
  SELECT 'signing_date_missing', 'unknown', count(*) FROM receipts WHERE problem = 'signing_date_missing'
  UNION ALL
  SELECT 'term_start_missing', 'unknown', count(*) FROM receipts WHERE problem = 'term_start_missing'
  UNION ALL
  -- 直接加總明細（numeric），不讀 org.deposit_balances：它把合計轉成 bigint，合計超過上限時整個盤點會中止
  SELECT 'deposit_over_expected', 'mismatch', count(*)
    FROM org.deposit_ledgers d
   WHERE d.org_id = current_setting('app.org_id', true)
     AND d.expected_amount < (SELECT sum(e.credit - e.debit) FROM org.ledger_entries e
                               WHERE e.org_id = d.org_id AND e.case_id = d.case_id AND e.account = 'liability.deposit.' || d.case_id)
$$;
REVOKE ALL ON FUNCTION org.receipt_limit_violations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.receipt_limit_violations() TO app_rw;

-- 部署時印出全部組織的合計。執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0533）。
-- 分錄與明細只給 app_rw 讀，暫時各加一條讀取政策，做完拿掉。部署紀錄是公開的，只印類別與筆數。
CREATE POLICY inventory_read ON org.ledger_journals FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));
CREATE POLICY inventory_read ON org.ledger_entries FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));

DO $$
DECLARE
  v_org   record;
  v_row   record;
  v_total jsonb := '{}'::jsonb;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    FOR v_row IN SELECT category, n FROM org.receipt_limit_violations() LOOP
      v_total := v_total || jsonb_build_object(v_row.category, coalesce((v_total ->> v_row.category)::bigint, 0) + v_row.n);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  FOR v_row IN
    SELECT k.verdict, k.label, coalesce((v_total ->> k.category)::bigint, 0) AS n
      FROM (VALUES
        (1, '不符', 'value_date_after_recorded_day', '入帳日晚於登錄當天的入帳'),
        (2, '不符', 'value_date_before_lease', '入帳日早於簽約日與租約開始日的入帳'),
        (3, '不符', 'deposit_over_expected', '押金餘額超過約定金額的案件'),
        (4, '不符', 'journal_date_differs', '分錄的銀行日和入帳日不同的入帳'),
        (5, '分不清', 'signing_date_missing', '案件沒有簽約日的紀錄，無法判斷入帳日的入帳'),
        (6, '分不清', 'term_start_missing', '入帳日早於簽約日、案件沒有租約開始日的紀錄，無法判斷的入帳')
      ) AS k (ord, verdict, category, label)
     ORDER BY k.ord
  LOOP
    RAISE NOTICE '入帳既有資料盤點（%）：% % 筆（只列出，不改寫）', v_row.verdict, v_row.label, v_row.n;
  END LOOP;
END
$$;

DROP POLICY inventory_read ON org.ledger_journals;
DROP POLICY inventory_read ON org.ledger_entries;

-- ============================================================================
-- 3. 提交時驗整筆入帳

-- 入帳確認、分錄與明細分三次寫進資料庫，先後由寫入的程式決定。所以規則在交易提交時才驗（延遲的約束觸發器，做法同分錄的借貸平衡），
-- 看到的是整筆寫完的樣子。新增入帳確認時驗一次；入帳的分錄每多一列押金明細也驗，擋下檢查過之後再補的明細。
--
-- 規則：
--   分錄的銀行日（effective_date）必須等於入帳日（value_date），所以日期的界線對兩邊都成立。
--   入帳日不得晚於今天，也不得有 org.receipt_date_problem 的問題。「今天」用 control.clock_now() 的台北日期：
--     網站的身分永遠是資料庫時間，只有示範資料的種子能撥時鐘（0001）。
--   押金餘額不得超過約定金額。用途是押金，或分錄有記進押金的，都要驗。
--     先鎖押金台帳再讀餘額，同一件案件的兩筆押金依序判斷；confirmReceipt 已經持有同一把鎖，不會多等。
--     等到鎖之後要讀得到前一筆，交易必須是 READ COMMITTED（withTx 的預設；READ UNCOMMITTED 在 PostgreSQL 是同一回事）。
--     更高的隔離等級整個交易只看一份快照，讀不到前一筆，所以直接拒絕。
--   只管入帳確認。續約轉入的押金只有分錄，不受約定金額限制；但它算進餘額，餘額已達約定金額時不得再登錄押金。
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER）。讀表受 RLS 限制，所以先比對組織脈絡（理由同 org.ledger_check_journal）。
CREATE FUNCTION org.receipt_check_limits() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_receipt  org.receipt_confirmations%ROWTYPE;
  v_problem  text;
  v_expected bigint;
  v_balance  numeric;
BEGIN
  IF nullif(current_setting('app.org_id', true), '') IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION '入帳提交時組織脈絡已改變，不得在提交前切換組織脈絡';
  END IF;
  IF TG_TABLE_NAME = 'receipt_confirmations' THEN
    v_receipt := NEW;
  ELSE
    SELECT * INTO v_receipt FROM org.receipt_confirmations r WHERE r.org_id = NEW.org_id AND r.journal_id = NEW.journal_id;
    -- 不是入帳的分錄：續約轉入、扣抵、返還、沖銷
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM org.ledger_journals j WHERE j.org_id = v_receipt.org_id AND j.id = v_receipt.journal_id AND j.effective_date = v_receipt.value_date) THEN
    RAISE EXCEPTION '分錄的銀行日必須和入帳日相同' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_journal_same_date';
  END IF;
  IF v_receipt.value_date > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '入帳日不得晚於今天' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_value_date_not_future';
  END IF;
  v_problem := org.receipt_date_problem(v_receipt.case_id, v_receipt.value_date);
  IF v_problem = 'signing_date_missing' THEN
    RAISE EXCEPTION '案件沒有簽約日的紀錄，不得登錄入帳' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_signing_date_known';
  ELSIF v_problem = 'term_start_missing' THEN
    RAISE EXCEPTION '入帳日早於簽約日，案件又沒有租約開始日的紀錄，不得登錄入帳' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_term_start_known';
  ELSIF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '入帳日不得早於簽約日或原租約開始日' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_value_date_not_before_lease';
  END IF;

  IF v_receipt.purpose = 'security_deposit'
     OR EXISTS (SELECT 1 FROM org.ledger_entries e
                 WHERE e.org_id = v_receipt.org_id AND e.journal_id = v_receipt.journal_id AND e.account = 'liability.deposit.' || v_receipt.case_id AND e.credit > 0) THEN
    IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
      RAISE EXCEPTION '登錄押金的交易必須是 READ COMMITTED，目前是 %，讀不到最新的押金餘額', current_setting('transaction_isolation')
        USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_deposit_reads_latest';
    END IF;
    SELECT d.expected_amount INTO v_expected FROM org.deposit_ledgers d
     WHERE d.org_id = v_receipt.org_id AND d.case_id = v_receipt.case_id FOR NO KEY UPDATE;
    -- numeric：合計可能超過 bigint，理由同盤點
    SELECT coalesce(sum(e.credit - e.debit), 0) INTO v_balance FROM org.ledger_entries e
     WHERE e.org_id = v_receipt.org_id AND e.case_id = v_receipt.case_id AND e.account = 'liability.deposit.' || v_receipt.case_id;
    IF v_balance > coalesce(v_expected, 0) THEN
      RAISE EXCEPTION '押金不得超過約定金額' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_deposit_within_expected';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_check_limits() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER receipt_confirmations_limits AFTER INSERT ON org.receipt_confirmations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.receipt_check_limits();

CREATE CONSTRAINT TRIGGER ledger_entries_receipt_limits AFTER INSERT ON org.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (starts_with(NEW.account, 'liability.deposit.'))
  EXECUTE FUNCTION org.receipt_check_limits();
