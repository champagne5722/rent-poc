-- 取消應收期別的兩個依據（#1784）：案件事件的寫入順序，與出租人有沒有人能自己登入操作
--
-- 1. org.case_events.seq：事件的寫入順序。
--    為什麼：終止日取自最近一次「發起退租」或「取消退租」。以前用事件編號（ULID）排先後，但編號是各個服務行程自己產生的，
--    同一毫秒、或兩個行程的時鐘不同時，後寫的編號可能比較小。occurred_at 也是服務的時鐘，created_at 是交易開始的時間，都不是寫入順序。
--    為什麼用序號就對：每一次狀態轉移都先更新案件列、再寫事件（case-store 的 dispatch），案件列的鎖到提交才放開，
--    所以同一件案件的下一次轉移一定在這一次提交之後才取號，序號的先後就是轉移的先後。
--    既有的事件不改寫，seq 是空的。怎麼讀（含沒有序號的舊事件）只寫在 0631 的 org.case_move_out，別的地方不自己排序。
-- 2. registry.case_lessor_sign_in(案件)：這件案件現在的出租人，有沒有人能自己登入操作。只有這一個判斷，回三種：
--      ready       至少一位出租人能自己登入操作：有自己的帳號（control.users）、不是代辦帳號、案件關係現在有效，
--                  而且帳號已經加入組織（屋主頁要組織身分才進得去，沒有組織的帳號登入後走不到按鈕）。
--      proxy_only  現在的出租人全部使用代辦帳號（屋主確認代辦申請時平台建立的，不能登入）。
--      not_ready   其餘：有不是代辦帳號的出租人，但沒有一位能自己登入操作（沒有帳號、還沒建立組織）。
--    只給「應收期別由誰取消」用（src/lib/case-ledger/cancel-authority.ts）：
--      proxy_only 時由業者的管理員代屋主取消；其餘由屋主取消。not_ready 不擴大業者的權限，只讓訊息照實寫「屋主還沒有能登入操作的帳號」。
--    代辦帳號看 registry.proxy_owners，不只看 Email：Email 是業者能填的，代辦帳號只有屋主確認代辦申請時才建立。
--    所以業者不能靠填一個沒有人用的 Email，把屋主變成「不能登入」來取得代為取消的資格。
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
-- 2. 出租人有沒有人能自己登入操作

-- 誰能呼叫：app_rw，在案件所在組織的交易裡（業者的組織交易，或屋主的 withCaseMemberTx 已切到案件的組織）。
-- 回什麼：只回三種狀態之一，不回是哪一位、帳號與組織的編號。
-- 別的組織的案件、不存在的案件、已交出去的案件、沒有出租人的案件、營運者脈絡都回 not_ready：絕不回 proxy_only（那會讓管理員能代為取消）。
-- Email 也要還是保留網域：以後代辦帳號由屋主認領、換成自己的 Email 之後就能登入，這裡自動不再算代辦帳號。
CREATE FUNCTION registry.case_lessor_sign_in(p_case_id text) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN coalesce(bool_or(x.operable), false) THEN 'ready'
              WHEN coalesce(bool_and(x.proxy), false) THEN 'proxy_only'
              ELSE 'not_ready'
         END
    FROM (
      SELECT p.party_id IS NOT NULL AND lower(a.email) LIKE '%@proxy.invalid' AS proxy,
             p.party_id IS NULL AND lower(a.email) NOT LIKE '%@proxy.invalid'
               AND EXISTS (SELECT 1 FROM control.users u JOIN control.org_memberships om ON om.user_id = u.id WHERE u.party_id = m.party_id) AS operable
        FROM org.cases k
        JOIN org.case_members m ON m.org_id = k.org_id AND m.case_id = k.id AND m.relation = 'lessor' AND m.valid_period @> now()
        JOIN control.parties a ON a.id = m.party_id
        LEFT JOIN registry.proxy_owners p ON p.party_id = m.party_id
       WHERE k.id = p_case_id AND k.org_id = nullif(current_setting('app.org_id', true), '')
         AND nullif(current_setting('app.operator_id', true), '') IS NULL
         AND NOT org.is_handed_over('case', k.id)
    ) x
$$;
REVOKE ALL ON FUNCTION registry.case_lessor_sign_in(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.case_lessor_sign_in(text) TO app_rw;
