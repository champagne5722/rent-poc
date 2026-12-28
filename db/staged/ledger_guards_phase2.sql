-- 帳務的資料庫防線，第二階段（#1721）。還不是 migration：不在 db/migrations/，部署不會執行它。
--
-- 這兩條規則會讓 #1721 之前的程式正常操作失敗或互等，所以必須等 #1721 的程式全面上線之後，在下一次部署才加
-- （docs/deployment.md：migration 先於流量切換，新 migration 必須讓舊版本能繼續運作）。
-- 到時候把這個檔原樣搬成 db/migrations/ 的下一個編號，並刪掉 db/staged/ 的這一份。內容與測試現在就在，搬的時候不必重寫：
--   src/lib/pg/ledger-guards-phase2.test.ts（PGlite）、src/lib/pg/ledger-guards.pg.test.ts（真實 PostgreSQL 並行）
-- 兩個測試都是在跑完 db/migrations/ 之後再套這個檔。搬成 migration 之後，把測試裡「套暫存檔」的那一步拿掉。
--
-- 能重複執行（CREATE OR REPLACE、DROP TRIGGER IF EXISTS），失敗時整個交易回滾。只擋之後的寫入，不改既有的列。

-- 1. 分錄寫入前鎖住案件列（0621 的版本只讀不鎖）。
-- 鎖用 FOR NO KEY UPDATE，和 lockCase（src/lib/case-store/case-lock.ts）同一個強度：和案件狀態的更新互斥，不擋別的表的外鍵檢查。
-- 結案的交易還沒提交時，分錄在這裡等它；它提交後讀到已結束而被擋。分錄的交易先鎖到時，結案等分錄提交。
-- 有了這把鎖，應用程式忘了先鎖案件時，資料庫仍然擋得住「分錄與結案同時送出」。
-- 寫分錄的流程必須先鎖案件、再鎖押金台帳；順序反過來會和照順序的交易互等。
CREATE OR REPLACE FUNCTION org.ledger_journal_case_guard() RETURNS trigger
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

-- 2. 期別取消前：還有有效配置就擋下。呼叫端必須先讓配置失效（把金額轉回預收租金，src/lib/ledger/period-release.ts），再取消期別。
-- UPDATE 先鎖住期別列才執行這個觸發器，所以同時寫入的配置不是已經提交（這裡讀得到），就是在配置的觸發器等這把鎖（之後讀到已取消）。
-- 加上 0621 的「配置寫入時期別必須生效」，兩邊合起來就是：有效的配置不會指向已取消的期別。
CREATE OR REPLACE FUNCTION org.receivable_period_cancel_guard() RETURNS trigger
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

DROP TRIGGER IF EXISTS receivable_period_cancel_guard ON org.receivable_periods;
CREATE TRIGGER receivable_period_cancel_guard BEFORE UPDATE OF state ON org.receivable_periods
  FOR EACH ROW EXECUTE FUNCTION org.receivable_period_cancel_guard();
