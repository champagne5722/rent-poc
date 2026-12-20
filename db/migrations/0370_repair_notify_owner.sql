-- 代管案件、委託範圍不含修繕時，承租人報修的通知送到屋主（#1080，ADR-0100 的 2026-12-12 修訂，ADR-0051 決議 10）。
-- 安全相關：跨組織寫入。站內通知只能寫進呼叫者自己的組織，而收件人在屋主組織，做法與 registry.notify_mandate_ended 相同。
--
-- registry.notify_repair_to_owner
-- 誰能呼叫：app_rw，必須在案件主辦組織（代管業者）的脈絡內。承租人報修的交易（withCaseMemberTx）在第 3 步之後就是這個脈絡。
--   沒有組織脈絡與營運者脈絡 42501。
-- 參數：代管租賃案件 ID、通知 ID（ULID，由呼叫端產生）。屋主的組織由系統從委託管理申請找出，呼叫者不能指定。
--   通知的時間是資料庫的 now()，呼叫端不能指定。
-- 回什麼：結果代碼。notified、scope_covered、no_mandate。不回任何資料。
--   no_mandate：案件不是呼叫者組織的代管租賃案件，或委託無效（registry.on_behalf_request 回零列）。原因不分，與案件不存在相同。
--   scope_covered：委託範圍含修繕，由代管業者處理，不通知屋主。
--   notified：委託有效而且範圍不含修繕，已為屋主組織寫一則站內通知。
-- 為什麼是定義者函式：委託範圍來自完成時的快照，業者與承租人都寫不到。通知內容固定，不含姓名、地址與報修內容。
--   收件人是屋主組織的全部成員（recipient_party_id 為空），連結是屋主自己的案件頁。
CREATE FUNCTION registry.notify_repair_to_owner(p_case_id text, p_notification_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_grant  record;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_repair_to_owner 必須在案件主辦組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_grant FROM registry.on_behalf_request(p_case_id);
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_mandate'::text;
    RETURN;
  END IF;
  IF jsonb_typeof(v_grant.scopes) = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_grant.scopes) AS s(scope) WHERE s.scope = 'repair') THEN
    RETURN QUERY SELECT 'scope_covered'::text;
    RETURN;
  END IF;

  PERFORM set_config('app.org_id', v_grant.owner_org_id, true);
  INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_grant.owner_org_id, NULL, 'repair.reported',
          '有一筆新的報修',
          '承租人提出了報修。委託範圍不含修繕，請到案件的「修繕」查看並處理。',
          '/owner/cases/' || p_case_id);
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT 'notified'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.notify_repair_to_owner(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.notify_repair_to_owner(text, text) TO app_rw;
