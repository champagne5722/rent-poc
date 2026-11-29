-- 簽署服務商加入紙本（MIL-247，spec MIL-207）。
-- 由 runner 以 app_owner 執行。只放寬三個表的服務商 CHECK，加上 'paper'。不新增表、不改資料。
-- 紙本簽署沒有外部服務，任務編號由平台產生。對方的確認事件經 control.inbox_messages 進簽署模組，
-- 路由列的主鍵仍是 (provider, provider_task_ref)，所以紙本任務編號與其他服務商的編號互不干擾。

ALTER TABLE org.sign_tasks DROP CONSTRAINT sign_tasks_provider_check;
ALTER TABLE org.sign_tasks
  ADD CONSTRAINT sign_tasks_provider_check CHECK (provider IN ('dottedsign', 'mock', 'paper'));

ALTER TABLE control.sign_task_routes DROP CONSTRAINT sign_task_routes_provider_check;
ALTER TABLE control.sign_task_routes
  ADD CONSTRAINT sign_task_routes_provider_check CHECK (provider IN ('dottedsign', 'mock', 'paper'));

ALTER TABLE control.inbox_messages DROP CONSTRAINT inbox_messages_provider_check;
ALTER TABLE control.inbox_messages
  ADD CONSTRAINT inbox_messages_provider_check CHECK (provider IN ('dottedsign', 'mock', 'paper'));
