-- 動產的汰換關係（#512，規格 #461「使用狀態、拆分與汰換」）。
-- 拆分、汰換與標記不再使用的流程在 src/lib/movables/retire.ts，同一個交易內完成。這裡守住關係本身。
--
-- 取代關係只增不改：新的動產記下它取代了誰（replaces_id），被取代的一端由查詢得出。
-- 登記時就能記，或之後選一筆已存在的使用中動產時補記一次。記下之後不得改，由 org.movables_guard（0030）擋下。

-- 一件動產至多被一件取代，往後找「最終使用中的那一件」才只有一個答案
CREATE UNIQUE INDEX movables_replaced_once ON org.movables (org_id, replaces_id) WHERE replaces_id IS NOT NULL;

CREATE INDEX movables_split_from_idx ON org.movables (org_id, split_from_id) WHERE split_from_id IS NOT NULL;

-- 被取代的動產必須已經不再使用，原因是汰換。新的動產是使用中的，所以取代關係不會形成環。
CREATE FUNCTION org.movables_replaces_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.replaces_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.replaces_id IS NOT DISTINCT FROM OLD.replaces_id) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM org.movables m
        WHERE m.org_id = NEW.org_id AND m.id = NEW.replaces_id AND m.status = 'retired' AND m.retired_reason = 'replaced') THEN
    RAISE EXCEPTION '被取代的動產必須先標成不再使用，原因是汰換' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.movables_replaces_guard() FROM PUBLIC;

CREATE TRIGGER movables_replaces_guard BEFORE INSERT OR UPDATE ON org.movables
  FOR EACH ROW EXECUTE FUNCTION org.movables_replaces_guard();

-- org.movable_ancestors：這件動產沿取代關係往前的所有舊編號，近的在前。沒有取代過任何動產、或讀不到時是空陣列。
-- 以呼叫者的身分執行，RLS 生效。
CREATE FUNCTION org.movable_ancestors(p_movable_id text) RETURNS text[]
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE chain (id, depth) AS (
    SELECT m.replaces_id, 1 FROM org.movables m WHERE m.id = p_movable_id AND m.replaces_id IS NOT NULL
    UNION ALL
    SELECT m.replaces_id, c.depth + 1 FROM chain c JOIN org.movables m ON m.id = c.id WHERE m.replaces_id IS NOT NULL
  )
  SELECT coalesce(array_agg(c.id ORDER BY c.depth), '{}'::text[]) FROM chain c
$$;
REVOKE ALL ON FUNCTION org.movable_ancestors(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.movable_ancestors(text) TO app_rw;

-- org.movable_current：這件動產現在的那一件。使用中就是它自己，汰換過就沿取代關係往後找到使用中的那一件。
-- 找不到回 NULL：原因是報廢、移出或登錄錯誤，或最後一件也不再使用而沒有被取代。
-- 以呼叫者的身分執行，RLS 生效。不看它在哪個租賃單位，由呼叫端判斷。
CREATE FUNCTION org.movable_current(p_movable_id text) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH RECURSIVE chain (id, status) AS (
    SELECT m.id, m.status FROM org.movables m WHERE m.id = p_movable_id
    UNION ALL
    SELECT m.id, m.status FROM chain c JOIN org.movables m ON m.replaces_id = c.id WHERE c.status = 'retired'
  )
  SELECT c.id FROM chain c WHERE c.status = 'in_use'
$$;
REVOKE ALL ON FUNCTION org.movable_current(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.movable_current(text) TO app_rw;
