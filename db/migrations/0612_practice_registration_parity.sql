-- 業者註冊之後，自己讀得到與做得到的事，不因為統編有沒有被別的組織登錄而不同
--
-- 統編已被別的組織登錄時，註冊改送認領（registry.claim_practice_entity），這個組織還沒有執業主體列。
-- registry.my_registration 已經替認領方合成同樣形狀的回應（ADR-0012 決議 8），但下面幾處仍直接看「有沒有執業主體列」，
-- 認領方與一般登錄者的結果不同：
--   registry.my_practitioner           entity_registered（能不能登錄證書與任職）
--   registry.org_form_of               公司推導成法人
--   registry.convert_org_form          商號不得轉成家庭
--   registry.default_movable_holders   商號不帶預設的動產持有人
-- 改法：
--   1. 能不能登錄證書與任職，改看「執業主體有業別通過過驗證」（registry.org_entity_ready）。業別通過驗證是平台核對的結果；
--      在那之前，一般登錄者與認領方都不能登錄。之前一般登錄者一註冊就能登錄，這是行為改變（PR 的待決定題目）。
--   2. 公司或商號，改看組織自己申報的種類（registry.declared_entity_type）：有執業主體列時取它的，沒有時取自己最近一次認領填的。
--
-- 後三個函式用「讀出目前的定義、換掉其中一段」的方式改，不整段重寫：同一個函式被別的 migration 改過時，那些修改會留著。
-- 找不到要換的那一段就失敗，不會悄悄略過。新增依呼叫者的組織查執業主體的函式時，
-- 在 src/lib/pg/practice-entity-lookup.guard.test.ts 的對照表補一列，寫明認領方會得到什麼。

-- 組織自己申報的執業主體種類（company 或 firm）。沒有申報過是 NULL。
-- 誰能呼叫：只有定義者函式（app_rw 與 PUBLIC 沒有執行權）。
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

-- 這個組織的執業主體有沒有業別通過過驗證（已驗證，或驗證後失效）。沒有執業主體列時是 false。
-- 誰能呼叫：只有定義者函式。
CREATE FUNCTION registry.org_entity_ready(p_org_id text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = registry, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM registry.practice_entities e JOIN registry.practice_licenses l ON l.entity_id = e.id
     WHERE e.org_id = p_org_id AND l.state IN ('verified', 'lapsed'))
$$;
REVOKE ALL ON FUNCTION registry.org_entity_ready(text) FROM PUBLIC;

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

DO $rewrite$
DECLARE
  r     record;
  v_def text;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('registry.my_practitioner()',
       $old$'entity_registered', v_entity IS NOT NULL$old$,
       $new$'entity_registered', registry.org_entity_ready(v_org)$new$),
      ('registry.convert_org_form(text, text)',
       $old$EXISTS (SELECT 1 FROM registry.practice_entities e WHERE e.org_id = v_org AND e.entity_type = 'firm')$old$,
       $new$registry.declared_entity_type(v_org) = 'firm'$new$),
      ('registry.default_movable_holders()',
       $old$EXISTS (SELECT 1 FROM registry.practice_entities e WHERE e.org_id = v_org AND e.entity_type = 'firm')$old$,
       $new$registry.declared_entity_type(v_org) = 'firm'$new$)
    ) AS x (fn, old_part, new_part)
  LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    IF position(r.old_part IN v_def) = 0 THEN
      RAISE EXCEPTION '% 的內容和預期不同，找不到要換掉的那一段', r.fn;
    END IF;
    EXECUTE replace(v_def, r.old_part, r.new_part);
  END LOOP;
END
$rewrite$;
