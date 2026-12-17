-- 帳務
--
-- - 鏡像帳的分錄（org，只增不改）、收款帳戶、押金台帳、應收期別、收款確認。
-- - 押金保管人規則，含平台預設資料（control）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 鏡像帳（MIL-117，ADR-0015 決議 2 到 5、13，ADR-0050 決議 2、3）。
--
-- 只增不改：app_rw 只有 SELECT 與 INSERT，UPDATE、DELETE、TRUNCATE 另有觸發器擋下超級使用者與擁有者。
-- 平衡由延遲約束觸發器在提交時檢查，掛在分錄與明細兩張表上（只掛明細時，沒有明細的分錄會過關）。
-- case_id 先存文字，不掛 cases 的外鍵。到 cases 的複合外鍵由「接上案件」票（MIL-123）以 ADD CONSTRAINT 加入。
-- 案件成員的讀取政策與 security_invoker view 也在 MIL-123 加入，這裡只有組織隔離。
-- 科目是由案件 ID 與收款帳戶 ID 組出來的文字編碼，沒有科目表。收款帳戶是否屬於本組織由 MIL-118 處理。

-- org.ledger_journals：分錄
-- case_id 有到 cases 的複合外鍵：案件必須存在，而且屬於同一個組織（MIL-123）。
CREATE TABLE org.ledger_journals (
  id                  text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- 排序依據。同一個交易內 now() 相同，所以不用時間排序
  seq                 bigint GENERATED ALWAYS AS IDENTITY,
  org_id              text NOT NULL REFERENCES control.orgs (id),
  -- 一筆分錄只屬於一個案件（ADR-0015 決議 4）。先存文字，ID 規則與 src/lib/ledger 的 isValidLedgerId 相同
  case_id             text NOT NULL CHECK (case_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- 事件類型是開放字串，資料庫不列舉。新增事件時不必改 migration（ADR-0050 決議 3）
  business_event_type text NOT NULL CHECK (business_event_type ~ '^[a-z][a-z0-9_]{0,63}$'),
  business_event_id   text NOT NULL CHECK (business_event_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- 沖銷：指向被沖銷的分錄，並必須帶原因
  reverses_journal_id text,
  reason              text,
  -- 報表月份依 posted_at，銀行日看 effective_date（ADR-0015 決議 4）
  posted_at           timestamptz NOT NULL DEFAULT now(),
  effective_date      date NOT NULL,
  -- 建立這筆分錄的交易。觸發器一律覆寫成目前交易，呼叫端填什麼都沒用
  posted_txid         bigint NOT NULL DEFAULT txid_current(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  -- 擋下用舊 ID 重寫（ADR-0015 決議 4）
  UNIQUE (org_id, business_event_type, business_event_id),
  -- 一筆分錄最多被沖銷一次。NULL 彼此不衝突，所以一般分錄不受影響
  UNIQUE (org_id, reverses_journal_id),
  FOREIGN KEY (org_id, reverses_journal_id) REFERENCES org.ledger_journals (org_id, id),
  CHECK (reverses_journal_id IS NULL OR reverses_journal_id <> id),
  CHECK ((reverses_journal_id IS NULL) = (reason IS NULL)),
  CHECK (reason IS NULL OR btrim(reason) <> ''),
  CHECK ((business_event_type = 'reversal') = (reverses_journal_id IS NOT NULL))
);
-- NOT VALID 與舊結構相同：只檢查新寫入與修改的列。空資料庫沒有舊列，所以每一列都受檢。
ALTER TABLE org.ledger_journals ADD CONSTRAINT ledger_journals_case_fk
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id) NOT VALID;
ALTER TABLE org.ledger_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.ledger_journals FORCE ROW LEVEL SECURITY;

CREATE INDEX ledger_journals_by_case ON org.ledger_journals (org_id, case_id, seq);

CREATE INDEX ledger_journals_by_posted ON org.ledger_journals (org_id, posted_at);

-- org.ledger_entries：明細
CREATE TABLE org.ledger_entries (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  seq        bigint GENERATED ALWAYS AS IDENTITY,
  org_id     text NOT NULL REFERENCES control.orgs (id),
  case_id    text NOT NULL,
  journal_id text NOT NULL,
  line_no    integer NOT NULL CHECK (line_no >= 1),
  -- 科目編碼：{類型}.{名稱}.{ID}，與 src/lib/ledger 的 parseAccountCode 相同規則
  account    text NOT NULL CHECK (account ~ '^(asset|liability|income)\.[a-z][a-z_]*\.[A-Za-z0-9_-]{1,64}$'),
  -- 整數新台幣元。上限是 JavaScript 的安全整數，讀回應用層時不會失真
  debit      bigint NOT NULL CHECK (debit >= 0 AND debit <= 9007199254740991),
  credit     bigint NOT NULL CHECK (credit >= 0 AND credit <= 9007199254740991),
  -- 恰好一欄大於 0
  CHECK ((debit > 0) <> (credit > 0)),
  UNIQUE (org_id, id),
  UNIQUE (org_id, journal_id, line_no),
  -- 複合外鍵（ADR-0015 決議 3、ADR-0012 陷阱 5）：外鍵檢查不受 RLS 限制，只有帶 org_id 才擋得住跨組織引用。
  -- 帶 case_id 讓「明細的案件與分錄的案件不同」被擋下
  FOREIGN KEY (org_id, case_id, journal_id) REFERENCES org.ledger_journals (org_id, case_id, id)
);
ALTER TABLE org.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.ledger_entries FORCE ROW LEVEL SECURITY;

CREATE INDEX ledger_entries_by_account ON org.ledger_entries (org_id, account);

CREATE INDEX ledger_entries_by_case ON org.ledger_entries (org_id, case_id, seq);

-- 權限：只讀與新增
REVOKE ALL ON org.ledger_journals, org.ledger_entries FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.ledger_journals, org.ledger_entries FROM app_rw;

GRANT SELECT, INSERT ON org.ledger_journals, org.ledger_entries TO app_rw;

-- 觸發器函式
-- 所有函式以呼叫者的身分執行（不是 SECURITY DEFINER），所以讀表時受 RLS 限制，只看得到目前組織的列。
--
-- 只增不改。擋下超級使用者與擁有者的 UPDATE、DELETE、TRUNCATE
CREATE FUNCTION org.ledger_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '鏡像帳只增不改：不得對 % 執行 %，更正請用沖銷', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_forbid_change() FROM PUBLIC;

-- 分錄寫入前：覆寫 posted_txid，並檢查沖銷的前提
CREATE FUNCTION org.ledger_journal_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  original org.ledger_journals%ROWTYPE;
BEGIN
  NEW.posted_txid := txid_current();

  IF NEW.reverses_journal_id IS NOT NULL THEN
    -- 找不到原分錄時不在這裡丟錯，交給 (org_id, reverses_journal_id) 外鍵。外鍵看得到別的組織的列，
    -- 帶 org_id 比對所以跨組織沖銷也會被擋下
    SELECT * INTO original FROM org.ledger_journals
     WHERE org_id = NEW.org_id AND id = NEW.reverses_journal_id;
    IF FOUND THEN
      IF original.reverses_journal_id IS NOT NULL THEN
        RAISE EXCEPTION '不得沖銷沖銷分錄：分錄 % 本身是沖銷', original.id;
      END IF;
      IF original.case_id <> NEW.case_id THEN
        RAISE EXCEPTION '沖銷的案件必須與原分錄相同：原分錄是 %，沖銷是 %', original.case_id, NEW.case_id;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_journal_before_insert() FROM PUBLIC;

-- 明細寫入前：只准在建立分錄的同一個交易內寫入
CREATE FUNCTION org.ledger_entry_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  parent_txid bigint;
BEGIN
  SELECT posted_txid INTO parent_txid FROM org.ledger_journals
   WHERE org_id = NEW.org_id AND id = NEW.journal_id;
  -- 找不到分錄時交給複合外鍵處理。找得到卻是別的交易寫的，就是對已提交的分錄追加明細
  IF FOUND AND parent_txid <> txid_current() THEN
    RAISE EXCEPTION '不得對已提交的分錄追加明細：分錄 % 是在不同交易寫入的', NEW.journal_id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_entry_before_insert() FROM PUBLIC;

-- 提交時檢查整筆分錄。分錄與明細兩張表都掛，每一列各檢查一次，結果相同
CREATE FUNCTION org.ledger_check_journal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  context_org text := nullif(current_setting('app.org_id', true), '');
  journal_key text;
  line_count  integer;
  debit_sum   numeric;
  credit_sum  numeric;
  original_id text;
  journal_txid bigint;
BEGIN
  IF TG_TABLE_NAME = 'ledger_journals' THEN
    journal_key := NEW.id;
  ELSE
    journal_key := NEW.journal_id;
  END IF;

  -- RLS 只看得到目前組織的列。提交前把 app.org_id 切走，下面的查詢會讀到 0 列而通過，
  -- 所以必須先比對脈絡與該列的組織（ADR-0015 決議 3，實測情境 13）
  IF context_org IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION '分錄 % 提交時組織脈絡已不是 %，不得在提交前切換組織脈絡', journal_key, NEW.org_id;
  END IF;

  -- 明細的 BEFORE 觸發器已擋過一次追加。這裡再比對一次：分錄剛好在 BEFORE 觸發器查詢與外鍵檢查之間
  -- 由另一個交易提交時，BEFORE 觸發器讀不到分錄而放行，外鍵卻看得到
  SELECT reverses_journal_id, posted_txid INTO original_id, journal_txid FROM org.ledger_journals
   WHERE org_id = NEW.org_id AND id = journal_key;
  IF journal_txid IS DISTINCT FROM txid_current() THEN
    RAISE EXCEPTION '不得對已提交的分錄追加明細：分錄 % 是在不同交易寫入的', journal_key;
  END IF;

  SELECT count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
    INTO line_count, debit_sum, credit_sum
    FROM org.ledger_entries
   WHERE org_id = NEW.org_id AND journal_id = journal_key;

  IF line_count < 2 THEN
    RAISE EXCEPTION '分錄 % 至少 2 列明細，目前只有 % 列', journal_key, line_count;
  END IF;
  IF debit_sum <> credit_sum THEN
    RAISE EXCEPTION '分錄 % 借貸不平衡：借方合計 % 不等於貸方合計 %', journal_key, debit_sum, credit_sum;
  END IF;

  -- 沖銷：明細必須與原分錄借貸相反。兩個方向各比一次，多一列或少一列都擋下
  IF original_id IS NOT NULL THEN
    IF EXISTS (
         (SELECT account, debit, credit FROM org.ledger_entries WHERE org_id = NEW.org_id AND journal_id = journal_key
          EXCEPT ALL
          SELECT account, credit, debit FROM org.ledger_entries WHERE org_id = NEW.org_id AND journal_id = original_id)
       ) OR EXISTS (
         (SELECT account, credit, debit FROM org.ledger_entries WHERE org_id = NEW.org_id AND journal_id = original_id
          EXCEPT ALL
          SELECT account, debit, credit FROM org.ledger_entries WHERE org_id = NEW.org_id AND journal_id = journal_key)
       ) THEN
      RAISE EXCEPTION '沖銷分錄 % 的明細與原分錄 % 不相反', journal_key, original_id;
    END IF;
  END IF;

  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.ledger_check_journal() FROM PUBLIC;

-- 觸發器
CREATE TRIGGER ledger_journals_before_insert BEFORE INSERT ON org.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION org.ledger_journal_before_insert();

CREATE TRIGGER ledger_entries_before_insert BEFORE INSERT ON org.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION org.ledger_entry_before_insert();

CREATE CONSTRAINT TRIGGER ledger_journals_balance AFTER INSERT ON org.ledger_journals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.ledger_check_journal();

CREATE CONSTRAINT TRIGGER ledger_entries_balance AFTER INSERT ON org.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.ledger_check_journal();

CREATE TRIGGER ledger_journals_no_update_delete BEFORE UPDATE OR DELETE ON org.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION org.ledger_forbid_change();

CREATE TRIGGER ledger_entries_no_update_delete BEFORE UPDATE OR DELETE ON org.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION org.ledger_forbid_change();

CREATE TRIGGER ledger_journals_no_truncate BEFORE TRUNCATE ON org.ledger_journals
  FOR EACH STATEMENT EXECUTE FUNCTION org.ledger_forbid_change();

CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON org.ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION org.ledger_forbid_change();

CREATE POLICY org_isolation_select ON org.ledger_journals FOR SELECT TO app_rw
  USING (org_id = nullif(current_setting('app.org_id', true), ''));

CREATE POLICY org_isolation_insert ON org.ledger_journals FOR INSERT TO app_rw
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), ''));

CREATE POLICY org_isolation_select ON org.ledger_entries FOR SELECT TO app_rw
  USING (org_id = nullif(current_setting('app.org_id', true), ''));

CREATE POLICY org_isolation_insert ON org.ledger_entries FOR INSERT TO app_rw
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), ''));

-- ============================================================================
-- 押金帳戶規則表（MIL-118，ADR-0014 決議 13，ADR-0050 決議 11）。
-- control 不掛組織 RLS，權限逐表授予（ADR-0012 決議 3）。
--
-- 規則屬平台層級，組織不得覆寫，Phase 1 沒有管理畫面：app_rw 只能 SELECT，修法時由 migration 改列。
-- 修法時新增新版本的列取代舊列：同一個 rule_id 取版本最大的一列（見 src/lib/payment-accounts 的 loadHolderRules）。
-- 舊版本的列保留，持有人確認紀錄的 (rule_id, version) 才找得到當時的規則。
-- 條件欄位為 NULL 表示不限。內容與 src/lib/deposit-rules 的 DEPOSIT_HOLDER_RULES 一致，
-- src/lib/payment-accounts/holder-rules-store.test.ts 逐欄比對。缺列時 DHR-05 不在，evaluateHolderRule 會回 warn，
-- 但萬用列消失代表 migration 壞了，所以測試檢查 5 列都在。

-- 規則看案件種類，只有租賃案件再看業務類型（MIL-198，ADR-0030 決議 2、3）：
--   DHR-01 到 DHR-03 是代管的租賃案件，DHR-04 是轉租案件，DHR-05 是萬用列。包租案件走萬用列，沿用自管的規則，待法務確認。
CREATE TABLE control.deposit_holder_rules (
  rule_id                  text    NOT NULL CHECK (rule_id ~ '^DHR-[0-9]{2,}$'),
  version                  integer NOT NULL CHECK (version >= 1),
  business_type            text    CHECK (business_type IN ('self_managed', 'managed')),
  social_housing           boolean,
  holder_kind              text    CHECK (holder_kind IN ('lessor', 'owner', 'manager', 'other')),
  mandate_includes_deposit boolean,
  action                   text    NOT NULL CHECK (action IN ('allow', 'warn', 'warn_fix_mandate', 'block')),
  notify_mandator          boolean NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  case_kind                text CHECK (case_kind IN ('lease', 'management', 'master_lease', 'sublease')),
  PRIMARY KEY (rule_id, version)
);

INSERT INTO control.deposit_holder_rules
  (rule_id, version, case_kind, business_type, social_housing, holder_kind, mandate_includes_deposit, action, notify_mandator)
VALUES
  ('DHR-01', 1, 'lease',    'managed', true,  'manager', NULL,  'block',            false),
  ('DHR-02', 1, 'lease',    'managed', false, 'manager', true,  'warn',             true),
  ('DHR-03', 1, 'lease',    'managed', false, 'manager', false, 'warn_fix_mandate', true),
  ('DHR-04', 1, 'sublease', NULL,      false, 'lessor',  NULL,  'allow',            false),
  ('DHR-05', 1, NULL,       NULL,      NULL,  NULL,      NULL,  'allow',            false);

REVOKE ALL ON control.deposit_holder_rules FROM PUBLIC;

GRANT SELECT ON control.deposit_holder_rules TO app_rw;

-- ============================================================================
-- 收款帳戶（MIL-118，ADR-0014 決議 9、10，ADR-0050 決議 9）。
--
-- 只存遮罩識別：銀行代碼與帳號末四碼。完整帳號不進資料庫。
-- account_kind 是內部識別字（general、cash），介面不顯示也不讓使用者選，押金帳戶規則不讀（決議 9）。
-- cash 用於現金收取，沒有銀行欄位（決議 10）。P2 加其他值時改 CHECK。
-- holder_party_id 先不掛外鍵：control.parties 在 C 線（MIL-103）。MIL-123 併入後以 ADD CONSTRAINT 補上。
--
-- 鏡像帳的科目編碼用收款帳戶 ID（asset.bank.{id}，ADR-0015 決議 2）。帳戶有分錄引用後，
-- 持有人與遮罩識別不得修改（ADR-0050 決議 9），由觸發器擋下，要改就停用舊帳戶、新增一個。
-- 帳戶只能停用，不能刪除，也不能重新啟用。

-- holder_party_id 的外鍵：入帳確認用持有人判定押金規則，持有人指到不存在的 party 時判定結果不可靠（MIL-187）。
CREATE TABLE org.payment_accounts (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  -- 使用者看得懂的名稱，例如「王先生的台新帳戶」
  name            text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 60),
  holder_kind     text NOT NULL CHECK (holder_kind IN ('lessor', 'owner', 'manager', 'other')),
  -- 持有人是人（party）時帶 ID，other 沒有 party，改填姓名
  holder_party_id text CHECK (holder_party_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  holder_name     text NOT NULL CHECK (btrim(holder_name) <> '' AND char_length(holder_name) <= 60),
  account_kind    text NOT NULL CHECK (account_kind IN ('general', 'cash')),
  bank_code       text CHECK (bank_code ~ '^[0-9]{3}([0-9]{4})?$'),
  account_last4   text CHECK (account_last4 ~ '^[0-9]{4}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  deactivated_at  timestamptz,
  UNIQUE (org_id, id),
  CHECK ((holder_kind = 'other') = (holder_party_id IS NULL)),
  CHECK (
    (account_kind = 'cash' AND bank_code IS NULL AND account_last4 IS NULL)
    OR (account_kind = 'general' AND bank_code IS NOT NULL AND account_last4 IS NOT NULL)
  ),
  CONSTRAINT payment_accounts_holder_party_fk
    FOREIGN KEY (holder_party_id) REFERENCES control.parties (id)
);
ALTER TABLE org.payment_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.payment_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE org.cases ADD CONSTRAINT cases_org_id_default_deposit_account_id_fkey
  FOREIGN KEY (org_id, default_deposit_account_id) REFERENCES org.payment_accounts (org_id, id);

-- 複合外鍵（ADR-0012 陷阱 5）：預設帳戶只能是同一個組織的收款帳戶。收款帳戶只能停用不能刪除，所以不需要 ON DELETE。
ALTER TABLE org.cases ADD CONSTRAINT cases_org_id_default_rent_account_id_fkey
  FOREIGN KEY (org_id, default_rent_account_id) REFERENCES org.payment_accounts (org_id, id);

-- 每位持有人一個現金收取帳戶（ADR-0050 決議 9）。持有人以種類加 party（或姓名）識別，
-- 過渡期所有人共用同一個 party，所以不同種類各算各的。已停用的不佔名額。
CREATE UNIQUE INDEX payment_accounts_one_cash_per_holder
  ON org.payment_accounts (org_id, holder_kind, COALESCE(holder_party_id, 'name:' || holder_name))
  WHERE account_kind = 'cash' AND deactivated_at IS NULL;

CREATE INDEX payment_accounts_by_org ON org.payment_accounts (org_id, id DESC);

CREATE POLICY org_isolation ON org.payment_accounts
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

REVOKE ALL ON org.payment_accounts FROM PUBLIC;

REVOKE TRUNCATE ON org.payment_accounts FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.payment_accounts TO app_rw;

-- 觸發器 ---------------------------------------------------------------------------
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER），讀 ledger_entries 時受 RLS 限制，只看得到本組織的分錄。
CREATE FUNCTION org.payment_account_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION '收款帳戶的 ID 不得修改';
  END IF;
  -- 帳戶性質（銀行或現金）從建立起就不變
  IF NEW.account_kind <> OLD.account_kind THEN
    RAISE EXCEPTION '收款帳戶不得在銀行帳戶與現金收取之間切換，請停用並新增';
  END IF;
  -- 停用是單向的
  IF OLD.deactivated_at IS NOT NULL AND NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at THEN
    RAISE EXCEPTION '已停用的收款帳戶不得重新啟用或改停用時間，請新增帳戶';
  END IF;
  -- 有分錄引用後，持有人與遮罩識別不得修改
  IF (NEW.holder_kind, NEW.holder_party_id, NEW.holder_name, NEW.bank_code, NEW.account_last4)
       IS DISTINCT FROM (OLD.holder_kind, OLD.holder_party_id, OLD.holder_name, OLD.bank_code, OLD.account_last4)
     AND EXISTS (
       SELECT 1 FROM org.ledger_entries
        WHERE org_id = OLD.org_id AND account = 'asset.bank.' || OLD.id
     ) THEN
    RAISE EXCEPTION '收款帳戶已有分錄引用，持有人與遮罩識別不得修改，請停用並新增';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.payment_account_before_update() FROM PUBLIC;

CREATE TRIGGER payment_account_before_update
  BEFORE UPDATE ON org.payment_accounts
  FOR EACH ROW EXECUTE FUNCTION org.payment_account_before_update();

CREATE FUNCTION org.payment_account_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '收款帳戶只能停用，不得刪除或清空';
END
$$;
REVOKE ALL ON FUNCTION org.payment_account_forbid_delete() FROM PUBLIC;

-- app_rw 為了跨組織探測保留 DELETE 權限（RLS 讓別的組織的列刪不到），觸發器擋下自己組織的列與超級使用者
CREATE TRIGGER payment_account_no_delete
  BEFORE DELETE ON org.payment_accounts
  FOR EACH ROW EXECUTE FUNCTION org.payment_account_forbid_delete();

CREATE TRIGGER payment_account_no_truncate
  BEFORE TRUNCATE ON org.payment_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION org.payment_account_forbid_delete();

-- ============================================================================
-- 接上案件之一：押金台帳、應收期別、社宅旗標、匯款識別、預設收款帳戶（MIL-123，ADR-0015 決議 6、11、12，ADR-0050 決議 4、5、6、10）。
--
-- 案件範圍的表各有 org_isolation（主辦組織）與 member_read（案件成員，只開 SELECT）。成員可讀的關係登記在
-- src/lib/pg/rls-cases/ledger.ts 的 caseScopedReads，case-rls.test.ts 逐表、逐關係驗證政策與登記一致。
-- 成員政策用 org.case_relations_of_current_party()（INVOKER，有防遞迴）。
--
--   deposit_ledgers             lessor、lessee、co_lessee（承租人看自己的押金進度，MIL-140）
--   receivable_periods          lessor（承租人端不顯示應收期別與逾期，ADR-0050 與交接文件第 6 節第 5 題）
--   case_social_housing_changes lessor（屋主看得到旗標與修改原因）
--   case_remitter_ids           無（付款人戶名是個資，只有主辦組織讀得到）

-- org.deposit_ledgers：押金台帳
-- 只存約定金額與狀態。餘額不存，一律由 liability.deposit.{case} 即時加總（ADR-0015 決議 6）。
-- 合約全員完成時，與完成事件同一個交易建立（src/lib/case-ledger 的 openCaseLedger）。
-- status 由押金分錄的業務函式在同交易更新（MIL-125、MIL-128）：open 表示尚未結清，settled 表示餘額歸 0 後結清。
CREATE TABLE org.deposit_ledgers (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  case_id         text NOT NULL,
  -- 約定金額取合約欄位的押金，整數新台幣元。合約沒填押金時是 0
  expected_amount bigint NOT NULL CHECK (expected_amount >= 0 AND expected_amount <= 9007199254740991),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz,
  UNIQUE (org_id, id),
  -- 一個案件一份押金台帳。重送完成事件時靠它擋下重複建立
  UNIQUE (org_id, case_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id)
);
ALTER TABLE org.deposit_ledgers ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.deposit_ledgers FORCE ROW LEVEL SECURITY;

-- org.receivable_periods：應收期別
-- 一個月一期（ADR-0050 決議 5）。金額與日期寫入後不改，只有 state（active 轉 cancelled）與 overdue_at 能變。
-- 未入帳、部分入帳、已入帳由配置加總算出，不存（ADR-0015 決議 11）。配置表 receipt_allocations 屬 MIL-125。
-- 押金不進應收期別，所以 kind 固定 rent。
-- 應收期別加複合唯一鍵，配置才能用 (org_id, case_id, period_id) 指過來
-- ADD CONSTRAINT 不改既有列。id 本來就唯一，加上它不會失敗。
CREATE TABLE org.receivable_periods (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id       text NOT NULL REFERENCES control.orgs (id),
  case_id      text NOT NULL,
  -- 日曆月，格式 YYYY-MM
  period_key   text NOT NULL CHECK (period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  period_start date NOT NULL,
  period_end   date NOT NULL,
  due_date     date NOT NULL,
  amount       bigint NOT NULL CHECK (amount >= 0 AND amount <= 9007199254740991),
  kind         text NOT NULL DEFAULT 'rent' CHECK (kind = 'rent'),
  state        text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'cancelled')),
  -- 每日排程判定逾期的時間（MIL-130），用來避免重複通知。足額後仍保留，顯示以配置為準
  overdue_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 一案件一月一期。重送完成事件時靠它擋下重複建立
  UNIQUE (org_id, case_id, period_key),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK (period_start <= period_end),
  CHECK (due_date >= period_start),
  CONSTRAINT receivable_periods_org_case_id_key UNIQUE (org_id, case_id, id)
);
ALTER TABLE org.receivable_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.receivable_periods FORCE ROW LEVEL SECURITY;

CREATE INDEX receivable_periods_by_case ON org.receivable_periods (org_id, case_id, period_key);

-- 逾期排程找「未取消、已過到期日、還沒標逾期」的期別
CREATE INDEX receivable_periods_due ON org.receivable_periods (org_id, due_date) WHERE state = 'active' AND overdue_at IS NULL;

-- org.case_remitter_ids：匯款識別
-- 每個租賃案件 0 到多筆（ADR-0050 決議 6）。內容是付款人戶名或付款帳號末五碼，供對帳檔自動配對（MIL-129）。
-- 戶名存正規化後的文字（NFKC、前後空白去除、連續空白合成一個），比對時兩邊同樣正規化。
-- 不同案件可以登錄同一個識別：配對時命中多個案件就進待配對清單，所以這裡不做跨案件唯一。
CREATE TABLE org.case_remitter_ids (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES control.orgs (id),
  case_id    text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('payer_name', 'account_last5')),
  value      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, kind, value),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK (
    (kind = 'payer_name' AND btrim(value) <> '' AND char_length(value) <= 60)
    OR (kind = 'account_last5' AND value ~ '^[0-9]{5}$')
  )
);
ALTER TABLE org.case_remitter_ids ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_remitter_ids FORCE ROW LEVEL SECURITY;

CREATE INDEX case_remitter_ids_lookup ON org.case_remitter_ids (org_id, kind, value);

-- org.case_social_housing_changes：社宅旗標的修改紀錄
-- 只增不改。原因是使用者輸入的自由文字，可能含個資，所以放在這裡，稽核事件（寫入後刪不掉）只放 ID 與旗標值。
-- 建案件時標記的初始值不寫紀錄，初始值就在案件上。
CREATE TABLE org.case_social_housing_changes (
  id                  text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id              text NOT NULL REFERENCES control.orgs (id),
  case_id             text NOT NULL,
  from_value          boolean NOT NULL,
  to_value            boolean NOT NULL,
  reason              text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 500),
  changed_by_party_id text,
  changed_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK (from_value <> to_value)
);
ALTER TABLE org.case_social_housing_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_social_housing_changes FORCE ROW LEVEL SECURITY;

CREATE INDEX case_social_housing_changes_by_case ON org.case_social_housing_changes (org_id, case_id, id);

-- 觸發器
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER）。app_rw 為了跨組織探測保留 DELETE 權限（RLS 讓別的組織的列刪不到），
-- 觸發器擋下自己組織的列與超級使用者。
CREATE FUNCTION org.case_ledger_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：資料寫入後不得刪除或清空', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.case_ledger_forbid_delete() FROM PUBLIC;

-- 押金台帳：約定金額與所屬案件不改，只有 status 與 updated_at 能變。settled 不能回到 open（要重開請沖銷後再處理）
CREATE FUNCTION org.deposit_ledger_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.expected_amount, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.expected_amount, OLD.created_at) THEN
    RAISE EXCEPTION '押金台帳的約定金額與所屬案件寫入後不得修改';
  END IF;
  IF OLD.status = 'settled' AND NEW.status <> 'settled' THEN
    RAISE EXCEPTION '已結清的押金台帳不得重開';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.deposit_ledger_before_update() FROM PUBLIC;

CREATE TRIGGER deposit_ledger_before_update BEFORE UPDATE ON org.deposit_ledgers
  FOR EACH ROW EXECUTE FUNCTION org.deposit_ledger_before_update();

CREATE TRIGGER deposit_ledger_no_delete BEFORE DELETE ON org.deposit_ledgers
  FOR EACH ROW EXECUTE FUNCTION org.case_ledger_forbid_delete();

CREATE TRIGGER deposit_ledger_no_truncate BEFORE TRUNCATE ON org.deposit_ledgers
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_ledger_forbid_delete();

-- 應收期別：金額與日期不改，只有 state 與 overdue_at 能變。cancelled 不能回到 active
CREATE FUNCTION org.receivable_period_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.period_key, NEW.period_start, NEW.period_end, NEW.due_date, NEW.amount, NEW.kind, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.period_key, OLD.period_start, OLD.period_end, OLD.due_date, OLD.amount, OLD.kind, OLD.created_at) THEN
    RAISE EXCEPTION '應收期別的金額與日期寫入後不得修改，只有狀態與逾期時間能變';
  END IF;
  IF OLD.state = 'cancelled' AND NEW.state <> 'cancelled' THEN
    RAISE EXCEPTION '已取消的應收期別不得恢復';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receivable_period_before_update() FROM PUBLIC;

CREATE TRIGGER receivable_period_before_update BEFORE UPDATE ON org.receivable_periods
  FOR EACH ROW EXECUTE FUNCTION org.receivable_period_before_update();

CREATE TRIGGER receivable_period_no_delete BEFORE DELETE ON org.receivable_periods
  FOR EACH ROW EXECUTE FUNCTION org.case_ledger_forbid_delete();

CREATE TRIGGER receivable_period_no_truncate BEFORE TRUNCATE ON org.receivable_periods
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_ledger_forbid_delete();

-- 社宅旗標修改紀錄：只增不改
CREATE FUNCTION org.case_social_housing_change_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '社宅旗標的修改紀錄只增不改';
END
$$;
REVOKE ALL ON FUNCTION org.case_social_housing_change_forbid_change() FROM PUBLIC;

CREATE TRIGGER case_social_housing_change_immutable BEFORE UPDATE OR DELETE ON org.case_social_housing_changes
  FOR EACH ROW EXECUTE FUNCTION org.case_social_housing_change_forbid_change();

CREATE TRIGGER case_social_housing_change_no_truncate BEFORE TRUNCATE ON org.case_social_housing_changes
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_social_housing_change_forbid_change();

-- 權限
REVOKE ALL ON org.deposit_ledgers, org.receivable_periods, org.case_remitter_ids, org.case_social_housing_changes FROM PUBLIC;

-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予
REVOKE TRUNCATE ON org.deposit_ledgers, org.receivable_periods, org.case_remitter_ids FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.deposit_ledgers, org.receivable_periods, org.case_remitter_ids TO app_rw;

-- 修改紀錄只增不改：連 UPDATE、DELETE 與 TRUNCATE 權限都不給
REVOKE UPDATE, DELETE, TRUNCATE ON org.case_social_housing_changes FROM app_rw;

GRANT SELECT, INSERT ON org.case_social_housing_changes TO app_rw;

CREATE POLICY org_isolation ON org.deposit_ledgers
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.deposit_ledgers FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

CREATE POLICY org_isolation ON org.receivable_periods
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.receivable_periods FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);

CREATE POLICY org_isolation ON org.case_remitter_ids
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY org_isolation ON org.case_social_housing_changes
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.case_social_housing_changes FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);

-- 案件成員的讀取政策
-- 與動作表的 ledger.read 一致：出租人（代管案件是屋主）、承租人、共同承租人。
-- 政策只開 SELECT。寫入一律經 ledger 模組的 org_isolation_insert，成員不能寫。
-- 兩張表各自加政策，不經 view：政策直接掛在表上，security_invoker 的 view 才會繼承它。
CREATE POLICY member_read ON org.ledger_journals FOR SELECT TO app_rw
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

CREATE POLICY member_read ON org.ledger_entries FOR SELECT TO app_rw
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'lessee', 'co_lessee']);

-- 押金餘額 view
-- 餘額一律由 liability.deposit.{case} 即時加總（ADR-0015 決議 6）。view 設 security_invoker = true（決議 12）：
-- 以呼叫者的身分讀 ledger_entries，所以主辦組織與案件成員各自只看得到自己能讀的列。
-- 不設的話 view 以擁有者的身分讀表，FORCE RLS 下擁有者雖受限，但成員政策會失效，行為難以預期。
CREATE VIEW org.deposit_balances WITH (security_invoker = true) AS
SELECT org_id,
       case_id,
       sum(credit - debit)::bigint AS balance
  FROM org.ledger_entries
 WHERE account = 'liability.deposit.' || case_id
 GROUP BY org_id, case_id;

-- org 的預設權限給 app_rw 四種 DML，建 view 時只授予 SELECT 沒有撤除另外三種（MIL-89）。
-- 這個 view 含 GROUP BY，DML 本來就會被拒絕。但 view 只該有 SELECT，之後有人改成可更新時不能因此多出寫入路徑。
REVOKE INSERT, UPDATE, DELETE ON org.deposit_balances FROM app_rw;

REVOKE ALL ON org.deposit_balances FROM PUBLIC;

GRANT SELECT ON org.deposit_balances TO app_rw;

-- ============================================================================
-- 入帳確認、配置與持有人確認紀錄（MIL-125，ADR-0014 決議 2、4、7、13、15，ADR-0015 決議 2、11，ADR-0050 決議 3）。
--
-- 三張表都是資料，不是函式：沒有 SECURITY DEFINER，也沒有新的 registry 函式。
-- 案件成員的讀取登記在 src/lib/pg/rls-cases/receipts.ts，三張表都只開給 lessor（代管案件是屋主）。
-- 承租人端不顯示入帳確認的登錄者、證明檔與持有人確認紀錄。
--
--   receipt_confirmations         入帳確認，只增不改。分錄由 ledger 模組的 confirmReceipt() 在同一個交易寫入
--   receipt_allocations           入帳或預收抵充配置到應收期別。只有 active 能由 true 改 false（沖銷、改配置）
--   deposit_holder_acknowledgments 持有人確認紀錄，只增不改

-- org.receipt_confirmations：入帳確認
-- 登錄後狀態直接是 confirmed，沒有審核狀態（ADR-0014 決議 2），所以不存 status。
-- 被沖銷與否由 ledger_journals.reverses_journal_id 推導（MIL-126）。
CREATE TABLE org.receipt_confirmations (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  -- 識別字不用 deposit 表示入帳（ADR-0014 決議 5）
  purpose               text NOT NULL CHECK (purpose IN ('security_deposit', 'rent')),
  amount                bigint NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
  -- 銀行日。報表月份看分錄的 posted_at
  value_date            date NOT NULL,
  payment_account_id    text NOT NULL,
  -- Phase 1 兩種來源。P2 加 bank_push、escrow_push 時改 CHECK
  source                text NOT NULL CHECK (source IN ('manual', 'statement_file')),
  -- 去重鍵（ADR-0014 決議 7）。manual 是表單產生的冪等鍵，只防連點
  external_id           text NOT NULL CHECK (btrim(external_id) <> '' AND char_length(external_id) <= 200),
  -- 這筆入帳寫的分錄。一筆入帳確認一筆分錄
  journal_id            text NOT NULL,
  -- 登錄者。對帳檔與推送沒有人登錄時是 null
  recorded_by_party_id  text REFERENCES control.parties (id),
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  -- 證明檔（選填）。檔案本體在 FileStore，key 一律含 org_id
  evidence_key          text,
  evidence_sha256       text CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_name         text CHECK (evidence_name IS NULL OR (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200)),
  evidence_content_type text,
  -- 同一份證明檔再用時，指向最早用它的入帳確認。只警告與記錄，不阻擋（ADR-0014 決議 7）
  evidence_reuse_of     text,
  UNIQUE (org_id, id),
  UNIQUE (org_id, source, external_id),
  UNIQUE (org_id, journal_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, payment_account_id) REFERENCES org.payment_accounts (org_id, id),
  FOREIGN KEY (org_id, case_id, journal_id) REFERENCES org.ledger_journals (org_id, case_id, id),
  FOREIGN KEY (org_id, evidence_reuse_of) REFERENCES org.receipt_confirmations (org_id, id),
  CHECK ((evidence_key IS NULL) = (evidence_sha256 IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_name IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_content_type IS NULL)),
  CHECK (evidence_key IS NULL OR starts_with(evidence_key, 'org/' || org_id || '/ledger/receipt-evidence/')),
  CHECK (evidence_reuse_of IS NULL OR evidence_sha256 IS NOT NULL)
);
ALTER TABLE org.receipt_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.receipt_confirmations FORCE ROW LEVEL SECURITY;

CREATE INDEX receipt_confirmations_by_case ON org.receipt_confirmations (org_id, case_id, id);

CREATE INDEX receipt_confirmations_by_evidence ON org.receipt_confirmations (org_id, evidence_sha256) WHERE evidence_sha256 IS NOT NULL;

-- org.receipt_allocations：配置
-- 一筆入帳（或預收抵充）配到一個應收期別的金額。期別的未入帳、部分入帳、已入帳由有效配置加總算出（ADR-0015 決議 11）。
-- 押金不進應收期別，所以只有租金的配置。source_id：receipt 是入帳確認 ID，prepaid 是預收抵充事件 ID（MIL-127）。
CREATE TABLE org.receipt_allocations (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  period_id      text NOT NULL,
  source         text NOT NULL CHECK (source IN ('receipt', 'prepaid')),
  source_id      text NOT NULL CHECK (btrim(source_id) <> ''),
  amount         bigint NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
  -- false 表示已被沖銷或改配置而失效。失效的配置不計入期別狀態
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  invalidated_at timestamptz,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  -- 期別必須是同組織、同案件的期別
  FOREIGN KEY (org_id, case_id, period_id) REFERENCES org.receivable_periods (org_id, case_id, id),
  CHECK (active = (invalidated_at IS NULL))
);
ALTER TABLE org.receipt_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.receipt_allocations FORCE ROW LEVEL SECURITY;

CREATE INDEX receipt_allocations_by_period ON org.receipt_allocations (org_id, case_id, period_id) WHERE active;

CREATE INDEX receipt_allocations_by_source ON org.receipt_allocations (org_id, source, source_id);

-- org.deposit_holder_acknowledgments：持有人確認紀錄
-- 使用者看過押金帳戶規則的警告後仍要登錄的紀錄（ADR-0014 決議 13）。與入帳確認同交易寫入。
-- rule_id 與 rule_version 在規則表沒有命中（視為 warn）時是 null。
CREATE TABLE org.deposit_holder_acknowledgments (
  id                       text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                   text NOT NULL REFERENCES control.orgs (id),
  case_id                  text NOT NULL,
  receipt_confirmation_id  text NOT NULL,
  payment_account_id       text NOT NULL,
  rule_id                  text,
  rule_version             integer,
  -- 只有需要確認的動作會留紀錄。allow 不留，block 不寫入帳
  action                   text NOT NULL CHECK (action IN ('warn', 'warn_fix_mandate')),
  message_key              text NOT NULL CHECK (btrim(message_key) <> ''),
  acknowledged_by_party_id text REFERENCES control.parties (id),
  acknowledged_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, receipt_confirmation_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, receipt_confirmation_id) REFERENCES org.receipt_confirmations (org_id, id),
  FOREIGN KEY (org_id, payment_account_id) REFERENCES org.payment_accounts (org_id, id),
  FOREIGN KEY (rule_id, rule_version) REFERENCES control.deposit_holder_rules (rule_id, version),
  CHECK ((rule_id IS NULL) = (rule_version IS NULL))
);
ALTER TABLE org.deposit_holder_acknowledgments ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.deposit_holder_acknowledgments FORCE ROW LEVEL SECURITY;

CREATE INDEX deposit_holder_acknowledgments_by_rule ON org.deposit_holder_acknowledgments (org_id, rule_id, rule_version);

-- 觸發器
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER）。
CREATE FUNCTION org.receipt_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：入帳確認與持有人確認紀錄只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_forbid_change() FROM PUBLIC;

CREATE TRIGGER receipt_confirmations_immutable BEFORE UPDATE OR DELETE ON org.receipt_confirmations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_forbid_change();

CREATE TRIGGER receipt_confirmations_no_truncate BEFORE TRUNCATE ON org.receipt_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION org.receipt_forbid_change();

CREATE TRIGGER deposit_holder_acknowledgments_immutable BEFORE UPDATE OR DELETE ON org.deposit_holder_acknowledgments
  FOR EACH ROW EXECUTE FUNCTION org.receipt_forbid_change();

CREATE TRIGGER deposit_holder_acknowledgments_no_truncate BEFORE TRUNCATE ON org.deposit_holder_acknowledgments
  FOR EACH STATEMENT EXECUTE FUNCTION org.receipt_forbid_change();

-- 配置：金額、期別與來源不改，只有 active 能由 true 改 false，而且必須同時填 invalidated_at。失效不能回復
CREATE FUNCTION org.receipt_allocation_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.period_id, NEW.source, NEW.source_id, NEW.amount, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.period_id, OLD.source, OLD.source_id, OLD.amount, OLD.created_at) THEN
    RAISE EXCEPTION '配置的金額、期別與來源寫入後不得修改，只能標記失效';
  END IF;
  IF OLD.active = false THEN
    RAISE EXCEPTION '已失效的配置不得回復';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_allocation_before_update() FROM PUBLIC;

CREATE FUNCTION org.receipt_allocation_forbid_delete() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '配置寫入後不得刪除，只能標記失效';
END
$$;
REVOKE ALL ON FUNCTION org.receipt_allocation_forbid_delete() FROM PUBLIC;

CREATE TRIGGER receipt_allocation_before_update BEFORE UPDATE ON org.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_allocation_before_update();

CREATE TRIGGER receipt_allocation_no_delete BEFORE DELETE ON org.receipt_allocations
  FOR EACH ROW EXECUTE FUNCTION org.receipt_allocation_forbid_delete();

CREATE TRIGGER receipt_allocation_no_truncate BEFORE TRUNCATE ON org.receipt_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION org.receipt_allocation_forbid_delete();

-- 權限
REVOKE ALL ON org.receipt_confirmations, org.receipt_allocations, org.deposit_holder_acknowledgments FROM PUBLIC;

-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予
REVOKE UPDATE, DELETE, TRUNCATE ON org.receipt_confirmations, org.deposit_holder_acknowledgments FROM app_rw;

GRANT SELECT, INSERT ON org.receipt_confirmations, org.deposit_holder_acknowledgments TO app_rw;

-- 配置保留 DELETE 權限：別的組織的列 RLS 讓它刪不到，自己組織的列由觸發器擋下
REVOKE TRUNCATE ON org.receipt_allocations FROM app_rw;

GRANT SELECT, INSERT, UPDATE, DELETE ON org.receipt_allocations TO app_rw;

CREATE POLICY org_isolation ON org.receipt_confirmations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.receipt_confirmations FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);

CREATE POLICY org_isolation ON org.receipt_allocations
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.receipt_allocations FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);

CREATE POLICY org_isolation ON org.deposit_holder_acknowledgments
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.deposit_holder_acknowledgments FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor']);
