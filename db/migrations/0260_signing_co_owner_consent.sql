-- 簽署模組認得共有人同意書與共有人簽署人（GitHub #536，規格 #505 決議 17、18、19）。
-- 由 runner 以 app_owner 執行。這份 migration 只放寬與新增 CHECK，不新增表與函式，不改任何資料列。
--
-- 做了三件事：
--   1. org.sign_tasks 加 subject_type 的 CHECK，清單是五種簽署標的（含新的 co_owner_consent）。
--      原本這個欄位沒有 CHECK，常數 SIGNING_SUBJECT_TYPES 以外的種類寫得進去。
--   2. org.outbox 加 subject_type 的 CHECK。send_email 列的 subject_type 由通知模組決定（notification_email），
--      不是簽署標的，所以只對簽署動作的列檢查。清單與 org.sign_tasks 相同。
--   3. org.signers 的 role CHECK 加 co_owner。
--
-- 沒有改的部分：
--   - org.signature_records 與 org.signing_lapses 的形狀 CHECK（0103、0111）不動。共有人不是執業人員，
--     這兩張表不得出現 co_owner_consent。它們的 subject_type CHECK 沒有這個值，形狀 CHECK 也不放行。
--   - 簽署人表的姓名欄只存遮罩姓名，email 欄存別名。這張票不改欄位，只放寬 role。
--   - 每個簽署任務只有一位簽署人，沿用 (org_id, sign_task_id, position) 唯一鍵，不改依序簽署的假設。
--
-- 既有資料：sign_tasks 與 outbox 現有的列只有 contract 與 handover_certificate 兩種，新 CHECK 一次通過。

-- 1. org.sign_tasks ------------------------------------------------------------------------------
ALTER TABLE org.sign_tasks
  ADD CONSTRAINT sign_tasks_subject_type_check
  CHECK (subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'co_owner_consent'));

-- 2. org.outbox ----------------------------------------------------------------------------------
ALTER TABLE org.outbox
  ADD CONSTRAINT outbox_sign_subject_type_check
  CHECK (
    action = 'send_email'
    OR subject_type IN ('contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate', 'co_owner_consent')
  );

-- 3. org.signers ---------------------------------------------------------------------------------
-- 先加新的 CHECK 再刪舊的，新舊並存的期間沒有只靠較弱約束的時點。
ALTER TABLE org.signers
  ADD CONSTRAINT signers_role_check_v2
  CHECK (role IN ('party_a', 'party_b', 'practitioner', 'co_owner'));
ALTER TABLE org.signers DROP CONSTRAINT signers_role_check;
ALTER TABLE org.signers RENAME CONSTRAINT signers_role_check_v2 TO signers_role_check;
