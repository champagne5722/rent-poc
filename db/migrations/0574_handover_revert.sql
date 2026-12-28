-- 把因為委託結束而交給屋主的案件換回業者（#1594 預審必改 2，ADR-0124「部署、停下與退回」）
--
-- 用在退版：舊版程式處理不了已經換手的案件（屋主與業者都寫不進去）。退版之前先關掉換手，再把還沒結束的案件換回業者，
-- 舊版程式才回到上線前的行為：業者是經手方，委託無效所以不能代操作，屋主與業者的管理員能按「結束此案件」。
--
-- 經手紀錄只增不改，所以不是把換手那一筆刪掉，而是再加一筆，依據是 handover_reverted，編號是當初結束的那一件委託管理案件。
-- 換回之後：
--   - org.cases.handled_as 回到空的（0570 的 case_custodies_set_rules），照代管的規則。
--   - 受託人與換手當下關閉、仍在職的管理人員席位重新開始；預設收款帳戶與承辦人清空（org.transfer_case）。
--   - 屋主經手期間寫的帳、報修、點交與案件狀態都留著，不還原。屋主在自己組織建的續約草稿也留著。
--   - 已經結案或放棄的案件不換回：沒有要寫的東西，屋主仍讀得到。
-- 只有資料表擁有者能呼叫（npm run db:handover -- revert），網站的連線沒有權限。只印件數。

ALTER TABLE org.case_custodies DROP CONSTRAINT case_custodies_basis_check;
ALTER TABLE org.case_custodies ADD CONSTRAINT case_custodies_basis_check
  CHECK (basis IN ('case_created', 'mandate_ended', 'mandate_started', 'ownership_changed', 'handover_reverted'));

-- 目前組織（業者）放著、因為委託結束而由屋主經手、還沒結束的案件，全部換回業者。回換回的件數。
-- 換手必須先關掉（control.switches 的 handover:mandate_ended）：開著的話每日對帳會再交給屋主，這裡直接拒絕。
-- 每一位屋主與業者各一則站內通知，只寫件數。本文不說業者能代屋主操作：委託已經結束（民法第 108 條第 1 項），換回只是系統上的經手方。
CREATE FUNCTION registry.revert_mandate_handover(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_case  record;
  v_owner record;
  v_seen  jsonb := '{}';
  v_n     integer := 0;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.revert_mandate_handover 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF control.switch_on('handover:mandate_ended') THEN
    RAISE EXCEPTION '先關掉換手再換回：開著的話，每日對帳會再把案件交給屋主' USING ERRCODE = '55000';
  END IF;
  PERFORM control.require_clock_w(p_now, 'registry.revert_mandate_handover');

  -- 先鎖經手紀錄，順序和換手相同（0535）
  PERFORM 1 FROM org.case_custodies u
    WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.basis = 'mandate_ended' AND u.handler_org_id <> v_org
    ORDER BY u.id FOR UPDATE;
  FOR v_case IN
    SELECT k.id, u.handler_org_id, u.basis_id
      FROM org.case_custodies u
      JOIN org.cases k ON k.org_id = u.org_id AND k.id = u.case_id AND k.state NOT IN ('closed', 'aborted')
     WHERE u.org_id = v_org AND u.ended_at IS NULL AND u.basis = 'mandate_ended' AND u.handler_org_id <> v_org
     ORDER BY k.id
  LOOP
    PERFORM org.transfer_case(v_case.id, v_org, 'handover_reverted', v_case.basis_id, clock_timestamp(), p_now);
    v_n := v_n + 1;
    v_seen := v_seen || jsonb_build_object(v_case.handler_org_id, coalesce((v_seen ->> v_case.handler_org_id)::integer, 0) + 1);
  END LOOP;

  FOR v_owner IN SELECT s.key AS org_id, s.value::integer AS n FROM jsonb_each_text(v_seen) s LOOP
    PERFORM registry.notify_case_transfer(v_owner.org_id, NULL, 'mandate.handover_reverted', '/owner/cases',
      '系統暫時停用「委託結束後由屋主經手」',
      format('你經手的 %s 件租約暫時不能在系統上處理。租約不受影響，仍由你和承租人履行。恢復之後會再通知你。', v_owner.n));
  END LOOP;
  IF v_n > 0 THEN
    PERFORM registry.notify_case_transfer(v_org, NULL, 'mandate.handover_reverted', '/cases',
      '系統暫時停用「委託結束後由屋主經手」',
      format('%s 件代管租賃案件回到你的清單。委託已經結束，你不能代屋主操作，只能查看，或由管理員結束案件。', v_n));
  END IF;
  RETURN v_n;
END
$$;
REVOKE ALL ON FUNCTION registry.revert_mandate_handover(timestamptz) FROM PUBLIC;
