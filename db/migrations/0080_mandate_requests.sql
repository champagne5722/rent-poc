-- 委託管理申請與住宅包租申請
--
-- - 申請本體、申請含的租賃單位（registry）。
-- - 建立、綁定、送出、接受、未接受、結束、重發連結。

-- ============================================================================
-- 申請：委託管理申請與住宅包租申請（MIL-206，spec MIL-193，ADR-0029、ADR-0030、ADR-0028）。
--
-- 流程：業者在線下把連結（或 QR code）交給屋主。屋主自己登入、選租賃單位、送出。業者在屋主送出前什麼都不知道。
-- 平台不經由任何管道主動寄信給屋主。
--
-- 設計原則：
-- 1. 申請跨兩個組織，org 表的單一 org_id RLS 裝不了。申請表放 registry schema，app_rw 沒有任何權限，
--    讀寫都經定義者函式，函式依呼叫者的組織脈絡（app.org_id）決定能讀寫哪些列。
-- 2. 申請不會讓任何組織之間的關係變成 bound。registry.caller_relation 不讀這兩張表，也不寫 org.case_members。
--    relation = 'mandatary' 的案件成員只能來自被接受的申請，那是 MIL-210 的事，這一節不寫它（MIL-200 結案紀錄）。
-- 3. 連結的隨機碼只存 SHA-256。碼 32 位元組隨機，明碼只在產生連結的那次回應出現。
-- 4. 期限在讀取時判定，時間由參數 p_now 傳入。狀態表與常數在 TypeScript 的 src/lib/mandate-requests/status.ts，
--    SQL 的 registry.mandate_request_status_at 與它同值，兩邊由 mandate-requests-schema.test.ts 逐格比對。
-- 5. 業者代填的資料只存在申請列的 jsonb。它不建錨點、不進審核台、不進 registry.verified_ownership_keys，也不佔建號。
--    屋主確認時才走既有的 registerProperty，登錄在屋主自己的組織。
-- 6. 屋主打開連結、登入、綁定、確認代填資料，都不改變業者能讀到的任何東西。業者讀申請的函式不回傳 owner_org_id、claimed_at、
--    draft_confirmed_at。屋主送出後業者才收到站內通知。

-- 申請種類的畫面名稱，寫站內通知用
CREATE FUNCTION registry.request_kind_label(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_kind WHEN 'management' THEN '委託管理申請' WHEN 'master_lease' THEN '住宅包租申請' WHEN 'letting_mandate' THEN '委託租賃申請' END
$$;
REVOKE ALL ON FUNCTION registry.request_kind_label(text) FROM PUBLIC;

-- 申請對應的業別：委託管理是代管業，住宅包租是包租業，委託租賃是經紀業。TypeScript 的鏡像是 LICENSE_KIND_OF
CREATE FUNCTION registry.request_license_kind(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE p_kind WHEN 'letting_mandate' THEN 'brokerage' ELSE p_kind END
$$;
REVOKE ALL ON FUNCTION registry.request_license_kind(text) FROM PUBLIC;

-- 申請本體
-- 欄位與檢查約束
-- manager_employment_id：接受時指派的管理人員的任職（registry.practitioner_employments.id）。屋主端的函式不回傳。
-- closed_by：結束或未接受的是哪一方。declined 一律是 practice。
-- 已接受（以及由已接受而來的已結束、已完成）必須有接受時間與管理人員
-- 欄位
-- submitted_by_party_id：屋主送出申請時的呼叫者 party。只有送出過的申請有值。
-- 讀委託人之前要有告知
-- principal_notice_version：屋主同意「申請送出者資料告知」（request_principal_sharing）的版本。空值是還沒同意。
-- 依據：個資法第 8 條第 1 項（蒐集時的告知）與第 19 條第 1 項第 2 款（與當事人有契約或類似契約之關係）。
-- 只由 submit_mandate_request 與 record_request_principal_notice 寫入。申請表 app_rw 沒有任何權限。
-- 申請表加欄位
-- proxy_owner：業者代填的屋主資料。只有一個鍵 name（屋主姓名）。契約上屋主只需要姓名（party 的顯示名稱），所以不收 email 與電話。
--   不為空代表這是代辦申請。
-- proxy_confirmed_at：屋主確認的時間。
-- proxy_declined_at：屋主否認的時間。否認後連結無效。業者重發連結時清空。
-- link_revoked_at：業者作廢連結的時間。重發連結時清空。
-- proxy_notice_version、proxy_statement_version、proxy_ua_sha256：屋主確認時讀的個資告知版本、確認文字版本、
--   使用者代理字串的 SHA-256。不存 IP 與使用者代理原文。
-- proxy_forward_failed_at：屋主確認的交易提交之後，謄本沒有轉成屋主組織的謄本的時間。只由 registry.proxy_record_forward_failure
--   寫入，而且只能在該代辦帳號的組織脈絡呼叫。業者讀進度時，這種申請算成核對未通過，出口是重新建立一個代辦申請。
-- 這些欄位只由本檔的定義者函式寫入，申請表 app_rw 沒有任何權限。
-- 欄位
CREATE TABLE registry.mandate_requests (
  id                            text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- management 是委託管理申請，master_lease 是住宅包租申請，letting_mandate 是委託租賃申請（GLOSSARY，ADR-0030、ADR-0112 決議 10）
  kind                          text NOT NULL CHECK (kind IN ('management', 'master_lease', 'letting_mandate')),
  practice_org_id               text NOT NULL REFERENCES control.orgs (id),
  entity_id                     text NOT NULL REFERENCES registry.practice_entities (id),
  created_by_party_id           text NOT NULL REFERENCES control.parties (id),
  -- 隨機碼的 SHA-256（16 進位）。不存明碼
  code_hash                     text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  -- 資料庫存的狀態。失效（expired）不存，讀取時依期限判定。accepted、declined、ended、completed 由 MIL-210、211、212 寫入
  status                        text NOT NULL DEFAULT 'pending_owner'
                      CHECK (status IN ('pending_owner', 'pending_practice', 'accepted', 'declined', 'withdrawn', 'ended', 'completed')),
  -- 業者代填的房子資料，欄位集合與 PropertyInput 一致。屋主確認時由 registerProperty 重新驗證，不信任存放的值
  draft                         jsonb CHECK (draft IS NULL OR (jsonb_typeof(draft) = 'object' AND pg_column_size(draft) <= 20000)),
  -- 業者代傳的謄本：FileStore 的 key、雜湊、檔名與謄本表單欄位。屋主送出、收回或連結失效時清掉，檔案同時刪除
  draft_transcript              jsonb CHECK (draft_transcript IS NULL OR (jsonb_typeof(draft_transcript) = 'object' AND pg_column_size(draft_transcript) <= 20000)),
  -- 屋主確認代填資料之後登錄的租賃單位。只有屋主端讀得到，業者端的函式不回傳
  draft_confirmed_at            timestamptz,
  confirmed_unit_id             text REFERENCES registry.rental_units (id),
  created_at                    timestamptz NOT NULL,
  link_expires_at               timestamptz NOT NULL,
  -- 第一位登入並綁定的屋主組織。綁定前是 NULL。業者端的函式不回傳這兩欄
  owner_org_id                  text REFERENCES control.orgs (id),
  claimed_at                    timestamptz,
  submitted_at                  timestamptz,
  withdrawn_at                  timestamptz,
  -- 以下三欄在 MIL-206 都是 NULL，留給 MIL-210（接受、結束）與 MIL-211、212（送出合約）
  accepted_at                   timestamptz,
  contract_sent_at              timestamptz,
  closed_at                     timestamptz,
  manager_employment_id         text REFERENCES registry.practitioner_employments (id),
  closed_by                     text CHECK (closed_by IN ('owner', 'practice')),
  submitted_by_party_id         text REFERENCES control.parties (id),
  principal_notice_version      integer,
  principal_notice_at           timestamptz,
  proxy_owner                   jsonb,
  proxy_confirmed_at            timestamptz,
  proxy_declined_at             timestamptz,
  link_revoked_at               timestamptz,
  proxy_notice_version          text,
  proxy_statement_version       text,
  proxy_ua_sha256               text,
  proxy_forward_failed_at       timestamptz,
  proxy_owner_contact           jsonb,
  proxy_contact_link_expires_at timestamptz,
  proxy_contact_notice_version  text,
  proxy_contact_notice_at       timestamptz,
  CHECK (link_expires_at > created_at),
  CHECK ((owner_org_id IS NULL) = (claimed_at IS NULL)),
  CHECK ((status = 'pending_owner') = (submitted_at IS NULL)),
  CHECK (status = 'pending_owner' OR owner_org_id IS NOT NULL),
  CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL)),
  CHECK ((draft_confirmed_at IS NULL) = (confirmed_unit_id IS NULL)),
  -- 業者不委託自己（#855 丙段：組織沒有種類之後，業者的組織也能是屋主）
  CONSTRAINT mandate_requests_not_self CHECK (owner_org_id IS NULL OR owner_org_id <> practice_org_id),
  CONSTRAINT mandate_requests_accepted_has_manager
    CHECK (status NOT IN ('accepted', 'ended', 'completed') OR (accepted_at IS NOT NULL AND manager_employment_id IS NOT NULL)),
  CONSTRAINT mandate_requests_manager_only_after_accept
    CHECK (manager_employment_id IS NULL OR status IN ('accepted', 'ended', 'completed')),
  -- 未接受與已結束必須有結束時間與結束的一方。未接受只能是業者
  CONSTRAINT mandate_requests_closed_has_actor
    CHECK (status NOT IN ('declined', 'ended') OR (closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  CONSTRAINT mandate_requests_declined_by_practice
    CHECK (status <> 'declined' OR closed_by = 'practice'),
  CONSTRAINT mandate_requests_closed_by_only_when_closed
    CHECK (closed_by IS NULL OR status IN ('declined', 'ended')),
  CONSTRAINT mandate_requests_submitter_after_submit
    CHECK (submitted_by_party_id IS NULL OR submitted_at IS NOT NULL),
  CONSTRAINT mandate_requests_principal_notice_valid
    CHECK ((principal_notice_version IS NULL) = (principal_notice_at IS NULL)
           AND (principal_notice_version IS NULL OR (principal_notice_version >= 1 AND submitted_at IS NOT NULL))),
  CONSTRAINT mandate_requests_proxy_owner_shape CHECK (
    proxy_owner IS NULL
    OR (jsonb_typeof(proxy_owner) = 'object'
        AND proxy_owner ? 'name'
        AND (proxy_owner - 'name') = '{}'::jsonb
        AND jsonb_typeof(proxy_owner -> 'name') = 'string'
        AND btrim(proxy_owner ->> 'name') <> ''
        AND char_length(proxy_owner ->> 'name') <= 100)
  ),
  -- 一般申請沒有任何代辦欄位
  CONSTRAINT mandate_requests_proxy_columns_only_for_proxy CHECK (
    proxy_owner IS NOT NULL
    OR (proxy_confirmed_at IS NULL AND proxy_declined_at IS NULL AND link_revoked_at IS NULL
        AND proxy_notice_version IS NULL AND proxy_statement_version IS NULL AND proxy_ua_sha256 IS NULL
        AND proxy_forward_failed_at IS NULL)
  ),
  -- 確認的四個欄位同有同無
  CONSTRAINT mandate_requests_proxy_confirm_complete CHECK (
    (proxy_confirmed_at IS NULL) = (proxy_notice_version IS NULL)
    AND (proxy_confirmed_at IS NULL) = (proxy_statement_version IS NULL)
    AND (proxy_confirmed_at IS NULL) = (proxy_ua_sha256 IS NULL)
  ),
  CONSTRAINT mandate_requests_proxy_version_format CHECK (
    (proxy_notice_version IS NULL OR proxy_notice_version ~ '^[A-Za-z0-9._-]{1,40}$')
    AND (proxy_statement_version IS NULL OR proxy_statement_version ~ '^[A-Za-z0-9._-]{1,40}$')
    AND (proxy_ua_sha256 IS NULL OR proxy_ua_sha256 ~ '^[0-9a-f]{64}$')
  ),
  -- 確認與否認不能並存。確認後申請一定已綁定屋主組織
  CONSTRAINT mandate_requests_proxy_outcome_exclusive CHECK (
    proxy_confirmed_at IS NULL OR (proxy_declined_at IS NULL AND owner_org_id IS NOT NULL)
  ),
  -- 謄本轉不成只可能發生在確認之後
  CONSTRAINT mandate_requests_proxy_forward_failed_after_confirm CHECK (
    proxy_forward_failed_at IS NULL OR proxy_confirmed_at IS NOT NULL
  ),
  CONSTRAINT mandate_requests_proxy_owner_contact_shape CHECK (
    proxy_owner_contact IS NULL
    OR (proxy_owner IS NOT NULL
        AND proxy_confirmed_at IS NOT NULL
        AND jsonb_typeof(proxy_owner_contact) = 'object'
        AND proxy_owner_contact ?& ARRAY['registeredAddress', 'mailingAddress', 'phone']
        AND (proxy_owner_contact - 'registeredAddress' - 'mailingAddress' - 'phone') = '{}'::jsonb
        AND jsonb_typeof(proxy_owner_contact -> 'registeredAddress') = 'string'
        AND jsonb_typeof(proxy_owner_contact -> 'mailingAddress') = 'string'
        AND jsonb_typeof(proxy_owner_contact -> 'phone') = 'string'
        AND btrim(proxy_owner_contact ->> 'registeredAddress') <> ''
        AND btrim(proxy_owner_contact ->> 'mailingAddress') <> ''
        AND btrim(proxy_owner_contact ->> 'phone') <> ''
        AND char_length(proxy_owner_contact ->> 'registeredAddress') <= 200
        AND char_length(proxy_owner_contact ->> 'mailingAddress') <= 200
        AND char_length(proxy_owner_contact ->> 'phone') <= 30)
  ),
  CONSTRAINT mandate_requests_proxy_contact_link_only_confirmed CHECK (
    proxy_contact_link_expires_at IS NULL OR (proxy_owner IS NOT NULL AND proxy_confirmed_at IS NOT NULL)
  ),
  -- 補填時讀過的告知版本與時間同有同無。只有已確認的代辦申請有。申請清掉三項之後，同意的紀錄仍然留著
  CONSTRAINT mandate_requests_proxy_contact_notice_complete CHECK (
    (proxy_contact_notice_version IS NULL) = (proxy_contact_notice_at IS NULL)
    AND (proxy_contact_notice_version IS NULL OR (proxy_owner IS NOT NULL AND proxy_confirmed_at IS NOT NULL
                                                  AND proxy_contact_notice_version ~ '^[A-Za-z0-9._-]{1,40}$'))
  )
);

-- request_kinds_of：呼叫者組織自己的申請的種類。
-- 誰能呼叫：app_rw，在組織脈絡內。
-- 回什麼：p_ids 之中，業者是呼叫者組織的申請的 (request_id, kind)。別的組織的申請與不存在的申請都沒有列。
-- 為什麼：物件 API 的 source 欄位要寫來源申請的種類。物件列的 source_request_id 是呼叫者自己的申請，業者本來就知道它的種類。
CREATE FUNCTION registry.request_kinds_of(p_ids text[])
RETURNS TABLE (request_id text, kind text)
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
  SELECT r.id, r.kind
    FROM registry.mandate_requests r
   WHERE r.id = ANY (p_ids)
     AND nullif(current_setting('app.org_id', true), '') IS NOT NULL
     AND r.practice_org_id = nullif(current_setting('app.org_id', true), '')
$$;
REVOKE ALL ON FUNCTION registry.request_kinds_of(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.request_kinds_of(text[]) TO app_rw;

ALTER TABLE org.cases ADD CONSTRAINT cases_source_request_id_fkey
  FOREIGN KEY (source_request_id) REFERENCES registry.mandate_requests (id);

ALTER TABLE org.properties ADD CONSTRAINT properties_source_request_id_fkey
  FOREIGN KEY (source_request_id) REFERENCES registry.mandate_requests (id);

ALTER TABLE registry.rental_units ADD CONSTRAINT rental_units_created_via_request_id_fkey
  FOREIGN KEY (created_via_request_id) REFERENCES registry.mandate_requests (id);

CREATE INDEX mandate_requests_by_practice ON registry.mandate_requests (practice_org_id, id DESC);

CREATE INDEX mandate_requests_by_owner ON registry.mandate_requests (owner_org_id, id DESC) WHERE owner_org_id IS NOT NULL;

-- 申請含的租賃單位（一次申請能含多個）
-- 屋主送出時寫入，之後不改。只有送出過的申請有列。屋主端的租賃單位歸屬由送出當下的 org.properties 檢查
CREATE TABLE registry.mandate_request_units (
  request_id     text NOT NULL REFERENCES registry.mandate_requests (id),
  rental_unit_id text NOT NULL REFERENCES registry.rental_units (id),
  PRIMARY KEY (request_id, rental_unit_id)
);

CREATE INDEX mandate_request_units_by_unit ON registry.mandate_request_units (rental_unit_id);

REVOKE ALL ON registry.mandate_requests, registry.mandate_request_units FROM PUBLIC, app_rw;

-- 讀取時的狀態
-- 與 status.ts 的 effectiveStatus 同值：期限的時間點（含）起算失效。連結 7 天、送出後 7 天、接受後 30 天。
-- 內部函式，不授權給 app_rw。用小時算，避免 interval '7 days' 受 session 時區影響。
CREATE FUNCTION registry.mandate_request_status_at(
  p_status           text,
  p_link_expires_at  timestamptz,
  p_submitted_at     timestamptz,
  p_accepted_at      timestamptz,
  p_contract_sent_at timestamptz,
  p_now              timestamptz
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN p_status = 'pending_owner' AND p_now >= p_link_expires_at THEN 'expired'
    WHEN p_status = 'pending_practice' AND p_submitted_at IS NOT NULL
         AND p_now >= p_submitted_at + interval '168 hours' THEN 'expired'
    WHEN p_status = 'accepted' AND p_contract_sent_at IS NULL AND p_accepted_at IS NOT NULL
         AND p_now >= p_accepted_at + interval '720 hours' THEN 'expired'
    ELSE p_status
  END
$$;
REVOKE ALL ON FUNCTION registry.mandate_request_status_at(text, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone) FROM PUBLIC;

-- 業者產生連結
-- 誰能呼叫：app_rw，在組織脈絡內，app.party_id 必須有值，營運者脈絡被拒。呼叫者的組織必須有執業主體，
-- 而且那個執業主體對應的業別（委託管理申請對 management，住宅包租申請對 master_lease）是 verified。
-- 做什麼：寫一列待屋主確認的申請，連結 7 天後失效（不論有沒有代填資料）。碼的雜湊由呼叫端產生，函式不接觸明碼。
-- 回傳一列：申請 ID、種類、狀態、建立時間、連結失效時間。呼叫者的組織沒有通過驗證的對應業別時回零列，什麼都不寫。
-- 不含碼，也不含任何別的組織的資料。
-- 為什麼：只有通過業別驗證的業者能發出申請。代填的資料原樣存起來，不查建號有沒有被別人登錄，
-- 所以代填的建號與別人已登錄的相同時，業者得到的回應與不相同時沒有差異。
-- 這個函式不寫 org.case_members，也不讓 registry.caller_relation 回傳 bound。
CREATE FUNCTION registry.create_mandate_request(
  p_id        text,
  p_kind      text,
  p_code_hash text,
  p_draft     jsonb,
  p_now       timestamptz
)
RETURNS TABLE (request_id text, kind text, status text, created_at timestamptz, link_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_entity text;
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.create_mandate_request');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.create_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_kind IS NULL OR p_kind NOT IN ('management', 'master_lease', 'letting_mandate')
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR (p_draft IS NOT NULL AND jsonb_typeof(p_draft) <> 'object') THEN
    RAISE EXCEPTION '申請的種類、碼的雜湊或代填資料格式不符' USING ERRCODE = '22023';
  END IF;

  SELECT e.id INTO v_entity
    FROM registry.practice_entities e
    JOIN registry.practice_licenses l ON l.entity_id = e.id
   WHERE e.org_id = v_org AND l.kind = registry.request_license_kind(p_kind) AND l.state = 'verified';
  IF v_entity IS NULL THEN
    -- 零列代表沒有通過驗證的對應業別。不丟錯，交易不會中止，route 可以直接回 403
    RETURN;
  END IF;

  INSERT INTO registry.mandate_requests (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, draft, created_at, link_expires_at)
  VALUES (p_id, p_kind, v_org, v_entity, v_party, p_code_hash, p_draft, p_now, p_now + interval '168 hours');

  RETURN QUERY SELECT r.id, r.kind, r.status, r.created_at, r.link_expires_at FROM registry.mandate_requests r WHERE r.id = p_id;
END
$$;
REVOKE ALL ON FUNCTION registry.create_mandate_request(text, text, text, jsonb, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.create_mandate_request(text, text, text, jsonb, timestamp with time zone) TO app_rw;

-- 屋主取業者代傳的謄本
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。只回呼叫者組織綁定、待屋主確認、沒失效，而且有代傳謄本的申請。其餘回零列。
-- 回什麼：FileStore 的 key、SHA-256、內容類型、檔名與謄本表單欄位。key 只給伺服器端程式，route 不得原樣回給前端。
-- 為什麼：屋主同意個資告知之後，伺服器把這個檔案轉成屋主組織自己的謄本送核對（呼叫既有的送件路徑）。
CREATE FUNCTION registry.mandate_request_transcript_for_owner(p_id text, p_now timestamptz)
RETURNS TABLE (object_key text, sha256 text, content_type text, file_name text, byte_size bigint, form jsonb)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.mandate_request_transcript_for_owner 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.draft_transcript ->> 'object_key', r.draft_transcript ->> 'sha256', r.draft_transcript ->> 'content_type',
         r.draft_transcript ->> 'file_name', (r.draft_transcript ->> 'byte_size')::bigint, r.draft_transcript -> 'form'
    FROM registry.mandate_requests r
   WHERE r.id = p_id AND r.owner_org_id = v_org AND r.draft_transcript IS NOT NULL
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner';
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_request_transcript_for_owner(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_request_transcript_for_owner(text, timestamp with time zone) TO app_rw;

-- 屋主確認業者代填的資料
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內，營運者脈絡被拒。
-- 做什麼：記錄「屋主已確認代填的資料，登錄成這個租賃單位」（draft_confirmed_at、confirmed_unit_id）。登錄物件本身由呼叫端
-- 在屋主的組織交易內走既有的 registerProperty，這個函式只記錄結果。p_unit_id 必須是呼叫者組織自己的、沒封存的租賃單位。
-- 回傳一列 (outcome, unit_id)：confirmed、already_confirmed（unit_id 是第一次確認的那個）、not_found、expired、
-- not_pending、no_draft、unit_not_found。
-- 為什麼：重複確認不能重複登錄。這一步不改 draft：業者端看到的申請在屋主送出前不得有任何變化。
CREATE FUNCTION registry.confirm_mandate_request_draft(p_id text, p_unit_id text, p_now timestamptz)
RETURNS TABLE (outcome text, unit_id text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_state text;
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.confirm_mandate_request_draft');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.confirm_mandate_request_draft 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  v_state := registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now);
  IF v_state = 'expired' THEN
    RETURN QUERY SELECT 'expired'::text, NULL::text;
    RETURN;
  END IF;
  IF v_state <> 'pending_owner' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END IF;
  IF v_req.draft IS NULL THEN
    RETURN QUERY SELECT 'no_draft'::text, NULL::text;
    RETURN;
  END IF;
  IF v_req.draft_confirmed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_confirmed'::text, v_req.confirmed_unit_id;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = p_unit_id AND p.archived_at IS NULL) THEN
    RETURN QUERY SELECT 'unit_not_found'::text, NULL::text;
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r SET draft_confirmed_at = p_now, confirmed_unit_id = p_unit_id WHERE r.id = p_id;
  RETURN QUERY SELECT 'confirmed'::text, p_unit_id;
END
$$;
REVOKE ALL ON FUNCTION registry.confirm_mandate_request_draft(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.confirm_mandate_request_draft(text, text, timestamp with time zone) TO app_rw;

-- 屋主收回
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內，營運者脈絡被拒。
-- 回傳一列 (outcome)：
--   withdrawn      待業者接受而且沒失效：狀態改成已收回，withdrawn_at 記時間，同交易對業者組織寫一則站內通知
--                  （種類 request.withdrawn，標題「申請已收回」，不寫原因），寫法同送出。
--   not_found      申請不是呼叫者組織綁定的（含不存在）。
--   not_submitted  申請還在待屋主確認：屋主沒送出就離開，不需要收回，也不得通知業者
--                  （收回會讓業者看到狀態改變，推出屋主打開過連結，違反 MIL-206 驗收 13）。
--   expired        送出後 7 天已失效。
--   not_pending    已接受、未接受、已收回等，不能收回。已接受之後的動作叫「結束」，屬 MIL-210。
CREATE FUNCTION registry.withdraw_mandate_request(p_id text, p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_label text;
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.withdraw_mandate_request');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.withdraw_mandate_request 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_req.status = 'pending_owner' THEN
    RETURN QUERY SELECT 'not_submitted'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired' THEN
    RETURN QUERY SELECT 'expired'::text;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_practice' THEN
    RETURN QUERY SELECT 'not_pending'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r SET status = 'withdrawn', withdrawn_at = p_now WHERE r.id = p_id;

  v_label := registry.request_kind_label(v_req.kind);
  PERFORM set_config('app.org_id', v_req.practice_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.practice_org_id, 'request.withdrawn', '申請已收回', '屋主收回了一份' || v_label || '。', '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'withdrawn'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.withdraw_mandate_request(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.withdraw_mandate_request(text, text, timestamp with time zone) TO app_rw;

-- 業者代傳謄本
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內，營運者脈絡被拒。
-- 做什麼：把已經存進 FileStore 的謄本登記在申請上（取代上一份），回傳被取代的檔案 key 讓呼叫端刪檔。
-- p_transcript 必須含 object_key、sha256（64 位 16 進位）、content_type、file_name、byte_size 與 form（謄本表單欄位）。
-- object_key 必須在 org/<業者組織 ID>/registry-requests/<申請 ID>/ 底下：業者不能把申請指到別人的檔案，
-- 否則屋主同意之後，伺服器會把那個檔案當成業者代傳的謄本轉進屋主的組織。
-- 回傳一列 (outcome, replaced_object_key)：attached、not_found（不是呼叫者組織的申請，含不存在）、
-- expired（連結已失效）、not_pending（已送出或已結束）。
-- 為什麼：謄本是個資敏感文件。原檔只放在業者組織名下的路徑，屋主確認前只有產生連結的業者能讀。
CREATE FUNCTION registry.attach_mandate_request_transcript(p_id text, p_transcript jsonb, p_now timestamptz)
RETURNS TABLE (outcome text, replaced_object_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_state text;
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.attach_mandate_request_transcript');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.attach_mandate_request_transcript 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_transcript IS NULL OR jsonb_typeof(p_transcript) <> 'object'
     OR coalesce(p_transcript ->> 'sha256', '') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_transcript ->> 'content_type', '') = '' OR coalesce(p_transcript ->> 'file_name', '') = ''
     OR coalesce(p_transcript ->> 'byte_size', '') !~ '^[0-9]+$'
     OR jsonb_typeof(p_transcript -> 'form') IS DISTINCT FROM 'object'
     OR left(coalesce(p_transcript ->> 'object_key', ''), length('org/' || v_org || '/registry-requests/' || p_id || '/'))
        IS DISTINCT FROM 'org/' || v_org || '/registry-requests/' || p_id || '/' THEN
    RAISE EXCEPTION '謄本資料不完整，或檔案路徑不在這份申請的目錄下' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  v_state := registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now);
  IF v_state = 'expired' THEN
    RETURN QUERY SELECT 'expired'::text, NULL::text;
    RETURN;
  END IF;
  IF v_state <> 'pending_owner' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END IF;
  UPDATE registry.mandate_requests r SET draft_transcript = p_transcript WHERE r.id = p_id;
  RETURN QUERY SELECT 'attached'::text, v_req.draft_transcript ->> 'object_key';
END
$$;
REVOKE ALL ON FUNCTION registry.attach_mandate_request_transcript(text, jsonb, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.attach_mandate_request_transcript(text, jsonb, timestamp with time zone) TO app_rw;

-- 業者讀自己代傳的謄本
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內，營運者脈絡被拒。
-- 只回呼叫者組織自己的、待屋主確認、沒失效，而且有代傳謄本的申請。其餘回零列，逐位元相同。
-- 回什麼：FileStore 的 key、SHA-256、內容類型與檔名。呼叫端（route）在同一個交易寫稽核事件 request.file_read，
-- 提交之後才讀檔，所以每次讀取都有紀錄。屋主送出、收回或連結失效後，檔案已刪，這個函式回零列。
CREATE FUNCTION registry.mandate_request_file_for_practice(p_id text, p_now timestamptz)
RETURNS TABLE (object_key text, sha256 text, content_type text, file_name text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.mandate_request_file_for_practice 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.draft_transcript ->> 'object_key', r.draft_transcript ->> 'sha256', r.draft_transcript ->> 'content_type', r.draft_transcript ->> 'file_name'
    FROM registry.mandate_requests r
   WHERE r.id = p_id AND r.practice_org_id = v_org AND r.draft_transcript IS NOT NULL
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner';
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_request_file_for_practice(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_request_file_for_practice(text, timestamp with time zone) TO app_rw;

-- 屋主送出
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內，營運者脈絡被拒。
-- 檢查（依序，第一個不符就回傳，什麼都不寫）：
--   not_found       申請不是呼叫者組織綁定的（含不存在）。
--   expired         連結已失效，或業者的業別已不是 verified。
--   not_pending     申請不是待屋主確認（已送出、已收回等）。
--   no_units        沒有選租賃單位，或超過 100 個。
--   unit_not_found  有租賃單位不是呼叫者組織自己的（含不存在、別的組織的、已封存的）。
--   units_occupied  有租賃單位已被進行中的申請、有效的委託或有效的包租佔用。只讀呼叫者組織自己的資料，
--                   結果不透露是哪一家業者，也不透露是哪一種來源（ADR-0029 決議 9，ADR-0028 決議 1）。
-- 做什麼：寫入租賃單位，狀態改成待業者接受，submitted_at 記送出時間，清掉業者代填的資料與謄本（回傳該刪的檔案 key）。
-- 同交易對業者組織寫一則站內通知（種類 request.submitted），只寫申請種類與租賃單位數量，不帶屋主的 email 與名稱，
-- 連結是站內路徑 /requests/<申請 ID>。寫通知時暫時把 app.org_id 切成業者組織，寫完立刻切回。
-- 通知與送出在同一個交易，不會只送出沒通知，也不會只通知沒送出。
-- 回傳一列 (outcome, unit_count, released_object_key)。
-- unit_not_found 之後的閘：
--   property_not_established  選的租賃單位是自己的，但不是每一個都在 submittable_unit_ids 裡：物件還沒成立，
--                             或自己的所有權節點不是已核對。整份不送出，什麼都不寫，不通知業者。
--   單位不是自己的仍然回 unit_not_found（含別人的、不存在的、已封存的），順序不變，不能用新的閘探測別人的租賃單位。
-- 競態：節點失效（lapse_ownership_node 改節點的狀態）與送出同時發生時，送出先對自己的節點取 FOR SHARE，
--   再判定，兩者排隊。鎖的順序是申請、節點。withdraw_registration 同樣先動申請，再鎖節點，所以不會死結。
-- 新的 outcome 對呼叫者是自己的資料，不涉及別的組織。被拒的送出不寫稽核事件（TypeScript 側只在 submitted 時寫）。
-- 屋主送出時記下是哪一位
-- 狀態改成 pending_practice 時，同時寫 submitted_by_party_id（呼叫者的 party，取自 app.party_id）。
-- p_principal_notice_version 預設空值。狀態改成 pending_practice 時同時寫 principal_notice_version 與 principal_notice_at。
-- 沒傳版本時不記告知版本，所以業者讀不到委託人。route 在寫入前檢查屋主已同意目前版本，再傳版本號。
-- p_principal_notice_version 必須是 1 以上的整數，否則 22023。
CREATE FUNCTION registry.submit_mandate_request(
  p_id text, p_unit_ids text[], p_notification_id text, p_now timestamptz, p_principal_notice_version integer DEFAULT NULL)
RETURNS TABLE (outcome text, unit_count integer, released_object_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_units text[];
  v_found integer;
  v_unit  text;
  v_label text;
  v_key   text;
BEGIN
  PERFORM control.require_clock_w(p_now, 'registry.submit_mandate_request');
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.submit_mandate_request 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF p_principal_notice_version IS NOT NULL AND p_principal_notice_version < 1 THEN
    RAISE EXCEPTION '告知版本必須是 1 以上的整數' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.owner_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired'
     OR NOT EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = v_req.entity_id AND l.kind = registry.request_license_kind(v_req.kind) AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'expired'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  SELECT array_agg(DISTINCT u ORDER BY u) INTO v_units FROM unnest(p_unit_ids) AS u WHERE u IS NOT NULL;
  IF v_units IS NULL OR array_length(v_units, 1) > 100 THEN
    RETURN QUERY SELECT 'no_units'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;
  -- org.properties 的 RLS 在這裡生效：只看得到呼叫者組織自己的、沒封存的租賃單位
  SELECT count(DISTINCT p.rental_unit_id) INTO v_found
    FROM org.properties p WHERE p.rental_unit_id = ANY (v_units) AND p.archived_at IS NULL;
  IF v_found <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'unit_not_found'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 物件成立的閘。先對自己的有效節點取 FOR SHARE（節點失效與送出排隊），再判定。判定與選單、進度共用同一個函式
  PERFORM 1
     FROM org.ownership_nodes n
     JOIN registry.rental_units ru ON ru.anchor_id = n.anchor_id
    WHERE ru.id = ANY (v_units) AND n.org_id = v_org AND n.status <> 'lapsed'
    ORDER BY n.id
      FOR SHARE OF n;
  IF (SELECT count(*) FROM registry.submittable_unit_ids(v_units)) <> array_length(v_units, 1) THEN
    RETURN QUERY SELECT 'property_not_established'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  -- 同一個租賃單位的送出在這裡排隊：依租賃單位 ID 排序取鎖，避免兩份申請同時搶同一個單位，也避免死結
  FOREACH v_unit IN ARRAY v_units LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('mandate_unit:' || v_unit, 0));
  END LOOP;
  IF EXISTS (SELECT 1 FROM registry.occupied_rental_units(v_org, v_units, p_now, p_id)) THEN
    RETURN QUERY SELECT 'units_occupied'::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) SELECT p_id, u FROM unnest(v_units) AS u;
  v_key := v_req.draft_transcript ->> 'object_key';
  UPDATE registry.mandate_requests r
     SET status = 'pending_practice', submitted_at = p_now, submitted_by_party_id = v_party, draft = NULL, draft_transcript = NULL,
         principal_notice_version = p_principal_notice_version,
         principal_notice_at = CASE WHEN p_principal_notice_version IS NULL THEN NULL ELSE p_now END
   WHERE r.id = p_id;

  v_label := registry.request_kind_label(v_req.kind);
  PERFORM set_config('app.org_id', v_req.practice_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.practice_org_id, 'request.submitted',
          '收到一份' || v_label,
          '屋主送出了一份' || v_label || '，含 ' || array_length(v_units, 1) || ' 個租賃單位。',
          '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'submitted'::text, array_length(v_units, 1), v_key;
END
$$;
REVOKE ALL ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamp with time zone, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.submit_mandate_request(text, text[], text, timestamp with time zone, integer) TO app_rw;

-- ============================================================================
-- 申請的接受、未接受與結束（MIL-210 前半資料段，spec MIL-193，ADR-0029 決議 2、6，ADR-0028）。
--
-- 這一節只做申請本身的轉移與通知：
--   接受：registry.accept_mandate_request。只有業者的組織管理員（admin）能做，必須指派自己組織的、現在有效的租賃住宅管理人員。
--   未接受：registry.decline_mandate_request。只有業者的 admin 能做，不收原因，資料庫也不存原因。
--   結束：registry.end_mandate_request。已接受的申請，業者（admin）與屋主（admin、staff）都能結束，不收原因。
-- 每個轉移在同一個交易通知另一方。通知只寫申請的種類與租賃單位的數量，不帶對方的 email 與名稱。
--
-- 設計原則：
-- 1. 呼叫者的組織與角色由函式自己判斷：組織來自 app.org_id，角色來自 control.org_memberships，不相信呼叫端傳入的角色。
--    別的組織的申請與不存在的申請都回 not_found，逐位元相同。
-- 2. 接受、未接受、結束與收回都先 FOR UPDATE 同一列，後到的請求看到新狀態，回 not_pending。
-- 3. 已失效（expired）的申請不能接受、不能未接受、不能結束，回應與狀態不符（not_pending）相同。失效不寫入，也不通知。
-- 4. 接受之後，這份申請不改變任何組織之間的關係，也不讓業者讀到屋主的物件。物件的可見性不在這一節（MIL-210 第二塊）。
--    這一節不寫案件成員，不改呼叫者關係的判定函式，不改 org.properties 的政策。
-- 5. 管理人員資格的判定（業別、證書、任職三層都已驗證，期間涵蓋現在）在 TypeScript 的 credentialStatusAt，
--    route 在同一個交易內先判定，再呼叫 accept_mandate_request。這裡的函式只再檢查三件不依賴時間的事實：
--    任職屬於呼叫者自己組織的執業主體、是租賃住宅管理人員、任職與證書的狀態是 verified，以及申請對應的業別仍是 verified。
-- 6. p_now 不得晚於資料庫時間超過 5 分鐘。

-- 業者不接受
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內，角色必須是 admin（同 accept_mandate_request）。
-- 做什麼：申請必須是呼叫者組織的、待業者接受、沒失效。狀態改成未接受，closed_at 記時間，closed_by 固定是 practice。
-- 不收原因，資料庫也不存原因。同交易對屋主組織寫一則站內通知（種類 request.declined），文字只寫「未接受」與申請種類。
-- 回傳一列 (outcome)：declined、not_found、not_pending（含已失效）。
-- 為什麼：屋主只需要知道業者沒有接受。原因是業者的商業判斷，不經平台傳給屋主。
CREATE FUNCTION registry.decline_mandate_request(p_id text, p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_role  text;
  v_req   registry.mandate_requests;
  v_label text;
BEGIN
  PERFORM control.note_demo_write('registry.decline_mandate_request', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.decline_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT m.role INTO v_role
    FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
   WHERE m.org_id = v_org AND u.party_id = v_party;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION '只有組織管理員能不接受申請' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'pending_practice' THEN
    RETURN QUERY SELECT 'not_pending'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r SET status = 'declined', closed_at = p_now, closed_by = 'practice' WHERE r.id = p_id;

  v_label := registry.request_kind_label(v_req.kind);
  PERFORM set_config('app.org_id', v_req.owner_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.owner_org_id, 'request.declined', '申請未接受', '你送出的' || v_label || '未接受。', '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'declined'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.decline_mandate_request(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decline_mandate_request(text, text, timestamp with time zone) TO app_rw;

-- 結束已接受的申請
-- 誰能呼叫：app_rw，在申請當事人的組織成員脈絡內。業者那一方的角色必須是 admin，屋主那一方是 admin 或 staff（viewer 被拒）。
-- 函式依呼叫者的組織判斷是哪一方：呼叫者組織是申請的業者就是 practice，是申請綁定的屋主就是 owner。兩者都不是的申請回 not_found。
-- 做什麼：申請必須是已接受（合約全員完成之前）而且沒失效。狀態改成已結束，closed_at 記時間，closed_by 記結束的一方。
-- 不收原因，資料庫也不存原因。同交易對另一方的組織寫一則站內通知（種類 request.ended）：
-- 業者結束時屋主看到「業者已結束申請」，屋主結束時業者看到「屋主已結束申請」。文字只寫申請種類。
-- 回傳一列 (outcome, ended_by)：
--   ended       結束成功。ended_by 是 owner 或 practice。
--   not_found   申請不是呼叫者組織的（含不存在、別的組織的、第三個屋主的）。ended_by 是 NULL。
--   not_pending 申請不是已接受（待業者接受、未接受、已收回、已結束、已完成），或已失效。ended_by 是 NULL。
-- 為什麼：合約完成之前，雙方都能退出。結束之後，申請不再佔用租賃單位，屋主能再送別的申請。
CREATE FUNCTION registry.end_mandate_request(p_id text, p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text, ended_by text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_role   text;
  v_req    registry.mandate_requests;
  v_side   text;
  v_target text;
  v_label  text;
BEGIN
  PERFORM control.note_demo_write('registry.end_mandate_request', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.end_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_id AND (r.practice_org_id = v_org OR r.owner_org_id = v_org)
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  v_side := CASE WHEN v_req.practice_org_id = v_org THEN 'practice' ELSE 'owner' END;
  SELECT m.role INTO v_role
    FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
   WHERE m.org_id = v_org AND u.party_id = v_party;
  IF v_role IS NULL OR (v_side = 'practice' AND v_role <> 'admin') OR (v_side = 'owner' AND v_role NOT IN ('admin', 'staff')) THEN
    RAISE EXCEPTION '呼叫者在這個組織的角色不能結束申請' USING ERRCODE = '42501';
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'accepted' THEN
    RETURN QUERY SELECT 'not_pending'::text, NULL::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r SET status = 'ended', closed_at = p_now, closed_by = v_side WHERE r.id = p_id;

  v_label := registry.request_kind_label(v_req.kind);
  v_target := CASE v_side WHEN 'practice' THEN v_req.owner_org_id ELSE v_req.practice_org_id END;
  PERFORM set_config('app.org_id', v_target, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_target, 'request.ended',
          CASE v_side WHEN 'practice' THEN '業者已結束申請' ELSE '屋主已結束申請' END,
          CASE v_side WHEN 'practice' THEN '業者結束了一份' ELSE '屋主結束了一份' END || v_label || '。',
          '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'ended'::text, v_side;
END
$$;
REVOKE ALL ON FUNCTION registry.end_mandate_request(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.end_mandate_request(text, text, timestamp with time zone) TO app_rw;

-- 業者讀自己的申請
-- 誰能呼叫：app_rw，在組織脈絡內，營運者脈絡被拒。p_id 為 NULL 時列出呼叫者組織的申請（最新的 200 筆），
-- 有值時只回那一筆。不是呼叫者組織的申請與不存在的申請都回零列，逐位元相同。
-- 回什麼：申請 ID、種類、資料庫的狀態、建立與失效時間、送出與收回時間、接受與送出合約的時間、
-- 代填資料（連結失效後是 NULL）、謄本檔名、租賃單位數量（送出前是 NULL）。
-- 不得回傳：owner_org_id、claimed_at、draft_confirmed_at、confirmed_unit_id、屋主組織的任何資料。
-- 為什麼：「沒人打開」「有人打開」「已綁定但沒送出」三種情況，業者讀到的內容必須逐位元相同（MIL-206 驗收 13）。
-- 回傳的是資料庫的狀態，TypeScript 的 effectiveStatus 依 now 判定失效。
-- 誰能呼叫：app_rw，在組織脈絡內，營運者脈絡被拒，只回呼叫者組織自己的申請。
-- 另外三欄：manager_employment_id（業者自己指派的管理人員，業者看得到）、closed_at、closed_by（未接受與已結束的時間與一方）。
CREATE FUNCTION registry.mandate_requests_for_practice(p_id text, p_now timestamptz)
RETURNS TABLE (
  request_id text, kind text, status text, created_at timestamptz, link_expires_at timestamptz,
  submitted_at timestamptz, withdrawn_at timestamptz, accepted_at timestamptz, contract_sent_at timestamptz,
  draft jsonb, transcript_file_name text, unit_count integer,
  manager_employment_id text, closed_at timestamptz, closed_by text
)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.mandate_requests_for_practice 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.kind, r.status, r.created_at, r.link_expires_at,
         r.submitted_at, r.withdrawn_at, r.accepted_at, r.contract_sent_at,
         CASE WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'expired'
              THEN NULL ELSE r.draft END,
         CASE WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'expired'
              THEN NULL ELSE r.draft_transcript ->> 'file_name' END,
         CASE WHEN r.submitted_at IS NULL THEN NULL
              ELSE (SELECT count(*)::integer FROM registry.mandate_request_units u WHERE u.request_id = r.id) END,
         r.manager_employment_id, r.closed_at, r.closed_by
    FROM registry.mandate_requests r
   WHERE r.practice_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_requests_for_practice(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_requests_for_practice(text, timestamp with time zone) TO app_rw;

-- 屋主讀自己的申請
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內，營運者脈絡被拒。p_id 為 NULL 時列出呼叫者組織綁定的申請（最新的 200 筆）。
-- 只回 owner_org_id 等於呼叫者組織的申請：沒綁定的連結、別的屋主組織的申請、不存在的申請都回零列，逐位元相同。
-- 回什麼：申請本身、業者的名稱與統編與已驗證的業別（申請種類的對方）、業者代填的資料（待屋主確認而且沒失效時才有）、
-- 是否有業者代傳的謄本與檔名、已確認的租賃單位、已送出的租賃單位。不含業者代傳謄本的檔案 key 與表單欄位，
-- 不含業者端的任何其他資料（別的申請、建立者）。
-- 為什麼：屋主在確認畫面要看到業者是誰、申請種類與代填的內容，才能決定送不送出。
-- 屋主讀自己的申請（加回新欄位）
-- 誰能呼叫：屋主組織專用，只回 owner_org_id 等於呼叫者組織的申請。
-- 新增兩欄：closed_at、closed_by。屋主看得到已接受、未接受、已結束，以及結束的是哪一方。
-- 不回傳 manager_employment_id 與任何管理人員的資料：管理人員的姓名在合約上才揭露。
-- 未接受的申請不帶任何能推出原因的欄位：資料庫沒有存原因，這個函式也沒有回傳業者端的任何欄位。
CREATE FUNCTION registry.mandate_requests_for_owner(p_id text, p_now timestamptz)
RETURNS TABLE (
  request_id text, kind text, status text, created_at timestamptz, link_expires_at timestamptz, claimed_at timestamptz,
  submitted_at timestamptz, withdrawn_at timestamptz, accepted_at timestamptz, contract_sent_at timestamptz,
  practice_name text, tax_id text, verified_kinds text[],
  draft jsonb, has_transcript boolean, transcript_file_name text,
  draft_confirmed_at timestamptz, confirmed_unit_id text, unit_ids text[],
  closed_at timestamptz, closed_by text
)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.mandate_requests_for_owner 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.kind, r.status, r.created_at, r.link_expires_at, r.claimed_at,
         r.submitted_at, r.withdrawn_at, r.accepted_at, r.contract_sent_at,
         e.name, e.tax_id,
         coalesce((SELECT array_agg(l.kind ORDER BY l.kind) FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.state = 'verified'), ARRAY[]::text[]),
         CASE WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner'
              THEN r.draft END,
         (r.draft_transcript IS NOT NULL
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner'),
         CASE WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner'
              THEN r.draft_transcript ->> 'file_name' END,
         r.draft_confirmed_at, r.confirmed_unit_id,
         coalesce((SELECT array_agg(u.rental_unit_id ORDER BY u.rental_unit_id) FROM registry.mandate_request_units u WHERE u.request_id = r.id), ARRAY[]::text[]),
         r.closed_at, r.closed_by
    FROM registry.mandate_requests r
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE r.owner_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.mandate_requests_for_owner(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.mandate_requests_for_owner(text, timestamp with time zone) TO app_rw;

-- 業者接受
-- 誰能呼叫：app_rw，在業者組織的成員脈絡內，而且呼叫者在這個組織的角色必須是 admin（函式自己查 control.org_memberships）。
-- 營運者脈絡、沒有成員（party）的脈絡、staff 與 viewer 都被拒（42501）。
-- 做什麼：申請必須是呼叫者組織的、待業者接受、沒失效。管理人員必須是呼叫者自己執業主體的租賃住宅管理人員（委託租賃申請是經紀人），任職與證書都是 verified，
-- 申請對應的業別仍是 verified。檢查都通過時，狀態改成已接受，accepted_at 記接受時間，manager_employment_id 記管理人員。
-- 同交易對屋主組織寫一則站內通知（種類 request.accepted），只寫申請種類與租賃單位數量，不帶業者與管理人員的名稱。
-- 回傳一列 (outcome)：
--   accepted               接受成功。
--   not_found              申請不是呼叫者組織的（含不存在、別的組織的）。
--   not_pending            申請不是待業者接受（已接受、未接受、已收回、已結束等），或已失效。後者與前者逐位元相同。
--   license_not_verified   申請對應的業別已不是 verified。
--   manager_not_eligible   任職不是呼叫者自己組織的、不是租賃住宅管理人員，或任職或證書不是 verified。
-- 為什麼：只有組織管理員能代表業者承接屋主的申請。指派的管理人員必須是自己組織的人，否則業者能指派別家的管理人員。
-- 管理人員的任職期間與證書效期涵蓋現在，由 TypeScript 在同一個交易內先判定（credentialStatusAt），這裡不另寫一份。
-- 狀態改成 accepted 之後，為申請含的每個租賃單位
-- 在業者的組織建一列營運資料。
-- 建哪些：申請含的租賃單位，在這個時間點申請對它有效（物件已成立，屋主的節點還活著）。不符合的單位不建列，接受仍然成功：
--   業者讀到的與「這個單位不存在」相同。業者組織自己已有物件列指向的單位也不建（它本來就看得到）。
-- 複製什麼：地址、類型、坪數、租賃單位。名稱用地址。不複製預設租金、備註與屋主的自訂名稱。
--   來源是屋主自己組織的列：函式暫時進入屋主組織讀取，立刻回到業者組織（與寫通知相同的做法）。
-- 稽核：函式不寫。route 在同一個交易對業者的鏈寫 property.source_create（payload 只放租賃單位 ID、物件 ID 與申請 ID）。
-- 鎖：先鎖申請列（FOR UPDATE）。不取平台鏈與鍵，所以沒有鎖順序的問題。
CREATE FUNCTION registry.accept_mandate_request(p_id text, p_manager_employment_id text, p_notification_id text, p_now timestamptz)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_role  text;
  v_req   registry.mandate_requests;
  v_units integer;
  v_label text;
  v_unit  record;
  v_src   record;
  v_found boolean;
BEGIN
  PERFORM control.note_demo_write('registry.accept_mandate_request', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.accept_mandate_request 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  SELECT m.role INTO v_role
    FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
   WHERE m.org_id = v_org AND u.party_id = v_party;
  IF v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION '只有組織管理員能接受申請' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_manager_employment_id IS NULL OR p_now IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '申請 ID、管理人員、通知 ID 與時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF NOT control.clock_ok(p_now) THEN
    RAISE EXCEPTION 'p_now 必須在資料庫時間前後 5 分鐘內' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_req FROM registry.mandate_requests r WHERE r.id = p_id AND r.practice_org_id = v_org FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now)
     <> 'pending_practice' THEN
    RETURN QUERY SELECT 'not_pending'::text;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM registry.practice_licenses l
     WHERE l.entity_id = v_req.entity_id AND l.kind = registry.request_license_kind(v_req.kind) AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'license_not_verified'::text;
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM registry.practitioner_employments m
      JOIN registry.practitioners p ON p.id = m.practitioner_id
      JOIN registry.practice_entities e ON e.id = m.entity_id
     WHERE m.id = p_manager_employment_id
       AND e.org_id = v_org
       AND m.certificate_kind = CASE v_req.kind WHEN 'letting_mandate' THEN 'real_estate_broker' ELSE 'rental_housing_manager' END
       AND m.state = 'verified'
       AND p.state = 'verified') THEN
    RETURN QUERY SELECT 'manager_not_eligible'::text;
    RETURN;
  END IF;

  UPDATE registry.mandate_requests r
     SET status = 'accepted', accepted_at = p_now, manager_employment_id = p_manager_employment_id
   WHERE r.id = p_id;

  -- 為每個有效的租賃單位建業者組織的營運資料。request_valid_for_unit 看得到上面剛改的狀態
  FOR v_unit IN SELECT mu.rental_unit_id AS id FROM registry.mandate_request_units mu WHERE mu.request_id = p_id ORDER BY mu.rental_unit_id LOOP
    IF NOT registry.request_valid_for_unit(p_id, v_unit.id) THEN
      CONTINUE;
    END IF;
    -- 業者組織自己已有物件列指向這個單位（org.properties 的 RLS 只讓這裡看到業者自己的、沒有來源的列）
    IF EXISTS (SELECT 1 FROM org.properties p WHERE p.rental_unit_id = v_unit.id) THEN
      CONTINUE;
    END IF;
    PERFORM set_config('app.org_id', v_req.owner_org_id, true);
    SELECT p.address, p.type, p.size INTO v_src
      FROM org.properties p
     WHERE p.rental_unit_id = v_unit.id
     ORDER BY (p.archived_at IS NOT NULL), p.created_at, p.id
     LIMIT 1;
    v_found := FOUND;
    PERFORM set_config('app.org_id', v_org, true);
    IF NOT v_found THEN
      CONTINUE;
    END IF;
    -- 同一個組織對同一個租賃單位只有一列沒封存的營運資料（0318）。先前的申請留下的來源列由這一份取代
    PERFORM set_config('app.superseded_unit', v_unit.id, true);
    UPDATE org.properties p SET archived_at = p_now, updated_at = p_now
     WHERE p.rental_unit_id = v_unit.id AND p.source_request_id IS NOT NULL AND p.archived_at IS NULL;
    PERFORM set_config('app.superseded_unit', '', true);
    INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, type, size, source_request_id)
    VALUES (registry.new_ulid(), v_org, v_unit.id, v_src.address, v_src.address, v_src.type, v_src.size, p_id);
  END LOOP;

  SELECT count(*)::integer INTO v_units FROM registry.mandate_request_units u WHERE u.request_id = p_id;
  v_label := registry.request_kind_label(v_req.kind);
  PERFORM set_config('app.org_id', v_req.owner_org_id, true);
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_notification_id, v_req.owner_org_id, 'request.accepted', '申請已接受',
          '業者接受了你送出的' || v_label || '，含 ' || v_units || ' 個租賃單位。', '/requests/' || p_id);
  PERFORM set_config('app.org_id', v_org, true);

  RETURN QUERY SELECT 'accepted'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.accept_mandate_request(text, text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.accept_mandate_request(text, text, text, timestamp with time zone) TO app_rw;

-- ============================================================================
-- MIL-224：申請連結，物件成立後才能送出申請（資料段，spec MIL-220，ADR-0028、ADR-0029）。
-- 使用者 2026-11-12 的定案：上一個步驟沒有完成就不往下。物件成立之前，屋主不得送出委託管理申請與住宅包租申請。
--
--
-- 個資揭露：這一節的函式都只回呼叫者組織自己的資料。沒有任何路徑讓業者組織讀到屋主的進度。

-- 屋主的選單
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織自己、沒封存的租賃單位，每個一列 (rental_unit_id, state)。state 有四種：
--   submittable    能送出（submittable_unit_ids 回傳的那些）。
--   in_review      平台核對中。待驗證、被個案擋住、已核對但物件還沒成立，三者一律是這個值，屋主分不出自己被個案擋住。
--   not_passed     核對沒通過。
--   no_transcript  還沒交謄本（沒有有效的節點）。
--   節點已失效（所有權已變更）而且沒有新的有效節點的租賃單位不列出。
-- 為什麼：連結頁的選單只能列出能送出的租賃單位，還在核對的列出來但標明不能選，畫面段才能說明原因。
--   取代連結頁打 GET /api/properties 的做法。只讀呼叫者組織自己的資料。
CREATE FUNCTION registry.owner_unit_options()
RETURNS TABLE (rental_unit_id text, state text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.owner_unit_options 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH mine AS (
    SELECT DISTINCT p.rental_unit_id AS unit_id, ru.anchor_id
      FROM org.properties p JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
     WHERE p.archived_at IS NULL
  ), ok AS (
    SELECT s AS unit_id FROM registry.submittable_unit_ids(NULL) AS s
  )
  SELECT m.unit_id,
         CASE
           WHEN m.unit_id IN (SELECT o.unit_id FROM ok o) THEN 'submittable'
           WHEN n.status = 'failed' THEN 'not_passed'
           WHEN n.id IS NULL THEN 'no_transcript'
           ELSE 'in_review'
         END
    FROM mine m
    LEFT JOIN org.ownership_nodes n ON n.anchor_id = m.anchor_id AND n.org_id = v_org AND n.status <> 'lapsed'
   WHERE n.id IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM org.ownership_nodes x WHERE x.anchor_id = m.anchor_id AND x.org_id = v_org)
   ORDER BY m.unit_id;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_unit_options() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_unit_options() TO app_rw;

-- 屋主這份申請走到哪一步
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織綁定的申請，每份一列 (request_id, step)。p_id 是 NULL 時回全部（最新 200 份），否則只回那一份。
--   step 有六種，另有一種 NULL：
--     not_confirmed                  還沒確認：待屋主確認，還沒確認代填資料（也包含沒有代填資料的申請，那種屋主從選單選已有的物件）。
--     confirmed_awaiting_transcript  已確認待交謄本：確認的租賃單位還沒有有效的所有權節點。
--     under_review                   平台核對中：節點待驗證，或已核對但物件還沒成立（含被個案擋住，屋主分不出）。
--     not_passed                     未通過：節點核對沒通過。
--     ready_to_submit                已成立能送出：確認的租賃單位在 submittable_unit_ids 裡。
--     submitted                      已送出：申請已不是待屋主確認（含已接受、已收回、已結束等，由申請本身的狀態說明）。
--     NULL                           連結已過期的待屋主確認：沒有進度可說。
-- 為什麼：獨立函式，不改 mandate_requests_for_owner 與 mandate_requests_for_practice 的形狀。業者端沒有任何路徑讀到進度，
--   所以屋主打開連結、確認、交謄本、物件成立，業者讀到的內容逐位元相同。只讀呼叫者組織自己的資料。
CREATE FUNCTION registry.owner_request_progress(p_id text, p_now timestamptz)
RETURNS TABLE (request_id text, step text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.owner_request_progress 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id,
         CASE
           WHEN r.status <> 'pending_owner' THEN 'submitted'
           WHEN registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'expired' THEN NULL
           WHEN r.confirmed_unit_id IS NULL THEN 'not_confirmed'
           WHEN EXISTS (SELECT 1 FROM registry.submittable_unit_ids(ARRAY[r.confirmed_unit_id])) THEN 'ready_to_submit'
           WHEN s.node_status IS NULL THEN 'confirmed_awaiting_transcript'
           WHEN s.node_status = 'failed' THEN 'not_passed'
           ELSE 'under_review'
         END
    FROM registry.mandate_requests r
    LEFT JOIN LATERAL (
      SELECT n.status AS node_status
        FROM registry.rental_units ru
        JOIN org.ownership_nodes n ON n.anchor_id = ru.anchor_id AND n.org_id = v_org AND n.status <> 'lapsed'
       WHERE ru.id = r.confirmed_unit_id
       LIMIT 1
    ) s ON true
   WHERE r.owner_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_request_progress(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_request_progress(text, timestamp with time zone) TO app_rw;

-- 物件成立時，屋主有沒有一份還沒送出的申請
-- 誰能呼叫：app_rw，在組織脈絡內。成立的兩個點（營運者判定通過、營運者決定後來的成立或並存）在屋主組織的 operator 脈絡內呼叫，
--   所以營運者脈絡能呼叫。函式只看脈絡組織（app.org_id）自己的申請與自己的節點，不接受別的組織的參數。
-- 回什麼：節點 p_node_id（脈絡組織自己的所有權節點）對應的物件上，這個組織還沒送出而且連結還有效的申請，新的在前，每份一列
--   (request_id, kind, practice_name, link_expires_at)。條件：申請綁定的是脈絡組織、狀態是待屋主確認、以 p_now 判定連結沒失效、
--   業者對應的業別仍是 verified（與送出的檢查相同）、屋主確認的租賃單位在這個節點的物件上。沒有時回零列。
--   別的組織的節點 ID 與不存在的節點 ID 都回零列。
-- 為什麼：成立通知要提示「你還有一份申請沒送出」，申請在 registry，app_rw 沒有權限。業者名稱是屋主在申請頁本來就看得到的資料。
--   不回屋主以外的資料，不回 email、代填資料與任何別的組織的資料。
CREATE FUNCTION registry.pending_request_for_node(p_node_id text, p_now timestamptz)
RETURNS TABLE (request_id text, kind text, practice_name text, link_expires_at timestamptz)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  PERFORM control.require_clock(p_now);
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.pending_request_for_node 必須由組織脈絡呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL THEN
    RAISE EXCEPTION '時間必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, r.kind, e.name, r.link_expires_at
    FROM org.ownership_nodes n
    JOIN registry.rental_units ru ON ru.anchor_id = n.anchor_id
    JOIN registry.mandate_requests r ON r.confirmed_unit_id = ru.id
    JOIN registry.practice_entities e ON e.id = r.entity_id
   WHERE n.id = p_node_id AND n.org_id = v_org
     AND r.owner_org_id = v_org AND r.status = 'pending_owner'
     AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, p_now) = 'pending_owner'
     AND EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = r.entity_id AND l.kind = registry.request_license_kind(r.kind) AND l.state = 'verified')
   ORDER BY r.id DESC;
END
$$;
REVOKE ALL ON FUNCTION registry.pending_request_for_node(text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.pending_request_for_node(text, timestamp with time zone) TO app_rw;

-- 屋主讀自己申請的「申請送出者資料告知」狀態（MIL-210 畫面段的小資料補丁）。
--
-- 為什麼：屋主的申請詳情要判斷「這份申請有沒有記下告知版本」與「呼叫者是不是送出者」。
-- mandate_requests_for_owner 不回這兩項，route GET principal-notice 的 agreed 只看呼叫者本人的同意紀錄。
-- 另一位成員看同一份已送出的申請時 agreed 是 false，畫面會誤顯示補同意，按下去得到 403 not_submitter。
-- 做法：新增獨立函式，不改 mandate_requests_for_owner 的形狀。
-- 業者端沒有任何路徑讀到這個函式，屋主有沒有同意告知，業者讀到的申請逐位元相同。
--
-- 誰能呼叫：app_rw，在屋主組織的成員脈絡內。營運者脈絡與其他組織類型被拒（42501）。
-- 回什麼：呼叫者組織綁定的申請，每份一列 (request_id, recorded, is_submitter)。p_id 是 NULL 時回全部（最新 200 份），否則只回那一份。
--   recorded       申請上有告知版本（principal_notice_version 不是空值）。還沒送出的申請一定是 false。
--   is_submitter   申請還沒送出，或呼叫者沒有 party 脈絡時是 NULL。已送出時：申請記錄的送出者是呼叫者本人，
--                  或申請沒有記錄送出者（舊的申請）時是 true，其餘是 false。
--                  舊的申請是 true，因為 record_request_principal_notice 會讓補同意的人成為送出者。
-- 不回：送出者是誰、屋主組織的其他成員、業者的任何資料。別人的申請與不存在的申請都回零列，逐位元相同。
CREATE FUNCTION registry.owner_request_principal_notice(p_id text)
RETURNS TABLE (request_id text, recorded boolean, is_submitter boolean)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND NOT o.is_platform) THEN
    RAISE EXCEPTION 'registry.owner_request_principal_notice 必須由屋主組織的成員呼叫' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id,
         r.principal_notice_version IS NOT NULL,
         CASE
           WHEN r.submitted_at IS NULL OR v_party IS NULL THEN NULL
           ELSE r.submitted_by_party_id IS NULL OR r.submitted_by_party_id = v_party
         END
    FROM registry.mandate_requests r
   WHERE r.owner_org_id = v_org
     AND (p_id IS NULL OR r.id = p_id)
   ORDER BY r.id DESC
   LIMIT 200;
END
$$;
REVOKE ALL ON FUNCTION registry.owner_request_principal_notice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_request_principal_notice(text) TO app_rw;

-- 一般申請的連結重新產生（GitHub #253）。
-- 安全相關：新增一個定義者函式，替換申請連結的雜湊。
--
-- 問題：業者產生委託管理申請或住宅包租申請的連結後，連結的明碼只在產生的當下回應出現（資料庫只存雜湊）。
--   業者沒有複製或弄丟時，沒有重發的入口。代辦申請已有重發。
-- 做法：照 reissue_proxy_link，對一般申請（proxy_owner 為空）做同樣的事。
--   - 換新碼的雜湊，連結失效時間重算成 p_now 起 7 天。舊碼立刻查無此列，連結頁、綁定函式對它回零列，
--     與查無此碼逐位元相同。
--   - 只有待屋主確認、沒失效的申請能重發。屋主已送出、已收回、已被接受、已結束的申請回 not_open。
--   - 「已被屋主使用」只看申請有沒有送出，不看屋主有沒有綁定。原因：業者讀到的內容不得因屋主有沒有
--     打開或綁定連結而不同（MIL-206 驗收 13）。綁定了就回 not_open，業者就能從重發的結果探出屋主開過連結。
--     綁定的屋主組織（owner_org_id）保留不動。新連結只有已綁定的屋主組織能用，其他組織打開新連結與無效連結相同。
--   - 對應的業別已不是 verified 時回 not_open。理由同 create_mandate_request：連結頁對這種申請回零列，發出去也打不開。
--   - 代辦申請（proxy_owner 不為空）在這裡視為不存在。它們有自己的重發入口。
-- 稽核事件 request.link_reissue 由呼叫端在同一個交易寫入，payload 是空的，不放碼。
--
-- registry.reissue_mandate_request_link：業者重新產生一般申請的連結
-- 誰能呼叫：app_rw，業者組織（kind = practice）的 admin 或 staff 成員脈絡。營運者脈絡被拒。
-- 輸入：p_code_hash 是新碼的 SHA-256，由呼叫端產生，函式不接觸明碼。p_now 與資料庫時間相差不得超過 5 分鐘。
-- 回一列 (outcome, link_expires_at)：
--   reissued   換碼成功。
--   not_found  不是呼叫者組織的申請、不存在、或是代辦申請。三種情況逐位元相同。
--   not_open   申請已送出、已收回、已結束、已失效，或對應的業別已不是 verified。
CREATE FUNCTION registry.reissue_mandate_request_link(p_request_id text, p_code_hash text, p_now timestamptz)
RETURNS TABLE (outcome text, link_expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_req   registry.mandate_requests;
  v_until timestamptz;
BEGIN
  PERFORM control.note_demo_write('registry.reissue_mandate_request_link', p_now);
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE m.org_id = v_org AND u.party_id = v_party AND m.role IN ('admin', 'staff') AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION 'registry.reissue_mandate_request_link 必須由業者組織的 admin 或 staff 呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_now IS NULL OR NOT control.clock_ok(p_now)
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION '時間或碼的雜湊格式不符' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM registry.mandate_requests r
   WHERE r.id = p_request_id AND r.practice_org_id = v_org AND r.proxy_owner IS NULL FOR UPDATE OF r;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_req.status <> 'pending_owner'
     OR registry.mandate_request_status_at(v_req.status, v_req.link_expires_at, v_req.submitted_at, v_req.accepted_at, v_req.contract_sent_at, p_now) = 'expired'
     OR NOT EXISTS (
       SELECT 1 FROM registry.practice_licenses l
        WHERE l.entity_id = v_req.entity_id AND l.kind = registry.request_license_kind(v_req.kind) AND l.state = 'verified') THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz;
    RETURN;
  END IF;
  v_until := p_now + interval '168 hours';
  -- 只換碼與期限。owner_org_id、claimed_at、代填資料與謄本都不動
  UPDATE registry.mandate_requests r SET code_hash = p_code_hash, link_expires_at = v_until WHERE r.id = v_req.id;
  RETURN QUERY SELECT 'reissued'::text, v_until;
END
$$;
REVOKE ALL ON FUNCTION registry.reissue_mandate_request_link(text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.reissue_mandate_request_link(text, text, timestamp with time zone) TO app_rw;
