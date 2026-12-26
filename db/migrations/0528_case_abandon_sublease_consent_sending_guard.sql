-- #1667：附件二送簽處理中或簽署中，不得放棄案件（ADR-0012 決議 10，做法同 #1654、#1664）。
--
-- 為什麼：包租契約書已簽完、附件二被拒簽或撤回時，業者單獨重送附件二。送簽分兩個交易，中間呼叫簽署服務商。
--   這段期間附件二還是草稿，案件照樣能放棄：案件已放棄，屋主卻收到附件二的簽署邀請。
-- 做法：案件轉成已放棄（aborted）時，案件的任何一份附件二正在送簽處理中，或在簽署中，就擋下。
--   不只看案件目前的那一份：兩個人同時重送會留下兩份，在簽署中的可能不是目前的那一份。
--   送簽處理中用 org.subject_sending（0523）判斷，超過 org.sending_time_limit()（10 分鐘）沒有結果時不再擋。簽署中沒有時限，要先撤回附件二。
--   錯誤代碼是 CS003，應用程式轉成 409 與說明（src/lib/contract-sending.ts）。
--   準備附件二之後、寫入「送簽處理中」之前就放棄的，與中斷的那次晚回來的，由送簽的兩個交易各檢查一次（src/lib/case-documents/sublease-consent.ts）。
--
-- 兩邊在案件列排隊。送簽的兩個交易都先鎖案件，再鎖附件二；放棄案件一開始就鎖案件（FOR UPDATE）：
--   - 放棄先：送簽等它提交，檢查時看得到案件已放棄，不建立任務，或撤回已建立的任務。
--   - 送簽先：放棄等到送簽的交易提交，在這裡看到送簽處理中，或由應用程式看到簽署中（409 document_in_signing）。
-- 這裡只讀附件二，不鎖它：簽署結果與撤回先鎖附件二，再寫案件，順序相反，這裡再等附件二就會互等。
--
-- 只新增函式與觸發器，不改資料，不重新定義既有的函式。
-- 部署時 migration 先於程式上線。新程式上線之前，舊版程式：
--   - 放棄案件被這裡擋下時回系統錯誤，案件不變。
--   - 送簽時不鎖案件，所以同一瞬間的放棄仍可能成立。這是原有的問題，這個 migration 沒有讓它變嚴重。

-- 觸發時案件列已經鎖住。VOLATILE（預設）：每次呼叫取新的快照，等到案件的列鎖之後，才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.cases_sublease_consent_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.documents d
              WHERE d.org_id = OLD.org_id AND d.case_id = OLD.id AND d.document_type = 'sublease_consent'
                AND (d.status = 'signing' OR org.subject_sending(d.org_id, 'sublease_consent', d.id))) THEN
    RAISE EXCEPTION '附件二送簽處理中或簽署中，不得放棄案件' USING ERRCODE = 'CS003';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.cases_sublease_consent_sending_guard() FROM PUBLIC;

CREATE TRIGGER cases_sublease_consent_sending_guard BEFORE UPDATE OF state ON org.cases
  FOR EACH ROW WHEN (NEW.state = 'aborted' AND OLD.state <> 'aborted') EXECUTE FUNCTION org.cases_sublease_consent_sending_guard();
