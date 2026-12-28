-- 權限的那條線和換手的那條線是同一條（#1594 隔離盲審必改 1、2、3、5、10，ADR-0124 決議 2、4、11、15）
--
-- 0570 的做法是兩條線：業者能不能寫看委託的日期，屋主能不能寫看排程寫下的經手紀錄。排程沒跑、晚跑、上線後還沒補換手時，
-- 業者已經不能寫，屋主也還不能寫。這個檔把它們併成一條：經手紀錄。任何交易讀寫案件之前，先把已經到期、還沒寫下來的換手補完，
-- 所以經手紀錄在每一次讀寫的當下都和委託的事實一致，排程只剩下保險的作用。
--
-- 這個檔做下列事項：
--   0. 上線基準：記下上線時已經無效的委託。它們的起日是上線當下，不回填到上線之前。
--   1. 委託已經無效、仍由業者經手的案件，與下一步（交給屋主、或為什麼還不能交）。換手、對帳、待處理共用這一份。
--   2. 換手的起日：到期是期滿日的隔天 00:00，提前終止是終止的時間，不看是誰、在什麼時候把它寫下來。
--   3. 換回業者的時間是真正換回的當下，不回填到新委託的起日：屋主在那之前合法寫下的紀錄，要留在屋主經手的期間裡。
--   4. registry.settle_handovers：交易開始時補完換手。只有新版程式的交易會呼叫（app.handover_line），舊版程式不受影響。
--      每家業者每天查一次並記下來（registry.handover_marks），委託的狀態、期間或開關一變就重查，平常只多兩次索引查詢。
--   5. 業者結束案件的出口只留給代辦帳號。換手被關掉、找不到屋主的組織、出租人不是委託人：不開放，列為待處理並通知。
--   6. 建立代管租賃案件時先鎖住委託管理案件，和終止、到期排隊：兩邊誰先誰後，都不會留下沒交出去的案件。
--   7. 續約的上一件案件不再由自己經手時，資料庫不讓續約送簽（新版程式另在存檔與送簽時說明原因）。
-- 這個檔不換手（和 0570 到 0574 相同）：migration 在流量切換之前執行。換手由新版程式的第一個交易補上。

-- ============================================================================
-- 0. 上線基準

-- 換手上線時已經無效的委託管理案件。上線之前照舊規則由業者經手，系統寫的紀錄也記在業者名下，所以它們的起日是上線當下（noted_at）。
-- 只有這個檔寫入。網站的連線沒有任何權限，只經下面的定義者函式讀。
CREATE TABLE registry.handover_baseline (
  case_id  text PRIMARY KEY CHECK (case_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  noted_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON registry.handover_baseline FROM PUBLIC, app_rw;

-- baseline:start
INSERT INTO registry.handover_baseline (case_id)
SELECT c.case_id FROM registry.request_cases c
 WHERE c.case_kind = 'management'
   AND (c.state IN ('terminated', 'expired')
        OR (c.state = 'active' AND (SELECT max(t.term_end) FROM registry.case_terms t WHERE t.case_id = c.case_id) < (now() AT TIME ZONE 'Asia/Taipei')::date))
ON CONFLICT (case_id) DO NOTHING;
-- baseline:end

-- ============================================================================
-- 1. 委託已經無效、仍由業者經手的案件

-- 目前組織（業者）放著、今天仍由自己經手、還沒結束的代管租賃案件裡，委託管理已經無效的那些，和下一步（next）：
--   hand_over       交給屋主。
--   proxy_owner     屋主使用代辦帳號，不能登入。不換手，由業者的管理員結束案件。
--   no_owner_org    委託沒有來源申請，或申請沒有記屋主的組織。不換手，列為待處理。
--   lessor_changed  案件的出租人已經不是委託人（屋主換了人）。不交給舊屋主，列為待處理。
-- 委託無效：已終止、已到期，或期間已過而還沒標成到期（p_today 之前）。
-- 案件屬於哪一件委託：已連到的那一件；還沒連到任何委託時，是標的含這個單位、而且案件在它結束之前就存在的委託。
-- 換手的開關不在這裡看，由呼叫的函式看。呼叫前 app.org_id 必須是業者的組織。只給下面的定義者函式呼叫。
CREATE FUNCTION registry.leases_past_mandate(p_today date)
RETURNS TABLE (case_id text, rental_unit_id text, mandate_case_id text, mandate_state text, term_end date, owner_org_id text, owner_party_id text, held_since_basis text, next text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT k.id, k.rental_unit_id, m.id, m.state, m.term_end, r.owner_org_id, r.submitted_by_party_id, u.basis,
         CASE
           WHEN r.owner_org_id IS NULL THEN 'no_owner_org'
           WHEN EXISTS (SELECT 1 FROM registry.proxy_owners p WHERE p.org_id = r.owner_org_id) THEN 'proxy_owner'
           WHEN EXISTS (
             SELECT 1 FROM org.case_members s
              WHERE s.org_id = k.org_id AND s.case_id = k.id AND s.relation = 'lessor' AND upper_inf(s.valid_period)
                AND s.party_id NOT IN (SELECT d.party_id FROM org.case_members d WHERE d.org_id = k.org_id AND d.case_id = m.id AND d.relation = 'mandator')
                AND NOT EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users w ON w.id = om.user_id
                                 WHERE om.org_id = r.owner_org_id AND w.party_id = s.party_id)) THEN 'lessor_changed'
           ELSE 'hand_over'
         END
    FROM org.cases k
    JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL AND u.handler_org_id = k.org_id
    CROSS JOIN LATERAL (SELECT org.case_prerequisite_id(k.org_id, k.id, 'managed_under') AS id) l
    JOIN org.cases m ON m.org_id = k.org_id AND m.case_kind = 'management'
     AND CASE WHEN l.id IS NOT NULL THEN m.id = l.id
              ELSE coalesce(m.term_end >= (k.created_at AT TIME ZONE 'Asia/Taipei')::date, true)
                   AND EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = m.org_id AND t.case_id = m.id AND t.rental_unit_id = k.rental_unit_id) END
    LEFT JOIN registry.request_cases c ON c.case_id = m.id AND c.org_id = m.org_id AND c.case_kind = 'management'
    LEFT JOIN registry.mandate_requests r ON r.id = c.request_id AND r.practice_org_id = m.org_id
   WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
     AND (m.state IN ('terminated', 'expired') OR (m.state = 'active' AND m.term_end < p_today))
$$;
REVOKE ALL ON FUNCTION registry.leases_past_mandate(date) FROM PUBLIC;

-- 目前組織（業者）放著、因為委託結束而由屋主經手、還沒結束的案件裡，同一家業者、同一個委託人的新委託今天已經有效的那些。
-- 先用「這個單位上有這位委託人生效中的委託」篩一次，剩下的才逐件比期間：平常是零列，每個交易都問也不貴。
-- p_mandate_case_id 有值時只看那一件委託的標的單位。呼叫前 app.org_id 必須是業者的組織。只給下面的定義者函式呼叫。
CREATE FUNCTION registry.leases_to_take_back(p_today date, p_mandate_case_id text)
RETURNS TABLE (custody_id text, case_id text, owner_org_id text, mandate_case_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, k.id, u.handler_org_id, n.case_id
    FROM org.case_custodies u
    JOIN org.cases k ON k.org_id = u.org_id AND k.id = u.case_id AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
    CROSS JOIN LATERAL (SELECT registry.mandate_on_day(u.org_id, k.rental_unit_id, u.handler_org_id, p_today) AS case_id) n
   WHERE u.org_id = current_setting('app.org_id', true) AND u.ended_at IS NULL AND u.basis = 'mandate_ended' AND u.handler_org_id <> u.org_id
     AND EXISTS (
       SELECT 1 FROM registry.request_mandate_scopes s
         JOIN registry.mandate_requests r ON r.id = s.request_id AND r.practice_org_id = u.org_id AND r.kind = 'management' AND r.owner_org_id = u.handler_org_id
         JOIN registry.request_cases rc ON rc.case_id = s.case_id AND rc.request_id = s.request_id AND rc.org_id = u.org_id AND rc.case_kind = 'management' AND rc.state = 'active'
        WHERE s.org_id = u.org_id AND s.rental_unit_id = k.rental_unit_id)
     AND (p_mandate_case_id IS NULL
          OR EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = u.org_id AND t.case_id = p_mandate_case_id AND t.rental_unit_id = k.rental_unit_id))
     AND n.case_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION registry.leases_to_take_back(date, text) FROM PUBLIC;

-- ============================================================================
-- 2. 換手

-- 委託管理案件已經無效：底下還沒結束的代管租賃案件改由屋主經手。回換了幾件。和 0570 的版本比，改了三件事：
--   - 期間已過、還沒標成到期的委託一律算無效，不必等排程把它標成到期，也不分是誰呼叫。
--   - 起日是委託結束的那一刻，不是呼叫的時間：
--       到期（含還沒標成到期）    期滿日的隔天 00:00（台北時間）。
--       提前終止                  終止的時間。終止的那個交易自己呼叫時（p_ending_now）用當下：它等過進行中的寫入，當下才晚於那些寫入。
--     起日不得早於下列兩個時間，早於時取較晚的：
--       上線基準（registry.handover_baseline）   上線時已經無效的委託，上線之前照舊規則由業者經手。
--       換手的開關最後一次打開的時間              關掉的期間沒有換手，打開之後才接著算。
--     也不會晚於現在。示範資料的種子一律用當下：它寫入的版本紀錄都是真實時間。
--   - 只鎖要換的那幾件的經手紀錄。沒有案件要換時什麼都不鎖，所以每個交易都呼叫一次也不會讓寫入互等。
-- 其他條件（屋主的組織、代辦帳號、出租人就是委託人、同一家業者接續時只改連）和 0570 相同，由 registry.leases_past_mandate 判斷。
DROP FUNCTION registry.hand_over_ended_mandate(text, timestamptz, boolean);
CREATE FUNCTION registry.hand_over_ended_mandate(p_mandate_case_id text, p_now timestamptz, p_ending_now boolean) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_today   date := (p_now AT TIME ZONE 'Asia/Taipei')::date;
  v_mandate record;
  v_due     timestamptz;
  v_floor   timestamptz;
  v_at      timestamptz;
  v_day     date;
  v_lease   record;
  v_next    text;
  v_n       integer := 0;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.hand_over_ended_mandate 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  PERFORM control.require_clock_w(p_now, 'registry.hand_over_ended_mandate');
  IF NOT control.switch_on('handover:mandate_ended') THEN
    RETURN 0;
  END IF;
  -- 先看有沒有要換的，沒有就不鎖
  SELECT d.mandate_state AS state, d.term_end, d.owner_org_id, d.owner_party_id INTO v_mandate
    FROM registry.leases_past_mandate(v_today) d WHERE d.mandate_case_id = p_mandate_case_id AND d.next = 'hand_over' LIMIT 1;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;
  -- 鎖住要換的經手紀錄，等進行中的寫入提交。之後每一句都重新查：等的時候可能已經被別的交易換走
  PERFORM 1 FROM org.case_custodies u
    WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.handler_org_id = v_org
      AND u.case_id IN (SELECT d.case_id FROM registry.leases_past_mandate(v_today) d WHERE d.mandate_case_id = p_mandate_case_id AND d.next = 'hand_over')
    ORDER BY u.id FOR UPDATE;

  v_due := CASE
    WHEN v_mandate.state = 'terminated' THEN
      (SELECT max(e.occurred_at) FROM org.case_events e
        WHERE e.org_id = v_org AND e.case_id = p_mandate_case_id AND e.to_state = 'terminated' AND e.from_state IS DISTINCT FROM 'terminated')
    ELSE (v_mandate.term_end + 1)::timestamp AT TIME ZONE 'Asia/Taipei'
  END;
  v_floor := greatest(
    coalesce((SELECT b.noted_at FROM registry.handover_baseline b WHERE b.case_id = p_mandate_case_id), '-infinity'),
    coalesce((SELECT s.updated_at FROM control.switches s WHERE s.name = 'handover:mandate_ended' AND s.enabled), '-infinity'));
  v_at := CASE
    WHEN session_user = 'demo_seeder' OR (p_ending_now AND v_mandate.state = 'terminated') THEN clock_timestamp()
    ELSE least(greatest(coalesce(v_due, clock_timestamp()), v_floor), clock_timestamp())
  END;
  v_day := (v_at AT TIME ZONE 'Asia/Taipei')::date;

  FOR v_lease IN
    SELECT d.case_id AS id, d.rental_unit_id FROM registry.leases_past_mandate(v_today) d
     WHERE d.mandate_case_id = p_mandate_case_id AND d.next = 'hand_over' ORDER BY d.case_id
  LOOP
    v_next := registry.mandate_on_day(v_org, v_lease.rental_unit_id, v_mandate.owner_org_id, v_day);
    IF v_next IS NOT NULL THEN
      PERFORM org.relink_mandate(v_lease.id, v_next);
      CONTINUE;
    END IF;
    PERFORM org.transfer_case(v_lease.id, v_mandate.owner_org_id, 'mandate_ended', p_mandate_case_id, v_at, p_now);
    v_n := v_n + 1;
  END LOOP;

  IF v_n > 0 THEN
    PERFORM registry.notify_case_transfer(v_mandate.owner_org_id, v_mandate.owner_party_id, 'mandate.handed_over', '/owner/cases/' || p_mandate_case_id,
      '委託管理已結束，租約由你經手',
      format('從 %s 起，%s 件進行中的租約由你經手，承租人不必重新簽約。第一次登錄收款前，請先選收款帳戶。業者手上的押金、已收的租金、文件與鑰匙，請和業者確認交還。',
             to_char(v_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD'), v_n));
    PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.handed_over', '/cases/' || p_mandate_case_id,
      '委託管理已結束，案件不能再修改',
      format('委託期間到 %s。底下 %s 件代管租賃案件，從 %s 起你不能再修改，仍能查看自己經手期間的紀錄。',
             to_char(coalesce(v_mandate.term_end, (v_at AT TIME ZONE 'Asia/Taipei')::date), 'YYYY-MM-DD'), v_n, to_char(v_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD')));
  END IF;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.hand_over_ended_mandate(text, timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.hand_over_ended_mandate(text, timestamptz, boolean) TO app_rw;

-- ============================================================================
-- 3. 對帳：換手與換回

-- 目前組織的案件，經手方和今天的委託是否一致，不一致就補上。交易開始時（registry.settle_handovers）、每日排程與委託生效時呼叫，重複執行不多寫。
-- 回換手與換回的件數。和 0570 的版本比：
--   - 換回的時間是真正換回的當下（等到經手紀錄的鎖之後的時間），不回填到新委託的起日或它簽完的時間。
--     新委託的起日到了、還沒有人換回之前，屋主仍是經手方，他寫的紀錄是合法的。迄日回填到那些紀錄之前，
--     屋主之後查自己經手期間的紀錄就少了那一段（org.case_record_as_of 以迄日為界）。
--   - p_mandate_case_id 有值時（委託生效的交易）只換回那一件委託的標的單位上的案件，不補交：那幾筆經手紀錄在交易寫任何東西之前
--     已經由 org.lock_mandate_leases 鎖住，所以不會在寫過稽核鏈之後才去鎖別的案件。
--   - 候選的案件先查出來，沒有就不鎖、不寫。
DROP FUNCTION registry.reconcile_case_handlers(timestamptz, boolean);
CREATE FUNCTION registry.reconcile_case_handlers(p_now timestamptz, p_mandate_case_id text) RETURNS TABLE (handed_over integer, taken_back integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_today   date := (p_now AT TIME ZONE 'Asia/Taipei')::date;
  v_mandate text;
  v_back    record;
  v_seen    jsonb := '{}';
  v_to      integer := 0;
  v_from    integer := 0;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.reconcile_case_handlers 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  PERFORM control.require_clock_w(p_now, 'registry.reconcile_case_handlers');

  IF p_mandate_case_id IS NULL AND control.switch_on('handover:mandate_ended') THEN
    -- 依委託案件的編號由新到舊：同一個單位有好幾份結束的委託時，由最近的那一份交給它的屋主
    FOR v_mandate IN
      SELECT DISTINCT d.mandate_case_id FROM registry.leases_past_mandate(v_today) d WHERE d.next = 'hand_over' ORDER BY d.mandate_case_id DESC
    LOOP
      v_to := v_to + registry.hand_over_ended_mandate(v_mandate, p_now, false);
    END LOOP;
  END IF;

  IF EXISTS (SELECT 1 FROM registry.leases_to_take_back(v_today, p_mandate_case_id)) THEN
    PERFORM 1 FROM org.case_custodies u
      WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.id IN (SELECT b.custody_id FROM registry.leases_to_take_back(v_today, p_mandate_case_id) b)
      ORDER BY u.id FOR UPDATE;
    FOR v_back IN SELECT b.case_id, b.owner_org_id, b.mandate_case_id FROM registry.leases_to_take_back(v_today, p_mandate_case_id) b ORDER BY b.case_id LOOP
      PERFORM org.transfer_case(v_back.case_id, v_org, 'mandate_started', v_back.mandate_case_id, clock_timestamp(), p_now);
      PERFORM org.relink_mandate(v_back.case_id, v_back.mandate_case_id);
      v_from := v_from + 1;
      v_seen := v_seen || jsonb_build_object(v_back.mandate_case_id, v_back.owner_org_id);
    END LOOP;
    FOR v_back IN SELECT s.key AS mandate_case_id, s.value AS owner_org_id FROM jsonb_each_text(v_seen) s LOOP
      PERFORM registry.notify_case_transfer(v_back.owner_org_id, NULL, 'mandate.taken_back', '/owner/cases/' || v_back.mandate_case_id,
        '新的委託管理開始，租約改由業者經手', '新的委託期間已經開始。你在空檔經手的租約改由業者處理，你仍能查看自己經手期間的紀錄。');
      PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.taken_back', '/cases/' || v_back.mandate_case_id,
        '新的委託管理開始，租約由你經手', '新的委託期間已經開始，原本的代管租賃案件由你接著處理。第一次登錄收款前，請先選收款帳戶，並確認負責的管理人員。');
    END LOOP;
  END IF;
  RETURN QUERY SELECT v_to, v_from;
END
$$;
REVOKE ALL ON FUNCTION registry.reconcile_case_handlers(timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reconcile_case_handlers(timestamptz, text) TO app_rw;

-- ============================================================================
-- 5. 待處理：委託已經無效、還不能交給屋主的案件

-- 業者結束案件的出口只留給代辦帳號（下面的 registry.case_without_successor）。其他不能交出去的案件，寫入照舊凍結，也沒有結束的出口：
-- 把原本的租約結束掉是不能復原的結果，不拿來當換手故障或資料缺漏的備援。這些案件列為待處理，各通知一次：
--   handover_disabled  換手被維運關掉。打開之後自動交給屋主。業者與屋主各一則。
--   no_owner_org       找不到屋主的組織。只通知業者。
--   lessor_changed     出租人已經不是委託人。只通知業者。
-- 每一件委託、每一種原因各通知一次（通知種類是 mandate.pending_<原因>，連結是那一件委託），本文只寫件數。只給下面的函式呼叫。
CREATE FUNCTION registry.notify_handover_pending(p_today date) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org text := current_setting('app.org_id', true);
  v_off boolean := NOT control.switch_on('handover:mandate_ended');
  v_row record;
  v_n   integer := 0;
BEGIN
  FOR v_row IN
    SELECT d.mandate_case_id, CASE WHEN d.next = 'hand_over' THEN 'handover_disabled' ELSE d.next END AS reason,
           max(d.owner_org_id) AS owner_org_id, max(d.owner_party_id) AS owner_party_id, count(*)::integer AS n
      FROM registry.leases_past_mandate(p_today) d
     WHERE d.next IN ('no_owner_org', 'lessor_changed')
        -- 退版時換回業者的案件（0574）已經各通知過一則「系統暫時停用」，不再重複
        OR (d.next = 'hand_over' AND v_off AND d.held_since_basis <> 'handover_reverted')
     GROUP BY 1, 2 ORDER BY 1, 2
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM org.notifications n
                           WHERE n.org_id = v_org AND n.kind = 'mandate.pending_' || v_row.reason AND n.link_path = '/cases/' || v_row.mandate_case_id);
    PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.pending_' || v_row.reason, '/cases/' || v_row.mandate_case_id,
      '委託管理已結束，案件等待處理',
      format('委託期間已經結束。底下 %s 件代管租賃案件%s這段期間案件不能修改，也不能由你結束。', v_row.n,
        CASE v_row.reason
          WHEN 'handover_disabled' THEN '暫時還不能交給屋主：系統暫時停用「委託結束後由屋主經手」，恢復之後會自動交給屋主並再通知你。'
          WHEN 'no_owner_org' THEN '找不到可以接手的屋主帳號，請聯絡平台處理。'
          ELSE '的出租人已經不是這份委託的委託人，系統不會自動交給原委託人，請聯絡平台處理。' END));
    IF v_row.reason = 'handover_disabled' THEN
      PERFORM registry.notify_case_transfer(v_row.owner_org_id, v_row.owner_party_id, 'mandate.pending_handover_disabled', '/owner/cases/' || v_row.mandate_case_id,
        '委託管理已結束，租約暫時還不能由你處理',
        format('委託期間已經結束。系統暫時停用「委託結束後由屋主經手」，%s 件租約在恢復之後會自動交給你，並再通知你。租約不受影響，仍由你和承租人履行。', v_row.n));
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_handover_pending(date) FROM PUBLIC;

-- 委託已經無效、而且屋主使用代辦帳號（不能登入）的代管租賃案件：業者仍是經手方，由業者的管理員把案件結束。只有這一種情況有這個出口。
-- 0570 的版本另外放行「找不到屋主的組織」與「換手被關掉」，這裡收回（#1594 驗收：其他情況沒有這個動作）。
-- 只回答「屋主是不是代辦帳號」，委託還有沒有效由 registry.on_behalf_mandate 回答。
-- 誰能呼叫：app_rw，在案件所在組織的交易裡。案件不是目前組織的、已交出去的，都回 false。
CREATE OR REPLACE FUNCTION registry.case_without_successor(p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((
    SELECT EXISTS (SELECT 1 FROM registry.proxy_owners p WHERE p.org_id = o.owner_org_id)
      FROM org.cases k
      CROSS JOIN LATERAL (
        SELECT coalesce(
          (SELECT r.owner_org_id FROM registry.request_cases c JOIN registry.mandate_requests r ON r.id = c.request_id
            WHERE c.org_id = k.org_id AND c.case_id = org.case_prerequisite_id(k.org_id, k.id, 'managed_under')),
          (SELECT r.owner_org_id FROM registry.mandate_requests r WHERE r.id = k.source_request_id AND r.practice_org_id = k.org_id),
          (SELECT m.owner_org_id FROM registry.request_mandate_scopes s JOIN registry.mandate_requests m ON m.id = s.request_id AND m.practice_org_id = k.org_id
            WHERE s.org_id = k.org_id AND s.rental_unit_id = k.rental_unit_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)) AS owner_org_id) o
     WHERE k.id = p_case_id AND k.org_id = nullif(current_setting('app.org_id', true), '') AND k.case_kind = 'lease' AND k.business_type = 'managed'
       AND k.handled_as IS NULL AND NOT org.is_handed_over('case', k.id)), false)
$$;

-- ============================================================================
-- 4. 交易開始時補完換手

-- 「這家業者今天查過了」的記號。查一次「有沒有到期的換手」要掃過這家業者全部進行中的代管租賃案件，每個交易都查太貴
-- （實測 200 件時每個交易多 150 毫秒以上，src/lib/case-store/handover-lock-order.pg.test.ts）。
-- 會讓答案改變的事情只有三種，所以查過之後記下來，三種都沒發生就不再查：
--   日期換了一天（到期與新委託的起日都以台北日期為準）      記號的 settled_on 不是今天就重查。
--   委託管理案件的狀態或期間改了（終止、到期、生效）        觸發器在 registry.handover_changes 記一筆。
--   換手的開關動過                                          觸發器記一筆，不分組織。
-- 其他較少見的改變（代辦帳號改成一般帳號、出租人改回委託人）最晚隔天重查時補上。
-- 兩張表都只新增、不更新：每個交易開始時都會走到這裡，更新同一列會讓交易互等（一個交易握著那一列沒提交，別人的 BEGIN 就卡住）。
-- 記號記下檢查當時的快照下限（snapshot_xmin）：交易編號小於它的都已經結束，檢查時一定看得到它們的改動。
-- 之後只要有交易編號大於等於它的改動紀錄，就當成沒查過。所以不會有「改動提交在檢查之後、記號卻仍然有效」的空隙。
-- 記號只是「不必再查」的捷徑，不是事實的來源：沒有記號只會多查一次，不會少換。網站的連線沒有任何權限。
CREATE TABLE registry.handover_marks (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        text NOT NULL REFERENCES control.orgs (id),
  settled_on    date NOT NULL,
  snapshot_xmin xid8 NOT NULL
);
CREATE INDEX handover_marks_by_org ON registry.handover_marks (org_id, settled_on);
REVOKE ALL ON registry.handover_marks FROM PUBLIC, app_rw;

-- org_id 是空的代表每一家業者都要重查（開關動過）。
CREATE TABLE registry.handover_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     text REFERENCES control.orgs (id),
  changed_by xid8 NOT NULL DEFAULT pg_current_xact_id(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX handover_changes_by_org ON registry.handover_changes (org_id, changed_by);
REVOKE ALL ON registry.handover_changes FROM PUBLIC, app_rw;

CREATE FUNCTION registry.note_mandate_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO registry.handover_changes (org_id) VALUES (NEW.org_id);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.note_mandate_change() FROM PUBLIC;
CREATE TRIGGER cases_mandate_changed_recheck_handover AFTER UPDATE OF state, term_start, term_end ON org.cases
  FOR EACH ROW WHEN (NEW.case_kind = 'management' AND (OLD.state, OLD.term_start, OLD.term_end) IS DISTINCT FROM (NEW.state, NEW.term_start, NEW.term_end))
  EXECUTE FUNCTION registry.note_mandate_change();

CREATE FUNCTION registry.note_handover_switch_change() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO registry.handover_changes (org_id) VALUES (NULL);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.note_handover_switch_change() FROM PUBLIC;
CREATE TRIGGER switches_changed_recheck_handover AFTER INSERT OR UPDATE ON control.switches
  FOR EACH ROW WHEN (NEW.name = 'handover:mandate_ended') EXECUTE FUNCTION registry.note_handover_switch_change();

-- 一個業者組織的案件：到期的換手與換回補上，還不能交出去的通知一次。同一個交易對同一個組織只做一次（app.settled_orgs）；
-- 今天查過、之後沒有會改變答案的事時不再查（registry.handover_marks）。
-- 執行期間把交易的設定換成「系統在這個業者組織工作」，結束後原樣還原：稽核的行為者是系統，不是剛好碰到的那位使用者。
-- 只給下面兩個函式呼叫。
CREATE FUNCTION registry.settle_org(p_org_id text) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_names text[] := ARRAY['app.org_id', 'app.actor_org_id', 'app.actor_case_id', 'app.party_id', 'app.operator_id', 'app.ticket_id', 'app.system_task', 'app.handover_line'];
  v_saved text[];
  v_done  text := coalesce(current_setting('app.settled_orgs', true), '');
  v_now   timestamptz := control.clock_now();
  v_today date := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
  v_n     integer := 0;
  i       integer;
  v_seen  xid8;
  v_xmin  xid8;
BEGIN
  -- 示範資料的種子不補：它照規格的時間順序回溯寫入，交易開始時的「今天」不是它正在寫的那一天。
  -- 種子要換手時自己呼叫正式的入口；種子跑完之後，網站的第一個交易會把到期的補上
  IF p_org_id IS NULL OR session_user = 'demo_seeder' OR position(p_org_id IN v_done) > 0 THEN
    RETURN 0;
  END IF;
  PERFORM set_config('app.settled_orgs', v_done || ' ' || p_org_id, true);
  -- 今天查過、之後委託與開關都沒有變：不必再查（見 registry.handover_marks）
  SELECT max(m.snapshot_xmin) INTO v_seen FROM registry.handover_marks m WHERE m.org_id = p_org_id AND m.settled_on = v_today;
  IF v_seen IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM registry.handover_changes c WHERE (c.org_id = p_org_id OR c.org_id IS NULL) AND c.changed_by >= v_seen) THEN
    RETURN 0;
  END IF;
  -- 交易編號小於這個值的都已經結束：下面每一句都看得到它們的改動
  v_xmin := pg_snapshot_xmin(pg_current_snapshot());
  SELECT array_agg(coalesce(current_setting(n, true), '') ORDER BY o) INTO v_saved FROM unnest(v_names) WITH ORDINALITY AS t (n, o);
  PERFORM set_config(n, '', true) FROM unnest(v_names) AS t (n);
  PERFORM set_config('app.org_id', p_org_id, true), set_config('app.system_task', '1', true);

  IF EXISTS (SELECT 1 FROM registry.leases_past_mandate(v_today)) OR EXISTS (SELECT 1 FROM registry.leases_to_take_back(v_today, NULL)) THEN
    SELECT r.handed_over + r.taken_back INTO v_n FROM registry.reconcile_case_handlers(v_now, NULL) r;
    PERFORM registry.notify_handover_pending(v_today);
  END IF;

  -- 記下今天查過（新增一列，不等任何人），並清掉今天以前的記號與兩天前的改動紀錄。別的交易正握著的列跳過，下次再清
  INSERT INTO registry.handover_marks (org_id, settled_on, snapshot_xmin) VALUES (p_org_id, v_today, v_xmin);
  DELETE FROM registry.handover_marks m
   WHERE m.ctid IN (SELECT x.ctid FROM registry.handover_marks x WHERE x.org_id = p_org_id AND x.settled_on < v_today FOR UPDATE SKIP LOCKED);
  DELETE FROM registry.handover_changes c
   WHERE c.ctid IN (SELECT x.ctid FROM registry.handover_changes x
                     WHERE (x.org_id = p_org_id OR x.org_id IS NULL) AND x.changed_at < clock_timestamp() - interval '2 days' FOR UPDATE SKIP LOCKED);

  FOR i IN 1 .. array_length(v_names, 1) LOOP
    PERFORM set_config(v_names[i], v_saved[i], true);
  END LOOP;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.settle_org(text) FROM PUBLIC;

-- 交易開始時呼叫：這個交易會讀寫到的案件，經手紀錄先補到和委託的事實一致。回換手與換回的件數，平常是 0。
-- 哪些業者組織：交易的組織自己（它是業者）、把物件委託出去的業者（它是屋主），沒有組織的交易則是這個人有成員身分的案件所在的組織。
-- 只有新版程式的交易呼叫：withTx 開交易時設定 app.handover_line = 1 並呼叫這裡。舊版程式不設定也不呼叫，
-- 所以 migration 跑完到流量切換之間、以及退版之後，不會有案件在舊版程式下換手。
-- 示範資料的種子（session_user 是 demo_seeder）不補，原因見 registry.settle_org。
-- 誰能呼叫：app_rw。只把經手紀錄補到和事實一致，不回傳任何一筆資料。
CREATE FUNCTION registry.settle_handovers() RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_orgs  text[];
  v_n     integer := 0;
  v_each  text;
BEGIN
  IF coalesce(current_setting('app.handover_line', true), '') <> '1' OR session_user = 'demo_seeder' THEN
    RETURN 0;
  END IF;
  IF v_org IS NOT NULL THEN
    SELECT array_agg(DISTINCT x.id ORDER BY x.id) INTO v_orgs
      FROM (SELECT v_org AS id
            UNION ALL
            SELECT r.practice_org_id FROM registry.mandate_requests r WHERE r.owner_org_id = v_org AND r.kind = 'management') x;
  ELSIF v_party IS NOT NULL THEN
    SELECT array_agg(DISTINCT m.org_id ORDER BY m.org_id) INTO v_orgs
      FROM org.case_members m WHERE m.party_id = v_party AND upper_inf(m.valid_period);
  END IF;
  FOREACH v_each IN ARRAY coalesce(v_orgs, '{}') LOOP
    v_n := v_n + registry.settle_org(v_each);
  END LOOP;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.settle_handovers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.settle_handovers() TO app_rw;

-- 和 0535 相同，只加一件事：新版程式的交易問「現在的經手方」之前，先把這個組織到期的換手補完。
-- 有組織或有身分的交易在開始時已經補過，這裡不會重做；沒有脈絡的入口（公開連結、簽署回報查到案件之後才切過來）靠這裡。
CREATE OR REPLACE FUNCTION org.lock_current_handler(p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := current_setting('app.org_id', true);
  v_handler text;
BEGIN
  IF p_case_id IS NOT NULL AND coalesce(current_setting('app.handover_line', true), '') = '1' THEN
    PERFORM registry.settle_org(nullif(v_org, ''));
  END IF;
  LOOP
    SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL FOR SHARE;
    EXIT WHEN FOUND OR NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.ended_at IS NULL);
  END LOOP;
  RETURN v_handler;
END
$$;

-- ============================================================================
-- 6. 建立代管租賃案件和委託結束排隊

-- 建立代管租賃案件的交易，在寫任何東西之前鎖住它所依據的委託管理案件（FOR SHARE），到提交才放開。
-- 終止與到期更新同一列的狀態（FOR NO KEY UPDATE，和 FOR SHARE 互斥；FOR KEY SHARE 擋不住它），所以兩邊排隊：
--   建立先拿到鎖   終止等建立提交，之後才查底下的案件，查得到剛建立的那一件，同一個交易交給屋主。
--   終止先拿到鎖   建立等終止提交，等到之後重新查，委託已經不在生效中，這裡回 false，呼叫端不建立。
-- 所以不論誰先誰後，都不會留下一件委託已經結束、卻還在業者手上的新案件。
-- 回 true 代表鎖到了、而且這個單位今天有生效中的委託管理（期間內）。誰能呼叫：app_rw，在業者組織的交易裡。
CREATE FUNCTION org.lock_valid_mandate_for_unit(p_unit_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := current_setting('app.org_id', true);
  v_today date := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
  PERFORM 1 FROM org.cases m
    WHERE m.org_id = v_org AND m.case_kind = 'management' AND m.state = 'active'
      AND coalesce(m.term_start <= v_today, true) AND coalesce(m.term_end >= v_today, true)
      AND EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = m.org_id AND t.case_id = m.id AND t.rental_unit_id = p_unit_id)
    ORDER BY m.id FOR SHARE;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION org.lock_valid_mandate_for_unit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_valid_mandate_for_unit(text) TO app_rw;

-- ============================================================================
-- 7. 續約的上一件案件不再由自己經手時，不得送簽

-- 屋主在經手期間建了續約草稿，之後上一件案件換回業者經手（同一家業者的新委託開始，或退版時換回）：
-- 續約的守門（起日接在上一份之後、承租人和上一份相同）都要讀上一件案件，屋主的組織這時已經讀不到它。
-- 新版程式在存檔與送簽時擋下並說明（src/lib/case-store/renewal.ts 的 RenewalSourceUnavailable）；這裡是資料庫這一層的最後防線，
-- 舊版程式（退版之後）認不得放在別的組織的上一件案件，會把這份草稿當成一般新約，也由這裡擋下。
-- 回 true：不是續約案件、上一件案件就在自己的組織，或上一件案件今天由這個組織經手。只回是或否。
CREATE FUNCTION org.renewal_source_in_hand(p_org_id text, p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM org.case_renewals r
     WHERE r.org_id = p_org_id AND r.case_id = p_case_id AND r.source_org_id <> r.org_id
       AND NOT EXISTS (SELECT 1 FROM org.case_custodies u
                        WHERE u.org_id = r.source_org_id AND u.case_id = r.source_case_id AND u.ended_at IS NULL AND u.handler_org_id = r.org_id))
$$;
REVOKE ALL ON FUNCTION org.renewal_source_in_hand(text, text) FROM PUBLIC;

CREATE FUNCTION org.contracts_renewal_source_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.case_id IS NOT NULL AND NOT org.renewal_source_in_hand(NEW.org_id, NEW.case_id) THEN
    RAISE EXCEPTION '續約的上一件案件現在不是由你經手，這份續約不能送簽' USING ERRCODE = '23514', CONSTRAINT = 'contracts_renewal_source_in_hand';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_renewal_source_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.renewal_source_in_hand(text, text) TO app_rw;
CREATE TRIGGER contracts_renewal_source_guard BEFORE UPDATE OF status ON org.contracts
  FOR EACH ROW WHEN (NEW.status = 'signing' AND OLD.status IS DISTINCT FROM 'signing') EXECUTE FUNCTION org.contracts_renewal_source_guard();
