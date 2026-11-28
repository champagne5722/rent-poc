-- 業務類型只留給租賃案件，移除舊值 master_lease（MIL-203，ADR-0030 決議 3）。由 runner 以 app_owner 執行。
--
-- 業務類型原本有三個值：自管、代管、master_lease。master_lease 指轉租，標籤是「包租」，容易誤讀。
-- 案件種類（case_kind，0077）已經能區分四種案件，所以業務類型縮成自管與代管，而且只用在租賃案件。
--
--   案件種類        case_kind      業務類型（改後）   業務類型（改前）
--   租賃案件        lease          self_managed 或 managed   同左
--   委託管理案件    management     NULL                      NULL
--   包租案件        master_lease   NULL                      self_managed
--   轉租案件        sublease       NULL                      master_lease
--
-- 做法：同一個交易內先放寬，再回填，再收緊。順序錯會讓既有資料違反約束。
-- 1. 拆掉所有檢查 org.cases.business_type 的 CHECK：0045 的值域檢查、0045 的「lease 才有業務類型」、0077 的 cases_case_kind_consistent。
--    用定義比對找出來，因為 0045 的檢查沒有命名。重跑時新的約束也一併拆掉再加回。
-- 2. 回填：包租案件與轉租案件的 business_type 設成 NULL。org.cases 是 FORCE RLS，所以逐組織設定脈絡（做法同 0077）。
--    回填前後逐組織比對案件總數與各案件種類的筆數，不符就 RAISE EXCEPTION，整個 migration 回滾。
-- 3. 加回約束：值域只有自管與代管，只有租賃案件有業務類型，案件種類與 kind 不得矛盾。
-- 4. 替換 trigger 函式 org.cases_default_case_kind：舊的呼叫端不寫 case_kind 時，委託管理與有業務類型的案件由它補值。
--    沒有業務類型的租賃資料列補不出案件種類，案件種類保持 NULL，NOT NULL 會擋下，不猜。
-- 5. control.deposit_holder_rules.business_type 的值域改成自管與代管。0081 已把 master_lease 的列改成看案件種類，
--    這裡確認沒有殘留，有就停下來。
--
-- 部署紀錄是公開的：RAISE NOTICE 只印筆數與案件種類，不印 ID、名稱或地址。
-- 可重跑：再跑一次時沒有要回填的資料列，約束拆掉後原樣加回。

-- 1. 放寬 -----------------------------------------------------------------------------
-- cases_case_kind_consistent 的新定義不再提到 business_type，所以按名稱拆。重跑時才有東西可拆
ALTER TABLE org.cases DROP CONSTRAINT IF EXISTS cases_case_kind_consistent;

DO $$
DECLARE
  one_constraint record;
  dropped        integer := 0;
BEGIN
  FOR one_constraint IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'org.cases'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%business_type%'
  LOOP
    EXECUTE format('ALTER TABLE org.cases DROP CONSTRAINT %I', one_constraint.conname);
    dropped := dropped + 1;
  END LOOP;
  RAISE NOTICE '業務類型：拆掉 % 條舊的 CHECK', dropped;
END
$$;

-- 2. 回填，逐組織 ---------------------------------------------------------------------
DO $$
DECLARE
  prev_org       text := coalesce(current_setting('app.org_id', true), '');
  one_org        record;
  before_total   integer;
  before_lease   integer;
  before_mgmt    integer;
  before_master  integer;
  before_sub     integer;
  after_total    integer;
  after_lease    integer;
  after_mgmt     integer;
  after_master   integer;
  after_sub      integer;
  changed        integer;
  changed_master integer := 0;
  changed_sub    integer := 0;
  total_master   integer := 0;
  total_sub      integer := 0;
BEGIN
  FOR one_org IN SELECT id FROM control.orgs ORDER BY id LOOP
    PERFORM set_config('app.org_id', one_org.id, true);

    SELECT count(*),
           count(*) FILTER (WHERE case_kind = 'lease'),
           count(*) FILTER (WHERE case_kind = 'management'),
           count(*) FILTER (WHERE case_kind = 'master_lease'),
           count(*) FILTER (WHERE case_kind = 'sublease')
      INTO before_total, before_lease, before_mgmt, before_master, before_sub
      FROM org.cases;

    UPDATE org.cases
       SET business_type = NULL
     WHERE case_kind = 'master_lease' AND business_type IS NOT NULL;
    GET DIAGNOSTICS changed = ROW_COUNT;
    changed_master := changed_master + changed;

    UPDATE org.cases
       SET business_type = NULL
     WHERE case_kind = 'sublease' AND business_type IS NOT NULL;
    GET DIAGNOSTICS changed = ROW_COUNT;
    changed_sub := changed_sub + changed;

    SELECT count(*),
           count(*) FILTER (WHERE case_kind = 'lease'),
           count(*) FILTER (WHERE case_kind = 'management'),
           count(*) FILTER (WHERE case_kind = 'master_lease'),
           count(*) FILTER (WHERE case_kind = 'sublease')
      INTO after_total, after_lease, after_mgmt, after_master, after_sub
      FROM org.cases;

    IF (after_total, after_lease, after_mgmt, after_master, after_sub)
       IS DISTINCT FROM (before_total, before_lease, before_mgmt, before_master, before_sub) THEN
      RAISE EXCEPTION '業務類型回填前後，有組織的案件筆數或案件種類的筆數不符。migration 不會繼續。';
    END IF;

    total_master := total_master + after_master;
    total_sub := total_sub + after_sub;
  END LOOP;
  PERFORM set_config('app.org_id', prev_org, true);

  RAISE NOTICE '業務類型回填：包租案件 % 筆（改了 % 筆）、轉租案件 % 筆（改了 % 筆）', total_master, changed_master, total_sub, changed_sub;
END
$$;

-- 3. 收緊 -----------------------------------------------------------------------------
-- 值域：只有自管與代管。NULL 通過這個檢查，是否允許 NULL 由下一條決定。
ALTER TABLE org.cases ADD CONSTRAINT cases_business_type_check
  CHECK (business_type IN ('self_managed', 'managed'));

-- 只有租賃案件有業務類型：包租、轉租與委託管理案件沒有。
ALTER TABLE org.cases ADD CONSTRAINT cases_business_type_only_lease
  CHECK ((case_kind = 'lease') = (business_type IS NOT NULL));

-- 案件種類與 kind 不得矛盾。委託管理案件的 kind 是 management，其餘三種的 kind 是 lease。
ALTER TABLE org.cases ADD CONSTRAINT cases_case_kind_consistent
  CHECK (
    (case_kind = 'management' AND kind = 'management')
    OR (case_kind IN ('lease', 'master_lease', 'sublease') AND kind = 'lease')
  );

-- 4. 舊的呼叫端不寫 case_kind 時補值 -----------------------------------------------------
CREATE OR REPLACE FUNCTION org.cases_default_case_kind() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.case_kind IS NULL THEN
    NEW.case_kind := CASE
      WHEN NEW.kind = 'management' THEN 'management'
      WHEN NEW.business_type IS NOT NULL THEN 'lease'
      ELSE NULL
    END;
  END IF;
  RETURN NEW;
END;
$$;

-- 5. 押金帳戶規則的值域 --------------------------------------------------------------------
DO $$
DECLARE
  one_constraint record;
  leftover       integer;
BEGIN
  SELECT count(*) INTO leftover FROM control.deposit_holder_rules WHERE business_type = 'master_lease';
  IF leftover > 0 THEN
    RAISE EXCEPTION '押金帳戶規則仍有 % 列的業務類型是舊值。0081 應該已改成看案件種類，migration 不會繼續。', leftover;
  END IF;

  FOR one_constraint IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'control.deposit_holder_rules'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%business_type%'
  LOOP
    EXECUTE format('ALTER TABLE control.deposit_holder_rules DROP CONSTRAINT %I', one_constraint.conname);
  END LOOP;
END
$$;

ALTER TABLE control.deposit_holder_rules ADD CONSTRAINT deposit_holder_rules_business_type_check
  CHECK (business_type IN ('self_managed', 'managed'));
