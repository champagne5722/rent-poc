-- 點交確認列的寫入者檢查（#1035，PR 1072 審查建議）。安全相關：觸發器。
--
-- 0340 加了 method 與 recorded_by_party_id，但寫入者是誰只靠 route 與固定的 repository 方法保證。這支 migration 讓資料庫自己擋：
--   method = 'link'：寫入者（app.party_id）必須就是被確認的承租人本人（NEW.party_id）。出租方與主辦組織不得用 link 代為確認。
--   method = 'on_site'：recorded_by_party_id 必須等於寫入者（app.party_id）。記錄的人不得冒用別人的名字。
--   兩種方式都要求 app.party_id 有值：沒有行為者的交易不得寫確認列。
-- 其餘檢查照舊：紀錄在待承租人確認，確認的人是案件目前有效的承租人而且關係一致。
--
-- 取代 0110_inspections_and_repairs.sql 的舊說明（舊 migration 不改檔）：
--   第 137 到 138 行「平台不代為確認：這張表只有 withCaseMemberTx 的固定 repository 方法寫入」
--   與 inspection_confirmations_before_insert 內「平台與出租方不得代為確認」。
--   現行規則：承租人自己確認走 link，寫入者必須是本人；承租人在現場確認時，出租方或主辦組織記錄 on_site，
--   確認的人仍是承租人，記錄的人寫在 recorded_by_party_id。平台不代為確認這一點不變。

CREATE OR REPLACE FUNCTION org.inspection_confirmations_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_state text;
  v_actor text := nullif(current_setting('app.party_id', true), '');
BEGIN
  SELECT r.state INTO v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.record_id FOR SHARE;
  IF v_state IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  IF v_state <> 'pending_lessee_confirmation' THEN
    RAISE EXCEPTION '點交紀錄不在待承租人確認，不能確認';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM org.case_members m
        WHERE m.org_id = NEW.org_id AND m.case_id = NEW.case_id AND m.party_id = NEW.party_id
          AND m.relation = NEW.relation AND m.valid_period @> now()) THEN
    RAISE EXCEPTION '只有案件目前有效的承租人能確認點交';
  END IF;
  IF v_actor IS NULL THEN
    RAISE EXCEPTION '寫入確認列必須有行為者';
  END IF;
  IF NEW.method = 'link' AND v_actor <> NEW.party_id THEN
    RAISE EXCEPTION '承租人自己確認時，寫入者必須是承租人本人';
  END IF;
  IF NEW.method = 'on_site' AND NEW.recorded_by_party_id <> v_actor THEN
    RAISE EXCEPTION '現場確認的記錄人必須是寫入者本人';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_confirmations_before_insert() FROM PUBLIC;
