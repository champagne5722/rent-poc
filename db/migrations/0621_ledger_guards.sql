-- 帳務的資料庫防線，第一階段（#1721）
--
-- 應用程式的檢查之外，資料庫本身擋下下列寫入。全部只擋之後的寫入，不改既有的列（既有資料的筆數見 0620）：
--   1. 已結束的案件不得新增分錄。同一個交易內結束案件並寫分錄不擋（先後都可以）。
--   2. 配置寫入時，期別必須生效，而且加上這一筆後有效配置合計不得超過應收金額。
--   3. 入帳確認的入帳日不得晚於今天（台北）。
--
-- 為什麼分兩階段：migration 在流量切換之前執行，舊版程式還在服務（docs/deployment.md），所以這個檔只放舊版程式
-- 正常操作不會撞到的規則。下面兩條會讓舊版程式的正常操作失敗或互等，放在第二階段（db/staged/ledger_guards_phase2.sql），
-- 等這一版程式全面上線之後的下一次部署才加：
--   - 期別還有有效配置時不得取消：舊版的取消應收期別不會先讓配置失效，正常的取消會被擋下。
--   - 分錄寫入前鎖住案件列：舊版的入帳確認先鎖押金台帳，到這裡才鎖案件，和新版（先鎖案件、再鎖押金台帳）混跑時會互等。
-- 所以這一階段，「分錄與結案同時送出」「配置與取消期別同時送出」兩種並行，靠新版程式的案件鎖擋下，資料庫還擋不住。
--
-- 前提：交易是 READ COMMITTED（withTx 的預設）。REPEATABLE READ 以上的交易讀到的是自己的快照，並行時這些檢查不成立。
-- 函式都以呼叫者的身分執行（不是 SECURITY DEFINER），讀表受 RLS 限制。能寫入這些表的身分，同一個條件下也讀得到
-- 它的案件與期別（org_isolation 是同一條規則）。

-- ============================================================================
-- 1. 已結束的案件不得新增分錄

-- 案件進入終態（closed、aborted、terminated、expired，與 src/lib/access/actions/rules.ts 的 TERMINAL_CASE_STATES 相同）時，
-- 在交易內記下「這個交易結束了這件案件」。記號是交易內的設定 app.ledger_ending，內容是「交易編號:案件編號」，逗號分隔。
-- 交易結束或回滾到 SAVEPOINT 時設定跟著消失。帶交易編號，所以別的交易留下或誤設的值對不上。
-- 這個記號擋的是程式的錯：應用程式刻意照格式寫出自己的交易編號就能繞過，它不是對惡意寫入的防線（app.org_id 等設定也是同樣的性質）。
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

-- 分錄寫入前：案件已結束而且不是這個交易結束的，就擋下。這一階段只讀不鎖（原因見檔頭），所以擋的是結案提交之後才開始的寫入。
-- 讀不到案件時不在這裡丟錯，交給 (org_id, case_id) 外鍵（ledger_journals_case_fk）。
CREATE FUNCTION org.ledger_journal_case_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
BEGIN
  SELECT k.state INTO v_state FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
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
-- 2. 配置：期別必須生效，合計不得超過應收金額

-- 配置寫入前：鎖住期別列，同一期的配置依序寫入；期別已取消，或加上這一筆後有效配置合計超過應收金額，就擋下。
-- 失效的配置（active = false）不計入，也不檢查。配置的 UPDATE 只能由有效改成失效（receipt_allocation_before_update），不會讓合計變大。
-- 讀不到期別時交給 (org_id, case_id, period_id) 外鍵。
-- 舊版程式的入帳確認在押金台帳的鎖內算配置，本來就不會超配；鎖期別的順序和新版相同（由舊到新），不會互等。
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

-- ============================================================================
-- 3. 入帳日不得晚於今天

-- 入帳確認記的是已經收到的款項。「今天」用 control.clock_now() 的台北日期：網站的身分永遠是資料庫時間（交易開始的時間），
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
