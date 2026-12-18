-- 屋主讀主辦組織紀錄的入口（#521，規格 #461「屋主讀主辦組織的紀錄」）。安全相關：跨組織讀取。
--
-- 代管案件的修繕與點交紀錄存在管理方的資料區。屋主在自己的動產詳情，讀得到連到這件動產的紀錄，而且只讀得到這件動產的內容。
-- 方向與 registry.on_behalf_movables（0322）相反，條件同樣保守。
--
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 參數：只有動產編號。案件與管理方由系統找出，呼叫者不能指定。
-- 下列條件全部成立才回資料，任何一條不成立都是零列，與沒有紀錄逐位元相同：
--   1. 動產屬於呼叫者的組織。
--   2. 紀錄所屬的案件是代管的租賃案件，主辦組織是下面那份申請的業者。
--   3. 紀錄所屬案件的租賃單位，在委託範圍的快照找得到一份委託管理申請，申請已完成，屋主是呼叫者的組織。
--   4. 申請對這個租賃單位仍有效（registry.request_valid_for_unit），而且快照記的委託管理案件正在進行。
--   5. 同一個租賃單位只有一份符合的申請。
--   6. 修繕比對動產編號。點交比對「入住時的動產」或「現在的那一件」。
-- 委託結束之後讀不到舊的紀錄（#461 定案 D4）。屋主自己主辦的案件，紀錄在自己的資料區，直接讀，不經這裡。
-- 個資：不回報修人、處理者、承租人確認、費用、負擔者、內部備註、照片、度數、其他設備列與案件編號。
-- 沒有任何寫入路徑。

-- 內部：呼叫者組織的這件動產，能從哪些管理方的哪些租賃單位讀紀錄。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.movable_record_hosts(p_movable_id text) RETURNS TABLE (host_org_id text, rental_unit_id text)
LANGUAGE plpgsql STABLE
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM org.movables m WHERE m.org_id = v_org AND m.id = p_movable_id) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT min(s.org_id), s.rental_unit_id
    FROM registry.request_mandate_scopes s
    JOIN registry.mandate_requests r ON r.id = s.request_id AND r.kind = 'management' AND r.owner_org_id = v_org AND r.practice_org_id = s.org_id
    JOIN registry.request_cases rc ON rc.case_id = s.case_id AND rc.request_id = s.request_id AND rc.org_id = s.org_id
                                  AND rc.case_kind = 'management' AND rc.state = 'active'
   WHERE registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, control.clock_now()) = 'completed'
     AND registry.request_valid_for_unit(r.id, s.rental_unit_id)
   GROUP BY s.rental_unit_id
  HAVING count(*) = 1;
END
$$;
REVOKE ALL ON FUNCTION registry.movable_record_hosts(text) FROM PUBLIC;

-- 修繕紀錄：報修日期、位置、報修內容、狀態與完成日期。新的在前。轉知紀錄不算修繕。
CREATE FUNCTION registry.hosted_movable_repairs(p_movable_id text)
RETURNS TABLE (reported_on date, location text, description text, state text, completed_on date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := current_setting('app.org_id', true);
  v_hosts jsonb;
  v_host record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('org_id', h.host_org_id, 'unit_id', h.rental_unit_id) ORDER BY h.rental_unit_id) INTO v_hosts
    FROM registry.movable_record_hosts(p_movable_id) h;
  FOR v_host IN SELECT x.org_id, x.unit_id FROM jsonb_to_recordset(coalesce(v_hosts, '[]'::jsonb)) AS x(org_id text, unit_id text) LOOP
    PERFORM set_config('app.org_id', v_host.org_id, true);
    RETURN QUERY
    SELECT r.reported_on, r.location, r.description, r.state, r.completed_on
      FROM org.repair_records r
      JOIN org.cases k ON k.org_id = r.org_id AND k.id = r.case_id
     WHERE r.org_id = v_host.org_id AND r.movable_id = p_movable_id AND r.record_kind = 'repair'
       AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.rental_unit_id = v_host.unit_id
     ORDER BY r.id DESC;
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_org, ''), true);
END
$$;
REVOKE ALL ON FUNCTION registry.hosted_movable_repairs(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.hosted_movable_repairs(text) TO app_rw;

-- 點交紀錄：種類、點交日期、狀態，與這件動產那一列的狀況與備註。只含承租人已確認的。新的在前。
CREATE FUNCTION registry.hosted_movable_inspections(p_movable_id text)
RETURNS TABLE (kind text, inspected_on date, state text, condition text, note text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org  text := current_setting('app.org_id', true);
  v_hosts jsonb;
  v_host record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('org_id', h.host_org_id, 'unit_id', h.rental_unit_id) ORDER BY h.rental_unit_id) INTO v_hosts
    FROM registry.movable_record_hosts(p_movable_id) h;
  FOR v_host IN SELECT x.org_id, x.unit_id FROM jsonb_to_recordset(coalesce(v_hosts, '[]'::jsonb)) AS x(org_id text, unit_id text) LOOP
    PERFORM set_config('app.org_id', v_host.org_id, true);
    RETURN QUERY
    SELECT i.kind, i.inspected_on, i.state, e.r ->> 'condition', e.r ->> 'note'
      FROM org.inspection_records i
      JOIN org.cases k ON k.org_id = i.org_id AND k.id = i.case_id
      CROSS JOIN LATERAL jsonb_array_elements(i.equipment_rows) AS e(r)
     WHERE i.org_id = v_host.org_id AND i.state = 'confirmed'
       AND (e.r ->> 'movableId' = p_movable_id OR e.r #>> '{current,movableId}' = p_movable_id)
       AND k.case_kind = 'lease' AND k.business_type = 'managed' AND k.rental_unit_id = v_host.unit_id
     ORDER BY i.id DESC;
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_org, ''), true);
END
$$;
REVOKE ALL ON FUNCTION registry.hosted_movable_inspections(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.hosted_movable_inspections(text) TO app_rw;
