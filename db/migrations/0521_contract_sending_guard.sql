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

-- 2. 不在合約欄位、但印進契約的資料：委託標的清單、收款帳號與簽章的執業人員（案件成員的席位列）。
--
-- 三張表用同一個函式：先鎖住合約列再判斷。送簽的兩個交易都持有合約的 FOR UPDATE 鎖，兩邊因此排隊：
-- - 改的一方先寫：送簽等它提交，比對時看得到改動。
-- - 送簽先鎖：改的一方等到送簽的交易提交，看到送簽處理中，或合約已經離開草稿。兩種都擋下。
-- 等鎖之前是草稿、等到之後不是，代表送簽在這段期間完成。這時 outbox 已不是 sending，所以要另外比狀態。
-- 等鎖之前就不是草稿的合約不看，由各表原本的規則管。合約列已經不在（刪草稿連帶刪除）時放行：刪草稿本身由第 1 段擋。
CREATE FUNCTION org.refuse_while_sending(p_org_id text, p_contract_ids text[]) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_drafts text[] := ARRAY(SELECT c.id FROM org.contracts c WHERE c.org_id = p_org_id AND c.id = ANY (p_contract_ids) AND c.status = 'draft');
BEGIN
  PERFORM 1 FROM org.contracts c WHERE c.org_id = p_org_id AND c.id = ANY (v_drafts) ORDER BY c.id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM org.contracts c
              WHERE c.org_id = p_org_id AND c.id = ANY (v_drafts) AND (c.status <> 'draft' OR org.contract_sending(c.org_id, c.id))) THEN
    RAISE EXCEPTION '送簽處理中的合約內容不得改寫' USING ERRCODE = 'CS001';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION org.refuse_while_sending(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.refuse_while_sending(text, text[]) TO app_rw;

CREATE FUNCTION org.contract_parts_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM org.refuse_while_sending(OLD.org_id, ARRAY[OLD.contract_id]);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM org.refuse_while_sending(NEW.org_id, ARRAY[NEW.contract_id]);
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.contract_parts_sending_guard() FROM PUBLIC;

-- 觸發器照名稱的順序執行。名稱排在原本的守門（contract_mandate_items_guard、contract_payee_accounts_guard）之前，
-- 原本的守門讀合約狀態時合約已經鎖住，不會讀到送簽提交之前的草稿。
CREATE TRIGGER contract_mandate_items_block_sending BEFORE INSERT OR UPDATE OR DELETE ON org.contract_mandate_items
  FOR EACH ROW EXECUTE FUNCTION org.contract_parts_sending_guard();
CREATE TRIGGER contract_payee_accounts_block_sending BEFORE INSERT OR UPDATE OR DELETE ON org.contract_payee_accounts
  FOR EACH ROW EXECUTE FUNCTION org.contract_parts_sending_guard();

-- 案件成員只看有席位的列。承租人、委託人等一般成員不受影響。
CREATE FUNCTION org.case_seats_sending_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.slot IS NOT NULL THEN
    PERFORM org.refuse_while_sending(OLD.org_id, ARRAY(SELECT c.id FROM org.contracts c WHERE c.org_id = OLD.org_id AND c.case_id = OLD.case_id));
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.slot IS NOT NULL THEN
    PERFORM org.refuse_while_sending(NEW.org_id, ARRAY(SELECT c.id FROM org.contracts c WHERE c.org_id = NEW.org_id AND c.case_id = NEW.case_id));
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.case_seats_sending_guard() FROM PUBLIC;

CREATE TRIGGER case_members_block_sending BEFORE INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.case_seats_sending_guard();
