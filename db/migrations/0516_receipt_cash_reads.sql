-- 讀得到入帳確認的人，知道每一筆是不是現金收取（#1591，ADR-0014 決議 9、10）。
--
-- 原因：畫面的「來源」要標示現金收取，判斷的依據是收款帳戶的 account_kind。收款帳戶只有主辦組織讀得到，
--   案件的出租人（包租案件與代管的租賃案件是屋主）讀得到入帳，但算不出是不是現金。沒有這個函式時，現金會標示成「使用者登錄」。
-- 收款帳戶的讀取政策不變（0060）。這裡只新增一個定義者函式，不改資料表，不改既有的資料。
--
-- 回什麼：案件的每一筆入帳確認一列 (receipt_confirmation_id, is_cash)。
--   不回收款帳戶的名稱、銀行代碼、帳號末四碼、持有人與狀態。
-- 誰讀得到：和 org.receipt_confirmations 的讀取政策相同（FORCE RLS，定義者也受限制）：主辦組織，與現在有效的出租人。
--   承租人、轉租案件的屋主、別的組織與不存在的案件都是零列。
-- 脈絡切換：收款帳戶只有主辦組織的脈絡讀得到，所以先用呼叫者的身分取得他讀得到的入帳確認，再把 app.org_id 換成那些入帳的組織，
--   讀完立刻還原。換成哪個組織由入帳決定，呼叫者不能傳入。做法和 0463 的 registry.case_document_states 相同：
--   中途丟錯時沒有 EXCEPTION 區塊接住，整個交易（或呼叫端的子交易）回復，設定隨之回復。
--   因為呼叫 set_config，函式是 VOLATILE。它不寫任何表。
-- 誰能呼叫：app_rw。PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.case_receipt_cash(p_case_id text)
RETURNS TABLE (receipt_confirmation_id text, is_cash boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_prev     text := coalesce(current_setting('app.org_id', true), '');
  v_org      text;
  v_receipts text[];
BEGIN
  -- 一件案件的入帳確認都屬於同一個組織（(org_id, case_id) 的外鍵），所以最多一組
  SELECT c.org_id, array_agg(c.id) INTO v_org, v_receipts
    FROM org.receipt_confirmations c
   WHERE c.case_id = p_case_id
   GROUP BY c.org_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY
  SELECT c.id, a.account_kind = 'cash'
    FROM org.receipt_confirmations c
    JOIN org.payment_accounts a ON a.org_id = c.org_id AND a.id = c.payment_account_id
   WHERE c.org_id = v_org AND c.id = ANY (v_receipts);
  PERFORM set_config('app.org_id', v_prev, true);
END
$$;
REVOKE ALL ON FUNCTION registry.case_receipt_cash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_receipt_cash(text) TO app_rw;
