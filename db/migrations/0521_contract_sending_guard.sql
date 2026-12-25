-- #1589：送簽處理中，草稿的內容不得改、草稿不得刪（ADR-0006、ADR-0012 決議 10）。
--
-- 送簽分兩個交易，中間呼叫簽署服務商。這段期間合約還是草稿，0317 的凍結不生效：
-- 簽署人收到的是舊的 PDF，系統留下的卻是改過的契約。
-- 送簽的第一個交易寫入一列 org.outbox（create_sign_task、sending）。這裡用那一列判斷「送簽處理中」。
--
-- 超過 10 分鐘沒有結果的列算中斷（src/lib/signing-module/outbox.ts 的 OUTBOX_STALE_MS），不再擋，草稿才不會永遠改不了。
-- 中斷的那次送簽之後才回來時，由簽署模組的第二個交易再比對一次內容，不同就不成立，並撤回服務商的任務。
--
-- 讀 org.outbox 用呼叫者的身分與 RLS，不是定義者函式：能改到 org.contracts 這一列的交易，app.org_id 必然是合約的組織
--（org_isolation），所以看得到同一個組織的 outbox。委託人（withCaseMemberTx）與經紀業者（org.assign_broker）從自己的組織寫入時，
-- 寫入之前都先把 app.org_id 切成合約的組織。
--
-- 錯誤代碼固定是 CS001，應用程式把它轉成 409 與說明（src/lib/contract-sending.ts）。

-- 誰能呼叫：app_rw，只讀自己組織的列。
-- VOLATILE（預設）：每次呼叫取新的快照。等到合約的列鎖之後，才看得到剛提交的 outbox 列。不得改成 STABLE。
CREATE FUNCTION org.contract_sending(p_org_id text, p_contract_id text) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM org.outbox o
     WHERE o.org_id = p_org_id AND o.subject_type = 'contract' AND o.subject_id = p_contract_id
       AND o.action = 'create_sign_task' AND o.status = 'sending'
       AND o.updated_at > clock_timestamp() - interval '10 minutes');
END
$$;
REVOKE ALL ON FUNCTION org.contract_sending(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.contract_sending(text, text) TO app_rw;

-- 1. 合約本身：在 0317 的函式加上「草稿送簽處理中」。其他規則與 0317 相同。
-- 值相同的重寫、只改狀態或修改時間，照舊放行：送簽的第二個交易把合約移出草稿時，outbox 列還是 sending。
CREATE OR REPLACE FUNCTION org.contracts_content_freeze() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.case_id IS DISTINCT FROM OLD.case_id
     AND EXISTS (SELECT 1 FROM org.sign_tasks t WHERE t.org_id = OLD.org_id AND t.subject_type = 'contract' AND t.subject_id = OLD.id) THEN
    RAISE EXCEPTION '已有簽署任務的合約不得改案件' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'draft' THEN
    IF TG_OP = 'DELETE' THEN
      IF org.contract_sending(OLD.org_id, OLD.id) THEN
        RAISE EXCEPTION '送簽處理中的合約不得刪除' USING ERRCODE = 'CS001';
      END IF;
      RETURN OLD;
    END IF;
    IF (NEW.fields IS DISTINCT FROM OLD.fields OR NEW.signature_fields IS DISTINCT FROM OLD.signature_fields
        OR NEW.contract_type IS DISTINCT FROM OLD.contract_type OR NEW.property_id IS DISTINCT FROM OLD.property_id
        OR NEW.derived_from IS DISTINCT FROM OLD.derived_from OR NEW.case_id IS DISTINCT FROM OLD.case_id
        OR NEW.signing_method IS DISTINCT FROM OLD.signing_method OR NEW.review_delivered_on IS DISTINCT FROM OLD.review_delivered_on)
       AND org.contract_sending(OLD.org_id, OLD.id) THEN
      RAISE EXCEPTION '送簽處理中的合約內容不得改寫' USING ERRCODE = 'CS001';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '已送簽的合約不得刪除' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'draft' THEN
    RAISE EXCEPTION '已送簽的合約不得退回草稿' USING ERRCODE = '42501';
  END IF;
  IF NEW.fields IS DISTINCT FROM OLD.fields OR NEW.signature_fields IS DISTINCT FROM OLD.signature_fields
     OR NEW.contract_type IS DISTINCT FROM OLD.contract_type OR NEW.property_id IS DISTINCT FROM OLD.property_id
     OR NEW.derived_from IS DISTINCT FROM OLD.derived_from THEN
    RAISE EXCEPTION '已送簽的合約內容不得改寫' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_content_freeze() FROM PUBLIC;

-- 2. 不在合約欄位、但印進契約的資料：委託標的清單與收款帳號。
-- 先鎖住合約列再判斷：送簽的第一個交易持有合約的 FOR UPDATE 鎖，兩邊因此排隊，不會各自看不到對方。
-- 合約列已經不在（刪草稿連帶刪除）時放行：刪草稿本身由第 1 段擋。
CREATE FUNCTION org.contract_parts_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org      text := CASE WHEN TG_OP = 'DELETE' THEN OLD.org_id ELSE NEW.org_id END;
  v_contract text := CASE WHEN TG_OP = 'DELETE' THEN OLD.contract_id ELSE NEW.contract_id END;
BEGIN
  PERFORM 1 FROM org.contracts c
    WHERE c.org_id = v_org AND (c.id = v_contract OR (TG_OP = 'UPDATE' AND c.id = OLD.contract_id))
    ORDER BY c.id FOR KEY SHARE;
  IF FOUND AND (org.contract_sending(v_org, v_contract) OR (TG_OP = 'UPDATE' AND org.contract_sending(OLD.org_id, OLD.contract_id))) THEN
    RAISE EXCEPTION '送簽處理中的合約內容不得改寫' USING ERRCODE = 'CS001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.contract_parts_sending_guard() FROM PUBLIC;

CREATE TRIGGER contract_mandate_items_sending_guard BEFORE INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION org.contract_parts_sending_guard();
CREATE TRIGGER contract_payee_accounts_sending_guard BEFORE INSERT OR UPDATE OR DELETE ON org.contract_payee_accounts
  FOR EACH ROW EXECUTE FUNCTION org.contract_parts_sending_guard();

-- 3. 簽章的執業人員（案件成員的席位列）也印進契約。案件的合約送簽處理中時，席位不得改。
-- 只看有席位的列。承租人、委託人等一般成員不受影響。
-- 這裡不鎖合約：改席位的交易比送簽早開始、比送簽的第一個交易晚提交時，由第二個交易的比對擋下。
CREATE FUNCTION org.case_seats_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org  text := CASE WHEN TG_OP = 'DELETE' THEN OLD.org_id ELSE NEW.org_id END;
  v_case text := CASE WHEN TG_OP = 'DELETE' THEN OLD.case_id ELSE NEW.case_id END;
BEGIN
  IF (TG_OP <> 'DELETE' AND NEW.slot IS NOT NULL) OR (TG_OP <> 'INSERT' AND OLD.slot IS NOT NULL) THEN
    IF EXISTS (SELECT 1 FROM org.contracts c
                WHERE c.org_id = v_org AND c.case_id = v_case AND c.status = 'draft' AND org.contract_sending(c.org_id, c.id)) THEN
      RAISE EXCEPTION '送簽處理中的合約不得改簽章的執業人員' USING ERRCODE = 'CS001';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.case_seats_sending_guard() FROM PUBLIC;

CREATE TRIGGER case_members_sending_guard BEFORE INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.case_seats_sending_guard();
