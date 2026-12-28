-- 業者註冊之後，自己看得到與做得到的事，不因為統編有沒有被別的組織登錄而不同
--
-- 統編已被別的組織登錄時，註冊改送認領（registry.claim_practice_entity），這個組織還沒有執業主體列。ADR-0012 決議 8 要求回應不區分兩者，
-- ADR-0022 決議 4 要求不替認領方建執業主體。過去幾處直接看「有沒有執業主體列」，或把認領的結案寫到所有業別，兩者因此不同。改法：
--   1. 任職記下「由哪個組織登錄」（practitioner_employments.org_id）。自家的任職一律用這一欄查，不用執業主體查。
--      認領中的組織也能登錄任職：entity_id 先是空的，歸屬改給它時才掛上。還沒有執業主體的任職不能是已驗證（CHECK）。
--      一般登錄者一註冊就能登錄證書與任職，這件事不變。
--   2. 認領的結案只算在結案前送出、還沒有結論的業別上。平台內部的判定理由和寫給申請人的說明分開存，申請人只看得到後者。
--   3. 改歸屬時，前一家的業別狀態、判定與人員不帶給新的登錄方。
--   4. 公司或商號，看組織自己申報的種類（registry.declared_entity_type）。
--
-- 前一版程式還在服務時先跑這支：函式的名稱、參數與回傳的欄位都相容。resolve_entity_claim 多一個有預設值的參數，前一版的呼叫照常運作。

-- ============================================================================
-- 欄位

-- 由哪個組織登錄。空值只有一種：歸屬改過，而這筆是改歸屬之前登錄的，已經查不到當時的組織，所以不在任何組織的清單上出現。
ALTER TABLE registry.practitioner_employments
  ADD COLUMN org_id text REFERENCES control.orgs (id);

UPDATE registry.practitioner_employments m
   SET org_id = e.org_id
  FROM registry.practice_entities e
 WHERE e.id = m.entity_id
   AND NOT EXISTS (
     SELECT 1 FROM registry.review_items r
      WHERE r.type = 'entity_claim' AND r.subject_id = e.id AND r.resolution = 'claim_to_claimant' AND r.resolved_at > m.created_at);

ALTER TABLE registry.practitioner_employments
  ALTER COLUMN entity_id DROP NOT NULL,
  ADD CONSTRAINT employments_entity_or_claiming_org CHECK (entity_id IS NOT NULL OR (org_id IS NOT NULL AND state <> 'verified'));

CREATE INDEX employments_org ON registry.practitioner_employments (org_id);

-- 同一個人在同一個認領中的組織，同時只有一筆未結束的任職（有執業主體的由 employments_one_live 管）
CREATE UNIQUE INDEX employments_one_live_claiming ON registry.practitioner_employments (practitioner_id, org_id)
  WHERE state <> 'lapsed' AND entity_id IS NULL;

-- 沒有寫登錄組織的新任職，取執業主體現在的組織。誰能呼叫：只有觸發器。
CREATE FUNCTION registry.fill_employment_org() RETURNS trigger
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
BEGIN
  IF NEW.org_id IS NULL AND NEW.entity_id IS NOT NULL THEN
    SELECT e.org_id INTO NEW.org_id FROM registry.practice_entities e WHERE e.id = NEW.entity_id;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION registry.fill_employment_org() FROM PUBLIC;
CREATE TRIGGER employments_fill_org BEFORE INSERT ON registry.practitioner_employments
  FOR EACH ROW EXECUTE FUNCTION registry.fill_employment_org();

-- declared：現在的登錄方申報過這個業別。改歸屬之後，前一家有而新的登錄方沒有申報的業別是 false，新的登錄方看不到，送件時和第一次申請相同。
-- checks_from：只算這個時間之後的核對。改歸屬時設成當下，前一家的判定不會給新的登錄方看到，也不必改動送件時間。
ALTER TABLE registry.practice_licenses
  ADD COLUMN declared boolean NOT NULL DEFAULT true,
  ADD COLUMN checks_from timestamptz;

-- 既有資料：改過歸屬、新的登錄方還沒送件的業別，回到「還沒送件」，不留前一家的失效
UPDATE registry.practice_licenses l
   SET state = 'pending',
       declared = (c.payload -> 'kinds') ? l.kind,
       checks_from = c.resolved_at
  FROM (
    SELECT DISTINCT ON (r.subject_id) r.subject_id, r.payload, r.resolved_at
      FROM registry.review_items r
     WHERE r.type = 'entity_claim' AND r.resolution = 'claim_to_claimant'
     ORDER BY r.subject_id, r.resolved_at DESC, r.id DESC
  ) c
 WHERE l.entity_id = c.subject_id AND l.permit_no IS NULL AND l.submitted_at IS NULL AND l.state <> 'verified';

-- ============================================================================
-- 內部函式（只有定義者函式能呼叫）

-- 組織自己申報的執業主體種類（company 或 firm）。沒有申報過是 NULL。
CREATE FUNCTION registry.declared_entity_type(p_org_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT coalesce(
    (SELECT e.entity_type FROM registry.practice_entities e WHERE e.org_id = p_org_id),
    (SELECT r.payload ->> 'entity_type' FROM registry.review_items r
      WHERE r.type = 'entity_claim' AND r.payload ->> 'claimant_org_id' = p_org_id
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1))
$$;
REVOKE ALL ON FUNCTION registry.declared_entity_type(text) FROM PUBLIC;

-- 組織自己申報的執業主體名稱。給審核台顯示認領中的任職。
CREATE FUNCTION registry.declared_entity_name(p_org_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT coalesce(
    (SELECT e.name FROM registry.practice_entities e WHERE e.org_id = p_org_id),
    (SELECT r.payload ->> 'name' FROM registry.review_items r
      WHERE r.type = 'entity_claim' AND r.payload ->> 'claimant_org_id' = p_org_id
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1))
$$;
REVOKE ALL ON FUNCTION registry.declared_entity_name(text) FROM PUBLIC;

-- 認領方在某個時間送出的業別，第一次得到的結論：送件之後第一次「維持原登錄者」的結案。還沒有結論時沒有列。
-- note 是寫給申請人的說明。沒有另外寫的（前一版程式結的案）給固定的一句，不給平台內部的判定理由。
CREATE FUNCTION registry.claim_outcome(p_org_id text, p_submitted_at timestamptz)
RETURNS TABLE (note text, decided_at timestamptz)
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT coalesce(r.payload ->> 'applicant_note', '送件的資料需要補正，請確認內容後重新送件'), r.resolved_at
    FROM registry.review_items r
   WHERE r.type = 'entity_claim' AND r.payload ->> 'claimant_org_id' = p_org_id
     AND r.resolution = 'claim_keep_registrant' AND r.resolved_at >= p_submitted_at
   ORDER BY r.resolved_at, r.id LIMIT 1
$$;
REVOKE ALL ON FUNCTION registry.claim_outcome(text, timestamptz) FROM PUBLIC;

-- 認領中的組織送件或登錄任職前，先等進行中的判定結束，再看自己有沒有執業主體。
-- 不等的話，送件或任職會寫在剛結案的認領上，沒有人看得到。
-- 同一個組織的送件排成一列：結案後同時重送兩個業別，只會有一筆新的認領項目。
CREATE FUNCTION registry.lock_open_claim(p_org_id text) RETURNS void
LANGUAGE plpgsql
SET search_path = registry, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('registry.practice_registration:' || p_org_id, 0));
  PERFORM 1 FROM registry.review_items r
    WHERE r.type = 'entity_claim' AND r.status = 'open' AND r.payload ->> 'claimant_org_id' = p_org_id
    FOR UPDATE;
END
$$;
REVOKE ALL ON FUNCTION registry.lock_open_claim(text) FROM PUBLIC;

-- 核對日：臺北時間的那一天零點。一次結案會同時處理認領方的多個業別，時間完全相同；只給到日，看不出是不是同一次。
CREATE FUNCTION registry.check_day(p_at timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT date_trunc('day', p_at AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
$$;
REVOKE ALL ON FUNCTION registry.check_day(timestamptz) FROM PUBLIC;

-- ============================================================================
-- 執業主體端

-- 和 0020 相同，另外：認領方逐個業別看結論，不看整個認領項目；只列現在的登錄方申報過的業別；核對時間只給到日。
CREATE OR REPLACE FUNCTION registry.my_registration()
RETURNS TABLE (
  tax_id          text,
  name            text,
  entity_type     text,
  kind            text,
  license_id      text,
  state           text,
  permit_no       text,
  phase           text,
  last_result     text,
  last_note       text,
  last_checked_at timestamptz,
  submitted_at    timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_entity text;
  v_claim  registry.review_items;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.my_registration 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT e.id INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  IF v_entity IS NOT NULL THEN
    RETURN QUERY
    SELECT e.tax_id, e.name, e.entity_type, l.kind, l.id, l.state, l.permit_no,
           CASE
             WHEN l.state = 'verified' THEN 'verified'
             WHEN l.state = 'lapsed' THEN 'lapsed'
             WHEN l.permit_no IS NULL THEN 'not_submitted'
             WHEN EXISTS (SELECT 1 FROM registry.review_items r
                           WHERE r.type = 'license' AND r.subject_id = l.id AND r.status = 'open') THEN 'awaiting_review'
             WHEN c.result IS NOT NULL AND c.result <> 'match' THEN 'needs_resubmission'
             ELSE 'awaiting_review'
           END,
           c.result,
           CASE WHEN c.result <> 'match' THEN c.note END,
           registry.check_day(c.checked_at),
           l.submitted_at
      FROM registry.practice_entities e
      JOIN registry.practice_licenses l ON l.entity_id = e.id
      LEFT JOIN LATERAL (
        -- 只算目前這一次送件之後的核對。改歸屬後，原登錄者時期的判定理由不得讓認領方看到
        SELECT k.result, k.note, k.checked_at FROM registry.credential_checks k
         WHERE k.subject_type = 'license' AND k.subject_id = l.id
           AND l.submitted_at IS NOT NULL AND k.checked_at >= greatest(l.submitted_at, l.checks_from)
         ORDER BY k.checked_at DESC, k.id DESC LIMIT 1
      ) k ON true
      -- 改歸屬之前已經有結論、還沒補件的業別，維持待補件。沒有認領過的組織這裡沒有列
      LEFT JOIN LATERAL registry.claim_outcome(v_org, l.submitted_at) o ON k.result IS NULL AND l.permit_no IS NOT NULL
      CROSS JOIN LATERAL (
        SELECT coalesce(k.result, CASE WHEN o.decided_at IS NOT NULL THEN 'mismatch' END) AS result,
               coalesce(k.note, o.note) AS note, coalesce(k.checked_at, o.decided_at) AS checked_at
      ) c
     WHERE e.id = v_entity AND l.declared
     ORDER BY l.kind;
    RETURN;
  END IF;

  SELECT r.* INTO v_claim FROM registry.review_items r
   WHERE r.type = 'entity_claim' AND r.payload ->> 'claimant_org_id' = v_org
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
  IF v_claim.id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v_claim.payload ->> 'tax_id', v_claim.payload ->> 'name', v_claim.payload ->> 'entity_type',
         k.kind, NULL::text, 'pending'::text,
         s.permit_no,
         CASE
           WHEN s.submitted_at IS NULL THEN 'not_submitted'
           WHEN o.decided_at IS NULL THEN 'awaiting_review'
           ELSE 'needs_resubmission'
         END,
         CASE WHEN o.decided_at IS NOT NULL THEN 'mismatch' END,
         o.note,
         registry.check_day(o.decided_at),
         s.submitted_at
    FROM jsonb_array_elements_text(v_claim.payload -> 'kinds') AS k(kind)
    CROSS JOIN LATERAL (
      SELECT v_claim.payload -> 'submissions' -> k.kind ->> 'permit_no' AS permit_no,
             (v_claim.payload -> 'submissions' -> k.kind ->> 'submitted_at')::timestamptz AS submitted_at
    ) s
    LEFT JOIN LATERAL registry.claim_outcome(v_org, s.submitted_at) o ON true
   ORDER BY k.kind;
END
$$;

-- 和 0020 相同，另外認得沒有申報過的業別；重新認領時不帶上一次的結論。
CREATE OR REPLACE FUNCTION registry.submit_license(
  p_kind           text,
  p_permit_no      text,
  p_license_id     text,
  p_item_id        text,
  p_expected_state text,
  p_new_state      text
)
RETURNS TABLE (subject_type text, subject_id text, item_id text, state text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org        text := nullif(current_setting('app.org_id', true), '');
  v_entity     registry.practice_entities;
  v_license    registry.practice_licenses;
  v_claim      registry.review_items;
  v_open_item  text;
  v_item       text;
  v_kinds      jsonb;
  v_permit     text := btrim(coalesce(p_permit_no, ''));
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.submit_license 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_org AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION '只有執業主體組織能送件' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('management', 'master_lease', 'brokerage') THEN
    RAISE EXCEPTION '業別不合法：%', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_new_state IS NULL THEN
    RAISE EXCEPTION '下一狀態不得為空' USING ERRCODE = '22004';
  END IF;
  IF v_permit = '' THEN
    RAISE EXCEPTION '許可或登記證字號不得為空' USING ERRCODE = '22023';
  END IF;
  IF p_new_state <> 'pending' OR p_expected_state IS NOT NULL AND p_expected_state NOT IN ('pending', 'lapsed') THEN
    RAISE EXCEPTION '送件只能把業別轉成 pending，來源只能是無、pending 或 lapsed' USING ERRCODE = '22023';
  END IF;

  PERFORM registry.lock_open_claim(v_org);
  SELECT e.* INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  IF v_entity.id IS NOT NULL THEN
    SELECT l.* INTO v_license FROM registry.practice_licenses l
     WHERE l.entity_id = v_entity.id AND l.kind = p_kind FOR UPDATE;
    IF v_license.id IS NOT NULL THEN
      -- 沒有申報過的業別（改歸屬前留下的）對這個組織來說不存在，和第一次申請相同
      IF (CASE WHEN v_license.declared THEN v_license.state END) IS DISTINCT FROM p_expected_state THEN
        RAISE EXCEPTION '業別的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
      END IF;
      UPDATE registry.practice_licenses l
         SET permit_no = v_permit, submitted_at = now(), state = p_new_state, declared = true, updated_at = now()
       WHERE l.id = v_license.id;
    ELSE
      IF p_expected_state IS NOT NULL THEN
        RAISE EXCEPTION '業別的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
      END IF;
      INSERT INTO registry.practice_licenses (id, entity_id, kind, state, permit_no, submitted_at)
      VALUES (p_license_id, v_entity.id, p_kind, p_new_state, v_permit, now());
      v_license.id := p_license_id;
    END IF;

    -- 同一個業別同時只有一個待核對項目。MIL-106 登錄時已排了一筆，送件時把等待時間的起點移到現在
    SELECT r.id INTO v_open_item FROM registry.review_items r
     WHERE r.type = 'license' AND r.subject_id = v_license.id AND r.status = 'open' LIMIT 1 FOR UPDATE;
    IF v_open_item IS NOT NULL THEN
      UPDATE registry.review_items r
         SET created_at = now(), payload = r.payload || jsonb_build_object('kind', p_kind)
       WHERE r.id = v_open_item;
      v_item := v_open_item;
    ELSE
      INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
      VALUES (p_item_id, 'license', 'license', v_license.id, jsonb_build_object('kind', p_kind));
      v_item := p_item_id;
    END IF;
    RETURN QUERY SELECT 'license'::text, v_license.id, v_item, p_new_state;
    RETURN;
  END IF;

  -- 認領方：沒有 practice_entities 列。送件內容記在認領項目裡，營運者判定歸屬時一併看
  IF p_expected_state IS NOT NULL AND p_expected_state <> 'pending' THEN
    RAISE EXCEPTION '業別的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
  END IF;
  SELECT r.* INTO v_claim FROM registry.review_items r
   WHERE r.type = 'entity_claim' AND r.payload ->> 'claimant_org_id' = v_org
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1 FOR UPDATE;
  IF v_claim.id IS NULL THEN
    RAISE EXCEPTION '這個組織沒有執業主體登錄' USING ERRCODE = '42501';
  END IF;

  v_kinds := v_claim.payload -> 'kinds';
  IF NOT (v_kinds ? p_kind) THEN
    v_kinds := v_kinds || to_jsonb(p_kind);
  END IF;

  IF v_claim.status = 'open' THEN
    UPDATE registry.review_items r
       SET payload = jsonb_set(
             jsonb_set(r.payload || jsonb_build_object('submissions', coalesce(r.payload -> 'submissions', '{}'::jsonb)), '{kinds}', v_kinds),
             ARRAY['submissions', p_kind],
             jsonb_build_object('permit_no', v_permit, 'submitted_at', clock_timestamp()),
             true)
     WHERE r.id = v_claim.id;
    v_item := v_claim.id;
  ELSE
    -- 上一次判定不通過，重新送件就是一筆新的認領項目
    INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
    VALUES (
      p_item_id, 'entity_claim', 'entity', v_claim.subject_id,
      jsonb_set(
        jsonb_set((v_claim.payload - 'resolution_note' - 'applicant_note' - 'decided_kinds') || jsonb_build_object('submissions', coalesce(v_claim.payload -> 'submissions', '{}'::jsonb)), '{kinds}', v_kinds),
        ARRAY['submissions', p_kind],
        jsonb_build_object('permit_no', v_permit, 'submitted_at', clock_timestamp()),
        true)
    );
    v_item := p_item_id;
  END IF;
  RETURN QUERY SELECT 'claim'::text, v_item, v_item, 'pending'::text;
END
$$;

-- 和 0025 相同，另外不列沒有申報過的業別。
CREATE OR REPLACE FUNCTION registry.list_practice_entities(p_license_kind text DEFAULT NULL)
RETURNS TABLE (entity_id text, name text, license_kinds text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_is_op boolean := nullif(current_setting('app.operator_id', true), '') IS NOT NULL;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'registry.list_practice_entities 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_license_kind IS NOT NULL AND p_license_kind NOT IN ('management', 'master_lease', 'brokerage') THEN
    RAISE EXCEPTION '不認得的業別：%', p_license_kind USING ERRCODE = '22023';
  END IF;
  IF v_is_op THEN
    PERFORM registry.assert_operator();
    RETURN QUERY
    SELECT e.id, e.name,
           coalesce((SELECT array_agg(l.kind ORDER BY l.kind) FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.declared), '{}'::text[])
      FROM registry.practice_entities e
     WHERE EXISTS (
             SELECT 1 FROM registry.practice_licenses l
              WHERE l.entity_id = e.id AND l.state = 'verified'
                AND (p_license_kind IS NULL OR l.kind = p_license_kind))
     ORDER BY e.name, e.id
     LIMIT 500;
    RETURN;
  END IF;
  RETURN QUERY
  SELECT e.id, e.name,
         coalesce((SELECT array_agg(l.kind ORDER BY l.kind) FROM registry.practice_licenses l WHERE l.entity_id = e.id AND l.declared), '{}'::text[])
    FROM registry.practice_entities e
   WHERE e.org_id = v_org
     AND (p_license_kind IS NULL
          OR EXISTS (
               SELECT 1 FROM registry.practice_licenses l
                WHERE l.entity_id = e.id AND l.state = 'verified' AND l.kind = p_license_kind))
   ORDER BY e.name, e.id
   LIMIT 500;
END
$$;

-- 和 0020 相同，另外不列沒有申報過的業別。
CREATE OR REPLACE FUNCTION registry.lookup_practice_entities(p_ids text[])
RETURNS TABLE (entity_id text, name text, kind text, state text)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF nullif(current_setting('app.org_id', true), '') IS NULL THEN
    RAISE EXCEPTION 'registry.lookup_practice_entities 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(p_ids, 1), 0) > 500 THEN
    RAISE EXCEPTION '一次最多查 500 個執業主體' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT e.id, e.name, l.kind, l.state
    FROM registry.practice_entities e
    LEFT JOIN registry.practice_licenses l ON l.entity_id = e.id AND l.declared
   WHERE e.id = ANY (p_ids)
   ORDER BY e.id, l.kind;
END
$$;

-- 和 0120 相同，只有公司的判斷改看申報的種類。
CREATE OR REPLACE FUNCTION registry.org_form_of(p_org_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT CASE
           WHEN o.org_form IS NOT NULL THEN o.org_form
           WHEN o.is_platform THEN NULL
           WHEN registry.declared_entity_type(o.id) = 'company' THEN 'corporate'
           ELSE 'individual'
         END
    FROM control.orgs o
   WHERE o.id = p_org_id
$$;

-- 和 0120 相同，只有商號的判斷改看申報的種類。
CREATE OR REPLACE FUNCTION registry.convert_org_form(p_to text, p_name text DEFAULT NULL) RETURNS TABLE (outcome text, detail text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_name  text := nullif(btrim(p_name), '');
  v_row   control.orgs%ROWTYPE;
  v_from  text;
BEGIN
  IF v_org IS NULL OR v_party IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.convert_org_form 必須由組織成員呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
     WHERE m.org_id = v_org AND u.party_id = v_party AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION '只有組織的管理員能轉換組織型態' USING ERRCODE = '42501';
  END IF;

  IF p_to IS NULL OR p_to NOT IN ('individual', 'family', 'corporate') THEN
    RETURN QUERY SELECT 'invalid'::text, 'to_invalid'::text;
    RETURN;
  END IF;
  IF v_name IS NOT NULL AND (char_length(v_name) > 100 OR v_name ~ '[\x01-\x1f\x7f]') THEN
    RETURN QUERY SELECT 'invalid'::text, 'name_invalid'::text;
    RETURN;
  END IF;

  SELECT * INTO v_row FROM control.orgs WHERE id = v_org FOR UPDATE;
  IF v_row.is_platform THEN
    RETURN QUERY SELECT 'not_applicable'::text, NULL::text;
    RETURN;
  END IF;

  v_from := registry.org_form_of(v_org);
  IF v_from = 'corporate' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'corporate_locked'::text;
    RETURN;
  END IF;
  IF v_from = 'family' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'family_locked'::text;
    RETURN;
  END IF;
  IF p_to <> 'family' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'target_not_allowed'::text;
    RETURN;
  END IF;
  IF registry.declared_entity_type(v_org) = 'firm' THEN
    RETURN QUERY SELECT 'not_allowed'::text, 'firm_entity'::text;
    RETURN;
  END IF;

  UPDATE control.orgs SET org_form = 'family', name = coalesce(v_name, name) WHERE id = v_org;
  PERFORM audit.append('org_form.convert', 'org', v_org,
                       jsonb_build_object('from', v_from, 'to', 'family', 'name_changed', v_name IS NOT NULL AND v_name <> v_row.name));
  RETURN QUERY SELECT 'converted'::text, NULL::text;
END
$$;

-- 和 0319 相同，只有商號的判斷改看申報的種類。
CREATE OR REPLACE FUNCTION registry.default_movable_holders() RETURNS TABLE (titleholder_id text)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  IF registry.declared_entity_type(v_org) = 'firm' THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.titleholder_claims c WHERE c.org_id = v_org AND registry.titleholder_is_own(c.titleholder_id)
               AND registry.movable_holder_problem(c.titleholder_id) IS NOT NULL) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT q.titleholder_id
    FROM (
      SELECT DISTINCT ON (registry.titleholder_resolve(c.titleholder_id)) c.titleholder_id, c.claimed_at
        FROM registry.titleholder_claims c
       WHERE c.org_id = v_org AND registry.titleholder_is_own(c.titleholder_id)
       ORDER BY registry.titleholder_resolve(c.titleholder_id), c.claimed_at, c.titleholder_id
    ) q
   ORDER BY q.claimed_at, q.titleholder_id;
END
$$;

-- ============================================================================
-- 證書與任職

-- 和 0025 相同，另外任職用登錄組織查；entity_registered 認領中的組織也算。
CREATE OR REPLACE FUNCTION registry.my_practitioner() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_certs  jsonb;
  v_jobs   jsonb;
BEGIN
  IF v_org IS NULL OR v_party IS NULL THEN
    RAISE EXCEPTION 'registry.my_practitioner 必須在組織成員的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'certificate_kind', p.certificate_kind, 'cert_year', p.cert_year, 'cert_word', p.cert_word,
           'cert_serial', p.cert_serial, 'issued_on', p.issued_on, 'valid_until', p.valid_until, 'state', p.state,
           'phase', CASE
             WHEN p.state = 'verified' THEN 'verified'
             WHEN p.state = 'lapsed' THEN 'lapsed'
             WHEN EXISTS (SELECT 1 FROM registry.review_items r WHERE r.type = 'certificate' AND r.subject_id = p.id AND r.status = 'open') THEN 'awaiting_review'
             WHEN c.result IS NOT NULL AND c.result <> 'match' THEN 'needs_resubmission'
             ELSE 'awaiting_review' END,
           'last_result', c.result,
           'last_note', CASE WHEN c.result <> 'match' THEN c.note END,
           'last_checked_at', c.checked_at,
           'submitted_at', p.submitted_at) ORDER BY p.certificate_kind), '[]'::jsonb)
    INTO v_certs
    FROM registry.practitioners p
    LEFT JOIN LATERAL (
      SELECT k.result, k.note, k.checked_at FROM registry.credential_checks k
       WHERE k.subject_type = 'practitioner' AND k.subject_id = p.id AND k.checked_at >= p.submitted_at
       ORDER BY k.checked_at DESC, k.id DESC LIMIT 1
    ) c ON true
   WHERE p.party_id = v_party;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'practitioner_id', m.practitioner_id, 'certificate_kind', m.certificate_kind, 'state', m.state,
           'started_on', m.started_on, 'ended_on', m.ended_on,
           'phase', CASE
             WHEN m.state = 'verified' THEN 'verified'
             WHEN m.state = 'lapsed' THEN 'lapsed'
             WHEN EXISTS (SELECT 1 FROM registry.review_items r WHERE r.type = 'employment' AND r.subject_id = m.id AND r.status = 'open') THEN 'awaiting_review'
             WHEN c.result IS NOT NULL AND c.result <> 'match' THEN 'needs_resubmission'
             ELSE 'awaiting_review' END,
           'last_result', c.result,
           'last_note', CASE WHEN c.result <> 'match' THEN c.note END,
           'consent_required', m.consent_required,
           'consent_phase', CASE
             WHEN NOT m.consent_required THEN NULL
             WHEN m.consent_ended_at IS NOT NULL THEN 'ended'
             WHEN m.consent_verified_at IS NOT NULL THEN 'verified'
             WHEN EXISTS (SELECT 1 FROM registry.review_items r WHERE r.type = 'consent' AND r.subject_id = m.id AND r.status = 'open') THEN 'awaiting_review'
             WHEN cc.result IS NOT NULL AND cc.result <> 'match' THEN 'needs_resubmission'
             ELSE 'not_submitted' END,
           'consent_note', CASE WHEN cc.result <> 'match' AND m.consent_verified_at IS NULL THEN cc.note END,
           'consent_valid_until', m.consent_valid_until,
           'consented_by_entity', (m.consent_required AND m.consent_verified_at IS NOT NULL AND m.consent_ended_at IS NULL))
           ORDER BY m.created_at DESC, m.id DESC), '[]'::jsonb)
    INTO v_jobs
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id
    LEFT JOIN LATERAL (
      SELECT k.result, k.note FROM registry.credential_checks k
       WHERE k.subject_type = 'employment' AND k.subject_id = m.id AND coalesce(k.observed ->> 'document', '') <> 'consent_letter'
       ORDER BY k.checked_at DESC, k.id DESC LIMIT 1
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT k.result, k.note FROM registry.credential_checks k
       WHERE k.subject_type = 'employment' AND k.subject_id = m.id AND k.observed ->> 'document' = 'consent_letter'
       ORDER BY k.checked_at DESC, k.id DESC LIMIT 1
    ) cc ON true
   WHERE p.party_id = v_party AND m.org_id = v_org;

  RETURN jsonb_build_object('entity_registered', registry.org_has_practice_entity(v_org), 'certificates', v_certs, 'employments', v_jobs);
END
$$;

-- 和 0025 相同，另外任職用登錄組織查。
CREATE OR REPLACE FUNCTION registry.org_employments() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
  v_result jsonb;
BEGIN
  IF v_org IS NULL OR v_party IS NULL THEN
    RAISE EXCEPTION 'registry.org_employments 必須在組織成員的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id WHERE m.org_id = v_org AND u.party_id = v_party
  ) THEN
    RAISE EXCEPTION '呼叫者不是這個組織的成員' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'display_name', pa.display_name, 'certificate_kind', m.certificate_kind,
           'cert_year', p.cert_year, 'cert_word', p.cert_word, 'cert_serial', p.cert_serial,
           'state', m.state, 'started_on', m.started_on, 'ended_on', m.ended_on,
           'practitioner_state', p.state, 'valid_until', p.valid_until,
           'consent_required', m.consent_required,
           'consented_by_entity', (m.consent_required AND m.consent_verified_at IS NOT NULL AND m.consent_ended_at IS NULL),
           'is_self', (p.party_id = v_party))
           ORDER BY (m.state = 'lapsed'), m.started_on DESC, m.id), '[]'::jsonb)
    INTO v_result
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id
    JOIN control.parties pa ON pa.id = p.party_id
   WHERE m.org_id = v_org;
  RETURN v_result;
END
$$;

-- 和 0025 相同，另外這家的任職用登錄組織查，認領中的組織也做專任判定。
CREATE OR REPLACE FUNCTION registry.submit_practitioner(
  p_practitioner_id text,
  p_kind            text,
  p_year            text,
  p_word            text,
  p_serial          text,
  p_issued_on       date,
  p_valid_until     date,
  p_expected_state  text,
  p_new_state       text,
  p_item_id         text
)
RETURNS TABLE (practitioner_id text, item_id text, state text, outcome text, consent_required boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_party     text := registry.assert_practice_member();
  v_org       text := nullif(current_setting('app.org_id', true), '');
  v_entity    text;
  v_live      boolean := false;
  v_changed   boolean := false;
  v_verdict   text;
  v_notice    boolean := false;
  v_word      text := btrim(coalesce(p_word, ''));
  v_key       text;
  v_row       registry.practitioners;
  v_open_item text;
  v_item      text;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('rental_housing_manager', 'real_estate_broker', 'real_estate_sales_agent') THEN
    RAISE EXCEPTION '證書種類不合法：%', p_kind USING ERRCODE = '22023';
  END IF;
  IF p_year IS NULL OR p_year !~ '^[0-9]{2,4}$' OR v_word = '' OR p_serial IS NULL OR p_serial !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION '證號的年、字、號格式不合法' USING ERRCODE = '22023';
  END IF;
  IF p_issued_on IS NULL OR p_valid_until IS NULL OR p_valid_until <= p_issued_on THEN
    RAISE EXCEPTION '發證日與效期必填，且效期必須晚於發證日' USING ERRCODE = '22023';
  END IF;
  IF p_new_state IS NULL OR p_new_state <> 'pending' OR (p_expected_state IS NOT NULL AND p_expected_state NOT IN ('pending', 'lapsed')) THEN
    RAISE EXCEPTION '送件只能把證書轉成 pending，來源只能是無、pending 或 lapsed' USING ERRCODE = '22023';
  END IF;
  v_key := p_kind || ':' || p_year || ':' || v_word || ':' || p_serial;

  SELECT p.* INTO v_row FROM registry.practitioners p WHERE p.party_id = v_party AND p.certificate_kind = p_kind FOR UPDATE;
  IF v_row.id IS NULL THEN
    IF p_expected_state IS NOT NULL THEN
      RAISE EXCEPTION '證書的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
    END IF;
  ELSE
    IF v_row.state IS DISTINCT FROM p_expected_state THEN
      RAISE EXCEPTION '證書的狀態已被改動，請重新整理後再送件' USING ERRCODE = '40001';
    END IF;
    v_changed := v_row.certificate_key <> v_key;
    -- 已驗證的任職是以舊證號核對的，證號改了就不能沿用
    IF v_changed AND EXISTS (
      SELECT 1 FROM registry.practitioner_employments m WHERE m.practitioner_id = v_row.id AND m.state = 'verified'
    ) THEN
      RAISE EXCEPTION '還有已驗證的任職，不能更改證號' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- 專任判定（MIL-186、MIL-188）。在寫任何東西之前。被阻擋時回傳結果，不丟例外，讓應用程式的稽核事件跟著交易提交。
  -- 判定的時機：證號改變，或呼叫者目前執業主體還沒有未結束的任職（第一次登錄，或舊任職失效後換證）。
  SELECT e.id INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  IF v_row.id IS NOT NULL THEN
    v_live := EXISTS (
      SELECT 1 FROM registry.practitioner_employments m
       WHERE m.practitioner_id = v_row.id AND m.org_id = v_org AND m.state <> 'lapsed'
    );
  END IF;
  IF v_changed OR NOT v_live THEN
    v_verdict := registry.exclusivity_verdict(v_key, p_kind, v_entity);
    IF v_verdict = 'blocked' THEN
      RETURN QUERY SELECT NULL::text, NULL::text, NULL::text, 'blocked'::text, false;
      RETURN;
    END IF;
  END IF;

  IF v_row.id IS NULL THEN
    INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until)
    VALUES (p_practitioner_id, v_party, p_kind, p_year, v_word, p_serial, v_key, p_issued_on, p_valid_until);
    v_row.id := p_practitioner_id;
  ELSE
    UPDATE registry.practitioners p
       SET cert_year = p_year, cert_word = v_word, cert_serial = p_serial, certificate_key = v_key,
           issued_on = p_issued_on, valid_until = p_valid_until, state = 'pending', submitted_at = now(), updated_at = now()
     WHERE p.id = v_row.id;
  END IF;

  -- 證號改變後，待驗證任職的同意書要求跟著新證號的判定走。只有證號改變時才動。
  IF v_changed THEN
    IF v_verdict = 'consent_required' THEN
      WITH flagged AS (
        UPDATE registry.practitioner_employments m
           SET consent_required = true, updated_at = now()
         WHERE m.practitioner_id = v_row.id AND m.state = 'pending'
        RETURNING m.org_id
      )
      SELECT coalesce(bool_or(f.org_id = v_org), false) INTO v_notice FROM flagged f;
    ELSE
      UPDATE registry.practitioner_employments m
         SET consent_required = false, updated_at = now()
       WHERE m.practitioner_id = v_row.id AND m.org_id = v_org AND m.state = 'pending'
         AND m.consent_required AND m.consent_verified_at IS NULL AND m.consent_ended_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM registry.review_items r WHERE r.type = 'consent' AND r.subject_id = m.id AND r.status = 'open'
         );
    END IF;
  END IF;

  SELECT r.id INTO v_open_item FROM registry.review_items r
   WHERE r.type = 'certificate' AND r.subject_id = v_row.id AND r.status = 'open' LIMIT 1 FOR UPDATE;
  IF v_open_item IS NOT NULL THEN
    UPDATE registry.review_items r SET created_at = now() WHERE r.id = v_open_item;
    v_item := v_open_item;
  ELSE
    INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
    VALUES (p_item_id, 'certificate', 'practitioner', v_row.id, jsonb_build_object('certificate_kind', p_kind));
    v_item := p_item_id;
  END IF;
  RETURN QUERY SELECT v_row.id, v_item, 'pending'::text, 'registered'::text, v_notice;
END
$$;

-- 和 0025 相同，另外認領中的組織也能登錄任職。
CREATE OR REPLACE FUNCTION registry.create_employment(
  p_employment_id   text,
  p_practitioner_id text,
  p_started_on      date,
  p_item_id         text
)
RETURNS TABLE (employment_id text, item_id text, outcome text, consent_required boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_party   text := registry.assert_practice_member();
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_entity  text;
  v_cert    registry.practitioners;
  v_verdict text;
BEGIN
  PERFORM registry.lock_open_claim(v_org);
  SELECT e.id INTO v_entity FROM registry.practice_entities e WHERE e.org_id = v_org;
  -- 認領中的組織還沒有執業主體：任職先只記登錄組織，歸屬改給它時才掛上（assert_practice_member 已確認它登錄過或正在認領）
  SELECT p.* INTO v_cert FROM registry.practitioners p WHERE p.id = p_practitioner_id AND p.party_id = v_party;
  IF v_cert.id IS NULL THEN
    RAISE EXCEPTION '只能為自己的證書登錄任職' USING ERRCODE = '42501';
  END IF;
  IF p_started_on IS NULL THEN
    RAISE EXCEPTION '到職日必填' USING ERRCODE = '22023';
  END IF;

  v_verdict := registry.exclusivity_verdict(v_cert.certificate_key, v_cert.certificate_kind, v_entity);
  IF v_verdict = 'blocked' THEN
    RETURN QUERY SELECT NULL::text, NULL::text, 'blocked'::text, false;
    RETURN;
  END IF;

  INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, org_id, started_on, consent_required)
  VALUES (p_employment_id, v_cert.id, v_cert.certificate_key, v_cert.certificate_kind, v_entity, v_org, p_started_on, v_verdict = 'consent_required');
  INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
  VALUES (p_item_id, 'employment', 'employment', p_employment_id, jsonb_build_object('certificate_kind', v_cert.certificate_kind));
  RETURN QUERY SELECT p_employment_id, p_item_id, 'created'::text, v_verdict = 'consent_required';
END
$$;

-- 和 0025 相同，另外任職用登錄組織查。
CREATE OR REPLACE FUNCTION registry.submit_consent(p_employment_id text, p_item_id text)
RETURNS TABLE (employment_id text, item_id text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_party     text := registry.assert_practice_member();
  v_org       text := nullif(current_setting('app.org_id', true), '');
  v_emp       registry.practitioner_employments;
  v_open_item text;
  v_item      text;
BEGIN
  SELECT m.* INTO v_emp
    FROM registry.practitioner_employments m
    JOIN registry.practitioners p ON p.id = m.practitioner_id
   WHERE m.id = p_employment_id AND p.party_id = v_party AND m.org_id = v_org
     FOR UPDATE OF m;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION '找不到這個任職' USING ERRCODE = '42501';
  END IF;
  IF NOT v_emp.consent_required OR v_emp.state = 'lapsed' THEN
    RAISE EXCEPTION '這個任職不需要同意書' USING ERRCODE = '22023';
  END IF;
  IF v_emp.consent_verified_at IS NOT NULL AND v_emp.consent_ended_at IS NULL THEN
    RAISE EXCEPTION '同意書已核對' USING ERRCODE = '22023';
  END IF;

  SELECT r.id INTO v_open_item FROM registry.review_items r
   WHERE r.type = 'consent' AND r.subject_id = v_emp.id AND r.status = 'open' LIMIT 1 FOR UPDATE;
  IF v_open_item IS NOT NULL THEN
    UPDATE registry.review_items r SET created_at = now() WHERE r.id = v_open_item;
    v_item := v_open_item;
  ELSE
    INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
    VALUES (p_item_id, 'consent', 'employment', v_emp.id, jsonb_build_object('certificate_kind', v_emp.certificate_kind));
    v_item := p_item_id;
  END IF;
  RETURN QUERY SELECT v_emp.id, v_item;
END
$$;

-- 和 0025 相同，另外任職用登錄組織查。
CREATE OR REPLACE FUNCTION registry.end_employment(p_employment_id text, p_ended_on date, p_expected_state text, p_new_state text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_party text := registry.assert_practice_member();
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_emp   registry.practitioner_employments;
  v_owner text;
  v_role  text;
BEGIN
  IF p_expected_state IS DISTINCT FROM 'verified' OR p_new_state IS DISTINCT FROM 'lapsed' OR p_ended_on IS NULL THEN
    RAISE EXCEPTION '只有已驗證的任職能結束，且結束日必填' USING ERRCODE = '22023';
  END IF;
  SELECT m.* INTO v_emp
    FROM registry.practitioner_employments m
   WHERE m.id = p_employment_id AND m.org_id = v_org FOR UPDATE OF m;
  IF v_emp.id IS NULL THEN
    RAISE EXCEPTION '找不到這個任職' USING ERRCODE = '42501';
  END IF;
  SELECT p.party_id INTO v_owner FROM registry.practitioners p WHERE p.id = v_emp.practitioner_id;
  SELECT m.role INTO v_role FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id
   WHERE m.org_id = v_org AND u.party_id = v_party;
  IF v_party <> v_owner AND v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION '只有執業主體的管理員與任職本人能結束任職' USING ERRCODE = '42501';
  END IF;
  IF v_emp.state <> p_expected_state THEN
    RAISE EXCEPTION '任職的狀態已被改動，請重新整理後再操作' USING ERRCODE = '40001';
  END IF;
  IF p_ended_on < v_emp.started_on THEN
    RAISE EXCEPTION '結束日不得早於到職日' USING ERRCODE = '22023';
  END IF;
  UPDATE registry.practitioner_employments m
     SET state = p_new_state, ended_on = p_ended_on, updated_at = now()
   WHERE m.id = v_emp.id;
  RETURN v_emp.id;
END
$$;

-- 和 0025 相同，另外名單只列現在的登錄方登錄的人員。
CREATE OR REPLACE FUNCTION registry.signing_view(p_entity_id text DEFAULT NULL, p_employment_id text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_empty    constant jsonb := jsonb_build_object('licenses', '[]'::jsonb, 'practitioners', '[]'::jsonb);
  v_entity   text := p_entity_id;
  v_relation text;
  v_full     boolean;
  v_own      boolean;
  v_real     boolean;
  v_result   jsonb;
BEGIN
  IF p_employment_id IS NOT NULL THEN
    SELECT m.entity_id INTO v_entity FROM registry.practitioner_employments m WHERE m.id = p_employment_id;
  END IF;
  IF v_entity IS NULL THEN
    PERFORM registry.caller_relation('');   -- 沒有組織脈絡時照樣拒絕
    RETURN v_empty;
  END IF;
  v_relation := registry.caller_relation(v_entity);
  IF v_relation = 'none' OR (v_relation = 'brokering' AND NOT registry.is_brokering_entity(nullif(current_setting('app.org_id', true), ''), v_entity, coalesce(p_employment_id, ''))) THEN
    RETURN v_empty;
  END IF;
  v_full := v_relation IN ('own', 'bound', 'brokering');
  v_own := v_relation = 'own';
  -- 經紀業者指派的那一位經紀人要收得到簽署信，所以也給真實 email
  v_real := p_employment_id IS NOT NULL AND (v_own OR registry.is_brokering_entity(nullif(current_setting('app.org_id', true), ''), v_entity, p_employment_id));

  SELECT jsonb_build_object(
    'entity_id', v_entity,
    'licenses', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'kind', l.kind, 'state', l.state,
               'last_check_id', CASE WHEN v_full THEN
                 (SELECT k.id FROM registry.credential_checks k
                   WHERE k.subject_type = 'license' AND k.subject_id = l.id ORDER BY k.checked_at DESC, k.id DESC LIMIT 1)
               END) ORDER BY l.kind)
        FROM registry.practice_licenses l WHERE l.entity_id = v_entity), '[]'::jsonb),
    'practitioners', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
          'employment_id', m.id,
          'party_id', p.party_id,
          'name', pa.display_name,
          'account_email', CASE WHEN v_real THEN pa.email ELSE registry.mask_email(pa.email) END,
          'certificate_kind', p.certificate_kind,
          'certificate_no', CASE WHEN v_own THEN
            jsonb_build_object('year', p.cert_year, 'word', p.cert_word, 'serial', p.cert_serial) END,
          'certificate_no_masked', registry.mask_certificate_no(p.cert_year, p.cert_word, p.cert_serial),
          'practitioner_state', p.state,
          'valid_until', p.valid_until,
          'practitioner_last_check_id', CASE WHEN v_full THEN
            (SELECT k.id FROM registry.credential_checks k
              WHERE k.subject_type = 'practitioner' AND k.subject_id = p.id ORDER BY k.checked_at DESC, k.id DESC LIMIT 1) END,
          'employment_state', m.state,
          'employment_started_on', m.started_on,
          'employment_ended_on', m.ended_on,
          'employment_last_check_id', CASE WHEN v_full THEN
            (SELECT k.id FROM registry.credential_checks k
              WHERE k.subject_type = 'employment' AND k.subject_id = m.id
                AND coalesce(k.observed ->> 'document', '') <> 'consent_letter'
              ORDER BY k.checked_at DESC, k.id DESC LIMIT 1) END
        ) ORDER BY pa.display_name, m.id)
        FROM registry.practitioner_employments m
        JOIN registry.practitioners p ON p.id = m.practitioner_id
        JOIN control.parties pa ON pa.id = p.party_id
       WHERE m.entity_id = v_entity
         -- 列名單時只列現在的登錄方登錄的人員。改歸屬前由前一家登錄的，不給新的登錄方看到；已指派的那一位仍查得到
         AND (m.id = p_employment_id OR (p_employment_id IS NULL AND m.org_id = (SELECT e.org_id FROM registry.practice_entities e WHERE e.id = v_entity)))
         AND (v_own
              OR (v_relation IN ('bound', 'brokering') AND p_employment_id IS NOT NULL)
              OR (p.state = 'verified' AND m.state = 'verified'))), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END
$$;

-- 和 0370 相同，另外任職用登錄組織查。
CREATE OR REPLACE FUNCTION registry.on_behalf_employments(p_case_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_org    text := nullif(current_setting('app.org_id', true), '');
  v_party  text := nullif(current_setting('app.party_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'registry.on_behalf_employments 必須在案件主辦組織的脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_case_id IS NULL THEN
    RAISE EXCEPTION '案件 ID 必須由呼叫端提供' USING ERRCODE = '22023';
  END IF;
  IF v_party IS NULL OR NOT EXISTS (
       SELECT 1 FROM org.case_members m JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
        WHERE m.case_id = p_case_id AND m.org_id = v_org AND m.party_id = v_party AND m.valid_period @> now()
          AND k.case_kind = 'lease' AND k.business_type = 'managed') THEN
    RETURN '[]'::jsonb;
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'certificate_kind', m.certificate_kind, 'state', m.state, 'started_on', m.started_on, 'ended_on', m.ended_on,
             'practitioner_state', p.state, 'valid_until', p.valid_until) ORDER BY m.id), '[]'::jsonb)
      FROM registry.practitioner_employments m
      JOIN registry.practitioners p ON p.id = m.practitioner_id
     WHERE m.org_id = v_org);
END
$$;

-- 證據檔的函式歸 vault_owner，和 0025 相同的做法
SET LOCAL ROLE vault_owner;

-- 和 0025 相同，另外任職用登錄組織查；認領方的數量上限和業別的算法相同。
CREATE OR REPLACE FUNCTION vault.register_credential_evidence(
  p_id           text,
  p_subject_type text,
  p_subject_id   text,
  p_kind         text,
  p_object_key   text,
  p_sha256       text,
  p_byte_size    bigint,
  p_content_type text,
  p_file_name    text,
  p_uploaded_by  text
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = vault, pg_temp
AS $$
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_ok    boolean;
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'vault.register_credential_evidence 必須在組織脈絡內呼叫' USING ERRCODE = '42501';
  END IF;
  IF p_subject_type = 'license' THEN
    SELECT EXISTS (
      SELECT 1 FROM registry.practice_licenses l JOIN registry.practice_entities e ON e.id = l.entity_id
       WHERE l.id = p_subject_id AND e.org_id = v_org AND l.kind = p_kind
    ) INTO v_ok;
  ELSIF p_subject_type = 'claim' THEN
    SELECT EXISTS (
      SELECT 1 FROM registry.review_items r
       WHERE r.id = p_subject_id AND r.type = 'entity_claim' AND r.status = 'open'
         AND r.payload ->> 'claimant_org_id' = v_org
    ) INTO v_ok;
  ELSIF p_subject_type = 'practitioner' THEN
    PERFORM registry.assert_practice_member();
    SELECT EXISTS (
      SELECT 1 FROM registry.practitioners p
       WHERE p.id = p_subject_id AND p.party_id = v_party AND p.certificate_kind = p_kind
    ) INTO v_ok;
  ELSIF p_subject_type = 'employment_consent' THEN
    PERFORM registry.assert_practice_member();
    SELECT EXISTS (
      SELECT 1 FROM registry.practitioner_employments m
        JOIN registry.practitioners p ON p.id = m.practitioner_id
       WHERE m.id = p_subject_id AND p.party_id = v_party AND m.org_id = v_org
         AND m.consent_required AND m.state <> 'lapsed' AND m.certificate_kind = p_kind
    ) INTO v_ok;
  ELSE
    RAISE EXCEPTION '證據檔的對象種類不合法：%', p_subject_type USING ERRCODE = '22023';
  END IF;
  IF NOT v_ok THEN
    RAISE EXCEPTION '這個組織不能對該對象上傳證據檔' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM vault.credential_evidence c
       WHERE CASE WHEN p_subject_type = 'claim'
               -- 認領方的證據檔都掛在認領項目上。照業別分開算，結案時收回的也算，和業別的上限相同
               THEN c.subject_type = 'claim' AND c.org_id = v_org AND c.kind = p_kind
                    AND (c.state = 'stored' OR c.delete_reason = 'withdrawn')
               ELSE c.subject_type = p_subject_type AND c.subject_id = p_subject_id AND c.state = 'stored' END) >= 10 THEN
    RAISE EXCEPTION '每個對象最多 10 個證據檔' USING ERRCODE = '54000';
  END IF;

  INSERT INTO vault.credential_evidence (
    id, org_id, subject_type, subject_id, kind, object_key, sha256, byte_size, content_type, file_name, uploaded_by
  ) VALUES (
    p_id, v_org, p_subject_type, p_subject_id, p_kind, p_object_key, p_sha256, p_byte_size, p_content_type, p_file_name, p_uploaded_by
  );
  RETURN p_id;
END
$$;

SET LOCAL ROLE app_owner;

-- ============================================================================
-- 審核台

-- 和 0020 相同，另外認領中的任職顯示組織自己申報的名稱。
CREATE OR REPLACE FUNCTION registry.review_queue(p_status text DEFAULT 'open', p_limit int DEFAULT 200)
RETURNS TABLE (
  id           text,
  type         text,
  subject_type text,
  subject_id   text,
  status       text,
  created_at   timestamptz,
  resolved_at  timestamptz,
  resolution   text,
  summary      jsonb
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  PERFORM registry.assert_operator();
  IF p_status NOT IN ('open', 'resolved') THEN
    RAISE EXCEPTION 'p_status 必須是 open 或 resolved' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT r.id, r.type, r.subject_type, r.subject_id, r.status, r.created_at, r.resolved_at, r.resolution,
         CASE r.type
           WHEN 'license' THEN jsonb_build_object(
             'entity_name', e.name, 'tax_id', e.tax_id, 'entity_type', e.entity_type,
             'kind', l.kind, 'permit_no', l.permit_no, 'state', l.state)
           WHEN 'entity_claim' THEN jsonb_build_object(
             'entity_name', e.name, 'tax_id', e.tax_id, 'entity_type', e.entity_type,
             'kinds', r.payload -> 'kinds')
           WHEN 'certificate' THEN jsonb_build_object(
             'party_name', pa.display_name, 'certificate_kind', pr.certificate_kind, 'state', pr.state)
           WHEN 'employment' THEN jsonb_build_object(
             'party_name', pa2.display_name, 'certificate_kind', em.certificate_kind, 'entity_name', coalesce(e2.name, registry.declared_entity_name(em.org_id)),
             'state', em.state, 'consent_required', em.consent_required)
           WHEN 'consent' THEN jsonb_build_object(
             'party_name', pa2.display_name, 'certificate_kind', em.certificate_kind, 'entity_name', coalesce(e2.name, registry.declared_entity_name(em.org_id)),
             'state', em.state, 'consent_required', em.consent_required)
           WHEN 'anchor_collision' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name)
           WHEN 'anchor_collision_limit' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'limit', r.payload -> 'limit', 'hits', r.payload -> 'hits')
           WHEN 'leasing_authority' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name,
             'held', coalesce((r.payload ->> 'held')::boolean, false))
           WHEN 'co_owner_consent' THEN jsonb_build_object('claimant_org_name', oc.name)
           WHEN 'anchor_rekey' THEN jsonb_build_object(
             'claimant_org_name', oc.name, 'claimed_key', r.payload -> 'claimed_key',
             'city_name', ar.city_name, 'town_name', ar.town_name,
             'section_name', se.name, 'section_sub_name', se.sub_name)
           ELSE '{}'::jsonb
         END
    FROM registry.review_items r
    LEFT JOIN registry.practice_licenses l ON r.type = 'license' AND l.id = r.subject_id
    LEFT JOIN registry.practice_entities e ON e.id = CASE r.type WHEN 'license' THEN l.entity_id WHEN 'entity_claim' THEN r.subject_id END
    LEFT JOIN registry.practitioners pr ON r.type = 'certificate' AND pr.id = r.subject_id
    LEFT JOIN control.parties pa ON pa.id = pr.party_id
    LEFT JOIN registry.practitioner_employments em ON r.type IN ('employment', 'consent') AND em.id = r.subject_id
    LEFT JOIN registry.practitioners pr2 ON pr2.id = em.practitioner_id
    LEFT JOIN control.parties pa2 ON pa2.id = pr2.party_id
    LEFT JOIN registry.practice_entities e2 ON e2.id = em.entity_id
    LEFT JOIN control.orgs oc ON r.type IN ('anchor_collision', 'anchor_collision_limit', 'leasing_authority', 'anchor_rekey', 'co_owner_consent')
           AND oc.id = r.payload ->> 'claimant_org_id'
    LEFT JOIN registry.areas ar ON r.type IN ('anchor_collision', 'leasing_authority', 'anchor_rekey')
           AND ar.city_code = r.payload #>> '{claimed_key,city_code}' AND ar.town_code = r.payload #>> '{claimed_key,town_code}'
    LEFT JOIN registry.sections se ON r.type IN ('anchor_collision', 'leasing_authority', 'anchor_rekey')
           AND se.city_code = r.payload #>> '{claimed_key,city_code}' AND se.town_code = r.payload #>> '{claimed_key,town_code}'
           AND se.code = r.payload #>> '{claimed_key,section_code}'
   WHERE r.status = p_status
     AND (r.type <> 'license' OR l.permit_no IS NOT NULL)
   ORDER BY CASE WHEN p_status = 'open' THEN r.created_at END ASC,
            CASE WHEN p_status = 'resolved' THEN r.resolved_at END DESC,
            r.id
   LIMIT least(greatest(p_limit, 1), 500);
END
$$;

-- 和 0025 相同，另外列出認領中的任職，並回寫給申請人的說明與這次結案的業別。
CREATE OR REPLACE FUNCTION registry.review_item_detail(p_item_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_item      registry.review_items;
  v_entity_id text;
  v_pract_id  text;
  v_emp       registry.practitioner_employments;
  v_result    jsonb;
BEGIN
  PERFORM registry.assert_operator();
  SELECT r.* INTO v_item FROM registry.review_items r WHERE r.id = p_item_id;
  IF v_item.id IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_item.type = 'license' THEN
    SELECT l.entity_id INTO v_entity_id FROM registry.practice_licenses l WHERE l.id = v_item.subject_id;
  ELSIF v_item.type = 'entity_claim' THEN
    v_entity_id := v_item.subject_id;
  ELSIF v_item.type = 'certificate' THEN
    v_pract_id := v_item.subject_id;
  ELSIF v_item.type IN ('employment', 'consent') THEN
    SELECT m.* INTO v_emp FROM registry.practitioner_employments m WHERE m.id = v_item.subject_id;
    v_pract_id := v_emp.practitioner_id;
    v_entity_id := v_emp.entity_id;
  END IF;

  SELECT jsonb_build_object(
    'item', jsonb_build_object(
      'id', v_item.id, 'type', v_item.type, 'subject_type', v_item.subject_type, 'subject_id', v_item.subject_id,
      'status', v_item.status, 'resolution', v_item.resolution, 'created_at', v_item.created_at,
      'resolved_at', v_item.resolved_at),
    'entity', (
      SELECT jsonb_build_object(
        'id', e.id, 'tax_id', e.tax_id, 'name', e.name, 'entity_type', e.entity_type,
        'org_id', e.org_id, 'org_name', o.name,
        'business_item_codes', to_jsonb(e.business_item_codes),
        'registration_status', e.registration_status, 'registration_checked_at', e.registration_checked_at,
        'licenses', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'id', l.id, 'kind', l.kind, 'state', l.state, 'permit_no', l.permit_no, 'submitted_at', l.submitted_at)
                 ORDER BY l.kind)
            FROM registry.practice_licenses l WHERE l.entity_id = e.id), '[]'::jsonb))
        FROM registry.practice_entities e JOIN control.orgs o ON o.id = e.org_id
       WHERE e.id = v_entity_id),
    'license', (
      SELECT jsonb_build_object('id', l.id, 'kind', l.kind, 'state', l.state, 'permit_no', l.permit_no, 'submitted_at', l.submitted_at)
        FROM registry.practice_licenses l WHERE v_item.type = 'license' AND l.id = v_item.subject_id),
    'claim', CASE WHEN v_item.type = 'entity_claim' THEN jsonb_build_object(
      'claimant_org_id', v_item.payload ->> 'claimant_org_id',
      'claimant_org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_item.payload ->> 'claimant_org_id'),
      'tax_id', v_item.payload ->> 'tax_id', 'name', v_item.payload ->> 'name',
      'entity_type', v_item.payload ->> 'entity_type',
      'kinds', v_item.payload -> 'kinds',
      'submissions', coalesce(v_item.payload -> 'submissions', '{}'::jsonb),
      'resolution_note', v_item.payload ->> 'resolution_note',
      'applicant_note', v_item.payload ->> 'applicant_note',
      'decided_kinds', coalesce(v_item.payload -> 'decided_kinds', '[]'::jsonb)) END,
    'practitioner', (
      SELECT jsonb_build_object(
        'id', p.id, 'party_name', pa.display_name, 'certificate_kind', p.certificate_kind,
        'cert_year', p.cert_year, 'cert_word', p.cert_word, 'cert_serial', p.cert_serial, 'certificate_key', p.certificate_key,
        'issued_on', p.issued_on, 'valid_until', p.valid_until, 'state', p.state, 'submitted_at', p.submitted_at)
        FROM registry.practitioners p JOIN control.parties pa ON pa.id = p.party_id WHERE p.id = v_pract_id),
    'employment', (
      SELECT jsonb_build_object(
        'id', m.id, 'state', m.state, 'started_on', m.started_on, 'ended_on', m.ended_on,
        'certificate_key', m.certificate_key, 'entity_name', coalesce(e.name, registry.declared_entity_name(m.org_id)),
        'claim_pending', m.entity_id IS NULL,
        'consent_required', m.consent_required, 'consent_verified_at', m.consent_verified_at,
        'consent_valid_until', m.consent_valid_until, 'consent_ended_at', m.consent_ended_at)
        FROM registry.practitioner_employments m LEFT JOIN registry.practice_entities e ON e.id = m.entity_id
       WHERE v_item.type IN ('employment', 'consent') AND m.id = v_item.subject_id),
    'competing_employments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', m.id, 'entity_name', coalesce(e.name, registry.declared_entity_name(m.org_id)), 'state', m.state, 'started_on', m.started_on, 'ended_on', m.ended_on,
               'consent_required', m.consent_required,
               'consented_by_entity', (m.consent_required AND m.consent_verified_at IS NOT NULL AND m.consent_ended_at IS NULL),
               'party_name', pa.display_name)
             ORDER BY m.created_at, m.id)
        FROM registry.practitioner_employments m
        LEFT JOIN registry.practice_entities e ON e.id = m.entity_id
        JOIN registry.practitioners p ON p.id = m.practitioner_id
        JOIN control.parties pa ON pa.id = p.party_id
       WHERE v_item.type IN ('employment', 'consent') AND m.certificate_key = v_emp.certificate_key AND m.id <> v_emp.id
         AND m.state <> 'lapsed'), '[]'::jsonb),
    'collision', CASE WHEN v_item.type = 'anchor_collision' THEN jsonb_build_object(
      'claimant_org_id', v_item.payload ->> 'claimant_org_id',
      'claimant_org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_item.payload ->> 'claimant_org_id'),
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
                              AND se.code = v_item.payload #>> '{claimed_key,section_code}'))
      WHEN v_item.type = 'anchor_collision_limit' THEN jsonb_build_object(
      'claimant_org_id', v_item.payload ->> 'claimant_org_id',
      'claimant_org_name', (SELECT o.name FROM control.orgs o WHERE o.id = v_item.payload ->> 'claimant_org_id'),
      'limit', v_item.payload -> 'limit', 'hits', v_item.payload -> 'hits', 'last_hit_at', v_item.payload ->> 'last_hit_at') END,
    'checks', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id, 'subject_type', c.subject_type, 'subject_id', c.subject_id, 'channel', c.channel,
               'query_source', c.query_source, 'observed', c.observed, 'result', c.result, 'note', c.note,
               'checked_by', c.checked_by, 'checked_at', c.checked_at) ORDER BY c.checked_at DESC, c.id DESC)
        FROM registry.credential_checks c
       WHERE (c.subject_type = 'license'
              AND c.subject_id IN (SELECT l.id FROM registry.practice_licenses l WHERE l.entity_id = v_entity_id)
              AND v_item.type IN ('license', 'entity_claim'))
          OR (c.subject_type = 'practitioner' AND c.subject_id = v_pract_id)
          OR (c.subject_type = 'employment' AND v_item.type IN ('employment', 'consent') AND c.subject_id = v_item.subject_id)), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END
$$;

-- 和 0025 相同，另外歸屬還沒判定的任職不能核對成已驗證。
CREATE OR REPLACE FUNCTION registry.record_employment_check(
  p_check_id         text,
  p_item_id          text,
  p_employment_id    text,
  p_channel          text,
  p_query_source     text,
  p_observed         jsonb,
  p_result           text,
  p_note             text,
  p_expected_state   text,
  p_new_state        text,
  p_certificate_key  text,
  p_audit_chain_id   text,
  p_audit_seq        bigint
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_op  text := registry.assert_operator();
  v_row registry.practitioner_employments;
BEGIN
  PERFORM registry.assert_check_transition(p_expected_state, p_new_state, p_result);

  SELECT m.* INTO v_row FROM registry.practitioner_employments m WHERE m.id = p_employment_id FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION '找不到這個任職' USING ERRCODE = 'P0002';
  END IF;
  -- 任職掛在哪個執業主體還沒判定，不能核對成已驗證
  IF v_row.entity_id IS NULL AND p_new_state = 'verified' THEN
    RAISE EXCEPTION '這個任職的執業主體還在判定歸屬，請先結案認領項目' USING ERRCODE = '55000';
  END IF;
  IF v_row.state <> p_expected_state THEN
    RAISE EXCEPTION '任職的狀態已被改動，請重新整理後再登錄' USING ERRCODE = '40001';
  END IF;
  IF p_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM registry.review_items r
     WHERE r.id = p_item_id AND r.type = 'employment' AND r.subject_id = p_employment_id AND r.status = 'open'
  ) THEN
    RAISE EXCEPTION '這個審核項目已結案，或不屬於這個任職' USING ERRCODE = '40001';
  END IF;
  IF p_item_id IS NOT NULL AND v_row.certificate_key IS DISTINCT FROM p_certificate_key THEN
    RAISE EXCEPTION '執業人員在核對期間更新了證號，請重新整理後再核對' USING ERRCODE = '40001';
  END IF;

  IF p_new_state <> v_row.state THEN
    UPDATE registry.practitioner_employments m SET state = p_new_state, updated_at = now() WHERE m.id = v_row.id;
  END IF;
  PERFORM registry.append_check(p_check_id, 'employment', p_employment_id, p_channel, p_query_source, p_observed, p_result,
                                '{}'::text[], p_note, v_op, p_audit_chain_id, p_audit_seq);
  IF p_item_id IS NOT NULL THEN
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = p_result
     WHERE r.id = p_item_id;
  END IF;
  RETURN p_check_id;
END
$$;

-- 和 0020 相同，另外：
-- - p_applicant_note 是寫給申請人的說明，和平台內部的判定理由（p_note）分開存。前一版程式不傳，申請人看到固定的一句。
-- - 維持原登錄者時，記下這次有結論的業別（decided_kinds）。
-- - 結案時間用當下的時間，不用交易開始的時間：等鎖期間送出的件才會落在正確的一邊。
-- - 改歸屬時，前一家的業別狀態、判定與待核對的任職不帶給新的登錄方；認領期間登錄的任職掛到執業主體。
DROP FUNCTION registry.resolve_entity_claim(text, text, text, text[], text[], text, bigint);
CREATE OR REPLACE FUNCTION registry.resolve_entity_claim(
  p_item_id        text,
  p_decision       text,
  p_note           text,
  p_license_ids    text[],
  p_item_ids       text[],
  p_audit_chain_id text,
  p_audit_seq      bigint,
  p_applicant_note text DEFAULT NULL
)
RETURNS TABLE (claimant_org_id text, previous_org_id text, entity_id text, license_ids jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op        text := registry.assert_operator();
  v_item      registry.review_items;
  v_entity    registry.practice_entities;
  v_claimant  text;
  v_kind      text;
  v_license   registry.practice_licenses;
  v_license_n int := 0;
  v_item_n    int := 0;
  v_map       jsonb := '{}'::jsonb;
  v_permit    text;
  v_old_item  text;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('keep_registrant', 'to_claimant') THEN
    RAISE EXCEPTION 'p_decision 必須是 keep_registrant 或 to_claimant' USING ERRCODE = '22023';
  END IF;
  IF btrim(coalesce(p_note, '')) = '' THEN
    RAISE EXCEPTION '判定歸屬必須寫理由' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_item FROM registry.review_items r
   WHERE r.id = p_item_id AND r.type = 'entity_claim' FOR UPDATE;
  IF v_item.id IS NULL THEN
    RAISE EXCEPTION '找不到這個認領項目' USING ERRCODE = 'P0002';
  END IF;
  IF v_item.status <> 'open' THEN
    RAISE EXCEPTION '這個認領項目已結案' USING ERRCODE = '40001';
  END IF;
  v_claimant := v_item.payload ->> 'claimant_org_id';

  IF p_decision = 'keep_registrant' THEN
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = clock_timestamp(), resolved_by = v_op, resolution = 'claim_keep_registrant',
           payload = (r.payload - 'applicant_note')
             || jsonb_build_object('resolution_note', btrim(p_note), 'audit_chain_id', p_audit_chain_id, 'audit_seq', p_audit_seq,
                  'decided_kinds', coalesce((
                    SELECT jsonb_agg(s.key ORDER BY s.key) FROM jsonb_each(coalesce(r.payload -> 'submissions', '{}'::jsonb)) s
                     WHERE NOT EXISTS (SELECT 1 FROM registry.claim_outcome(v_claimant, (s.value ->> 'submitted_at')::timestamptz))), '[]'::jsonb))
             || CASE WHEN btrim(coalesce(p_applicant_note, '')) = '' THEN '{}'::jsonb ELSE jsonb_build_object('applicant_note', btrim(p_applicant_note)) END
     WHERE r.id = p_item_id;
    RETURN;
  END IF;

  SELECT e.* INTO v_entity FROM registry.practice_entities e WHERE e.id = v_item.subject_id FOR UPDATE;
  -- 鎖住所有業別列再檢查：同時進行的核對（record_license_check 也鎖業別列）要嘛先提交讓這裡看到已驗證，要嘛等這裡結束
  PERFORM 1 FROM registry.practice_licenses l WHERE l.entity_id = v_entity.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = v_entity.id AND l.state = 'verified') THEN
    RAISE EXCEPTION '執業主體還有已驗證的業別，請先以核對紀錄轉成失效再改歸屬' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM control.orgs o WHERE o.id = v_claimant AND registry.org_has_practice_entity(o.id)) THEN
    RAISE EXCEPTION '認領方不是執業主體組織' USING ERRCODE = '22023';
  END IF;

  claimant_org_id := v_claimant;
  previous_org_id := v_entity.org_id;
  entity_id := v_entity.id;

  UPDATE registry.practice_entities e
     SET org_id = v_claimant,
         name = v_item.payload ->> 'name',
         entity_type = v_item.payload ->> 'entity_type'
   WHERE e.id = v_entity.id;

  -- 原登錄者排著的待核對項目不再有效
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'superseded'
   WHERE r.type = 'license' AND r.status = 'open'
     AND r.subject_id IN (SELECT l.id FROM registry.practice_licenses l WHERE l.entity_id = v_entity.id);

  -- 先建認領方送的、執業主體還沒有的業別
  FOR v_kind IN SELECT jsonb_array_elements_text(v_item.payload -> 'kinds') LOOP
    IF NOT EXISTS (SELECT 1 FROM registry.practice_licenses l WHERE l.entity_id = v_entity.id AND l.kind = v_kind) THEN
      v_license_n := v_license_n + 1;
      IF v_license_n > coalesce(array_length(p_license_ids, 1), 0) THEN
        RAISE EXCEPTION '業別 ID 數量不夠' USING ERRCODE = '22023';
      END IF;
      INSERT INTO registry.practice_licenses (id, entity_id, kind) VALUES (p_license_ids[v_license_n], v_entity.id, v_kind);
    END IF;
  END LOOP;

  -- 先鎖任職再動項目，和核對任職（record_employment_check）的順序相同
  PERFORM 1 FROM registry.practitioner_employments m
    WHERE m.entity_id = v_entity.id OR (m.org_id = v_claimant AND m.entity_id IS NULL) ORDER BY m.id FOR UPDATE;
  -- 前一家待核對的任職一起結束，排著的項目不再有效
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'superseded'
   WHERE r.type IN ('employment', 'consent') AND r.status = 'open'
     AND r.subject_id IN (SELECT m.id FROM registry.practitioner_employments m WHERE m.entity_id = v_entity.id AND m.state = 'pending');
  UPDATE registry.practitioner_employments m SET state = 'lapsed', updated_at = now()
   WHERE m.entity_id = v_entity.id AND m.state = 'pending';
  -- 同一個人在這個執業主體已有核對過的任職時，沿用那一筆，認領期間登錄的那筆結束
  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = now(), resolved_by = v_op, resolution = 'superseded'
   WHERE r.type IN ('employment', 'consent') AND r.status = 'open'
     AND r.subject_id IN (
       SELECT m.id FROM registry.practitioner_employments m
        WHERE m.org_id = v_claimant AND m.entity_id IS NULL AND EXISTS (
          SELECT 1 FROM registry.practitioner_employments k
           WHERE k.entity_id = v_entity.id AND k.practitioner_id = m.practitioner_id AND k.state = 'verified'));
  WITH kept AS (
    UPDATE registry.practitioner_employments k SET org_id = v_claimant, updated_at = now()
     WHERE k.entity_id = v_entity.id AND k.state = 'verified' AND EXISTS (
       SELECT 1 FROM registry.practitioner_employments m
        WHERE m.org_id = v_claimant AND m.entity_id IS NULL AND m.practitioner_id = k.practitioner_id AND m.state <> 'lapsed')
    RETURNING k.practitioner_id
  )
  UPDATE registry.practitioner_employments m SET state = 'lapsed', updated_at = now()
   WHERE m.org_id = v_claimant AND m.entity_id IS NULL AND m.practitioner_id IN (SELECT practitioner_id FROM kept);
  UPDATE registry.practitioner_employments m SET entity_id = v_entity.id, updated_at = now()
   WHERE m.org_id = v_claimant AND m.entity_id IS NULL;

  -- 所有業別改成認領方申報與送出的內容。沒送的回到還沒送件，前一家的失效不留下
  FOR v_license IN SELECT l.* FROM registry.practice_licenses l WHERE l.entity_id = v_entity.id ORDER BY l.kind LOOP
    v_permit := v_item.payload -> 'submissions' -> v_license.kind ->> 'permit_no';
    UPDATE registry.practice_licenses l
       -- 送件時間維持認領方當時送出的。checks_from 設成現在：my_registration 只算之後的核對，前一家的判定因此不會外露
       SET permit_no = v_permit,
           submitted_at = (v_item.payload -> 'submissions' -> v_license.kind ->> 'submitted_at')::timestamptz,
           state = 'pending',
           declared = (v_item.payload -> 'kinds') ? l.kind,
           checks_from = clock_timestamp(),
           updated_at = now()
     WHERE l.id = v_license.id;
    v_map := v_map || jsonb_build_object(v_license.kind, v_license.id);
    -- 已經有結論、還沒補件的業別不排待核對，等補件
    IF v_permit IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM registry.claim_outcome(v_claimant, (v_item.payload -> 'submissions' -> v_license.kind ->> 'submitted_at')::timestamptz)) THEN
      v_item_n := v_item_n + 1;
      IF v_item_n > coalesce(array_length(p_item_ids, 1), 0) THEN
        RAISE EXCEPTION '項目 ID 數量不夠' USING ERRCODE = '22023';
      END IF;
      INSERT INTO registry.review_items (id, type, subject_type, subject_id, payload)
      VALUES (p_item_ids[v_item_n], 'license', 'license', v_license.id, jsonb_build_object('kind', v_license.kind));
    END IF;
  END LOOP;

  UPDATE registry.review_items r
     SET status = 'resolved', resolved_at = clock_timestamp(), resolved_by = v_op, resolution = 'claim_to_claimant',
         payload = r.payload || jsonb_build_object('resolution_note', btrim(p_note), 'audit_chain_id', p_audit_chain_id, 'audit_seq', p_audit_seq)
   WHERE r.id = p_item_id;
  license_ids := v_map;
  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION registry.resolve_entity_claim(text, text, text, text[], text[], text, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.resolve_entity_claim(text, text, text, text[], text[], text, bigint, text) TO app_rw;
