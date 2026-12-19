-- 屋主讀轉租通知的四項（#1025，ADR-0112 決議 8）。安全相關：跨組織讀取。
--
-- 原出租人（屋主）不是轉租契約的當事人。依據「住宅包租契約應約定及不得約定事項」第 11 點第 1 項第 4 款，
-- 包租業要通知出租人的只有四項：轉租標的範圍、租賃期間、次承租人之姓名、次承租人之通訊地址。
-- 所以屋主讀得到這四項，讀不到轉租契約的其他欄位（電話、email、證號、租金、押金）與全文。
--
-- 誰能呼叫：app_rw，在組織脈絡內，而且帶 app.party_id。營運者脈絡回零列。PUBLIC 不能執行。
-- 參數：只有轉租案件編號。案件所在的組織由系統從呼叫者的成員資格找出，呼叫者不能指定。
-- 下列條件全部成立才回一列，任何一條不成立都是零列，與案件不存在逐位元相同：
--   1. 呼叫者的 party 是這個案件目前有效的 owner 成員。
--   2. 案件是轉租案件。
--   3. 已經記錄通知：業者記錄了系統外的書面通知（external_record），或平台寄出的那一封 email 已寄出（sent_at 有值）。
--      只排入還沒寄出的通知不算。
--   4. 通知對應的轉租合約已簽完。
-- 回傳的欄位固定是四項（範圍含位置說明 scope_note），沒有其他欄位。
--   次承租人的通訊地址取通訊地址，沒有時取戶籍地址，都沒有時是空字串。
--   範圍：terms.scope 是 part 才是一部，其他值與沒填都是全部。位置說明 scope_note 只在一部時有值，其他情形是 NULL。
-- 這些取值規則與通知內容、寄出時的取值相同，兩處必須一起改：
--   src/lib/sublease-owner-notice/content.ts（buildSubleaseOwnerNotice）、src/lib/sublease-owner-notice/queue.ts（排入通知時取契約欄位）。
-- 沒有任何寫入路徑。函式結束時把 app.org_id 還原成呼叫者原本的值。

CREATE FUNCTION org.owner_sublease_notice(p_case_id text)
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
         CASE WHEN c.fields #>> '{terms,scope}' = 'part' THEN 'part' ELSE 'whole' END,
         CASE WHEN c.fields #>> '{terms,scope}' = 'part' THEN c.fields #>> '{terms,scopeNote}' END,
         c.fields ->> 'startDate',
         c.fields ->> 'endDate',
         c.fields ->> 'tenantName',
         coalesce(nullif(c.fields #>> '{terms,partyB,mailingAddress}', ''), nullif(c.fields #>> '{terms,partyB,registeredAddress}', ''), '')
    FROM org.cases k
    -- 取這個案件最後一筆「已記錄」的通知，再以它的合約編號找合約。通知只在合約簽完後才能寫入（觸發器
    -- org.sublease_owner_notices_before_insert 要求合約是案件目前的、已簽完的轉租合約），而送簽後合約內容凍結（content-freeze），
    -- 所以通知列的合約就是屋主該看到的內容。下面再比一次 status = 'completed' 是多一層保險，不是主要的判定。
    JOIN LATERAL (
      SELECT n.contract_id
        FROM org.sublease_owner_notices n
        LEFT JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
       WHERE n.org_id = k.org_id AND n.case_id = k.id AND (n.origin = 'external_record' OR e.sent_at IS NOT NULL)
       ORDER BY n.id DESC LIMIT 1
    ) rec ON true
    JOIN org.contracts c ON c.org_id = k.org_id AND c.id = rec.contract_id AND c.contract_type = 'sublease' AND c.status = 'completed'
   WHERE k.org_id = v_host AND k.id = p_case_id AND k.case_kind = 'sublease';
  PERFORM set_config('app.org_id', coalesce(v_org, ''), true);
END
$$;
REVOKE ALL ON FUNCTION org.owner_sublease_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.owner_sublease_notice(text) TO app_rw;
