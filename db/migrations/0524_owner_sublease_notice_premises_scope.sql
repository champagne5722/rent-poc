-- #1317：屋主讀轉租通知時，轉租契約書 v5 起的租賃範圍讀租賃標的（ADR-0112 決議 8、ADR-0005）。安全相關：跨組織讀取。
--
-- 為什麼：轉租契約書 v5 起，租賃範圍存在契約欄位的 premisesTerms，不再寫 terms.scope 與 terms.scopeNote。
--   不改這個函式的話，屋主讀到的範圍一律是「全部」，出租一部分的契約會寫錯。
-- 改了什麼：只有範圍（scope、scope_note）的取值。誰能呼叫、列回不回、其他欄位都和 0327 相同，說明見 0327 的檔頭。
--   - templateVersion 5 以上：premisesTerms.scope 是 part 才是一部，位置說明由樓層、房間數或室號、面積組成。
--   - templateVersion 4 以下與沒有版本：照舊讀 terms.scope、terms.scopeNote。
-- 範圍的取值規則有兩份，必須一起改：
--   這個函式，與 src/lib/lease-premises/scope.ts 的 leaseScopeOf（通知信與附件二用它，位置說明的文字來自 partRangeText）。
--   src/lib/sublease-owner-notice/owner-read-suite.ts 逐字比對兩份的結果。
-- 位置說明是通知的「轉租標的範圍」的一部分，沒有多給屋主新的一項；premisesTerms 的其他鍵（他項權利、查封、其他約定）不回傳。
-- 回傳的欄位與簽名不變，新版程式上線之前舊版程式照常讀。

CREATE OR REPLACE FUNCTION org.owner_sublease_notice(p_case_id text)
RETURNS TABLE (property_address text, scope text, scope_note text, start_date text, end_date text, subtenant_name text, subtenant_address text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = org, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := current_setting('app.org_id', true);
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_host  text;
BEGIN
  IF v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  SELECT m.org_id INTO v_host
    FROM org.case_members m
   WHERE m.case_id = p_case_id AND m.party_id = v_party AND m.relation = 'owner' AND m.valid_period @> now()
   ORDER BY m.id LIMIT 1;
  IF v_host IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.org_id', v_host, true);
  RETURN QUERY
  SELECT c.fields ->> 'propertyAddress',
         CASE WHEN r.is_part THEN 'part' ELSE 'whole' END,
         CASE WHEN r.is_part THEN r.note END,
         c.fields ->> 'startDate',
         c.fields ->> 'endDate',
         c.fields ->> 'tenantName',
         coalesce(nullif(c.fields #>> '{terms,partyB,mailingAddress}', ''), nullif(c.fields #>> '{terms,partyB,registeredAddress}', ''), '')
    FROM org.cases k
    -- 取這個案件最後一筆「已記錄」的通知，再以它的合約編號找合約（理由見 0327）
    JOIN LATERAL (
      SELECT n.contract_id
        FROM org.sublease_owner_notices n
        LEFT JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
       WHERE n.org_id = k.org_id AND n.case_id = k.id AND (n.origin = 'external_record' OR e.sent_at IS NOT NULL)
       ORDER BY n.id DESC LIMIT 1
    ) rec ON true
    JOIN org.contracts c ON c.org_id = k.org_id AND c.id = rec.contract_id AND c.contract_type = 'sublease' AND c.status = 'completed'
    -- 範本版本與租賃標的的項目。數字照 TypeScript 的寫法取到兩位小數（Math.round 是浮點數加 0.5 再取整數）
    CROSS JOIN LATERAL (
      SELECT coalesce((c.fields ->> 'templateVersion')::integer, 1) >= 5 AS agreed,
             c.fields -> 'premisesTerms' AS p
    ) v
    CROSS JOIN LATERAL (
      SELECT nullif(regexp_replace(regexp_replace(v.p ->> 'partFloor', '^\s+|\s+$', '', 'g'), '\s*層$', ''), '') AS floor_no,
             nullif(regexp_replace(regexp_replace(v.p ->> 'partUnitNo', '^\s+|\s+$', '', 'g'), '\s*室$', ''), '') AS unit_no,
             (floor((v.p ->> 'partRooms')::float8 * 100 + 0.5) / 100)::text AS rooms,
             (floor((v.p ->> 'partArea')::float8 * 100 + 0.5) / 100)::text AS area
    ) t
    CROSS JOIN LATERAL (
      SELECT CASE WHEN v.agreed THEN v.p ->> 'scope' ELSE c.fields #>> '{terms,scope}' END IS NOT DISTINCT FROM 'part' AS is_part,
             CASE WHEN v.agreed THEN
               '第' || coalesce(t.floor_no, '＿＿＿') || '層'
               || CASE v.p ->> 'partRoomKind'
                    WHEN 'rooms' THEN '房間' || coalesce(t.rooms, '＿＿＿') || '間'
                    WHEN 'unit' THEN '第' || coalesce(t.unit_no, '＿＿＿') || '室'
                    ELSE ''
                  END
               || '，面積' || coalesce(t.area, '＿＿＿') || '平方公尺'
             ELSE c.fields #>> '{terms,scopeNote}' END AS note
    ) r
   WHERE k.org_id = v_host AND k.id = p_case_id AND k.case_kind = 'sublease';
  PERFORM set_config('app.org_id', coalesce(v_org, ''), true);
END
$$;
REVOKE ALL ON FUNCTION org.owner_sublease_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.owner_sublease_notice(text) TO app_rw;
