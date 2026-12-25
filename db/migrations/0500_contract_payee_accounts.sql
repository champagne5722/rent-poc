-- 合約上的租金收款帳號（#1336）
--
-- 住宅租賃公告第四點要契約載明轉帳的金融機構、戶名與帳號。完整的帳號只有案件的當事人與主辦組織讀得到，
-- 所以不放在合約欄位（org.contracts.fields 對經紀業者、管理人員等案件成員也開放讀取），另存這張表：
--   - 主辦組織：org_isolation。
--   - 案件成員：只有出租人、承租人、共同承租人（member_read 經合約找案件，和 org.contract_mandate_items 的 mandator_read 相同寫法）。
--     經紀業者、管理人員、委託人、受託人、轉租案件的所有權人讀不到，畫面只拿得到合約欄位裡的遮罩。
-- 合約欄位只留遮罩（末四碼）與每次改動換新的版本號，所以帳號改了，合約內容就算改了：交付日被清空，送簽後不得再改（0317 的凍結）。
-- 稽核事件與合約歷程不寫帳號。
-- 這張表只在草稿時能寫（org.contract_payee_accounts_guard），送簽之後和合約內容一起凍結。草稿刪除時一起刪。

CREATE TABLE org.contract_payee_accounts (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  contract_id    text NOT NULL,
  -- 數字與「-」，數字 4 到 20 碼，含「-」總長度最多 30 個字元（格式檢查在 src/lib/lease-payment-terms/terms.ts 的 normalizeAccountNumber）
  account_number text NOT NULL CHECK (account_number ~ '^[0-9-]+$' AND char_length(regexp_replace(account_number, '-', '', 'g')) BETWEEN 4 AND 20 AND char_length(account_number) <= 30),
  UNIQUE (org_id, id),
  UNIQUE (org_id, contract_id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id) ON DELETE CASCADE
);
ALTER TABLE org.contract_payee_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.contract_payee_accounts FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation ON org.contract_payee_accounts
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.contract_payee_accounts FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM org.contracts c
     WHERE c.org_id = contract_payee_accounts.org_id
       AND c.id = contract_payee_accounts.contract_id
       AND c.case_id IS NOT NULL
       AND org.case_relations_of_current_party(c.case_id) && ARRAY['lessor', 'lessee', 'co_lessee']));

-- 守門：只有草稿的合約能寫帳號。合約刪除時（只有草稿能刪）由外鍵一起刪，那時合約列已經不在，放行。
CREATE FUNCTION org.contract_payee_accounts_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  -- 改寫與刪除看原本的合約，新增與改寫看寫入後的合約：已送簽的那一列不得改指到別的草稿，也不得從草稿改掛到已送簽的合約
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT c.status INTO v_status FROM org.contracts c WHERE c.org_id = OLD.org_id AND c.id = OLD.contract_id;
    IF v_status IS NOT NULL AND v_status <> 'draft' THEN
      RAISE EXCEPTION '已送簽的合約不得改收款帳號' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT c.status INTO v_status FROM org.contracts c WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id;
    IF v_status IS NOT NULL AND v_status <> 'draft' THEN
      RAISE EXCEPTION '已送簽的合約不得改收款帳號' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION org.contract_payee_accounts_guard() FROM PUBLIC;

CREATE TRIGGER contract_payee_accounts_guard BEFORE INSERT OR UPDATE OR DELETE ON org.contract_payee_accounts
  FOR EACH ROW EXECUTE FUNCTION org.contract_payee_accounts_guard();
