-- 取消應收期別的兩個依據（#1784）：案件事件的寫入順序，與出租人是不是都使用代辦帳號
--
-- 1. org.case_events.seq：事件的寫入順序。
--    為什麼：終止日取自最近一次「發起退租」或「取消退租」。以前用事件編號（ULID）排先後，但編號是各個服務行程自己產生的，
--    同一毫秒、或兩個行程的時鐘不同時，後寫的編號可能比較小。occurred_at 也是服務的時鐘，created_at 是交易開始的時間，都不是寫入順序。
--    為什麼用序號就對：每一次狀態轉移都先更新案件列、再寫事件（case-store 的 dispatch），案件列的鎖到提交才放開，
--    所以同一件案件的下一次轉移一定在這一次提交之後才取號，序號的先後就是轉移的先後。
--    既有的事件不改寫，seq 是空的。讀的時候固定寫 ORDER BY seq DESC NULLS LAST, id DESC：新的事件一律排在舊的後面，舊的事件之間照舊看編號。
-- 2. registry.case_lessors_cannot_sign_in(案件)：這件案件現在的出租人，是不是全部使用代辦帳號（沒有人能登入）。
--    只給「應收期別由誰取消」的判斷用：依規則輪到屋主取消、而屋主不能登入時，由業者的管理員代為取消（src/lib/case-ledger/cancel-authority.ts）。
--    看 registry.proxy_owners，不只看 Email：Email 是業者能填的，代辦帳號只有屋主確認代辦申請時才建立。
--
-- 不改任何既有資料，不因既有資料失敗。

-- ============================================================================
-- 1. 事件的寫入順序

CREATE SEQUENCE org.case_events_seq AS bigint;
REVOKE ALL ON SEQUENCE org.case_events_seq FROM PUBLIC;
GRANT USAGE ON SEQUENCE org.case_events_seq TO app_rw;

-- 分兩步：先加可以是空值的欄位，再設預設值。合成一步的話，既有的每一列都會被重寫並取號，而那個順序是資料表的實體順序，不是寫入順序
ALTER TABLE org.case_events ADD COLUMN seq bigint;
ALTER TABLE org.case_events ALTER COLUMN seq SET DEFAULT nextval('org.case_events_seq');
ALTER SEQUENCE org.case_events_seq OWNED BY org.case_events.seq;

-- ============================================================================
-- 2. 出租人是不是都使用代辦帳號

-- 誰能呼叫：app_rw，在案件所在組織的交易裡（業者的組織交易，或屋主的 withCaseMemberTx 已切到案件的組織）。
-- 回什麼：只回是或否。別的組織的案件、不存在的案件、已交出去的案件、沒有出租人的案件都回 false。不回屋主是誰。
-- Email 也要還是保留網域：以後代辦帳號由屋主認領、換成自己的 Email 之後就能登入，這裡自動回 false，改由屋主自己取消。
CREATE FUNCTION registry.case_lessors_cannot_sign_in(p_case_id text) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((
    SELECT bool_and(p.party_id IS NOT NULL AND lower(a.email) LIKE '%@proxy.invalid')
      FROM org.cases k
      JOIN org.case_members m ON m.org_id = k.org_id AND m.case_id = k.id AND m.relation = 'lessor' AND m.valid_period @> now()
      JOIN control.parties a ON a.id = m.party_id
      LEFT JOIN registry.proxy_owners p ON p.party_id = m.party_id
     WHERE k.id = p_case_id AND k.org_id = nullif(current_setting('app.org_id', true), '')
       AND nullif(current_setting('app.operator_id', true), '') IS NULL
       AND NOT org.is_handed_over('case', k.id)), false)
$$;
REVOKE ALL ON FUNCTION registry.case_lessors_cannot_sign_in(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_lessors_cannot_sign_in(text) TO app_rw;
