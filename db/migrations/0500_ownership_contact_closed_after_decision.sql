-- 衝突個案決定之後不能再記聯絡（#1521 第 3 項，ADR-0121 決議 4）。
--
-- 之前：registry.record_ownership_contact 只查個案存在與聯絡時間的界線，個案已決定時仍可記錄。
--   審核台的畫面只在個案未決定時給聯絡表單，所以這條規則只有畫面在擋。舊後台頁刪除後，直接呼叫 API 或函式仍能寫進去。
-- 現在：個案已決定時回 decided，什麼都不寫。其他條件、結果代碼與權限不變。
--
-- 同時決定與記聯絡：先鎖平台鏈，再以 FOR SHARE 讀個案列。順序和 decide_ownership_conflict 相同（平台鏈，再個案列），不會互相等待而死結。
--   決定的交易還沒提交時，記聯絡等它；提交後讀到已決定，回 decided。
-- 這個檔沒有 NOTICE。

CREATE OR REPLACE FUNCTION registry.record_ownership_contact(
  p_item_id      text,
  p_contact_id   text,
  p_target       text,
  p_channel      text,
  p_outcome      text,
  p_contacted_at timestamptz
) RETURNS TABLE (outcome text, contact_id text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op   text := registry.assert_operator();
  v_c    registry.ownership_conflicts;
  v_when timestamptz := coalesce(p_contacted_at, now());
BEGIN
  IF p_contact_id IS NULL OR p_target NOT IN ('earlier', 'later') OR p_channel NOT IN ('phone', 'email', 'other')
     OR btrim(coalesce(p_outcome, '')) = '' OR length(p_outcome) > 500 THEN
    RAISE EXCEPTION '聯絡紀錄需要對象、管道與 500 字以內的結果' USING ERRCODE = '22023';
  END IF;
  -- 鎖的順序和 decide_ownership_conflict 相同：平台鏈，再個案列
  PERFORM audit.lock_platform_chain();
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF v_c.status = 'decided' THEN
    RETURN QUERY SELECT 'decided'::text, NULL::text;
    RETURN;
  END IF;
  -- 聯絡時間是營運者事後補登的（電話聯絡之後才記），所以不套用「現在前後 5 分鐘」的規則（ADR-0115 的例外）。
  -- 界線：不得早於衝突個案建立，不得晚於資料庫時間 300 秒。種子的身分也適用，只多記一筆稽核。
  IF v_when > clock_timestamp() + interval '300 seconds' OR v_when < v_c.created_at THEN
    RAISE EXCEPTION '聯絡時間不得晚於現在，也不得早於衝突建立' USING ERRCODE = '22023';
  END IF;
  PERFORM control.note_demo_write('registry.record_ownership_contact', v_when);

  INSERT INTO registry.ownership_contacts (id, conflict_id, target, channel, outcome, contacted_at, recorded_by)
  VALUES (p_contact_id, v_c.id, p_target, p_channel, btrim(p_outcome), v_when, v_op);

  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.contact', v_op, v_c.id,
    jsonb_build_object('contact_id', p_contact_id, 'target', p_target, 'channel', p_channel));
  RETURN QUERY SELECT 'recorded'::text, p_contact_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_contact(text, text, text, text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_ownership_contact(text, text, text, text, text, timestamp with time zone) TO app_rw;
