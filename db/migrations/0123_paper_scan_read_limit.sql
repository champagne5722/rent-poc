-- 紙本簽署三：對方讀掃描檔的次數上限（MIL-249，spec MIL-207）。由 runner 以 app_owner 執行。編號 0123：0122 是 MIL-248 的。
-- 這是安全相關的 migration：改一張 org 表的更新觸發器與一個公開入口的定義者函式。主控會讀全文。
--
-- 問題：org.read_paper_scan 每次呼叫都在簽署任務所屬組織的稽核鏈寫一筆 vault.read。
-- 持有連結碼的人重複讀取會放大寫入（MIL-248 回報題 3）。
-- 做法：每個確認連結最多讀 20 次，記在確認連結列的計數欄 scan_read_count。不新增表。
--   超過上限回零列，與無效連結相同（呼叫端回同一個 404），而且不寫稽核事件。
--   其他三個公開函式不寫入任何資料，不加上限。不做依 IP 的頻率限制：碼是 256 位元，無效的請求不寫任何東西。
--
-- 設計原則：
-- 1. 計數只增不減，一次只加一。誰也不能把它歸零或改成別的值：app_rw 沒有這個欄位的寫入權限，
--    只有 org.read_paper_scan（定義者函式）寫它，觸發器再擋一層。
-- 2. 計數與讀取同一個交易。先鎖連結列，所以兩個同時的請求依序處理，上限不會被並行突破。
-- 3. 只有有效的讀取才計數：無效、已過期、已作廢、已有結果、任務已結束都不計，也不寫稽核事件。
-- 4. 上限 20 寫在函式裡。要改上限時用新的 migration 取代函式。
--
-- NOTICE 與 WARNING：這個 migration 不印任何 RAISE NOTICE。

-- 1. 計數欄 -----------------------------------------------------------------------------------------------
-- 既有的列從 0 起算。app_rw 對這一欄沒有 INSERT 與 UPDATE 權限（0122 的欄位權限是逐欄授予的，新欄位不在內）。
ALTER TABLE org.paper_confirmations ADD COLUMN scan_read_count integer NOT NULL DEFAULT 0 CHECK (scan_read_count >= 0);

-- 2. 確認連結的修改觸發器 ----------------------------------------------------------------------------------
-- 取代 0122 的 org.paper_confirmations_before_update。允許三種一次性或單調的變化，其餘欄位一律不能改：
--   作廢：還沒有結果也沒有作廢的列，寫入 revoked_at 與 revoked_by（目前請求的使用者）。時間由資料庫決定。
--   結果：還沒有結果也沒有作廢的列，寫入結果的六個欄位。
--   讀取計數：scan_read_count 加一，而且同一次修改不得改任何其他欄位。已作廢或已有結果的連結不能再計數。
CREATE OR REPLACE FUNCTION org.paper_confirmations_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_strip text[] := ARRAY['revoked_at', 'revoked_by', 'outcome', 'outcome_at', 'notice_version', 'statement_version',
                          'decline_reason', 'request_ua_sha256', 'scan_read_count'];
  v_old   jsonb := to_jsonb(OLD) - v_strip;
  v_new   jsonb := to_jsonb(NEW) - v_strip;
BEGIN
  IF v_old IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION '確認紀錄只增不改：不能改作廢與結果以外的欄位';
  END IF;
  IF OLD.revoked_at IS NOT NULL OR OLD.outcome IS NOT NULL THEN
    RAISE EXCEPTION '確認紀錄只增不改：已作廢或已有結果的連結不能再改';
  END IF;
  IF NEW.scan_read_count IS DISTINCT FROM OLD.scan_read_count THEN
    -- 讀取計數：一次只加一，而且不得同時作廢或寫入結果
    IF NEW.scan_read_count <> OLD.scan_read_count + 1
       OR (to_jsonb(OLD) - 'scan_read_count') IS DISTINCT FROM (to_jsonb(NEW) - 'scan_read_count') THEN
      RAISE EXCEPTION '確認紀錄只增不改：讀取計數一次只能加一，而且不能同時改別的欄位';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.outcome IS NULL AND NEW.revoked_at IS NOT NULL THEN
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.revoked_by <> current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '作廢的人必須是目前請求的使用者';
    END IF;
    NEW.revoked_at := now();
    RETURN NEW;
  END IF;
  IF NEW.outcome IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '確認紀錄只增不改：一次只能作廢或寫入結果';
END
$$;
-- CREATE OR REPLACE 保留 0122 設定的權限與擁有者。這裡再明寫一次：不給 PUBLIC，也不給 app_rw（只有觸發器呼叫）。
REVOKE ALL ON FUNCTION org.paper_confirmations_before_update() FROM PUBLIC;

-- 3. org.read_paper_scan：加上讀取次數上限 --------------------------------------------------------------------
-- 與 0122 的差別只有兩處：
--   a. 讀連結列時加 FOR UPDATE OF c，並多讀 scan_read_count。
--   b. 計數已達 20 時回零列，不計數、不寫稽核事件。沒達 20 時先計數，再寫稽核事件，再回 key。
-- 回什麼、誰能呼叫、不回應原因的規則與 0122 相同：有效的連結回一列 (物件 key、SHA-256、位元組數)，其餘零列。
-- 鎖的順序：只鎖連結列，再寫稽核鏈。org.answer_paper_confirmation 先鎖紙本簽署列再改連結列，不寫稽核鏈，所以沒有循環等待。
CREATE OR REPLACE FUNCTION org.read_paper_scan(p_code_hash text)
RETURNS TABLE (object_key text, sha256 text, byte_size bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  -- 每個確認連結最多讀 20 次
  v_limit constant integer := 20;
  v_org text;
  v_cid text;
  v_row record;
BEGIN
  IF coalesce(current_setting('app.org_id', true), '') <> '' OR coalesce(current_setting('app.party_id', true), '') <> ''
     OR coalesce(current_setting('app.operator_id', true), '') <> '' THEN
    RAISE EXCEPTION 'org.read_paper_scan 必須在沒有組織脈絡的 control 交易呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;
  SELECT r.org_id, r.confirmation_id INTO v_org, v_cid
    FROM control.paper_confirmation_routes r WHERE r.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('app.org_id', v_org, true);
  SELECT ps.id AS signing_id, ps.scan_key, ps.scan_sha256, ps.scan_byte_size, c.scan_read_count INTO v_row
    FROM org.paper_confirmations c
    JOIN org.paper_signings ps ON ps.org_id = c.org_id AND ps.id = c.paper_signing_id
    JOIN org.sign_tasks t ON t.org_id = ps.org_id AND t.id = ps.sign_task_id
   WHERE c.org_id = v_org AND c.id = v_cid AND c.code_hash = p_code_hash
     AND c.revoked_at IS NULL AND c.outcome IS NULL AND now() < c.expires_at
     AND t.provider = 'paper' AND t.status = 'in_progress'
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  -- 已讀滿上限：與無效連結相同，零列，不計數，不寫稽核事件
  IF v_row.scan_read_count >= v_limit THEN
    PERFORM pg_catalog.set_config('app.org_id', '', true);
    RETURN;
  END IF;
  UPDATE org.paper_confirmations c SET scan_read_count = c.scan_read_count + 1 WHERE c.org_id = v_org AND c.id = v_cid;
  PERFORM audit.append('vault.read', 'paper_signing', v_row.signing_id,
                       jsonb_build_object('confirmation_id', v_cid, 'reader', 'counterparty'));
  PERFORM pg_catalog.set_config('app.org_id', '', true);

  RETURN QUERY SELECT v_row.scan_key, v_row.scan_sha256, v_row.scan_byte_size;
END
$$;
REVOKE ALL ON FUNCTION org.read_paper_scan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.read_paper_scan(text) TO app_rw;
