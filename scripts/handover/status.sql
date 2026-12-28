-- 換手現在的狀況（#1594，ADR-0124）。npm run db:handover -- status 執行這一段。只讀，只印件數。
-- 結果的欄位（連線設定 handover.result，jsonb）：
--   handover_enabled   換手的開關（control.switches 的 handover:mandate_ended）
--   timer_enabled      每日對帳計時器的開關（timer:mandate_handover）
--   handled_by_owner   因為委託結束、現在由屋主經手、還沒結束的案件數（執行 revert 會換回的件數）
--   reverted           換回業者、現在仍由業者經手的案件數
DO $$
DECLARE
  v_org    record;
  v_owner  integer := 0;
  v_back   integer := 0;
  v_n      integer;
  v_m      integer;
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
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('handover.result', jsonb_build_object(
    'handover_enabled', control.switch_on('handover:mandate_ended'),
    'timer_enabled', control.switch_on('timer:mandate_handover'),
    'handled_by_owner', v_owner,
    'reverted', v_back)::text, false);
END
$$
