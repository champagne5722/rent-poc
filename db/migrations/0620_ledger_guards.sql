-- 帳務的資料庫防線（#1721）
--
-- 應用程式的檢查之外，資料庫本身擋下四種寫入。全部只擋之後的寫入，不改既有的列：
--   1. 已結束的案件不得新增分錄。同一個交易內結束案件並寫分錄不擋（先後都可以）。
--   2. 有效的配置不得指向已取消的期別：配置寫入時期別必須生效；期別還有有效配置時不得取消。
--   3. 每一期的有效配置合計不得超過應收金額。
--   4. 入帳確認的入帳日不得晚於今天（台北）。
-- 既有資料不符的筆數由 0621 在部署時印出，要不要補正由使用者決定。
--
-- 前提：交易是 READ COMMITTED（withTx 的預設）。觸發器先鎖住案件列或期別列，再讀最新提交的內容；
-- REPEATABLE READ 以上的交易讀到的是自己的快照，這些檢查在並行時不成立。
-- 函式都以呼叫者的身分執行（不是 SECURITY DEFINER），讀表受 RLS 限制。能寫入這些表的身分，同一個條件下也讀得到並鎖得住
-- 它的案件與期別（org_isolation 是同一條規則）。

-- ============================================================================
-- 1. 已結束的案件不得新增分錄

-- 案件進入終態（closed、aborted、terminated、expired，與 src/lib/access/actions/rules.ts 的 TERMINAL_CASE_STATES 相同）時，
-- 在交易內記下「這個交易結束了這件案件」。記號是交易內的設定 app.ledger_ending，內容是「交易編號:案件編號」，逗號分隔。
-- 交易結束或回滾到 SAVEPOINT 時設定跟著消失。帶交易編號，所以別的交易留下或誤設的值對不上。
-- 不加欄位在 org.cases：案件的每一版內容都留給前一手讀（0532），內部的記號不該進去。
CREATE FUNCTION org.case_note_ended() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.state IN ('closed', 'aborted', 'terminated', 'expired')
     AND (TG_OP = 'INSERT' OR OLD.state NOT IN ('closed', 'aborted', 'terminated', 'expired')) THEN
    PERFORM set_config(
      'app.ledger_ending',
      concat_ws(',', nullif(current_setting('app.ledger_ending', true), ''), txid_current()::text || ':' || NEW.id),
      true);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_note_ended() FROM PUBLIC;

CREATE TRIGGER cases_note_ended AFTER INSERT OR UPDATE OF state ON org.cases
  FOR EACH ROW EXECUTE FUNCTION org.case_note_ended();

-- 分錄寫入前：鎖住案件列，案件已結束而且不是這個交易結束的，就擋下。
-- 鎖用 FOR NO KEY UPDATE，和 lockCase（src/lib/case-store/case-lock.ts）同一個強度：和案件狀態的更新互斥，不擋別的表的外鍵檢查。
-- 結案的交易還沒提交時，分錄在這裡等它；它提交後讀到已結束而被擋。分錄的交易先鎖到時，結案等分錄提交。
-- 讀不到案件時不在這裡丟錯，交給 (org_id, case_id) 外鍵（ledger_journals_case_fk）。
CREATE FUNCTION org.ledger_journal_case_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
BEGIN
  SELECT k.state INTO v_state FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id
     FOR NO KEY UPDATE;
  IF FOUND AND v_state IN ('closed', 'aborted', 'terminated', 'expired')
     AND position(',' || txid_current()::text || ':' || NEW.case_id || ',' IN ',' || coalesce(current_setting('app.ledger_ending', true), '') || ',') = 0 THEN
    RAISE EXCEPTION '案件已結束，不得新增分錄' USING ERRCODE = 'check_violation', CONSTRAINT = 'ledger_journals_case_not_ended';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_journal_case_guard() FROM PUBLIC;

CREATE TRIGGER ledger_journals_case_guard BEFORE INSERT ON org.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION org.ledger_journal_case_guard();

-- ============================================================================
-- 2、3. 配置：期別必須生效，合計不得超過應收金額

-- 配置寫入前：鎖住期別列，同一期的配置依序寫入；期別已取消，或加上這一筆後有效配置合計超過應收金額，就擋下。
-- 失效的配置（active = false）不計入，也不檢查。配置的 UPDATE 只能由有效改成失效（receipt_allocation_before_update），不會讓合計變大。
-- 讀不到期別時交給 (org_id, case_id, period_id) 外鍵。
CREATE FUNCTION org.receipt_allocation_period_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state     text;
  v_amount    bigint;
  v_allocated numeric;
BEGIN
  IF NOT NEW.active THEN
    RETURN NEW;
  END IF;
  SELECT p.state, p.amount INTO v_state, v_amount FROM org.receivable_periods p
   WHERE p.org_id = NEW.org_id AND p.case_id = NEW.case_id AND p.id = NEW.period_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF v_state <> 'active' THEN
    RAISE EXCEPTION '應收期別已取消，不得再配置' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_allocations_period_active';
  END IF;
  SELECT coalesce(sum(a.amount), 0) INTO v_allocated FROM org.receipt_allocations a
   WHERE a.org_id = NEW.org_id AND a.case_id = NEW.case_id AND a.period_id = NEW.period_id AND a.active;
  IF v_allocated + NEW.amount > v_amount THEN
    RAISE EXCEPTION '配置合計超過應收金額：應收 %，已配置 %，這一筆 %', v_amount, v_allocated, NEW.amount
      USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_allocations_within_period_amount';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_allocation_period_guard() FROM PUBLIC;

CREATE TRIGGER receipt_allocation_period_guard BEFORE INSERT ON org.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_allocation_period_guard();

-- 期別取消前：還有有效配置就擋下。呼叫端必須先讓配置失效（把金額轉回預收租金，src/lib/ledger/period-release.ts），再取消期別。
-- UPDATE 先鎖住期別列才執行這個觸發器，所以同時寫入的配置不是已經提交（這裡讀得到），就是在上面的觸發器等這把鎖（之後讀到已取消）。
CREATE FUNCTION org.receivable_period_cancel_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.state = 'cancelled' AND OLD.state = 'active' AND EXISTS (
       SELECT 1 FROM org.receipt_allocations a
        WHERE a.org_id = NEW.org_id AND a.case_id = NEW.case_id AND a.period_id = NEW.id AND a.active) THEN
    RAISE EXCEPTION '應收期別還有有效的配置，不得取消' USING ERRCODE = 'check_violation', CONSTRAINT = 'receivable_periods_cancel_without_allocations';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receivable_period_cancel_guard() FROM PUBLIC;

CREATE TRIGGER receivable_period_cancel_guard BEFORE UPDATE OF state ON org.receivable_periods
  FOR EACH ROW EXECUTE FUNCTION org.receivable_period_cancel_guard();

-- ============================================================================
-- 4. 入帳日不得晚於今天

-- 入帳確認記的是已經收到的款項。「今天」用 control.clock_now() 的台北日期：網站的身分永遠是資料庫時間，
-- 只有示範資料的種子能撥時鐘（0001）。下限（補登多久以前的款項）要看案件的租期，由 confirmReceipt 檢查，不放在這裡。
CREATE FUNCTION org.receipt_confirmation_date_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.value_date > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '入帳日不得晚於今天' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_value_date_not_future';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_confirmation_date_guard() FROM PUBLIC;

CREATE TRIGGER receipt_confirmation_date_guard BEFORE INSERT ON org.receipt_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_confirmation_date_guard();
