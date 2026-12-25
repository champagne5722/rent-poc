-- 補既有案件的終止日與退租點交完成日，並印出既有期間重疊的筆數（#1605，規則在 0514）
--
-- 執行身分是 app_owner（scripts/migrate.mjs），org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的。
-- 兩個日期只會讓終點提前，守衛不會擋。能重跑：每次都由事件與點交紀錄重新算出。空資料庫只印 0 筆。
-- 部署紀錄是公開的，所以只印每一類的筆數與總筆數，不印案件編號與期間。不改任何一件案件。
-- 要知道是哪幾件，由有權限的人在資料庫執行 SELECT * FROM registry.existing_term_overlaps()。
DO $$
DECLARE
  v_org  record;
  v_row  record;
  v_n    integer := 0;
  v_rows integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    UPDATE registry.case_terms t
       SET terminated_on = d.terminated_on, handed_back_on = d.handed_back_on
      FROM (
        SELECT k.id,
               (SELECT CASE e.type WHEN 'move_out_started' THEN registry.termination_date_of(e.payload) END
                  FROM org.case_events e
                 WHERE e.org_id = k.org_id AND e.case_id = k.id AND e.type IN ('move_out_started', 'move_out_cancelled') AND e.from_state IS DISTINCT FROM e.to_state
                 ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1) AS terminated_on,
               (SELECT (min(CASE r.state WHEN 'confirmed' THEN r.confirmed_at ELSE r.deemed_completed_at END) AT TIME ZONE 'Asia/Taipei')::date
                  FROM org.inspection_records r
                 WHERE r.org_id = k.org_id AND r.case_id = k.id AND r.kind = 'move_out' AND r.state IN ('confirmed', 'deemed_completed')) AS handed_back_on
          FROM org.cases k
         WHERE k.org_id = v_org.id AND k.case_kind IN ('lease', 'sublease', 'master_lease')
      ) d
     WHERE t.case_id = d.id AND t.org_id = v_org.id
       AND (t.terminated_on, t.handed_back_on) IS DISTINCT FROM (d.terminated_on, d.handed_back_on);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_n := v_n + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '案件期間的鏡像補了終止日或點交完成日 % 筆', v_n;

  v_n := 0;
  FOR v_row IN SELECT o.kinds, count(*)::integer AS n FROM registry.existing_term_overlaps() o GROUP BY o.kinds ORDER BY o.kinds LOOP
    v_n := v_n + v_row.n;
    RAISE NOTICE '既有的期間重疊：% % 筆', v_row.kinds, v_row.n;
  END LOOP;
  RAISE NOTICE '既有的期間重疊共 % 筆，沒有改動', v_n;
END
$$;
