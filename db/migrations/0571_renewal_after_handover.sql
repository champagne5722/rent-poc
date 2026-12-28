-- 屋主接手之後的續約：新案件建在屋主自己的組織，續約自資料放在前一手組織的案件（#1594，續約的規格 #1471，ADR-0123）
--
-- 0480 規定兩邊同一個組織。屋主接手的案件，資料留在業者的組織（ADR-0122），而新的租約是屋主自己的，
-- 所以新案件建在屋主的組織，前一手讀不到。這個檔只放寬「來源案件放在哪個組織」，其他限制不變：
--   - 兩邊都照租賃自管的規則經手，不得指向自己，一件案件最多續約自一件案件，一件來源案件同時最多一件進行中的續約案件。
--   - 放在別的組織的來源案件，必須是續約那一方的組織今天經手的。
-- 期間重疊的規則（0542）改兩處：續約那一方經手的前一件，算同一方的案件，同一位承租人不擋自己。

-- ============================================================================
-- 1. 來源案件的組織

ALTER TABLE org.case_renewals ADD COLUMN source_org_id text;
-- 既有的列兩邊同一個組織。這張表的觸發器禁止修改，所以用改寫欄位帶入，不經 UPDATE
ALTER TABLE org.case_renewals ALTER COLUMN source_org_id TYPE text USING org_id;
ALTER TABLE org.case_renewals ALTER COLUMN source_org_id SET NOT NULL;
ALTER TABLE org.case_renewals DROP CONSTRAINT case_renewals_org_id_source_case_id_fkey;
ALTER TABLE org.case_renewals ADD CONSTRAINT case_renewals_source_fkey FOREIGN KEY (source_org_id, source_case_id) REFERENCES org.cases (org_id, id);

-- 以呼叫者的身分執行：讀得到放在別的組織的來源案件，就代表今天由他經手（0570 的 handler_read）
CREATE OR REPLACE FUNCTION org.case_renewals_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '續約關係寫入後不得修改' USING ERRCODE = '42501';
  END IF;
  NEW.source_org_id := coalesce(NEW.source_org_id, NEW.org_id);
  IF NEW.source_org_id <> NEW.org_id AND NEW.source_case_id NOT IN (SELECT org.cases_handled_elsewhere()) THEN
    RAISE EXCEPTION '放在別的組織的來源案件，必須是今天由這個組織經手的' USING ERRCODE = '42501';
  END IF;
  IF (SELECT count(*) FROM org.cases k
       WHERE ((k.org_id = NEW.org_id AND k.id = NEW.case_id) OR (k.org_id = NEW.source_org_id AND k.id = NEW.source_case_id))
         AND k.case_kind = 'lease' AND coalesce(k.handled_as, k.business_type) = 'self_managed') <> 2 THEN
    RAISE EXCEPTION '續約只限租賃自管案件接續租賃自管案件' USING ERRCODE = '23514', CONSTRAINT = 'case_renewals_kind_matches_case';
  END IF;
  -- 同一件來源案件的寫入排隊，第二個交易等第一個結束，下面才看得到第一個寫的列。
  -- 來源案件在別的組織時，這裡鎖不到那一列（只有讀取政策），所以另外取以來源案件為鍵的鎖
  IF NEW.source_org_id <> NEW.org_id THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('org.case_renewals:' || NEW.source_case_id, 0));
  END IF;
  PERFORM 1 FROM org.cases s WHERE s.org_id = NEW.org_id AND s.id = NEW.source_case_id FOR NO KEY UPDATE;
  IF EXISTS (
       SELECT 1 FROM org.case_renewals r JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
        WHERE r.org_id = NEW.org_id AND r.source_case_id = NEW.source_case_id AND n.state NOT IN ('aborted', 'closed')) THEN
    RAISE EXCEPTION '這件案件已有進行中的續約案件' USING ERRCODE = '23505', CONSTRAINT = 'case_renewals_one_open_per_source';
  END IF;
  RETURN NEW;
END
$$;

-- ============================================================================
-- 2. 期間重疊：續約那一方經手的前一件

-- 一件案件是不是由 p_org_id 這一方經手：放在自己的組織而且沒有交出去，或放在別的組織、今天由它經手。
-- 只給下面兩個定義者函式呼叫，app_rw 沒有權限：它會說出經手方是誰。
CREATE FUNCTION registry.term_on_side_of(p_org_id text, p_case_org_id text, p_case_id text) RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_side   boolean;
BEGIN
  IF p_org_id = p_case_org_id AND previous = p_org_id THEN
    RETURN NOT org.formerly_handled(p_case_org_id, p_case_id);
  END IF;
  -- 經手紀錄的讀取政策看 app.org_id：先切到經手的那一方，讀完還原
  PERFORM set_config('app.org_id', p_org_id, true);
  SELECT EXISTS (SELECT 1 FROM org.case_custodies u
                  WHERE u.org_id = p_case_org_id AND u.case_id = p_case_id AND u.handler_org_id = p_org_id AND u.ended_at IS NULL) INTO v_side;
  PERFORM set_config('app.org_id', previous, true);
  RETURN v_side;
END
$$;
REVOKE ALL ON FUNCTION registry.term_on_side_of(text, text, text) FROM PUBLIC;

-- 和目前的版本相同，只把「同一個主辦組織」放寬成也含「由這一方經手、資料放在別的組織」。
-- 目前的版本有兩種寫法：0542 的，與 0550（#1710，包租也算還沒歸還）的，每種寫法列出要換的每一段。
-- 每一段都剛好出現一次才算認得。兩種都認不得就停下，不留下沒有改到的規則。
DO $$
DECLARE
  f       record;
  v       jsonb;
  pair    jsonb;
  def     text;
  changed text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('registry.same_tenant(text,text)', jsonb_build_array(
         jsonb_build_array(
           jsonb_build_array('t.org_id = c.org_id AND NOT org.formerly_handled(t.org_id, t.case_id)', 'registry.term_on_side_of(c.org_id, t.org_id, t.case_id)')),
         jsonb_build_array(
           jsonb_build_array('t.org_id = mine.org_id AND t.case_kind = mine.case_kind', 't.case_kind = mine.case_kind'),
           jsonb_build_array('NOT org.formerly_handled(t.org_id, t.case_id)', 'registry.term_on_side_of(mine.org_id, t.org_id, t.case_id)')))),
      ('registry.holdover_range(registry.case_terms)', jsonb_build_array(
         jsonb_build_array(
           jsonb_build_array('n.org_id = t.org_id', '(n.org_id = t.org_id OR registry.term_on_side_of(n.org_id, t.org_id, t.case_id))'))))
    ) AS t (signature, versions)
  LOOP
    def := pg_get_functiondef(f.signature::regprocedure);
    FOR v IN SELECT * FROM jsonb_array_elements(f.versions) LOOP
      changed := def;
      FOR pair IN SELECT * FROM jsonb_array_elements(v) LOOP
        IF length(changed) - length(replace(changed, pair ->> 0, '')) <> length(pair ->> 0) THEN
          changed := NULL;
          EXIT;
        END IF;
        changed := replace(changed, pair ->> 0, pair ->> 1);
      END LOOP;
      EXIT WHEN changed IS NOT NULL;
    END LOOP;
    IF changed IS NULL THEN
      RAISE EXCEPTION '% 比對組織的寫法和預期不同，沒有修改', f.signature;
    END IF;
    EXECUTE replace(changed, ' STABLE ', ' VOLATILE ');
  END LOOP;
END
$$;
