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
-- 合約欄位是 jsonb，資料庫不保證值的形狀。先看 jsonb_typeof 再轉型，形狀不對的值當成沒填，不會讓整筆讀不到。
--   版本是十進位數字的文字（例如 "5"、"5e0"）時照數字比，和 usesAgreedTerms 在 JavaScript 的比較相同。
--   其他形狀（十六進位的文字、陣列）當成沒有版本。伺服器只寫數字，那些形狀不會由平台產生。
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
  -- JavaScript 的 trim() 去掉的 25 個字元，逐一寫出來。PostgreSQL 的 \s 看語系，全形空白（U+3000）不一定算
  v_space constant text := E'\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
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
    -- 範本版本與租賃標的的項目。文字只收字串、數字只收數字，其他形狀是 NULL
    CROSS JOIN LATERAL (
      SELECT c.fields -> 'templateVersion' AS version, c.fields -> 'premisesTerms' AS p
    ) f
    CROSS JOIN LATERAL (
      SELECT coalesce(CASE WHEN jsonb_typeof(f.version) = 'number' THEN (f.version #>> '{}')::numeric
                           WHEN jsonb_typeof(f.version) = 'string'
                             AND btrim(f.version #>> '{}', v_space) ~ '^[+-]?([0-9]{1,200}[.]?[0-9]{0,200}|[.][0-9]{1,200})([eE][+-]?[0-9]{1,3})?$' THEN btrim(f.version #>> '{}', v_space)::numeric
                      END, 1) >= 5 AS agreed,
             f.p,
             CASE WHEN jsonb_typeof(f.p -> 'partFloor') = 'string' THEN btrim(f.p ->> 'partFloor', v_space) END AS floor_raw,
             CASE WHEN jsonb_typeof(f.p -> 'partUnitNo') = 'string' THEN btrim(f.p ->> 'partUnitNo', v_space) END AS unit_raw
    ) v
    CROSS JOIN LATERAL (
      SELECT nullif(CASE WHEN right(v.floor_raw, 1) = '層' THEN btrim(left(v.floor_raw, -1), v_space) ELSE v.floor_raw END, '') AS floor_no,
             nullif(CASE WHEN right(v.unit_raw, 1) = '室' THEN btrim(left(v.unit_raw, -1), v_space) ELSE v.unit_raw END, '') AS unit_no
    ) t
    -- 房間數與面積：照 TypeScript 的 Math.round(n * 100) / 100 用浮點數算，再照 JavaScript 的寫法印（1e21 以上才用指數）。
    -- 先取到小數 30 位，太小的數字才不會轉型失敗。1e300 以上當成沒填，乘 100 才不會超出浮點數。
    -- 乘 100 之後到 2 的 52 次方就沒有小數，不再加 0.5
    CROSS JOIN LATERAL (
      SELECT max(z.txt) FILTER (WHERE z.key = 'partRooms') AS rooms, max(z.txt) FILTER (WHERE z.key = 'partArea') AS area
        FROM (
          SELECT y.key, CASE WHEN abs(y.val) < 1e21 THEN y.val::text::numeric::text ELSE y.val::text END AS txt
            FROM (
              SELECT x.key, CASE WHEN abs(x.cents) < 4503599627370496 THEN floor(x.cents + 0.5) ELSE x.cents END / 100 AS val
                FROM (
                  SELECT k.key, CASE WHEN jsonb_typeof(f.p -> k.key) = 'number' AND abs((f.p ->> k.key)::numeric) < 1e300
                                     THEN round((f.p ->> k.key)::numeric, 30)::float8 * 100 END AS cents
                    FROM (VALUES ('partRooms'), ('partArea')) AS k(key)
                ) x
            ) y
        ) z
    ) n
    CROSS JOIN LATERAL (
      SELECT CASE WHEN v.agreed THEN v.p ->> 'scope' ELSE c.fields #>> '{terms,scope}' END IS NOT DISTINCT FROM 'part' AS is_part,
             CASE WHEN v.agreed THEN
               '第' || coalesce(t.floor_no, '＿＿＿') || '層'
               || CASE v.p ->> 'partRoomKind'
                    WHEN 'rooms' THEN '房間' || coalesce(n.rooms, '＿＿＿') || '間'
                    WHEN 'unit' THEN '第' || coalesce(t.unit_no, '＿＿＿') || '室'
                    ELSE ''
                  END
               || '，面積' || coalesce(n.area, '＿＿＿') || '平方公尺'
             ELSE c.fields #>> '{terms,scopeNote}' END AS note
    ) r
   WHERE k.org_id = v_host AND k.id = p_case_id AND k.case_kind = 'sublease';
  PERFORM set_config('app.org_id', coalesce(v_org, ''), true);
END
$$;
REVOKE ALL ON FUNCTION org.owner_sublease_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.owner_sublease_notice(text) TO app_rw;
