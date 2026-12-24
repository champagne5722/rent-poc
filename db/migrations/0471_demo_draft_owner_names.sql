-- 部署後驗收專用組織裡，示範種子建的、已記錄交付日的租賃契約草稿：出租人的遮罩姓名「周○生」換成 0461 的完整假姓名「周文生」，
-- 交付日保留（#1286 的後續，一次性的資料調整）。
--
-- 為什麼：0461 把示範送件的姓名從遮罩姓名改成完整的假姓名，但沒有改契約草稿（0461 的「不改：契約」）。
--   送簽前程式重新帶入核對過的姓名（src/lib/contracts/owner-name.ts 的 refreshOwnerName），草稿上的遮罩姓名因此被換掉，
--   內容改變，觸發器 org.contracts_review_delivery_guard 清空交付日，送簽被擋下（review_not_delivered）。
--   示範站的部署後驗收從 PR 1368 起因此失敗：驗收組織的合約是舊版種子建的，出租人印「周○生」。
--   示範種子現在建草稿時就印完整的假姓名（seed/acceptance.ts），舊版種子要是在現在跑，交付的就是這個姓名。
--   所以這裡把舊版種子的驗收合約改成現在的種子會建出的樣子，交付日不動。送簽前檢查與審閱期的規則都不變。
--
-- 改哪些列：只改下列各項全部符合的契約。每一項都只能讓範圍變小。
--   1. 組織是驗收專用組織：名稱是「周先生」，而且它的管理員是驗收帳號 chou@example.com（seed/acceptance.ts 的 ACCEPTANCE_ORG_NAME、ACCEPTANCE_EMAIL）。
--   2. 契約是草稿，交付日還在；租賃案件裡的租賃契約；出租人（landlordName）正好是「周○生」。
--      驗收種子只建這一種（seed/acceptance.ts 的 ensureContract：createCaseDraftFromProperty 的 caseKind 是 lease），
--      而且從第一版（#1059）到 #1286 之前，每一版填出租人時都寫 HOLDER =「周○生」。
--   3. 這份契約是種子寫的，用稽核鏈證明（判斷和 src/lib/demo-seed/backfill/case-facts.ts 的 BY_SEED 相同，ADR-0115）：
--      a. 有建立契約的稽核事件（contract.create）。
--      b. 記錄交付日的稽核事件（contract.review_delivery）正好一筆。
--      c. 這份契約的每一筆稽核事件（含 a、b）都是種子寫的：同一條鏈、同一個交易（xmin 相同，而且時間相差不到 60 秒）
--         有一筆 demo_seed.write。demo_seed.write 只有登入身分是 demo_seeder 的連線寫得出來（0001 的 control.note_demo_write），
--         網站的身分（app_rw）寫不出來。
--      這一項排除的情況：使用者自己擬的草稿（建立事件不是種子寫的）；使用者自己記過交付日的草稿（有一筆不是種子寫的交付事件）；
--      交付後內容改過、之後又重新記錄交付日的草稿（交付事件有兩筆以上）。
--      能留下的只有：種子建立、種子記錄交付日，而且只記錄過一次。交付日從那一次起還在，表示之後內容沒有改過
--      （內容一改，觸發器就清空交付日，0040 起都是這樣）。種子在記錄交付日之前填出租人，寫的就是「周○生」（第 2 項），
--      所以這個欄位的值是種子寫的值。
--   4. 送簽前程式會帶入的姓名，正好是「周文生」：案件的每個標的（org.case_targets，至少一個），registry.unit_owner_names（0460）
--      回的姓名都只有「周文生」（不去空白，有空白就不改）。驗收組織的案件建立時就有標的（0310 的 cases_first_target），
--      所以這裡不看「沒有標的時用契約的物件」。這一項不是範圍的證明，是效果的條件：不符合時換了姓名，送簽前照樣會再改內容。
-- 正式環境無動作的理由寫在條件裡：第 3 項要求稽核鏈有 demo_seed.write，那只有種子的登入身分寫得出來，網站的身分寫不出來。
--   空資料庫沒有任何組織，第 1 項就沒有符合的列。
-- 不改（收窄之後修不到，送簽時照規則清空交付日，是正確行為；驗收組織的種子另建新的，seed/acceptance.ts）：
--   - 驗收組織以外的所有組織的草稿，包括其他示範組織裡舊版種子建的草稿。
--   - 驗收組織裡租賃以外的契約、出租人不是「周○生」的草稿。
--   - 驗收組織裡使用者自己擬的草稿、使用者自己記過交付日的草稿、交付日記錄過兩次以上的草稿、有任何一筆不是種子寫的稽核事件的草稿。
--   - 標的的核對姓名不是只有「周文生」的草稿。
--   - 已送簽、已完成的契約（ADR-0006）；交付日已經被清空的草稿。
-- 怎麼改：只換 landlordName，寫法同 owner-name.ts 的 withOwnerName（租賃只有這一個欄位）。
--   改的時候暫停 contracts_review_delivery_guard，交付日與下限（changed_after_delivery_on）都不動；同一個交易結束前恢復。
--   其他觸發器照常執行（離開草稿後內容不能改的 0317、委託人電子通知的 0462 都只看各自的欄位）。
--   只有找到要改的列才暫停觸發器，所以沒有要改的資料庫（正式環境、空資料庫）不拿整張表的鎖。
-- 鎖：先用 SELECT ... FOR UPDATE 鎖住候選的列再讀稽核鏈，讀完到寫入之間，使用者不能改這些列或記交付日。
--   暫停觸發器（ALTER TABLE ... DISABLE TRIGGER）要拿整張表的 SHARE ROW EXCLUSIVE 鎖，拿到之前排在後面的寫入都要等。
--   所以這個檔的交易設 lock_timeout 5 秒：拿不到鎖時丟出錯誤（55P03），scripts/migrate.mjs 回滾整個檔，部署失敗，之後重跑。
--   5 秒的理由：既有的 migration 沒有設過等鎖上限，沒有慣例。網站的寫入交易都在一秒內結束，5 秒足夠等到它們；
--   而排隊等鎖的期間其他寫入也被擋，5 秒以內使用者只會覺得慢一下，不會逾時。設定只在這個檔的交易內有效（set_config 的 local）。
-- 讀稽核鏈：audit.events 只有 audit_owner 讀得到全部（0010），app_owner 能 SET ROLE 成 audit_owner（0001）。
--   讀完立刻換回原本的角色（scripts/migrate.mjs 設的 app_owner）。只讀，不寫稽核鏈。
-- 能重跑：改過的欄位已不是「周○生」，第二次沒有符合的列。
-- 執行身分：app_owner（scripts/migrate.mjs，一個檔一個交易）。org.contracts 是 FORCE RLS，所以換到組織脈絡，寫完換回空的。
-- 輸出：NOTICE 只印筆數。
DO $$
DECLARE
  c_org_name constant text := '周先生';
  c_admin    constant text := 'chou@example.com';
  c_masked constant text := '周○生';
  c_full   constant text := '周文生';
  v_role     text := current_user;
  v_org      text;
  v_id       text;
  v_ids      text[];
  v_seed     text[];
  v_fix      text[];
  v_units    text[];
  v_unit     text;
  v_names    text[];
  v_ok       boolean;
  v_n        integer;
  v_disabled boolean := false;
  v_count    integer := 0;
BEGIN
  PERFORM pg_catalog.set_config('lock_timeout', '5s', true);
  FOR v_org IN
    SELECT o.id FROM control.orgs o
     WHERE o.name = c_org_name
       AND EXISTS (
         SELECT 1 FROM control.org_memberships m
           JOIN control.users u ON u.id = m.user_id
           JOIN control.parties p ON p.id = u.party_id
          WHERE m.org_id = o.id AND m.role = 'admin' AND p.email = c_admin)
     ORDER BY o.id
  LOOP
    PERFORM pg_catalog.set_config('app.org_id', v_org, true);
    v_ids := '{}';
    FOR v_id IN
      SELECT c.id
        FROM org.contracts c
        JOIN org.cases k ON k.id = c.case_id AND k.org_id = c.org_id
       WHERE c.org_id = v_org
         AND c.status = 'draft'
         AND c.review_delivered_on IS NOT NULL
         AND c.contract_type = 'lease'
         AND k.case_kind = 'lease'
         AND c.fields ->> 'landlordName' = c_masked
       ORDER BY c.id
         FOR UPDATE OF c
    LOOP
      v_ids := v_ids || v_id;
    END LOOP;
    CONTINUE WHEN cardinality(v_ids) = 0;

    SET LOCAL ROLE audit_owner;
    SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}') INTO v_seed
      FROM unnest(v_ids) AS x(id)
     WHERE EXISTS (
             SELECT 1 FROM audit.events e
              WHERE e.chain_id = v_org AND e.object_type = 'contract' AND e.object_id = x.id AND e.action = 'contract.create')
       AND (SELECT count(*) FROM audit.events e
             WHERE e.chain_id = v_org AND e.object_type = 'contract' AND e.object_id = x.id AND e.action = 'contract.review_delivery') = 1
       AND NOT EXISTS (
             SELECT 1 FROM audit.events e
              WHERE e.chain_id = v_org AND e.object_type = 'contract' AND e.object_id = x.id
                AND NOT EXISTS (
                      SELECT 1 FROM audit.events d
                       WHERE d.chain_id = e.chain_id AND d.action = 'demo_seed.write' AND d.xmin = e.xmin
                         AND abs(extract(epoch FROM d.occurred_at - e.occurred_at)) < 60));
    EXECUTE format('SET LOCAL ROLE %I', v_role);

    v_fix := '{}';
    FOREACH v_id IN ARRAY v_seed LOOP
      SELECT array_agg(t.rental_unit_id ORDER BY t.created_at) INTO v_units
        FROM org.contracts c
        JOIN org.case_targets t ON t.case_id = c.case_id AND t.org_id = c.org_id
       WHERE c.id = v_id AND c.org_id = v_org AND t.rental_unit_id IS NOT NULL;
      CONTINUE WHEN v_units IS NULL;
      v_ok := true;
      FOREACH v_unit IN ARRAY v_units LOOP
        SELECT array_agg(DISTINCT n.owner_name) INTO v_names FROM registry.unit_owner_names(v_unit) n;
        v_ok := coalesce(v_names = ARRAY[c_full], false);
        EXIT WHEN NOT v_ok;
      END LOOP;
      -- unit_owner_names 讀屋主組織的列時換過組織脈絡，讀完換回呼叫者（0460），這裡再設一次以防萬一
      PERFORM pg_catalog.set_config('app.org_id', v_org, true);
      IF v_ok THEN
        v_fix := v_fix || v_id;
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(v_fix) = 0;

    IF NOT v_disabled THEN
      ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard;
      v_disabled := true;
    END IF;
    UPDATE org.contracts c
       SET fields = jsonb_set(c.fields, '{landlordName}', to_jsonb(c_full))
     WHERE c.org_id = v_org AND c.id = ANY (v_fix)
       AND c.status = 'draft' AND c.review_delivered_on IS NOT NULL AND c.fields ->> 'landlordName' = c_masked;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_count := v_count + v_n;
  END LOOP;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  IF v_disabled THEN
    ALTER TABLE org.contracts ENABLE TRIGGER contracts_review_delivery_guard;
  END IF;
  RAISE NOTICE '驗收組織的種子草稿，出租人換成完整的假姓名：% 筆', v_count;
END
$$;
