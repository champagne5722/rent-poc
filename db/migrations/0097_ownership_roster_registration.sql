-- 核對時記錄謄本的登記日期、原因發生日期與登記原因（MIL-237 資料段，spec MIL-220，ADR-0028、ADR-0031）。
-- 由 runner 以 app_owner 執行。編號 0097：0094 是空號，0098 給 MIL-225 資料段三。
--
-- 為什麼：王先生把房子賣給陳先生，陳先生送新的謄本。營運者核對時，除了所有權人的列，也要抄下每一列的登記日期、
-- 原因發生日期與登記原因。之後處理「賣房後已簽契約」的票（MIL-236）用這三項決定轉移後的租金與契約怎麼處理。
-- 平台只記錄，不判斷哪一個日期是所有權變動的日期（民法第 758 條與第 759 條：法律行為取得的所有權自登記生效，
-- 繼承、拍賣、徵收、判決在登記前已取得，但登記前不得處分）。
--
-- 主控 2026-11-29 的決定：
--   1. 每一列存三項：登記日期、原因發生日期、登記原因。都可空，既有資料不回填，migration 沒有任何 UPDATE。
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
-- 新欄位走 jsonb：p_roster 與草稿（ownership_roster_drafts.roster）的每一列多四個鍵，所以 record_ownership_roster 與
-- normalize_ownership_roster 的簽名不變。草稿在這個 migration 之前寫的沒有新鍵，讀到的是 NULL。
--
-- 做什麼：
--   1. 兩個純函式：registration_reason_allowed、reason_other_acceptable。
--   2. 所有權部的列多四個欄位與 CHECK。
--   3. normalize_ownership_roster：驗證並輸出四個新鍵。
--   4. record_ownership_roster：寫入四個新欄位。
--   5. get_ownership_roster：回傳多四欄，只給自己那一列、而且對應不是帶過來的。
--   6. ownership_roster_for_item：每一列多四個鍵，草稿補成 null。
-- 沒有改：decide_ownership_check、precheck_ownership_conflict、classify_ownership_outcome、ownership_change_plan、
-- decide_ownership_conflict、store_roster_draft。它們只轉送 jsonb，新鍵自動帶過去。
--
-- 不洩漏（ADR-0028 決議 1，story 24，ADR-0031 的 2026-11-29 補充）：
--   1. 別的組織讀不到這四欄：get_ownership_roster 的前提不變（呼叫者在合併鏈上有已核對的節點），沒有時 0 列。
--   2. 其他共有人讀不到不是自己那一列的值：SQL 內回 NULL，不靠畫面藏。
--   3. 留下來的共有人讀到 NULL。他的讀取回應在別人送新謄本之前與之後逐位元相同：
--      之前他的所有權部是他自己交的那一份或加入的那一份，之後是新的一份，四欄兩邊都是 NULL。
--   4. 錯誤訊息只寫第幾列與規則，不放使用者填的文字，也不因別人的資料而不同（驗證在正規化，不讀任何其他表）。

-- 1. 純函式 ---------------------------------------------------------------------------------------------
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

-- reason_other_acceptable：登記原因「其他」的文字是否可收。規則與 holder_masked_acceptable（0085）相同：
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

-- 2. 所有權部的列多四個欄位 -------------------------------------------------------------------------------
-- 四欄都可空，沒有預設值，不回填。既有的列四欄是 NULL。列只增不改的觸發器不受影響（ADD COLUMN 不是 UPDATE）。
--   registered_on             登記日期：登記完成的日期，不是送件日期。
--   cause_occurred_on         原因發生日期：訂定契約當時或該登記事項發生的日期。
--   registration_reason       登記原因：固定選單，見 registration_reason_allowed。
--   registration_reason_other 登記原因是「其他」時的文字。其他情況必須是 NULL。已去掉前後空白。
-- CHECK 只能看同一列。日期不得晚於標頭的列印日期這一條，由 normalize_ownership_roster 與 record_ownership_roster 擋。
ALTER TABLE registry.ownership_roster_rows
  ADD COLUMN registered_on             date,
  ADD COLUMN cause_occurred_on         date,
  ADD COLUMN registration_reason       text,
  ADD COLUMN registration_reason_other text,
  ADD CONSTRAINT ownership_roster_rows_registered_on_min CHECK (registered_on IS NULL OR registered_on >= DATE '1900-01-01'),
  ADD CONSTRAINT ownership_roster_rows_cause_on_min CHECK (cause_occurred_on IS NULL OR cause_occurred_on >= DATE '1900-01-01'),
  ADD CONSTRAINT ownership_roster_rows_cause_not_after_registered CHECK (cause_occurred_on IS NULL OR registered_on IS NULL OR cause_occurred_on <= registered_on),
  ADD CONSTRAINT ownership_roster_rows_reason_allowed CHECK (registration_reason IS NULL OR registry.registration_reason_allowed(registration_reason)),
  ADD CONSTRAINT ownership_roster_rows_reason_other CHECK (
    registration_reason_other IS NULL
    OR (registration_reason IS NOT DISTINCT FROM '其他'
        AND registration_reason_other = btrim(registration_reason_other)
        AND registry.reason_other_acceptable(registration_reason_other)));

-- 3. 內部函式：驗證與正規化（改寫 0092）-------------------------------------------------------------------
-- 簽名與授權不變。差異：每一列多讀四個鍵（registered_on、cause_occurred_on、registration_reason、registration_reason_other），
-- 照第 1 節的規則驗證，輸出的每一列多這四個鍵（沒填的是 null）。其他規則逐行與 0092 相同。
-- 舊的輸入形狀（沒有這四個鍵）照舊通過，輸出多四個 null。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE OR REPLACE FUNCTION registry.normalize_ownership_roster(p_roster jsonb, p_holder_masked text) RETURNS jsonb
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

-- 4. 內部函式：記錄所有權部（改寫 0096）-------------------------------------------------------------------
-- 簽名與授權不變。差異：每一列多寫四個欄位，值取自 p_roster（normalize_ownership_roster 的輸出，或舊草稿，舊草稿沒有新鍵時是 NULL）。
-- 登記日期與原因發生日期不得晚於標頭的列印日期，表的 CHECK 看不到標頭，所以這裡再擋一次。
-- 誰能呼叫：只有 decide_ownership_check 與之後的票（個案決定落地）。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE OR REPLACE FUNCTION registry.record_ownership_roster(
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

  INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
  VALUES (p_roster_id, v_applicant, p_org_id, p_node_id, CASE WHEN p_stamp_link_date THEN (p_roster ->> 'printed_on')::date END);

  RETURN p_roster_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_roster(text, text, text, text, text, jsonb, text, boolean) FROM PUBLIC;

-- 5. 讀取：屋主與其他已核對的所有權人（改寫 0096）----------------------------------------------------------
-- 回傳多四欄，所以必須 DROP 再建（CREATE OR REPLACE 不能改回傳的欄位）。簽名的參數、授權與其他欄位不變。
-- 新的四欄（登記日期、原因發生日期、登記原因、原因文字）只在這一列是呼叫者自己的、而且對應不是帶過來的時候回值，其他一律 NULL：
--   1. 其他共有人的列回 NULL：登記日期是別人取得的日期，登記原因（贈與、繼承、拍賣）是別人的私事。
--      法規沒有要求共有人之間共用這幾項（主控 2026-11-29 的決定，MIL-237 的 L1）。不靠畫面藏。
--   2. 對應是帶過來的（規則 3 之後留下來的共有人）回 NULL，連自己那一列也是：
--      那一列的值是營運者從別人的謄本抄的，值有變化就讓他推知有人交了新謄本。與列印日期的處理相同（0096）。
--   3. 別的組織、沒有已核對節點的組織、代管業者：與以前相同，0 列。
-- 其他規則與 0096 相同：讀哪一份、列印日期、is_mine。任何欄位都不回組織或節點的 ID。
-- 沒有所有權部的已核對物件（「單獨所有，未記錄」）四欄是 NULL。
DROP FUNCTION registry.get_ownership_roster(text);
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
           CASE WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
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
               WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                              JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                             WHERE k.roster_id = l.id AND k.carried
                               AND k.org_id = nullif(current_setting('app.org_id', true), '')) THEN NULL::date
               ELSE coalesce(
                 (SELECT k.printed_on FROM registry.ownership_roster_links k
                    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                   WHERE k.roster_id = l.id AND k.printed_on IS NOT NULL
                     AND k.org_id = nullif(current_setting('app.org_id', true), '')
                   ORDER BY k.linked_at DESC, k.node_id LIMIT 1),
                 l.printed_on)
             END AS printed_on,
             l.row_count, w.row_no, w.registration_seq, w.holder_masked,
             w.share_num, w.share_den, w.share_presumed,
             EXISTS (
               SELECT 1 FROM registry.ownership_roster_links k
                 JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                WHERE k.roster_id = l.id AND k.row_no = w.row_no AND k.org_id = nullif(current_setting('app.org_id', true), '')) AS is_mine,
             EXISTS (
               SELECT 1 FROM registry.ownership_roster_links k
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

-- 6. 讀取：平台營運者（改寫 0095）-------------------------------------------------------------------------
-- 簽名、授權與回傳的外形不變。每一列多四個鍵：registered_on、cause_occurred_on（YYYY-MM-DD 或 null）、registration_reason、
-- registration_reason_other（文字或 null）。營運者本來就看得到整份謄本，所以每一列都回。草稿的列沒有新鍵時補成 null。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator）。
CREATE OR REPLACE FUNCTION registry.ownership_roster_for_item(p_item_id text) RETURNS jsonb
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
      JOIN registry.ownership_roster_links k ON k.roster_id = r.id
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
