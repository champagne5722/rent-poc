-- 把委託已經無效的既有案件交給屋主（#1594，ADR-0124）。npm run db:handover -- run 執行這一段。
--
-- 這一步不是屋主能處理的前提：新版程式的每一個交易開始時都會把到期的換手補完（registry.settle_handovers，0575），
-- 屋主第一次讀寫就會接手。這裡是同一個函式的整批版本，部署的最後一步執行它，讓通知一次送齊，並在部署紀錄留下件數。
-- 沒有執行或執行失敗，不影響屋主：第一個碰到案件的交易會補上，每日對帳也會。
-- 不在 migration 裡：migration 在流量切換之前執行，舊版程式處理不了已經換手的案件。
-- 起日由 registry.hand_over_ended_mandate 決定：上線時已經無效的委託是上線當下（registry.handover_baseline），
-- 之後才結束的是委託結束的那一刻。寫站內通知，不寄信。條件不在這裡另寫一份。
-- 沒有屋主能接手的（代辦帳號、找不到屋主的組織）不換。停在退租中、退租點交已確認的案件，換手的同時進入結算。
-- 期間已過、還沒標成到期的委託：案件在這裡就交給屋主，委託本身的狀態由下一次每日排程標成到期。
-- 能重跑：已經換過手的不再換。換手被關掉（control.switches）時一件都不換。只印件數，結果另存在連線設定 handover.result。
DO $$
DECLARE
  v_row   record;
  v_n     integer;
  v_moved integer := 0;
BEGIN
  FOR v_row IN
    SELECT DISTINCT c.org_id FROM registry.request_cases c WHERE c.case_kind = 'management' ORDER BY c.org_id
  LOOP
    PERFORM set_config('app.org_id', v_row.org_id, true);
    SELECT r.handed_over INTO v_n FROM registry.reconcile_case_handlers(clock_timestamp(), NULL) r;
    v_moved := v_moved + v_n;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('handover.result', jsonb_build_object('handed_over', v_moved)::text, false);
  RAISE NOTICE '委託已經無效的案件，由屋主接手 % 件%', v_moved,
    CASE WHEN control.switch_on('handover:mandate_ended') THEN '' ELSE '（換手已關掉，沒有執行）' END;
END
$$
