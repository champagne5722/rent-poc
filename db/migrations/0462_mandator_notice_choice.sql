-- 委託管理的電子通知同意，委託人的部分由委託人本人選，業者不能代選（#1321，接 #1234、#845）。安全相關：觸發器與定義者函式。
--
-- 法規依據（一手來源，票 #1321 列出）：
--   委託管理公告（108 年 9 月 5 日台內地字第 1080264470 號）第十三點第二項：通知「得經委任雙方約定」以電子郵件等方式為之。
--   電子簽章法第 5 條第 4 項：採用電子形式要相對人同意；第 5 項：相對人得隨時停止。
--   民法第 106 條：業者是契約的對方，替委託人同意落在自己代理的限制裡。
--   法律沒有明文寫「業者不得代選」，主控選最不會違法的做法：一律由委託人本人選。
--
-- 現況：委託人的選擇存在 org.contracts.fields 的 managementTerms.electronicNotice.mandator，只有 email 與 platform 兩個布林，
--   業者存檔就能寫。應用程式層已改成業者存檔丟掉這一段（src/lib/management-draft.ts），這支 migration 讓資料庫自己擋。
--
-- 1. 觸發器 org.contracts_mandator_notice_guard（BEFORE INSERT OR UPDATE OF fields，只看委託管理合約）：
--    a. 新增的列：帶了選擇紀錄（有 partyId）的 mandator 拿掉，要委託人重新選。
--       例外：撤回後修約複製的新草稿（derived_from 指向同一個案件的原合約），而且紀錄和原合約上的逐位元相同：原樣保留。
--       拒簽後的複製不記 derived_from（src/lib/contracts/repository.ts 的 copyContractAsDraft，ADR-0006），所以拿掉，委託人要重選。
--       換過委託人時，下面 case_members 的觸發器已在原合約草稿階段清掉；送出後的原合約沒有換人的路徑。
--       沒有選擇紀錄的舊格式不動：應用程式視為還沒選，已送簽的舊合約照原樣保存。
--    b. 委託人的 email 改了（換委託人）：mandator 整段拿掉。業者沒有改委託人 email 的路徑；改了再改回只會退回「還沒選」，不會變成同意。
--    c. mandator 沒有變：放行。
--    d. 拿掉沒有選擇紀錄的舊勾選（業者代勾的）：誰都能拿掉。業者存檔與送簽前會拿掉它們。
--       拿掉已經不是目前委託人選的紀錄（換委託人之後）：誰都能拿掉。
--    觸發器 org.case_members_clear_mandator_notice（AFTER，案件成員）：委託人成員新增、結束或刪除後，
--       草稿上選的人已不是目前有效委託人的紀錄拿掉（換委託人時清掉）。其他關係的成員變動不動。
--    e. 其餘的變動（寫入、改寫、拿掉委託人本人的選擇）：寫入者（app.party_id）必須是這個案件目前有效的委託人，否則 42501。
--       寫入的值必須是 email、platform 兩個布林與 textVersion（1 以上的整數），否則 22023。
--       選的人（partyId）與時間（chosenAt）由資料庫寫：寫入者與 control.clock_now()，請求帶的值丟掉。
--    觸發器名稱的字母順序排在 contracts_review_delivery_guard 之前：委託人選完改了 fields，交付日照 0450 的規則清空。
--    離開草稿之後內容不能改，由 contracts_content_freeze 擋（0317），這裡不另外判斷狀態。
--
-- 2. registry.notify_mandator_fill_contact（0085）換函式本體，簽名、權限、擁有者不變：
--    a. 「還要委託人處理」多一種情形：範本 v3 起，委託人還沒有選擇紀錄。
--    b. 業者能再請委託人處理：第一次寫 mandate.fill_contact（唯一鍵 notifications_mandator_fill_once，照舊只一則）；
--       之後屋主讀過了還沒處理，再呼叫寫一則 mandate.fill_contact_again。還有沒讀的（任一種）回 already_notified。
--       新的唯一鍵 notifications_mandator_fill_again_unread：同一個案件沒讀的再通知只有一則，兩個交易同時呼叫也一樣。
--    c. 通知本文多寫電子通知的選擇。內容固定，不含姓名、地址、電話與案件內容。
--
-- 既有資料：不更新任何一列。草稿裡業者代勾的舊勾選在應用程式視為還沒選（src/lib/mandator-notice-choice.ts），
--   業者下一次存檔或送簽時拿掉。已送簽與已完成的合約不變。

CREATE FUNCTION org.contracts_mandator_notice_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_path  constant text[] := ARRAY['managementTerms', 'electronicNotice', 'mandator'];
  v_new   jsonb;
  v_old   jsonb;
  v_actor text := nullif(current_setting('app.party_id', true), '');
  v_at    timestamptz;
BEGIN
  IF NEW.contract_type <> 'management' THEN
    RETURN NEW;
  END IF;
  v_new := NEW.fields #> v_path;

  IF TG_OP = 'INSERT' THEN
    -- 撤回後修約複製的新草稿（derived_from）：原合約上同一筆紀錄原樣帶過來，委託人不用重選。拒簽後的複製沒有 derived_from，和其餘一樣拿掉
    IF coalesce(jsonb_typeof(v_new) = 'object' AND v_new ? 'partyId', false)
       AND NOT (NEW.derived_from IS NOT NULL AND EXISTS (
             SELECT 1 FROM org.contracts p
              WHERE p.org_id = NEW.org_id AND p.id = NEW.derived_from AND p.case_id IS NOT DISTINCT FROM NEW.case_id
                AND p.fields #> v_path = v_new)) THEN
      NEW.fields := NEW.fields #- v_path;
    END IF;
    RETURN NEW;
  END IF;

  v_old := OLD.fields #> v_path;
  IF NEW.fields ->> 'mandatorEmail' IS DISTINCT FROM OLD.fields ->> 'mandatorEmail' THEN
    NEW.fields := NEW.fields #- v_path;
    RETURN NEW;
  END IF;
  IF v_new IS NOT DISTINCT FROM v_old THEN
    RETURN NEW;
  END IF;
  IF v_new IS NULL AND NOT coalesce(jsonb_typeof(v_old) = 'object' AND v_old ? 'partyId', false) THEN
    RETURN NEW;
  END IF;
  -- 拿掉已經不是目前委託人選的紀錄（換委託人）：誰都能拿掉，org.case_members_clear_mandator_notice 靠這一條
  IF v_new IS NULL AND NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = v_old ->> 'partyId'
          AND m.relation = 'mandator' AND m.valid_period @> now()) THEN
    RETURN NEW;
  END IF;

  IF v_actor IS NULL OR NEW.case_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = v_actor
          AND m.relation = 'mandator' AND m.valid_period @> now()) THEN
    RAISE EXCEPTION '委託人的電子通知同意只能由委託人本人選' USING ERRCODE = '42501';
  END IF;
  IF v_new IS NULL THEN
    RETURN NEW;
  END IF;
  IF jsonb_typeof(v_new -> 'email') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(v_new -> 'platform') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(v_new -> 'textVersion') IS DISTINCT FROM 'number'
     OR (v_new ->> 'textVersion') !~ '^[1-9][0-9]{0,5}$' THEN
    RAISE EXCEPTION '電子通知的選擇格式有誤' USING ERRCODE = '22023';
  END IF;
  v_at := control.clock_now();
  PERFORM control.note_demo_write('org.contracts.mandator_notice_chosen_at', v_at);
  NEW.fields := jsonb_set(NEW.fields, v_path, jsonb_build_object(
    'email', v_new -> 'email',
    'platform', v_new -> 'platform',
    'textVersion', v_new -> 'textVersion',
    'partyId', v_actor,
    'chosenAt', to_jsonb(v_at)), true);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_mandator_notice_guard() FROM PUBLIC;

CREATE TRIGGER contracts_mandator_notice_guard BEFORE INSERT OR UPDATE OF fields ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_mandator_notice_guard();

-- 換委託人時清掉（#1321）：案件的委託人成員新增、結束或改動後，草稿上不是目前委託人選的紀錄拿掉。
-- 合約觸發器放行「拿掉已經不是目前委託人選的紀錄」（上面 d 之後的一條），所以這裡不需要委託人的身分。
-- 不是定義者函式，用呼叫者的身分與 RLS 更新草稿。依據（2026-12-24 查證）：會寫 relation = 'mandator' 成員的路徑只有
-- src/lib/case-store/commands.ts 建立委託管理（與委託租賃）案件時的 insertCaseMember，在業者組織的交易裡（inOrgTx），
-- 和合約同一個組織，看得到草稿。其餘寫 org.case_members 的路徑：共同承租人（members route）、換承租人（tenant-switch）、
-- 委託結束（mandate-end，只關 mandatary）、執業人員席位（practitioner-assignment）、經紀人（0312 的 registry 函式）都不碰 mandator。
-- 送簽前另有第二道防線：選的人不是目前有效的委託人時，src/lib/contracts/send-check.ts 的 refreshFieldsForSend 拿掉選擇，當作還沒選。
CREATE FUNCTION org.case_members_clear_mandator_notice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org  text := CASE WHEN TG_OP = 'DELETE' THEN OLD.org_id ELSE NEW.org_id END;
  v_case text := CASE WHEN TG_OP = 'DELETE' THEN OLD.case_id ELSE NEW.case_id END;
BEGIN
  IF NOT ((TG_OP <> 'DELETE' AND NEW.relation = 'mandator') OR (TG_OP <> 'INSERT' AND OLD.relation = 'mandator')) THEN
    RETURN NULL;
  END IF;
  UPDATE org.contracts c
     SET fields = c.fields #- ARRAY['managementTerms', 'electronicNotice', 'mandator']
   WHERE c.org_id = v_org AND c.case_id = v_case AND c.contract_type = 'management' AND c.status = 'draft'
     AND jsonb_typeof(c.fields #> ARRAY['managementTerms', 'electronicNotice', 'mandator', 'partyId']) = 'string'
     AND NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = c.org_id AND m.case_id = c.case_id AND m.relation = 'mandator' AND m.valid_period @> now()
          AND m.party_id = c.fields #>> ARRAY['managementTerms', 'electronicNotice', 'mandator', 'partyId']);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION org.case_members_clear_mandator_notice() FROM PUBLIC;

CREATE TRIGGER case_members_clear_mandator_notice AFTER INSERT OR UPDATE OR DELETE ON org.case_members
  FOR EACH ROW EXECUTE FUNCTION org.case_members_clear_mandator_notice();

-- 再通知：同一個案件沒讀的只有一則
CREATE UNIQUE INDEX notifications_mandator_fill_again_unread
  ON org.notifications (org_id, kind, link_path)
  WHERE kind = 'mandate.fill_contact_again' AND read_at IS NULL;

-- 通知屋主填委託人資料與選擇電子通知
-- 誰能呼叫：app_rw，必須在業者組織的脈絡內（沒有組織脈絡與營運者脈絡 42501）。
-- 回什麼：結果代碼。notified、already_notified（還有沒讀的通知）、proxy_owner、not_needed（合約不是草稿，或委託人都處理完了）、not_found。
-- 其餘說明見檔頭第 2 段與 0085。
CREATE OR REPLACE FUNCTION registry.notify_mandator_fill_contact(p_case_id text, p_notification_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org      text := nullif(current_setting('app.org_id', true), '');
  v_case     registry.request_cases;
  v_owner    text;
  v_party    text;
  v_proxy    boolean;
  v_fields   jsonb;
  v_link     text;
  v_kind     text;
  v_inserted integer;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.notify_mandator_fill_contact 必須在業者組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL OR p_notification_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 與通知 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_case FROM registry.request_cases c
   WHERE c.case_id = p_case_id AND c.org_id = v_org AND c.case_kind = 'management';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  SELECT r.owner_org_id, r.submitted_by_party_id, r.proxy_owner IS NOT NULL INTO v_owner, v_party, v_proxy
    FROM registry.mandate_requests r
   WHERE r.id = v_case.request_id AND r.practice_org_id = v_org;
  IF v_owner IS NULL THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;
  IF v_proxy THEN
    RETURN QUERY SELECT 'proxy_owner'::text;
    RETURN;
  END IF;

  -- 案件目前的合約必須是草稿；三項至少有一項還沒填，或範本 v3 起委託人還沒有電子通知的選擇紀錄
  SELECT c.fields INTO v_fields FROM org.contracts c
   WHERE c.org_id = v_org AND c.contract_type = 'management' AND c.status = 'draft'
     AND c.id = org.case_contract_id(v_org, p_case_id);
  IF NOT FOUND
     OR (NOT EXISTS (
           SELECT 1 FROM unnest(ARRAY['registeredAddress', 'mailingAddress', 'phone']) AS k(key)
            WHERE btrim(coalesce(v_fields -> 'mandatorContact' ->> k.key, '')) = '')
         AND NOT (coalesce(CASE WHEN jsonb_typeof(v_fields -> 'templateVersion') = 'number' THEN (v_fields ->> 'templateVersion')::numeric END, 1) >= 3
                  AND jsonb_typeof(v_fields #> ARRAY['managementTerms', 'electronicNotice', 'mandator', 'partyId']) IS DISTINCT FROM 'string')) THEN
    RETURN QUERY SELECT 'not_needed'::text;
    RETURN;
  END IF;

  v_link := '/owner/cases/' || p_case_id;
  PERFORM set_config('app.org_id', v_owner, true);
  IF EXISTS (SELECT 1 FROM org.notifications n
              WHERE n.org_id = v_owner AND n.link_path = v_link AND n.read_at IS NULL
                AND n.kind IN ('mandate.fill_contact', 'mandate.fill_contact_again')) THEN
    PERFORM set_config('app.org_id', v_org, true);
    RETURN QUERY SELECT 'already_notified'::text;
    RETURN;
  END IF;
  v_kind := CASE WHEN EXISTS (SELECT 1 FROM org.notifications n
                               WHERE n.org_id = v_owner AND n.link_path = v_link AND n.kind = 'mandate.fill_contact')
                 THEN 'mandate.fill_contact_again' ELSE 'mandate.fill_contact' END;
  IF v_kind = 'mandate.fill_contact' THEN
    INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
    VALUES (p_notification_id, v_owner, v_party, v_kind,
            '請填寫委託人資料',
            '代管業者已擬定委託管理合約。請填寫委託人的戶籍地址、通訊地址與聯絡電話，並選擇是否同意以電子方式收受通知。完成後，代管業者才能送簽。',
            v_link)
    ON CONFLICT (org_id, kind, link_path) WHERE kind = 'mandate.fill_contact' DO NOTHING;
  ELSE
    INSERT INTO org.notifications (id, org_id, recipient_party_id, kind, title, body, link_path)
    VALUES (p_notification_id, v_owner, v_party, v_kind,
            '代管業者再次請你填寫委託人資料',
            '委託管理合約還在等你處理：填寫委託人的戶籍地址、通訊地址與聯絡電話，並選擇是否同意以電子方式收受通知。完成後，代管業者才能送簽。',
            v_link)
    ON CONFLICT (org_id, kind, link_path) WHERE kind = 'mandate.fill_contact_again' AND read_at IS NULL DO NOTHING;
  END IF;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  PERFORM set_config('app.org_id', v_org, true);
  RETURN QUERY SELECT CASE WHEN v_inserted > 0 THEN 'notified' ELSE 'already_notified' END::text;
END
$$;
