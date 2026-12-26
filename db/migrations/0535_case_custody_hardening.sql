-- 開放換手之前補齊的防線（#1594 的第 1 張 PR，修訂 ADR-0122 決議 4、6）
--
-- 這一版不寫入任何換手。沒有換過手的案件，行為和之前相同。
--
-- 上鎖的固定順序：經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈。同一類有好幾筆時依編號。
-- - 寫入案件的交易在寫任何東西之前，對還沒結束的那一筆經手紀錄取共享鎖（FOR SHARE），到提交才放開。
-- - 換手更新同一筆，所以會等寫入的交易提交；反過來，換手先開始時，寫入等它提交後重新查一次。
-- - 只讀的請求不取鎖。

-- ============================================================================
-- 1. 換手與寫入鎖同一筆經手紀錄

-- 和 org.handled_case_org 相同（誰能問、回什麼），另外鎖住那一筆到交易結束。給接下來要寫入案件的交易用。
-- 等到鎖之後，資料庫用最新的內容重查條件：案件已經換手時查不到，回 NULL，和從來沒有經手過相同。
-- 誰能呼叫：app_rw。
CREATE FUNCTION org.lock_handled_case(p_org_id text, p_case_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  previous text := coalesce(current_setting('app.org_id', true), '');
  v_org    text := org.handled_case_org(p_org_id, p_case_id);
  v_locked boolean;
BEGIN
  IF v_org IS NULL THEN
    RETURN NULL;
  END IF;
  -- 取鎖要通過寫入的政策，只有在資料所在組織的脈絡才行
  PERFORM set_config('app.org_id', v_org, true);
  PERFORM 1 FROM org.case_custodies u
    WHERE u.org_id = v_org AND u.case_id = p_case_id AND u.handler_org_id = p_org_id AND u.ended_at IS NULL
    FOR SHARE;
  v_locked := FOUND;
  PERFORM set_config('app.org_id', previous, true);
  RETURN CASE WHEN v_locked THEN v_org END;
END
$$;
REVOKE ALL ON FUNCTION org.lock_handled_case(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.lock_handled_case(text, text) TO app_rw;

-- 和 0532 相同，只加一件事：查現在的經手方時取共享鎖。成員與系統的動作都先經過這裡，所以之後的稽核一定記在提交當下的經手方。
-- 換手先開始時：等到之後，原來那一筆已經有迄日，新的一筆不在這個陳述式的快照裡，所以再查一次。
CREATE OR REPLACE FUNCTION org.act_for_current_handler(p_scope_kind text, p_scope_id text) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_org     text := nullif(current_setting('app.org_id', true), '');
  v_system  boolean := coalesce(current_setting('app.system_task', true), '') = '1';
  v_case    text;
  v_handler text;
BEGIN
  IF v_system THEN
    PERFORM set_config('app.actor_org_id', '', true), set_config('app.actor_case_id', '', true);
  END IF;
  IF v_org IS NULL THEN
    RETURN NULL;
  END IF;
  v_case := org.case_of_record(p_scope_kind, p_scope_id);
  LOOP
    SELECT u.handler_org_id INTO v_handler FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL FOR SHARE;
    EXIT WHEN FOUND OR NOT EXISTS (SELECT 1 FROM org.case_custodies u WHERE u.org_id = v_org AND u.case_id = v_case AND u.ended_at IS NULL);
  END LOOP;
  IF v_handler IS NULL OR v_handler = v_org THEN
    RETURN v_handler;
  END IF;
  IF NOT v_system AND NOT EXISTS (
    SELECT 1 FROM org.case_members m
     WHERE m.org_id = v_org AND m.case_id = v_case AND m.party_id = nullif(current_setting('app.party_id', true), '')
  ) THEN
    RAISE EXCEPTION '只有系統工作與案件成員的動作能記在現在的經手方' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.actor_org_id', v_handler, true), set_config('app.actor_case_id', v_case, true);
  RETURN v_handler;
END
$$;
