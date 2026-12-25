-- 既有案件各補一筆「建立案件」的經手紀錄，經手方是主辦組織，起日是案件建立的時間（#1592，規則在 0530）
--
-- 執行身分是 app_owner（scripts/migrate.mjs），org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的。
-- 能重跑：已經有「建立案件」的案件略過。空資料庫只印 0 筆。部署紀錄是公開的，只印筆數。
-- 委託已無效的代管租賃案件要改由屋主經手，那是另一件事（#1594），這裡不動。
DO $$
DECLARE
  v_org  record;
  v_n    integer := 0;
  v_rows integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
    SELECT k.org_id, k.id, k.org_id, 'case_created', k.id, least(k.created_at, now())
      FROM org.cases k
     WHERE k.org_id = v_org.id
       AND NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = k.org_id AND u.case_id = k.id AND u.basis = 'case_created');
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_n := v_n + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '既有案件補了經手紀錄 % 筆', v_n;
END
$$;
