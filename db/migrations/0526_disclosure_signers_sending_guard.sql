-- #1654：不動產說明書送簽處理中，不得換簽的人、放棄案件或刪除租約草稿（ADR-0006、ADR-0012 決議 10、ADR-0112 決議 6）。
--
-- 為什麼：說明書的簽署人是租約草稿的出租人與承租人，加上經紀業者指派的經紀人。送簽分兩個交易，中間呼叫簽署服務商。
--   這段期間改了其中一位，說明書送給舊的人簽，系統留下的卻是新的人。放棄案件時，說明書在已放棄的案件上進入簽署中。
-- 做法和換檔案相同（0523）：用 org.subject_sending 判斷「送簽處理中」，超過 org.sending_time_limit()（10 分鐘）不再擋。
--   錯誤代碼是同一個 CS002，應用程式轉成 409 與說明（src/lib/contract-sending.ts）。
--   讀取之後、寫入「送簽處理中」之前就改掉的，與中斷的那次晚回來的，由送簽的兩個交易各比對一次（src/lib/case-documents/property-disclosure.ts）。
--
-- 鎖的順序固定是合約、案件、文件。送簽的兩個交易先鎖案件的全部租約草稿，再鎖案件，最後鎖說明書。改的一方都會碰到其中一把鎖，兩邊因此排隊：
--   - 改草稿的欄位、刪草稿：合約列的鎖。
--   - 改派經紀人：0521 的觸發器鎖合約列（FOR KEY SHARE），這裡在它之前先鎖，理由見第 2 段。
--   - 放棄案件：案件列的鎖。
-- 改的先，送簽等它提交，比對時看得到。送簽先，改的一方等到送簽的交易提交，在這裡看到送簽處理中。
--
-- 部署時 migration 先於程式上線。舊版程式的「放棄案件」把這裡擋下的那一次回成系統錯誤，其他操作回舊的說明（409）。

-- ============================================================================
-- 1. 案件的說明書正在送簽處理中時擋下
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
    RAISE EXCEPTION '不動產說明書送簽處理中，不得換簽的人、放棄案件或刪除租約草稿' USING ERRCODE = 'CS002';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.refuse_while_disclosure_sending(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.refuse_while_disclosure_sending(text, text) TO app_rw;

-- 租約草稿：只看簽說明書的兩位當事人（姓名與 Email 四個欄位）與刪除。四個欄位和合約 route 的 disclosurePartiesOf、送簽的 readSigners 相同，改一處必須改另外兩處。租金、租期等其他欄位照常能改。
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
-- 2. 經紀人的席位：新增、更換、移除都擋。執業人員的其他席位不簽說明書，不受影響。
--
-- 先記下哪幾份說明書還是草稿，再鎖合約，最後判斷。等鎖之前是草稿、等到之後不是，代表送簽在這段期間成立：
-- 這時 outbox 已不是 sending，所以要另外比狀態（和 0521 的 org.refuse_while_sending 相同）。
-- 觸發器照名稱的順序執行。名稱必須排在 case_members_block_sending（0521）之前：它先等鎖的話，這裡記下的就是等到之後的狀態。
CREATE FUNCTION org.broker_seat_disclosure_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_seat   org.case_members;
  v_drafts text[];
BEGIN
  FOREACH v_seat IN ARRAY CASE TG_OP WHEN 'INSERT' THEN ARRAY[NEW] WHEN 'DELETE' THEN ARRAY[OLD] ELSE ARRAY[OLD, NEW] END LOOP
    CONTINUE WHEN v_seat.slot IS DISTINCT FROM 'lease.broker';
    v_drafts := ARRAY(SELECT d.id FROM org.documents d
                       WHERE d.org_id = v_seat.org_id AND d.case_id = v_seat.case_id AND d.document_type = 'property_disclosure' AND d.status = 'draft');
    CONTINUE WHEN cardinality(v_drafts) = 0;
    PERFORM 1 FROM org.contracts c WHERE c.org_id = v_seat.org_id AND c.case_id = v_seat.case_id AND c.status = 'draft' ORDER BY c.id FOR KEY SHARE;
    IF EXISTS (SELECT 1 FROM org.documents d WHERE d.org_id = v_seat.org_id AND d.id = ANY (v_drafts) AND d.status <> 'draft') THEN
      RAISE EXCEPTION '不動產說明書剛送簽，不得改派經紀人' USING ERRCODE = 'CS002';
    END IF;
    PERFORM org.refuse_while_disclosure_sending(v_seat.org_id, v_seat.case_id);
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.broker_seat_disclosure_sending_guard() FROM PUBLIC;

CREATE TRIGGER case_members_block_disclosure_sending BEFORE INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.broker_seat_disclosure_sending_guard();
