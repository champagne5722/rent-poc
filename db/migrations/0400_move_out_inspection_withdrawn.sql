-- 取消退租時撤回待確認的退租點交（#1038，R10，ADR-0016 決議 7：退租點交雙方確認前，發起者得取消，案件回到生效中）。
--
-- 之前只有草稿能取消退租：點交紀錄只能往前走、不得刪除，同一個案件同一個種類只有一筆。
-- 送出之後取消，待確認的紀錄會懸著：承租人日後仍能確認它，下一次退租也建不了新的退租點交。
-- 這裡加一個終態「已撤回」（withdrawn）：
--   1. 只有退租點交、只有從待承租人確認、只有案件在退租中時能撤回。撤回記下時間與撤回的人（必須是目前請求的使用者）。
--   2. 撤回後整筆唯讀，承租人不能再確認（inspection_confirmations_before_insert 已要求待承租人確認），也不能記催告。
--   3. 「同一個案件同一個種類只有一筆」改成只算沒有撤回的紀錄，重新發起退租後能建新的退租點交。
--   4. 已撤回的紀錄不能產出點交證明。
-- 已確認與視為完成的紀錄不能撤回：那是雙方確認之後。部分承租人已確認的確認列留著，當作歷史。

ALTER TABLE org.inspection_records DROP CONSTRAINT inspection_records_state_check;
ALTER TABLE org.inspection_records ADD CONSTRAINT inspection_records_state_check
  CHECK (state IN ('draft', 'pending_lessee_confirmation', 'confirmed', 'deemed_completed', 'withdrawn'));

ALTER TABLE org.inspection_records ADD COLUMN withdrawn_at timestamptz;
ALTER TABLE org.inspection_records ADD COLUMN withdrawn_by_party_id text REFERENCES control.parties (id);
ALTER TABLE org.inspection_records ADD CONSTRAINT inspection_records_withdrawn_consistent CHECK (
  (state = 'withdrawn') = (withdrawn_at IS NOT NULL)
  AND (withdrawn_at IS NULL) = (withdrawn_by_party_id IS NULL)
  AND (state <> 'withdrawn' OR kind = 'move_out')
);

ALTER TABLE org.inspection_records DROP CONSTRAINT inspection_records_org_id_case_id_kind_key;
CREATE UNIQUE INDEX inspection_records_one_live_per_kind ON org.inspection_records (org_id, case_id, kind) WHERE state <> 'withdrawn';

-- 更新前的守門：在 0110 的版本之前先處理撤回，其餘照舊。
--   - 已撤回：整筆唯讀。
--   - 撤回：只從待承租人確認，只有退租點交，案件在退租中，內容與確認欄位不變，撤回的人是目前請求的使用者。
--   - 其他狀態不得寫撤回欄位。
CREATE FUNCTION org.inspection_records_withdraw_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.state = 'withdrawn' THEN
    RAISE EXCEPTION '已撤回的點交紀錄不得修改';
  END IF;
  IF NEW.state = 'withdrawn' THEN
    IF OLD.state <> 'pending_lessee_confirmation' OR OLD.kind <> 'move_out' THEN
      RAISE EXCEPTION '只有待承租人確認的退租點交能撤回';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM org.cases k WHERE k.org_id = NEW.org_id AND k.id = NEW.case_id AND k.state = 'move_out') THEN
      RAISE EXCEPTION '案件必須在退租中，才能撤回退租點交';
    END IF;
    IF (NEW.inspected_on, NEW.electricity_reading, NEW.gas_reading, NEW.water_reading, NEW.equipment_rows, NEW.note,
        NEW.submitted_at, NEW.submitted_by_party_id, NEW.confirmed_at, NEW.deemed_completed_at, NEW.deemed_by_party_id, NEW.deemed_notice_id)
         IS DISTINCT FROM
       (OLD.inspected_on, OLD.electricity_reading, OLD.gas_reading, OLD.water_reading, OLD.equipment_rows, OLD.note,
        OLD.submitted_at, OLD.submitted_by_party_id, OLD.confirmed_at, OLD.deemed_completed_at, OLD.deemed_by_party_id, OLD.deemed_notice_id) THEN
      RAISE EXCEPTION '撤回點交紀錄時不得修改內容';
    END IF;
    IF coalesce(current_setting('app.party_id', true), '') = '' OR NEW.withdrawn_by_party_id IS DISTINCT FROM current_setting('app.party_id', true) THEN
      RAISE EXCEPTION '撤回的人必須是目前請求的使用者';
    END IF;
    -- 撤回是終態，跳過 0110 的守門（那裡不認得這個狀態）
    RETURN NEW;
  END IF;
  IF (NEW.withdrawn_at, NEW.withdrawn_by_party_id) IS DISTINCT FROM (OLD.withdrawn_at, OLD.withdrawn_by_party_id) THEN
    RAISE EXCEPTION '只有撤回時才能寫入撤回的欄位';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.inspection_records_withdraw_guard() FROM PUBLIC;

-- 0110 的守門遇到撤回會拒絕（送出之後只能確認或視為完成），所以撤回時要先放行。
-- 觸發器依名稱的字母順序執行：這一支命名在 inspection_records_before_update 之前，撤回時改由 0110 的守門讀到的狀態決定。
-- 0110 的守門對 NEW.state = 'withdrawn' 會走到最後的 RETURN NEW（不是 draft、confirmed、deemed_completed），
-- 只檢查視為完成欄位沒有被寫，與撤回一致。所以兩支都執行也不衝突。
CREATE TRIGGER inspection_records_a_withdraw_guard BEFORE UPDATE ON org.inspection_records
  FOR EACH ROW EXECUTE FUNCTION org.inspection_records_withdraw_guard();

-- 點交證明：已撤回的紀錄不能產出。其餘與 0110 相同。
CREATE OR REPLACE FUNCTION org.inspection_certificates_before_insert() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_kind  text;
  v_state text;
BEGIN
  IF NEW.state <> 'generated' THEN
    RAISE EXCEPTION '點交證明必須從已產出的狀態開始';
  END IF;
  SELECT r.kind, r.state INTO v_kind, v_state FROM org.inspection_records r
   WHERE r.org_id = NEW.org_id AND r.case_id = NEW.case_id AND r.id = NEW.inspection_id FOR SHARE;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION '點交紀錄不存在';
  END IF;
  IF v_state IN ('draft', 'pending_lessee_confirmation', 'withdrawn') THEN
    RAISE EXCEPTION '點交紀錄尚未完成確認，不能產出點交證明';
  END IF;
  IF v_kind <> NEW.kind THEN
    RAISE EXCEPTION '點交證明的種類必須與點交紀錄相同';
  END IF;
  RETURN NEW;
END
$$;
