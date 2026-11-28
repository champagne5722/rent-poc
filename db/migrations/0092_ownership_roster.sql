-- 核對時記錄所有權部（MIL-223 資料段，spec MIL-220，ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。
--
-- 做什麼：
--   1. 四張 registry 表：所有權部標頭、列、對應（哪一列是哪個組織）、草稿（被個案擋住時暫存）。
--      所有權部屬於物件（掛在錨點），全系統一份。四張表都 REVOKE ALL FROM PUBLIC, app_rw，讀寫只經定義者函式，
--      寫入後不可改（觸發器擋 UPDATE、DELETE、TRUNCATE）。
--   2. 內部函式：分數加總、驗證與正規化、寫入、存草稿、延遲檢查。內部函式 app_rw 沒有 EXECUTE。
--   3. decide_ownership_check 與 precheck_ownership_conflict 多一個尾端參數 p_roster jsonb DEFAULT NULL。
--      先刪舊簽名再建，重新授權，不留舊的多載。資料庫層允許 NULL（不記錄，讀取時視為單獨所有）。
--      審核台的 route 在兩項比對都相符時必須帶所有權部，這一條在 TypeScript 層。
--   4. 兩個讀取函式：get_ownership_roster（屋主與其他已核對的所有權人）與 ownership_roster_for_item（平台營運者）。
--
-- 誰能讀（遮罩姓名是謄本上已遮罩的資料，仍視為個資，只給通過核對的所有權人與平台營運者）：
--   get_ownership_roster：呼叫者組織必須有物件指向這個單位，而且在這個物件的合併鏈上有已核對（verified）的節點。
--     代管業者的營運資料列也會指向物件，所以只有物件列不夠。申請中、核對中、驗證失敗、被個案擋住與已失效的組織讀到空結果。
--     沒有權限與單位不存在的回應逐位元相同（0 列）。回應沒有任何組織、節點、送件或營運者的 ID。
--   ownership_roster_for_item：只有平台營運者（assert_operator），按審核項目讀已記錄的所有權部或草稿。
--
-- 單位與錨點的關係：所有權部掛在錨點。讀取時沿 merged_into_id 走過整條鏈，取鏈上列印日期最新的一份。
--   現在只會寫第一份。取代舊的一份與草稿的落地屬於 MIL-225。

-- 1. 內部函式：分數加總 ----------------------------------------------------------------------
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

-- 2. 表 --------------------------------------------------------------------------------------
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

-- 2.1 標頭。一次核對寫一份。row_count 讓延遲檢查知道「列有沒有寫齊」，也擋下事後多插一列。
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
CREATE INDEX ownership_rosters_latest ON registry.ownership_rosters (anchor_id, printed_on DESC, recorded_at DESC, id DESC);
REVOKE ALL ON registry.ownership_rosters FROM PUBLIC, app_rw;

-- 2.2 列。row_no 是顯示順序，從 1 連續。登記次序可空而且不要求唯一（同一次登記的多位共有人可能共用同一個次序，待訪談驗證）。
-- 遮罩姓名的檢查與 forms.ts 的正規式相同（holder_masked_acceptable，0085）。
-- 應有部分：兩個正整數，分子不大於分母，分母不超過六位數（土地登記規則第 43 條）。share_presumed 為真代表謄本沒寫，由函式推定均等。
CREATE TABLE registry.ownership_roster_rows (
  roster_id        text NOT NULL REFERENCES registry.ownership_rosters (id),
  row_no           integer NOT NULL CHECK (row_no >= 1),
  registration_seq text CHECK (registration_seq IS NULL OR registration_seq ~ '^[0-9]{4}$'),
  holder_masked    text NOT NULL CHECK (holder_masked = btrim(holder_masked) AND registry.holder_masked_acceptable(holder_masked)),
  share_num        integer NOT NULL CHECK (share_num >= 1),
  share_den        integer NOT NULL CHECK (share_den >= 1 AND share_den <= 999999),
  share_presumed   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (roster_id, row_no),
  CONSTRAINT ownership_roster_rows_share_le_one CHECK (share_num <= share_den)
);
REVOKE ALL ON registry.ownership_roster_rows FROM PUBLIC, app_rw;

-- 2.3 對應：哪一列對應到平台上的哪個組織與節點。只增。MIL-225 讓共有人加入時，在不改列的情況下補一筆。
-- 一列最多對應一個組織，一個組織在同一份所有權部最多對應一列。
CREATE TABLE registry.ownership_roster_links (
  roster_id text NOT NULL,
  row_no    integer NOT NULL,
  org_id    text NOT NULL,
  node_id   text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (roster_id, row_no),
  UNIQUE (roster_id, org_id),
  FOREIGN KEY (roster_id, row_no) REFERENCES registry.ownership_roster_rows (roster_id, row_no)
);
REVOKE ALL ON registry.ownership_roster_links FROM PUBLIC, app_rw;

-- 2.4 草稿。兩項比對都相符但被衝突個案擋住時，營運者填的所有權部先存在這裡，不套用。
-- 個案決定之後怎麼落地屬於 MIL-225。一個個案最多一份草稿。內容是正規化後的所有權部（含推定的應有部分與申請人那一列）。
CREATE TABLE registry.ownership_roster_drafts (
  conflict_id text PRIMARY KEY REFERENCES registry.ownership_conflicts (id),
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
  FOREACH t IN ARRAY ARRAY['ownership_rosters', 'ownership_roster_rows', 'ownership_roster_links', 'ownership_roster_drafts'] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON registry.%I FOR EACH ROW EXECUTE FUNCTION registry.forbid_ownership_roster_change()',
      t || '_no_update_delete', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE TRUNCATE ON registry.%I FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_ownership_roster_change()',
      t || '_no_truncate', t);
  END LOOP;
END
$$;

-- 3. 延遲檢查：直接 SQL 也繞不過 ---------------------------------------------------------------
-- 交易結束時檢查一份所有權部：列數與標頭相符且連續，類型與列數相符，單獨所有是 1/1，其餘各列合計等於 1。
-- p_require_link 為真時（標頭新增時）還要檢查剛好有一筆對應。之後 MIL-225 補對應不會再觸發標頭的檢查。
-- 誰能呼叫：只有觸發器。SECURITY DEFINER：延遲到交易結束才執行，不受當時的角色影響。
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
    SELECT count(*) INTO v_links FROM registry.ownership_roster_links k WHERE k.roster_id = p_roster_id;
    IF v_links <> 1 THEN
      RAISE EXCEPTION '新的所有權部必須剛好對應一列（申請人那一列）' USING ERRCODE = '23514';
    END IF;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.assert_ownership_roster_valid(text, boolean) FROM PUBLIC;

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

-- 4. 內部函式：驗證與正規化 -------------------------------------------------------------------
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
  v_num        numeric;
  v_den        numeric;
  v_seq        text;
  v_app        boolean;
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
      'is_applicant', v_app_arr[v_i]));
  END LOOP;

  RETURN jsonb_build_object('printed_on', to_char(v_printed, 'YYYY-MM-DD'), 'ownership_type', v_type, 'rows', v_out);
END
$$;
REVOKE ALL ON FUNCTION registry.normalize_ownership_roster(jsonb, text) FROM PUBLIC;

-- 5. 內部函式：寫入與草稿 ---------------------------------------------------------------------
-- 寫一份所有權部：標頭、各列、申請人那一列的對應。p_roster 必須是 normalize_ownership_roster 的輸出。
-- p_roster_id 由呼叫端提供（判定的編號）。節點必須是呼叫者組織自己的已驗證節點，而且在 p_anchor_id 上。
-- 結構與合計由延遲的觸發器在交易結束時再檢查一次。
-- 誰能呼叫：只有 decide_ownership_check 與之後的票（MIL-225 的所有權變更與補交謄本）。
CREATE FUNCTION registry.record_ownership_roster(
  p_roster_id     text,
  p_anchor_id     text,
  p_node_id       text,
  p_org_id        text,
  p_submission_id text,
  p_roster        jsonb,
  p_operator      text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_el jsonb;
  v_applicant integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM org.ownership_nodes n
     WHERE n.id = p_node_id AND n.org_id = p_org_id AND n.anchor_id = p_anchor_id AND n.status = 'verified'
  ) THEN
    RAISE EXCEPTION '所有權部只能記在呼叫者組織自己的已驗證節點上' USING ERRCODE = '55000';
  END IF;

  INSERT INTO registry.ownership_rosters (id, anchor_id, ownership_type, printed_on, row_count, source_node_id, source_submission_id, recorded_by)
  VALUES (p_roster_id, p_anchor_id, p_roster ->> 'ownership_type', (p_roster ->> 'printed_on')::date,
          jsonb_array_length(p_roster -> 'rows'), p_node_id, p_submission_id, p_operator);

  FOR v_el IN SELECT e FROM jsonb_array_elements(p_roster -> 'rows') AS e LOOP
    INSERT INTO registry.ownership_roster_rows (roster_id, row_no, registration_seq, holder_masked, share_num, share_den, share_presumed)
    VALUES (p_roster_id, (v_el ->> 'row_no')::integer, v_el ->> 'registration_seq', v_el ->> 'holder_masked',
            (v_el ->> 'share_num')::integer, (v_el ->> 'share_den')::integer, (v_el ->> 'share_presumed')::boolean);
    IF (v_el ->> 'is_applicant')::boolean THEN
      v_applicant := (v_el ->> 'row_no')::integer;
    END IF;
  END LOOP;

  INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id)
  VALUES (p_roster_id, v_applicant, p_org_id, p_node_id);

  RETURN p_roster_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_roster(text, text, text, text, text, jsonb, text) FROM PUBLIC;

-- 被個案擋住時存草稿。p_conflict_id 是個案編號（等於判定紀錄編號）。呼叫端必須已建立個案。
-- 誰能呼叫：只有 precheck_ownership_conflict 與 decide_ownership_check。
CREATE FUNCTION registry.store_roster_draft(p_conflict_id text, p_org_id text, p_node_id text, p_roster jsonb) RETURNS void
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, registry, pg_temp
AS $$
  INSERT INTO registry.ownership_roster_drafts (conflict_id, org_id, node_id, roster) VALUES (p_conflict_id, p_org_id, p_node_id, p_roster)
$$;
REVOKE ALL ON FUNCTION registry.store_roster_draft(text, text, text, jsonb) FROM PUBLIC;

-- 6. 平台脈絡的衝突偵測（改寫 0085）---------------------------------------------------------------
-- 多一個尾端參數 p_roster jsonb DEFAULT NULL，其餘不變。授權與回傳不變：app_rw，平台營運者在平台組織的脈絡，只回 held 或 clear。
-- 兩項比對都相符而且有 p_roster 時：先驗證與正規化（不合格丟 22023），建立個案時把正規化的所有權部存成草稿。
-- 其他情況（有未決的個案、任一項不符）不看 p_roster。
DROP FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text);

CREATE FUNCTION registry.precheck_ownership_conflict(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_reason        text,
  p_decision_id   text,
  p_roster        jsonb DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_op      text := registry.assert_operator();
  v_item    registry.review_items;
  v_org     text;
  v_key     jsonb;
  v_earlier registry.verified_ownership_keys;
  v_roster  jsonb;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR NOT registry.holder_masked_acceptable(p_holder_masked)
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由；登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND OR v_item.status <> 'open' THEN
    RETURN 'clear';
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN 'held';
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN 'clear';
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_org := v_item.payload ->> 'claimant_org_id';
  v_key := v_item.payload -> 'claimed_key';
  PERFORM registry.ownership_key_lock(v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no');
  SELECT v.* INTO v_earlier
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> v_org
     AND v.city_code = v_key ->> 'city_code' AND v.town_code = v_key ->> 'town_code' AND v.section_code = v_key ->> 'section_code'
     AND v.building_no = v_key ->> 'building_no' AND v.sub_no = v_key ->> 'sub_no'
   ORDER BY v.verified_at, v.node_id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN 'clear';
  END IF;

  PERFORM registry.open_ownership_conflict(
    p_item_id, v_op, v_org, v_item.subject_id, v_item.payload ->> 'submission_id', p_decision_id,
    p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier.node_id);
  IF v_roster IS NOT NULL THEN
    PERFORM registry.store_roster_draft(p_decision_id, v_org, v_item.subject_id, v_roster);
  END IF;
  RETURN 'held';
END
$$;
REVOKE ALL ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) TO app_rw;

-- 7. 判定（改寫 0088）-------------------------------------------------------------------------
-- 多一個尾端參數 p_roster jsonb DEFAULT NULL，回傳形狀與授權不變（app_rw，operator 脈絡，app.org_id 是項目的登錄方組織）。
-- 兩項比對都相符而且有 p_roster 時：
--   1. 先驗證與正規化（不合格丟 22023，什麼都不寫）。申請人那一列的遮罩姓名必須等於 p_holder_masked，登記名義人只有一個來源。
--   2. 通過而且物件成立時，同一個交易寫所有權部，申請人那一列對應到呼叫者組織與節點。
--   3. 被個案擋住（競態分支）時存成草稿，不套用。
-- 不符合時不記錄所有權部。p_roster 為 NULL 時行為與 0088 相同（讀取時視為單獨所有）。
DROP FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text);

CREATE FUNCTION registry.decide_ownership_check(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_reason        text,
  p_decision_id   text,
  p_roster        jsonb DEFAULT NULL
)
RETURNS TABLE (outcome text, node_id text, property_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op       text := registry.assert_platform_operator();
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_item     registry.review_items;
  v_node     org.ownership_nodes;
  v_sub      org.ownership_submissions;
  v_earlier  registry.verified_ownership_keys;
  v_conflict boolean := false;
  v_outcome  text;
  v_property text;
  v_roster   jsonb;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_check 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR btrim(coalesce(p_holder_masked, '')) = '' OR length(p_holder_masked) > 40
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由' USING ERRCODE = '22023';
  END IF;
  IF NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '登記名義人只填謄本上遮罩後的姓名，不得含證號' USING ERRCODE = '22023';
  END IF;
  IF p_roster IS NOT NULL AND p_key_match AND p_holder_match THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  IF v_item.payload ->> 'claimant_org_id' <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, v_item.subject_id, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_item.subject_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;
  SELECT s.* INTO v_sub FROM org.ownership_submissions s WHERE s.id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到審核項目的送件' USING ERRCODE = 'P0002';
  END IF;

  -- 已有未決的個案：只能經 decide_ownership_conflict 決定
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
    RETURN;
  END IF;

  IF p_key_match AND p_holder_match THEN
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    -- 條件是「別的組織」：同一個組織不會有兩份鍵相同的申請（補建號函式回自己既有的物件）
    SELECT v.* INTO v_earlier
      FROM registry.verified_ownership_keys v
     WHERE v.org_id <> v_org
       AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
       AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no
     ORDER BY v.verified_at, v.node_id
     LIMIT 1;
    v_conflict := FOUND;
  END IF;

  IF v_conflict THEN
    PERFORM registry.open_ownership_conflict(
      p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier.node_id);
    IF v_roster IS NOT NULL THEN
      PERFORM registry.store_roster_draft(p_decision_id, v_org, v_node.id, v_roster);
    END IF;
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status;
    RETURN;
  END IF;

  v_outcome := CASE WHEN p_key_match AND p_holder_match THEN 'verified' ELSE 'failed' END;

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_sub.id, p_key_match, p_holder_match, v_outcome,
          btrim(p_holder_masked), btrim(p_reason), v_op);

  UPDATE org.ownership_nodes n
     SET status = CASE WHEN v_outcome = 'verified' THEN 'verified' ELSE 'failed' END,
         key_match = p_key_match, holder_match = p_holder_match, holder_masked = btrim(p_holder_masked),
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;

  IF v_outcome = 'verified' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);

    -- 物件成立：申請持有建號
    BEGIN
      UPDATE registry.anchors a
         SET city_code = v_sub.city_code, town_code = v_sub.town_code, section_code = v_sub.section_code,
             building_no = v_sub.building_no, sub_no = v_sub.sub_no,
             status = 'keyed', established_at = now(), updated_at = now()
       WHERE a.id = v_node.anchor_id AND a.established_at IS NULL AND a.status IN ('pending_verification', 'keyed');
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION '這個鍵已有已成立的物件，物件無法成立' USING ERRCODE = '55000';
    END;

    -- MIL-223：同一個交易記錄所有權部。節點已轉已驗證，申請人那一列對應到這個組織與節點
    IF v_roster IS NOT NULL THEN
      PERFORM registry.record_ownership_roster(p_decision_id, v_node.anchor_id, v_node.id, v_org, v_sub.id, v_roster, v_op);
    END IF;
  END IF;

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN v_outcome = 'verified' THEN 'match' ELSE 'mismatch' END
   WHERE r.id = p_item_id;

  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;

  RETURN QUERY SELECT v_outcome, v_node.id, v_property, v_outcome;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb) TO app_rw;

-- 8. 讀取：屋主與其他已核對的所有權人 -------------------------------------------------------------
-- 誰能呼叫：app_rw，在組織脈絡內。回傳一份所有權部的所有列（一列一筆，標頭欄位每列重複）。
-- 全部成立才回資料，否則回 0 列（與單位不存在逐位元相同，不丟不同的錯誤）：
--   1. 呼叫者組織有物件指向這個單位（org.properties 的 RLS 生效）。
--   2. 沿合併鏈走，鏈上有呼叫者組織自己的已核對（verified）節點，而且存續錨點已成立（org.ownership_nodes 的 RLS 生效）。
--      這一條擋代管與包租業者：他們的營運資料列也指向物件，但在這個物件上沒有已核對的節點。
-- 回傳：類型、列印日期、列數、每列的登記次序、遮罩姓名、應有部分（分子與分母）、是否為推定、is_mine。
--   is_mine 只代表「這一列對應到呼叫者的組織」。不回任何組織、節點、送件或營運者的 ID，
--   也不回別的列有沒有對應到平台上的組織：沒有對應的列與別人對應的列，回應完全相同（is_mine 都是 false）。
--   不回 recorded_at 與 recorded_by。
-- 沒有所有權部的已核對物件（0092 之前核對的）回固定形狀：單獨所有、一列、1/1、遮罩姓名取自呼叫者自己的節點、
--   is_mine 為真、printed_on 為 NULL、recorded 為 false。
-- 同一個鏈上有多份所有權部時取列印日期最新的一份（同日取較晚寫入的）。現在只會寫第一份，取代舊份屬於 MIL-225。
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
  is_mine          boolean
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
  latest AS (
    SELECT r.id, r.ownership_type, r.printed_on, r.row_count
      FROM registry.ownership_rosters r
     WHERE r.anchor_id IN (SELECT ch.id FROM chain ch)
       AND EXISTS (SELECT 1 FROM mine)
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1
  )
  SELECT l.ownership_type, l.printed_on, true, l.row_count, w.row_no, w.registration_seq, w.holder_masked,
         w.share_num, w.share_den, w.share_presumed,
         EXISTS (
           SELECT 1 FROM registry.ownership_roster_links k
            WHERE k.roster_id = l.id AND k.row_no = w.row_no AND k.org_id = nullif(current_setting('app.org_id', true), ''))
    FROM latest l
    JOIN registry.ownership_roster_rows w ON w.roster_id = l.id
  UNION ALL
  SELECT 'sole'::text, NULL::date, false, 1, 1, NULL::text, m.holder_masked, 1, 1, false, true
    FROM mine m
   WHERE NOT EXISTS (SELECT 1 FROM latest)
  ORDER BY 5
$$;
REVOKE ALL ON FUNCTION registry.get_ownership_roster(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.get_ownership_roster(text) TO app_rw;

-- 9. 讀取：平台營運者 ------------------------------------------------------------------------
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 ownership_review_item 相同。
-- 輸入審核項目。回已記錄的所有權部（status = recorded），或被個案擋住時的草稿（status = draft）。都沒有回 NULL。
-- 回傳 jsonb：{ status, ownership_type, printed_on, rows: [{ row_no, registration_seq, holder_masked, share_num, share_den,
--   share_presumed, is_applicant }] }。is_applicant 是申請人那一列。不回任何組織或節點的 ID。
-- 為什麼營運者能看：遮罩姓名是營運者自己照謄本填的，審核台需要顯示核對的結果。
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
  IF FOUND THEN
    RETURN jsonb_build_object(
      'status', 'recorded',
      'ownership_type', v_roster.ownership_type,
      'printed_on', to_char(v_roster.printed_on, 'YYYY-MM-DD'),
      'rows', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'row_no', w.row_no, 'registration_seq', w.registration_seq, 'holder_masked', w.holder_masked,
                 'share_num', w.share_num, 'share_den', w.share_den, 'share_presumed', w.share_presumed,
                 'is_applicant', EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                                          WHERE k.roster_id = w.roster_id AND k.row_no = w.row_no AND k.node_id = v_item.subject_id))
               ORDER BY w.row_no), '[]'::jsonb)
          FROM registry.ownership_roster_rows w WHERE w.roster_id = v_roster.id));
  END IF;

  SELECT d.roster INTO v_draft
    FROM registry.ownership_roster_drafts d
    JOIN registry.ownership_conflicts c ON c.id = d.conflict_id
   WHERE c.item_id = p_item_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', 'draft') || v_draft;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_roster_for_item(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.ownership_roster_for_item(text) TO app_rw;
