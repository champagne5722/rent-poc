-- #1664：合約送簽處理中或簽署中，不得放棄案件（ADR-0006、ADR-0012 決議 10，做法同 #1589、#1654）。
--
-- 為什麼：合約送簽分兩個交易，中間呼叫簽署服務商。這段期間合約還是草稿，案件照樣能放棄：
--   案件已放棄，合約卻照常進入簽署中，承租人會簽到已放棄案件的合約。
--   同一件案件有兩份合約時，在簽署中的可能不是案件目前的那一份，結果相同。
-- 做法：案件轉成已放棄（aborted）時，案件的任何一份合約正在送簽處理中，或在簽署中，就擋下。五種合約共用 org.contracts，所以規則相同。
--   送簽處理中用 org.contract_sending（0521、0523）判斷，超過 org.sending_time_limit()（10 分鐘）沒有結果時不再擋。簽署中沒有時限，要先撤回合約。
--   錯誤代碼是合約的 CS001，應用程式轉成 409 與說明（src/lib/contract-sending.ts）。
--   產生 PDF 之後、寫入「送簽處理中」之前就放棄的，與中斷的那次晚回來的，由送簽的兩個交易各檢查一次（src/lib/contracts/send-content.ts）。
--
-- 兩邊在案件列排隊。送簽的兩個交易都先鎖合約、再鎖案件；放棄案件一開始就鎖案件（FOR UPDATE）：
--   - 放棄先：送簽等它提交，檢查時看得到案件已放棄，不建立任務，或撤回已建立的任務。
--   - 送簽先：放棄等到送簽的交易提交。
--     等的是第一個交易（寫入「送簽處理中」）：在這裡看到送簽處理中，擋下。
--     等的是第二個交易（寫回結果）：合約已在簽署中。應用程式先擋下，說明要先撤回（409 document_in_signing）；這裡擋同一件事，守住不經過那個檢查的寫入。
-- 這裡不鎖合約：放棄案件已經握著案件，再等合約就和送簽的順序相反，兩邊會互等。所以不能用 org.refuse_while_sending（它會鎖合約）。
--
-- 只新增函式與觸發器，不改資料，不重新定義既有的函式。
-- 部署時 migration 先於程式上線。新程式上線之前，舊版程式：
--   - 放棄案件被這裡擋下時（送簽處理中，或不是目前的那一份在簽署中），回「這份合約正在送簽，暫時不能修改或刪除…」（409，同一個代碼）。
--   - 送簽寫入「送簽處理中」時不鎖案件，所以同一瞬間的放棄仍可能成立。這是原有的問題，這個 migration 沒有讓它變嚴重。

-- 觸發時案件列已經鎖住。VOLATILE（預設）：每次呼叫取新的快照，等到案件的列鎖之後，才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.cases_contract_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.contracts c
              WHERE c.org_id = OLD.org_id AND c.case_id = OLD.id
                AND (c.status IN ('awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord') OR org.contract_sending(c.org_id, c.id))) THEN
    RAISE EXCEPTION '合約送簽處理中或簽署中，不得放棄案件' USING ERRCODE = 'CS001';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.cases_contract_sending_guard() FROM PUBLIC;

CREATE TRIGGER cases_contract_sending_guard BEFORE UPDATE OF state ON org.cases
  FOR EACH ROW WHEN (NEW.state = 'aborted' AND OLD.state <> 'aborted') EXECUTE FUNCTION org.cases_contract_sending_guard();
