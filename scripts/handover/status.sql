-- 換手現在的狀況（#1594，ADR-0124）。npm run db:handover -- status 執行這一段。只讀，只印件數。
-- 結果的欄位（連線設定 handover.result，jsonb）：
--   handover_enabled   換手的開關（control.switches 的 handover:mandate_ended）
--   timer_enabled      每日對帳計時器的開關（timer:mandate_handover）
--   handled_by_owner   因為委託結束、現在由屋主經手、還沒結束的案件數（執行 revert 會換回的件數）
--   reverted           換回業者、現在仍由業者經手的案件數
--   待處理：委託已經無效、還沒交給屋主、業者也不能結束的案件數，依原因分開（0575 的 registry.leases_past_mandate）
--   pending_to_settle      條件都成立，下一個碰到它的交易就會交給屋主（換手關著時不會，算在這裡）
--   pending_no_owner_org   找不到屋主的組織，要人工處理
--   pending_lessor_changed 出租人已經不是委託人，要人工處理
--   proxy_owner            屋主使用代辦帳號：不換手，由業者的管理員結束案件（不是待處理，列出來對照）
--   pending_no_mandate     進行中的代管租賃案件，沒有連到委託、單位上也沒有任何委託管理案件（更早的舊資料）。
--                          沒有委託就沒有結束的那一刻，所以不在上面幾項，也不會有通知；同樣沒有人能寫，要人工處理
DO $$
DECLARE
  v_org    record;
  v_today  date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_owner  integer := 0;
  v_back   integer := 0;
  v_n      integer;
  v_m      integer;
  v_why    jsonb := '{"hand_over": 0, "no_owner_org": 0, "lessor_changed": 0, "proxy_owner": 0}';
  v_row    record;
  v_bare   integer := 0;
BEGIN
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT count(*) FILTER (WHERE u.basis = 'mandate_ended' AND u.handler_org_id <> u.org_id),
           count(*) FILTER (WHERE u.basis = 'handover_reverted')
      INTO v_n, v_m
      FROM org.case_custodies u
      JOIN org.cases k ON k.org_id = u.org_id AND k.id = u.case_id AND k.state NOT IN ('closed', 'aborted')
     WHERE u.org_id = v_org.id AND u.ended_at IS NULL;
    v_back := v_back + v_m;
    v_owner := v_owner + v_n;
    SELECT count(*)::integer INTO v_n
      FROM org.cases k
      JOIN org.case_custodies u ON u.org_id = k.org_id AND u.case_id = k.id AND u.ended_at IS NULL AND u.handler_org_id = k.org_id
     WHERE k.org_id = v_org.id AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.state NOT IN ('closed', 'aborted')
       AND org.case_prerequisite_id(k.org_id, k.id, 'managed_under') IS NULL
       AND NOT EXISTS (SELECT 1 FROM org.cases m JOIN org.case_targets t ON t.org_id = m.org_id AND t.case_id = m.id
                        WHERE m.org_id = k.org_id AND m.case_kind = 'management' AND t.rental_unit_id = k.rental_unit_id);
    v_bare := v_bare + v_n;
    FOR v_row IN SELECT d.next, count(DISTINCT d.case_id)::integer AS n FROM registry.leases_past_mandate(v_today) d GROUP BY d.next LOOP
      v_why := v_why || jsonb_build_object(v_row.next, (v_why ->> v_row.next)::integer + v_row.n);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('handover.result', jsonb_build_object(
    'handover_enabled', control.switch_on('handover:mandate_ended'),
    'timer_enabled', control.switch_on('timer:mandate_handover'),
    'handled_by_owner', v_owner,
    'reverted', v_back,
    'pending_to_settle', (v_why ->> 'hand_over')::integer,
    'pending_no_owner_org', (v_why ->> 'no_owner_org')::integer,
    'pending_lessor_changed', (v_why ->> 'lessor_changed')::integer,
    'proxy_owner', (v_why ->> 'proxy_owner')::integer,
    'pending_no_mandate', v_bare)::text, false);
END
$$
