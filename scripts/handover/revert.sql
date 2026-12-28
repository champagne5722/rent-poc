-- 把因為委託結束而交給屋主、還沒結束的案件換回業者（#1594，ADR-0124）。npm run db:handover -- revert 執行這一段。
--
-- 用在退版，步驟見 docs/deployment.md「委託結束的換手」。必須先關掉換手（npm run db:handover -- disable handover），
-- 否則 registry.revert_mandate_handover 會拒絕：開著的話每日對帳會再交給屋主。
-- 能重跑：已經換回的不再換。只印件數，結果另存在連線設定 handover.result。
DO $$
DECLARE
  v_org   record;
  v_moved integer := 0;
BEGIN
  FOR v_org IN SELECT o.id FROM control.orgs o ORDER BY o.id LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    v_moved := v_moved + registry.revert_mandate_handover(clock_timestamp());
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('handover.result', jsonb_build_object('reverted', v_moved)::text, false);
  RAISE NOTICE '換回業者 % 件', v_moved;
END
$$
