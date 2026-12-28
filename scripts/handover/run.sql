-- 把委託已經無效的既有案件交給屋主（#1594，ADR-0124）。npm run db:handover -- run 執行這一段。
--
-- 新版程式上線、流量切換之後才執行，不在 migration 裡：舊版程式處理不了已經換手的案件。
-- 委託管理已終止、已到期，或期間已過而排程還沒標成到期，底下還有進行中的代管租賃案件時，交給屋主。
-- 經手的起日是執行的當下，不回溯：在這之前的紀錄是業者寫的。寫站內通知，不寄信。條件由 registry.hand_over_ended_mandate 判斷，這裡不另寫一份。
-- 沒有屋主能接手的（代辦帳號、找不到屋主的組織）不換。停在退租中、退租點交已確認的案件，換手的同時進入結算。
-- 期間已過、還沒標成到期的委託：案件在這裡就交給屋主，委託本身的狀態由下一次每日排程標成到期。
-- 能重跑：已經換過手的不再換。換手被關掉（control.switches）時一件都不換。只印件數，結果另存在連線設定 handover.result。
DO $$
DECLARE
  v_row   record;
  v_moved integer := 0;
BEGIN
  -- 依委託案件的編號由新到舊：同一個單位有好幾份結束的委託時，由最近的那一份交給它的屋主
  FOR v_row IN
    SELECT c.org_id, c.case_id FROM registry.request_cases c
     WHERE c.case_kind = 'management' AND c.state IN ('terminated', 'expired', 'active')
     ORDER BY c.org_id, c.case_id DESC
  LOOP
    PERFORM set_config('app.org_id', v_row.org_id, true);
    v_moved := v_moved + registry.hand_over_ended_mandate(v_row.case_id, clock_timestamp(), true);
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  PERFORM set_config('handover.result', jsonb_build_object('handed_over', v_moved)::text, false);
  RAISE NOTICE '委託已經無效的案件，由屋主接手 % 件%', v_moved,
    CASE WHEN control.switch_on('handover:mandate_ended') THEN '' ELSE '（換手已關掉，沒有執行）' END;
END
$$
