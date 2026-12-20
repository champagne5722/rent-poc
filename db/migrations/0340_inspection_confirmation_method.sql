-- 點交的承租人確認記下方式（#1035，規格 #1028 的 R6，ADR-0100 決議 5）。
--
-- 承租人從點交確認連結確認，方式是 link。承租人在現場當面確認時，出租方或主辦組織代為記錄，方式是 on_site（現場確認），
-- 不限自管：租賃自管、代管、包租與轉租都適用。
--
-- 一、method：link 或 on_site。既有的列都是承租人自己確認，預設 link。
-- 二、recorded_by_party_id：現場確認時記錄的人（出租方或主辦組織的成員）。link 時必須是空的，on_site 時必須有值。
--     確認的人仍然是案件目前有效的承租人（party_id），觸發器 inspection_confirmations_before_insert 照舊檢查，不放寬。
-- 只增不改的觸發器照舊生效，新欄位不能事後修改。權限不變：app_rw 已有 INSERT 與 SELECT，RLS 政策是列層級，不必改。

ALTER TABLE org.inspection_confirmations
  ADD COLUMN method text NOT NULL DEFAULT 'link' CHECK (method IN ('link', 'on_site')),
  ADD COLUMN recorded_by_party_id text REFERENCES control.parties (id);

ALTER TABLE org.inspection_confirmations
  ADD CONSTRAINT inspection_confirmations_method_recorder
  CHECK ((method = 'on_site') = (recorded_by_party_id IS NOT NULL));
