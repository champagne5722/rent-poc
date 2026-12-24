-- 示範站既有的示範送件改成完整的假姓名（#1286，一次性的資料調整）。
--
-- 為什麼：契約上屋主那一方印已核對送件裡屋主主張的姓名（0460，ADR-0093 決議 16）。舊版的示範種子在送件裡填的是
--   謄本的遮罩姓名（林○萱等），示範站上這些契約因此一律被「含遮罩字元」擋下送簽，部署後驗收也跟著失敗。
--   已核對的節點不收新的送件，種子的權限等同網站（ADR-0115），所以補示範資料改不了；開發階段的舊資料得依狀況調整
--   （#617 的定案，docs/agents/implementing.md「開發階段的資料」）。
--
-- 改哪些列：組織的已核對節點（status = 'verified'），它目前的那一份送件同時符合下列三項：
--   1. 主張的姓名是舊示範種子的遮罩姓名之一（下面的對照表，對照 src/lib/demo-seed/mock-data/parties.ts 的 name 與 fullName，
--      加上驗收專用組織的 周○生、蘇○明，與沒有所有權人時的「示範申請人」）。
--   2. 是示範種子送的：送件人（uploaded_by）的帳號 Email 在示範種子的帳號清單裡（保留網域 example.com），
--      或送件的組織是代辦帳號（registry.proxy_owners），而那份代辦申請由清單裡的帳號建立。
--   3. 謄本檔是示範種子那一份：送件的 sha256（謄本檔內容的雜湊，0070）等於種子謄本檔的雜湊。種子的每一份謄本送件
--      （自營、代辦、驗收組織）都用同一份固定內容（src/lib/demo-seed/mock-data/seed/properties.ts 的 DEMO_TRANSCRIPT_BYTES，
--      從 MIL-205 起沒有改過），代辦申請轉給屋主組織時也沿用同一份檔與雜湊。
--   為什麼要第 3 項：示範站的登入頁列出種子帳號，使用者多半用這些帳號自己建資料，所以只看送件人分不出種子資料。
--   使用者自己上傳的謄本檔雜湊不同，它們的送件不改；它們若填了遮罩姓名，送簽照樣擋下（正確行為）。
--   使用者自己在示範站建立的帳號不在清單裡，它們的送件也不改。正式環境沒有這些帳號與這份檔，這個檔是無動作。
-- 怎麼改：送件只增不改（觸發器 ownership_submissions_no_update_delete），所以不改舊的那一列。
--   以擁有者身分新增一份同內容的送件（同一份謄本檔、同樣的鍵，序號加 1），只有主張的姓名換成完整的假姓名，
--   再把節點目前的送件指向它。節點的狀態、核對結果與判定紀錄（registry.ownership_decisions 指向舊的送件）都不變，
--   舊的送件留著，看得到改動前的樣子。
-- 不改：契約。已送簽與已完成的契約印當時的姓名，不變（ADR-0006）。草稿在讀取、存檔與送簽前由程式重新帶入（owner-name.ts）。
-- 能重跑：改過的送件姓名已不是遮罩姓名，第二次沒有符合的列。空資料庫沒有任何組織，什麼都不做。
-- 執行身分：app_owner（scripts/migrate.mjs）。兩張表是 FORCE RLS，所以逐一換組織脈絡，讀寫完換回空的。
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
  v_seed text[] := ARRAY[
    'a.admin@example.com',
    'a.pm1@example.com',
    'a.pm2@example.com',
    'a.pm3@example.com',
    'accountant@example.com',
    'b.admin@example.com',
    'b.pm@example.com',
    'c.admin@example.com',
    'c.agent@example.com',
    'c.broker@example.com',
    'chang@example.com',
    'chen.hua@example.com',
    'chen.ming@example.com',
    'chou@example.com',
    'd.admin@example.com',
    'd.broker@example.com',
    'd.pm@example.com',
    'e.partner1@example.com',
    'e.partner2@example.com',
    'haoju.admin@example.com',
    'haoju.staff@example.com',
    'huang@example.com',
    'iq.iq-01@example.com',
    'jiarong.he@example.com',
    'jiayu.luo@example.com',
    'lee.proxy@example.com',
    'lin@example.com',
    'ops.admin@example.com',
    'ops.lead@example.com',
    'ops.reviewer@example.com',
    'ops.support@example.com',
    'robot@example.com',
    'su@example.com',
    't.cai@example.com',
    't.chen2@example.com',
    't.fang@example.com',
    't.gao@example.com',
    't.he@example.com',
    't.jiang@example.com',
    't.li2@example.com',
    't.lin2@example.com',
    't.liu@example.com',
    't.qiu@example.com',
    't.wu2@example.com',
    't.wu@example.com',
    't.xie@example.com',
    't.xu@example.com',
    't.yang@example.com',
    't.zheng@example.com',
    't.zhou@example.com',
    'tenant.repair@example.com',
    'wang@example.com',
    'wenjie.zhao@example.com',
    'xu.manager@example.com',
    'yating.wu@example.com',
    'yijun.sun@example.com',
    'yucheng.xiao@example.com',
    'zhao.wenjie@example.com',
    'zhiming.lin@example.com'
  ];
  -- 種子謄本檔的 sha256（'%PDF-1.7\n示範資料，不是真實謄本。' 的 UTF-8）
  v_seed_sha text := '6a13485706eaaf6eab15f137c5d21b8d5feb1ba59b1373778f0dc1b4ebd9101a';
  v_org   text;
  v_row   record;
  v_id    text;
  v_count integer := 0;
BEGIN
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM pg_catalog.set_config('app.org_id', v_org, true);
    FOR v_row IN
      SELECT s.*
        FROM org.ownership_nodes n
        JOIN org.ownership_submissions s ON s.id = n.current_submission_id AND s.node_id = n.id
       WHERE n.org_id = v_org
         AND n.status = 'verified'
         AND v_map ? s.claimed_owner_name
         AND s.sha256 = v_seed_sha
         AND (
           EXISTS (SELECT 1 FROM control.parties p WHERE p.id = s.uploaded_by AND lower(p.email) = ANY (v_seed))
           OR EXISTS (
             SELECT 1 FROM registry.proxy_owners po
               JOIN registry.mandate_requests r ON r.id = po.request_id
               JOIN control.parties p ON p.id = r.created_by_party_id
              WHERE po.org_id = v_org AND lower(p.email) = ANY (v_seed))
         )
       ORDER BY n.id
    LOOP
      v_id := registry.new_ulid();
      INSERT INTO org.ownership_submissions (
        id, org_id, node_id, seq, claimed_owner_name, acquired_at,
        city_code, town_code, section_code, building_no, sub_no,
        has_trust, trust_registered_owner, trust_related_parties, trust_registration_status, trust_lease_clause,
        object_key, sha256, byte_size, content_type, file_name, uploaded_by
      )
      SELECT v_id, v_org, v_row.node_id, coalesce(max(x.seq), 0) + 1, v_map ->> v_row.claimed_owner_name, v_row.acquired_at,
             v_row.city_code, v_row.town_code, v_row.section_code, v_row.building_no, v_row.sub_no,
             v_row.has_trust, v_row.trust_registered_owner, v_row.trust_related_parties, v_row.trust_registration_status, v_row.trust_lease_clause,
             v_row.object_key, v_row.sha256, v_row.byte_size, v_row.content_type, v_row.file_name, v_row.uploaded_by
        FROM org.ownership_submissions x WHERE x.node_id = v_row.node_id;
      UPDATE org.ownership_nodes SET current_submission_id = v_id, updated_at = now() WHERE id = v_row.node_id;
      v_count := v_count + 1;
    END LOOP;
  END LOOP;
  PERFORM pg_catalog.set_config('app.org_id', '', true);
  RAISE NOTICE '示範送件改成完整的假姓名：% 筆', v_count;
END
$$;
