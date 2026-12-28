-- 第一筆換手之前，再補一次信與派送列的案件編號（#1594，ADR-0124）
--
-- 0535 的補寫只在它部署時跑過一次。0535 上線到換手上線之間寫入的信與派送列沒有案件編號，
-- 換手之後前一手會讀到不該讀的寄送狀態。所以在第一筆換手之前再補一次。內容和 0535 的那一段逐字相同（handover-backfill.test.ts 檢查）。能重跑：已有案件編號的列會略過。
--
-- 這個檔不換手（#1594 預審必改 2）。原因：migration 在流量切換之前執行，那時服務的還是舊版程式；
-- 舊版程式不會切到資料所在的組織，案件一換手，屋主與業者就都寫不進去，舊的出口也沒了，退版時會一直持續。
-- 委託已經無效的既有案件，在新版上線之後由 npm run db:handover -- run 交給屋主（scripts/handover/run.sql，呼叫同一個換手函式），
-- 沒有執行時由每日對帳在隔天 00:10 補上。步驟見 docs/deployment.md「委託結束的換手」。

-- backfill:start
DO $$
DECLARE
  v_org    record;
  v_rows   integer;
  v_mails  integer := 0;
  v_queued integer := 0;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    UPDATE org.notification_emails e SET case_id = f.case_id
      FROM (
        SELECT m.id, coalesce(
                 (SELECT d.case_id FROM org.sublease_consent_deliveries d WHERE d.org_id = m.org_id AND d.notification_email_id = m.id LIMIT 1),
                 (SELECT o.case_id FROM org.sublease_owner_notices o WHERE o.org_id = m.org_id AND o.notification_email_id = m.id LIMIT 1),
                 (SELECT substring(n.link_path FROM '/cases/([0-9A-HJKMNP-TV-Z]{26})') FROM org.notifications n WHERE n.org_id = m.org_id AND n.id = m.notification_id),
                 substring(m.body_text FROM '/cases/([0-9A-HJKMNP-TV-Z]{26})')) AS case_id
          FROM org.notification_emails m WHERE m.org_id = v_org.id AND m.case_id IS NULL
      ) f
     WHERE e.org_id = v_org.id AND e.id = f.id
       AND EXISTS (SELECT 1 FROM org.cases c WHERE c.org_id = v_org.id AND c.id = f.case_id);
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_mails := v_mails + v_rows;
    UPDATE org.outbox q SET case_id = f.case_id
      FROM (
        SELECT b.id, CASE WHEN b.action = 'send_email'
                          THEN (SELECT e.case_id FROM org.notification_emails e WHERE e.org_id = b.org_id AND e.id = b.subject_id)
                          ELSE org.case_of_record('subject', b.subject_id) END AS case_id
          FROM org.outbox b WHERE b.org_id = v_org.id AND b.case_id IS NULL
      ) f
     WHERE q.org_id = v_org.id AND q.id = f.id AND f.case_id IS NOT NULL;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_queued := v_queued + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '上線前的信補了案件 % 筆，派送列 % 筆', v_mails, v_queued;
END
$$;
-- backfill:end
