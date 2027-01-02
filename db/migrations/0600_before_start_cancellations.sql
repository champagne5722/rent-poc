-- 起租前解除：合約簽完、起租日還沒到，雙方同意後結束租約（#1561，規格 #1554，ADR-0125）
--
-- 這個檔只做屋主自管的租賃案件、紙本同意、帳上沒有錢的情況。代管、包租與轉租是 #1564，退款是 #1563，免登入連結是 #1588。
--
-- org.before_start_cancellations          一份解除：屋主送出的內容、期限與結果。同一件案件只能有一份等同意的。
-- org.before_start_cancellation_consents  每一位承租人與共同承租人的同意，一人一列。只增不改。
-- org.before_start_cancellation_notices   送出與完成時通知每一位承租人的紀錄，沒辦法寄的也留一列。只增不改。
--
-- 必須守住的規則寫在這裡，程式（src/lib/before-start-cancellation）先檢查一次是為了回明確的原因：
--   1. 少一位承租人的同意，不得轉成已同意。
--   2. 沒有已同意的解除，不得寫入來源是起租前解除的結案事件。
--   3. 等同意期間登錄入帳、送出入住點交、或案件離開生效中，這一份自動結束。
--   4. 已經解除的案件，不得再登錄入帳或送出入住點交。
-- 同時發生時：3 與 4 都先更新那一份解除的列，和同意互相等待，後到的讀到先到的結果。
--
-- 不改寫共用的函式（registry.write_back_on_case_end、registry.holdover_range）：履歷與佔用的期間用新的觸發器補。

-- ============================================================================
-- 1. 一份解除

CREATE TABLE org.before_start_cancellations (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id               text NOT NULL REFERENCES control.orgs (id),
  case_id              text NOT NULL,
  reason               text NOT NULL CHECK (btrim(reason) <> '' AND char_length(reason) <= 200),
  -- 送出日，台北日期
  sent_on              date NOT NULL,
  -- 送出當時的租期起日。同意時必須和案件的相同
  term_start           date NOT NULL,
  -- 最後一天（含）：送出後 7 天，或起租日前一天，先到者
  expires_on           date GENERATED ALWAYS AS (least(sent_on + 7, term_start - 1)) STORED NOT NULL,
  --   pending 等同意；agreed 全部同意，案件已結案；declined 承租人不同意；withdrawn 屋主收回；expired 過期；interrupted 自動結束
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'agreed', 'declined', 'withdrawn', 'expired', 'interrupted')),
  -- 自動結束的原因：receipt 帳上有變動；move_in_submitted 送出入住點交；case_left_active 案件離開生效中
  interrupted_by       text CHECK (interrupted_by IN ('receipt', 'move_in_submitted', 'case_left_active')),
  proposed_by_party_id text NOT NULL REFERENCES control.parties (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  ended_at             timestamptz,
  -- 記下結果的人。過期與自動結束是空值
  ended_by_party_id    text REFERENCES control.parties (id),
  UNIQUE (org_id, id),
  UNIQUE (org_id, case_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CONSTRAINT before_start_cancellations_before_start CHECK (sent_on < term_start),
  CONSTRAINT before_start_cancellations_end_shape CHECK (
    (status = 'pending') = (ended_at IS NULL)
    AND (status IN ('agreed', 'declined', 'withdrawn')) = (ended_by_party_id IS NOT NULL)
    AND (status = 'interrupted') = (interrupted_by IS NOT NULL))
);
ALTER TABLE org.before_start_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.before_start_cancellations FORCE ROW LEVEL SECURITY;

-- 等同意的與已同意的，一件案件合計最多一份
CREATE UNIQUE INDEX before_start_cancellations_one_open ON org.before_start_cancellations (org_id, case_id) WHERE status IN ('pending', 'agreed');
CREATE INDEX before_start_cancellations_by_case ON org.before_start_cancellations (org_id, case_id, created_at DESC);
CREATE INDEX before_start_cancellations_due ON org.before_start_cancellations (org_id, expires_on) WHERE status = 'pending';

-- 只有 org_isolation，不開 member_read：承租人不登入，他的同意是紙本。案件交出去之後，前一手看不到（0532）
CREATE POLICY org_isolation ON org.before_start_cancellations
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- ============================================================================
-- 2. 每一位承租人的同意

CREATE TABLE org.before_start_cancellation_consents (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  cancellation_id       text NOT NULL,
  party_id              text NOT NULL REFERENCES control.parties (id),
  -- 目前只有紙本。免登入連結由 #1588 加
  method                text NOT NULL CHECK (method IN ('paper')),
  signed_on             date NOT NULL,
  -- 雙方簽名的掃描檔。同一張紙有幾位承租人簽名，就有幾列指向同一個檔
  evidence_key          text NOT NULL,
  evidence_sha256       text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_name         text NOT NULL CHECK (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200),
  evidence_content_type text NOT NULL CHECK (evidence_content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  recorded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, cancellation_id, party_id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, case_id, cancellation_id) REFERENCES org.before_start_cancellations (org_id, case_id, id),
  CHECK (starts_with(evidence_key, 'org/' || org_id || '/before-start-cancellation/'))
);
ALTER TABLE org.before_start_cancellation_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.before_start_cancellation_consents FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation ON org.before_start_cancellation_consents
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- ============================================================================
-- 3. 通知每一位承租人的紀錄（主控定的保守做法，ADR-0125 決議 11）

-- 紙本由屋主上傳，所以送出與完成時都要讓每一位承租人知道。沒辦法寄的也留一列並寫原因，不得靜默略過。
-- 寄出了沒有看那一封信（org.notification_emails 與 org.outbox），這裡不重複記。
CREATE TABLE org.before_start_cancellation_notices (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  cancellation_id       text NOT NULL,
  party_id              text NOT NULL REFERENCES control.parties (id),
  --   proposed 屋主送出；agreed 完成，租約已結束
  event                 text NOT NULL CHECK (event IN ('proposed', 'agreed')),
  notification_email_id text,
  -- 沒有排信的原因：no_email 沒有能用的 Email；mail_off 平台現在沒有寄信功能
  not_queued_reason     text CHECK (not_queued_reason IN ('no_email', 'mail_off')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id, cancellation_id, party_id, event),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, case_id, cancellation_id) REFERENCES org.before_start_cancellations (org_id, case_id, id),
  FOREIGN KEY (org_id, notification_email_id) REFERENCES org.notification_emails (org_id, id),
  CHECK ((notification_email_id IS NULL) = (not_queued_reason IS NOT NULL))
);
ALTER TABLE org.before_start_cancellation_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.before_start_cancellation_notices FORCE ROW LEVEL SECURITY;
CREATE INDEX before_start_cancellation_notices_by_case ON org.before_start_cancellation_notices (org_id, case_id);
CREATE INDEX before_start_cancellation_notices_by_email ON org.before_start_cancellation_notices (org_id, notification_email_id);

CREATE POLICY org_isolation ON org.before_start_cancellation_notices
  USING (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))))
  WITH CHECK (org_id = current_setting('app.org_id', true)
         AND (current_user <> ALL (ARRAY['app_rw', 'demo_seeder']) OR coalesce(case_id, '') NOT IN (SELECT org.handed_over('case'))));

-- ============================================================================
-- 4. 守門。以呼叫者的身分執行，讀到的列受呼叫者組織的 RLS 限制，查不到就拒絕。訊息不放 ID、原因與檔名

-- 現在能不能走起租前解除。能是空值，不能是原因。送出與同意都用它，程式也讀它，所以條件只寫在這裡。
CREATE FUNCTION org.before_start_cancellation_blocker(p_case_id text) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org  text := current_setting('app.org_id', true);
  v_case record;
BEGIN
  SELECT k.case_kind, k.business_type, k.state, k.term_start INTO v_case FROM org.cases k WHERE k.org_id = v_org AND k.id = p_case_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_case.case_kind <> 'lease' OR v_case.business_type IS DISTINCT FROM 'self_managed' THEN
    RETURN 'not_applicable';
  END IF;
  IF v_case.state <> 'active' THEN
    RETURN 'wrong_state';
  END IF;
  -- 舊案件沒有租期起日時不猜，照現在的路走退租
  IF v_case.term_start IS NULL THEN
    RETURN 'no_term_start';
  END IF;
  IF org.inspection_today() >= v_case.term_start THEN
    RETURN 'term_started';
  END IF;
  IF EXISTS (SELECT 1 FROM org.inspection_records r
              WHERE r.org_id = v_org AND r.case_id = p_case_id AND r.kind = 'move_in' AND r.state NOT IN ('draft', 'withdrawn')) THEN
    RETURN 'move_in_submitted';
  END IF;
  -- 帳上有還沒沖銷的分錄：有錢要退，由 #1563 處理
  IF EXISTS (SELECT 1 FROM org.ledger_journals j
              WHERE j.org_id = v_org AND j.case_id = p_case_id AND j.reverses_journal_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM org.ledger_journals v WHERE v.org_id = j.org_id AND v.reverses_journal_id = j.id)) THEN
    RETURN 'has_receipts';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellation_blocker(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.before_start_cancellation_blocker(text) TO app_rw;

-- 現在的承租人與共同承租人：必須同意的每一位。程式與下面的觸發器都用它，所以條件只寫在這裡。
-- 看有效期是否已結束，不看「現在在不在有效期內」：now() 停在交易開始的時間，等鎖期間才加入的人起點比它晚，會被漏掉而少一位同意就結案。
-- 起點由應用伺服器的時鐘寫，所以起點一律不比，只比終點，而且用 clock_timestamp()。
CREATE FUNCTION org.before_start_cancellation_tenants(p_case_id text) RETURNS TABLE (party_id text, relation text)
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT ON (m.party_id) m.party_id, m.relation FROM org.case_members m
   WHERE m.org_id = current_setting('app.org_id', true) AND m.case_id = p_case_id AND m.relation IN ('lessee', 'co_lessee')
     AND (upper_inf(m.valid_period) OR upper(m.valid_period) > clock_timestamp())
   ORDER BY m.party_id, m.relation DESC
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellation_tenants(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.before_start_cancellation_tenants(text) TO app_rw;

CREATE FUNCTION org.before_start_cancellations_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_blocker text := org.before_start_cancellation_blocker(NEW.case_id);
BEGIN
  IF v_blocker IS NOT NULL THEN
    RAISE EXCEPTION '這件案件現在不能送出起租前解除：%', v_blocker;
  END IF;
  IF NEW.status <> 'pending' THEN
    RAISE EXCEPTION '起租前解除送出時必須是等同意';
  END IF;
  IF NEW.sent_on <> org.inspection_today() THEN
    RAISE EXCEPTION '送出日必須是今天';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.term_start = NEW.term_start) THEN
    RAISE EXCEPTION '起租日必須和案件的相同';
  END IF;
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.proposed_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '送出的人必須是目前請求的使用者';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellations_before_insert() FROM PUBLIC;
CREATE TRIGGER before_start_cancellations_before_insert BEFORE INSERT ON org.before_start_cancellations
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellations_before_insert();

CREATE FUNCTION org.before_start_cancellations_before_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_blocker text;
BEGIN
  IF (NEW.id, NEW.org_id, NEW.case_id, NEW.reason, NEW.sent_on, NEW.term_start, NEW.proposed_by_party_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.case_id, OLD.reason, OLD.sent_on, OLD.term_start, OLD.proposed_by_party_id, OLD.created_at) THEN
    RAISE EXCEPTION '起租前解除的內容送出後不得修改，請收回後重新送出';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION '已經結束的起租前解除不得修改';
  END IF;
  IF NEW.status IN ('agreed', 'declined', 'withdrawn')
     AND (coalesce(current_setting('app.party_id', true), '') = '' OR NEW.ended_by_party_id <> current_setting('app.party_id', true)) THEN
    RAISE EXCEPTION '記下結果的人必須是目前請求的使用者';
  END IF;
  IF NEW.status = 'agreed' THEN
    v_blocker := org.before_start_cancellation_blocker(NEW.case_id);
    IF v_blocker IS NOT NULL THEN
      RAISE EXCEPTION '這件案件現在不能解除：%', v_blocker;
    END IF;
    IF org.inspection_today() > OLD.expires_on THEN
      RAISE EXCEPTION '這一份起租前解除已經過期';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.term_start = NEW.term_start) THEN
      RAISE EXCEPTION '起租日和送出時不同';
    END IF;
    -- 現在的每一位承租人與共同承租人都必須同意，而且至少有一位
    IF NOT EXISTS (SELECT 1 FROM org.before_start_cancellation_tenants(NEW.case_id))
       OR EXISTS (SELECT 1 FROM org.before_start_cancellation_tenants(NEW.case_id) t
                   WHERE NOT EXISTS (SELECT 1 FROM org.before_start_cancellation_consents c
                                      WHERE c.org_id = NEW.org_id AND c.cancellation_id = NEW.id AND c.party_id = t.party_id)) THEN
      RAISE EXCEPTION '每一位承租人與共同承租人都必須同意';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellations_before_update() FROM PUBLIC;
CREATE TRIGGER before_start_cancellations_before_update BEFORE UPDATE ON org.before_start_cancellations
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellations_before_update();

CREATE FUNCTION org.before_start_cancellation_consents_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_sent date;
BEGIN
  SELECT s.sent_on INTO v_sent FROM org.before_start_cancellations s
   WHERE s.org_id = NEW.org_id AND s.case_id = NEW.case_id AND s.id = NEW.cancellation_id AND s.status = 'pending';
  IF NOT FOUND THEN
    RAISE EXCEPTION '只有等同意的起租前解除能記同意';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.before_start_cancellation_tenants(NEW.case_id) t WHERE t.party_id = NEW.party_id) THEN
    RAISE EXCEPTION '同意的人必須是這件案件的承租人或共同承租人';
  END IF;
  IF NEW.signed_on < v_sent OR NEW.signed_on > org.inspection_today() THEN
    RAISE EXCEPTION '簽名日不得早於送出日，也不得晚於今天';
  END IF;
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellation_consents_before_insert() FROM PUBLIC;
CREATE TRIGGER before_start_cancellation_consents_before_insert BEFORE INSERT ON org.before_start_cancellation_consents
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellation_consents_before_insert();

CREATE FUNCTION org.before_start_cancellations_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：起租前解除的紀錄寫入後不得刪除，同意與通知只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.before_start_cancellations_forbid_change() FROM PUBLIC;
CREATE TRIGGER before_start_cancellations_no_delete BEFORE DELETE ON org.before_start_cancellations
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellations_forbid_change();
CREATE TRIGGER before_start_cancellations_no_truncate BEFORE TRUNCATE ON org.before_start_cancellations
  FOR EACH STATEMENT EXECUTE FUNCTION org.before_start_cancellations_forbid_change();
CREATE TRIGGER before_start_cancellation_consents_immutable BEFORE UPDATE OR DELETE ON org.before_start_cancellation_consents
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellations_forbid_change();
CREATE TRIGGER before_start_cancellation_consents_no_truncate BEFORE TRUNCATE ON org.before_start_cancellation_consents
  FOR EACH STATEMENT EXECUTE FUNCTION org.before_start_cancellations_forbid_change();
CREATE TRIGGER before_start_cancellation_notices_immutable BEFORE UPDATE OR DELETE ON org.before_start_cancellation_notices
  FOR EACH ROW EXECUTE FUNCTION org.before_start_cancellations_forbid_change();
CREATE TRIGGER before_start_cancellation_notices_no_truncate BEFORE TRUNCATE ON org.before_start_cancellation_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.before_start_cancellations_forbid_change();

REVOKE ALL ON org.before_start_cancellations, org.before_start_cancellation_consents, org.before_start_cancellation_notices FROM PUBLIC;
-- 預設權限可能已給 app_rw 全部權限，所以先收回再授予
REVOKE ALL ON org.before_start_cancellations, org.before_start_cancellation_consents, org.before_start_cancellation_notices FROM app_rw;
-- 刪除由觸發器擋下
GRANT SELECT, INSERT, UPDATE, DELETE ON org.before_start_cancellations TO app_rw;
GRANT SELECT, INSERT ON org.before_start_cancellation_consents, org.before_start_cancellation_notices TO app_rw;

-- ============================================================================
-- 5. 等同意期間發生別的事：這一份自動結束。已經解除：擋下

-- 參數：原因。用定義者的身分執行，寫入者不必有這張表的權限；只動觸發的那一列所在的組織與案件。
-- UPDATE 會等正在同意的交易。它先提交時，這裡更新不到等同意的列，接著讀到已同意，於是擋下。
CREATE FUNCTION org.interrupt_before_start_cancellation() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_prev text := coalesce(current_setting('app.org_id', true), '');
BEGIN
  PERFORM set_config('app.org_id', NEW.org_id, true);
  UPDATE org.before_start_cancellations s
     SET status = CASE WHEN org.inspection_today() > s.expires_on THEN 'expired' ELSE 'interrupted' END,
         interrupted_by = CASE WHEN org.inspection_today() > s.expires_on THEN NULL ELSE TG_ARGV[1] END,
         ended_at = now()
   WHERE s.org_id = NEW.org_id AND s.case_id = CASE TG_ARGV[0] WHEN 'id' THEN to_jsonb(NEW) ->> 'id' ELSE to_jsonb(NEW) ->> 'case_id' END AND s.status = 'pending';
  IF NOT FOUND AND TG_ARGV[1] <> 'case_left_active'
     AND EXISTS (SELECT 1 FROM org.before_start_cancellations s WHERE s.org_id = NEW.org_id AND s.case_id = to_jsonb(NEW) ->> 'case_id' AND s.status = 'agreed') THEN
    RAISE EXCEPTION '這件案件已經在起租前解除，不得再登錄入帳或送出入住點交' USING CONSTRAINT = 'before_start_cancellations_ended_case', ERRCODE = '23514';
  END IF;
  PERFORM set_config('app.org_id', v_prev, true);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.interrupt_before_start_cancellation() FROM PUBLIC;

CREATE TRIGGER ledger_journals_interrupt_cancellation AFTER INSERT ON org.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION org.interrupt_before_start_cancellation('case_id', 'receipt');
CREATE TRIGGER inspection_records_interrupt_cancellation AFTER INSERT OR UPDATE OF state ON org.inspection_records
  FOR EACH ROW WHEN (NEW.kind = 'move_in' AND NEW.state NOT IN ('draft', 'withdrawn'))
  EXECUTE FUNCTION org.interrupt_before_start_cancellation('case_id', 'move_in_submitted');
CREATE TRIGGER cases_interrupt_cancellation AFTER UPDATE OF state ON org.cases
  FOR EACH ROW WHEN (OLD.state = 'active' AND NEW.state <> 'active')
  EXECUTE FUNCTION org.interrupt_before_start_cancellation('id', 'case_left_active');

-- ============================================================================
-- 6. 結案事件

-- 沒有全部同意，不得寫入來源是起租前解除的結案事件
CREATE FUNCTION org.case_events_require_cancellation_consent() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM org.before_start_cancellations s WHERE s.org_id = NEW.org_id AND s.case_id = NEW.case_id AND s.status = 'agreed') THEN
    RAISE EXCEPTION '沒有全部同意的起租前解除，不得以起租前解除結案';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_events_require_cancellation_consent() FROM PUBLIC;
CREATE TRIGGER case_events_require_cancellation_consent BEFORE INSERT ON org.case_events
  FOR EACH ROW WHEN (NEW.type = 'closed' AND NEW.payload ->> 'endSource' = 'before_start_cancellation')
  EXECUTE FUNCTION org.case_events_require_cancellation_consent();

-- 佔著的期間：終止日寫解除的那一天。它早於起租日，所以這件案件不佔任何一天。
-- 不寫的話，registry.holdover_range 會把它當成「同一位承租人已經接手之後的租約」，續約解除後，還沒點交歸還的來源案件就不再佔著房子。
CREATE FUNCTION registry.mirror_before_start_cancellation() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  UPDATE registry.case_terms t
     SET terminated_on = least((NEW.occurred_at AT TIME ZONE 'Asia/Taipei')::date, t.term_start - 1)
   WHERE t.case_id = NEW.case_id AND t.org_id = NEW.org_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION registry.mirror_before_start_cancellation() FROM PUBLIC;
CREATE TRIGGER case_events_mirror_cancellation AFTER INSERT ON org.case_events
  FOR EACH ROW WHEN (NEW.type = 'closed' AND NEW.payload ->> 'endSource' = 'before_start_cancellation')
  EXECUTE FUNCTION registry.mirror_before_start_cancellation();

-- ============================================================================
-- 7. 租賃單位的履歷

ALTER TABLE registry.rental_unit_history DROP CONSTRAINT rental_unit_history_end_reason_check;
ALTER TABLE registry.rental_unit_history ADD CONSTRAINT rental_unit_history_end_reason_check
  CHECK (end_reason IN ('expiry', 'early_termination', 'owner_release', 'handover', 'unspecified', 'renewal', 'before_start_cancellation'));

-- 結案事件的來源是起租前解除時，履歷寫同一個值。這個值就代表沒有起租，期間保留約定的那一段。
-- 對照的本體在 registry.write_back_on_case_end，它不認得這個值，會取以前發起又取消的退租；所以三個欄位都在這裡改回來。
-- 名稱排在 rental_unit_history_from_notice（#1603）之前：先把結束原因改掉，終止通知的觸發器就不會再改這一筆。
-- 只由 registry.write_back_on_case_end 觸發，它已把 app.org_id 設成案件所在的組織。
CREATE FUNCTION registry.history_from_cancellation() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org.case_events e
              WHERE e.org_id = NEW.case_org_id AND e.case_id = NEW.case_id AND e.type = 'closed' AND e.payload ->> 'endSource' = 'before_start_cancellation') THEN
    NEW.end_reason := 'before_start_cancellation';
    NEW.end_reason_text := NULL;
    NEW.period_end := (SELECT k.term_end FROM org.cases k WHERE k.org_id = NEW.case_org_id AND k.id = NEW.case_id);
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.history_from_cancellation() FROM PUBLIC;
CREATE TRIGGER rental_unit_history_before_start_cancellation BEFORE INSERT ON registry.rental_unit_history
  FOR EACH ROW WHEN (NEW.case_kind IN ('lease', 'master_lease', 'sublease'))
  EXECUTE FUNCTION registry.history_from_cancellation();
