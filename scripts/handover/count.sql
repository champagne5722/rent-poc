-- 現在執行換手，會把幾件案件交給屋主（#1594，ADR-0124）。npm run db:handover -- count 執行這一段。
--
-- 只讀，什麼都不改。部署前就能跑：只用換手上線之前就有的表與函式，所以還沒執行新 migration 的資料庫也能數。
-- 條件和資料庫的換手函式相同（上線後補換手的呼叫方式：期間已過還沒標成到期的也算，接續看今天），另外說明沒有換的原因。
-- 兩邊有沒有一致，由 src/lib/case-store/handover-ops.test.ts 用同一批資料比對。只印件數，不印編號、姓名與地址。
--
-- 結果的欄位（連線設定 handover.result，jsonb）：
--   hand_over             會交給屋主的案件數。等於下面三項的和
--   terminated            其中：委託已終止
--   expired               其中：委託已到期
--   term_passed           其中：委託期間已過，排程還沒標成到期
--   continues             不換：同一家業者、同一位屋主的新委託今天已經有效，案件改連過去
--   proxy_owner           不換：屋主使用代辦帳號，不能登入，由業者的管理員結束案件
--   no_owner_org          不換：找不到屋主的組織（沒有來源申請的舊委託）
--   lessor_not_mandator   不換：案件的出租人不是委託人
DO $$
DECLARE
  v_today  date := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
  v_org    record;
  v_m      record;
  v_lease  record;
  v_why    text;
  -- 租賃案件編號對原因。只留在這個區塊裡，不輸出
  v_result jsonb := '{}';
  v_counts jsonb;
  c_moves  constant text[] := ARRAY['terminated', 'expired', 'term_passed'];
  -- 已經有結果、不必再看更舊的委託：換手或接續
  c_final  constant text[] := ARRAY['terminated', 'expired', 'term_passed', 'continues'];
BEGIN
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    -- 結束的委託管理案件，由新到舊：同一件租賃案件由最近的那一份委託決定
    FOR v_m IN
      SELECT m.id AS case_id,
             CASE WHEN coalesce(c.state, m.state) = 'active' THEN 'term_passed' ELSE coalesce(c.state, m.state) END AS ended,
             r.owner_org_id,
             EXISTS (SELECT 1 FROM registry.proxy_owners p WHERE p.org_id = r.owner_org_id) AS proxy
        FROM org.cases m
        LEFT JOIN registry.request_cases c ON c.case_id = m.id AND c.org_id = m.org_id AND c.case_kind = 'management'
        LEFT JOIN registry.mandate_requests r ON r.id = c.request_id AND r.practice_org_id = m.org_id
       WHERE m.org_id = v_org.id AND m.case_kind = 'management'
         AND (coalesce(c.state, m.state) IN ('terminated', 'expired')
              OR (coalesce(c.state, m.state) = 'active' AND (SELECT max(t.term_end) FROM registry.case_terms t WHERE t.case_id = m.id) < v_today))
       ORDER BY m.id DESC
    LOOP
      -- 底下、仍由業者經手、還沒結束的代管租賃案件：已連到這件委託，或還沒連到任何委託而單位是它的標的
      FOR v_lease IN
        SELECT k.id, k.rental_unit_id FROM org.cases k
          JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL AND u.handler_org_id = k.org_id
         WHERE k.org_id = v_org.id AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
           AND coalesce(org.case_prerequisite_id(k.org_id, k.id, 'managed_under') = v_m.case_id,
                        EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = k.org_id AND t.case_id = v_m.case_id AND t.rental_unit_id = k.rental_unit_id))
         ORDER BY k.id
      LOOP
        -- 較新的委託已經決定換手或接續：不再看更舊的
        CONTINUE WHEN (v_result ->> v_lease.id) = ANY (c_final);
        v_why := CASE
          WHEN v_m.owner_org_id IS NULL THEN 'no_owner_org'
          WHEN v_m.proxy THEN 'proxy_owner'
          WHEN EXISTS (
            SELECT 1 FROM org.case_members l
             WHERE l.org_id = v_org.id AND l.case_id = v_lease.id AND l.relation = 'lessor' AND upper_inf(l.valid_period)
               AND l.party_id NOT IN (SELECT d.party_id FROM org.case_members d WHERE d.org_id = v_org.id AND d.case_id = v_m.case_id AND d.relation = 'mandator')
               AND NOT EXISTS (SELECT 1 FROM control.org_memberships om JOIN control.users w ON w.id = om.user_id
                                WHERE om.org_id = v_m.owner_org_id AND w.party_id = l.party_id)) THEN 'lessor_not_mandator'
          WHEN EXISTS (
            SELECT 1 FROM registry.request_mandate_scopes s
              JOIN registry.mandate_requests nr ON nr.id = s.request_id AND nr.practice_org_id = v_org.id AND nr.kind = 'management'
              JOIN registry.request_cases nc ON nc.case_id = s.case_id AND nc.request_id = s.request_id AND nc.org_id = v_org.id
                                            AND nc.case_kind = 'management' AND nc.state = 'active'
              LEFT JOIN registry.case_terms nt ON nt.case_id = nc.case_id AND nt.rental_unit_id = s.rental_unit_id
             WHERE s.org_id = v_org.id AND s.rental_unit_id = v_lease.rental_unit_id AND nr.owner_org_id = v_m.owner_org_id
               AND registry.mandate_request_status_at(nr.status, nr.link_expires_at, nr.submitted_at, nr.accepted_at, nr.contract_sent_at, control.clock_now()) = 'completed'
               AND registry.request_grants_property(nr.id, v_lease.rental_unit_id)
               AND coalesce(nt.term_start <= v_today, true) AND coalesce(nt.term_end >= v_today, true)) THEN 'continues'
          ELSE v_m.ended
        END;
        -- 已經有一個不換的原因時，只有換手或接續能蓋掉它
        CONTINUE WHEN v_result ? v_lease.id AND NOT (v_why = ANY (c_final));
        v_result := v_result || jsonb_build_object(v_lease.id, v_why);
      END LOOP;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);

  SELECT jsonb_build_object(
           'hand_over', count(*) FILTER (WHERE e.value = ANY (c_moves)),
           'terminated', count(*) FILTER (WHERE e.value = 'terminated'),
           'expired', count(*) FILTER (WHERE e.value = 'expired'),
           'term_passed', count(*) FILTER (WHERE e.value = 'term_passed'),
           'continues', count(*) FILTER (WHERE e.value = 'continues'),
           'proxy_owner', count(*) FILTER (WHERE e.value = 'proxy_owner'),
           'no_owner_org', count(*) FILTER (WHERE e.value = 'no_owner_org'),
           'lessor_not_mandator', count(*) FILTER (WHERE e.value = 'lessor_not_mandator'))
    INTO v_counts FROM jsonb_each_text(v_result) e;
  PERFORM set_config('handover.result', v_counts::text, false);
  RAISE NOTICE '現在執行換手，會交給屋主 % 件（委託已終止 %、已到期 %、期間已過還沒標成到期 %）。不換：同一家業者接續 %、代辦帳號 %、找不到屋主的組織 %、出租人不是委託人 %',
    v_counts ->> 'hand_over', v_counts ->> 'terminated', v_counts ->> 'expired', v_counts ->> 'term_passed',
    v_counts ->> 'continues', v_counts ->> 'proxy_owner', v_counts ->> 'no_owner_org', v_counts ->> 'lessor_not_mandator';
END
$$
