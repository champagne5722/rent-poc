-- 上線時，委託已經無效的既有案件由屋主接手（#1594，ADR-0124）
--
-- 先後不能對調：
--   1. 0535 的補案件再跑一次。0535 上線到這個檔上線之間寫入的信與派送列，也要在第一筆換手之前補上案件，
--      否則換手之後前一手會讀到不該讀的信。內容和 0535 的那一段逐字相同（handover-backfill.test.ts 檢查）。
--   2. 委託管理已終止、已到期，或期間已過而排程還沒標成到期，底下還有進行中的代管租賃案件時，交給屋主。經手的起日是上線當下，不回溯：
--      在這之前的紀錄是業者寫的。寫站內通知，不寄信。
-- 沒有屋主能接手的（代辦帳號、找不到屋主的組織）不換，業者的管理員仍能結束案件。
-- 停在退租中、退租點交已確認的案件，換手的同時進入結算，屋主當下就能結案。
-- 期間已過、還沒標成到期的委託：案件在這裡就交給屋主，委託本身的狀態由下一次每日排程標成到期。
-- 能重跑：已經換過手的不再換。只印筆數。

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

-- handover:start
DO $$
DECLARE
  v_row   record;
  v_moved integer := 0;
BEGIN
  -- 依委託案件的編號由新到舊：同一個單位有好幾份結束的委託時，由最近的那一份交給它的屋主
  FOR v_row IN
    SELECT c.org_id, c.case_id FROM registry.request_cases c
     WHERE c.case_kind = 'management' AND c.state IN ('terminated', 'expired', 'active')
     ORDER BY c.org_id, c.case_id DESC
  LOOP
    PERFORM set_config('app.org_id', v_row.org_id, true);
    v_moved := v_moved + registry.hand_over_ended_mandate(v_row.case_id, clock_timestamp(), true);
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '上線時委託已經無效的案件，由屋主接手 % 件', v_moved;
END
$$;
-- handover:end
