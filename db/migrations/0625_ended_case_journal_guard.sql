-- 已結束的案件不得新增分錄（#1781，從 #1721 拆出）
--
-- 為什麼：登錄入帳鎖的是押金台帳，結案鎖的是案件，兩邊鎖不同的列。同時送出時，錢會記進已經結案的案件，
--   而結案之後唯讀，沒有任何畫面能更正它。
--
-- 規則：分錄寫入前鎖住案件列，再看它的狀態。案件已結束，而且不是這個交易結束的，就擋下。
--   - 結案還沒提交：寫分錄的交易在這裡等它，之後讀到已結束而被擋。
--   - 分錄先鎖到：結案等分錄提交，分錄一定在結案之前。
--   - 同一個交易內結案並寫分錄不擋，先後都可以（續約結束舊約並轉出押金，PR #1715）。
-- 只擋之後的寫入，不看也不改既有的分錄。既有資料的筆數在 0626 印出。
--
-- 不分階段：migration 先於流量切換，舊版程式在切換前的這段時間，寫進已結案案件的入帳會失敗（整筆回滾）。
--   現在只有示範站，沒有真實使用者，這段短暫的拒絕可以接受（主控 2026-12-28 定）。沒有結案的案件不受影響。
--
-- 上鎖順序：經手紀錄（授權時）、合約、案件、押金台帳、收款帳戶、稽核鏈（src/lib/ledger/README.md「鎖的順序」）。
--   寫分錄的程式必須先鎖案件，再鎖押金台帳；忘了鎖時，這裡仍會鎖案件，規則照樣成立，但可能和照順序的交易互等。
-- 交易隔離：READ COMMITTED（withTx 的預設）等到鎖之後讀到最新的狀態。REPEATABLE READ 以上時，案件在快照之後被改過，
--   加鎖的讀取會以 40001 失敗，不會照舊快照放行。
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），讀表受 RLS 限制。能寫入分錄的身分，同一個條件下也讀得到、鎖得到
--   它的案件（org_isolation 是同一條規則）；讀不到案件時不在這裡丟錯，由外鍵與 RLS 擋下。

-- 案件進入終態（和 src/lib/access/actions/rules.ts 的 TERMINAL_CASE_STATES 相同）時，在交易內記下「這個交易結束了這件案件」。
-- 記號是交易內的設定 app.ledger_ending，內容是「交易編號:案件編號」，逗號分隔。交易結束或回滾到 SAVEPOINT 時跟著消失；
-- 帶交易編號，所以別的交易留下的值對不上。
-- 它防的是程式的錯，不是對惡意寫入的防線：能執行任意 SQL 的身分可以照格式偽造（app.org_id 等設定也是同樣的性質）。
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

-- 鎖用 FOR NO KEY UPDATE，和 lockCase（src/lib/case-store/case-lock.ts）同一個強度：和案件狀態的更新互斥，不擋別的表的外鍵檢查。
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
  IF v_state IN ('closed', 'aborted', 'terminated', 'expired')
     AND NOT (txid_current()::text || ':' || NEW.case_id) = ANY (string_to_array(coalesce(current_setting('app.ledger_ending', true), ''), ',')) THEN
    RAISE EXCEPTION '案件已結束，不得新增分錄' USING ERRCODE = 'check_violation', CONSTRAINT = 'ledger_journals_case_not_ended';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_journal_case_guard() FROM PUBLIC;

CREATE TRIGGER ledger_journals_case_guard BEFORE INSERT ON org.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION org.ledger_journal_case_guard();
