-- 入帳日與押金金額填錯時擋下（#1721 拆出的第一張）
--
-- 應用程式的檢查在 src/lib/ledger/receipt-guards.ts，這裡是資料庫自己的防線，兩邊用同一個函式算下限。
-- 只擋之後新增的入帳確認，不改既有的帳。既有資料先數一遍再加規則，不符的筆數在部署紀錄印出來。
-- 既有的列只動一件事：簽署人與簽署事件的 Email 改成比對用的寫法，原本的寫法另存（第 1 節）。
-- 另外替更新之前逐人簽完的模擬簽署補上「已簽」事件，只新增、不改既有的列（第 1 節最後）。
--
-- 編號從 0622 起：同一張票拆成三張 PR 各自進 dev，避開彼此的檔名。三個檔互不依賴，先後都能執行。

-- ============================================================================
-- 1. 簽署人的 Email：存進資料庫的就是比對用的寫法

-- 事件（control.inbox_messages.event_email）是不是這位簽署人（org.signers.email）的，程式與資料庫都直接比相等。
-- 所以去前後空白、轉小寫只在這裡做一次，寫入時就做，不分是哪個版本的程式寫的（migration 先跑，舊版程式還在服務）。
-- 去掉的空白字元和程式的 normalizeEmail（src/lib/signing-module/progress.ts）相同，由 src/lib/pg/receipt-limits-schema.test.ts 對照。
-- 寫法有變時，原本的寫法留在 <欄位>_original，沒有變時是 NULL。
ALTER TABLE control.inbox_messages ADD COLUMN event_email_original text;
ALTER TABLE org.signers ADD COLUMN email_original text;

-- 參數是 Email 的欄位名稱。
CREATE FUNCTION control.normalize_signing_email() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_original text := to_jsonb(NEW) ->> TG_ARGV[0];
  v_email    text := lower(btrim(v_original, E'\t\n\u000B\f\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'));
BEGIN
  IF v_email <> v_original THEN
    NEW := jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], v_email, TG_ARGV[0] || '_original', v_original));
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION control.normalize_signing_email() FROM PUBLIC;

CREATE TRIGGER inbox_messages_normalize_email BEFORE INSERT OR UPDATE OF event_email ON control.inbox_messages
  FOR EACH ROW EXECUTE FUNCTION control.normalize_signing_email('event_email');
CREATE TRIGGER signers_normalize_email BEFORE INSERT OR UPDATE OF email ON org.signers
  FOR EACH ROW EXECUTE FUNCTION control.normalize_signing_email('email');

-- 既有的列經同一個觸發器改寫。org.signers 是 FORCE RLS，逐一換組織脈絡，做完換回空的（做法同 0533）。
UPDATE control.inbox_messages SET event_email = event_email;
DO $$
DECLARE
  v_org record;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    UPDATE org.signers SET email = email WHERE org_id = v_org.id;

    -- 模擬簽署在 #1793 之前不留「已簽」事件，只有簽署人的時間。那個時間是他自己簽的，就補一則，否則逐人簽完的舊合約會變成缺簽約日。
    -- 舊程式收到「全部完成」時，把完成時間（任務的 updated_at）填給還沒簽的人，所以：
    --   任務還沒結束，或時間早於完成時間：只可能來自他自己的「已簽」，補。
    --   等於完成時間：分不出是不是代填的，不補，照樣算缺簽約日。
    --   事件從 webhook 進來過的：那一則已經在，不補。它沒有帶時間時，欄位填的是處理的時間，不是依據。
    -- 編號沿用簽署人的編號，last_error（處理的附註）寫明是升級時補的，received_at 是升級的時間。
    INSERT INTO control.inbox_messages (id, provider, body_sha256, provider_task_ref, event_type, event_email, occurred_at, status, last_error, updated_at, processed_at)
    SELECT g.id, t.provider, encode(sha256(convert_to('migration-0622:' || g.id, 'UTF8')), 'hex'), t.provider_task_ref, 'signed', g.email, g.signed_at, 'done',
           '升級時由既有的簽署時間補記，不是當時收到的事件（migration 0622）', now(), now()
      FROM org.signers g
      JOIN org.sign_tasks t ON t.org_id = g.org_id AND t.id = g.sign_task_id
     WHERE g.org_id = v_org.id AND t.provider = 'mock' AND g.status = 'signed' AND (t.status = 'in_progress' OR g.signed_at < t.updated_at)
       AND NOT EXISTS (SELECT 1 FROM control.inbox_messages i
                        WHERE i.provider = t.provider AND i.provider_task_ref = t.provider_task_ref AND i.event_type = 'signed' AND i.event_email = g.email);
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;

-- ============================================================================
-- 2. 入帳日最早能是哪一天

-- 這位簽署人自己的簽署時間，沒有可以採用的就回 NULL。入帳、盤點、文件頁的簽約日，以及晚到的「已簽」事件能不能改寫
-- （src/lib/signing-module/sign-task-store.ts 的 recordSignedAt）都用這一個判斷，不分服務商。
-- 值是 org.signers.signed_at，寫入時由 signers_time_guard 檢查過時間，而且必須有同一個 Email、同一個時間的「已簽」事件
-- （control.inbox_messages）。對不到的不算：#1793 之前的程式會在這一欄填完成或處理的時間。
-- 以呼叫者的身分執行，讀到的列受 RLS 限制。
CREATE FUNCTION org.signer_own_signed_at(p_signer_id text) RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.signed_at
    FROM org.signers g
    JOIN org.sign_tasks t ON t.org_id = g.org_id AND t.id = g.sign_task_id
   WHERE g.org_id = current_setting('app.org_id', true) AND g.id = p_signer_id
     AND EXISTS (SELECT 1 FROM control.inbox_messages i
                  WHERE i.provider = t.provider AND i.provider_task_ref = t.provider_task_ref
                    AND i.event_type = 'signed' AND i.occurred_at = g.signed_at AND i.event_email = g.email)
$$;
REVOKE ALL ON FUNCTION org.signer_own_signed_at(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.signer_own_signed_at(text) TO app_rw;
-- 找某一個簽署任務的「已簽」事件用
CREATE INDEX inbox_messages_signed ON control.inbox_messages (provider, provider_task_ref) WHERE event_type = 'signed';

-- 這份合約的簽約日。入帳與文件頁（src/lib/contract-doc）都從這裡讀。
--   線上簽署是出租人與承租人兩方都簽完的那一天（台北日期），執業人員不算，兼任當事人的執業人員算那一方（和包租契約書印的簽約日同一個規則，#1315）。
--   只採當事人自己的簽署時間（org.signer_own_signed_at），不拿「全部完成」的時間頂替，任一方拿不到就是 NULL。
--   紙本是業者在紙本簽署登記填的簽署日，不是對方按確認的那一天。
--   合約與簽署任務都已完成才有。
-- 以呼叫者的身分執行，讀到的列受 RLS 限制。
CREATE FUNCTION org.contract_signed_on(p_contract_id text) RETURNS date
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE t.provider
           WHEN 'paper' THEN (SELECT ps.signed_on FROM org.paper_signings ps WHERE ps.org_id = t.org_id AND ps.sign_task_id = t.id)
           ELSE (
             SELECT CASE WHEN bool_or(s.a) AND bool_or(s.b) AND bool_and(s.own_signed_at IS NOT NULL)
                         THEN (max(s.own_signed_at) AT TIME ZONE 'Asia/Taipei')::date END
               FROM (SELECT org.signer_own_signed_at(g.id) AS own_signed_at,
                            g.role = 'party_a' OR coalesce(g.concurrent_roles, '[]'::jsonb) ? 'party_a' AS a,
                            g.role = 'party_b' OR coalesce(g.concurrent_roles, '[]'::jsonb) ? 'party_b' AS b
                       FROM org.signers g WHERE g.org_id = t.org_id AND g.sign_task_id = t.id) s
              WHERE s.a OR s.b)
         END
    FROM org.contracts c
    JOIN org.sign_tasks t ON t.org_id = c.org_id AND t.subject_type = 'contract' AND t.subject_id = c.id
   WHERE c.org_id = current_setting('app.org_id', true) AND c.id = p_contract_id AND c.status = 'completed' AND t.status = 'completed'
$$;
REVOKE ALL ON FUNCTION org.contract_signed_on(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.contract_signed_on(text) TO app_rw;

-- 每件案件回一列：
--   signed_on   案件目前的合約的簽約日（org.contract_signed_on）。沒有時是 NULL。
--   term_start  租約開始日。取案件的租期，沒有時取最早的應收期別起日（和取消應收期別的 leaseTermBounds 同一個來源）。
--   earliest    從哪一天起照收（含）。簽約日與租約開始日兩者較早的那一天。缺租約開始日時是簽約日：簽約日當天或之後的，
--               不論租約何時開始都在界線內。缺簽約日時是 NULL，沒有一天能照收。
--   before_problem  不是從 earliest 起的入帳日是什麼問題：
--     signing_date_missing     沒有簽約日的紀錄，無法判斷
--     term_start_missing       早於簽約日，而租約開始日不知道是哪一天：可能是先起租、後簽約的舊約，分不清
--     value_date_before_lease  確定早於簽約日與租約開始日
--
-- 應用程式、盤點與資料庫的規則都這樣用：入帳日 >= earliest 沒有問題，否則就是 before_problem。讀不到案件（零列）時當成缺簽約日，不放行。
-- 入帳日是銀行上的日期，不是系統的時間，所以不當參數傳進來：app_rw 能執行的函式收日期時一律要檢查是不是今天（#856）。
--
-- 為什麼取較早的：
--   新租約先簽約、後起租，較早的是簽約日，所以簽約到起租之間收的押金記得進去。
--   租約先開始、之後才在這裡簽的（補登的舊約、到期後補簽的續約），較早的是原租約開始日，那段期間收的租金記得進去。
--   不用寬鬆的天數，兩個日期都來自這件案件自己的紀錄。
--
-- 以呼叫者的身分執行，讀到的列受 RLS 限制。
CREATE FUNCTION org.case_receipt_floor(p_case_id text) RETURNS TABLE (signed_on date, term_start date, earliest date, before_problem text)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  -- least() 會略過 NULL：只缺租約開始日時得到簽約日，是要的結果；缺簽約日時另外擋掉
  SELECT f.signed_on, f.term_start,
         CASE WHEN f.signed_on IS NOT NULL THEN least(f.signed_on, f.term_start) END,
         CASE WHEN f.signed_on IS NULL THEN 'signing_date_missing' WHEN f.term_start IS NULL THEN 'term_start_missing' ELSE 'value_date_before_lease' END
    FROM (
      SELECT org.contract_signed_on(org.case_contract_id(k.org_id, k.id)) AS signed_on,
             coalesce(k.term_start, (SELECT min(p.period_start) FROM org.receivable_periods p WHERE p.org_id = k.org_id AND p.case_id = k.id)) AS term_start
        FROM org.cases k
       WHERE k.org_id = current_setting('app.org_id', true) AND k.id = p_case_id
    ) f
$$;
REVOKE ALL ON FUNCTION org.case_receipt_floor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_receipt_floor(text) TO app_rw;

-- ============================================================================
-- 3. 入帳確認和分錄是不是同一筆

-- 一筆入帳寫兩個地方：入帳確認（org.receipt_confirmations）與 receipt_confirmed 分錄。這個函式回答兩邊對不對得起來：
-- 分錄是入帳的分錄、有它的入帳確認、銀行日（effective_date）等於入帳日（value_date）、借方全部是那個收款帳戶而且合計等於金額、
-- 貸方只有用途對應的科目（押金記押金；租金記租金收入，超額的部分記預收租金）。貸方合計由借貸平衡的規則保證（0060）。
-- 少了哪一邊都是 false。提交時的規則與盤點用同一個函式。
CREATE FUNCTION org.receipt_journal_matches(p_journal_id text) RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM org.receipt_confirmations r
      JOIN org.ledger_journals j ON j.org_id = r.org_id AND j.id = r.journal_id
     WHERE r.org_id = current_setting('app.org_id', true) AND r.journal_id = p_journal_id
       AND j.business_event_type = 'receipt_confirmed' AND j.effective_date = r.value_date
       AND (SELECT sum(e.debit) = r.amount
                   AND bool_and(e.account = ANY (CASE WHEN e.debit > 0 THEN ARRAY['asset.bank.' || r.payment_account_id]
                                                      WHEN r.purpose = 'security_deposit' THEN ARRAY['liability.deposit.' || r.case_id]
                                                      ELSE ARRAY['income.rent.' || r.case_id, 'liability.prepaid_rent.' || r.case_id] END))
              FROM org.ledger_entries e WHERE e.org_id = r.org_id AND e.journal_id = r.journal_id)
  )
$$;
REVOKE ALL ON FUNCTION org.receipt_journal_matches(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.receipt_journal_matches(text) TO app_rw;

-- ============================================================================
-- 4. 既有資料的盤點：只讀，不改寫

-- 只數呼叫者讀得到的列（目前組織）。verdict 標明這個數字是什麼：
--   mismatch  確定不符規則
--   unknown   資料不夠，分不清符不符
-- 沖銷過的入帳也算在內：入帳確認只增不改，沖銷不會改它的入帳日。
-- 前面幾類看既有的帳；case_signing_date_missing 看案件：已開帳（有押金台帳）但缺簽約日，之後登錄入帳會被擋，一筆入帳都還沒有的也算。
CREATE FUNCTION org.receipt_limit_violations() RETURNS TABLE (category text, verdict text, n bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH receipts AS (
    SELECT r.value_date, (r.recorded_at AT TIME ZONE 'Asia/Taipei')::date AS recorded_on,
           CASE WHEN r.value_date >= f.earliest THEN NULL ELSE coalesce(f.before_problem, 'signing_date_missing') END AS problem
      FROM org.receipt_confirmations r
      LEFT JOIN LATERAL org.case_receipt_floor(r.case_id) f ON true
     WHERE r.org_id = current_setting('app.org_id', true)
  )
  SELECT 'value_date_after_recorded_day'::text, 'mismatch'::text, count(*) FROM receipts WHERE value_date > recorded_on
  UNION ALL
  SELECT 'value_date_before_lease', 'mismatch', count(*) FROM receipts WHERE problem = 'value_date_before_lease'
  UNION ALL
  SELECT 'journal_mismatch', 'mismatch', count(*)
    FROM org.ledger_journals j
   WHERE j.org_id = current_setting('app.org_id', true)
     AND (j.business_event_type = 'receipt_confirmed' OR EXISTS (SELECT 1 FROM org.receipt_confirmations r WHERE r.org_id = j.org_id AND r.journal_id = j.id))
     AND NOT org.receipt_journal_matches(j.id)
  UNION ALL
  SELECT 'signing_date_missing', 'unknown', count(*) FROM receipts WHERE problem = 'signing_date_missing'
  UNION ALL
  SELECT 'term_start_missing', 'unknown', count(*) FROM receipts WHERE problem = 'term_start_missing'
  UNION ALL
  -- 直接加總明細（numeric），不讀 org.deposit_balances：它把合計轉成 bigint，合計超過上限時整個盤點會中止
  SELECT 'deposit_over_expected', 'mismatch', count(*)
    FROM org.deposit_ledgers d
   WHERE d.org_id = current_setting('app.org_id', true)
     AND d.expected_amount < (SELECT sum(e.credit - e.debit) FROM org.ledger_entries e
                               WHERE e.org_id = d.org_id AND e.case_id = d.case_id AND e.account = 'liability.deposit.' || d.case_id)
  UNION ALL
  SELECT 'case_signing_date_missing', 'unknown', count(*)
    FROM org.deposit_ledgers d
   WHERE d.org_id = current_setting('app.org_id', true)
     AND (SELECT f.signed_on FROM org.case_receipt_floor(d.case_id) f) IS NULL
$$;
REVOKE ALL ON FUNCTION org.receipt_limit_violations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.receipt_limit_violations() TO app_rw;

-- 部署時印出全部組織的合計。執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0533）。
-- 分錄與明細只給 app_rw 讀，暫時各加一條讀取政策，做完拿掉。部署紀錄是公開的，只印類別與筆數。
CREATE POLICY inventory_read ON org.ledger_journals FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));
CREATE POLICY inventory_read ON org.ledger_entries FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));

DO $$
DECLARE
  v_org   record;
  v_row   record;
  v_total jsonb := '{}'::jsonb;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    FOR v_row IN SELECT category, n FROM org.receipt_limit_violations() LOOP
      v_total := v_total || jsonb_build_object(v_row.category, coalesce((v_total ->> v_row.category)::bigint, 0) + v_row.n);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  FOR v_row IN
    SELECT k.verdict, k.label, coalesce((v_total ->> k.category)::bigint, 0) AS n
      FROM (VALUES
        (1, '不符', 'value_date_after_recorded_day', '入帳日晚於登錄當天的入帳'),
        (2, '不符', 'value_date_before_lease', '入帳日早於簽約日與租約開始日的入帳'),
        (3, '不符', 'deposit_over_expected', '押金餘額超過約定金額的案件'),
        (4, '不符', 'journal_mismatch', '入帳確認和分錄對不起來的入帳'),
        (5, '分不清', 'signing_date_missing', '案件沒有簽約日的紀錄，無法判斷入帳日的入帳'),
        (6, '分不清', 'term_start_missing', '入帳日早於簽約日、案件沒有租約開始日的紀錄，無法判斷的入帳'),
        (7, '分不清', 'case_signing_date_missing', '已開帳但沒有簽約日的紀錄、之後不能登錄入帳的案件（含還沒有入帳的）')
      ) AS k (ord, verdict, category, label)
     ORDER BY k.ord
  LOOP
    RAISE NOTICE '入帳既有資料盤點（%）：% % 筆（只列出，不改寫）', v_row.verdict, v_row.label, v_row.n;
  END LOOP;
END
$$;

DROP POLICY inventory_read ON org.ledger_journals;
DROP POLICY inventory_read ON org.ledger_entries;

-- ============================================================================
-- 5. 提交時驗整筆入帳

-- 入帳確認、分錄與明細分三次寫進資料庫。分錄表頭最先（入帳確認與明細都有外鍵指向它），另外兩個的先後由寫入的程式決定。所以規則在交易提交時才驗（延遲的約束觸發器，做法同分錄的借貸平衡），
-- 看到的是整筆寫完的樣子。正式程式不得改約束的檢查時機（src/lib/pg/set-constraints.guard.test.ts 把關）。
--
-- 規則：
--   入帳確認和入帳的分錄（receipt_confirmed）必須是同一筆（org.receipt_journal_matches），缺一邊就拒絕，所以兩張表都掛。
--     不是入帳的分錄不驗：續約轉入、扣抵、返還、沖銷。
--   入帳日不得晚於今天，而且必須在 org.case_receipt_floor 的 earliest 當天或之後。「今天」用 control.clock_now() 的台北日期：
--     網站的身分永遠是資料庫時間，只有示範資料的種子能撥時鐘（0001）。
--   登錄押金後，押金餘額不得超過約定金額。續約轉入本身不受限制，但算進餘額。
--     先鎖押金台帳再讀餘額，同一件案件的兩筆押金依序判斷；confirmReceipt 已經持有同一把鎖，不會多等。
--     等到鎖之後要讀得到前一筆，交易必須是 READ COMMITTED（withTx 的預設；READ UNCOMMITTED 在 PostgreSQL 是同一回事）。
--     更高的隔離等級整個交易只看一份快照，讀不到前一筆，所以直接拒絕。
-- 函式以呼叫者的身分執行（不是 SECURITY DEFINER）。讀表受 RLS 限制，所以先比對組織脈絡（理由同 org.ledger_check_journal）。
CREATE FUNCTION org.receipt_check_limits() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_journal_id text;
  v_problem    text;
  v_expected   bigint;
  v_balance    numeric;
BEGIN
  IF nullif(current_setting('app.org_id', true), '') IS DISTINCT FROM NEW.org_id THEN
    RAISE EXCEPTION '入帳提交時組織脈絡已改變，不得在提交前切換組織脈絡';
  END IF;
  IF TG_TABLE_NAME = 'ledger_journals' THEN
    v_journal_id := NEW.id;
  ELSE
    v_journal_id := NEW.journal_id;
  END IF;
  IF NOT org.receipt_journal_matches(v_journal_id) THEN
    RAISE EXCEPTION '入帳確認和分錄必須是同一筆：用途、金額、收款帳戶、科目與日期一致，缺一邊就不得登錄'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_journal_matches';
  END IF;
  -- 其餘的規則由入帳確認那一列驗一次
  IF TG_TABLE_NAME = 'ledger_journals' THEN
    RETURN NULL;
  END IF;

  IF NEW.value_date > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '入帳日不得晚於今天' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_value_date_not_future';
  END IF;
  SELECT CASE WHEN NEW.value_date >= f.earliest THEN 'none' ELSE f.before_problem END INTO v_problem FROM org.case_receipt_floor(NEW.case_id) f;
  v_problem := coalesce(v_problem, 'signing_date_missing');
  IF v_problem = 'signing_date_missing' THEN
    RAISE EXCEPTION '案件沒有簽約日的紀錄，不得登錄入帳' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_signing_date_known';
  ELSIF v_problem = 'term_start_missing' THEN
    RAISE EXCEPTION '入帳日早於簽約日，案件又沒有租約開始日的紀錄，不得登錄入帳' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_term_start_known';
  ELSIF v_problem = 'value_date_before_lease' THEN
    RAISE EXCEPTION '入帳日不得早於簽約日或原租約開始日' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_value_date_not_before_lease';
  END IF;

  IF NEW.purpose = 'security_deposit' THEN
    IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
      RAISE EXCEPTION '登錄押金的交易必須是 READ COMMITTED，目前是 %，讀不到最新的押金餘額', current_setting('transaction_isolation')
        USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_deposit_reads_latest';
    END IF;
    SELECT d.expected_amount INTO v_expected FROM org.deposit_ledgers d WHERE d.org_id = NEW.org_id AND d.case_id = NEW.case_id FOR NO KEY UPDATE;
    -- numeric：合計可能超過 bigint，理由同盤點
    SELECT coalesce(sum(e.credit - e.debit), 0) INTO v_balance FROM org.ledger_entries e
     WHERE e.org_id = NEW.org_id AND e.case_id = NEW.case_id AND e.account = 'liability.deposit.' || NEW.case_id;
    IF v_balance > coalesce(v_expected, 0) THEN
      RAISE EXCEPTION '押金不得超過約定金額' USING ERRCODE = 'check_violation', CONSTRAINT = 'receipt_confirmations_deposit_within_expected';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.receipt_check_limits() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER receipt_confirmations_limits AFTER INSERT ON org.receipt_confirmations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION org.receipt_check_limits();

CREATE CONSTRAINT TRIGGER ledger_journals_receipt_matches AFTER INSERT ON org.ledger_journals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.business_event_type = 'receipt_confirmed')
  EXECUTE FUNCTION org.receipt_check_limits();
