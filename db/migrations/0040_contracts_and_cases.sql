-- 合約與案件
--
-- - 合約、合約歷程、委託標的清單、簽署中失效紀錄（org）。
-- - 案件、案件成員、案件事件、系統外結算、轉租通知屋主的留存（org）。
-- - 站內通知與寄出的信件（org）。
--
-- 共同寫法（例外寫在各物件的說明）：org 的表有 org_id、複合唯一鍵 (org_id, id)、含 org_id 的複合外鍵、ENABLE 與 FORCE RLS。

-- ============================================================================
-- 合約與合約歷程（MIL-83，ADR-0012、ADR-0006、ADR-0007）。

-- org.contracts：合約
-- org.contracts 加 case_id
-- 合約屬於哪一個案件。
-- 案件目前的合約是 org.case_documents 的一個文件項目：先建案件、再建合約、最後寫文件項目，三個語句在同一交易。
-- 合約類型對應五份法定契約（MIL-199、ADR-0030 決議 6、ADR-0106 決議 1）。
--
-- 合約類型有五種：
--   lease          住宅租賃契約
--   management     委託管理租賃住宅契約書
--   master_lease   住宅包租契約（屋主租給包租業者那一份），與案件種類 master_lease 同名同義
--   sublease       住宅轉租契約（包租業者租給承租人那一份），與案件種類 sublease 同名同義
--   letting_mandate 房屋委託租賃契約書（屋主委託經紀業者招租）
--
-- 欄位預設值仍是 lease。新的類型只由建立合約的程式寫入（contractTypeForCaseKind）。
-- 三個欄位
--   review_delivered_on          業者聲明的交付日（台北日期）。契約可能已經在平台外交付，平台記錄業者聲明的日期。
--   review_delivered_at          伺服端記下填寫的時間。使用者傳的值一律丟掉（觸發器寫）。
--   review_delivered_by_party_id 填寫的人（觸發器取自 app.party_id）。
-- 三個欄位一起有值或一起沒有值。
-- 草稿的簽署方式（#785）：建約精靈在第 1 步選線上或紙本，草稿存起來，中斷後續作時沿用。
--
-- 為什麼不放在 fields：fields 有改動時，觸發器 contracts_review_delivery_guard 會清空交付日。
-- 簽署方式不是契約內容，換方式不該讓業者重記交付日，所以另開一個欄位。
-- 只是草稿的偏好：送簽時用哪一種仍以送簽請求的 method 為準（MIL-250），這個欄位不參與送簽的判斷。
CREATE TABLE org.contracts (
  id                           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                       text NOT NULL REFERENCES control.orgs (id),
  -- 物件的 ULID。可為空：複合外鍵在任一欄為空時不檢查（MATCH SIMPLE）。route 建約時一定帶值
  property_id                  text,
  -- 合約類型（ADR-0021 決議 2）：決定簽章分流的文件類型
  contract_type                text NOT NULL DEFAULT 'lease' CHECK (contract_type IN ('lease', 'management', 'master_lease', 'sublease', 'letting_mandate')),
  status                       text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord',
                                       'completed', 'declined', 'voided')),
  -- 欄位快照。含分流條件 fields.routing（MIL-67）、範本綁定與條款快照、設備附件
  fields                       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(fields) = 'object'),
  signature_fields             jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(signature_fields) = 'array'),
  declined_reason              text,
  -- 衍生自哪份合約（ADR-0006）：只有「撤回後複製為新草稿」記錄，拒簽後的複製為空
  derived_from                 text,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz,
  case_id                      text,
  review_delivered_on          date,
  review_delivered_at          timestamptz,
  review_delivered_by_party_id text REFERENCES control.parties (id),
  signing_method               text NOT NULL DEFAULT 'online'
    CONSTRAINT contracts_signing_method_valid CHECK (signing_method IN ('online', 'paper')),
  UNIQUE (org_id, id),
  -- 複合外鍵（ADR-0012 陷阱 5）：外鍵檢查不受 RLS 限制，只有帶 org_id 才擋得住跨組織引用。
  -- 預設的 NO ACTION 讓「有合約的物件不能刪」成立（ADR-0025 決議 14）
  FOREIGN KEY (org_id, property_id) REFERENCES org.properties (org_id, id),
  FOREIGN KEY (org_id, derived_from) REFERENCES org.contracts (org_id, id),
  CHECK (derived_from IS NULL OR derived_from <> id),
  CONSTRAINT contracts_review_delivery_complete
    CHECK ((review_delivered_on IS NULL) = (review_delivered_at IS NULL)
       AND (review_delivered_on IS NOT NULL OR review_delivered_by_party_id IS NULL))
);
ALTER TABLE org.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.contracts FORCE ROW LEVEL SECURITY;

CREATE INDEX contracts_org_created ON org.contracts (org_id, id DESC);

-- 合約的建立時間是請求當下的時間，網站不得寫過去或未來的時間（#909，ADR-0115）。
-- UPDATE OF created_at：app_rw 對這張表有 UPDATE，不擋的話建立後可以改成任意時間。更新時只在值有變時檢查
CREATE TRIGGER contracts_time_guard BEFORE INSERT OR UPDATE OF created_at ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at');

CREATE INDEX contracts_property ON org.contracts (org_id, property_id);

CREATE INDEX contracts_derived_from ON org.contracts (org_id, derived_from) WHERE derived_from IS NOT NULL;

CREATE POLICY org_isolation ON org.contracts
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- org.contract_events：合約歷程
-- append-only（ADR-0007）：app_rw 只有 SELECT 與 INSERT。草稿刪除時歷程隨合約走，
-- 由外鍵的 ON DELETE CASCADE 刪除（外鍵動作以表擁有者的權限執行，不需要 app_rw 有 DELETE）。
-- 合約歷程的新事件類型
-- MIL-75 加 credential_lapsed 與 auto_void_failed，MIL-76 加 signers_merged。
CREATE TABLE org.contract_events (
  id          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id      text NOT NULL REFERENCES control.orgs (id),
  contract_id text NOT NULL,
  type        text NOT NULL CHECK (type IN ('created', 'sent', 'tenant_signed', 'signer_signed', 'declined', 'completed', 'voided', 'copied',
                  'credential_lapsed', 'auto_void_failed', 'signers_merged')),
  actor       text NOT NULL CHECK (actor IN ('landlord', 'tenant', 'system', 'party_a', 'party_b', 'practitioner')),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id) ON DELETE CASCADE
);
-- 歷程的時間規則（#856，ADR-0115）：
--   建立、送簽、複製、簽署人合併、失效與自動撤回失敗：請求當下的時間，網站不得寫過去或未來的時間（5 分鐘內）。
--   簽署、完成、拒簽、撤回：簽署服務商的事件時間（webhook 有驗簽），重送時可能比現在早很多。
--     界線是不得早於該合約簽署任務的建立時間，不得晚於資料庫時間 300 秒。合約沒有簽署任務（沒有任務編號的舊合約手動撤回）時，退回 5 分鐘規則。
CREATE FUNCTION org.guard_contract_event_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_since timestamptz;
BEGIN
  IF NEW.type IN ('tenant_signed', 'signer_signed', 'declined', 'completed', 'voided') THEN
    v_since := org.sign_task_floor(NEW.org_id,
      (SELECT t.id FROM org.sign_tasks t WHERE t.org_id = NEW.org_id AND t.subject_type = 'contract' AND t.subject_id = NEW.contract_id));
    PERFORM control.require_provider_time(NEW.created_at, v_since, 'org.contract_events');
  ELSE
    PERFORM control.require_clock_w(NEW.created_at, 'org.contract_events');
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_contract_event_time() FROM PUBLIC;

CREATE TRIGGER contract_events_time_guard BEFORE INSERT ON org.contract_events
  FOR EACH ROW EXECUTE FUNCTION org.guard_contract_event_time();

ALTER TABLE org.contract_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.contract_events FORCE ROW LEVEL SECURITY;

CREATE INDEX contract_events_by_contract ON org.contract_events (org_id, contract_id, id);

REVOKE UPDATE, DELETE, TRUNCATE ON org.contract_events FROM app_rw;

CREATE POLICY org_isolation ON org.contract_events
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 案件、案件成員、案件事件（MIL-115，ADR-0016、ADR-0023、ADR-0012 決議 7）。
--
-- 案件有五個種類（case_kind，ADR-0030 決議 1 到 5，ADR-0106 決議 1）：
--   lease          租賃案件。只有它有業務類型（business_type）：自管 self_managed 或代管 managed
--   management     委託管理案件
--   master_lease   包租案件：屋主租給包租業者那一份（住宅包租契約）
--   sublease       轉租案件：包租業者轉租給承租人那一份（住宅轉租契約）
--   letting_mandate 委託租賃案件：屋主委託經紀業者招租（房屋委託租賃契約書）
-- 案件之間的前提關係在 org.case_links，標的在 org.case_targets，文件項目在 org.case_documents（0310）。
-- 呼叫端必須明寫案件種類，資料庫不補值：包租案件需要承租人的事實，猜不出來。
--
-- predecessor_case_id、handover_id 是跨組織引用（ADR-0024）。單欄外鍵會穿透 RLS（ADR-0012 陷阱 5），所以不加外鍵，只存文字。
-- 案件 ID、合約 ID、成員 ID 一律是 ULID 文字，金額是整數元。

-- org.cases：案件
-- state 存 text，不用 PostgreSQL enum（ADR-0016 決議 17）。每個案件種類允許的狀態與 src/lib/cases/transitions.ts 的
-- LEASE_CASE_STATES、MANAGEMENT_CASE_STATES 一致，case-schema.test.ts 逐一驗證。
-- 租期與租金欄位讓 owner 關係只讀 cases 就看得到租期（ADR-0016 決議 15）。後繼案件沒有合約列，由呼叫端寫入（ADR-0024 決議 4）。
-- 只有租賃案件有業務類型（ADR-0030 決議 3，MIL-203）。
-- social_housing 是社宅代管案件旗標（ADR-0050 決議 10）。建案件時標記，事後修改走 changeSocialHousing()（寫修改紀錄、稽核與通知）。
-- 預設收款帳戶只用來預填入帳表單，不影響配對與分錄。
-- source_request_id 是案件來自哪一份申請，寫入由觸發器 cases_source_guard 檢查，建立後不得修改（MIL-239）。
-- term_start、term_end 是租期或委託期間，最後一天含。original_term_end 是提前終止前原訂的迄日。
-- rental_unit_id 是案件的第一個標的，建立後由觸發器抄進 org.case_targets。涵蓋哪些租賃單位一律看 org.case_targets。
CREATE TABLE org.cases (
  id                          text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                      text NOT NULL REFERENCES control.orgs (id),
  -- 案件種類（ADR-0030、ADR-0106）。五個值見上面的對照
  case_kind                   text NOT NULL CHECK (case_kind IN ('lease', 'management', 'master_lease', 'sublease', 'letting_mandate')),
  state                       text NOT NULL,
  -- 樂觀鎖。dispatch() 以讀到的版本更新，版本不符時整個交易回滾（ADR-0016 決議 1、11）
  state_version               integer NOT NULL DEFAULT 0 CHECK (state_version >= 0),
  -- 業務類型：自管、代管。只有租賃案件有（ADR-0030 決議 3）
  business_type               text CHECK (business_type IN ('self_managed', 'managed')),
  -- 物件名稱與地址的快照。成員不屬於主辦組織時讀不到物件表，案件清單靠它顯示
  title                       text NOT NULL DEFAULT '',
  -- org 到 registry 的外鍵：app_rw 沒有 registry 權限也能寫入有效 ID（ADR-0013 決議 11）。
  -- 案件的第一個標的。全部標的在 org.case_targets
  rental_unit_id              text REFERENCES registry.rental_units (id),
  property_id                 text,
  predecessor_case_id         text,
  handover_id                 text,
  term_start                  date,
  term_end                    date,
  original_term_end           date,
  monthly_rent                integer CHECK (monthly_rent IS NULL OR monthly_rent >= 0),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz,
  social_housing              boolean NOT NULL DEFAULT false,
  default_rent_account_id     text,
  default_deposit_account_id  text,
  source_request_id           text,
  -- 從哪一筆刊登的詢問擬約（ADR-0108 決議 3）
  source_inquiry_id           text,
  -- 承辦人：主辦組織的成員（control.org_memberships）。離開組織時由應用程式改派，所以不加外鍵
  assignee_member_id          text,
  UNIQUE (org_id, id),
  -- 物件被刪除時（草稿合約刪除、案件放棄之後），案件保留，property_id 清成 NULL；title 與 rental_unit_id 是快照
  FOREIGN KEY (org_id, property_id) REFERENCES org.properties (org_id, id) ON DELETE SET NULL (property_id),
  CONSTRAINT cases_state_by_case_kind CHECK (
    (case_kind IN ('lease', 'master_lease', 'sublease')
      AND state IN ('draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted'))
    OR (case_kind IN ('management', 'letting_mandate') AND state IN ('draft', 'signing', 'active', 'terminated', 'expired', 'aborted'))
  ),
  CONSTRAINT cases_term_order CHECK (term_start IS NULL OR term_end IS NULL OR term_start <= term_end),
  CONSTRAINT cases_business_type_only_lease
    CHECK ((case_kind = 'lease') = (business_type IS NOT NULL))
);
-- RLS 與讀取政策。每張案件範圍表必須列出可讀的關係（ADR-0016 決議 15）。清單在 src/lib/pg/rls-cases.ts 的 CASE_SCOPED_READS，
-- 政策與它一致，case-rls.test.ts 逐表、逐關係驗證。
--   cases           8 種關係全部
--   case_members    lessor、mandator、mandatary 讀整個案件的成員；其他關係只讀自己的列（self_read，ADR-0012 決議 7）
--   case_events     lessor、mandator、mandatary
--   contracts       lessor、lessee、co_lessee、practitioner、broker、mandator、mandatary（owner 讀不到，P0-09 AC5）
--   sign_tasks      lessor、mandator、mandatary（簽署任務，MIL-94 的總覽需求）
--   signers         同 sign_tasks
-- 成員政策只開 SELECT。寫入一律經 org_isolation，成員跨組織的寫入走 withCaseMemberTx（ADR-0016 決議 16）。
ALTER TABLE org.cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.cases FORCE ROW LEVEL SECURITY;

ALTER TABLE org.contracts ADD CONSTRAINT contracts_org_id_case_id_fkey
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id);

CREATE INDEX cases_org_created ON org.cases (org_id, id DESC);

-- 案件的建立時間與更新時間是寫入當下的時間，網站不得寫過去或未來的時間（#909，ADR-0115）。
-- 簽署事件由服務商重送時，事件時間可能比現在早很多，案件事件另有界線（org.case_events 的 occurred_at）；
-- 案件的 updated_at 是這一列被改的時間，不是事件時間，所以一律 5 分鐘規則（dispatch 的 recordedAt）。
CREATE TRIGGER cases_time_guard BEFORE INSERT OR UPDATE OF created_at, updated_at ON org.cases
  FOR EACH ROW EXECUTE FUNCTION control.guard_row_cols('created_at', 'updated_at');

CREATE INDEX cases_property ON org.cases (org_id, property_id) WHERE property_id IS NOT NULL;

CREATE INDEX cases_rental_unit ON org.cases (org_id, rental_unit_id) WHERE rental_unit_id IS NOT NULL;

CREATE INDEX contracts_case ON org.contracts (org_id, case_id) WHERE case_id IS NOT NULL;

-- org.case_members：案件成員
-- valid_period 是成員關係有效的區間。結案不結束它（ADR-0016 決議 15，唯讀由 authorize() 依案件狀態判斷）；
-- 委託終止或移交生效時由系統關閉受託人的列（MIL-119）。
-- org.case_members 的席位欄
-- 簽章人員（執業人員席位與當事人簽署人）存成案件成員。
--   slot             席位的 rule_id（簽章分流規則列），一個席位同時只有一列有效。
--   entity_id        執業主體，registry.practice_entities.id。registry 是全域表，不能建外鍵。
--   employment_id    任職 ID，registry.practitioner_employments.id。執業人員席位的候選 ID 就是它。
--   party_signer_id  當事人簽署人，control.org_memberships.id。執業主體不是當事人（經紀人席位）時為空。
-- party_id 是執業人員自己的 party，relation 是 practitioner 或 broker。四個席位欄要嘛都沒有（一般成員），要嘛有前三個。
CREATE TABLE org.case_members (
  id              text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id          text NOT NULL REFERENCES control.orgs (id),
  case_id         text NOT NULL,
  -- parties 是全域表，承租人跨組織。成員用 party，不用帳號：承租人登入前就可以是成員
  party_id        text NOT NULL REFERENCES control.parties (id),
  relation        text NOT NULL CHECK (relation IN ('lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'owner', 'practitioner', 'broker')),
  valid_period    tstzrange NOT NULL DEFAULT tstzrange(now(), NULL, '[)'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  slot            text,
  entity_id       text,
  employment_id   text,
  party_signer_id text,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK (NOT isempty(valid_period) AND NOT lower_inf(valid_period)),
  CONSTRAINT case_members_seat_columns CHECK (
  (slot IS NULL AND entity_id IS NULL AND employment_id IS NULL AND party_signer_id IS NULL)
  OR (slot IS NOT NULL AND entity_id IS NOT NULL AND employment_id IS NOT NULL AND relation IN ('practitioner', 'broker'))
)
);
ALTER TABLE org.case_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_members FORCE ROW LEVEL SECURITY;

-- 唯一鍵含 org_id（系統目錄檢查要求）。一個案件的一個席位，同時只有一列有效
CREATE UNIQUE INDEX case_members_active_slot ON org.case_members (org_id, case_id, slot)
  WHERE slot IS NOT NULL AND upper_inf(valid_period);

-- 同一人在同一案件的同一關係，同時間只有一列有效。關閉後可以再加入
CREATE UNIQUE INDEX case_members_active_unique ON org.case_members (org_id, case_id, party_id, relation)
  WHERE upper_inf(valid_period);

CREATE INDEX case_members_case_party ON org.case_members (case_id, party_id);

CREATE INDEX case_members_party ON org.case_members (party_id);

-- org.case_events：案件事件
-- 只記案件的轉移與案件層動作，不抄合約歷程（ADR-0016 決議 2）。append-only，資料庫層用 trigger 擋下。
-- member_replaced 是承租人 email 更新（P0-21 AC5）。類型清單與 src/lib/cases/transitions.ts 的 CASE_EVENT_TYPES 一致，case-rls.test.ts 逐一驗證。
CREATE TABLE org.case_events (
  id             text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id         text NOT NULL REFERENCES control.orgs (id),
  case_id        text NOT NULL,
  type           text NOT NULL CHECK (type IN (
    'created', 'succeeded', 'migrated', 'input_rejected',
    'contract_sent', 'contract_completed', 'contract_declined', 'contract_voided',
    'aborted', 'move_out_started', 'move_out_cancelled', 'move_out_inspection_completed',
    'advanced_after_notice', 'closed', 'paper_contract_registered', 'terminated', 'expired',
    'handed_over', 'member_added', 'contract_attached', 'member_replaced',
    'document_sent', 'document_completed', 'document_declined', 'document_voided', 'document_attached',
    'lessor_notified', 'assignee_changed')),
  from_state     text,
  to_state       text,
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  -- 行為者。NULL 是系統（遷移、worker、簽署事件）。payload 不放個資，只放 ID
  actor_party_id text REFERENCES control.parties (id),
  occurred_at    timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id)
);
ALTER TABLE org.case_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_events FORCE ROW LEVEL SECURITY;

CREATE INDEX case_events_by_case ON org.case_events (org_id, case_id, id);

CREATE FUNCTION org.case_events_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '案件事件寫入後不得修改或刪除';
END;
$$;
REVOKE ALL ON FUNCTION org.case_events_guard() FROM PUBLIC;

-- 案件事件的發生時間（#909，ADR-0115）：
--   簽署服務商回報的結果（合約或文件完成、拒簽、撤回，以及案件拒絕這些輸入時寫的 input_rejected）：事件時間來自服務商，
--     重送時可能比現在早很多（webhook 有驗簽）。界線是不得早於該簽署任務的建立時間，不得晚於資料庫時間 300 秒（control.require_provider_time）。
--     簽署任務從 payload 的 contractId 或 documentId 找，而且合約或文件必須屬於這個案件；下界取 org.sign_task_floor（任務、合約或文件、案件三者最晚）。
--     沒有簽署任務的文件（紙本附件二）屬於這個案件時，下界取文件與案件建立時間中較晚的。其他找不到的情況退回 5 分鐘規則。
--   其他事件（建立、送簽、放棄、退租、結案、成員等）：寫入當下的時間，5 分鐘規則。
-- 種子的身分不受界線限制，但記在稽核鏈。
CREATE FUNCTION org.guard_case_event_time() RETURNS trigger
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_since timestamptz;
  v_input text := CASE WHEN NEW.type = 'input_rejected' THEN NEW.payload ->> 'inputType' ELSE NEW.type END;
BEGIN
  IF v_input IN ('contract_completed', 'contract_declined', 'contract_voided', 'document_completed', 'document_declined', 'document_voided') THEN
    -- 簽署任務必須屬於這個案件：合約或文件的 case_id 等於這一筆事件的案件。否則網站能指向同組織最早的簽署任務，把事件時間寫回那個時間
    SELECT org.sign_task_floor(NEW.org_id, t.id) INTO v_since FROM org.sign_tasks t
     WHERE t.org_id = NEW.org_id
       AND ((t.subject_type = 'contract' AND NEW.payload ->> 'contractId' = t.subject_id
             AND EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = t.org_id AND c.id = t.subject_id AND c.case_id = NEW.case_id))
         OR (t.subject_type <> 'contract' AND NEW.payload ->> 'documentId' = t.subject_id
             AND EXISTS (SELECT 1 FROM org.documents d WHERE d.org_id = t.org_id AND d.id = t.subject_id AND d.case_id = NEW.case_id)));
    -- 紙本的附件二沒有自己的簽署任務（跟著契約書走）：文件屬於這個案件時，下界取文件與案件建立時間中較晚的，
    -- 與 org.guard_document_time 的 completed_at 相同。否則業者延遲補送的結果事件會被 5 分鐘規則擋下，整筆交易回滾
    IF v_since IS NULL AND v_input IN ('document_completed', 'document_declined', 'document_voided') THEN
      SELECT greatest(d.created_at, k.created_at) INTO v_since
        FROM org.documents d JOIN org.cases k ON k.org_id = d.org_id AND k.id = d.case_id
       WHERE d.org_id = NEW.org_id AND d.id = NEW.payload ->> 'documentId' AND d.case_id = NEW.case_id;
    END IF;
    PERFORM control.require_provider_time(NEW.occurred_at, v_since, 'org.case_events.occurred_at');
  ELSE
    PERFORM control.require_clock_w(NEW.occurred_at, 'org.case_events.occurred_at');
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.guard_case_event_time() FROM PUBLIC;

CREATE TRIGGER case_events_time_guard BEFORE INSERT ON org.case_events
  FOR EACH ROW EXECUTE FUNCTION org.guard_case_event_time();

CREATE TRIGGER case_events_immutable
  BEFORE UPDATE ON org.case_events
  FOR EACH ROW EXECUTE FUNCTION org.case_events_guard();

CREATE TRIGGER case_events_no_delete
  BEFORE DELETE ON org.case_events
  FOR EACH ROW EXECUTE FUNCTION org.case_events_guard();

-- 成員讀取：目前身分在這個案件有效的關係
-- 成員政策要問「我在這個案件有哪些關係」，答案在 case_members，而 case_members 自己的政策也要問同一件事。
-- PostgreSQL 會在政策直接引用自己的表時報無限遞迴，所以包成函式。函式是 INVOKER：用目前請求的身分查，
-- 受 case_members 的 org_isolation 與 self_read 限制，只會看到自己的列。不用 SECURITY DEFINER：
-- FORCE 下函式擁有者也受 RLS 限制（ADR-0012 決議 5 實測），定義者函式沒有任何好處。
-- 執行期的遞迴由 app.in_member_lookup 擋：函式內查 case_members 時，peer_read 政策會再呼叫函式，那一層回空陣列。
-- 時間用資料庫的 now()：政策不能收參數。
CREATE FUNCTION org.case_relations_of_current_party(p_case_id text) RETURNS text[]
LANGUAGE plpgsql
VOLATILE
SET search_path = org, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.in_member_lookup', true), '');
  result   text[];
BEGIN
  IF previous = '1' OR coalesce(current_setting('app.party_id', true), '') = '' THEN
    RETURN ARRAY[]::text[];
  END IF;
  PERFORM set_config('app.in_member_lookup', '1', true);
  SELECT coalesce(array_agg(m.relation), ARRAY[]::text[]) INTO result
    FROM org.case_members m
   WHERE m.case_id = p_case_id
     AND m.party_id = current_setting('app.party_id', true)
     AND m.valid_period @> now();
  PERFORM set_config('app.in_member_lookup', previous, true);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION org.case_relations_of_current_party(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_relations_of_current_party(text) TO app_rw;

CREATE POLICY org_isolation ON org.cases
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.cases FOR SELECT
  USING (org.case_relations_of_current_party(id)
         && ARRAY['lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'owner', 'practitioner', 'broker']);

CREATE POLICY org_isolation ON org.case_members
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY self_read ON org.case_members FOR SELECT
  USING (party_id = current_setting('app.party_id', true));

CREATE POLICY peer_read ON org.case_members FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'mandator', 'mandatary']);

CREATE POLICY org_isolation ON org.case_events
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

CREATE POLICY member_read ON org.case_events FOR SELECT
  USING (org.case_relations_of_current_party(case_id) && ARRAY['lessor', 'mandator', 'mandatary']);

CREATE POLICY member_read ON org.contracts FOR SELECT
  USING (case_id IS NOT NULL
         AND org.case_relations_of_current_party(case_id)
             && ARRAY['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary']);

-- ============================================================================
-- 承租人端的資料庫部分（MIL-121，ADR-0022 決議 6、ADR-0023 決議 5、ADR-0016 決議 15）。

-- 承租人身分
-- 登入時的交易是 control 脈絡，沒有 app.party_id，org.case_members 的 self_read 讀不到任何列。
-- 這個函式跨組織讀成員表，只回傳一個 boolean：這個 party 是不是任何案件的有效承租人或共同承租人。
-- 它是跨組織讀取的函式，MIL-89 的系統目錄檢查必須納入。
--
-- 呼叫端限制：登入流程在驗證碼通過之前不得呼叫它，否則回應差異會洩漏 email 有沒有案件（P0-21 AC6）。
--
-- SECURITY DEFINER，search_path 固定，PUBLIC 不能執行，只授予 app_rw。
-- 注意：case_members 是 FORCE RLS，擁有者 app_owner 也受政策限制（ADR-0012 決議 5），
-- 所以定義者身分本身看不到列。函式在交易內暫時設定 app.party_id，走 self_read 的路徑，查完立刻還原。
-- 有效期用資料庫的 now()，與讀取政策同一個時鐘。
CREATE FUNCTION org.party_has_tenant_membership(p_party_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = org, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.party_id', true), '');
  v_found  boolean;
BEGIN
  IF p_party_id IS NULL OR p_party_id = '' THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.party_id', p_party_id, true);
  SELECT EXISTS (
    SELECT 1 FROM org.case_members m
     WHERE m.party_id = p_party_id
       AND m.relation IN ('lessee', 'co_lessee')
       AND m.valid_period @> now()
  ) INTO v_found;
  PERFORM set_config('app.party_id', previous, true);
  RETURN v_found;
END;
$$;
REVOKE ALL ON FUNCTION org.party_has_tenant_membership(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.party_has_tenant_membership(text) TO app_rw;

-- 已簽合約檔案的成員讀取
-- org.sign_task_files 沒有 case_id，要經 簽署任務 → 合約 → 案件 才找得到案件。
-- 成員（承租人）讀不到 sign_tasks（只開放 lessor、mandator、mandatary），所以政策不能直接在子查詢查它。
-- 這個函式暫時把 app.org_id 設成檔案列自己的 org_id，查出案件，立刻還原，再回傳目前 party 在該案件的關係。
-- 它只回傳關係陣列，不回傳任何資料列。INVOKER，與 case_relations_of_current_party 相同。
CREATE FUNCTION org.case_relations_of_sign_task(p_org_id text, p_sign_task_id text) RETURNS text[]
LANGUAGE plpgsql
VOLATILE
SET search_path = org, pg_temp
AS $$
DECLARE
  previous_org text := coalesce(current_setting('app.org_id', true), '');
  v_case_id    text;
BEGIN
  IF coalesce(current_setting('app.party_id', true), '') = '' THEN
    RETURN ARRAY[]::text[];
  END IF;
  PERFORM set_config('app.org_id', p_org_id, true);
  SELECT c.case_id INTO v_case_id
    FROM org.sign_tasks t
    JOIN org.contracts c ON c.id = t.subject_id AND c.org_id = t.org_id
   WHERE t.id = p_sign_task_id AND t.org_id = p_org_id AND t.subject_type = 'contract';
  PERFORM set_config('app.org_id', previous_org, true);
  IF v_case_id IS NULL THEN
    RETURN ARRAY[]::text[];
  END IF;
  RETURN org.case_relations_of_current_party(v_case_id);
END;
$$;
REVOKE ALL ON FUNCTION org.case_relations_of_sign_task(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.case_relations_of_sign_task(text, text) TO app_rw;

CREATE INDEX cases_case_kind_unit ON org.cases (org_id, case_kind, rental_unit_id)
  WHERE rental_unit_id IS NOT NULL;

-- ============================================================================
-- 簽署中失效紀錄（MIL-75；ADR-0018 決議 11 情況 B）。
--
-- 一列代表「某個執業人員席位在簽署事件到達時不可簽章」這個事實，以及它目前的處理狀態。
-- 複合唯一鍵 (org_id, contract_id, rule_id) 讓同一個席位只有一列，重複的事件不會重複撤回。
-- 狀態轉移見 src/lib/signing-lapse/types.ts 的 SigningLapseState。

-- org.signing_lapses
-- signer_id 參照 org.signers.id（ULID 文字）。reasons 是不可簽章原因的 jsonb 陣列，一項一句。
-- 沒有 ON DELETE CASCADE：失效紀錄只在送簽後才有，送簽後的合約不是草稿，不會被刪。
-- 紀錄存在時，刪除合約由資料庫擋下，而不是讓失效的依據無聲消失。
-- org.signing_lapses
-- 簽署失效紀錄：放行點交證明
CREATE TABLE org.signing_lapses (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  contract_id      text,
  signer_id        text NOT NULL,
  rule_id          text NOT NULL,
  state            text NOT NULL
                CHECK (state IN ('void_pending', 'void_failed', 'voided', 'completed_lapsed', 'task_ended')),
  reasons          jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons) = 'array'),
  -- 簽署事件時間（服務商提供，沒有時是系統收到事件的時間）
  event_at         timestamptz NOT NULL,
  void_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  subject_type     text NOT NULL DEFAULT 'contract'
    CONSTRAINT signing_lapses_subject_type_check
    CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'property_disclosure')),
  other_subject_id text
    CONSTRAINT signing_lapses_other_subject_id_check
    CHECK (other_subject_id IS NULL OR other_subject_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  subject_id       text GENERATED ALWAYS AS (COALESCE(contract_id, other_subject_id)) STORED NOT NULL,
  UNIQUE (org_id, id),
  -- 同一份合約內，一個席位（rule_id）一列
  UNIQUE (org_id, contract_id, rule_id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  CONSTRAINT signing_lapses_subject_rule_key UNIQUE (org_id, subject_type, subject_id, rule_id),
  CONSTRAINT signing_lapses_subject_shape
  CHECK (
    (subject_type = 'contract' AND contract_id IS NOT NULL AND other_subject_id IS NULL)
    OR (subject_type IN ('handover_certificate', 'property_disclosure') AND contract_id IS NULL AND other_subject_id IS NOT NULL)
  )
);
ALTER TABLE org.signing_lapses ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.signing_lapses FORCE ROW LEVEL SECURITY;

CREATE INDEX signing_lapses_contract ON org.signing_lapses (org_id, contract_id);

CREATE POLICY org_isolation ON org.signing_lapses
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 委託管理合約的委託標的清單（MIL-74；ADR-0018、ADR-0021）。
--
-- 一個租賃單位一列，名稱與地址是建立當下的快照。position 是畫面與 PDF 的列順序。
-- property_id 是文字快照，不加外鍵。清單的列靠 rental_unit_id 指向租賃單位。
-- scopes 是委託範圍（收租、押金管理、修繕、點交）的 jsonb 陣列。
-- 委託管理合約不綁單一物件：org.contracts.property_id 本來就允許空值，不需要放寬。

-- 清單指向租賃單位
-- rental_unit_id：外鍵指向 registry，不指向 org 表，不受「外鍵必須含 org_id」的檢查（與 org.cases.rental_unit_id 相同）。
-- 必填，由下面的 CHECK 保證。
CREATE TABLE org.contract_mandate_items (
  id               text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id           text NOT NULL REFERENCES control.orgs (id),
  contract_id      text NOT NULL,
  position         integer NOT NULL CHECK (position >= 0),
  property_id      text NOT NULL,
  property_name    text NOT NULL,
  property_address text NOT NULL,
  scopes           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(scopes) = 'array'),
  rental_unit_id   text REFERENCES registry.rental_units (id),
  UNIQUE (org_id, id),
  UNIQUE (org_id, contract_id, position),
  -- 同一份合約內，一個物件列一列。一個租賃單位一列由下面的部分唯一索引保證
  UNIQUE (org_id, contract_id, property_id),
  -- 清單屬於草稿，草稿刪除時一起刪（ADR-0006 只有草稿可刪）
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id) ON DELETE CASCADE
);
-- 已驗證的限制（#855 丙段）：基準從空資料庫建立，沒有對不回去的舊列。
ALTER TABLE org.contract_mandate_items ADD CONSTRAINT contract_mandate_items_unit_required
  CHECK (rental_unit_id IS NOT NULL);
ALTER TABLE org.contract_mandate_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.contract_mandate_items FORCE ROW LEVEL SECURITY;

CREATE POLICY org_isolation ON org.contract_mandate_items
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 站內通知與通知 email（MIL-120，ADR-0050 決議 12）。
--
-- 站內通知是組織資料。recipient_party_id 為空表示整個組織的成員都看得到，有值只給那一位成員。
-- 已讀狀態整列共用：組織通知任一位成員標已讀，其他成員也看到已讀。
-- email 的內容（收件人、寄件名義、主旨、本文）存在 org.notification_emails，outbox 列只記派送狀態。
-- 本文不得放驗證碼、身分證字號、電話等敏感內容（寄件紀錄會留在資料庫）。

-- org.notifications：站內通知
CREATE TABLE org.notifications (
  id                 text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id             text NOT NULL REFERENCES control.orgs (id),
  recipient_party_id text CHECK (recipient_party_id IS NULL OR recipient_party_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  -- 通知種類，格式「領域.動作」，與 Mailer 的 kind 同一套命名
  kind               text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  title              text NOT NULL CHECK (btrim(title) <> ''),
  body               text NOT NULL,
  -- 點通知要去的站內路徑。只收站內路徑，擋掉外部網址與 // 開頭的寫法
  link_path          text CHECK (link_path IS NULL OR (link_path ~ '^/' AND link_path !~ '^//' AND link_path !~ '[\\\s]')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  read_at            timestamptz,
  read_by_party_id   text CHECK (read_by_party_id IS NULL OR read_by_party_id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  UNIQUE (org_id, id)
);
ALTER TABLE org.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.notifications FORCE ROW LEVEL SECURITY;

CREATE INDEX notifications_by_time ON org.notifications (org_id, id DESC);

CREATE INDEX notifications_unread ON org.notifications (org_id) WHERE read_at IS NULL;

CREATE POLICY org_isolation ON org.notifications
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- org.notification_emails：待寄與已寄的通知 email
-- from_name 是寄件名義，由呼叫端傳入（例如「○○管理公司」）。sent_at 與 mailer_message_id 寄出後才有。
CREATE TABLE org.notification_emails (
  id                text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id            text NOT NULL REFERENCES control.orgs (id),
  notification_id   text,
  kind              text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  to_email          text NOT NULL CHECK (to_email ~ '^[^@\s,;]+@[^@\s,;]+$'),
  from_name         text NOT NULL CHECK (btrim(from_name) <> '' AND from_name !~ '[\r\n]'),
  subject           text NOT NULL CHECK (btrim(subject) <> '' AND subject !~ '[\r\n]'),
  body_text         text NOT NULL CHECK (btrim(body_text) <> ''),
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  mailer_message_id text,
  UNIQUE (org_id, id),
  -- 複合外鍵（ADR-0012 陷阱 5）：email 只能掛在同一個組織的通知上
  FOREIGN KEY (org_id, notification_id) REFERENCES org.notifications (org_id, id)
);
ALTER TABLE org.notification_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.notification_emails FORCE ROW LEVEL SECURITY;

CREATE INDEX notification_emails_by_notification ON org.notification_emails (org_id, notification_id);

CREATE POLICY org_isolation ON org.notification_emails
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 系統外結算紀錄（MIL-243 資料段）。
-- 安全相關：新增 org 表與 RLS，並有證明檔的 key 與雜湊。
--
-- 背景：案件走到結算中（settling）之後沒有出口。系統不做金流，業者在系統外結算與返還押金，
-- 回到系統記一筆「系統外結算紀錄」，案件就結案。這是結算節點的第一種完成方式，之後金流用同一張表加一個 method 值。
--
-- 內容：
--   1. org.case_settlements：一個案件一筆。欄位有結算日、備註、方式（method）、證明檔（選填）、記錄人。
--   2. BEFORE INSERT 觸發器守門。資料庫不信任呼叫端：
--        - 案件必須是租賃案件（租賃、包租、轉租），而且正在結算中。委託管理案件沒有結算。
--        - 結算日不得晚於台北日期的今天。
--        - 記錄人必須是目前請求的使用者（app.party_id）。
--        - 包租案件底下有未結束的轉租案件時，不能記錄。
--   3. 只增不改：UPDATE、DELETE、TRUNCATE 都由觸發器與權限擋下。
--
-- 不洩漏：
--   1. 只有 org_isolation，沒有 member_read。屋主、承租人、共同承租人與其他案件成員對這張表是零列，
--      只有主辦組織讀得到。別的組織讀不到，回應與案件不存在相同（route 層用 authorize()）。
--   2. 這一節不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。
--   3. 備註只存在這張表。稽核事件與案件事件的 payload 不放備註。

-- org.case_settlements
-- method：現在只有 external（系統外結算）。之後金流接同一個節點時，這個 CHECK 加一個值，不另開第二張表。
-- settled_on：業者說的結算日，台北日期。
-- evidence_*：證明檔（選填），四欄同有同無。檔案本體在 FileStore，key 必須以 org/<org_id>/settlement/ 開頭。
CREATE TABLE org.case_settlements (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  method                text NOT NULL CHECK (method IN ('external')),
  settled_on            date NOT NULL,
  note                  text NOT NULL CHECK (btrim(note) <> '' AND char_length(note) <= 500),
  evidence_key          text,
  evidence_sha256       text CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  evidence_name         text CHECK (evidence_name IS NULL OR (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200)),
  evidence_content_type text CHECK (evidence_content_type IS NULL OR evidence_content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  recorded_by_party_id  text NOT NULL REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  -- 一個案件只有一筆。org_id 在唯一鍵內（陷阱 6）
  UNIQUE (org_id, case_id),
  -- 外鍵含 org_id（陷阱 5）：紀錄只能掛在同一個組織的案件上
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  CHECK ((evidence_key IS NULL) = (evidence_sha256 IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_name IS NULL)),
  CHECK ((evidence_key IS NULL) = (evidence_content_type IS NULL)),
  CHECK (evidence_key IS NULL OR starts_with(evidence_key, 'org/' || org_id || '/settlement/'))
);
-- 只有 org_isolation。不開 member_read：屋主、承租人與其他成員的讀取一律是零列（滲透測試登記為沒有成員讀取）。
ALTER TABLE org.case_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.case_settlements FORCE ROW LEVEL SECURITY;

-- 觸發器
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件看不到，
-- 查不到就一律拒絕。訊息不放 ID、備註與檔名。
CREATE FUNCTION org.case_settlements_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind text;
  v_state text;
BEGIN
  SELECT k.case_kind, k.state
    INTO v_case_kind, v_state
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_case_kind IS NULL OR v_case_kind IN ('management', 'letting_mandate') THEN
    RAISE EXCEPTION '只有租賃、包租與轉租案件能記系統外結算紀錄';
  END IF;
  IF v_state IS DISTINCT FROM 'settling' THEN
    RAISE EXCEPTION '案件必須在結算中，才能記系統外結算紀錄';
  END IF;

  -- 結算日不得晚於台北日期的今天
  IF NEW.settled_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
    RAISE EXCEPTION '結算日不得晚於今天';
  END IF;

  -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
  IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.recorded_by_party_id <> current_setting('app.party_id', true) THEN
    RAISE EXCEPTION '記錄人必須是目前請求的使用者';
  END IF;

  -- 包租案件結案後，業者失去物件的可見性，底下的轉租案件會壞掉。底下還有未結束的轉租案件時不能記錄
  IF v_case_kind = 'master_lease' AND EXISTS (
       SELECT 1 FROM org.case_links l JOIN org.cases s ON s.org_id = l.org_id AND s.id = l.case_id
        WHERE l.org_id = NEW.org_id AND l.kind = 'sublet_under' AND l.prerequisite_case_id = NEW.case_id
          AND s.state NOT IN ('closed', 'aborted')) THEN
    RAISE EXCEPTION '包租案件底下還有未結束的轉租案件，不能記系統外結算紀錄';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.case_settlements_before_insert() FROM PUBLIC;

CREATE FUNCTION org.case_settlements_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：系統外結算紀錄只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.case_settlements_forbid_change() FROM PUBLIC;

CREATE TRIGGER case_settlements_before_insert BEFORE INSERT ON org.case_settlements
  FOR EACH ROW EXECUTE FUNCTION org.case_settlements_before_insert();

CREATE TRIGGER case_settlements_immutable BEFORE UPDATE OR DELETE ON org.case_settlements
  FOR EACH ROW EXECUTE FUNCTION org.case_settlements_forbid_change();

CREATE TRIGGER case_settlements_no_truncate BEFORE TRUNCATE ON org.case_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION org.case_settlements_forbid_change();

-- 權限
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.case_settlements FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.case_settlements FROM app_rw;

GRANT SELECT, INSERT ON org.case_settlements TO app_rw;

CREATE POLICY org_isolation ON org.case_settlements
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 委託管理的終止與到期：term_end 凍結、已有有效的委託時不能再送新申請（MIL-245 資料段）。

-- term_end 凍結
-- 為什麼：term_end 是委託期間的最後一天，到期的計時器（mandate_expiry）掃它。業者對自己組織的 org.cases 有 UPDATE 權限，
--   沒有欄位守門，所以業者能把自己的委託無限延長（改成很久以後的日期），或改成空值讓計時器永遠不掃它。
-- 誰能呼叫：只有觸發器。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 做什麼：UPDATE 時，term_end 有變動才檢查（值沒變的 UPDATE 照過，例如只改狀態）。
--   a. 案件原本或之後的狀態不是 draft：42501。送簽時由程式在案件還是草稿時寫入，之後凍結。
--   b. 案件有來源申請，而且申請已經是 completed：不論案件現在是什麼狀態都是 42501。
--      這條堵住「先把狀態改回 draft、改完 term_end、再改回原狀態」。案件改狀態不在這個觸發器的範圍，
--      所以只靠 a 的話，業者分三步就能繞過。申請完成之後案件的 term_end 就是定案的委託期間。續約是另一份申請、另一個案件。
-- 為什麼是定義者函式：b 要讀 registry.mandate_requests，app_rw 對它沒有權限。search_path 固定，對 PUBLIC 撤除執行權。
-- 不影響計時器：計時器把案件轉 expired 只改 state 與 state_version，不改 term_end。
--   c. 只管委託管理與委託租賃案件。租賃、包租與轉租案件的租期跟著合約，合約送出後由合約的守門擋下。
--   d. 提前終止是唯一的例外：同一個 UPDATE 把狀態從 active 轉成 terminated、原訂的迄日寫進 original_term_end，
--      而且新的迄日不晚於原訂的迄日。只能縮短，不能延長。
-- 沒有來源申請的案件（紙本核對、舊資料）只受 a 管。b 的錨點是申請，這些案件沒有申請可以看。
-- 凍結規則的另一半（委託無效後主辦組織不能寫）在 TypeScript 的 decideAccess，判定用 registry.on_behalf_mandate。
CREATE FUNCTION registry.guard_case_term() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
BEGIN
  IF OLD.case_kind NOT IN ('management', 'letting_mandate')
     OR (NEW.term_end IS NOT DISTINCT FROM OLD.term_end AND NEW.original_term_end IS NOT DISTINCT FROM OLD.original_term_end) THEN
    RETURN NEW;
  END IF;
  IF OLD.state = 'active' AND NEW.state = 'terminated' AND OLD.original_term_end IS NULL
     AND NEW.original_term_end IS NOT DISTINCT FROM OLD.term_end
     AND NEW.term_end IS NOT NULL AND (OLD.term_end IS NULL OR NEW.term_end <= OLD.term_end) THEN
    RETURN NEW;
  END IF;
  IF OLD.state <> 'draft' OR NEW.state <> 'draft' THEN
    RAISE EXCEPTION '案件離開草稿之後，委託期間的迄日不得修改' USING ERRCODE = '42501';
  END IF;
  IF OLD.source_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM registry.mandate_requests r WHERE r.id = OLD.source_request_id AND r.status = 'completed') THEN
    RAISE EXCEPTION '委託管理申請完成之後，委託期間的迄日不得修改' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_case_term() FROM PUBLIC;

CREATE TRIGGER cases_term_freeze BEFORE UPDATE OF term_end, original_term_end ON org.cases
  FOR EACH ROW EXECUTE FUNCTION registry.guard_case_term();

-- ============================================================================
-- 契約審閱期：業者記錄交付契約全文的日期（MIL-242 資料段）。
--
-- 租賃、轉租、委託管理三種契約的公告都要求至少三日的審閱期。點點簽沒有「最早簽署時間」的參數，
-- 所以閘門放在平台的送簽：業者記錄交付日，滿三個曆日才能線上送簽。閘門在 TypeScript（合約訂閱者的 beforeSend）。
-- 這一節只管資料：三個欄位，加一個觸發器守住「誰能寫、什麼時候清空」。

-- 觸發器
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），只讀 OLD、NEW 與 app.party_id，不查別的表。
-- 規則：
--   a. 新增的列沒有交付日。新建與撤回後複製的草稿都要重新交付。
--   b. 交付日有變動時：合約必須是草稿（送簽之後凍結）。設定新值時，日期不得晚於台北日期的今天，
--      填寫的時間用 control.clock_now()（網站是資料庫的 now()，種子是撥好的時間），填寫的人用 app.party_id，
--      呼叫端傳的值一律覆寫。清成空值時，三個欄位一起清。
--   c. 交付日沒有變動時，填寫的時間與人不得被改。草稿的 fields 或 signature_fields 有改動，交付日一起清空：
--      內容變了，審閱要重算。值沒變的 UPDATE（例如只改狀態、重存同樣的內容）不清。
-- c 放在資料庫而不放在 saveDraft：寫 fields 的路徑不只一條（草稿存檔、指派執業人員、送簽前重新帶入平台欄位、
--   委託人自己填聯絡資料），放在這裡才不會漏掉任何一條，也不會有人繞過。
CREATE FUNCTION org.contracts_review_delivery_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
    RETURN NEW;
  END IF;

  IF NEW.review_delivered_on IS DISTINCT FROM OLD.review_delivered_on THEN
    IF OLD.status <> 'draft' OR NEW.status <> 'draft' THEN
      RAISE EXCEPTION '合約離開草稿之後，交付日不得修改' USING ERRCODE = '42501';
    END IF;
    IF NEW.review_delivered_on IS NULL THEN
      NEW.review_delivered_at := NULL;
      NEW.review_delivered_by_party_id := NULL;
    ELSE
      -- 「現在」用 control.clock_now()：網站的身分永遠是資料庫時間；示範資料的種子（demo_seeder）撥了時鐘時是撥好的時間，
      -- 並在稽核鏈記一筆 demo_seed.write（ADR-0115 已知範圍）
      IF NEW.review_delivered_on > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
        RAISE EXCEPTION '交付日不得晚於今天' USING ERRCODE = '23514';
      END IF;
      IF coalesce(current_setting('app.party_id', true), '') = '' THEN
        RAISE EXCEPTION '記錄交付日必須有目前請求的使用者' USING ERRCODE = '42501';
      END IF;
      NEW.review_delivered_at := control.clock_now();
      PERFORM control.note_demo_write('org.contracts.review_delivered_at', NEW.review_delivered_at);
      NEW.review_delivered_by_party_id := current_setting('app.party_id', true);
    END IF;
    RETURN NEW;
  END IF;

  NEW.review_delivered_at := OLD.review_delivered_at;
  NEW.review_delivered_by_party_id := OLD.review_delivered_by_party_id;
  IF OLD.review_delivered_on IS NOT NULL
     AND OLD.status = 'draft'
     AND (NEW.fields IS DISTINCT FROM OLD.fields OR NEW.signature_fields IS DISTINCT FROM OLD.signature_fields) THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_review_delivery_guard() FROM PUBLIC;

CREATE TRIGGER contracts_review_delivery_guard BEFORE INSERT OR UPDATE ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_review_delivery_guard();

-- ============================================================================
-- 轉租簽約後通知屋主的留存（MIL-211 資料段二甲，租賃住宅市場發展及管理條例第 29 條第 3 項，個資法第 20 條第 1 項第 1 款）。
--
-- 安全相關：新表的內文含次承租人的姓名與通訊地址，收件人是另一個組織的屋主。
--
-- 法律依據：條例第 29 條第 3 項。包租業應於轉租契約書簽訂後三十日內，把轉租標的範圍、租賃期間及次承租人資訊，
-- 以書面通知出租人（屋主）。通知含次承租人的姓名與通訊地址，不含身分證字號、電話與 email（個資法第 20 條第 1 項第 1 款：
-- 法律明文規定的利用）。電子形式要算書面，必須留存寄出的時間、收件地址與內文，而且取得出來（調研第 5 題）。
--
-- 內容：
--   1. org.sublease_owner_notices：每一次通知屋主留一列。只增不改。列內存收件地址、主旨、內文的原文，
--      並指向 org.notification_emails 的那一封信。寄出時間（sent_at）在那一封信上，由派送者寫入，這張表不重複記。
--   2. BEFORE INSERT 觸發器守門。資料庫不信任呼叫端傳來的收件人：
--        - 案件必須是轉租案件，合約必須是這個案件目前的合約，而且已經簽完。
--        - 收件人必須是這個案件現在有效的 owner 成員，收件地址必須等於那個人帳號的 email。
--        - 內文與主旨必須與實際排入寄送的那一封信一致。
--      所以即使應用程式寫錯，也不能把次承租人的資料記成寄給別人。
--   3. 只增不改：UPDATE、DELETE、TRUNCATE 都由觸發器與權限擋下。
--
-- 不洩漏：
--   1. 只有 org_isolation，沒有 member_read。屋主（owner）是別的組織的案件成員，對這張表是零列。
--      承租人、共同承租人、出租人（業者的人員）也一樣：成員讀取一律不開，只有主辦組織讀得到。
--   2. 站內通知與稽核事件不放次承租人的資料。內文只在這張表與 org.notification_emails，兩張表都只有 org_isolation。
--   3. 這一節不新增任何給屋主或承租人的函式。

-- org.sublease_owner_notices
-- origin：contract_completed 是轉租合約簽完時自動排入。resend 是業者在案件頁補寄，requested_by_party_id 記是誰按的。
-- master_case_id：寄出當下，轉租案件連到的包租案件。舊的轉租案件沒有連結時是 NULL。
-- 欄位與限制
-- notice_method：registered_mail 掛號信、certified_letter 存證信函、hand_delivery_signed 當面交付並簽收、other 其他
-- 哪一種來源必須有哪些欄位。兩種來源不會互相混
-- 補寄與記錄一定有人按，自動排入一定沒有人
CREATE TABLE org.sublease_owner_notices (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id                text NOT NULL REFERENCES control.orgs (id),
  case_id               text NOT NULL,
  master_case_id        text,
  contract_id           text NOT NULL,
  owner_party_id        text REFERENCES control.parties (id),
  recipient_email       text CHECK (recipient_email ~ '^[^@\s,;]+@[^@\s,;]+$'),
  subject               text CHECK (btrim(subject) <> '' AND subject !~ '[\r\n]' AND char_length(subject) <= 200),
  body_text             text CHECK (btrim(body_text) <> '' AND char_length(body_text) <= 5000),
  notification_email_id text,
  origin                text NOT NULL CHECK (origin IN ('contract_completed', 'resend', 'external_record')),
  requested_by_party_id text REFERENCES control.parties (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  notified_on           date,
  notice_method         text,
  note                  text,
  evidence_key          text,
  evidence_sha256       text,
  evidence_name         text,
  evidence_content_type text,
  UNIQUE (org_id, id),
  -- 外鍵都含 org_id（陷阱 5）：通知只能掛在同一個組織的案件、合約與信上
  FOREIGN KEY (org_id, case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, master_case_id) REFERENCES org.cases (org_id, id),
  FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts (org_id, id),
  FOREIGN KEY (org_id, notification_email_id) REFERENCES org.notification_emails (org_id, id),
  CONSTRAINT sublease_owner_notices_method_check
    CHECK (notice_method IS NULL OR notice_method IN ('registered_mail', 'certified_letter', 'hand_delivery_signed', 'other')),
  CONSTRAINT sublease_owner_notices_note_check
    CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 200)),
  CONSTRAINT sublease_owner_notices_evidence_sha256_check
    CHECK (evidence_sha256 IS NULL OR evidence_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT sublease_owner_notices_evidence_name_check
    CHECK (evidence_name IS NULL OR (btrim(evidence_name) <> '' AND char_length(evidence_name) <= 200)),
  CONSTRAINT sublease_owner_notices_evidence_type_check
    CHECK (evidence_content_type IS NULL OR evidence_content_type = 'application/pdf'),
  CONSTRAINT sublease_owner_notices_evidence_together
    CHECK ((evidence_key IS NULL) = (evidence_sha256 IS NULL)
       AND (evidence_key IS NULL) = (evidence_name IS NULL)
       AND (evidence_key IS NULL) = (evidence_content_type IS NULL)),
  CONSTRAINT sublease_owner_notices_evidence_prefix
    CHECK (evidence_key IS NULL OR starts_with(evidence_key, 'org/' || org_id || '/sublease-notice/')),
  CONSTRAINT sublease_owner_notices_shape CHECK (
    CASE WHEN origin = 'external_record' THEN
           recipient_email IS NULL AND subject IS NULL AND body_text IS NULL AND notification_email_id IS NULL AND owner_party_id IS NULL
           AND notified_on IS NOT NULL AND notice_method IS NOT NULL
         ELSE
           recipient_email IS NOT NULL AND subject IS NOT NULL AND body_text IS NOT NULL AND notification_email_id IS NOT NULL AND owner_party_id IS NOT NULL
           AND notified_on IS NULL AND notice_method IS NULL AND note IS NULL AND evidence_key IS NULL
    END),
  CONSTRAINT sublease_owner_notices_requester CHECK ((origin IN ('resend', 'external_record')) = (requested_by_party_id IS NOT NULL))
);
-- 只有 org_isolation。不開 member_read：屋主、承租人、出租人的成員讀取一律是零列（滲透測試登記為沒有成員讀取）。
ALTER TABLE org.sublease_owner_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.sublease_owner_notices FORCE ROW LEVEL SECURITY;

-- 同一份轉租合約只自動排入一次。補寄不限次數。org_id 在唯一鍵內（陷阱 6）
CREATE UNIQUE INDEX sublease_owner_notices_one_auto ON org.sublease_owner_notices (org_id, contract_id) WHERE origin = 'contract_completed';

CREATE INDEX sublease_owner_notices_by_case ON org.sublease_owner_notices (org_id, case_id, created_at DESC, id DESC);

CREATE FUNCTION org.sublease_owner_notices_forbid_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '%：通知屋主的紀錄只增不改', TG_TABLE_NAME;
END
$$;
REVOKE ALL ON FUNCTION org.sublease_owner_notices_forbid_change() FROM PUBLIC;

CREATE TRIGGER sublease_owner_notices_immutable BEFORE UPDATE OR DELETE ON org.sublease_owner_notices
  FOR EACH ROW EXECUTE FUNCTION org.sublease_owner_notices_forbid_change();

CREATE TRIGGER sublease_owner_notices_no_truncate BEFORE TRUNCATE ON org.sublease_owner_notices
  FOR EACH STATEMENT EXECUTE FUNCTION org.sublease_owner_notices_forbid_change();

-- 權限
-- org schema 的預設權限會給 app_rw 四種 DML，這裡收回。app_rw 沒有任何函式的執行權，觸發器函式不需要。
REVOKE ALL ON org.sublease_owner_notices FROM PUBLIC;

REVOKE UPDATE, DELETE, TRUNCATE ON org.sublease_owner_notices FROM app_rw;

GRANT SELECT, INSERT ON org.sublease_owner_notices TO app_rw;

CREATE POLICY org_isolation ON org.sublease_owner_notices
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- ============================================================================
-- 轉租通知屋主的第二種完成方式：記錄系統外的書面通知（MIL-259）。
-- 安全相關：org.sublease_owner_notices 另收系統外的書面通知。
--
-- 法律依據：條例第 29 條第 3 項。包租業應於轉租契約書簽訂後三十日內，以書面通知出租人（屋主）。
-- 條文只寫「書面」，沒有限定紙本或電子（調研 manager-signs-for-owner-law.md 第二題，把握度高）。
-- 平台寄 email 是一種做法。業者在系統外以書面通知屋主，再回平台記錄，是另一種做法。兩種做法掛在同一個節點與同一張表。
-- 平台只記錄業者說的事實，不判斷通知是否送達。「30 日以發出日還是到達日為準」是查過仍沒有答案的法律題，這一節不處理。
--
-- 內容：
--   1. org.sublease_owner_notices 加一種來源 external_record（業者記錄系統外的書面通知）。
--      一份轉租合約最多一筆。只增不改（既有的觸發器已擋 UPDATE、DELETE、TRUNCATE）。
--      email 來源的列，欄位限制與以前相同。external_record 的列沒有收件地址、主旨、內文與信，所以那五欄改成可為空，
--      再用一個 CHECK 規定「哪一種來源必須有哪些欄位」，兩種來源不會互相混。
--   2. external_record 的欄位：通知日期（notified_on，必填）、通知方式（notice_method，必填，固定四種）、
--      備註（note，選填，200 字以內）、憑證（evidence_*，選填，只收 PDF，四欄同有同無）。記錄人放在既有的 requested_by_party_id。
--   3. BEFORE INSERT 觸發器對 external_record 另有檢查：
--        - 案件必須是轉租案件，合約必須是這個案件目前已簽完的轉租合約（與 email 來源相同）。
--        - 通知日期不得晚於台北日期的今天。
--        - 記錄人必須是目前請求的使用者（app.party_id）。
--        - 憑證的 key 必須以 org/<org_id>/sublease-notice/ 開頭（由 CHECK 擋）。
--
-- 讀取：
--   1. 仍然只有 org_isolation，沒有 member_read。屋主（owner）是別的組織的案件成員，對這張表是零列。
--   2. 屋主要看到「業者已記錄書面通知」與通知日期。程式走 withCaseMemberTx 的固定 repository 方法，只讀通知日期一欄。
--      備註、通知方式與憑證不給屋主：沒有任何 route 或函式把它們回給非主辦組織的人。
--
-- 這一節不新增任何函式給 app_rw 執行，不使用 SECURITY DEFINER。app_rw 只有 SELECT 與 INSERT。

-- 同一份轉租合約最多記錄一筆。org_id 在唯一鍵內（陷阱 6）
CREATE UNIQUE INDEX sublease_owner_notices_one_external ON org.sublease_owner_notices (org_id, contract_id) WHERE origin = 'external_record';

-- 觸發器
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），所以讀到的列受呼叫者組織的 RLS 限制：別的組織的案件、合約、信都看不到，
-- 查不到就一律拒絕。訊息不放 ID、姓名與 email。
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），讀到的列受呼叫者組織的 RLS 限制。訊息不放 ID、姓名、email 與備註。
-- email 來源的檢查。external_record 在案件與合約檢查之後，走自己的檢查就回傳。
CREATE FUNCTION org.sublease_owner_notices_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_case_kind  text;
  v_linked     text;
  v_current    text;
  v_owner_mail text;
  v_email      org.notification_emails;
BEGIN
  SELECT k.case_kind, org.case_prerequisite_id(k.org_id, k.id, 'sublet_under'), org.case_contract_id(k.org_id, k.id)
    INTO v_case_kind, v_linked, v_current
    FROM org.cases k
   WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id;
  IF v_case_kind IS DISTINCT FROM 'sublease' THEN
    RAISE EXCEPTION '只有轉租案件能記通知屋主';
  END IF;
  IF NEW.master_case_id IS DISTINCT FROM v_linked THEN
    RAISE EXCEPTION '通知記的包租案件必須是轉租案件連到的包租案件';
  END IF;

  -- 合約必須是這個案件目前的合約，是轉租合約，而且已經簽完。簽完之前沒有簽約這件事，也就沒有通知的義務
  IF v_current IS DISTINCT FROM NEW.contract_id OR NOT EXISTS (
       SELECT 1 FROM org.contracts c
        WHERE c.org_id = NEW.org_id AND c.id = NEW.contract_id AND c.case_id = NEW.case_id
          AND c.contract_type = 'sublease' AND c.status = 'completed') THEN
    RAISE EXCEPTION '通知必須對應轉租案件目前已簽完的轉租合約';
  END IF;

  IF NEW.origin = 'external_record' THEN
    -- 通知日期不得晚於台北日期的今天
    IF NEW.notified_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
      RAISE EXCEPTION '通知日期不得晚於今天';
    END IF;
    -- 記錄人必須是目前請求的使用者。呼叫端不能把紀錄記在別人名下
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.requested_by_party_id <> current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '記錄人必須是目前請求的使用者';
    END IF;
    RETURN NEW;
  END IF;

  -- 收件人必須是案件現在有效的 owner 成員，地址必須是他帳號的 email。呼叫端不能指定別的地址
  SELECT p.email INTO v_owner_mail
    FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
   WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.owner_party_id
     AND m.relation = 'owner' AND m.valid_period @> now();
  IF v_owner_mail IS NULL OR lower(btrim(v_owner_mail)) <> lower(btrim(NEW.recipient_email)) THEN
    RAISE EXCEPTION '收件人必須是轉租案件現在有效的屋主，地址必須是屋主帳號的 email';
  END IF;

  -- 留存的內容必須與實際排入寄送的那一封信一致，而且信還沒有寄出
  SELECT * INTO v_email FROM org.notification_emails e WHERE e.org_id = NEW.org_id AND e.id = NEW.notification_email_id;
  IF v_email.id IS NULL
     OR v_email.kind <> 'sublease.owner_notice'
     OR lower(btrim(v_email.to_email)) <> lower(btrim(NEW.recipient_email))
     OR v_email.subject <> NEW.subject
     OR v_email.body_text <> NEW.body_text
     OR v_email.sent_at IS NOT NULL THEN
    RAISE EXCEPTION '留存的收件地址、主旨與內文必須與排入寄送的信一致';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.sublease_owner_notices_before_insert() FROM PUBLIC;

CREATE TRIGGER sublease_owner_notices_before_insert BEFORE INSERT ON org.sublease_owner_notices
  FOR EACH ROW EXECUTE FUNCTION org.sublease_owner_notices_before_insert();
