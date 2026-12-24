-- 示範種子建的、已記錄交付日的草稿，屋主那一方的遮罩姓名換成 0461 的完整假姓名，交付日保留（#1286 的後續，一次性的資料調整）。
--
-- 為什麼：0461 把示範送件的姓名從遮罩姓名改成完整的假姓名，但沒有改契約草稿（0461 的「不改：契約」）。
--   送簽前程式重新帶入核對過的姓名（src/lib/contracts/owner-name.ts 的 refreshOwnerName），草稿上的遮罩姓名因此被換掉，
--   內容改變，觸發器 org.contracts_review_delivery_guard（0450）清空交付日，送簽被擋下（review_not_delivered）。
--   示範站的部署後驗收從 PR 1368 起因此失敗：驗收組織的合約是舊版種子建的，出租人印「周○生」。
--   示範站的使用者送示範種子建的其他已交付草稿，也會遇到同一件事。
--   示範種子現在建草稿時就印完整的假姓名（acceptance.ts、contract-fields.ts），舊版種子要是在現在跑，交付的就是這個姓名。
--   所以這裡把舊版種子的草稿改成現在的種子會建出的樣子，交付日不動。送簽前檢查與審閱期的規則都不變。
--
-- 改哪些列：組織的契約草稿（status = 'draft'），交付日還在（review_delivered_on 有值），同時符合下列三項：
--   1. 屋主那一方的欄位（租賃與包租是 landlordName，委託管理與委託租賃是 mandatorName）是舊示範種子的遮罩姓名之一
--      （下面的對照表，和 0461 的相同）。舊版的網站建草稿時印帳號的顯示名稱或組織名稱，不印遮罩姓名；
--      遮罩姓名只有舊版的示範種子寫（acceptance.ts 的 HOLDER、contract-fields.ts 的 owner.name）。
--   2. 程式送簽前會帶入的姓名，正好是對照表裡它對應的完整假姓名：契約涵蓋的每個租賃單位，registry.unit_owner_names（0460）
--      都只回這一個姓名。委託管理的單位是委託標的清單，其他是案件的標的，案件沒有標的時用契約的物件（同 owner-name.ts 的 unitsOf）。
--      這個姓名只會來自 0461 改過的示範送件（種子帳號送的、種子謄本檔），或現在的示範種子送的件。
--   3. 甲方是屋主（同 owner-name.ts 的 ownerIsPartyA）：委託管理、委託租賃、包租，與租賃案件裡的租賃契約。轉租不改。
--   使用者自己在示範站建的草稿：舊版網站印顯示名稱，第 1 項不符合，不改。這些草稿送簽時照規則清空交付日（正確行為）。
-- 怎麼改：只換屋主那一方的姓名欄位（委託租賃另有標的的所有權人 property.owners），寫法同 owner-name.ts 的 withOwnerName。
--   改的時候暫停 contracts_review_delivery_guard，交付日與下限（changed_after_delivery_on）都不動；同一個交易結束前恢復。
--   其他觸發器照常執行（離開草稿後內容不能改的 0317、委託人電子通知的 0462 都只看各自的欄位）。
-- 不改：已送簽、已完成的契約（ADR-0006）；交付日已經被清空的草稿（之後由種子另建新的，seed/acceptance.ts）。
-- 能重跑：改過的欄位已不是遮罩姓名，第二次沒有符合的列。空資料庫沒有任何組織，什麼都不做。正式環境沒有示範資料，無動作。
-- 執行身分：app_owner（scripts/migrate.mjs，一個檔一個交易）。org.contracts 是 FORCE RLS，所以逐一換組織脈絡，寫完換回空的。
-- 輸出：NOTICE 只印筆數。
DO $$
DECLARE
  v_map jsonb := '{
    "林○萱": "林雅萱",
    "陳○明": "陳志明",
    "陳○華": "陳建華",
    "陳○美": "陳秀美",
    "陳○安": "陳子安",
    "蘇○德": "蘇明德",
    "王○宏": "王志宏",
    "黃○婷": "黃雅婷",
    "黃○玲": "黃美玲",
    "張○德": "張文德",
    "李○妹": "李阿妹",
    "曾○傑": "曾俊傑",
    "羅○婷": "羅玉婷",
    "羅○雄": "羅志雄",
    "示範申請人": "吳志成",
    "周○生": "周文生",
    "蘇○明": "蘇志明"
  }'::jsonb;
  v_org    text;
  v_c      record;
  v_field  text;
  v_old    text;
  v_new    text;
  v_units  text[];
  v_unit   text;
  v_names  text[];
  v_ok     boolean;
  v_fields jsonb;
  v_count  integer := 0;
BEGIN
  ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard;
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM pg_catalog.set_config('app.org_id', v_org, true);
    FOR v_c IN
      SELECT c.id, c.contract_type, c.fields, c.property_id, c.case_id
        FROM org.contracts c
        JOIN org.cases k ON k.id = c.case_id AND k.org_id = c.org_id
       WHERE c.org_id = v_org
         AND c.status = 'draft'
         AND c.review_delivered_on IS NOT NULL
         AND (c.contract_type IN ('management', 'letting_mandate', 'master_lease')
              OR (c.contract_type = 'lease' AND k.case_kind = 'lease'))
       ORDER BY c.id
    LOOP
      v_field := CASE WHEN v_c.contract_type IN ('management', 'letting_mandate') THEN 'mandatorName' ELSE 'landlordName' END;
      v_old := v_c.fields ->> v_field;
      CONTINUE WHEN v_old IS NULL OR NOT (v_map ? v_old);
      v_new := v_map ->> v_old;

      IF v_c.contract_type = 'management' THEN
        SELECT array_agg(i.rental_unit_id ORDER BY i.position) INTO v_units
          FROM org.contract_mandate_items i
         WHERE i.contract_id = v_c.id AND i.org_id = v_org AND i.rental_unit_id IS NOT NULL;
      ELSE
        SELECT array_agg(t.rental_unit_id ORDER BY t.created_at) INTO v_units
          FROM org.case_targets t
         WHERE t.case_id = v_c.case_id AND t.rental_unit_id IS NOT NULL;
        IF v_units IS NULL THEN
          SELECT array_agg(p.rental_unit_id) INTO v_units
            FROM org.properties p
           WHERE p.id = v_c.property_id AND p.org_id = v_org AND p.rental_unit_id IS NOT NULL;
        END IF;
      END IF;
      CONTINUE WHEN v_units IS NULL;

      v_ok := true;
      FOREACH v_unit IN ARRAY v_units LOOP
        SELECT array_agg(DISTINCT btrim(n.owner_name)) INTO v_names
          FROM registry.unit_owner_names(v_unit) n
         WHERE btrim(n.owner_name) <> '';
        IF v_names IS DISTINCT FROM ARRAY[v_new] THEN
          v_ok := false;
          EXIT;
        END IF;
      END LOOP;
      -- unit_owner_names 讀屋主組織的列時換過組織脈絡，讀完換回呼叫者（0460），這裡再設一次以防萬一
      PERFORM pg_catalog.set_config('app.org_id', v_org, true);
      CONTINUE WHEN NOT v_ok;

      v_fields := jsonb_set(v_c.fields, ARRAY[v_field], to_jsonb(v_new));
      IF v_c.contract_type = 'letting_mandate' THEN
        v_fields := jsonb_set(v_fields, '{property}', coalesce(v_fields -> 'property', '{}'::jsonb) || jsonb_build_object('owners', v_new));
      END IF;
      UPDATE org.contracts SET fields = v_fields WHERE id = v_c.id AND org_id = v_org;
      v_count := v_count + 1;
    END LOOP;
  END LOOP;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  ALTER TABLE org.contracts ENABLE TRIGGER contracts_review_delivery_guard;
  RAISE NOTICE '示範草稿的屋主姓名換成完整的假姓名：% 筆', v_count;
END
$$;
