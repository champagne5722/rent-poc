-- 共有人同意書的並行上傳加鎖（MIL-227 資料修補）。
-- 由 runner 以 app_owner 執行。編號 0130。
--
-- 問題：org.register_co_owner_consent_core（0129）沒有鎖。同一個目標同時有兩個上傳時：
--   1. 交易乙的「有沒有待核對」檢查先跑，看不到交易甲還沒提交的列。
--   2. 交易甲提交 seq n。
--   3. 交易乙算出 max(seq) + 1 = n + 1，prev_seq 是 n。seq n 還沒有核對事件，違反外鍵 co_owner_consents_prev_resolved。
--   4. 函式只接 unique_violation，外鍵錯誤往上丟，使用者收到 500。
-- 資料不會壞（外鍵擋下，整個交易回滾）。0105 與 0113 的同名函式是同樣的寫法，缺陷從 0105 就存在。
--
-- 修法：所有權檢查之後、待核對檢查之前，取交易層級的 advisory lock。鍵是目標（合約 ID，或「申請 ID:租賃單位 ID」）。
-- 同一個目標的上傳排隊。後到的交易等前者提交，之後看到對方的待核對列，回 pending_exists。
-- 合約版本（org.register_co_owner_consent）與申請版本（org.register_request_co_owner_consent）都走這個函式，一次修好。
-- 本體與 0129 逐行相同，只多一行鎖。簽章、回傳型別、search_path 不變。CREATE OR REPLACE 保留擁有者與權限。
-- 既有的 unique_violation 處理留著當第二道。不接 foreign_key_violation，因為會掩蓋別的外鍵錯誤。
CREATE OR REPLACE FUNCTION org.register_co_owner_consent_core(
  p_org          text,
  p_party        text,
  p_id           text,
  p_contract_id  text,
  p_request_id   text,
  p_unit_id      text,
  p_kind         text,
  p_covered      jsonb,
  p_object_key   text,
  p_sha256       text,
  p_byte_size    bigint,
  p_content_type text,
  p_file_name    text
)
RETURNS TABLE (outcome text, out_consent_id text, detail text)
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_anchor   text;
  v_survivor text;
  v_subject  text := coalesce(p_contract_id, p_request_id || ':' || p_unit_id);
  v_roster   registry.ownership_rosters;
  v_signer   integer;
  v_rows     jsonb;
  v_problem  text;
  v_seq      integer;
  v_nos      integer[];
  v_holders  text[];
  v_seqs     text[];
  v_ref      jsonb := registry.co_owner_consent_ref(p_contract_id, p_request_id, CASE WHEN p_request_id IS NOT NULL THEN p_unit_id END);
BEGIN
  -- 呼叫者組織是這個物件的已核對所有權人（與 registry.co_owner_consent_basis 相同的判斷）
  SELECT u.anchor_id INTO v_anchor FROM registry.rental_units u WHERE u.id = p_unit_id;
  IF v_anchor IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  v_survivor := registry.anchor_survivor(v_anchor);
  IF NOT EXISTS (
    SELECT 1 FROM registry.verified_ownership_keys v
     WHERE v.org_id = p_org AND registry.anchor_survivor(v.anchor_id) = v_survivor
  ) OR NOT registry.anchor_established(v_survivor) THEN
    RETURN QUERY SELECT 'not_owner'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 同一個目標的上傳排隊：後到的交易等前者提交，才看得到對方的待核對列與序號（MIL-227 資料修補）
  PERFORM pg_advisory_xact_lock(hashtextextended('org.co_owner_consent:' || p_org || ':' || v_subject, 0));

  -- 同一個目標同一時間只有一份待核對（唯一鍵與複合外鍵是第二道）
  IF EXISTS (
    SELECT 1 FROM org.co_owner_consents c
     WHERE c.subject_id = v_subject
       AND NOT EXISTS (SELECT 1 FROM registry.co_owner_consent_resolutions r WHERE r.org_id = c.org_id AND r.consent_id = c.id)
  ) THEN
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  -- 最新的所有權部（與 0099 取最新的方式相同）
  SELECT r.* INTO v_roster
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = v_survivor
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_roster'::text, NULL::text, NULL::text;
    RETURN;
  END IF;
  SELECT min(k.row_no) INTO v_signer
    FROM registry.ownership_roster_links k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_roster.id AND k.org_id = p_org;
  IF v_signer IS NULL THEN
    RETURN QUERY SELECT 'signer_not_on_roster'::text, NULL::text, NULL::text;
    RETURN;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('row_no', w.row_no, 'holder_masked', w.holder_masked) ORDER BY w.row_no)
    INTO v_rows
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id;
  v_problem := registry.co_owner_covered_rows_problem(v_rows, v_signer, p_covered);
  IF v_problem IS NOT NULL THEN
    RETURN QUERY SELECT 'rows_invalid'::text, NULL::text, v_problem;
    RETURN;
  END IF;

  -- 快照：列號由小到大，遮罩姓名與登記次序取自所有權部（不取自呼叫端）
  SELECT array_agg(w.row_no ORDER BY w.row_no), array_agg(w.holder_masked ORDER BY w.row_no), array_agg(w.registration_seq ORDER BY w.row_no)
    INTO v_nos, v_holders, v_seqs
    FROM registry.ownership_roster_rows w
   WHERE w.roster_id = v_roster.id
     AND w.row_no IN (SELECT (e.value ->> 'row_no')::integer FROM jsonb_array_elements(p_covered) AS e(value));

  SELECT coalesce(max(c.seq), 0) + 1 INTO v_seq FROM org.co_owner_consents c WHERE c.subject_id = v_subject;

  BEGIN
    INSERT INTO org.co_owner_consents
      (id, org_id, contract_id, request_id, rental_unit_id, seq, prev_seq, kind, roster_id, covered_row_nos, covered_holders, covered_seqs,
       object_key, sha256, byte_size, content_type, file_name, uploaded_by)
    VALUES
      (p_id, p_org, p_contract_id, p_request_id, CASE WHEN p_request_id IS NOT NULL THEN p_unit_id END,
       v_seq, CASE WHEN v_seq = 1 THEN NULL ELSE v_seq - 1 END, p_kind, v_roster.id, v_nos, v_holders, v_seqs,
       p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, p_party);
  EXCEPTION WHEN unique_violation THEN
    -- 兩個上傳同時搶同一個序號：後到的看到對方，與 pending_exists 相同
    RETURN QUERY SELECT 'pending_exists'::text, NULL::text, NULL::text;
    RETURN;
  END;

  -- 審核台項目：項目 ID 與 subject 都是同意書 ID，payload 只放組織 ID 與綁定的 ID。只有上傳的兩個入口建項目，
  -- 所以 app_rw 直接 INSERT 的同意書沒有項目，營運者無法核對它（decide_co_owner_consent 要求項目存在）。
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (p_id, 'co_owner_consent', 'co_owner_consent', p_id, jsonb_build_object('claimant_org_id', p_org) || v_ref);

  PERFORM audit.append('co_owner_consent.upload', 'co_owner_consent', p_id,
                       v_ref || jsonb_build_object('kind', p_kind, 'covered_count', cardinality(v_nos), 'byte_size', p_byte_size));
  RETURN QUERY SELECT 'registered'::text, p_id, NULL::text;
END
$$;
REVOKE ALL ON FUNCTION org.register_co_owner_consent_core(text, text, text, text, text, text, text, jsonb, text, text, bigint, text, text) FROM PUBLIC;
