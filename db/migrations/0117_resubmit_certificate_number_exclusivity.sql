-- 補件改證號時重新判定專任（MIL-188，P0-05 AC1、AC3、AC6、AC8）。
-- 由 runner 以 app_owner 執行。編號 0117：派工單指定，0116 給 MIL-93。
--
-- 問題：0072 的 submit_practitioner 只在呼叫者「目前執業主體還沒有未結束的任職」時判定專任。
-- 補件時任職早就存在，所以不判定。補件可以把證號改成另一個值，任職的證號跟著改（0047 的 ON UPDATE CASCADE）。
-- 結果：呼叫者先登錄一個無人在職的證號，再補件改成別家已驗證在職的證號，就繞過專任判定。
-- 已驗證的任職擋改證號（23514），所以改證號只會發生在任職還是待驗證的時候。
--
-- 做法：補件而且證號改變時，不論有沒有未結束的任職，都重新判定。
--   blocked            回傳 outcome = 'blocked'。證書與任職都不寫，應用程式寫 rule.full_time_block。
--   consent_required   同一個交易把該證書的待驗證任職設成 consent_required = true，回傳 consent_required = true。
--                      應用程式寫 rule.full_time_notice 並提示要求同意書。
--   clear              待驗證任職原本因舊證號而要求同意書時，改回 false。條件見下。
--
-- 這個函式從 0072 起是「第一次登錄與換證時才判定」。本次多一個條件，證號沒改時行為與 0072 相同。
--
-- 呼叫者沒有執業主體登錄時（p_entity_id 為 NULL）：0072 因為「這時建不了任職」而不判定。
-- 證號改變時這個理由不成立。證書的證號一改，同一個人在其他組織的待驗證任職也跟著改（ON UPDATE CASCADE）。
-- 所以證號改變時一律判定，沒有執業主體登錄的組織傳 NULL，所有已驗證的任職都算別家。
--
-- consent_required 的寫入範圍：
--   設成 true：這張證書的所有待驗證任職。證號改變會連動所有任職，別的執業主體的待驗證任職同樣需要同意書。
--   改回 false：只改呼叫者目前執業主體的待驗證任職，而且同意書還沒有核對（consent_verified_at 與 consent_ended_at 為空）、
--     沒有待核對的同意書項目。已經送了同意書的任職維持 true，因為 employment_consent 的證據檔只在 consent_required 為 true 時
--     才能上傳（0048），改回 false 會留下沒有對象的同意書項目，核對時又違反 employments_consent_only_when_required。
--
-- 回傳什麼：practitioner_id、item_id、state、outcome 與 consent_required。
--   consent_required 為 true 的唯一條件：這次補件改了證號、判定結論是 consent_required，而且呼叫者目前執業主體的待驗證任職被設成要求同意書。
--   其他情況（含阻擋）一律 false，阻擋與成功的欄位形狀相同。
--   不回別家任職的起訖日、狀態、筆數或任何能推出日期的值。「今天」取資料庫的台灣日期，不收參數（exclusivity_verdict 內）。
--
-- 殘餘風險（待法務確認）：補件改證號多了一條能推出「此證書鍵在別家有已驗證在職」的路徑。
--   資訊量與 0072 登錄新證書、create_employment 相同，ADR-0017 決議 7 的訊息「此證號已有在職紀錄」也是同樣的揭露。
--   每次探測都必須是待驗證或已失效的證書，成功的探測會改動自己的證書並排一個核對項目。登錄頻率上限另案處理。
--
-- 簽名的 10 個輸入參數不變，回傳多一欄，所以 DROP 後重建，授權完整重寫。

DROP FUNCTION registry.submit_practitioner(text, text, text, text, text, date, date, text, text, text);
CREATE FUNCTION registry.submit_practitioner(
  p_practitioner_id text,
  p_kind            text,
  p_year            text,
  p_word            text,
  p_serial          text,
  p_issued_on       date,
  p_valid_until     date,
  p_expected_state  text,
  p_new_state       text,
  p_item_id         text
)
RETURNS TABLE (practitioner_id text, item_id text, state text, outcome text, consent_required boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_party     text := registry.assert_practice_member();
  v_org       text := nullif(current_setting('app.org_id', true), '');
  v_entity    text;
  v_live      boolean := false;
  v_changed   boolean := false;
  v_verdict   text;
  v_notice    boolean := false;
  v_word      text := btrim(coalesce(p_word, ''));
  v_key       text;
  v_row       registry.practitioners;
  v_open_item text;
  v_item      text;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('rental_housing_manager', 'real_estate_broker', 'real_estate_sales_agent') THEN
    RAISE EXCEPTION '證書種類不合法：%', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_year IS NULL OR p_year !~ '^[0-9]{2,4}$' OR v_word = '' OR p_serial IS NULL OR p_serial !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION '證號的年、字、號格式不合法' USING ERRCODE = '22023';
  END IF;
  IF p_issued_on IS NULL OR p_valid_until IS NULL OR p_valid_until <= p_issued_on THEN
    RAISE EXCEPTION '發證日與效期必填，且效期必須晚於發證日' USING ERRCODE = '22023';
  END IF;
  IF p_new_state IS NULL OR p_new_state <> 'pending' OR (p_expected_state IS NOT NULL AND p_expected_state NOT IN ('pending', 'lapsed')) THEN
    RAISE EXCEPTION '送件只能把證書轉成 pending，來源只能是無、pending 或 lapsed' USING ERRCODE = '22023';
  END IF;
  v_key := p_kind || ':' || p_year || ':' || v_word || ':' || p_serial;

  SELECT p.* INTO v_row FROM registry.practitioners p WHERE p.party_id = v_party AND p.certificate_kind = p_kind FOR UPDATE;
  IF v_row.id IS NULL THEN
    IF p_expected_state IS NOT NULL THEN
      RAISE EXCEPTION '證書的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_row.state IS DISTINCT FROM p_expected_state THEN
      RAISE EXCEPTION '證書的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
    END IF;
    v_changed := v_row.certificate_key <> v_key;
    -- 已驗證的任職是以舊證號核對的，證號改了就不能沿用
    IF v_changed AND EXISTS (
      SELECT 1 FROM registry.practitioner_employments m WHERE m.practitioner_id = v_row.id AND m.state = 'verified'
    ) THEN
      RAISE EXCEPTION '還有已驗證的任職，不能更改證號' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- 專任判定（MIL-186、MIL-188）。在寫任何東西之前。被阻擋時回傳結果，不丟例外，讓應用程式的稽核事件跟著交易提交。
  -- 判定的時機：證號改變，或呼叫者目前執業主體還沒有未結束的任職（第一次登錄，或舊任職失效後換證）。
  SELECT e.id INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  IF v_entity IS NOT NULL AND v_row.id IS NOT NULL THEN
    v_live := EXISTS (
      SELECT 1 FROM registry.practitioner_employments m
       WHERE m.practitioner_id = v_row.id AND m.entity_id = v_entity AND m.state <> 'lapsed'
    );
  END IF;
  IF v_changed OR (v_entity IS NOT NULL AND NOT v_live) THEN
    v_verdict := registry.exclusivity_verdict(v_key, p_kind, v_entity);
    IF v_verdict = 'blocked' THEN
      RETURN QUERY SELECT NULL::text, NULL::text, NULL::text, 'blocked'::text, false;
      RETURN;
    END IF;
  END IF;

  IF v_row.id IS NULL THEN
    INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until)
    VALUES (p_practitioner_id, v_party, p_kind, p_year, v_word, p_serial, v_key, p_issued_on, p_valid_until);
    v_row.id := p_practitioner_id;
  ELSE
    UPDATE registry.practitioners p
       SET cert_year = p_year, cert_word = v_word, cert_serial = p_serial, certificate_key = v_key,
           issued_on = p_issued_on, valid_until = p_valid_until, state = 'pending', submitted_at = now(), updated_at = now()
     WHERE p.id = v_row.id;
  END IF;

  -- 證號改變後，待驗證任職的同意書要求跟著新證號的判定走。只有證號改變時才動。
  IF v_changed THEN
    IF v_verdict = 'consent_required' THEN
      WITH flagged AS (
        UPDATE registry.practitioner_employments m
           SET consent_required = true, updated_at = now()
         WHERE m.practitioner_id = v_row.id AND m.state = 'pending'
        RETURNING m.entity_id
      )
      SELECT coalesce(bool_or(f.entity_id = v_entity), false) INTO v_notice FROM flagged f;
    ELSIF v_entity IS NOT NULL THEN
      UPDATE registry.practitioner_employments m
         SET consent_required = false, updated_at = now()
       WHERE m.practitioner_id = v_row.id AND m.entity_id = v_entity AND m.state = 'pending'
         AND m.consent_required AND m.consent_verified_at IS NULL AND m.consent_ended_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM registry.review_items r WHERE r.type = 'consent' AND r.subject_id = m.id AND r.status = 'open'
         );
    END IF;
  END IF;

  SELECT r.id INTO v_open_item FROM registry.review_items r
   WHERE r.type = 'certificate' AND r.subject_id = v_row.id AND r.status = 'open' LIMIT 1 FOR UPDATE;
  IF v_open_item IS NOT NULL THEN
    UPDATE registry.review_items r SET created_at = now() WHERE r.id = v_open_item;
    v_item := v_open_item;
  ELSE
    INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
    VALUES (p_item_id, 'certificate', 'practitioner', v_row.id, jsonb_build_object('certificate_kind', p_kind));
    v_item := p_item_id;
  END IF;
  RETURN QUERY SELECT v_row.id, v_item, 'pending'::text, 'registered'::text, v_notice;
END
$$;

-- 權限 -------------------------------------------------------------------------------
-- DROP 後再 CREATE 的函式不繼承舊授權，這裡完整重寫，與 0072 相同。exclusivity_verdict 的授權不動。
REVOKE ALL ON FUNCTION
  registry.submit_practitioner(text, text, text, text, text, date, date, text, text, text)
  FROM PUBLIC, app_rw;

GRANT EXECUTE ON FUNCTION
  registry.submit_practitioner(text, text, text, text, text, date, date, text, text, text)
  TO app_rw;
