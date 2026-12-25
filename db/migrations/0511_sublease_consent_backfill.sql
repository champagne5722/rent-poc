-- 補登：0510 之前已經取消過退租、目前在生效中的包租案件，轉租同意仍是已失效（#1455）
--
-- 條件和取消退租時相同，共用 org.restore_sublease_consent_authority（0510）：只恢復因為包租案件離開生效中而失效的同意，
-- 使用者停用、上游失效、移交、合併的不恢復；不在生效中的案件不恢復。另外必須有取消退租的事件，登錄時間取最後一次取消的時間。
--
-- 執行身分是 app_owner（scripts/migrate.mjs），org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的。
-- 能重跑：已有一筆有效的就不登錄。空資料庫什麼都不做。NOTICE 只印筆數。
DO $$
DECLARE
  v_org  record;
  v_case record;
  v_n    integer := 0;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    FOR v_case IN
      SELECT c.id, max(e.occurred_at) AS cancelled_at
        FROM org.cases c
        JOIN org.case_events e ON e.org_id = c.org_id AND e.case_id = c.id AND e.type = 'move_out_cancelled'
       WHERE c.org_id = v_org.id AND c.case_kind = 'master_lease' AND c.state = 'active'
       GROUP BY c.id
    LOOP
      v_n := v_n + org.restore_sublease_consent_authority(v_org.id, v_case.id, v_case.cancelled_at);
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '取消過退租的包租案件補登轉租同意 % 筆', v_n;
END
$$;
