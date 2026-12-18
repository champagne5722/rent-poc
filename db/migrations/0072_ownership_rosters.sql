-- 所有權部、加入共有人與所有權變更
--
-- - 謄本所有權部的標頭、列、對應與草稿（registry，只增不改）。
-- - 通過核對時的所有權變更計畫與預覽。

-- ============================================================================
-- 核對時記錄所有權部（MIL-223 資料段，spec MIL-220，ADR-0028、ADR-0031）。
--
--
-- 誰能讀（遮罩姓名是謄本上已遮罩的資料，仍視為個資，只給通過核對的所有權人與平台營運者）：
--   get_ownership_roster：呼叫者組織必須有物件指向這個單位，而且在這個物件的合併鏈上有已核對（verified）的節點。
--     代管業者的營運資料列也會指向物件，所以只有物件列不夠。申請中、核對中、驗證失敗、被個案擋住與已失效的組織讀到空結果。
--     沒有權限與單位不存在的回應逐位元相同（0 列）。回應沒有任何組織、節點、送件或營運者的 ID。
--   ownership_roster_for_item：只有平台營運者（assert_operator），按審核項目讀已記錄的所有權部或草稿。
--
-- 單位與錨點的關係：所有權部掛在錨點。讀取時沿 merged_into_id 走過整條鏈，取鏈上列印日期最新的一份。
--   現在只會寫第一份。取代舊的一份與草稿的落地屬於 MIL-225。

-- 內部函式：分數加總
-- 逐項通分並約分，全程用 numeric 的整數運算，不用浮點數。回傳 {分子, 分母}。
-- 誰能呼叫：只有其他函式與觸發器。不讀任何表。
CREATE FUNCTION registry.sum_fractions(p_nums numeric[], p_dens numeric[]) RETURNS numeric[]
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_n numeric := 0;
  v_d numeric := 1;
  v_g numeric;
  i   integer;
BEGIN
  FOR i IN 1 .. coalesce(array_length(p_nums, 1), 0) LOOP
    v_n := v_n * p_dens[i] + p_nums[i] * v_d;
    v_d := v_d * p_dens[i];
    v_g := gcd(v_n, v_d);
    IF v_g > 1 THEN
      v_n := div(v_n, v_g);
      v_d := div(v_d, v_g);
    END IF;
  END LOOP;
  RETURN ARRAY[v_n, v_d];
END
$$;
REVOKE ALL ON FUNCTION registry.sum_fractions(numeric[], numeric[]) FROM PUBLIC;

-- 表
-- 寫入後不可改的共用觸發器函式。
CREATE FUNCTION registry.forbid_ownership_roster_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '所有權部只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_ownership_roster_change() FROM PUBLIC;

-- 標頭。一次核對寫一份。row_count 讓延遲檢查知道「列有沒有寫齊」，也擋下事後多插一列。
-- source_node_id 與 source_submission_id 是這份所有權部出自哪次核對（內部用，不外露）。
CREATE TABLE registry.ownership_rosters (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  anchor_id            text NOT NULL REFERENCES registry.anchors (id),
  ownership_type       text NOT NULL CHECK (ownership_type IN ('sole', 'common', 'joint')),
  printed_on           date NOT NULL CHECK (printed_on >= DATE '1900-01-01'),
  row_count            integer NOT NULL CHECK (row_count BETWEEN 1 AND 50),
  source_node_id       text NOT NULL,
  source_submission_id text NOT NULL,
  recorded_by          text NOT NULL,
  recorded_at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE registry.verified_ownership_keys ADD CONSTRAINT verified_ownership_keys_coexist_roster_id_fkey
  FOREIGN KEY (coexist_roster_id) REFERENCES registry.ownership_rosters (id);

CREATE INDEX ownership_rosters_latest ON registry.ownership_rosters (anchor_id, printed_on DESC, recorded_at DESC, id DESC);

REVOKE ALL ON registry.ownership_rosters FROM PUBLIC, app_rw;

-- 內部函式
--
-- 遮罩的登記名義人是否可收。規則與 src/lib/ownership/forms.ts 的 validateCheckForm 相同：
-- 去掉前後空白後不得為空、不得超過 40 字、不得含控制字元、不得含身分證字號（1 個英文字母、1 或 2、8 位數字）或 6 位以上連續數字。
-- 兩邊的對照測試在 ownership-conflict.test.ts。
-- 誰能呼叫：只有其他函式（app_rw 沒有 EXECUTE）。
CREATE FUNCTION registry.holder_masked_acceptable(p_value text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_value IS NOT NULL
     AND btrim(p_value) <> ''
     AND char_length(btrim(p_value)) <= 40
     AND p_value !~ '[\x01-\x1f\x7f]'
     AND btrim(p_value) !~ '[A-Za-z][12][0-9]{8}|[0-9]{6,}'
$$;
REVOKE ALL ON FUNCTION registry.holder_masked_acceptable(text) FROM PUBLIC;

-- reason_other_acceptable：登記原因「其他」的文字是否可收。規則與 holder_masked_acceptable相同：
-- 去掉前後空白後不得為空、不得超過 40 字、不得含控制字元、不得含身分證字號（1 個英文字母、1 或 2、8 位數字）或 6 位以上連續數字。
-- 不重用 holder_masked_acceptable 的名字，因為這不是人名，語意不同。TypeScript 的 reasonOtherAcceptable 是同一組規則。
-- 誰能呼叫：只有其他函式與表的 CHECK（app_rw 沒有 EXECUTE）。
CREATE FUNCTION registry.reason_other_acceptable(p_value text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_value IS NOT NULL
     AND btrim(p_value) <> ''
     AND char_length(btrim(p_value)) <= 40
     AND p_value !~ '[\x01-\x1f\x7f]'
     AND btrim(p_value) !~ '[A-Za-z][12][0-9]{8}|[0-9]{6,}'
$$;
REVOKE ALL ON FUNCTION registry.reason_other_acceptable(text) FROM PUBLIC;

-- 純函式
-- registration_reason_allowed：登記原因是否在固定選單內。逐字比對，不去空白，NULL 回 NULL（CHECK 把 NULL 當通過）。
-- 名稱逐字取自內政部「登記原因代碼」（data.gov.tw 資料集 106240，2026-11-26 版）：買賣（64）、贈與（65）、繼承（68）、
-- 分割繼承（BH）、拍賣（67）、交換（73）、信託（CU）、判決移轉（80）、第一次登記（02）。「其他」是平台自己加的。
-- TypeScript 的 REGISTRATION_REASONS（src/lib/ownership/roster.ts）是同一份清單，兩邊跑同一份案例表（roster-cases.ts）。
-- 誰能呼叫：只有其他函式與表的 CHECK（app_rw 沒有 EXECUTE）。
CREATE FUNCTION registry.registration_reason_allowed(p_value text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p_value = ANY (ARRAY['買賣', '贈與', '繼承', '分割繼承', '拍賣', '交換', '信託', '判決移轉', '第一次登記', '其他'])
$$;
REVOKE ALL ON FUNCTION registry.registration_reason_allowed(text) FROM PUBLIC;

-- 列。row_no 是顯示順序，從 1 連續。登記次序可空而且不要求唯一（同一次登記的多位共有人可能共用同一個次序，待訪談驗證）。
-- 遮罩姓名的檢查與 forms.ts 的正規式相同（holder_masked_acceptable）。
-- 應有部分：兩個正整數，分子不大於分母，分母不超過六位數（土地登記規則第 43 條）。share_presumed 為真代表謄本沒寫，由函式推定均等。
-- 所有權部的列多四個欄位
--   registered_on             登記日期：登記完成的日期，不是送件日期。
--   cause_occurred_on         原因發生日期：訂定契約當時或該登記事項發生的日期。
--   registration_reason       登記原因：固定選單，見 registration_reason_allowed。
--   registration_reason_other 登記原因是「其他」時的文字。其他情況必須是 NULL。已去掉前後空白。
-- CHECK 只能看同一列。日期不得晚於標頭的列印日期這一條，由 normalize_ownership_roster 與 record_ownership_roster 擋。
CREATE TABLE registry.ownership_roster_rows (
  roster_id                 text NOT NULL REFERENCES registry.ownership_rosters (id),
  row_no                    integer NOT NULL CHECK (row_no >= 1),
  registration_seq          text CHECK (registration_seq IS NULL OR registration_seq ~ '^[0-9]{4}$'),
  holder_masked             text NOT NULL CHECK (holder_masked = btrim(holder_masked) AND registry.holder_masked_acceptable(holder_masked)),
  share_num                 integer NOT NULL CHECK (share_num >= 1),
  share_den                 integer NOT NULL CHECK (share_den >= 1 AND share_den <= 999999),
  share_presumed            boolean NOT NULL DEFAULT false,
  registered_on             date,
  cause_occurred_on         date,
  registration_reason       text,
  registration_reason_other text,
  PRIMARY KEY (roster_id, row_no),
  CONSTRAINT ownership_roster_rows_share_le_one CHECK (share_num <= share_den),
  CONSTRAINT ownership_roster_rows_registered_on_min CHECK (registered_on IS NULL OR registered_on >= DATE '1900-01-01'),
  CONSTRAINT ownership_roster_rows_cause_on_min CHECK (cause_occurred_on IS NULL OR cause_occurred_on >= DATE '1900-01-01'),
  CONSTRAINT ownership_roster_rows_cause_not_after_registered CHECK (cause_occurred_on IS NULL OR registered_on IS NULL OR cause_occurred_on <= registered_on),
  CONSTRAINT ownership_roster_rows_reason_allowed CHECK (registration_reason IS NULL OR registry.registration_reason_allowed(registration_reason)),
  CONSTRAINT ownership_roster_rows_reason_other CHECK (
    registration_reason_other IS NULL
    OR (registration_reason IS NOT DISTINCT FROM '其他'
        AND registration_reason_other = btrim(registration_reason_other)
        AND registry.reason_other_acceptable(registration_reason_other)))
);

REVOKE ALL ON registry.ownership_roster_rows FROM PUBLIC, app_rw;

-- 持有關係（#855 丁段，規格 #416）：一位所有權人持有一件物件，記持有的方式、應有部分與起日。
-- 取代原本的「所有權部列與節點的對應表」。一筆持有關係同時記它出自所有權部的哪一列、哪個組織的哪個已核對節點，
-- 所以核對、加入共有人、所有權變更、衝突個案與同意門檻都讀這張表。
--
-- 只增不改：換人時舊的新增結束紀錄（registry.holding_endings），新的另開一筆。迄日由結束紀錄推出，沒有結束紀錄代表現在仍有效。
-- 物件的持有關係只由核對函式寫入（registry.record_holding）。app_rw 沒有任何權限。
-- 一列最多一位有效的持有人，一個組織在同一份所有權部最多一筆有效的持有關係：由觸發器檢查（見 guard_holding）。
-- 欄位：
--   titleholder_id    持有的所有權人（謄本來源，由組織認領）。外鍵在 0120 加（所有權人的表在那裡建）。
--   asset_type、asset_id  資產。第一版只有物件，編號是寫入當時的存續錨點。讀取時沿合併鏈走。
--   mode              持有的方式：sole 單獨所有、common 分別共有、joint 公同共有、trust 信託。謄本只會出現前三種。
--   share_*           應有部分（整數的分子與分母，分母不超過六位數）。公同共有沒有，改記 potential_*（只用來算同意門檻）。
--   is_presumed       應有部分是推定均等（民法第 817 條第 2 項）。
--   basis             公同關係的依據。謄本沒載明時是 unspecified。
--   started_on        起日：原因發生日期，沒有則登記日期，再沒有則核對通過的日期。
--   roster_id、row_no 出自所有權部的哪一列。
--   org_id、node_id   哪個組織的哪個已核對節點出面。
--   printed_on        加入的共有人自己那份謄本的列印日期。先成立的一方是 NULL，他的列印日期就是所有權部的。
--                     為什麼：加入的一方讀到的是既有的那一份所有權部。讓他看到不是自己交的謄本的日期，他就能推知另一位共有人已經在平台上。
--   carried           為真代表所有權變更時從舊所有權部帶到新所有權部。讀取函式要分得出「自己交的那一份」與「為了延續而帶過來的那一份」。
CREATE TABLE registry.holdings (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  titleholder_id text NOT NULL,
  asset_type     text NOT NULL DEFAULT 'property' CHECK (asset_type = 'property'),
  asset_id       text NOT NULL REFERENCES registry.anchors (id),
  mode           text NOT NULL CHECK (mode IN ('sole', 'common', 'joint', 'trust')),
  share_num      integer,
  share_den      integer,
  potential_num  integer,
  potential_den  integer,
  is_presumed    boolean NOT NULL DEFAULT false,
  basis          text CHECK (basis IN ('inheritance', 'partnership', 'co_trustees', 'other_law_or_custom', 'unspecified')),
  started_on     date NOT NULL CHECK (started_on >= DATE '1900-01-01'),
  source         text NOT NULL DEFAULT 'transcript' CHECK (source = 'transcript'),
  roster_id      text NOT NULL,
  row_no         integer NOT NULL,
  org_id         text NOT NULL REFERENCES control.orgs (id),
  node_id        text NOT NULL,
  linked_at      timestamptz NOT NULL DEFAULT now(),
  printed_on     date CHECK (printed_on IS NULL OR printed_on >= DATE '1900-01-01'),
  carried        boolean NOT NULL DEFAULT false,
  FOREIGN KEY (roster_id, row_no) REFERENCES registry.ownership_roster_rows (roster_id, row_no),
  UNIQUE (roster_id, node_id),
  CONSTRAINT holdings_share CHECK (
    (share_num IS NULL AND share_den IS NULL) OR (share_num >= 1 AND share_den BETWEEN 1 AND 999999 AND share_num <= share_den)),
  CONSTRAINT holdings_potential CHECK (
    (potential_num IS NULL AND potential_den IS NULL) OR (potential_num >= 1 AND potential_den BETWEEN 1 AND 999999 AND potential_num <= potential_den)),
  CONSTRAINT holdings_joint CHECK (
    CASE WHEN mode = 'joint'
      THEN share_num IS NULL AND potential_num IS NOT NULL AND basis IS NOT NULL
      ELSE share_num IS NOT NULL AND potential_num IS NULL AND basis IS NULL
    END)
);

REVOKE ALL ON registry.holdings FROM PUBLIC, app_rw;

-- 結束紀錄：每筆持有關係至多一筆（主鍵就是唯一索引）。
--   node_lapsed  節點失效（已驗證的鍵被刪掉），由 verified_ownership_keys 的觸發器寫入。
--   superseded   所有權變更時，同一個節點的持有關係帶到新的所有權部，舊的結束。
CREATE TABLE registry.holding_endings (
  holding_id  bigint PRIMARY KEY REFERENCES registry.holdings (id),
  ended_on    date NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('node_lapsed', 'superseded')),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON registry.holding_endings FROM PUBLIC, app_rw;

-- 現在有效的持有關係：沒有結束紀錄的那些。
CREATE VIEW registry.live_holdings WITH (security_invoker = true) AS
  SELECT h.* FROM registry.holdings h
   WHERE NOT EXISTS (SELECT 1 FROM registry.holding_endings e WHERE e.holding_id = h.id);

REVOKE ALL ON registry.live_holdings FROM PUBLIC, app_rw;

-- 草稿。兩項比對都相符但被衝突個案擋住時，營運者填的所有權部先存在這裡，不套用。
-- 個案決定之後怎麼落地屬於 MIL-225。一個個案最多一份草稿。內容是正規化後的所有權部（含推定的應有部分與申請人那一列）。
CREATE TABLE registry.ownership_roster_drafts (
  conflict_id text PRIMARY KEY,
  org_id      text NOT NULL,
  node_id     text NOT NULL,
  roster      jsonb NOT NULL CHECK (jsonb_typeof(roster) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON registry.ownership_roster_drafts FROM PUBLIC, app_rw;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ownership_rosters', 'ownership_roster_rows', 'holdings', 'holding_endings', 'ownership_roster_drafts'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON registry.%I FOR EACH ROW EXECUTE FUNCTION registry.forbid_ownership_roster_change()',
      t || '_no_update_delete', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON registry.%I FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_ownership_roster_change()',
      t || '_no_truncate', t);
  END LOOP;
END
$$;

CREATE FUNCTION registry.ownership_roster_check_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF TG_TABLE_NAME = 'ownership_rosters' THEN
    PERFORM registry.assert_ownership_roster_valid(NEW.id, true);
  ELSE
    PERFORM registry.assert_ownership_roster_valid(NEW.roster_id, false);
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_roster_check_trigger() FROM PUBLIC;

CREATE CONSTRAINT TRIGGER ownership_rosters_valid AFTER INSERT ON registry.ownership_rosters
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION registry.ownership_roster_check_trigger();

CREATE CONSTRAINT TRIGGER ownership_roster_rows_valid AFTER INSERT ON registry.ownership_roster_rows
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION registry.ownership_roster_check_trigger();

-- 被個案擋住時存草稿。p_conflict_id 是個案編號（等於判定紀錄編號）。呼叫端必須已建立個案。
-- 誰能呼叫：只有 precheck_ownership_conflict 與 decide_ownership_check。
CREATE FUNCTION registry.store_roster_draft(p_conflict_id text, p_org_id text, p_node_id text, p_roster jsonb) RETURNS void
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, registry, pg_temp
AS $$
  INSERT INTO registry.ownership_roster_drafts (conflict_id, org_id, node_id, roster) VALUES (p_conflict_id, p_org_id, p_node_id, p_roster)
$$;
REVOKE ALL ON FUNCTION registry.store_roster_draft(text, text, text, jsonb) FROM PUBLIC;

-- ============================================================================
-- 核對時記錄謄本的登記日期、原因發生日期與登記原因（MIL-237 資料段，spec MIL-220，ADR-0028、ADR-0031）。
--
-- 為什麼：王先生把房子賣給陳先生，陳先生送新的謄本。營運者核對時，除了所有權人的列，也要抄下每一列的登記日期、
-- 原因發生日期與登記原因。之後處理「賣房後已簽契約」的票（MIL-236）用這三項決定轉移後的租金與契約怎麼處理。
-- 平台只記錄，不判斷哪一個日期是所有權變動的日期（民法第 758 條與第 759 條：法律行為取得的所有權自登記生效，
-- 繼承、拍賣、徵收、判決在登記前已取得，但登記前不得處分）。
--
-- 決定（2026-11-29）：
--   1. 每一列存三項：登記日期、原因發生日期、登記原因。都可空。
--   2. 「相同」與「比較新而且不同」的判定不比這三項。classify_ownership_outcome 與 ownership_change_plan 沒有改，兩邊的 TypeScript 鏡像也沒有改。
--   3. 登記原因存 text 加 CHECK，值逐字取自內政部「登記原因代碼」：買賣、贈與、繼承、分割繼承、拍賣、交換、信託、判決移轉、第一次登記。
--      「其他」是平台自己加的，用來接清單外的原因，文字另存一欄，只有原因是「其他」時才能填。
--   4. 「其他」的文字要檢查：40 字內、沒有控制字元、沒有證號樣式（reason_other_acceptable，規則同 holder_masked_acceptable）。
--   5. 屋主只讀得到自己那一列的三項。get_ownership_roster 在 SQL 裡把不是自己那一列的值回 NULL，
--      對應是帶過來的（規則 3 之後留下來的共有人）時，自己那一列也回 NULL。
--   6. 平台營運者讀得到每一列的三項（ownership_roster_for_item）。
--   7. 規則 2（加入為共有人）不另外存這三項：加入不寫新的所有權部。
--
-- 日期的規則（normalize_ownership_roster 檢查，record_ownership_roster 再擋一次，TypeScript 的 validateRoster 逐項相同）：
--   1. 是 YYYY-MM-DD 的有效日期，不早於 1900-01-01。
--   2. 登記日期不得晚於謄本的列印日期。
--   3. 原因發生日期不得晚於登記日期。沒有登記日期時，不得晚於列印日期。
--
-- 不洩漏（ADR-0028 決議 1，story 24，ADR-0031 的 2026-11-29 補充）：
--   1. 別的組織讀不到這四欄：get_ownership_roster 的前提是（呼叫者在合併鏈上有已核對的節點），沒有時 0 列。
--   2. 其他共有人讀不到不是自己那一列的值：SQL 內回 NULL，不靠畫面藏。
--   3. 留下來的共有人讀到 NULL。他的讀取回應在別人送新謄本之前與之後逐位元相同：
--      之前他的所有權部是他自己交的那一份或加入的那一份，之後是新的一份，四欄兩邊都是 NULL。
--   4. 錯誤訊息只寫第幾列與規則，不放使用者填的文字，也不因別人的資料而不同（驗證在正規化，不讀任何其他表）。

-- 內部函式：驗證與正規化
-- 輸入是營運者填的所有權部：
--   { "printed_on": "2026-11-20", "ownership_type": "common",
--     "rows": [ { "registration_seq": "0001", "holder_masked": "王○明", "share_num": 1, "share_den": 2, "is_applicant": true }, ... ] }
-- 列的次序就是 row_no（從 1 起），輸入的 row_no 不採用。回傳正規化的所有權部（多 row_no 與 share_presumed）。規則：
--   1. 列印日期是 YYYY-MM-DD 的有效日期，不得晚於今天（臺北時間）。
--   2. 類型是 sole、common、joint 之一。列數 1 到 50。
--   3. 每列的遮罩姓名通過 holder_masked_acceptable（與 forms.ts 同一組規則，不得含證號）。登記次序是 4 位數字或空。
--   4. 應有部分：分子、分母是正整數，分子不大於分母，分母不超過 999999，兩者必須同時填。
--   5. sole：只有一列，應有部分是 1/1（沒填由函式補，不算推定）。
--   6. common、joint：兩列以上。各列都填或都不填。都不填時推定各 1/n（share_presumed = true）。
--      各列合計必須等於 1（整數運算）。比票面「不得超過 1」嚴格，因為謄本的所有權部涵蓋全部的所有權，
--      合計不是 1 代表營運者漏填。
--   7. 申請人（is_applicant）剛好一列，而且那一列的遮罩姓名必須與 p_holder_masked 相同（登記名義人只有一個來源）。
-- 錯誤一律 22023，訊息是給營運者看的。誰能呼叫：只有其他定義者函式。
-- 差異：每一列多讀四個鍵（registered_on、cause_occurred_on、registration_reason、registration_reason_other），
-- 照第 1 節的規則驗證，輸出的每一列多這四個鍵（沒填的是 null）。
-- 舊的輸入形狀（沒有這四個鍵）照舊通過，輸出多四個 null。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.normalize_ownership_roster(p_roster jsonb, p_holder_masked text) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  c_max_rows   constant integer := 50;
  v_today      date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_printed    date;
  v_type       text;
  v_rows       jsonb;
  v_n          integer;
  v_i          integer;
  v_el         jsonb;
  v_masked_arr text[] := '{}';
  v_seq_arr    text[] := '{}';
  v_num_arr    numeric[] := '{}';
  v_den_arr    numeric[] := '{}';
  v_app_arr    boolean[] := '{}';
  v_reg_arr    date[] := '{}';
  v_cause_arr  date[] := '{}';
  v_reason_arr text[] := '{}';
  v_other_arr  text[] := '{}';
  v_num        numeric;
  v_den        numeric;
  v_seq        text;
  v_app        boolean;
  v_reg        date;
  v_cause      date;
  v_reason     text;
  v_other      text;
  v_with_share integer := 0;
  v_applicants integer := 0;
  v_app_masked text;
  v_presumed   boolean := false;
  v_sum        numeric[];
  v_out        jsonb := '[]'::jsonb;
BEGIN
  IF p_roster IS NULL OR jsonb_typeof(p_roster) <> 'object' THEN
    RAISE EXCEPTION '所有權部必須是物件' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(p_roster -> 'printed_on') IS DISTINCT FROM 'string' OR (p_roster ->> 'printed_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION '列印日期必須是 YYYY-MM-DD' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_printed := (p_roster ->> 'printed_on')::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION '列印日期必須是有效的日期' USING ERRCODE = '22023';
  END;
  IF v_printed > v_today THEN
    RAISE EXCEPTION '列印日期不得晚於今天' USING ERRCODE = '22023';
  END IF;
  IF v_printed < DATE '1900-01-01' THEN
    RAISE EXCEPTION '列印日期不得早於 1900-01-01' USING ERRCODE = '22023';
  END IF;

  v_type := CASE WHEN jsonb_typeof(p_roster -> 'ownership_type') = 'string' THEN p_roster ->> 'ownership_type' END;
  IF v_type IS NULL OR v_type NOT IN ('sole', 'common', 'joint') THEN
    RAISE EXCEPTION '共有的類型必須是單獨所有、分別共有或公同共有' USING ERRCODE = '22023';
  END IF;

  v_rows := p_roster -> 'rows';
  IF jsonb_typeof(v_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(v_rows) < 1 OR jsonb_array_length(v_rows) > c_max_rows THEN
    RAISE EXCEPTION '所有權部必須有 1 到 % 列', c_max_rows USING ERRCODE = '22023';
  END IF;
  v_n := jsonb_array_length(v_rows);

  FOR v_i IN 1 .. v_n LOOP
    v_el := v_rows -> (v_i - 1);
    IF jsonb_typeof(v_el) <> 'object' THEN
      RAISE EXCEPTION '第 % 列必須是物件', v_i USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(v_el -> 'holder_masked') IS DISTINCT FROM 'string' OR NOT registry.holder_masked_acceptable(v_el ->> 'holder_masked') THEN
      RAISE EXCEPTION '第 % 列的登記名義人只填謄本上遮罩後的姓名，不得含證號，也不得為空或超過 40 字', v_i USING ERRCODE = '22023';
    END IF;
    v_masked_arr := array_append(v_masked_arr, btrim(v_el ->> 'holder_masked'));

    v_seq := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'registration_seq'), 'null') <> 'null' THEN
      IF jsonb_typeof(v_el -> 'registration_seq') <> 'string' OR (v_el ->> 'registration_seq') !~ '^[0-9]{4}$' THEN
        RAISE EXCEPTION '第 % 列的登記次序必須是 4 位數字', v_i USING ERRCODE = '22023';
      END IF;
      v_seq := v_el ->> 'registration_seq';
    END IF;
    v_seq_arr := array_append(v_seq_arr, v_seq);

    v_num := NULL;
    v_den := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'share_num'), 'null') <> 'null' OR coalesce(jsonb_typeof(v_el -> 'share_den'), 'null') <> 'null' THEN
      IF jsonb_typeof(v_el -> 'share_num') IS DISTINCT FROM 'number' OR jsonb_typeof(v_el -> 'share_den') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION '第 % 列的應有部分必須同時填分子與分母，兩者都是整數', v_i USING ERRCODE = '22023';
      END IF;
      v_num := (v_el -> 'share_num')::numeric;
      v_den := (v_el -> 'share_den')::numeric;
      IF v_num <> trunc(v_num) OR v_den <> trunc(v_den) OR v_num < 1 OR v_den < 1 OR v_num > v_den OR v_den > 999999 THEN
        RAISE EXCEPTION '第 % 列的應有部分必須是正整數，分子不得大於分母，分母不得超過六位數', v_i USING ERRCODE = '22023';
      END IF;
      v_with_share := v_with_share + 1;
    END IF;
    v_num_arr := array_append(v_num_arr, v_num);
    v_den_arr := array_append(v_den_arr, v_den);

    IF coalesce(jsonb_typeof(v_el -> 'is_applicant'), 'null') = 'null' THEN
      v_app := false;
    ELSIF jsonb_typeof(v_el -> 'is_applicant') = 'boolean' THEN
      v_app := (v_el ->> 'is_applicant')::boolean;
    ELSE
      RAISE EXCEPTION '第 % 列的申請人標記必須是布林值', v_i USING ERRCODE = '22023';
    END IF;
    v_app_arr := array_append(v_app_arr, v_app);
    IF v_app THEN
      v_applicants := v_applicants + 1;
      v_app_masked := v_masked_arr[v_i];
    END IF;

    -- 登記原因與兩個日期（MIL-237）。三項都可空：沒填就沒有鍵或是 null，空字串與空白不收。錯誤訊息不放使用者填的文字。
    v_reason := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'registration_reason'), 'null') <> 'null' THEN
      IF jsonb_typeof(v_el -> 'registration_reason') <> 'string' OR NOT registry.registration_reason_allowed(v_el ->> 'registration_reason') THEN
        RAISE EXCEPTION '第 % 列的登記原因必須是選單內的一項：買賣、贈與、繼承、分割繼承、拍賣、交換、信託、判決移轉、第一次登記、其他', v_i USING ERRCODE = '22023';
      END IF;
      v_reason := v_el ->> 'registration_reason';
    END IF;
    v_other := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'registration_reason_other'), 'null') <> 'null' THEN
      IF v_reason IS DISTINCT FROM '其他' THEN
        RAISE EXCEPTION '第 % 列的登記原因不是「其他」，不能填原因文字', v_i USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(v_el -> 'registration_reason_other') <> 'string' OR NOT registry.reason_other_acceptable(v_el ->> 'registration_reason_other') THEN
        RAISE EXCEPTION '第 % 列的原因文字不得含證號，也不得為空或超過 40 字', v_i USING ERRCODE = '22023';
      END IF;
      v_other := btrim(v_el ->> 'registration_reason_other');
    END IF;
    v_reg := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'registered_on'), 'null') <> 'null' THEN
      IF jsonb_typeof(v_el -> 'registered_on') <> 'string' OR (v_el ->> 'registered_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RAISE EXCEPTION '第 % 列的登記日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END IF;
      BEGIN
        v_reg := (v_el ->> 'registered_on')::date;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '第 % 列的登記日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END;
      IF v_reg < DATE '1900-01-01' THEN
        RAISE EXCEPTION '第 % 列的登記日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END IF;
      IF v_reg > v_printed THEN
        RAISE EXCEPTION '第 % 列的登記日期不得晚於列印日期', v_i USING ERRCODE = '22023';
      END IF;
    END IF;
    v_cause := NULL;
    IF coalesce(jsonb_typeof(v_el -> 'cause_occurred_on'), 'null') <> 'null' THEN
      IF jsonb_typeof(v_el -> 'cause_occurred_on') <> 'string' OR (v_el ->> 'cause_occurred_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
        RAISE EXCEPTION '第 % 列的原因發生日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END IF;
      BEGIN
        v_cause := (v_el ->> 'cause_occurred_on')::date;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '第 % 列的原因發生日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END;
      IF v_cause < DATE '1900-01-01' THEN
        RAISE EXCEPTION '第 % 列的原因發生日期必須是 1900-01-01 以後、YYYY-MM-DD 格式的有效日期', v_i USING ERRCODE = '22023';
      END IF;
      IF v_reg IS NOT NULL AND v_cause > v_reg THEN
        RAISE EXCEPTION '第 % 列的原因發生日期不得晚於登記日期', v_i USING ERRCODE = '22023';
      END IF;
      IF v_cause > v_printed THEN
        RAISE EXCEPTION '第 % 列的原因發生日期不得晚於列印日期', v_i USING ERRCODE = '22023';
      END IF;
    END IF;
    v_reg_arr := array_append(v_reg_arr, v_reg);
    v_cause_arr := array_append(v_cause_arr, v_cause);
    v_reason_arr := array_append(v_reason_arr, v_reason);
    v_other_arr := array_append(v_other_arr, v_other);
  END LOOP;

  IF v_applicants <> 1 THEN
    RAISE EXCEPTION '必須標出申請人是哪一列，而且只能標一列' USING ERRCODE = '22023';
  END IF;
  IF p_holder_masked IS NULL OR btrim(p_holder_masked) <> v_app_masked THEN
    RAISE EXCEPTION '申請人那一列的登記名義人必須與判定填的登記名義人相同' USING ERRCODE = '22023';
  END IF;

  IF v_type = 'sole' THEN
    IF v_n <> 1 THEN
      RAISE EXCEPTION '單獨所有只能有一列' USING ERRCODE = '22023';
    END IF;
    IF v_with_share = 1 AND (v_num_arr[1] <> 1 OR v_den_arr[1] <> 1) THEN
      RAISE EXCEPTION '單獨所有的應有部分必須是 1/1。謄本不是全部所有時，請改選分別共有' USING ERRCODE = '22023';
    END IF;
    v_num_arr[1] := 1;
    v_den_arr[1] := 1;
  ELSE
    IF v_n < 2 THEN
      RAISE EXCEPTION '分別共有與公同共有必須有兩列以上' USING ERRCODE = '22023';
    END IF;
    IF v_with_share NOT IN (0, v_n) THEN
      RAISE EXCEPTION '應有部分必須每一列都填，或全部不填（推定均等）' USING ERRCODE = '22023';
    END IF;
    IF v_with_share = 0 THEN
      v_presumed := true;
      FOR v_i IN 1 .. v_n LOOP
        v_num_arr[v_i] := 1;
        v_den_arr[v_i] := v_n;
      END LOOP;
    END IF;
    v_sum := registry.sum_fractions(v_num_arr, v_den_arr);
    IF v_sum[1] <> v_sum[2] THEN
      RAISE EXCEPTION '各列應有部分合計必須等於 1' USING ERRCODE = '22023';
    END IF;
  END IF;

  FOR v_i IN 1 .. v_n LOOP
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'row_no', v_i,
      'registration_seq', v_seq_arr[v_i],
      'holder_masked', v_masked_arr[v_i],
      'share_num', v_num_arr[v_i]::integer,
      'share_den', v_den_arr[v_i]::integer,
      'share_presumed', v_presumed,
      'is_applicant', v_app_arr[v_i],
      'registered_on', to_char(v_reg_arr[v_i], 'YYYY-MM-DD'),
      'cause_occurred_on', to_char(v_cause_arr[v_i], 'YYYY-MM-DD'),
      'registration_reason', v_reason_arr[v_i],
      'registration_reason_other', v_other_arr[v_i]));
  END LOOP;

  RETURN jsonb_build_object('printed_on', to_char(v_printed, 'YYYY-MM-DD'), 'ownership_type', v_type, 'rows', v_out);
END
$$;
REVOKE ALL ON FUNCTION registry.normalize_ownership_roster(jsonb, text) FROM PUBLIC;

-- 內部函式：寫一筆持有關係
-- 做什麼：
--   1. 找出這一列的所有權人：這個組織已認領、名稱與遮罩姓名相同的謄本來源所有權人，剛好一位時沿用，否則建立新的（來源是謄本，
--      自然人，名稱是遮罩姓名）並由這個組織認領。認領不給同意權。
--   2. 寫持有關係：方式取自所有權部的標頭，應有部分取自那一列。公同共有不記應有部分，改記潛在應有部分，依據記「未載明」。
--      起日取原因發生日期，沒有則登記日期，再沒有則今天（臺北日期，就是核對通過的日期）。
--   3. p_carried 為真時（所有權變更帶到新所有權部），同一個節點原本有效的持有關係先新增結束紀錄（superseded）。
-- 誰能呼叫：只有 record_ownership_roster、decide_ownership_check 與 decide_ownership_conflict。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 呼叫者必須已呼叫 ownership_key_lock，而且節點必須是 p_org_id 的已驗證節點。
CREATE FUNCTION registry.record_holding(
  p_roster_id text,
  p_row_no    integer,
  p_org_id    text,
  p_node_id   text,
  p_printed_on date,
  p_carried   boolean
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_head  registry.ownership_rosters;
  v_row   registry.ownership_roster_rows;
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_th    text;
  v_n     integer;
  v_id    bigint;
BEGIN
  SELECT r.* INTO v_head FROM registry.ownership_rosters r WHERE r.id = p_roster_id;
  SELECT w.* INTO v_row FROM registry.ownership_roster_rows w WHERE w.roster_id = p_roster_id AND w.row_no = p_row_no;
  IF v_head.id IS NULL OR v_row.roster_id IS NULL THEN
    RAISE EXCEPTION '持有關係必須出自已記錄的所有權部列' USING ERRCODE = '23503';
  END IF;

  IF p_carried THEN
    INSERT INTO registry.holding_endings (holding_id, ended_on, reason)
    SELECT h.id, v_today, 'superseded' FROM registry.live_holdings h WHERE h.node_id = p_node_id;
  END IF;

  SELECT min(c.titleholder_id), count(*)::integer INTO v_th, v_n
    FROM registry.titleholder_claims c
    JOIN registry.titleholders t ON t.id = c.titleholder_id AND t.source = 'transcript'
   WHERE c.org_id = p_org_id
     AND NOT EXISTS (SELECT 1 FROM registry.titleholder_merges m WHERE m.from_id = c.titleholder_id)
     AND (SELECT x.name FROM registry.titleholder_versions x WHERE x.titleholder_id = c.titleholder_id ORDER BY x.version_no DESC LIMIT 1) = v_row.holder_masked;
  IF v_n <> 1 THEN
    v_th := registry.new_ulid();
    INSERT INTO registry.titleholders (id, source) VALUES (v_th, 'transcript');
    PERFORM registry.append_titleholder_version(v_th, 'transcript', 'natural_person', v_row.holder_masked, NULL, NULL, NULL);
    INSERT INTO registry.titleholder_claims (titleholder_id, org_id, claimed_by) VALUES (v_th, p_org_id, NULL);
  END IF;

  INSERT INTO registry.holdings (titleholder_id, asset_id, mode, share_num, share_den, potential_num, potential_den, is_presumed, basis,
                                 started_on, roster_id, row_no, org_id, node_id, printed_on, carried)
  VALUES (v_th, v_head.anchor_id, v_head.ownership_type,
          CASE WHEN v_head.ownership_type = 'joint' THEN NULL ELSE v_row.share_num END,
          CASE WHEN v_head.ownership_type = 'joint' THEN NULL ELSE v_row.share_den END,
          CASE WHEN v_head.ownership_type = 'joint' THEN v_row.share_num END,
          CASE WHEN v_head.ownership_type = 'joint' THEN v_row.share_den END,
          v_row.share_presumed,
          CASE WHEN v_head.ownership_type = 'joint' THEN 'unspecified' END,
          coalesce(v_row.cause_occurred_on, v_row.registered_on, v_today),
          p_roster_id, p_row_no, p_org_id, p_node_id, p_printed_on, p_carried)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_holding(text, integer, text, text, date, boolean) FROM PUBLIC;

-- 節點失效（已驗證的鍵被刪掉）時，這個節點有效的持有關係新增結束紀錄。
CREATE FUNCTION registry.end_holdings_on_key_removal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  INSERT INTO registry.holding_endings (holding_id, ended_on, reason)
  SELECT h.id, (now() AT TIME ZONE 'Asia/Taipei')::date, 'node_lapsed' FROM registry.live_holdings h WHERE h.node_id = OLD.node_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.end_holdings_on_key_removal() FROM PUBLIC;

CREATE TRIGGER verified_ownership_keys_end_holdings AFTER DELETE ON registry.verified_ownership_keys
  FOR EACH ROW EXECUTE FUNCTION registry.end_holdings_on_key_removal();

-- 內部函式：寫入與草稿
-- 寫一份所有權部：標頭、各列、申請人那一列的對應。p_roster 必須是 normalize_ownership_roster 的輸出。
-- p_roster_id 由呼叫端提供（判定的編號）。節點必須是呼叫者組織自己的已驗證節點。
-- 結構與合計由延遲的觸發器在交易結束時再檢查一次。
-- 內部函式：記錄所有權部
--   1. 所有權部記在存續的錨點（p_anchor_id 必須是合併鏈的最後一個，也就是 anchor_survivor(p_anchor_id) = p_anchor_id）。
--      節點的錨點只要與 p_anchor_id 有同一個存續錨點。規則 1 的節點就在 p_anchor_id 上，規則 3 的申請人在併入之後也是。
--   2. 多一個參數 p_stamp_link_date：為真時，申請人那一筆對應寫下這份謄本自己的列印日期（printed_on）。
--      規則 3 的申請人讀到自己謄本的日期，與他的所有權部標頭相同。規則 1 不填。
-- p_roster 必須是 normalize_ownership_roster 的輸出。節點必須是呼叫者組織自己的已驗證節點。
-- 寫的表只有 registry 的所有權部四張表之三（標頭、列、對應）。
-- 每一列另有四個欄位，值取自 p_roster（normalize_ownership_roster 的輸出，或舊草稿，舊草稿沒有新鍵時是 NULL）。
-- 登記日期與原因發生日期不得晚於標頭的列印日期，表的 CHECK 看不到標頭，所以這裡再擋一次。
-- 誰能呼叫：只有 decide_ownership_check 與 decide_ownership_conflict。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.record_ownership_roster(
  p_roster_id       text,
  p_anchor_id       text,
  p_node_id         text,
  p_org_id          text,
  p_submission_id   text,
  p_roster          jsonb,
  p_operator        text,
  p_stamp_link_date boolean DEFAULT false
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_el        jsonb;
  v_applicant integer;
  v_printed   date := (p_roster ->> 'printed_on')::date;
BEGIN
  IF registry.anchor_survivor(p_anchor_id) IS DISTINCT FROM p_anchor_id THEN
    RAISE EXCEPTION '所有權部只能記在存續的錨點' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM org.ownership_nodes n
     WHERE n.id = p_node_id AND n.org_id = p_org_id AND n.status = 'verified'
       AND registry.anchor_survivor(n.anchor_id) = p_anchor_id
  ) THEN
    RAISE EXCEPTION '所有權部只能記在呼叫者組織自己的已驗證節點上' USING ERRCODE = '55000';
  END IF;

  INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
  VALUES (p_roster_id, p_anchor_id, p_roster ->> 'ownership_type', (p_roster ->> 'printed_on')::date,
          jsonb_array_length(p_roster -> 'rows'), p_node_id, p_submission_id, p_operator);

  FOR v_el IN SELECT e FROM jsonb_array_elements(p_roster -> 'rows') AS e LOOP
    -- 登記日期不得晚於標頭的列印日期（表的 CHECK 看不到標頭）。normalize_ownership_roster 已檢查過，這裡再擋一次，
    -- 讓之後直接呼叫本函式的票（例如個案決定落地）也繞不過。沒有新鍵的舊草稿是 NULL，照舊通過。
    IF (v_el ->> 'registered_on')::date > v_printed OR (v_el ->> 'cause_occurred_on')::date > v_printed THEN
      RAISE EXCEPTION '登記日期與原因發生日期不得晚於列印日期' USING ERRCODE = '22023';
    END IF;
    INSERT INTO registry.ownership_roster_rows (roster_id, row_no, registration_seq, holder_masked, share_num, share_den, share_presumed,
                                                registered_on, cause_occurred_on, registration_reason, registration_reason_other)
    VALUES (p_roster_id, (v_el ->> 'row_no')::integer, v_el ->> 'registration_seq', v_el ->> 'holder_masked',
            (v_el ->> 'share_num')::integer, (v_el ->> 'share_den')::integer, (v_el ->> 'share_presumed')::boolean,
            (v_el ->> 'registered_on')::date, (v_el ->> 'cause_occurred_on')::date, v_el ->> 'registration_reason', v_el ->> 'registration_reason_other');
    IF (v_el ->> 'is_applicant')::boolean THEN
      v_applicant := (v_el ->> 'row_no')::integer;
    END IF;
  END LOOP;

  PERFORM registry.record_holding(p_roster_id, v_applicant, p_org_id, p_node_id,
                                  CASE WHEN p_stamp_link_date THEN (p_roster ->> 'printed_on')::date END, false);

  RETURN p_roster_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_roster(text, text, text, text, text, jsonb, text, boolean) FROM PUBLIC;

-- 讀取：屋主與其他已核對的所有權人
-- 誰能呼叫：app_rw，在組織脈絡內。回傳一份所有權部的所有列（一列一筆，標頭欄位每列重複）。
-- 全部成立才回資料，否則回 0 列（與單位不存在逐位元相同，不丟不同的錯誤）：
--   1. 呼叫者組織有物件指向這個單位（org.properties 的 RLS 生效）。
--   2. 沿合併鏈走，鏈上有呼叫者組織自己的已核對（verified）節點，而且存續錨點已成立（org.ownership_nodes 的 RLS 生效）。
--      這一條擋代管與包租業者：他們的營運資料列也指向物件，但在這個物件上沒有已核對的節點。
-- 回傳：類型、列印日期、列數、每列的登記次序、遮罩姓名、應有部分（分子與分母）、是否為推定、is_mine。
--   is_mine 只代表「這一列對應到呼叫者的組織」。不回任何組織、節點、送件或營運者的 ID，
--   也不回別的列有沒有對應到平台上的組織：沒有對應的列與別人對應的列，回應完全相同（is_mine 都是 false）。
--   不回 recorded_at 與 recorded_by。
-- 沒有所有權部的已核對物件回固定形狀：單獨所有、一列、1/1、遮罩姓名取自呼叫者自己的節點、
--   is_mine 為真、printed_on 為 NULL、recorded 為 false。
-- 同一個鏈上有多份所有權部時取列印日期最新的一份（同日取較晚寫入的），呼叫者有活的對應時以下面的規則為準。
-- is_mine 只算活的節點的對應。
-- 活的節點是指在 verified_ownership_keys 有列。同一個組織失效後重新核對，舊節點留下的對應不再算成他的那一列。
-- 加入為共有人的組織沿合併鏈讀到存續物件的那一份所有權部，每一列的 is_mine 照對應算：他自己那一列是 true。
-- printed_on：呼叫者自己活的對應有列印日期時回它（加入的共有人，是他自己謄本的日期），否則回所有權部的。
--   先成立的一方的對應沒有這個欄位，所以他的回應不會變。
-- 先成立的一方的回應在別人加入前後逐位元相同：他的那一列還是 true，其他列還是 false。
-- 兩個規則：
--   1. 讀哪一份：呼叫者有活的對應（帶過來的也算）的最新一份。沒有時讀合併鏈上最新的一份（例如營運者決定並存的一方）。
--      所以規則 3 之後，留下來的共有人讀到最新核對過的遮罩名單。
--   2. printed_on：呼叫者在這一份的活的對應有自己的列印日期就回它（加入的共有人，是他自己謄本的日期）。
--      對應不是帶過來的而且沒有自己的日期（第一位成立的人）回所有權部的日期。對應是帶過來的回 NULL。
--      為什麼：別人謄本的列印日期不得給留下來的共有人，他會推知有人最近交了謄本。
-- is_mine 只算活的節點的對應。
--   任何欄位都不回組織或節點的 ID。依據見 ADR-0031 的 2026-11-29 補充。
-- 四欄（登記日期、原因發生日期、登記原因、原因文字）只在這一列是呼叫者自己的、而且對應不是帶過來的時候回值，其他一律 NULL：
--   1. 其他共有人的列回 NULL：登記日期是別人取得的日期，登記原因（贈與、繼承、拍賣）是別人的私事。
--      法規沒有要求共有人之間共用這幾項（2026-11-29 的決定，MIL-237 的 L1）。不靠畫面藏。
--   2. 對應是帶過來的（規則 3 之後留下來的共有人）回 NULL，連自己那一列也是：
--      那一列的值是營運者從別人的謄本抄的，值有變化就讓他推知有人交了新謄本。與列印日期的處理相同。
-- 任何欄位都不回組織或節點的 ID。
-- 沒有所有權部的已核對物件（「單獨所有，未記錄」）四欄是 NULL。
CREATE FUNCTION registry.get_ownership_roster(p_unit_id text)
RETURNS TABLE (
  ownership_type   text,
  printed_on       date,
  recorded         boolean,
  row_count        integer,
  row_no           integer,
  registration_seq text,
  holder_masked    text,
  share_num        integer,
  share_den        integer,
  share_presumed   boolean,
  is_mine          boolean,
  registered_on             date,
  cause_occurred_on         date,
  registration_reason       text,
  registration_reason_other text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE own AS (
    SELECT a.id AS anchor_id, a.merged_into_id
      FROM registry.rental_units u
      JOIN registry.anchors a ON a.id = u.anchor_id
     WHERE u.id = p_unit_id
       AND EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = u.id)
  ),
  chain (id, merged_into_id, depth) AS (
    SELECT o.anchor_id, o.merged_into_id, 0 FROM own o
    UNION ALL
    SELECT n.id, n.merged_into_id, c.depth + 1
      FROM chain c
      JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  ),
  mine AS (
    SELECT n.holder_masked
      FROM org.ownership_nodes n
     WHERE n.status = 'verified'
       AND n.anchor_id IN (SELECT ch.id FROM chain ch)
       AND registry.anchor_established((SELECT o.anchor_id FROM own o))
     ORDER BY n.checked_at DESC, n.id
     LIMIT 1
  ),
  ranked AS (
    SELECT r.id, r.ownership_type, r.printed_on, r.row_count, r.recorded_at,
           CASE WHEN EXISTS (SELECT 1 FROM registry.live_holdings k
                               JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                              WHERE k.roster_id = r.id AND k.org_id = nullif(current_setting('app.org_id', true), ''))
                THEN 0 ELSE 1 END AS link_rank
      FROM registry.ownership_rosters r
     WHERE r.anchor_id IN (SELECT ch.id FROM chain ch)
       AND EXISTS (SELECT 1 FROM mine)
  ),
  latest AS (
    SELECT d.id, d.ownership_type, d.printed_on, d.row_count
      FROM ranked d
     ORDER BY d.link_rank, d.printed_on DESC, d.recorded_at DESC, d.id DESC
     LIMIT 1
  )
  SELECT t.ownership_type, t.printed_on, true, t.row_count, t.row_no, t.registration_seq, t.holder_masked,
         t.share_num, t.share_den, t.share_presumed, t.is_mine,
         CASE WHEN t.is_mine AND NOT t.viewer_carried THEN t.registered_on END,
         CASE WHEN t.is_mine AND NOT t.viewer_carried THEN t.cause_occurred_on END,
         CASE WHEN t.is_mine AND NOT t.viewer_carried THEN t.registration_reason END,
         CASE WHEN t.is_mine AND NOT t.viewer_carried THEN t.registration_reason_other END
    FROM (
      SELECT l.ownership_type,
             CASE
               WHEN EXISTS (SELECT 1 FROM registry.live_holdings k
                              JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                             WHERE k.roster_id = l.id AND k.carried
                               AND k.org_id = nullif(current_setting('app.org_id', true), '')) THEN NULL::date
               ELSE coalesce(
                 (SELECT k.printed_on FROM registry.live_holdings k
                    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                   WHERE k.roster_id = l.id AND k.printed_on IS NOT NULL
                     AND k.org_id = nullif(current_setting('app.org_id', true), '')
                   ORDER BY k.linked_at DESC, k.node_id LIMIT 1),
                 l.printed_on)
             END AS printed_on,
             l.row_count, w.row_no, w.registration_seq, w.holder_masked,
             w.share_num, w.share_den, w.share_presumed,
             EXISTS (
               SELECT 1 FROM registry.live_holdings k
                 JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                WHERE k.roster_id = l.id AND k.row_no = w.row_no AND k.org_id = nullif(current_setting('app.org_id', true), '')) AS is_mine,
             EXISTS (
               SELECT 1 FROM registry.live_holdings k
                 JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                WHERE k.roster_id = l.id AND k.carried AND k.org_id = nullif(current_setting('app.org_id', true), '')) AS viewer_carried,
             w.registered_on, w.cause_occurred_on, w.registration_reason, w.registration_reason_other
        FROM latest l
        JOIN registry.ownership_roster_rows w ON w.roster_id = l.id
    ) t
  UNION ALL
  SELECT 'sole'::text, NULL::date, false, 1, 1, NULL::text, m.holder_masked, 1, 1, false, true,
         NULL::date, NULL::date, NULL::text, NULL::text
    FROM mine m
   WHERE NOT EXISTS (SELECT 1 FROM latest)
  ORDER BY 5
$$;
REVOKE ALL ON FUNCTION registry.get_ownership_roster(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_ownership_roster(text) TO app_rw;

-- 讀取：平台營運者
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 ownership_review_item 相同。
-- 輸入審核項目。回已記錄的所有權部（status = recorded），或被個案擋住時的草稿（status = draft）。都沒有回 NULL。
-- 回傳 jsonb：{ status, ownership_type, printed_on, rows: [{ row_no, registration_seq, holder_masked, share_num, share_den,
--   share_presumed, is_applicant }] }。is_applicant 是申請人那一列。不回任何組織或節點的 ID。
-- 為什麼營運者能看：遮罩姓名是營運者自己照謄本填的，審核台需要顯示核對的結果。
-- 項目的節點是加入為共有人的（沒有自己那一份所有權部）時，
-- 回它加入的那一份，status 是 recorded，is_applicant 標出它的那一列。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡。
-- 每一列多四個鍵：registered_on、cause_occurred_on（YYYY-MM-DD 或 null）、registration_reason、
-- registration_reason_other（文字或 null）。營運者本來就看得到整份謄本，所以每一列都回。草稿的列沒有新鍵時補成 null。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator）。
CREATE FUNCTION registry.ownership_roster_for_item(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_item   registry.review_items;
  v_roster registry.ownership_rosters;
  v_draft  jsonb;
BEGIN
  PERFORM registry.assert_operator();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT r.* INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.source_node_id = v_item.subject_id AND r.source_submission_id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    SELECT r.* INTO v_roster
      FROM registry.ownership_rosters r
      JOIN registry.holdings k ON k.roster_id = r.id
     WHERE k.node_id = v_item.subject_id
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
  END IF;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'recorded',
      'ownership_type', v_roster.ownership_type,
      'printed_on', to_char(v_roster.printed_on, 'YYYY-MM-DD'),
      'rows', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'row_no', w.row_no, 'registration_seq', w.registration_seq, 'holder_masked', w.holder_masked,
                 'share_num', w.share_num, 'share_den', w.share_den, 'share_presumed', w.share_presumed,
                 'registered_on', to_char(w.registered_on, 'YYYY-MM-DD'), 'cause_occurred_on', to_char(w.cause_occurred_on, 'YYYY-MM-DD'),
                 'registration_reason', w.registration_reason, 'registration_reason_other', w.registration_reason_other,
                 'is_applicant', EXISTS (SELECT 1 FROM registry.holdings k
                                          WHERE k.roster_id = w.roster_id AND k.row_no = w.row_no AND k.node_id = v_item.subject_id))
               ORDER BY w.row_no), '[]'::jsonb)
          FROM registry.ownership_roster_rows w WHERE w.roster_id = v_roster.id));
  END IF;

  SELECT d.roster INTO v_draft
    FROM registry.ownership_roster_drafts d
    JOIN registry.ownership_conflicts c ON c.id = d.conflict_id
   WHERE c.item_id = p_item_id;
  IF FOUND THEN
    -- 草稿的列在本功能之前沒有四個新鍵。補成 null，讓回傳的形狀與已記錄的所有權部相同。
    RETURN jsonb_build_object('status', 'draft') || jsonb_set(v_draft, '{rows}', (
      SELECT coalesce(jsonb_agg(
               e.value || jsonb_build_object(
                 'registered_on', e.value -> 'registered_on', 'cause_occurred_on', e.value -> 'cause_occurred_on',
                 'registration_reason', e.value -> 'registration_reason', 'registration_reason_other', e.value -> 'registration_reason_other')
               ORDER BY e.ord), '[]'::jsonb)
        FROM jsonb_array_elements(v_draft -> 'rows') WITH ORDINALITY AS e(value, ord)));
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_roster_for_item(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.ownership_roster_for_item(text) TO app_rw;

-- ============================================================================
-- 核對通過時的結果判定與加入為共有人（MIL-225 資料段一，spec MIL-220，ADR-0025、ADR-0028、ADR-0031）。
--
-- 四條規則（spec 第 119 到 123 行）：
--   1. 沒有已成立的物件：物件成立。
--   2. 有已成立的物件，新謄本的所有權部與既有的相同，而且申請人的那一列沒有人：加入為共有人。
--   3. 新謄本比較新而且不同：所有權變更。這一節還不處理，流程當成規則 4。
--   4. 其他情況：開個案。
--
--
-- 不洩漏（ADR-0028 決議 1）：
--   1. 加入共有人時，先成立的一方什麼都收不到。他的所有回應在加入前後逐位元相同。
--   2. 加入的一方收到與規則 1 相同的成立通知。decide_ownership_check 的回傳形狀相同。
--   3. 預覽與偵測都在平台脈絡。不進登錄方的組織，所以登錄方的鏈不會多一筆營運者存取事件。
--   4. 任何讀取函式都不回組織或節點的 ID。對應只回 is_mine。

-- 內部函式：錨點沿合併鏈走到存續的錨點
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表。
CREATE FUNCTION registry.anchor_survivor(p_anchor_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  WITH RECURSIVE chain (id, merged_into_id, depth) AS (
    SELECT a.id, a.merged_into_id, 0 FROM registry.anchors a WHERE a.id = p_anchor_id
    UNION ALL
    SELECT n.id, n.merged_into_id, c.depth + 1
      FROM chain c JOIN registry.anchors n ON n.id = c.merged_into_id
     WHERE c.depth < 10
  )
  SELECT ch.id FROM chain ch ORDER BY ch.depth DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.anchor_survivor(text) FROM PUBLIC;

-- 內部函式：一個錨點併入存續的錨點
-- 只改錨點：狀態轉 merged，merged_into_id 指向存續的錨點。被合併的 ID 持續有效，所有讀取函式都沿錨點的合併鏈走到存續的錨點。
-- 和 decide_ownership_conflict 不同，這裡不改租賃單位。原因：
--   1. 租賃單位的狀態會出現在加入的一方自己的物件詳情（unit.status）。轉成 merged 會讓它與規則 1 不同，
--      加入的一方因此看得出「這個物件已經有別人」。
--   2. 申請頁的單位選單只收 active 的單位（src/lib/mandate-requests/view.ts）。轉成 merged 會讓加入的一方不能對這個物件送委託管理申請。
-- 所有權部、物件成立與對應都只走錨點的合併鏈，不需要單位的合併。
-- 已經合併過的錨點不動。不寫成立時間。
-- 誰能呼叫：只有 decide_ownership_check。呼叫者必須已呼叫 ownership_key_lock。
CREATE FUNCTION registry.merge_anchor_into_survivor(p_anchor_id text, p_survivor_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF p_anchor_id = p_survivor_id THEN
    RETURN;
  END IF;
  IF (SELECT a.merged_into_id FROM registry.anchors a WHERE a.id = p_anchor_id) IS NOT NULL THEN
    RETURN;
  END IF;
  UPDATE registry.anchors a SET status = 'merged', merged_into_id = p_survivor_id, updated_at = now() WHERE a.id = p_anchor_id;
END
$$;
REVOKE ALL ON FUNCTION registry.merge_anchor_into_survivor(text, text) FROM PUBLIC;

CREATE INDEX holdings_by_row ON registry.holdings (roster_id, row_no);
CREATE INDEX holdings_by_node ON registry.holdings (node_id);
CREATE INDEX holdings_by_asset ON registry.holdings (asset_id);

-- 誰能觸發：任何對這張表的 INSERT。app_rw 沒有這張表的權限，實際只有定義者函式與 app_owner。
-- 檢查兩件事，違反時丟 23505：
--   1. 這一列已有別的活的對應。
--   2. 這個組織在這份所有權部已有別的活的對應。
-- 為什麼：兩個共有人不能對應同一列，一個組織也不能佔兩列。呼叫者必須已呼叫 ownership_key_lock，兩個交易才不會同時通過檢查。
CREATE FUNCTION registry.guard_holding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM registry.live_holdings k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = NEW.roster_id AND k.row_no = NEW.row_no AND k.node_id <> NEW.node_id
  ) THEN
    RAISE EXCEPTION '這一列已有活的對應，不能再對應另一個節點' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM registry.live_holdings k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = NEW.roster_id AND k.org_id = NEW.org_id AND k.node_id <> NEW.node_id
  ) THEN
    RAISE EXCEPTION '這個組織在這份所有權部已有活的對應，不能再對應另一列' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_holding() FROM PUBLIC;

CREATE TRIGGER holdings_guard BEFORE INSERT ON registry.holdings
  FOR EACH ROW EXECUTE FUNCTION registry.guard_holding();

CREATE UNIQUE INDEX verified_ownership_keys_one_per_key
  ON registry.verified_ownership_keys (city_code, town_code, section_code, building_no, sub_no)
  WHERE coexist_conflict_id IS NULL AND coexist_roster_id IS NULL;

-- 守門觸發器。
--   1. 沒有任何標記的列才檢查「這個鍵已有別的列」。
--   2. 有 coexist_roster_id 的列，必須指向一份所有權部，而且那份所有權部的錨點與這一列的鍵相同。已有的標記不得修改。
CREATE FUNCTION registry.guard_verified_ownership_key() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.node_id <> OLD.node_id OR NEW.org_id <> OLD.org_id OR NEW.anchor_id <> OLD.anchor_id
       OR NEW.city_code <> OLD.city_code OR NEW.town_code <> OLD.town_code OR NEW.section_code <> OLD.section_code
       OR NEW.building_no <> OLD.building_no OR NEW.sub_no <> OLD.sub_no THEN
      RAISE EXCEPTION '已驗證的鍵不得修改身分與鍵';
    END IF;
    IF OLD.coexist_conflict_id IS NOT NULL AND NEW.coexist_conflict_id IS DISTINCT FROM OLD.coexist_conflict_id THEN
      RAISE EXCEPTION '並存的標記不得修改';
    END IF;
    IF OLD.coexist_roster_id IS NOT NULL AND NEW.coexist_roster_id IS DISTINCT FROM OLD.coexist_roster_id THEN
      RAISE EXCEPTION '並存的標記不得修改';
    END IF;
  END IF;

  IF NEW.coexist_conflict_id IS NULL AND NEW.coexist_roster_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> NEW.node_id
         AND v.city_code = NEW.city_code AND v.town_code = NEW.town_code AND v.section_code = NEW.section_code
         AND v.building_no = NEW.building_no AND v.sub_no = NEW.sub_no
    ) THEN
      RAISE EXCEPTION '這個鍵已有其他已驗證的節點，必須有營運者的並存決定' USING ERRCODE = '23505';
    END IF;
  ELSIF NEW.coexist_conflict_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM registry.ownership_conflicts c
       WHERE c.id = NEW.coexist_conflict_id AND c.decision = 'coexist'
         AND c.city_code = NEW.city_code AND c.town_code = NEW.town_code AND c.section_code = NEW.section_code
         AND c.building_no = NEW.building_no AND c.sub_no = NEW.sub_no
    ) THEN
      RAISE EXCEPTION '並存的標記必須指向鍵相同、決定為並存的衝突個案' USING ERRCODE = '23514';
    END IF;
  ELSIF NOT EXISTS (
    SELECT 1 FROM registry.ownership_rosters r
      JOIN registry.anchors a ON a.id = r.anchor_id
     WHERE r.id = NEW.coexist_roster_id
       AND a.city_code = NEW.city_code AND a.town_code = NEW.town_code AND a.section_code = NEW.section_code
       AND a.building_no = NEW.building_no AND a.sub_no = NEW.sub_no
  ) THEN
    RAISE EXCEPTION '並存的標記必須指向一份所有權部，而且它的錨點與這一列的鍵相同' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_verified_ownership_key() FROM PUBLIC;

-- ============================================================================
-- 所有權變更（MIL-225 資料段二，spec MIL-220 規則 3，ADR-0025、ADR-0028、ADR-0031）。
--
-- 規則 3：新謄本的列印日期比較新，而且內容與既有的所有權部不同，平台換成新的所有權部。
-- 例：王先生與弟弟各持有二分之一，弟弟把他的二分之一賣給陳先生。陳先生送新的謄本，所有權部寫王先生與陳先生。
--   營運者按下通過並再確認一次之後：物件的所有權部換成新的，陳先生成為共有人，弟弟的節點失效並收到固定文字的通知，王先生不受影響。
--
--
-- 不洩漏（ADR-0028 決議 1，story 24，ADR-0031 的 2026-11-29 補充）：
--   1. 留下來的共有人（王先生）讀到最新核對過的遮罩名單（民法第 820 條的同意以登記為準，個資法第 11 條第 1 項要求資料正確）。
--      所以陳先生通過之後，王先生的所有權部回應會變：列是新的遮罩名單，is_mine 仍標在他自己那一列。
--      但不得讓他推知有人交了謄本：列印日期回 NULL（對應是 carried），不回誰交的、何時交的、任何組織或節點的 ID。
--      其他回應（物件列表、物件詳情、通知、稽核鏈）在陳先生通過前後逐位元相同。
--   2. 王先生收不到任何通知，他的組織沒有任何寫入，他的鏈沒有任何新事件。
--   3. 陳先生讀到自己謄本的內容與列印日期。他的回應與「同樣輸入、規則 1 自己成立」逐位元相同。
--   4. 失效的一方收到固定文字的通知，不提到任何人。
--   5. 預覽與偵測都在平台脈絡，不寫任何組織的鏈。

-- 延遲檢查：直接 SQL 也繞不過
-- 交易結束時檢查一份所有權部：列數與標頭相符且連續，類型與列數相符，單獨所有是 1/1，其餘各列合計等於 1。
-- p_require_link 為真時（標頭新增時）還要檢查剛好有一筆「不是帶過來的」對應。之後補對應不會再觸發標頭的檢查。
-- 誰能呼叫：只有觸發器。SECURITY DEFINER：延遲到交易結束才執行，不受當時的角色影響。
-- 延遲檢查：標頭新增時剛好一筆「不是帶過來的」對應
-- p_require_link 為真時，數的是 carried = false 的對應。
-- 規則 3 的新所有權部有申請人那一筆，加上舊所有權部帶過來的若干筆。
-- 誰能呼叫：只有觸發器。
CREATE FUNCTION registry.assert_ownership_roster_valid(p_roster_id text, p_require_link boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_h     registry.ownership_rosters;
  v_n     integer;
  v_min   integer;
  v_max   integer;
  v_nums  numeric[];
  v_dens  numeric[];
  v_sum   numeric[];
  v_links integer;
BEGIN
  SELECT r.* INTO v_h FROM registry.ownership_rosters r WHERE r.id = p_roster_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), min(w.row_no), max(w.row_no), array_agg(w.share_num::numeric ORDER BY w.row_no), array_agg(w.share_den::numeric ORDER BY w.row_no)
    INTO v_n, v_min, v_max, v_nums, v_dens
    FROM registry.ownership_roster_rows w WHERE w.roster_id = p_roster_id;
  IF v_n <> v_h.row_count OR v_min IS DISTINCT FROM 1 OR v_max IS DISTINCT FROM v_n THEN
    RAISE EXCEPTION '所有權部的列數與標頭不符，或列次序不連續' USING ERRCODE = '23514';
  END IF;
  IF v_h.ownership_type = 'sole' THEN
    IF v_n <> 1 OR v_nums[1] <> 1 OR v_dens[1] <> 1 THEN
      RAISE EXCEPTION '單獨所有只能有一列，而且應有部分是 1/1' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF v_n < 2 THEN
      RAISE EXCEPTION '分別共有與公同共有必須有兩列以上' USING ERRCODE = '23514';
    END IF;
    v_sum := registry.sum_fractions(v_nums, v_dens);
    IF v_sum[1] <> v_sum[2] THEN
      RAISE EXCEPTION '各列應有部分合計必須等於 1' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF p_require_link THEN
    SELECT count(*) INTO v_links FROM registry.holdings k WHERE k.roster_id = p_roster_id AND NOT k.carried;
    IF v_links <> 1 THEN
      RAISE EXCEPTION '新的所有權部必須剛好對應一列（申請人那一列）' USING ERRCODE = '23514';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.assert_ownership_roster_valid(text, boolean) FROM PUBLIC;

-- 內部函式：規則 3 的列對應與誰失效
-- 輸入：舊的所有權部（存續錨點上列印日期最新的一份）、申請人的組織、鍵、申請人填的新所有權部（normalize_ownership_roster 的輸出）。
-- 回傳多列 (kind, node_id, org_id, anchor_id, old_row_no, new_row_no)：
--   carry      舊所有權部的 old_row_no 有活的對應，新所有權部的 new_row_no 找得到同一個人。對應帶到新所有權部。
--   lapse      舊所有權部的 old_row_no 有活的對應，新所有權部找不到那一列。那個節點失效。
--   ambiguous  無法分辨。只回這一列，其他欄位是 NULL。呼叫者必須改開個案（規則 4），什麼都不寫。
-- 對應的做法：用遮罩姓名加登記次序。應有部分不比，持分變了人還在。
-- 活的對應：對應的節點在 verified_ownership_keys 有列。已失效的節點留下的對應不算。
-- 無法分辨（五種，與 TypeScript 的 planOwnershipChange 逐項相同）：
--   1. 別的組織在這個鍵有已驗證的節點，卻在舊所有權部沒有對應（例如營運者決定並存的一方）。
--   2. 申請人的組織在舊所有權部已有活的對應。
--   3. 新所有權部沒有申請人那一列。
--   4. 新所有權部的一列對到舊的多列，或多列對到舊的同一列。
--   5. 申請人的列對到舊所有權部的一列，而那一列已有活的對應。
-- 不讀組織表，不寫任何表。呼叫者必須已呼叫 ownership_key_lock。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.ownership_change_plan(
  p_roster_id text,
  p_org_id    text,
  p_city      text,
  p_town      text,
  p_section   text,
  p_building  text,
  p_sub       text,
  p_roster    jsonb
) RETURNS TABLE (kind text, node_id text, org_id text, anchor_id text, old_row_no integer, new_row_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id <> p_org_id
       AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section AND v.building_no = p_building AND v.sub_no = p_sub
       AND NOT EXISTS (SELECT 1 FROM registry.holdings k WHERE k.roster_id = p_roster_id AND k.node_id = v.node_id)
  ) OR EXISTS (
    SELECT 1 FROM registry.live_holdings k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = p_roster_id AND k.org_id = p_org_id
  ) THEN
    RETURN QUERY SELECT 'ambiguous'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  RETURN QUERY
  WITH nr AS (
    SELECT (e.value ->> 'row_no')::integer AS row_no, e.value ->> 'holder_masked' AS holder_masked, e.value ->> 'registration_seq' AS registration_seq,
           coalesce((e.value ->> 'is_applicant')::boolean, false) AS is_applicant
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
  ),
  m AS (
    SELECT nr.row_no AS new_no, w.row_no AS old_no, nr.is_applicant
      FROM nr
      JOIN registry.ownership_roster_rows w
        ON w.roster_id = p_roster_id AND w.holder_masked = nr.holder_masked AND w.registration_seq IS NOT DISTINCT FROM nr.registration_seq
  ),
  lk AS (
    SELECT k.row_no, k.node_id, k.org_id, v.anchor_id
      FROM registry.live_holdings k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = p_roster_id
  ),
  bad AS (
    SELECT (
      NOT EXISTS (SELECT 1 FROM nr WHERE nr.is_applicant)
      OR EXISTS (SELECT 1 FROM m GROUP BY m.new_no HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM m GROUP BY m.old_no HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM m JOIN lk ON lk.row_no = m.old_no WHERE m.is_applicant)
    ) AS ambiguous
  )
  SELECT 'ambiguous'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::integer FROM bad WHERE bad.ambiguous
  UNION ALL
  SELECT 'carry'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, m.new_no
    FROM lk JOIN m ON m.old_no = lk.row_no CROSS JOIN bad WHERE NOT bad.ambiguous
  UNION ALL
  SELECT 'lapse'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, NULL::integer
    FROM lk CROSS JOIN bad WHERE NOT bad.ambiguous AND NOT EXISTS (SELECT 1 FROM m WHERE m.old_no = lk.row_no)
  ORDER BY 1, 2;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_change_plan(text, text, text, text, text, text, text, jsonb) FROM PUBLIC;

SET LOCAL ROLE audit_owner;

-- 稽核：平台鏈的所有權變更事件
-- 與 audit.append_platform_ownership_conflict 相同的做法：audit.append 的鏈由 app.org_id 決定，
-- 營運者在組織脈絡寫不到平台鏈，這裡開一個窄的入口，只給下面的定義者函式使用。
-- 誰能呼叫：只有 app_owner。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 寫什麼：只收一個固定動作 ownership.change.apply。行為者是營運者。物件是新的所有權部。payload 由呼叫的函式組，只放失效的節點數。
--   不放組織名稱、組織 ID、節點 ID 與遮罩姓名。
-- 鎖的順序：先寫組織鏈，最後寫平台鏈。
CREATE FUNCTION audit.append_platform_ownership_change(p_operator text, p_roster_id text, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.is_platform;
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法寫入平台鏈';
  END IF;
  PERFORM audit.write_event(
    v_platform, CASE WHEN p_operator IS NULL THEN 'system' ELSE 'operator' END, p_operator,
    'ownership.change.apply', 'ownership_roster', p_roster_id, coalesce(p_payload, '{}'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION audit.append_platform_ownership_change(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.append_platform_ownership_change(text, text, jsonb) TO app_owner;

-- 先鎖平台鏈，不寫任何事件。誰能呼叫：只有 app_owner。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 為什麼：平台脈絡的交易（偵測、預覽）進入時就寫了平台鏈的存取事件，所以它們先拿平台鏈的鎖，再等同一個鍵的建議鎖。
--   所有權變更的判定在鍵的鎖內才寫平台鏈。如果它先拿鍵的鎖再等平台鏈，就與上面那些交易互相等待，資料庫回死結。
--   所以確認後的所有權變更判定，在取鍵的鎖之前先呼叫這個函式：鎖的順序固定是「平台鏈，再鍵」，與偵測和預覽相同。
-- 鎖的方式與 audit.write_event 相同（鏈頭的資料列 FOR UPDATE，提交或回滾時放掉）。
CREATE FUNCTION audit.lock_platform_chain() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_platform text;
BEGIN
  SELECT o.id INTO v_platform FROM control.orgs o WHERE o.is_platform;
  IF v_platform IS NULL THEN
    RAISE EXCEPTION '找不到平台組織，無法鎖平台鏈';
  END IF;
  INSERT INTO audit.chain_heads (chain_id, seq, head_hash, updated_at)
  VALUES (v_platform, 0, repeat('0', 64), clock_timestamp())
  ON CONFLICT (chain_id) DO NOTHING;
  PERFORM 1 FROM audit.chain_heads h WHERE h.chain_id = v_platform FOR UPDATE;
END
$$;
REVOKE ALL ON FUNCTION audit.lock_platform_chain() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.lock_platform_chain() TO app_owner;

SET LOCAL ROLE app_owner;

-- 預覽
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 precheck_ownership_conflict 相同。
--   業者與其他組織成員呼叫會被拒（42501）。在登錄方的組織脈絡也會被拒，所以不會在登錄方的鏈寫存取事件。
-- 輸入：審核項目與營運者準備填的判定。所有權部的驗證與正規化和判定時相同，不合格丟 22023。
-- outcome 的意思：
--   establish、join、ownership_change、conflict  按下通過時會得到的結果。
--   held     項目已有未決的個案。
--   failed   兩項比對有一項不符，節點會轉驗證失敗。
--   NULL     項目不存在，或不是出租權源項目。
--   resolved 項目已經結案。
-- 不寫任何表。取同一個鍵的建議鎖，讓預覽與同時進行的判定排隊，結果不會讀到一半的資料。
-- 結果只代表「現在」。真正的結果由 decide_ownership_check 在鎖內重算，以它為準。
-- 為什麼只回種類：營運者需要知道會發生什麼事。所有權變更另回失效的組織數與案件數（見下）。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator）。
-- 回傳 jsonb：
--   { "outcome": "establish" | "join" | "conflict" | "held" | "failed" | "resolved" }
--   { "outcome": "ownership_change", "lapsing_org_count": 失效的組織數, "active_case_count": 這些組織進行中的案件總數 }
--   NULL  項目不存在，或不是出租權源項目。
-- 兩個數字只在所有權變更時出現。算案件數要讀別的組織的案件：暫時切換 app.org_id 逐一讀，用完還原。
--   只回總數，不回任何組織、案件、節點的 ID 或名稱。不寫任何表，不寫任何鏈（沒有 operator.access 事件）。
--   進行中是指案件狀態不是 closed、aborted、terminated、expired。
-- 無法分辨時（classify 回 conflict）不會出現數字，回 conflict。
-- 取同一個鍵的建議鎖，讓預覽與同時進行的判定排隊，結果不會讀到一半的資料。
-- 結果只代表現在。真正的結果由 decide_ownership_check 在鎖內重算，以它為準。
CREATE FUNCTION registry.preview_ownership_outcome(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_roster        jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op      text := registry.assert_operator();
  v_here    text := nullif(current_setting('app.org_id', true), '');
  v_item    registry.review_items;
  v_roster  jsonb;
  v_key     jsonb;
  v_out     text;
  v_old     text;
  v_p       record;
  v_orgs    integer := 0;
  v_cases   integer := 0;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '預覽需要兩項比對的結果與遮罩的登記名義人，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority';
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN jsonb_build_object('outcome', 'resolved');
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN jsonb_build_object('outcome', 'held');
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN jsonb_build_object('outcome', 'failed');
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_key := v_item.payload -> 'claimed_key';
  SELECT c.outcome, c.matched_roster_id INTO v_out, v_old
    FROM registry.classify_ownership_outcome(
      v_item.payload ->> 'claimant_org_id',
      v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no',
      v_roster) c;
  IF v_out <> 'ownership_change' THEN
    RETURN jsonb_build_object('outcome', v_out);
  END IF;

  FOR v_p IN
    SELECT p.org_id AS lapsing_org, p.anchor_id AS lapsing_anchor
      FROM registry.ownership_change_plan(
             v_old, v_item.payload ->> 'claimant_org_id',
             v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', v_roster) p
     WHERE p.kind = 'lapse'
     ORDER BY p.node_id
  LOOP
    v_orgs := v_orgs + 1;
    PERFORM set_config('app.org_id', v_p.lapsing_org, true);
    v_cases := v_cases + (
      SELECT count(*)::integer FROM org.cases cs
       WHERE cs.rental_unit_id IN (SELECT u.id FROM registry.rental_units u WHERE u.anchor_id = v_p.lapsing_anchor)
         AND cs.state NOT IN ('closed', 'aborted', 'terminated', 'expired'));
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_here, ''), true);
  RETURN jsonb_build_object('outcome', v_out, 'lapsing_org_count', v_orgs, 'active_case_count', v_cases);
END
$$;
REVOKE ALL ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_ownership_outcome(text, boolean, boolean, text, jsonb) TO app_rw;
