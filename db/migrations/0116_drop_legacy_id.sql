-- 移除 7 張 org 表的 legacy_id 欄（MIL-93，ADR-0012 決議 9）。
-- 由 runner 以 app_owner 執行。編號 0116：派工單指定。
--
-- 為什麼：legacy_id 存舊 SQLite 的整數 id，只供搬資料對照。MIL-90 已取消，沒有搬資料腳本，
-- 切到 Cloud SQL（MIL-92）也已滿 2 週，舊 id 沒有對外引用。非測試的程式沒有讀寫這個欄位。
-- 做法：DROP COLUMN 一併移除 UNIQUE (org_id, legacy_id)。不動其他欄、索引、RLS 與外鍵。
-- 鎖：每張表短暫取 ACCESS EXCLUSIVE，表都不大。
-- 範圍只限這 7 張表。舊 SQLite 檔與 Cloud Storage 的複寫資料不在這支 migration 的範圍。

ALTER TABLE org.properties          DROP COLUMN legacy_id;
ALTER TABLE org.equipment_vocabulary DROP COLUMN legacy_id;
ALTER TABLE org.contracts           DROP COLUMN legacy_id;
ALTER TABLE org.contract_events     DROP COLUMN legacy_id;
ALTER TABLE org.sign_tasks          DROP COLUMN legacy_id;
ALTER TABLE org.signers             DROP COLUMN legacy_id;
ALTER TABLE org.sign_task_files     DROP COLUMN legacy_id;
