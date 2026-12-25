-- #1654：不動產說明書送簽處理中，不得換簽署人、放棄案件或刪除租約草稿（ADR-0006、ADR-0012 決議 10、ADR-0112 決議 6）。
--
-- 為什麼：不動產說明書的簽署人是租約草稿的出租人與承租人，加上經紀業者指派的經紀人。送簽分兩個交易，中間呼叫簽署服務商。
--   這段期間改了其中一位，不動產說明書送給舊的簽署人，系統留下的卻是新的。放棄案件時，不動產說明書在已放棄的案件上進入簽署中。
-- 做法和換檔案相同（0523）：用 org.subject_sending 判斷「送簽處理中」，超過 org.sending_time_limit()（10 分鐘）不再擋。
--   錯誤代碼是同一個 CS002，應用程式轉成 409 與說明（src/lib/contract-sending.ts）。
--   讀取之後、寫入「送簽處理中」之前就改掉的，與中斷的那次晚回來的，由送簽的兩個交易各比對一次（src/lib/case-documents/property-disclosure.ts）。
--
-- 鎖的順序是合約、案件、文件。送簽的兩個交易先鎖案件的全部租約草稿，再鎖案件，最後鎖不動產說明書。改的一方都會碰到其中一把鎖，兩邊因此排隊：
--   - 改草稿的欄位、刪草稿：合約列的鎖。
--   - 改派經紀人：席位的觸發器鎖合約列（FOR KEY SHARE），見第 2 段。
--   - 放棄案件：案件列的鎖。
-- 改的先：送簽等它提交，比對時看得到。
-- 送簽先：改的一方等到送簽的交易提交。
--   - 等的是第一個交易（寫入「送簽處理中」）：在這裡看到送簽處理中，擋下。
--   - 等的是第二個交易（寫回結果）：已經不是送簽處理中，不動產說明書在簽署中。改派經紀人由第 2 段擋下，
--     改當事人、放棄案件與刪草稿由應用程式擋下（合約與放棄案件的 route）。
-- 例外：簽署結果與撤回先鎖文件，再寫案件，順序相反。它們只碰已經離開草稿的文件，也不鎖合約。
--   所以送簽鎖住合約之後先看文件的狀態，已離開草稿就不再鎖案件，兩邊才不會互等（property-disclosure.ts 的 compareDisclosure）。
--
-- 部署時 migration 先於程式上線。舊版程式的「放棄案件」把這裡擋下的那一次回成系統錯誤，其他操作回舊的說明（409）。

-- ============================================================================
-- 1. 案件的不動產說明書正在送簽處理中時擋下
--
-- 誰能呼叫：app_rw，只讀自己組織的列（RLS）。經紀業者改派時，org.assign_broker 先把 app.org_id 切成租約的組織。
-- VOLATILE（預設）：每次呼叫取新的快照。等到列鎖之後，才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.refuse_while_disclosure_sending(p_org_id text, p_case_id text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.documents d
              WHERE d.org_id = p_org_id AND d.case_id = p_case_id AND d.document_type = 'property_disclosure'
                AND org.subject_sending(d.org_id, 'property_disclosure', d.id)) THEN
    RAISE EXCEPTION '不動產說明書送簽處理中，不得換簽署人、放棄案件或刪除租約草稿' USING ERRCODE = 'CS002';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.refuse_while_disclosure_sending(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.refuse_while_disclosure_sending(text, text) TO app_rw;

-- 租約草稿：只看簽不動產說明書的兩位當事人（姓名與 Email 四個欄位）與刪除。租金、租期等其他欄位照常能改。
-- 這四個欄位寫在三處，改一處必須改另外兩處：這裡、src/app/api/contracts/[id]/route.ts 的 disclosurePartiesOf、
-- src/lib/case-documents/property-disclosure.ts 的 readSigners。
-- 觸發時合約列已經鎖住（送簽的交易也鎖它），所以不必另外排隊。
CREATE FUNCTION org.contracts_disclosure_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.contract_type = 'lease' AND OLD.status = 'draft' AND OLD.case_id IS NOT NULL
     AND (TG_OP = 'DELETE'
          OR (OLD.fields ->> 'landlordName', OLD.fields ->> 'landlordEmail', OLD.fields ->> 'tenantName', OLD.fields ->> 'tenantEmail')
             IS DISTINCT FROM
             (NEW.fields ->> 'landlordName', NEW.fields ->> 'landlordEmail', NEW.fields ->> 'tenantName', NEW.fields ->> 'tenantEmail')) THEN
    PERFORM org.refuse_while_disclosure_sending(OLD.org_id, OLD.case_id);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_disclosure_sending_guard() FROM PUBLIC;

CREATE TRIGGER contracts_disclosure_sending_guard BEFORE DELETE OR UPDATE OF fields ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_disclosure_sending_guard();

-- 放棄案件：只看轉成已放棄（aborted）的那一次。送簽自己把案件從草稿改成簽署中，不受影響。
CREATE FUNCTION org.cases_disclosure_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM org.refuse_while_disclosure_sending(OLD.org_id, OLD.id);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.cases_disclosure_sending_guard() FROM PUBLIC;

CREATE TRIGGER cases_disclosure_sending_guard BEFORE UPDATE OF state ON org.cases
  FOR EACH ROW WHEN (NEW.state = 'aborted' AND OLD.state <> 'aborted') EXECUTE FUNCTION org.cases_disclosure_sending_guard();

-- ============================================================================
-- 2. 經紀人的席位：新增、更換、移除都擋。執業人員的其他席位不簽不動產說明書，不受影響。
--
-- 先鎖合約，再看不動產說明書：簽署中或送簽處理中都擋下。不看等鎖之前的狀態，因為這裡可能很晚才執行：
-- org.assign_broker 先看案件是不是草稿，之後才寫席位。兩個改派同時送出時，第二個等第一個，等到時送簽可能已經成立。
-- 鎖握到交易結束，所以判斷之後、提交之前送簽進不來。
-- 不會誤擋：經紀人的席位只有 org.assign_broker 寫入，它只收草稿的案件，而不動產說明書在簽署中時，案件不是草稿。
-- 撤回或拒簽之後，不動產說明書不在簽署中，照常能改派。
CREATE FUNCTION org.broker_seat_disclosure_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_seat org.case_members;
BEGIN
  FOREACH v_seat IN ARRAY CASE TG_OP WHEN 'INSERT' THEN ARRAY[NEW] WHEN 'DELETE' THEN ARRAY[OLD] ELSE ARRAY[OLD, NEW] END LOOP
    CONTINUE WHEN v_seat.slot IS DISTINCT FROM 'lease.broker';
    PERFORM 1 FROM org.contracts c WHERE c.org_id = v_seat.org_id AND c.case_id = v_seat.case_id AND c.status = 'draft' ORDER BY c.id FOR KEY SHARE;
    IF EXISTS (SELECT 1 FROM org.documents d
                WHERE d.org_id = v_seat.org_id AND d.case_id = v_seat.case_id AND d.document_type = 'property_disclosure' AND d.status = 'signing') THEN
      RAISE EXCEPTION '不動產說明書簽署中，不得改派經紀人' USING ERRCODE = 'CS002';
    END IF;
    PERFORM org.refuse_while_disclosure_sending(v_seat.org_id, v_seat.case_id);
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.broker_seat_disclosure_sending_guard() FROM PUBLIC;

CREATE TRIGGER case_members_block_disclosure_sending BEFORE INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.broker_seat_disclosure_sending_guard();
