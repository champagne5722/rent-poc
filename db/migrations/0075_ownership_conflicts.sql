-- 所有權衝突個案與判定
--
-- - 衝突個案與聯絡紀錄（registry）。
-- - 結果判定、核對判定、三種決定、收回登錄申請。取鎖的順序寫在「矛盾個案的三種決定」一節。

-- ============================================================================
-- 兩方都通過核對時，由平台營運者決定（MIL-208 資料段，ADR-0028 決議 4，ADR-0025 決議 11）。
--
-- 背景：decide_ownership_check 發現別的組織對同一個鍵已有已驗證的節點時，把判定記成 held，項目停在待處理，
-- 之後沒有任何處理的路徑。這一節補上：衝突個案、聯絡紀錄、三種決定、節點失效、兩方並存的合併、同一個鍵的競態保護。
--
-- 安全重點（任何組織都能登錄任何建號並上傳謄本，所以「製造衝突」是呼叫者自己做得到的事）：
--   1. 後來的一方的全部輸出（API 回應、狀態、訊息、可用動作、通知、他自己組織的稽核鏈）
--      在衝突存在與不存在（營運者還沒判定）時必須相同。所以衝突的偵測在平台脈絡的函式
--      registry.precheck_ownership_conflict 完成：held 的路徑不進後來的一方的組織，也就不會在他的鏈寫
--      operator.access 事件。判定函式 decide_ownership_check 仍保留偵測，只處理兩個交易之間的競態。
--   2. 衝突個案、聯絡紀錄只存在 registry 的表與平台組織的稽核鏈，app_rw 沒有任何權限，只經定義者函式讀寫。
--      事件的 payload 不放自由文字（聯絡結果、理由），寫入後刪不掉。
--   3. 三種決定之後，兩方各自收到的通知、各自鏈上的事件，都不含另一方的組織、節點、物件、姓名與遮罩值。
--
-- 函式一覽（誰能呼叫在各函式的註解）：
--   內部（app_rw 沒有 EXECUTE）：holder_masked_acceptable、ownership_key_lock、assert_conflict_notice、
--     lapse_ownership_node、open_ownership_conflict
--   營運者專用（app_rw 有 EXECUTE，函式內檢查平台營運者）：
--     precheck_ownership_conflict、decide_ownership_check、ownership_conflict_detail、
--     record_ownership_contact、decide_ownership_conflict、ownership_review_item
--   讀取：get_anchors_for_units
--
-- 這一節建立的函式，例外訊息與註解一律稱「物件」。

-- 回到 app_owner（不是 RESET ROLE：runner 用 SET LOCAL ROLE 切成 app_owner，RESET 會回到管理者）
-- 衝突個案
-- 一個個案連兩個節點：後來的一方（later，送件被停住的項目）與先前的一方（earlier，已通過核對）。
-- id 等於「停住這次判定」的判定紀錄 id（decide_ownership_check 的 p_decision_id），所以不需要新的 ID 參數。
-- 欄位都是 registry 已有的事實：鍵取自項目 payload 的 claimed_key，先前的一方取自 verified_ownership_keys 與它的判定紀錄。
-- 判定時才讀組織表（後來的一方的錨點）。
-- 狀態：open（等營運者決定），decided（已決定，不再改）。
-- 衝突個案
-- 8.1 決定值多一個 later_withdrawn：後來的一方收回登錄申請，個案隨之結案（withdraw_registration 寫入）。
--   營運者不能選這個值：decide_ownership_conflict 只收原本三種。
-- 個案：為什麼開
-- 值（與 classify_ownership_outcome 的六個出口一一對應）：
--   no_roster                 營運者沒帶所有權部。
--   survivor_unclear          先前一方的存續錨點不是剛好一個，或還沒成立。
--   survivor_without_roster   存續錨點沒有所有權部。
--   draft_not_newer           內容不同，而且新謄本的列印日期不比既有的新。
--   change_ambiguous          內容不同，新謄本比較新，但規則 3 的列對應無法分辨。
--   row_contested             內容相同，但申請人的列對不到唯一一列，或那一列已有活的對應，或申請人的組織已有活的對應。
-- 為什麼記：原因是開個案當下的事實，不會隨資料變。舊個案是 NULL（審核台顯示「未記錄」），決定時照資料段一之前的行為。
CREATE TABLE registry.ownership_conflicts (
  id                    text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  item_id               text NOT NULL UNIQUE,
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided')),
  later_org_id          text NOT NULL,
  later_node_id         text NOT NULL,
  later_submission_id   text NOT NULL,
  later_holder_masked   text NOT NULL,
  earlier_org_id        text NOT NULL,
  earlier_node_id       text NOT NULL,
  earlier_anchor_id     text NOT NULL,
  earlier_submission_id text,
  earlier_holder_masked text,
  earlier_verified_at   timestamptz,
  city_code             text NOT NULL,
  town_code             text NOT NULL,
  section_code          text NOT NULL,
  building_no           text NOT NULL,
  sub_no                text NOT NULL,
  decision              text CHECK (decision IN ('later_prevails', 'later_rejected', 'coexist', 'later_withdrawn')),
  decision_basis        text CHECK (decision_basis IN ('key_mismatch', 'holder_mismatch', 'both_mismatch')),
  decision_reason       text CHECK (decision_reason IS NULL OR (btrim(decision_reason) <> '' AND length(decision_reason) <= 500)),
  affected_case_count   integer CHECK (affected_case_count IS NULL OR affected_case_count >= 0),
  decided_by            text,
  decided_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  open_reason           text CHECK (open_reason IS NULL OR open_reason IN
    ('no_roster', 'survivor_unclear', 'survivor_without_roster', 'draft_not_newer', 'change_ambiguous', 'row_contested')),
  CHECK (later_org_id <> earlier_org_id),
  CHECK ((status = 'decided') = (decision IS NOT NULL AND decision_reason IS NOT NULL AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((decision = 'later_rejected') = (decision_basis IS NOT NULL))
);

ALTER TABLE registry.ownership_roster_drafts ADD CONSTRAINT ownership_roster_drafts_conflict_id_fkey
  FOREIGN KEY (conflict_id) REFERENCES registry.ownership_conflicts (id);

ALTER TABLE registry.verified_ownership_keys ADD CONSTRAINT verified_ownership_keys_coexist_conflict_id_fkey
  FOREIGN KEY (coexist_conflict_id) REFERENCES registry.ownership_conflicts (id);

-- 同一個後來的節點同時只有一個未決的個案
CREATE UNIQUE INDEX ownership_conflicts_one_open_per_node ON registry.ownership_conflicts (later_node_id) WHERE status = 'open';

CREATE INDEX ownership_conflicts_by_earlier ON registry.ownership_conflicts (earlier_node_id);

REVOKE ALL ON registry.ownership_conflicts FROM PUBLIC, app_rw;

-- 聯絡紀錄
-- 營運者個別聯絡雙方，每次一列：對象（哪一方）、時間、管道、結果。只增不改。
-- 這張表是唯一存放聯絡文字的地方，不寫進任何一方的組織，稽核事件也不放結果文字。
CREATE TABLE registry.ownership_contacts (
  id           text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  conflict_id  text NOT NULL REFERENCES registry.ownership_conflicts (id),
  target       text NOT NULL CHECK (target IN ('earlier', 'later')),
  channel      text NOT NULL CHECK (channel IN ('phone', 'email', 'other')),
  outcome      text NOT NULL CHECK (btrim(outcome) <> '' AND length(outcome) <= 500),
  contacted_at timestamptz NOT NULL,
  recorded_by  text NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ownership_contacts_by_conflict ON registry.ownership_contacts (conflict_id, contacted_at, id);

REVOKE ALL ON registry.ownership_contacts FROM PUBLIC, app_rw;

CREATE FUNCTION registry.forbid_ownership_contact_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION '聯絡紀錄只增不改：不得對 % 執行 %', TG_TABLE_NAME, TG_OP;
END
$$;
REVOKE ALL ON FUNCTION registry.forbid_ownership_contact_change() FROM PUBLIC;

CREATE TRIGGER ownership_contacts_no_update_delete BEFORE UPDATE OR DELETE ON registry.ownership_contacts
  FOR EACH ROW EXECUTE FUNCTION registry.forbid_ownership_contact_change();

CREATE TRIGGER ownership_contacts_no_truncate BEFORE TRUNCATE ON registry.ownership_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION registry.forbid_ownership_contact_change();

CREATE TRIGGER verified_ownership_keys_guard BEFORE INSERT OR UPDATE ON registry.verified_ownership_keys
  FOR EACH ROW EXECUTE FUNCTION registry.guard_verified_ownership_key();

-- 同一個鍵的判定、失效與並存互相排隊。鎖到交易結束才放，之後的交易看得到前一個交易提交的列（READ COMMITTED）。
-- 所有寫 verified_ownership_keys 的函式，都必須先呼叫它再讀「別的組織是否已有這個鍵」。
-- 誰能呼叫：只有其他函式。
CREATE FUNCTION registry.ownership_key_lock(p_city text, p_town text, p_section text, p_building text, p_sub text) RETURNS void
LANGUAGE sql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('registry.ownership_key:' || p_city || '/' || p_town || '/' || p_section || '/' || p_building || '/' || p_sub, 0))
$$;
REVOKE ALL ON FUNCTION registry.ownership_key_lock(text, text, text, text, text) FROM PUBLIC;

-- 站內通知的內容檢查。內容（文字）由 TypeScript 的 messages.ts 提供，這裡只檢查形狀，
-- 讓決定函式寫進組織的通知是固定的三種之一，而不是任意文字。
-- 誰能呼叫：只有其他函式。
CREATE FUNCTION registry.assert_conflict_notice(p_notice jsonb, p_kind text) RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_notice IS NULL OR jsonb_typeof(p_notice) <> 'object'
     OR p_notice ->> 'kind' IS DISTINCT FROM p_kind
     OR coalesce(p_notice ->> 'id', '') !~ '^[0-9A-HJKMNP-TV-Z]{26}$'
     OR btrim(coalesce(p_notice ->> 'title', '')) = '' OR length(p_notice ->> 'title') > 100
     OR btrim(coalesce(p_notice ->> 'body', '')) = '' OR length(p_notice ->> 'body') > 1000 THEN
    RAISE EXCEPTION '通知的內容不合格' USING ERRCODE = '22023';
  END IF;
END
$$;
REVOKE ALL ON FUNCTION registry.assert_conflict_notice(jsonb, text) FROM PUBLIC;

-- 節點失效。清除 registry.verified_ownership_keys 的共用入口：之後的票（刪除物件、移交）也呼叫它。
-- 誰能呼叫：只有其他定義者函式。app.org_id 必須是節點所屬的組織（org.ownership_nodes 的 RLS 仍然生效，別的組織的節點是 0 列）。
-- 做什麼：節點轉已失效（轉移表允許待驗證、已驗證、驗證失敗轉已失效），同交易刪除它在 verified_ownership_keys 的列。
-- 呼叫者必須已呼叫 ownership_key_lock。回傳節點的錨點 ID。
CREATE FUNCTION registry.lapse_ownership_node(p_node_id text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_node org.ownership_nodes;
BEGIN
  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = p_node_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到所有權節點' USING ERRCODE = 'P0002';
  END IF;
  IF v_node.status = 'lapsed' THEN
    RAISE EXCEPTION '所有權節點已失效' USING ERRCODE = '55000';
  END IF;
  UPDATE org.ownership_nodes n
     SET status = 'lapsed', updated_at = now(), status_changed_at = now()
   WHERE n.id = p_node_id;
  DELETE FROM registry.verified_ownership_keys v WHERE v.node_id = p_node_id;
  RETURN v_node.anchor_id;
END
$$;
REVOKE ALL ON FUNCTION registry.lapse_ownership_node(text) FROM PUBLIC;

-- 記一筆聯絡
-- 誰能呼叫：app_rw，且必須是平台營運者在平台組織的脈絡（registry.assert_operator）。記錄人取自交易脈絡，呼叫者不能傳入。
-- 對象：earlier（先前的一方）或 later（後來的一方）。管道：phone、email、other。結果：500 字以內的文字。
-- 時間：p_contacted_at，空值時是現在；不得晚於現在，不得早於個案建立。
-- 做什麼：寫聯絡紀錄與平台鏈事件 ownership.conflict.contact（payload 只放個案、聯絡編號、對象與管道，不放結果文字）。
--   個案已決定時仍可記錄（決定之後的告知電話）。
-- 回傳一列 (outcome, contact_id)：recorded 或 not_found（項目沒有個案）。
CREATE FUNCTION registry.record_ownership_contact(
  p_item_id      text,
  p_contact_id   text,
  p_target       text,
  p_channel      text,
  p_outcome      text,
  p_contacted_at timestamptz
) RETURNS TABLE (outcome text, contact_id text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op   text := registry.assert_operator();
  v_c    registry.ownership_conflicts;
  v_when timestamptz := coalesce(p_contacted_at, now());
BEGIN
  IF p_contact_id IS NULL OR p_target NOT IN ('earlier', 'later') OR p_channel NOT IN ('phone', 'email', 'other')
     OR btrim(coalesce(p_outcome, '')) = '' OR length(p_outcome) > 500 THEN
    RAISE EXCEPTION '聯絡紀錄需要對象、管道與 500 字以內的結果' USING ERRCODE = '22023';
  END IF;
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text;
    RETURN;
  END IF;
  IF v_when > now() OR v_when < v_c.created_at THEN
    RAISE EXCEPTION '聯絡時間不得晚於現在，也不得早於衝突建立' USING ERRCODE = '22023';
  END IF;

  INSERT INTO registry.ownership_contacts (id, conflict_id, target, channel, outcome, contacted_at, recorded_by)
  VALUES (p_contact_id, v_c.id, p_target, p_channel, btrim(p_outcome), v_when, v_op);

  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.contact', v_op, v_c.id,
    jsonb_build_object('contact_id', p_contact_id, 'target', p_target, 'channel', p_channel));
  RETURN QUERY SELECT 'recorded'::text, p_contact_id;
END
$$;
REVOKE ALL ON FUNCTION registry.record_ownership_contact(text, text, text, text, text, timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.record_ownership_contact(text, text, text, text, text, timestamp with time zone) TO app_rw;

-- 營運者看審核項目的標頭
-- 誰能呼叫：app_rw，且必須是平台營運者脈絡（assert_operator：app.org_id 是平台組織）。
-- 回傳：項目、登錄的一方的組織 ID 與名稱、送件當下的鍵與段名、是否停住。營運者拿組織 ID 開 operator 脈絡讀送件。
-- 項目不存在或不是出租權源、修正建號項目時回 NULL。
-- 多兩個欄位：conflict_id 與 conflict_status（項目沒有衝突個案時是 NULL）。
-- 誰能呼叫：app_rw，且必須是平台營運者脈絡（assert_operator）。
CREATE FUNCTION registry.ownership_review_item(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_item registry.review_items;
BEGIN
  PERFORM registry.assert_operator();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type IN ('leasing_authority', 'anchor_rekey');
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'id', v_item.id, 'type', v_item.type, 'status', v_item.status, 'resolution', v_item.resolution,
    'subject_id', v_item.subject_id, 'created_at', v_item.created_at, 'resolved_at', v_item.resolved_at,
    'claimant_org_id', v_item.payload ->> 'claimant_org_id',
    'claimant_org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_item.payload ->> 'claimant_org_id'),
    'submission_id', v_item.payload ->> 'submission_id',
    'claimed_key', v_item.payload -> 'claimed_key',
    'city_name', (SELECT ar.city_name FROM registry.areas ar
                   WHERE ar.city_code = v_item.payload #>> '{claimed_key,city_code}' AND ar.town_code = v_item.payload #>> '{claimed_key,town_code}'),
    'town_name', (SELECT ar.town_name FROM registry.areas ar
                   WHERE ar.city_code = v_item.payload #>> '{claimed_key,city_code}' AND ar.town_code = v_item.payload #>> '{claimed_key,town_code}'),
    'section_name', (SELECT se.name FROM registry.sections se
                      WHERE se.city_code = v_item.payload #>> '{claimed_key,city_code}' AND se.town_code = v_item.payload #>> '{claimed_key,town_code}'
                        AND se.code = v_item.payload #>> '{claimed_key,section_code}'),
    'section_sub_name', (SELECT se.sub_name FROM registry.sections se
                          WHERE se.city_code = v_item.payload #>> '{claimed_key,city_code}' AND se.town_code = v_item.payload #>> '{claimed_key,town_code}'
                            AND se.code = v_item.payload #>> '{claimed_key,section_code}'),
    'held', coalesce((v_item.payload ->> 'held')::boolean, false),
    'conflict_id', (SELECT c.id FROM registry.ownership_conflicts c WHERE c.item_id = v_item.id),
    'conflict_status', (SELECT c.status FROM registry.ownership_conflicts c WHERE c.item_id = v_item.id));
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_review_item(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.ownership_review_item(text) TO app_rw;

-- ============================================================================
-- 矛盾個案的三種決定落地，並統一取鎖的順序（MIL-225 資料段三，spec MIL-220 規則 4，ADR-0025、ADR-0028、ADR-0031）。
--
-- 王先生已成立。陳先生送登錄申請，謄本上他主張的列與王先生的是同一列，或兩份謄本的內容互相矛盾。系統開了個案。
-- 營運者聯絡雙方後做決定：後來的成立（later_prevails）、後來的不成立（later_rejected）、加入為共有人（coexist）。
--
-- 後半（同一個檔的後面）：decide_ownership_conflict 重寫、決定的預覽、個案詳情加欄位。
--
-- 取鎖順序的完整清單（改完之後，同時取平台鏈與鍵的函式都是「平台鏈，再鍵」）：
--   precheck_ownership_conflict       進入時寫平台鏈的存取事件，函式開頭再鎖一次（已持有），再取鍵。
--   preview_ownership_outcome         進入時寫平台鏈的存取事件，classify 內取鍵。
--   preview_ownership_conflict        進入時寫平台鏈的存取事件，再取鍵。
--   decide_ownership_check            兩項都相符時，在 review_items 之前先鎖平台鏈，再取鍵。
--   decide_ownership_conflict         進入後先鎖平台鏈，再鎖個案列、鍵。
--   withdraw_registration             物件列之後、錨點與節點之前先鎖平台鏈，再取鍵。
--   classify_ownership_outcome        只取鍵。呼叫者必須已先鎖平台鏈。
--   open_ownership_conflict           只寫平台鏈。呼叫者已持有。
-- 平台鏈之後才取的其他組織的鏈：一律依節點 ID 排序，逐一切換 app.org_id，用完還原。
-- 進入脈絡的鏈（withTx 寫的 operator.access）在函式之前就已經取得，順序不受這裡控制（MIL-225 的已知限制）。

-- 已決定的個案不再改；不得刪除；識別欄位與事實欄位不得改。
-- 守門觸發器：多擋一項：開啟原因不得修改。
CREATE FUNCTION registry.guard_ownership_conflict() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION '衝突個案不得刪除';
  END IF;
  IF OLD.status = 'decided' THEN
    RAISE EXCEPTION '已決定的衝突個案不得修改';
  END IF;
  IF NEW.id <> OLD.id OR NEW.item_id <> OLD.item_id OR NEW.later_org_id <> OLD.later_org_id OR NEW.later_node_id <> OLD.later_node_id
     OR NEW.earlier_org_id <> OLD.earlier_org_id OR NEW.earlier_node_id <> OLD.earlier_node_id
     OR NEW.building_no <> OLD.building_no OR NEW.sub_no <> OLD.sub_no OR NEW.created_at <> OLD.created_at
     OR NEW.open_reason IS DISTINCT FROM OLD.open_reason THEN
    RAISE EXCEPTION '衝突個案的識別與事實欄位不得修改';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.guard_ownership_conflict() FROM PUBLIC;

CREATE TRIGGER ownership_conflicts_guard BEFORE UPDATE OR DELETE ON registry.ownership_conflicts
  FOR EACH ROW EXECUTE FUNCTION registry.guard_ownership_conflict();

CREATE TRIGGER ownership_conflicts_no_truncate BEFORE TRUNCATE ON registry.ownership_conflicts
  FOR EACH STATEMENT EXECUTE FUNCTION registry.guard_ownership_conflict();

-- 內部函式：結果判定
-- 輸入：申請人的組織、鍵的五個欄位、營運者填的所有權部（必須是 normalize_ownership_roster 的輸出，NULL 代表沒帶）。
-- 回傳一列：
--   outcome             establish、join、ownership_change、conflict 之一。
--   earlier_node_id     別的組織最早通過核對的節點。establish 時是 NULL。開個案時用它當先前的一方。
--   survivor_anchor_id  先前那些列的存續錨點。join 時申請併入它。其他結果可能是 NULL。
--   matched_roster_id   join 時，申請人要加入的所有權部。
--   matched_row_no      join 時，申請人在那份所有權部的哪一列。
-- 判斷順序（與 src/lib/ownership/outcome.ts 逐步相同）：
--   1. 別的組織在這個鍵沒有已驗證的列：establish。
--   2. 沒帶所有權部，或存續錨點不是剛好一個，或存續錨點還沒成立，或存續錨點沒有所有權部：conflict。
--   3. 內容不同：新的列印日期比較晚是 ownership_change，否則 conflict。
--      內容相同的定義：類型相同、列數相同，每一列（照次序）的遮罩姓名、登記次序、應有部分相同。
--      應有部分用整數交叉相乘比較。share_presumed 與列印日期不比。
--   4. 內容相同：用同樣的欄位在既有的所有權部找申請人的列。找到零列或兩列以上，conflict。
--   5. 那一列已有活的對應，或申請人的組織在這份所有權部已有活的對應：conflict。已失效的節點留下的對應不算。
--   6. join。
-- 鎖：函式自己先取同一個鍵的建議鎖，再讀最新的資料。呼叫者重複取鎖沒有影響（同一個交易內可重入）。
-- 不讀組織表，所以平台脈絡與登錄方脈絡都能執行。不寫任何表。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
-- 新謄本比較新而且內容不同時，先算 ownership_change_plan。
--   無法分辨：conflict。可以分辨：ownership_change，matched_roster_id 回舊的所有權部（要被取代的那一份），matched_row_no 是 NULL。
-- 其他規則不讀組織表，不寫任何表。
-- 結果判定
-- 回傳多一個欄位 conflict_reason：結果是 conflict 時，是上面六種之一，其他結果是 NULL。
-- conflict_reason 在每個出口記下原因。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。不讀組織表，不寫任何表。
-- 鎖：函式自己取同一個鍵的建議鎖。呼叫者必須已先鎖平台鏈（audit.lock_platform_chain）。
CREATE FUNCTION registry.classify_ownership_outcome(
  p_org_id   text,
  p_city     text,
  p_town     text,
  p_section  text,
  p_building text,
  p_sub      text,
  p_roster   jsonb
) RETURNS TABLE (outcome text, earlier_node_id text, survivor_anchor_id text, matched_roster_id text, matched_row_no integer, conflict_reason text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_earlier   registry.verified_ownership_keys;
  v_survivors text[];
  v_survivor  text;
  v_r         registry.ownership_rosters;
  v_same      boolean;
  v_app       jsonb;
  v_matches   integer;
  v_row       integer;
  v_out       text := 'conflict';
  v_rid       text;
  v_rno       integer;
  v_reason    text;
BEGIN
  PERFORM registry.ownership_key_lock(p_city, p_town, p_section, p_building, p_sub);

  SELECT v.* INTO v_earlier
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> p_org_id
     AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section
     AND v.building_no = p_building AND v.sub_no = p_sub
   ORDER BY v.verified_at, v.node_id
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'establish'::text, NULL::text, NULL::text, NULL::text, NULL::integer, NULL::text;
    RETURN;
  END IF;

  <<decide>>
  BEGIN
    IF p_roster IS NULL THEN
      v_reason := 'no_roster';
      EXIT decide;
    END IF;
    SELECT array_agg(DISTINCT registry.anchor_survivor(v.anchor_id)) INTO v_survivors
      FROM registry.verified_ownership_keys v
     WHERE v.org_id <> p_org_id
       AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section
       AND v.building_no = p_building AND v.sub_no = p_sub;
    IF coalesce(array_length(v_survivors, 1), 0) <> 1 THEN
      v_reason := 'survivor_unclear';
      EXIT decide;
    END IF;
    v_survivor := v_survivors[1];
    IF NOT registry.anchor_established(v_survivor) THEN
      v_reason := 'survivor_unclear';
      EXIT decide;
    END IF;

    SELECT r.* INTO v_r
      FROM registry.ownership_rosters r
     WHERE r.anchor_id = v_survivor
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      v_reason := 'survivor_without_roster';
      EXIT decide;
    END IF;

    v_same := v_r.ownership_type = p_roster ->> 'ownership_type'
      AND v_r.row_count = jsonb_array_length(p_roster -> 'rows')
      AND NOT EXISTS (
        SELECT 1
          FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
          LEFT JOIN registry.ownership_roster_rows w ON w.roster_id = v_r.id AND w.row_no = (e.value ->> 'row_no')::integer
         WHERE w.row_no IS NULL
            OR w.holder_masked <> e.value ->> 'holder_masked'
            OR w.registration_seq IS DISTINCT FROM e.value ->> 'registration_seq'
            OR w.share_num::bigint * (e.value ->> 'share_den')::bigint <> (e.value ->> 'share_num')::bigint * w.share_den::bigint);
    IF NOT v_same THEN
      IF v_r.printed_on < (p_roster ->> 'printed_on')::date THEN
        IF NOT EXISTS (
             SELECT 1 FROM registry.ownership_change_plan(v_r.id, p_org_id, p_city, p_town, p_section, p_building, p_sub, p_roster) c
              WHERE c.kind = 'ambiguous') THEN
          v_out := 'ownership_change';
          v_rid := v_r.id;
        ELSE
          v_reason := 'change_ambiguous';
        END IF;
      ELSE
        v_reason := 'draft_not_newer';
      END IF;
      EXIT decide;
    END IF;

    SELECT e.value INTO v_app
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
     WHERE coalesce((e.value ->> 'is_applicant')::boolean, false)
     LIMIT 1;
    v_reason := 'row_contested';
    IF v_app IS NULL THEN
      EXIT decide;
    END IF;
    SELECT count(*)::integer, min(w.row_no) INTO v_matches, v_row
      FROM registry.ownership_roster_rows w
     WHERE w.roster_id = v_r.id
       AND w.holder_masked = v_app ->> 'holder_masked'
       AND w.registration_seq IS NOT DISTINCT FROM v_app ->> 'registration_seq'
       AND w.share_num::bigint * (v_app ->> 'share_den')::bigint = (v_app ->> 'share_num')::bigint * w.share_den::bigint;
    IF v_matches <> 1 OR v_row <> (v_app ->> 'row_no')::integer THEN
      EXIT decide;
    END IF;

    IF EXISTS (
      SELECT 1 FROM registry.ownership_roster_links k
        JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
       WHERE k.roster_id = v_r.id AND k.row_no = v_row
    ) THEN
      EXIT decide;
    END IF;
    IF EXISTS (
      SELECT 1 FROM registry.ownership_roster_links k
        JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
       WHERE k.roster_id = v_r.id AND k.org_id = p_org_id
    ) THEN
      EXIT decide;
    END IF;

    v_reason := NULL;
    v_out := 'join';
    v_rid := v_r.id;
    v_rno := v_row;
  END;

  RETURN QUERY SELECT v_out, v_earlier.node_id, v_survivor, v_rid, v_rno, v_reason;
END
$$;
REVOKE ALL ON FUNCTION registry.classify_ownership_outcome(text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 建立衝突個案。判定紀錄（outcome = held）、個案、項目的停住旗標、平台鏈事件在這裡一起寫。
-- 誰能呼叫：只有 precheck_ownership_conflict 與 decide_ownership_check。呼叫者必須已呼叫 ownership_key_lock，
-- 並確認先前的一方（p_earlier_node_id）在 verified_ownership_keys 有列、屬於別的組織。
-- 只讀寫 registry 的表，不讀組織表，所以在平台脈絡與登錄方脈絡都能執行。
-- 個案 id 等於判定紀錄 id（p_decision_id）。
-- 建立衝突個案
-- 多一個尾端參數 p_open_reason，寫進個案的 open_reason。其他
-- 誰能呼叫：只有 precheck_ownership_conflict 與 decide_ownership_check。
-- 呼叫者必須已先鎖平台鏈、再取鍵（ownership_key_lock），並確認先前的一方（p_earlier_node）在 verified_ownership_keys 有列、屬於別的組織。
CREATE FUNCTION registry.open_ownership_conflict(
  p_item_id        text,
  p_operator       text,
  p_org            text,
  p_node_id        text,
  p_submission_id  text,
  p_decision_id    text,
  p_key_match      boolean,
  p_holder_match   boolean,
  p_holder_masked  text,
  p_reason         text,
  p_earlier_node   text,
  p_open_reason    text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_item     registry.review_items;
  v_earlier  registry.verified_ownership_keys;
  v_prev     record;
  v_key      jsonb;
BEGIN
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id;
  SELECT v.* INTO v_earlier FROM registry.verified_ownership_keys v WHERE v.node_id = p_earlier_node AND v.org_id <> p_org;
  IF v_item.id IS NULL OR v_earlier.node_id IS NULL THEN
    RAISE EXCEPTION '建立衝突個案需要項目與別的組織的已驗證節點' USING ERRCODE = '55000';
  END IF;
  v_key := v_item.payload -> 'claimed_key';

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, p_org, p_node_id, p_submission_id, p_key_match, p_holder_match, 'held',
          btrim(p_holder_masked), btrim(p_reason), p_operator);

  -- 先前的一方通過核對時的判定（遮罩的名義人、送件、時間），存成個案的事實，之後不必再讀
  SELECT d.submission_id, d.holder_masked, d.decided_at INTO v_prev
    FROM registry.ownership_decisions d
   WHERE d.node_id = p_earlier_node AND d.outcome = 'verified'
   ORDER BY d.decided_at DESC, d.id DESC
   LIMIT 1;

  INSERT INTO registry.ownership_conflicts (
    id, item_id, later_org_id, later_node_id, later_submission_id, later_holder_masked,
    earlier_org_id, earlier_node_id, earlier_anchor_id, earlier_submission_id, earlier_holder_masked, earlier_verified_at,
    city_code, town_code, section_code, building_no, sub_no, open_reason)
  VALUES (
    p_decision_id, p_item_id, p_org, p_node_id, p_submission_id, btrim(p_holder_masked),
    v_earlier.org_id, v_earlier.node_id, v_earlier.anchor_id, v_prev.submission_id, v_prev.holder_masked, v_prev.decided_at,
    v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', p_open_reason);

  UPDATE registry.review_items r
     SET payload = r.payload || jsonb_build_object('held', true, 'held_at', now())
   WHERE r.id = p_item_id;

  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.open', p_operator, p_decision_id,
    jsonb_build_object('item_id', p_item_id, 'later_org_id', p_org, 'earlier_org_id', v_earlier.org_id));
END
$$;
REVOKE ALL ON FUNCTION registry.open_ownership_conflict(text, text, text, text, text, text, boolean, boolean, text, text, text, text) FROM PUBLIC;

-- 平台脈絡的衝突偵測
-- 誰能呼叫：app_rw，且必須是平台營運者在平台組織的脈絡（registry.assert_operator：app.org_id 是平台組織）。
-- 為什麼需要它：判定要在登錄方的組織脈絡執行（withTx 在那裡寫 operator.access 事件到登錄方的鏈）。
--   如果衝突在那個交易裡才發現，登錄方的鏈會多一筆「營運者為了判定而進入」的事件，與「營運者還沒判定」不同。
--   所以 TypeScript 先在平台脈絡呼叫這個函式；回 held 就結束，不進登錄方的組織，登錄方的任何輸出都不變。
-- 做什麼：和 decide_ownership_check 相同的輸入檢查。項目已有未決的個案：回 held（不再寫新的判定紀錄）。
--   兩項比對都相符，而且別的組織對同一個鍵已有已驗證的節點：建立個案，回 held。其他情況回 clear，由 decide_ownership_check 處理。
-- 為什麼只讀 registry：項目的 payload 有登錄方組織 ID、送件 ID 與送件當下的鍵，節點 ID 是項目的 subject。
-- 回傳：held 或 clear。不含任何組織的資料。
-- p_roster 可為空。誰能呼叫：app_rw，平台營運者在平台組織的脈絡，只回 held 或 clear。
-- 兩項比對都相符而且有 p_roster 時：先驗證與正規化（不合格丟 22023），建立個案時把正規化的所有權部存成草稿。
-- 其他情況（有未決的個案、任一項不符）不看 p_roster。
-- 取鎖與原因：
--   1. 函式開頭先鎖平台鏈（進入時的存取事件已經持有，這裡再鎖一次沒有成本），再鎖項目列，再取鍵。
--   2. 開個案時把原因（classify 的 conflict_reason）寫進個案。
-- 先算結果再決定：establish、join 與 ownership_change 回 clear，由判定函式處理；conflict 建立個案後回 held。
CREATE FUNCTION registry.precheck_ownership_conflict(
  p_item_id       text,
  p_key_match     boolean,
  p_holder_match  boolean,
  p_holder_masked text,
  p_reason        text,
  p_decision_id   text,
  p_roster        jsonb DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_op      text := registry.assert_operator();
  v_item    registry.review_items;
  v_org     text;
  v_key     jsonb;
  v_roster  jsonb;
  v_outcome text;
  v_earlier text;
  v_why     text;
BEGIN
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR NOT registry.holder_masked_acceptable(p_holder_masked)
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由，登記名義人不得含證號' USING ERRCODE = '22023';
  END IF;

  -- 鎖的順序：平台鏈，再項目列，再鍵
  PERFORM audit.lock_platform_chain();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND OR v_item.status <> 'open' THEN
    RETURN 'clear';
  END IF;
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN 'held';
  END IF;
  IF NOT (p_key_match AND p_holder_match) THEN
    RETURN 'clear';
  END IF;
  IF p_roster IS NOT NULL THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  v_org := v_item.payload ->> 'claimant_org_id';
  v_key := v_item.payload -> 'claimed_key';
  PERFORM registry.ownership_key_lock(v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no');
  SELECT c.outcome, c.earlier_node_id, c.conflict_reason INTO v_outcome, v_earlier, v_why
    FROM registry.classify_ownership_outcome(
      v_org, v_key ->> 'city_code', v_key ->> 'town_code', v_key ->> 'section_code', v_key ->> 'building_no', v_key ->> 'sub_no', v_roster) c;
  IF v_outcome IN ('establish', 'join', 'ownership_change') THEN
    RETURN 'clear';
  END IF;

  PERFORM registry.open_ownership_conflict(
    p_item_id, v_op, v_org, v_item.subject_id, v_item.payload ->> 'submission_id', p_decision_id,
    p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier, v_why);
  IF v_roster IS NOT NULL THEN
    PERFORM registry.store_roster_draft(p_decision_id, v_org, v_item.subject_id, v_roster);
  END IF;
  RETURN 'held';
END
$$;
REVOKE ALL ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.precheck_ownership_conflict(text, boolean, boolean, text, text, text, jsonb) TO app_rw;

-- 判定
-- 多一步：通過且沒有衝突時，物件成立。
--   同一個交易內，把送件當下的鍵（營運者比對過的那一組）寫進錨點、狀態轉 keyed、設 established_at。
--   送件的鍵與錨點目前的鍵相同（核對中不能改鍵），所以寫的是同一組值。
--   錨點已成立時（失效後重新核對）不再改它。
-- 誰能成立物件：只有這個函式與 decide_ownership_conflict 的兩種成立決定，兩者都先檢查平台營運者，
--   而且 registry.guard_anchor_established 在資料庫再檢查一次。
-- 兩份申請同時通過：同一個鍵的建議鎖（ownership_key_lock）讓判定排隊，後到的在鎖之後看到先到的已驗證列，
--   走衝突個案（held），不會寫第二個已成立的錨點。唯一索引只是最後一道保險：撞到時丟固定訊息（55000），
--   不外露索引的錯誤。這在鎖正常運作時不會發生。
-- 通過後的站內通知文字由 TypeScript 的 messages.ts 提供。
-- p_roster 可為空（app_rw，operator 脈絡，app.org_id 是項目的登錄方組織）。
-- 兩項比對都相符而且有 p_roster 時：
--   1. 先驗證與正規化（不合格丟 22023，什麼都不寫）。申請人那一列的遮罩姓名必須等於 p_holder_masked，登記名義人只有一個來源。
--   2. 通過而且物件成立時，同一個交易寫所有權部，申請人那一列對應到呼叫者組織與節點。
--   3. 被個案擋住（競態分支）時存成草稿，不套用。
-- 不符合時不記錄所有權部。p_roster 為 NULL 時，讀取時視為單獨所有。
-- （app_rw，operator 脈絡，app.org_id 是項目的登錄方組織）。
-- 兩項比對都相符時，在同一個鍵的鎖內重算結果。結果與偵測階段不同時，以這裡的為準：
--   establish          規則 1。節點轉已驗證、寫已驗證的鍵、物件成立、記錄所有權部。
--   join               規則 2。見下。
--   ownership_change   規則 3。先當成規則 4，與 conflict 相同。
--   conflict           規則 4。建立個案，存草稿，回 held。
-- join 的資料動作，全部在同一個交易：
--   1. 判定紀錄與節點轉已驗證，與 establish 相同。
--   2. 這個鍵上還沒有標記的已驗證列，補上並存標記（coexist_roster_id 指向既有的所有權部）。
--   3. 寫申請人的已驗證鍵，帶同一個並存標記。
--   4. 補一筆對應：申請人的節點對應到他的那一列。所有權部本身不改，也不寫新的一份。
--   5. 申請人的錨點併入存續的錨點（只改錨點，不改租賃單位，原因見 merge_anchor_into_survivor）。被併入的 ID 持續有效。不寫成立時間。
--   6. 項目結案，原因是 match。
-- 回傳的形狀與 establish 相同：outcome 是 verified，property_id 是申請人自己的物件。
-- 加入的一方收到的通知與 email 由呼叫端依 outcome 寫，與 establish 相同。先成立的一方什麼都不會收到。
-- 誰能呼叫：app_rw，operator 脈絡，
-- app.org_id 是項目的登錄方組織，app.operator_id 必須是平台組織的成員。
--   p_confirm_ownership_change  營運者第二道確認。結果是所有權變更而且這個參數不是 true 時，什麼都不寫，回 outcome = needs_confirmation。
--   p_change_notice             失效通知的固定內容 { kind, title, body, ids }。ids 是 TypeScript 預先產生的 ULID 陣列
--                               （資料庫沒有 ULID 產生器），函式依序取用。數量不夠或內容不合格丟 22023。
--   回傳多 lapsed_count：這次所有權變更讓幾個節點失效（用了幾個通知 ID）。其他結果是 0。
--   establish          規則 1：物件成立。
--   join               規則 2：加入為共有人。
--   ownership_change   規則 3。見下。
-- ownership_change 的資料動作，全部在同一個交易，順序固定：
--   1. 先算好計畫（ownership_change_plan），之後的寫入不會改變它。依節點 ID 排序處理失效，鎖的順序固定。
--   2. 判定紀錄與節點轉已驗證，與其他結果相同。
--   3. 對每個失效的節點：暫時切換 app.org_id 到那個組織，補一筆 operator.access（工單號只含它自己的節點 ID），
--      呼叫 lapse_ownership_node，寫 rental_right.revoke 事件，寫固定文字的站內通知，然後還原 app.org_id 與 app.ticket_id。
--      還原用函式開頭記下的值，每一圈都做。
--   4. 申請人的錨點併入存續的錨點（只改錨點，與規則 2 相同）。
--   5. 記錄新的所有權部：記在存續的錨點，申請人那一列的對應寫他自己謄本的列印日期。
--   6. 帶過來的對應：計畫裡 carry 的節點，在新所有權部的新列補一筆對應，carried = true。
--   7. 已驗證的鍵：別的組織留下來的列（還沒有標記的）標成指向新的所有權部，再寫申請人的列，帶同一個標記。
--      失效之後沒有別人留下時，申請人的列不帶標記，與規則 1 相同。
--   8. 平台鏈寫一筆 ownership.change.apply，只記失效的節點數。取鍵的鎖之前先鎖平台鏈（audit.lock_platform_chain），
--      鎖的順序與偵測、預覽相同，不會與它們互相等待。只有帶確認的判定會先鎖。
--   9. 項目結案，原因是 match。
-- 申請人收到的通知與 email 由呼叫端依 outcome 寫，與 establish 相同。留下來的共有人什麼都不會收到，他的組織沒有任何寫入。
-- 取鎖與原因：
--   1. 鎖的順序：兩項都相符時，在項目列之前先鎖平台鏈，再取鍵。若只有帶確認的路徑先鎖，沒有確認的路徑在取鍵之後
--      才可能因為競態開個案而寫平台鏈（open_ownership_conflict），與偵測、預覽互相等待時會死結。所以不論有沒有確認都先鎖。
--   2. 競態開個案時把原因（classify 的 conflict_reason）寫進個案。
-- 遮罩的登記名義人含證號時拒絕（22023），不只靠表單。
-- 兩項都相符時先取「這個鍵」的建議鎖再查別的組織是否已有已驗證的節點，兩個項目同時判定同一個鍵時，後到的看得到先到的結果。
-- 項目已有未決的個案時，不論輸入是什麼都回 held，不重複寫判定紀錄；該項目只能經 decide_ownership_conflict 決定。
-- 正常情況下衝突在 precheck_ownership_conflict 就被攔下，這裡的偵測只處理兩個交易之間的競態。
CREATE FUNCTION registry.decide_ownership_check(
  p_item_id                  text,
  p_key_match                boolean,
  p_holder_match             boolean,
  p_holder_masked            text,
  p_reason                   text,
  p_decision_id              text,
  p_roster                   jsonb DEFAULT NULL,
  p_confirm_ownership_change boolean DEFAULT false,
  p_change_notice            jsonb DEFAULT NULL
)
RETURNS TABLE (outcome text, node_id text, property_id text, status text, lapsed_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op         text := registry.assert_platform_operator();
  v_org        text := nullif(current_setting('app.org_id', true), '');
  v_ticket     text := coalesce(current_setting('app.ticket_id', true), '');
  v_item       registry.review_items;
  v_node       org.ownership_nodes;
  v_sub        org.ownership_submissions;
  v_class      text;
  v_earlier    text;
  v_survivor   text;
  v_match_rost text;
  v_join_row   integer;
  v_why        text;
  v_outcome    text;
  v_property   text;
  v_roster     jsonb;
  v_plan       jsonb;
  v_p          record;
  v_lapsed     integer := 0;
  v_ids        jsonb;
  v_notice     jsonb;
  v_l_property text;
  v_l_anchor   text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_check 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_key_match IS NULL OR p_holder_match IS NULL OR p_decision_id IS NULL
     OR btrim(coalesce(p_holder_masked, '')) = '' OR length(p_holder_masked) > 40
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '判定需要兩項比對的結果、遮罩的登記名義人與理由' USING ERRCODE = '22023';
  END IF;
  IF NOT registry.holder_masked_acceptable(p_holder_masked) THEN
    RAISE EXCEPTION '登記名義人只填謄本上遮罩後的姓名，不得含證號' USING ERRCODE = '22023';
  END IF;
  IF p_roster IS NOT NULL AND p_key_match AND p_holder_match THEN
    v_roster := registry.normalize_ownership_roster(p_roster, p_holder_masked);
  END IF;

  -- 鎖的順序：平台鏈，再項目列、節點、鍵。兩項都相符的路徑才會取鍵，也才可能寫平台鏈，所以只有它先鎖
  IF p_key_match AND p_holder_match THEN
    PERFORM audit.lock_platform_chain();
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text, 0;
    RETURN;
  END IF;
  IF v_item.payload ->> 'claimant_org_id' <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_item.status <> 'open' THEN
    RETURN QUERY SELECT 'already_resolved'::text, v_item.subject_id, NULL::text, NULL::text, 0;
    RETURN;
  END IF;

  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_item.subject_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;
  SELECT s.* INTO v_sub FROM org.ownership_submissions s WHERE s.id = v_item.payload ->> 'submission_id';
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到審核項目的送件' USING ERRCODE = 'P0002';
  END IF;

  -- 已有未決的個案：只能經 decide_ownership_conflict 決定
  IF EXISTS (SELECT 1 FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id AND c.status = 'open') THEN
    RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status, 0;
    RETURN;
  END IF;

  IF p_key_match AND p_holder_match THEN
    PERFORM registry.ownership_key_lock(v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    SELECT c.outcome, c.earlier_node_id, c.survivor_anchor_id, c.matched_roster_id, c.matched_row_no, c.conflict_reason
      INTO v_class, v_earlier, v_survivor, v_match_rost, v_join_row, v_why
      FROM registry.classify_ownership_outcome(
        v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) c;

    IF v_class = 'ownership_change' AND NOT coalesce(p_confirm_ownership_change, false) THEN
      -- 第二道確認：什麼都不寫。已取得的鎖在交易結束時放掉
      RETURN QUERY SELECT 'needs_confirmation'::text, v_node.id, NULL::text, v_node.status, 0;
      RETURN;
    END IF;

    IF v_class NOT IN ('establish', 'join', 'ownership_change') THEN
      PERFORM registry.open_ownership_conflict(
        p_item_id, v_op, v_org, v_node.id, v_sub.id, p_decision_id, p_key_match, p_holder_match, p_holder_masked, p_reason, v_earlier, v_why);
      IF v_roster IS NOT NULL THEN
        PERFORM registry.store_roster_draft(p_decision_id, v_org, v_node.id, v_roster);
      END IF;
      RETURN QUERY SELECT 'held'::text, v_node.id, NULL::text, v_node.status, 0;
      RETURN;
    END IF;

    IF v_class = 'ownership_change' THEN
      -- 計畫在任何寫入之前算好。之後的寫入會改變「活的對應」，不能再算一次
      SELECT coalesce(jsonb_agg(jsonb_build_object('kind', p.kind, 'node_id', p.node_id, 'org_id', p.org_id, 'old_row', p.old_row_no, 'new_row', p.new_row_no)
                               ORDER BY p.kind, p.node_id), '[]'::jsonb)
        INTO v_plan
        FROM registry.ownership_change_plan(
               v_match_rost, v_org, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_roster) p;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'ambiguous') THEN
        RAISE EXCEPTION '所有權變更的列對應無法分辨，不能換所有權部' USING ERRCODE = '55000';
      END IF;
      -- 失效通知的內容與數量先檢查，不合格時什麼都還沒寫
      v_notice := p_change_notice;
      v_ids := CASE WHEN jsonb_typeof(v_notice -> 'ids') = 'array' THEN v_notice -> 'ids' ELSE NULL END;
      IF v_ids IS NULL OR jsonb_array_length(v_ids) < (SELECT count(*) FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'lapse') THEN
        RAISE EXCEPTION '所有權變更需要失效通知的內容，而且通知編號的數量不得少於失效的節點數' USING ERRCODE = '22023';
      END IF;
      FOR v_p IN SELECT (i - 1) AS idx FROM generate_series(1, jsonb_array_length(v_ids)) AS i LOOP
        PERFORM registry.assert_conflict_notice((v_notice - 'ids') || jsonb_build_object('id', v_ids ->> v_p.idx), 'property.verification_lapsed');
      END LOOP;
    END IF;
  END IF;

  v_outcome := CASE WHEN p_key_match AND p_holder_match THEN 'verified' ELSE 'failed' END;

  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_sub.id, p_key_match, p_holder_match, v_outcome,
          btrim(p_holder_masked), btrim(p_reason), v_op);

  UPDATE org.ownership_nodes n
     SET status = CASE WHEN v_outcome = 'verified' THEN 'verified' ELSE 'failed' END,
         key_match = p_key_match, holder_match = p_holder_match, holder_masked = btrim(p_holder_masked),
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;

  IF v_outcome = 'verified' AND v_class = 'join' THEN
    -- 規則 2：加入為共有人。先補標記，再寫自己的列，不經唯一索引
    UPDATE registry.verified_ownership_keys v
       SET coexist_roster_id = v_match_rost
     WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
       AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
       AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, v_match_rost);
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
    VALUES (v_match_rost, v_join_row, v_org, v_node.id, (v_roster ->> 'printed_on')::date);
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);

  ELSIF v_outcome = 'verified' AND v_class = 'ownership_change' THEN
    -- 規則 3：失效的組織。依節點 ID 排序。暫時進入它的組織，用完還原
    FOR v_p IN
      SELECT e ->> 'node_id' AS lapse_node, e ->> 'org_id' AS lapse_org
        FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'lapse' ORDER BY e ->> 'node_id'
    LOOP
      PERFORM set_config('app.org_id', v_p.lapse_org, true);
      PERFORM set_config('app.ticket_id', 'desk:lapse:' || v_p.lapse_node, true);
      PERFORM audit.record_operator_access();

      v_l_anchor := registry.lapse_ownership_node(v_p.lapse_node);
      v_l_property := NULL;
      SELECT p.id INTO v_l_property
        FROM registry.rental_units u
        JOIN org.properties p ON p.rental_unit_id = u.id
       WHERE u.anchor_id = v_l_anchor
       ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
       LIMIT 1;
      PERFORM audit.append('rental_right.revoke', 'ownership_node', v_p.lapse_node, jsonb_build_object('outcome', 'lapsed'));
      v_lapsed := v_lapsed + 1;
      INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
      VALUES (v_ids ->> (v_lapsed - 1), v_p.lapse_org, v_notice ->> 'kind', v_notice ->> 'title', v_notice ->> 'body',
              CASE WHEN v_l_property IS NULL THEN NULL ELSE '/properties/' || v_l_property END);

      PERFORM set_config('app.org_id', v_org, true);
      PERFORM set_config('app.ticket_id', v_ticket, true);
    END LOOP;

    -- 申請人併入存續的錨點，新的所有權部記在存續的錨點
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);
    PERFORM registry.record_ownership_roster(p_decision_id, v_survivor, v_node.id, v_org, v_sub.id, v_roster, v_op, true);

    -- 留下來的共有人：對應帶到新的所有權部，標成 carried。他讀到新的所有權部，列印日期回 NULL
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, carried)
    SELECT p_decision_id, (e ->> 'new_row')::integer, e ->> 'org_id', e ->> 'node_id', true
      FROM jsonb_array_elements(v_plan) e WHERE e ->> 'kind' = 'carry';

    -- 已驗證的鍵。留下來的列標成指向新的所有權部，再寫申請人的列
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> v_node.id
         AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
         AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no
    ) THEN
      UPDATE registry.verified_ownership_keys v
         SET coexist_roster_id = p_decision_id
       WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
         AND v.city_code = v_sub.city_code AND v.town_code = v_sub.town_code AND v.section_code = v_sub.section_code
         AND v.building_no = v_sub.building_no AND v.sub_no = v_sub.sub_no;
      INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
      VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no, p_decision_id);
    ELSE
      INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
      VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);
    END IF;

    PERFORM audit.append_platform_ownership_change(v_op, p_decision_id, jsonb_build_object('lapsed_node_count', v_lapsed));

  ELSIF v_outcome = 'verified' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_sub.city_code, v_sub.town_code, v_sub.section_code, v_sub.building_no, v_sub.sub_no);

    -- 物件成立：申請持有建號
    BEGIN
      UPDATE registry.anchors a
         SET city_code = v_sub.city_code, town_code = v_sub.town_code, section_code = v_sub.section_code,
             building_no = v_sub.building_no, sub_no = v_sub.sub_no,
             status = 'keyed', established_at = now(), updated_at = now()
       WHERE a.id = v_node.anchor_id AND a.established_at IS NULL AND a.status IN ('pending_verification', 'keyed');
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION '這個鍵已有已成立的物件，物件無法成立' USING ERRCODE = '55000';
    END;

    -- MIL-223：同一個交易記錄所有權部。節點已轉已驗證，申請人那一列對應到這個組織與節點
    IF v_roster IS NOT NULL THEN
      PERFORM registry.record_ownership_roster(p_decision_id, v_node.anchor_id, v_node.id, v_org, v_sub.id, v_roster, v_op);
    END IF;
  END IF;

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN v_outcome = 'verified' THEN 'match' ELSE 'mismatch' END
   WHERE r.id = p_item_id;

  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;

  RETURN QUERY SELECT v_outcome, v_node.id, v_property, v_outcome, v_lapsed;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb, boolean, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_ownership_check(text, boolean, boolean, text, text, text, jsonb, boolean, jsonb) TO app_rw;

-- 收回登錄申請
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡不能呼叫（42501）。
--   只有申請所屬的組織能收回：別的組織的物件與不存在的物件，回應完全相同（not_found）。
-- 輸入：p_property_id 是申請的物件 ID（整戶或分租單位都可以，一併收回同一份申請的所有物件列）。
-- 回傳一列 (outcome)：
--   withdrawn  已收回。
--   not_found  找不到物件（含別的組織的）。
--   established 物件已成立（含併入已成立物件的申請）。不能收回，只能封存。這是呼叫者自己的資料，可以回固定的 409。
--   in_use     申請已被案件、合約、委託管理申請或住宅包租申請引用（MIL-206 的 mandate_request_units 與 confirmed_unit_id）。
--              已被收回或不接受的申請不算引用。
-- 做什麼（同一個交易）：
--   1. 待核對與驗證失敗的節點轉已失效（lapse_ownership_node），開啟中的 leasing_authority 項目結案（resolution = withdrawn）。
--   2. 申請是某個開啟中個案的後來一方時，個案以 later_withdrawn 結案，平台鏈寫 ownership.conflict.withdraw
--      （payload 只放後來一方的組織 ID）。先前的一方不收到任何通知，什麼都看不到。
--   3. 刪除呼叫者組織在這份申請上的物件列。租賃單位由既有觸發器轉 retired。
--   4. 錨點沒有別的持有者時轉 retired（鍵留在列上，唯一索引不含 retired）。
-- 回傳值與稽核事件不因別人的申請或物件而不同：個案存在與否只影響營運者看得到的紀錄。
-- 鎖的順序：呼叫者先在自己組織的鏈寫收回事件（TypeScript 側），再進這個函式寫平台鏈。
-- 為什麼這樣算引用：若把「還沒送出」的申請（pending_owner，含連結已過期的）也算進去，所以屋主確認代填資料之後
--   不能收回登錄申請，而屋主又不能收回「還沒送出」的申請（withdraw_mandate_request 回 not_submitted）。
-- 差異一（引用檢查）：mandate_request_units 與 confirmed_unit_id 兩處，只算「已送出而且還有效」的申請：
--   以 mandate_request_status_at 判定的狀態是 pending_practice、accepted、ended、completed。
--   還沒送出的（pending_owner，含過期）、已收回、已拒絕、送出後已失效的（expired）不算引用。
--   ended 與 completed 算引用。
-- 差異二（收回後的申請）：這個物件是屋主自己某份「還沒送出」申請確認的租賃單位時，那份申請回到還沒確認：
--   清掉 draft_confirmed_at 與 confirmed_unit_id，狀態維持待屋主確認，不改 draft，連結期限不變。
--   只動呼叫者組織自己的申請。業者端讀到的申請內容不變（mandate_requests_for_practice 不回這兩欄），也不通知業者。
--   這一步放在鎖節點之前，鎖的順序與 submit_mandate_request 相同：先申請，再節點。
-- 簽名、授權、輸入、回傳與資料動作差異只有取鎖的順序：
--   若先鎖物件列與錨點、最後才寫平台鏈（ownership.conflict.withdraw），
--   就與偵測、預覽、判定的「平台鏈，再鍵」相反。申請人收回登錄申請時，如果營運者剛好在偵測同一個鍵，兩邊互相等待，申請人看到 500。
--   所以：物件列之後、錨點與節點之前，先鎖平台鏈，再取鍵。
-- 只有「物件存在、屬於呼叫者的組織、而且還沒成立」才鎖平台鏈：別的組織的物件與不存在的物件在鎖之前就回 not_found，
--   已成立的物件在鎖之前就回 established。所以組織成員不能用一個不存在的物件編號去占用平台鏈。
--   鎖之後再檢查一次是否已成立（鎖之前讀到的結果可能已被判定改變）。
-- 申請人的組織成員脈絡沒有進入時的鏈，所以這裡沒有「進入脈絡的鏈」在平台鏈之前。
CREATE FUNCTION registry.withdraw_registration(p_property_id text)
RETURNS TABLE (outcome text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org         text := nullif(current_setting('app.org_id', true), '');
  v_party       text := nullif(current_setting('app.party_id', true), '');
  v_anchor      text;
  v_astatus     text;
  v_prop_ids    text[];
  v_node        record;
  v_key         record;
  v_conflict_id text;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.withdraw_registration 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;

  -- 鎖住物件列。org.properties 的 RLS 只讓這裡看到呼叫者組織的列
  SELECT u.anchor_id INTO v_anchor
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE p.id = p_property_id
     FOR UPDATE OF p;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text;
    RETURN;
  END IF;

  -- 鎖的順序：平台鏈，再錨點、節點與鍵。已成立的物件不需要鎖（不會取鍵），先回
  IF registry.anchor_established(v_anchor) THEN
    RETURN QUERY SELECT 'established'::text;
    RETURN;
  END IF;
  PERFORM audit.lock_platform_chain();

  SELECT a.status INTO v_astatus FROM registry.anchors a WHERE a.id = v_anchor FOR UPDATE;
  IF registry.anchor_established(v_anchor) OR v_astatus NOT IN ('pending_verification', 'keyed') THEN
    RETURN QUERY SELECT 'established'::text;
    RETURN;
  END IF;

  SELECT array_agg(p.id) INTO v_prop_ids
    FROM org.properties p JOIN registry.rental_units u ON u.id = p.rental_unit_id
   WHERE u.anchor_id = v_anchor;

  IF EXISTS (SELECT 1 FROM org.cases c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (SELECT 1 FROM org.contracts c WHERE c.property_id = ANY (v_prop_ids))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_request_units m
         JOIN registry.mandate_requests r ON r.id = m.request_id
         JOIN registry.rental_units u ON u.id = m.rental_unit_id
        WHERE u.anchor_id = v_anchor
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_practice', 'accepted', 'ended', 'completed'))
     OR EXISTS (
       SELECT 1 FROM registry.mandate_requests r
         JOIN registry.rental_units u ON u.id = r.confirmed_unit_id
        WHERE u.anchor_id = v_anchor
          AND registry.mandate_request_status_at(r.status, r.link_expires_at, r.submitted_at, r.accepted_at, r.contract_sent_at, now())
              IN ('pending_practice', 'accepted', 'ended', 'completed')) THEN
    RETURN QUERY SELECT 'in_use'::text;
    RETURN;
  END IF;

  -- 還沒送出的申請回到還沒確認（差異二）
  UPDATE registry.mandate_requests r
     SET draft_confirmed_at = NULL, confirmed_unit_id = NULL
    FROM registry.rental_units u
   WHERE u.id = r.confirmed_unit_id AND u.anchor_id = v_anchor
     AND r.owner_org_id = v_org AND r.status = 'pending_owner';

  FOR v_node IN
    SELECT n.id FROM org.ownership_nodes n WHERE n.anchor_id = v_anchor AND n.status <> 'lapsed' ORDER BY n.id FOR UPDATE
  LOOP
    -- 同一個鍵的判定與失效互相排隊：鍵取自這個節點最後一次送件
    SELECT s.city_code, s.town_code, s.section_code, s.building_no, s.sub_no INTO v_key
      FROM org.ownership_submissions s WHERE s.node_id = v_node.id ORDER BY s.seq DESC LIMIT 1;
    IF FOUND THEN
      PERFORM registry.ownership_key_lock(v_key.city_code, v_key.town_code, v_key.section_code, v_key.building_no, v_key.sub_no);
    END IF;

    v_conflict_id := NULL;
    UPDATE registry.ownership_conflicts c
       SET status = 'decided', decision = 'later_withdrawn', decision_reason = '申請人已收回登錄申請',
           affected_case_count = 0, decided_by = coalesce(v_party, v_org), decided_at = now()
     WHERE c.later_node_id = v_node.id AND c.status = 'open'
    RETURNING c.id INTO v_conflict_id;
    IF v_conflict_id IS NOT NULL THEN
      PERFORM audit.append_platform_ownership_conflict(
        'ownership.conflict.withdraw', NULL, v_conflict_id, jsonb_build_object('later_org_id', v_org));
    END IF;

    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolution = 'withdrawn'
     WHERE r.type = 'leasing_authority' AND r.subject_id = v_node.id AND r.status = 'open';
    PERFORM registry.lapse_ownership_node(v_node.id);
  END LOOP;

  DELETE FROM org.properties p WHERE p.id = ANY (v_prop_ids);

  IF NOT EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = v_anchor AND u.holder_count > 0) THEN
    UPDATE registry.anchors a SET status = 'retired', updated_at = now() WHERE a.id = v_anchor;
  END IF;

  RETURN QUERY SELECT 'withdrawn'::text;
END
$$;
REVOKE ALL ON FUNCTION registry.withdraw_registration(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.withdraw_registration(text) TO app_rw;

-- ===========================================================================================================
-- 後半：矛盾個案的三種決定
-- ===========================================================================================================
--
-- 內部函式：後來的成立，草稿比既有的新而且內容不同時，誰失效、誰帶過去
-- 先用規則 3 的計畫（ownership_change_plan）。它無法分辨時，改用嚴格的計畫：
--   舊所有權部有活的對應的節點（不含申請人自己的組織），在新所有權部剛好對到一列、那一列也只對到它、而且不是申請人那一列，才帶過去，其他的失效。
--   別的組織已驗證、在舊所有權部沒有任何對應的節點（例如舊的並存決定）找不到列，一律失效，old_row_no 是 NULL。
-- 為什麼：營運者已聯絡雙方並決定後來的成立。無法分辨的情況沒有「正確的」列對應，保守的做法是只帶走確定的人，不確定的人失效，
--   營運者在決定前的預覽看得到失效的數量，並要再確認一次。
-- 回傳與 ownership_change_plan 相同，沒有 ambiguous。不讀組織表，不寫任何表。呼叫者必須已呼叫 ownership_key_lock。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.ownership_conflict_plan(
  p_roster_id text,
  p_org_id    text,
  p_city      text,
  p_town      text,
  p_section   text,
  p_building  text,
  p_sub       text,
  p_roster    jsonb
) RETURNS TABLE (kind text, node_id text, org_id text, anchor_id text, old_row_no integer, new_row_no integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM registry.ownership_change_plan(p_roster_id, p_org_id, p_city, p_town, p_section, p_building, p_sub, p_roster) c
     WHERE c.kind = 'ambiguous'
  ) THEN
    RETURN QUERY
      SELECT c.kind, c.node_id, c.org_id, c.anchor_id, c.old_row_no, c.new_row_no
        FROM registry.ownership_change_plan(p_roster_id, p_org_id, p_city, p_town, p_section, p_building, p_sub, p_roster) c;
    RETURN;
  END IF;

  RETURN QUERY
  WITH nr AS (
    SELECT (e.value ->> 'row_no')::integer AS row_no, e.value ->> 'holder_masked' AS holder_masked, e.value ->> 'registration_seq' AS registration_seq,
           coalesce((e.value ->> 'is_applicant')::boolean, false) AS is_applicant
      FROM jsonb_array_elements(p_roster -> 'rows') AS e(value)
  ),
  m AS (
    SELECT nr.row_no AS new_no, w.row_no AS old_no, nr.is_applicant
      FROM nr
      JOIN registry.ownership_roster_rows w
        ON w.roster_id = p_roster_id AND w.holder_masked = nr.holder_masked AND w.registration_seq IS NOT DISTINCT FROM nr.registration_seq
  ),
  lk AS (
    SELECT k.row_no, k.node_id, k.org_id, v.anchor_id
      FROM registry.ownership_roster_links k
      JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
     WHERE k.roster_id = p_roster_id AND k.org_id <> p_org_id
  ),
  carried AS (
    SELECT m.old_no, m.new_no
      FROM m
     WHERE NOT m.is_applicant
       AND (SELECT count(*) FROM m m2 WHERE m2.new_no = m.new_no) = 1
       AND (SELECT count(*) FROM m m3 WHERE m3.old_no = m.old_no) = 1
  )
  SELECT 'carry'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, c.new_no
    FROM lk JOIN carried c ON c.old_no = lk.row_no
  UNION ALL
  SELECT 'lapse'::text, lk.node_id, lk.org_id, lk.anchor_id, lk.row_no, NULL::integer
    FROM lk WHERE NOT EXISTS (SELECT 1 FROM carried c WHERE c.old_no = lk.row_no)
  UNION ALL
  SELECT 'lapse'::text, v.node_id, v.org_id, v.anchor_id, NULL::integer, NULL::integer
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> p_org_id
     AND v.city_code = p_city AND v.town_code = p_town AND v.section_code = p_section AND v.building_no = p_building AND v.sub_no = p_sub
     AND NOT EXISTS (SELECT 1 FROM registry.ownership_roster_links k WHERE k.roster_id = p_roster_id AND k.node_id = v.node_id)
  ORDER BY 1, 2;
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_conflict_plan(text, text, text, text, text, text, text, jsonb) FROM PUBLIC;

-- 內部函式：個案的決定會做什麼
-- 輸入：個案編號與決定（三種之一）。決定與預覽共用這一個函式，所以營運者預覽到的就是決定時做的。
-- 回傳一列：
--   verdict             ok，或決定不能做的錯誤碼：draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen。
--   branch              資料動作的種類：reject、legacy、same_row、change、coexist_link、coexist_legacy。verdict 不是 ok 時是 NULL。
--   survivor_anchor_id  先前那些列的存續錨點。legacy 與 coexist_legacy 是個案記的先前錨點的存續錨點。
--   roster_id           same_row、coexist_link 時，申請人取得對應的那份所有權部（既有的），change 時是被取代的那一份。
--   row_no              same_row、coexist_link 時，申請人在那份所有權部取得的列。
--   lapse               失效的節點，jsonb 陣列，每個元素 { node_id, org_id, anchor_id, old_row }。old_row 是 NULL 代表它在所有權部沒有對應。
--   carry               帶到新所有權部的節點，jsonb 陣列，每個元素 { node_id, org_id, old_row, new_row }。
-- 判斷順序（與 src/lib/ownership/conflict-decision.ts 的 planConflictDecision 逐步相同）：
--   1. 後來的不成立：ok、reject，什麼都不失效。
--   2. 個案的原因是 NULL（舊個案）、no_roster、survivor_unclear、survivor_without_roster：沒有可比對的所有權部，照舊的行為。
--      後來的成立：別的組織的已驗證節點多於 1 個回 conflict_needs_reopen，否則那一個失效。並存：沒有別的組織的節點回 conflict_needs_reopen。
--   3. 其他三種原因：重算決定當下的情況。存續錨點不是剛好一個、還沒成立、沒有所有權部、沒有草稿、或沒有別的組織的節點，回 conflict_needs_reopen。
--      重算出的情況（內容相同、草稿不比較新、草稿比較新）必須與個案開啟時的原因相同，不同時回 conflict_needs_reopen。
--   4. draft_not_newer：後來的成立與並存都回 draft_older_than_roster（用舊謄本換新謄本會讓平台的資料不正確，個資法第 11 條第 1 項）。
--   5. change_ambiguous：並存回 coexist_roster_mismatch。後來的成立套用 ownership_conflict_plan。
--   6. row_contested（內容相同）：找申請人那一列在既有所有權部的對應列，必須剛好一列、列號相同、申請人的組織沒有活的對應。
--      不成立時，並存回 coexist_roster_mismatch，後來的成立回 conflict_needs_reopen。
--      後來的成立：那一列有活的對應的節點失效，申請人取得那一列。並存：那一列必須沒有活的對應（有就回 coexist_roster_mismatch），申請人取得那一列。
-- 呼叫者必須已呼叫 ownership_key_lock。不讀組織表（所以平台脈絡也能呼叫），不寫任何表。
-- 誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
CREATE FUNCTION registry.analyze_ownership_conflict(p_conflict_id text, p_decision text)
RETURNS TABLE (verdict text, branch text, survivor_anchor_id text, roster_id text, row_no integer, lapse jsonb, carry jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_c         registry.ownership_conflicts;
  v_draft     jsonb;
  v_others    integer;
  v_survivors text[];
  v_survivor  text;
  v_r         registry.ownership_rosters;
  v_same      boolean;
  v_family    text;
  v_app       jsonb;
  v_matches   integer;
  v_row       integer;
  v_fail      text;
  v_lapse     jsonb := '[]'::jsonb;
  v_carry     jsonb := '[]'::jsonb;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('later_prevails', 'later_rejected', 'coexist') THEN
    RAISE EXCEPTION '決定必須是三種之一' USING ERRCODE = '22023';
  END IF;
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.id = p_conflict_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '找不到衝突個案' USING ERRCODE = 'P0002';
  END IF;

  IF p_decision = 'later_rejected' THEN
    RETURN QUERY SELECT 'ok'::text, 'reject'::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  SELECT count(*)::integer INTO v_others
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> v_c.later_org_id
     AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
     AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;

  -- 2. 沒有可比對的所有權部：舊的行為
  IF v_c.open_reason IS NULL OR v_c.open_reason IN ('no_roster', 'survivor_unclear', 'survivor_without_roster') THEN
    v_survivor := registry.anchor_survivor(v_c.earlier_anchor_id);
    IF p_decision = 'later_prevails' THEN
      IF v_others > 1 THEN
        RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
        RETURN;
      END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('node_id', v.node_id, 'org_id', v.org_id, 'anchor_id', v.anchor_id, 'old_row', NULL) ORDER BY v.node_id), '[]'::jsonb)
        INTO v_lapse
        FROM registry.verified_ownership_keys v
       WHERE v.org_id <> v_c.later_org_id
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
      RETURN QUERY SELECT 'ok'::text, 'legacy'::text, v_survivor, NULL::text, NULL::integer, v_lapse, '[]'::jsonb;
      RETURN;
    END IF;
    IF v_others < 1 THEN
      RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, 'coexist_legacy'::text, v_survivor, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  -- 3. 重算決定當下的情況
  SELECT d.roster INTO v_draft FROM registry.ownership_roster_drafts d WHERE d.conflict_id = v_c.id;
  SELECT array_agg(DISTINCT registry.anchor_survivor(v.anchor_id)) INTO v_survivors
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> v_c.later_org_id
     AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
     AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
  IF v_draft IS NULL OR v_others < 1 OR coalesce(array_length(v_survivors, 1), 0) <> 1 THEN
    RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;
  v_survivor := v_survivors[1];
  IF NOT registry.anchor_established(v_survivor) THEN
    RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;
  SELECT r.* INTO v_r
    FROM registry.ownership_rosters r
   WHERE r.anchor_id = v_survivor
   ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  v_same := v_r.ownership_type = v_draft ->> 'ownership_type'
    AND v_r.row_count = jsonb_array_length(v_draft -> 'rows')
    AND NOT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_draft -> 'rows') AS e(value)
        LEFT JOIN registry.ownership_roster_rows w ON w.roster_id = v_r.id AND w.row_no = (e.value ->> 'row_no')::integer
       WHERE w.row_no IS NULL
          OR w.holder_masked <> e.value ->> 'holder_masked'
          OR w.registration_seq IS DISTINCT FROM e.value ->> 'registration_seq'
          OR w.share_num::bigint * (e.value ->> 'share_den')::bigint <> (e.value ->> 'share_num')::bigint * w.share_den::bigint);
  v_family := CASE
    WHEN v_same THEN 'row_contested'
    WHEN v_r.printed_on >= (v_draft ->> 'printed_on')::date THEN 'draft_not_newer'
    ELSE 'change_ambiguous'
  END;
  IF v_family <> v_c.open_reason THEN
    RETURN QUERY SELECT 'conflict_needs_reopen'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  -- 4. 草稿不比既有的新
  IF v_family = 'draft_not_newer' THEN
    RETURN QUERY SELECT 'draft_older_than_roster'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  -- 5. 草稿比較新，列對應無法分辨
  IF v_family = 'change_ambiguous' THEN
    IF p_decision = 'coexist' THEN
      RETURN QUERY SELECT 'coexist_roster_mismatch'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
      RETURN;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('node_id', p.node_id, 'org_id', p.org_id, 'anchor_id', p.anchor_id, 'old_row', p.old_row_no)
                             ORDER BY p.node_id) FILTER (WHERE p.kind = 'lapse'), '[]'::jsonb),
           coalesce(jsonb_agg(jsonb_build_object('node_id', p.node_id, 'org_id', p.org_id, 'old_row', p.old_row_no, 'new_row', p.new_row_no)
                              ORDER BY p.node_id) FILTER (WHERE p.kind = 'carry'), '[]'::jsonb)
      INTO v_lapse, v_carry
      FROM registry.ownership_conflict_plan(v_r.id, v_c.later_org_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no, v_draft) p;
    RETURN QUERY SELECT 'ok'::text, 'change'::text, v_survivor, v_r.id, NULL::integer, v_lapse, v_carry;
    RETURN;
  END IF;

  -- 6. 內容相同：申請人那一列
  v_fail := CASE WHEN p_decision = 'coexist' THEN 'coexist_roster_mismatch' ELSE 'conflict_needs_reopen' END;
  SELECT e.value INTO v_app
    FROM jsonb_array_elements(v_draft -> 'rows') AS e(value)
   WHERE coalesce((e.value ->> 'is_applicant')::boolean, false)
   LIMIT 1;
  IF v_app IS NOT NULL THEN
    SELECT count(*)::integer, min(w.row_no) INTO v_matches, v_row
      FROM registry.ownership_roster_rows w
     WHERE w.roster_id = v_r.id
       AND w.holder_masked = v_app ->> 'holder_masked'
       AND w.registration_seq IS NOT DISTINCT FROM v_app ->> 'registration_seq'
       AND w.share_num::bigint * (v_app ->> 'share_den')::bigint = (v_app ->> 'share_num')::bigint * w.share_den::bigint;
  END IF;
  IF v_app IS NULL OR v_matches <> 1 OR v_row <> (v_app ->> 'row_no')::integer
     OR EXISTS (
       SELECT 1 FROM registry.ownership_roster_links k
         JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
        WHERE k.roster_id = v_r.id AND k.org_id = v_c.later_org_id) THEN
    RETURN QUERY SELECT v_fail, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('node_id', k.node_id, 'org_id', k.org_id, 'anchor_id', v.anchor_id, 'old_row', k.row_no) ORDER BY k.node_id), '[]'::jsonb)
    INTO v_lapse
    FROM registry.ownership_roster_links k
    JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
   WHERE k.roster_id = v_r.id AND k.row_no = v_row;
  IF p_decision = 'coexist' THEN
    IF jsonb_array_length(v_lapse) > 0 THEN
      RETURN QUERY SELECT 'coexist_roster_mismatch'::text, NULL::text, NULL::text, NULL::text, NULL::integer, '[]'::jsonb, '[]'::jsonb;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, 'coexist_link'::text, v_survivor, v_r.id, v_row, '[]'::jsonb, '[]'::jsonb;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, 'same_row'::text, v_survivor, v_r.id, v_row, v_lapse, '[]'::jsonb;
END
$$;
REVOKE ALL ON FUNCTION registry.analyze_ownership_conflict(text, text) FROM PUBLIC;

-- 三種決定
-- 誰能呼叫：app_rw，在 operator 脈絡內，app.org_id 是「後來的一方」的組織（與 decide_ownership_check 相同：
--   withTx 進入後來的一方，寫一筆 operator.access，工單號與一般判定相同）。app.operator_id 必須是平台組織的成員。
--   個案的後來的一方不是目前的組織時拒絕（42501）。
-- 輸入：
--   p_decision  later_prevails（後來的成立、先前的失效）、later_rejected（後來的不成立）、coexist（兩方並存）。
--   p_basis     只有 later_rejected 要填，key_mismatch、holder_mismatch 或 both_mismatch：後來的節點依它記錄兩項比對，
--               走既有的 failed 路徑與既有的固定訊息，不新增訊息。其他決定必須是空值。
--   p_later_notice / p_earlier_notice  站內通知的 {id, kind, title, body}，由 TypeScript 的 messages.ts 提供。
--               後來的一方：成立與並存是 property.verification_passed，不成立是 property.verification_failed。
--               先前的一方只有 later_prevails 需要，kind 是 property.verification_lapsed，文字不得提另一方。
-- 做什麼（同一個交易，同一個鍵的建議鎖）：
--   all    個案轉已決定，後來的節點照決定轉已驗證或驗證失敗，寫判定紀錄，項目結案（match 或 mismatch），
--          在後來的一方的鏈寫 rental_right.judge，寫站內通知（與一般判定的內容、事件相同）。
--   later_prevails   先前的節點轉已失效，刪它在 verified_ownership_keys 的列（lapse_ownership_node）。
--          為此暫時進入先前的一方的組織，補一筆 operator.access（工單號只含它自己的節點 ID），寫 rental_right.revoke 與通知。
--          先前一方既有的案件與合約不自動取消；回傳進行中的案件數（只回數字）。
--          鍵有多個並存的已驗證節點時不支援（0A000）。
--   coexist  後來的錨點併入先前的錨點（anchors 與整戶單位的 merged_into_id，被合併的 ID 持續有效），
--          兩方的鍵都標記並存，後來一方的撞號項目結案。
-- 回傳一列 (outcome, affected_case_count)：outcome 是決定、not_found（項目沒有個案）或 already_decided。
--   affected_case_count 只有 later_prevails 有值，其餘是 0。
-- 鎖的順序：後來的一方的鏈（withTx）、先前的一方的鏈、平台鏈。
-- 回到 app_owner（不是 RESET ROLE：runner 用 SET LOCAL ROLE 切成 app_owner，RESET 會回到管理者）
-- 決定。改了兩件事：
--   1. later_prevails 不再讓後來的一方「換建號」：後來的一方的錨點併入先前已成立的物件（與 coexist 相同的併入），
--      再讓先前一方的節點失效。之後這個鍵上只有一個已成立的物件。「加入為共有人」（coexist）的資料動作見下。
--      自動判定共有與所有權變更留給 MIL-225。
--   2. 不再結案撞號項目：登錄不再建立 anchor_collision 項目。
-- 誰能呼叫：app_rw，在 operator 脈絡內，app.org_id 是「後來的一方」的組織。app.operator_id 必須是平台組織的成員。
-- 兩種成立的決定都不寫 established_at：先前的物件已成立，後來的一方透過存續錨點成為已成立。
-- 決定
-- 誰能呼叫：app_rw，operator 脈絡，
-- app.org_id 是「後來的一方」的組織，app.operator_id 必須是平台組織的成員（assert_platform_operator）。
--   p_earlier_notice          失效通知的固定內容 { kind, title, body, ids }。ids 是 TypeScript 預先產生的 ULID 陣列（資料庫沒有 ULID 產生器），
--                             函式依序取用，數量不得少於失效的節點數。只有後來的成立要給，其他決定必須是 NULL。
--   p_confirm_ownership_change 營運者第二道確認。後來的成立必須是 true，不是時什麼都不寫，回 needs_confirmation。
-- 回傳一列 (outcome, affected_case_count, lapsed_count)：
--   later_prevails、later_rejected、coexist   決定已寫入。affected_case_count 是失效的節點所屬組織進行中的案件總數，lapsed_count 是失效的節點數。
--   not_found                                 項目沒有個案。
--   already_decided                           個案已決定。
--   needs_confirmation                        後來的成立沒帶確認。什麼都沒寫。
--   draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen   決定不能做（見 analyze_ownership_conflict）。什麼都沒寫。
-- 取鎖的順序：進入脈絡的鏈（withTx 的 operator.access），平台鏈，個案列，鍵，項目列，節點，其他組織的鏈（依節點 ID 排序）。
-- 做什麼（同一個交易，順序固定）：
--   1. 先算好決定的內容（analyze_ownership_conflict）。不能做就回，什麼都不寫。
--   2. 後來的一方：判定紀錄、節點轉已驗證或驗證失敗、項目結案、稽核事件、站內通知，與一般判定相同。
--   3. 失效的節點：暫時進入它的組織，補一筆 operator.access（工單號只含它自己的節點 ID），算進行中的案件數，lapse_ownership_node，
--      寫 rental_right.revoke 事件與固定文字的站內通知，然後還原 app.org_id 與 app.ticket_id。每一圈都還原。
--   4. 個案轉已決定。必須在寫並存標記之前：觸發器要看到「並存」的決定。
--   5. 依 branch 寫已驗證的鍵、對應與所有權部：
--        legacy          申請人的鍵不帶標記（先前唯一的節點已失效）。
--        coexist_legacy  兩邊都標 coexist_conflict_id（舊行為）。
--        same_row        申請人取得既有所有權部的那一列（對應蓋他自己謄本的列印日期）。還有別人時，兩邊標 coexist_roster_id（規則 2 的標記）。
--        coexist_link    與 same_row 相同，只是沒有人失效。
--        change          申請人的草稿成為新的所有權部（record_ownership_roster，原樣傳入草稿），帶過去的節點補 carried 的對應，標記指向新的所有權部。
--      所有分支都只把後來的一方的錨點併入存續的錨點（merge_anchor_into_survivor），不轉租賃單位（與規則 2、規則 3 相同）。
--   6. 平台鏈寫一筆 ownership.conflict.decide，只記決定與失效的節點數，不記組織名稱。
-- 不洩漏：留下來的一方沒有任何寫入，沒有通知，鏈沒有新事件。失效的一方只收到固定文字。後來的一方收到與一般判定相同的通知。
CREATE FUNCTION registry.decide_ownership_conflict(
  p_item_id                  text,
  p_decision                 text,
  p_reason                   text,
  p_basis                    text,
  p_decision_id              text,
  p_later_notice             jsonb,
  p_earlier_notice           jsonb,
  p_confirm_ownership_change boolean DEFAULT false
) RETURNS TABLE (outcome text, affected_case_count integer, lapsed_count integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op            text := registry.assert_platform_operator();
  v_org           text := nullif(current_setting('app.org_id', true), '');
  v_ticket        text := coalesce(current_setting('app.ticket_id', true), '');
  v_c             registry.ownership_conflicts;
  v_item          registry.review_items;
  v_node          org.ownership_nodes;
  v_a             record;
  v_key_match     boolean := true;
  v_holder_match  boolean := true;
  v_cases         integer := 0;
  v_lapsed        integer := 0;
  v_ids           jsonb;
  v_need          integer;
  v_p             record;
  v_property      text;
  v_l_property    text;
  v_l_anchor      text;
  v_draft         jsonb;
  v_survivor      text;
  v_marker        text;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.decide_ownership_conflict 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('later_prevails', 'later_rejected', 'coexist') OR p_decision_id IS NULL
     OR btrim(coalesce(p_reason, '')) = '' OR length(p_reason) > 500 THEN
    RAISE EXCEPTION '決定需要三種決定之一、決定編號與 500 字以內的理由' USING ERRCODE = '22023';
  END IF;
  IF (p_decision = 'later_rejected') <> (p_basis IS NOT NULL)
     OR (p_basis IS NOT NULL AND p_basis NOT IN ('key_mismatch', 'holder_mismatch', 'both_mismatch')) THEN
    RAISE EXCEPTION '只有後來的不成立需要填不符的項目（key_mismatch、holder_mismatch、both_mismatch）' USING ERRCODE = '22023';
  END IF;
  PERFORM registry.assert_conflict_notice(
    p_later_notice, CASE WHEN p_decision = 'later_rejected' THEN 'property.verification_failed' ELSE 'property.verification_passed' END);
  IF p_decision = 'later_prevails' THEN
    v_ids := CASE WHEN jsonb_typeof(p_earlier_notice -> 'ids') = 'array' THEN p_earlier_notice -> 'ids' ELSE NULL END;
    IF v_ids IS NULL THEN
      RAISE EXCEPTION '後來的成立需要失效通知的內容與通知編號' USING ERRCODE = '22023';
    END IF;
    FOR v_p IN SELECT (i - 1) AS idx FROM generate_series(1, jsonb_array_length(v_ids)) AS i LOOP
      PERFORM registry.assert_conflict_notice((p_earlier_notice - 'ids') || jsonb_build_object('id', v_ids ->> v_p.idx), 'property.verification_lapsed');
    END LOOP;
  ELSIF p_earlier_notice IS NOT NULL THEN
    RAISE EXCEPTION '只有後來的成立需要通知先前的一方' USING ERRCODE = '22023';
  END IF;

  -- 鎖的順序：平台鏈，再個案列、鍵、項目列、節點。平台鏈若最後才鎖，會與偵測和預覽（平台鏈在前）互相等待而死結
  PERFORM audit.lock_platform_chain();
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, 0, 0;
    RETURN;
  END IF;
  IF v_c.later_org_id <> v_org THEN
    RAISE EXCEPTION '審核項目不屬於目前的組織' USING ERRCODE = '42501';
  END IF;
  IF v_c.status <> 'open' THEN
    RETURN QUERY SELECT 'already_decided'::text, 0, 0;
    RETURN;
  END IF;

  PERFORM registry.ownership_key_lock(v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no);
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id AND r.type = 'leasing_authority' AND r.status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '審核項目不在待處理狀態' USING ERRCODE = '55000';
  END IF;
  SELECT n.* INTO v_node FROM org.ownership_nodes n WHERE n.id = v_c.later_node_id FOR UPDATE;
  IF NOT FOUND OR v_node.status <> 'pending_verification' THEN
    RAISE EXCEPTION '所有權節點不在待驗證狀態' USING ERRCODE = '55000';
  END IF;

  -- 1. 決定的內容。不能做就回，什麼都不寫
  SELECT a.* INTO v_a FROM registry.analyze_ownership_conflict(v_c.id, p_decision) a;
  IF v_a.verdict <> 'ok' THEN
    RETURN QUERY SELECT v_a.verdict, 0, 0;
    RETURN;
  END IF;
  IF p_decision = 'later_prevails' AND NOT coalesce(p_confirm_ownership_change, false) THEN
    RETURN QUERY SELECT 'needs_confirmation'::text, 0, 0;
    RETURN;
  END IF;
  v_need := jsonb_array_length(v_a.lapse);
  IF v_need > 0 AND (v_ids IS NULL OR jsonb_array_length(v_ids) < v_need) THEN
    RAISE EXCEPTION '失效通知的編號數量不得少於失效的節點數' USING ERRCODE = '55000';
  END IF;

  IF p_decision = 'later_rejected' THEN
    v_key_match := p_basis = 'holder_mismatch';
    v_holder_match := p_basis = 'key_mismatch';
  END IF;

  -- 2. 後來的一方：與一般判定相同的寫法
  INSERT INTO registry.ownership_decisions (
    id, item_id, org_id, node_id, submission_id, key_match, holder_match, outcome, holder_masked, reason, decided_by)
  VALUES (p_decision_id, p_item_id, v_org, v_node.id, v_c.later_submission_id, v_key_match, v_holder_match,
          CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
          v_c.later_holder_masked, btrim(p_reason), v_op);
  UPDATE org.ownership_nodes n
     SET status = CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
         key_match = v_key_match, holder_match = v_holder_match, holder_masked = v_c.later_holder_masked,
         checked_at = now(), updated_at = now(), status_changed_at = now()
   WHERE n.id = v_node.id;
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op,
         resolution = CASE WHEN p_decision = 'later_rejected' THEN 'mismatch' ELSE 'match' END
   WHERE r.id = p_item_id;
  PERFORM audit.append('rental_right.judge', 'ownership_node', v_node.id,
    jsonb_build_object('outcome', CASE WHEN p_decision = 'later_rejected' THEN 'failed' ELSE 'verified' END,
                       'key_match', v_key_match, 'holder_match', v_holder_match));
  SELECT p.id INTO v_property
    FROM registry.rental_units u
    JOIN org.properties p ON p.rental_unit_id = u.id
   WHERE u.anchor_id = v_node.anchor_id
   ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
   LIMIT 1;
  INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
  VALUES (p_later_notice ->> 'id', v_org, p_later_notice ->> 'kind', p_later_notice ->> 'title', p_later_notice ->> 'body',
          CASE WHEN v_property IS NULL THEN NULL ELSE '/properties/' || v_property END);

  -- 3. 失效的節點。依節點 ID 排序。暫時進入它的組織（補一筆 operator.access，工單號只含它自己的節點 ID），用完還原
  FOR v_p IN
    SELECT e ->> 'node_id' AS lapse_node, e ->> 'org_id' AS lapse_org, e ->> 'anchor_id' AS lapse_anchor
      FROM jsonb_array_elements(v_a.lapse) e ORDER BY e ->> 'node_id'
  LOOP
    PERFORM set_config('app.org_id', v_p.lapse_org, true);
    PERFORM set_config('app.ticket_id', 'desk:lapse:' || v_p.lapse_node, true);
    PERFORM audit.record_operator_access();

    v_cases := v_cases + (
      SELECT count(*)::integer FROM org.cases cs
       WHERE cs.rental_unit_id IN (SELECT u.id FROM registry.rental_units u WHERE u.anchor_id = v_p.lapse_anchor)
         AND cs.state NOT IN ('closed', 'aborted', 'terminated', 'expired'));
    v_l_anchor := registry.lapse_ownership_node(v_p.lapse_node);
    PERFORM audit.append('rental_right.revoke', 'ownership_node', v_p.lapse_node, jsonb_build_object('outcome', 'lapsed'));
    v_l_property := NULL;
    SELECT p.id INTO v_l_property
      FROM registry.rental_units u
      JOIN org.properties p ON p.rental_unit_id = u.id
     WHERE u.anchor_id = v_l_anchor
     ORDER BY (p.archived_at IS NOT NULL), u.suffix, p.id
     LIMIT 1;
    v_lapsed := v_lapsed + 1;
    INSERT INTO org.notifications (id, org_id, kind, title, body, link_path)
    VALUES (v_ids ->> (v_lapsed - 1), v_p.lapse_org, p_earlier_notice ->> 'kind', p_earlier_notice ->> 'title', p_earlier_notice ->> 'body',
            CASE WHEN v_l_property IS NULL THEN NULL ELSE '/properties/' || v_l_property END);

    PERFORM set_config('app.org_id', v_org, true);
    PERFORM set_config('app.ticket_id', v_ticket, true);
  END LOOP;

  -- 4. 個案轉已決定。必須在寫 verified_ownership_keys 的並存標記之前：觸發器要看到「並存」的決定。已決定的個案不再改
  UPDATE registry.ownership_conflicts c
     SET status = 'decided', decision = p_decision, decision_basis = p_basis, decision_reason = btrim(p_reason),
         affected_case_count = v_cases, decided_by = v_op, decided_at = now()
   WHERE c.id = v_c.id;

  -- 5. 已驗證的鍵、對應與所有權部
  IF v_a.branch <> 'reject' THEN
    -- 後來的一方的錨點併入存續的錨點（沿合併鏈走到最後）。被合併的 ID 持續有效。不轉租賃單位
    v_survivor := v_a.survivor_anchor_id;
    PERFORM registry.merge_anchor_into_survivor(v_node.anchor_id, v_survivor);
  END IF;

  IF v_a.branch = 'legacy' THEN
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no);

  ELSIF v_a.branch = 'coexist_legacy' THEN
    -- 這個鍵上還沒有標記的列（第一次並存時只有先前的一方）標成這次的決定；已在並存群組內的列保持原標記
    UPDATE registry.verified_ownership_keys v SET coexist_conflict_id = v_c.id
     WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
       AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
       AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_conflict_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no, v_c.id);

  ELSIF v_a.branch IN ('same_row', 'coexist_link') THEN
    -- 申請人取得既有所有權部的那一列。還有別人在這個鍵上時，先補標記，再寫自己的列，不經唯一索引（與規則 2 相同）
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> v_node.id
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no
    ) THEN
      UPDATE registry.verified_ownership_keys v SET coexist_roster_id = v_a.roster_id
       WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
      v_marker := v_a.roster_id;
    ELSE
      v_marker := NULL;
    END IF;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no, v_marker);
    SELECT d.roster INTO v_draft FROM registry.ownership_roster_drafts d WHERE d.conflict_id = v_c.id;
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, printed_on)
    VALUES (v_a.roster_id, v_a.row_no, v_org, v_node.id, (v_draft ->> 'printed_on')::date);

  ELSIF v_a.branch = 'change' THEN
    -- 草稿成為新的所有權部，記在存續的錨點。草稿原樣傳入，不挑欄位
    SELECT d.roster INTO v_draft FROM registry.ownership_roster_drafts d WHERE d.conflict_id = v_c.id;
    PERFORM registry.record_ownership_roster(p_decision_id, v_survivor, v_node.id, v_org, v_c.later_submission_id, v_draft, v_op, true);
    -- 留下來的共有人：對應帶到新的所有權部，標成 carried。他讀到新的所有權部，列印日期回 NULL
    INSERT INTO registry.ownership_roster_links (roster_id, row_no, org_id, node_id, carried)
    SELECT p_decision_id, (e ->> 'new_row')::integer, e ->> 'org_id', e ->> 'node_id', true
      FROM jsonb_array_elements(v_a.carry) e;
    IF EXISTS (
      SELECT 1 FROM registry.verified_ownership_keys v
       WHERE v.node_id <> v_node.id
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no
    ) THEN
      UPDATE registry.verified_ownership_keys v SET coexist_roster_id = p_decision_id
       WHERE v.coexist_conflict_id IS NULL AND v.coexist_roster_id IS NULL
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
      v_marker := p_decision_id;
    ELSE
      v_marker := NULL;
    END IF;
    INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no, coexist_roster_id)
    VALUES (v_node.id, v_org, v_node.anchor_id, v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no, v_marker);
  END IF;

  -- 6. 平台鏈：一筆決定事件。只記決定與失效的節點數，不記組織名稱
  PERFORM audit.append_platform_ownership_conflict(
    'ownership.conflict.decide', v_op, v_c.id,
    jsonb_build_object('item_id', p_item_id, 'decision', p_decision, 'later_org_id', v_org, 'earlier_org_id', v_c.earlier_org_id,
                       'affected_case_count', v_cases, 'lapsed_node_count', v_lapsed));
  RETURN QUERY SELECT p_decision, v_cases, v_lapsed;
END
$$;
REVOKE ALL ON FUNCTION registry.decide_ownership_conflict(text, text, text, text, text, jsonb, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.decide_ownership_conflict(text, text, text, text, text, jsonb, jsonb, boolean) TO app_rw;

-- 決定的預覽
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator），與 preview_ownership_outcome 相同。
--   業者與其他組織成員呼叫會被拒（42501）。在登錄方的組織脈絡也會被拒，所以不會在登錄方的鏈寫存取事件。
-- 輸入：項目編號與決定。回 jsonb：
--   NULL                      項目沒有個案。
--   { "decision", "status": "decided" }   個案已決定。
--   { "decision", "status": "open", "allowed": 是否能做, "block_code": 不能做時的錯誤碼，否則 NULL,
--     "branch": 資料動作的種類（見 analyze_ownership_conflict）或 NULL,
--     "needs_confirmation": 是否需要第二道確認（只有後來的成立）,
--     "lapsing_org_count": 失效的節點數, "active_case_count": 這些組織進行中的案件總數 }
-- 兩個數字只在後來的成立時不是 0。只有總數，沒有任何組織、案件、節點的 ID 或名稱。算案件數要讀別的組織的案件：
--   暫時切換 app.org_id 逐一讀（依節點 ID 排序），用完還原。不寫任何表，不寫任何鏈。
-- 取同一個鍵的建議鎖，讓預覽與同時進行的決定排隊。結果只代表現在。決定時在鎖內重算，以那一次為準。
-- 取鎖的順序：進入時的平台鏈存取事件，再鎖一次平台鏈（已持有），再取鍵。
CREATE FUNCTION registry.preview_ownership_conflict(p_item_id text, p_decision text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op     text := registry.assert_operator();
  v_here   text := nullif(current_setting('app.org_id', true), '');
  v_c      registry.ownership_conflicts;
  v_a      record;
  v_p      record;
  v_orgs   integer := 0;
  v_cases  integer := 0;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('later_prevails', 'later_rejected', 'coexist') THEN
    RAISE EXCEPTION '預覽需要三種決定之一' USING ERRCODE = '22023';
  END IF;
  PERFORM audit.lock_platform_chain();
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_c.status <> 'open' THEN
    RETURN jsonb_build_object('decision', p_decision, 'status', 'decided');
  END IF;
  PERFORM registry.ownership_key_lock(v_c.city_code, v_c.town_code, v_c.section_code, v_c.building_no, v_c.sub_no);
  SELECT a.* INTO v_a FROM registry.analyze_ownership_conflict(v_c.id, p_decision) a;
  IF v_a.verdict <> 'ok' THEN
    RETURN jsonb_build_object('decision', p_decision, 'status', 'open', 'allowed', false, 'block_code', v_a.verdict, 'branch', NULL,
                              'needs_confirmation', false, 'lapsing_org_count', 0, 'active_case_count', 0);
  END IF;

  FOR v_p IN
    SELECT e ->> 'org_id' AS lapse_org, e ->> 'anchor_id' AS lapse_anchor
      FROM jsonb_array_elements(v_a.lapse) e ORDER BY e ->> 'node_id'
  LOOP
    v_orgs := v_orgs + 1;
    PERFORM set_config('app.org_id', v_p.lapse_org, true);
    v_cases := v_cases + (
      SELECT count(*)::integer FROM org.cases cs
       WHERE cs.rental_unit_id IN (SELECT u.id FROM registry.rental_units u WHERE u.anchor_id = v_p.lapse_anchor)
         AND cs.state NOT IN ('closed', 'aborted', 'terminated', 'expired'));
  END LOOP;
  PERFORM set_config('app.org_id', coalesce(v_here, ''), true);
  RETURN jsonb_build_object('decision', p_decision, 'status', 'open', 'allowed', true, 'block_code', NULL, 'branch', v_a.branch,
                            'needs_confirmation', p_decision = 'later_prevails', 'lapsing_org_count', v_orgs, 'active_case_count', v_cases);
END
$$;
REVOKE ALL ON FUNCTION registry.preview_ownership_conflict(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.preview_ownership_conflict(text, text) TO app_rw;

-- 營運者讀衝突個案
-- 誰能呼叫：app_rw，且必須是平台營運者在平台組織的脈絡（registry.assert_operator）。
-- 回傳（jsonb）：個案狀態與決定、雙方的組織 ID 與名稱、節點 ID、送件 ID、遮罩的登記名義人、先前一方通過核對的時間、
--   鍵與段名、全部聯絡紀錄。項目沒有個案時回 NULL。
-- 只回判定所需的欄位：不含主張的所有權人、信託資料、檔案的 key 與 SHA-256，也不讀組織表。
--   取得時間與原檔各自經組織脈絡取得（org.read_ownership_file，每次各寫一筆稽核到該組織的鏈）。
-- 多回四個欄位，給審核台決定前判斷用：
--   open_reason            個案為什麼開（OPEN_REASONS 六種之一）。舊個案是 NULL（顯示「未記錄」）。
--   earlier_live_count     別的組織現在有幾個已驗證的節點（同一個鍵）。
--   unlinked_live_count    其中在最新所有權部沒有任何對應的有幾個（例如舊的並存決定）。
--   existing_roster        先前一方的存續錨點上列印日期最新的所有權部：{ printed_on, ownership_type, rows }。沒有或存續錨點不是剛好一個時是 NULL。
--                          每一列 { row_no, registration_seq, holder_masked, share_num, share_den, share_presumed, link }。
--                          link 是 live（對應的節點現在已驗證）、lapsed（對應還在，但節點已失效）或 NULL（沒有對應）。
--                          不回任何組織或節點的 ID 或名稱。
-- 誰能呼叫：app_rw，而且必須是平台營運者在平台組織的脈絡（assert_operator）。不讀組織表。
CREATE FUNCTION registry.ownership_conflict_detail(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, registry, pg_temp
AS $$
DECLARE
  v_c         registry.ownership_conflicts;
  v_survivors text[];
  v_r         registry.ownership_rosters;
  v_roster    jsonb := NULL;
  v_live      integer;
  v_unlinked  integer := 0;
BEGIN
  PERFORM registry.assert_operator();
  SELECT c.* INTO v_c FROM registry.ownership_conflicts c WHERE c.item_id = p_item_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::integer, array_agg(DISTINCT registry.anchor_survivor(v.anchor_id)) INTO v_live, v_survivors
    FROM registry.verified_ownership_keys v
   WHERE v.org_id <> v_c.later_org_id
     AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
     AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no;
  IF coalesce(array_length(v_survivors, 1), 0) = 1 THEN
    SELECT r.* INTO v_r
      FROM registry.ownership_rosters r
     WHERE r.anchor_id = v_survivors[1]
     ORDER BY r.printed_on DESC, r.recorded_at DESC, r.id DESC
     LIMIT 1;
    IF FOUND THEN
      SELECT jsonb_build_object(
               'printed_on', v_r.printed_on, 'ownership_type', v_r.ownership_type,
               'rows', coalesce(jsonb_agg(jsonb_build_object(
                         'row_no', w.row_no, 'registration_seq', w.registration_seq, 'holder_masked', w.holder_masked,
                         'share_num', w.share_num, 'share_den', w.share_den, 'share_presumed', w.share_presumed,
                         'link', CASE
                                   WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                                                  JOIN registry.verified_ownership_keys v ON v.node_id = k.node_id
                                                 WHERE k.roster_id = w.roster_id AND k.row_no = w.row_no) THEN 'live'
                                   WHEN EXISTS (SELECT 1 FROM registry.ownership_roster_links k
                                                 WHERE k.roster_id = w.roster_id AND k.row_no = w.row_no) THEN 'lapsed'
                                   ELSE NULL END) ORDER BY w.row_no), '[]'::jsonb))
        INTO v_roster
        FROM registry.ownership_roster_rows w WHERE w.roster_id = v_r.id;
      SELECT count(*)::integer INTO v_unlinked
        FROM registry.verified_ownership_keys v
       WHERE v.org_id <> v_c.later_org_id
         AND v.city_code = v_c.city_code AND v.town_code = v_c.town_code AND v.section_code = v_c.section_code
         AND v.building_no = v_c.building_no AND v.sub_no = v_c.sub_no
         AND NOT EXISTS (SELECT 1 FROM registry.ownership_roster_links k WHERE k.roster_id = v_r.id AND k.node_id = v.node_id);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'id', v_c.id, 'item_id', v_c.item_id, 'status', v_c.status, 'created_at', v_c.created_at,
    'decision', v_c.decision, 'decision_basis', v_c.decision_basis, 'decision_reason', v_c.decision_reason,
    'affected_case_count', v_c.affected_case_count, 'decided_by', v_c.decided_by, 'decided_at', v_c.decided_at,
    'open_reason', v_c.open_reason, 'earlier_live_count', v_live, 'unlinked_live_count', v_unlinked, 'existing_roster', v_roster,
    'claimed_key', jsonb_build_object(
      'city_code', v_c.city_code, 'town_code', v_c.town_code, 'section_code', v_c.section_code,
      'building_no', v_c.building_no, 'sub_no', v_c.sub_no),
    'later', jsonb_build_object(
      'org_id', v_c.later_org_id, 'org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_c.later_org_id),
      'node_id', v_c.later_node_id, 'submission_id', v_c.later_submission_id, 'holder_masked', v_c.later_holder_masked),
    'earlier', jsonb_build_object(
      'org_id', v_c.earlier_org_id, 'org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_c.earlier_org_id),
      'node_id', v_c.earlier_node_id, 'submission_id', v_c.earlier_submission_id, 'holder_masked', v_c.earlier_holder_masked,
      'verified_at', v_c.earlier_verified_at),
    'contacts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', k.id, 'target', k.target, 'channel', k.channel, 'outcome', k.outcome,
               'contacted_at', k.contacted_at, 'recorded_by', k.recorded_by, 'recorded_at', k.recorded_at)
             ORDER BY k.contacted_at, k.id)
        FROM registry.ownership_contacts k WHERE k.conflict_id = v_c.id), '[]'::jsonb));
END
$$;
REVOKE ALL ON FUNCTION registry.ownership_conflict_detail(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.ownership_conflict_detail(text) TO app_rw;
