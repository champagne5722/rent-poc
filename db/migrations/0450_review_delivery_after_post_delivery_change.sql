-- 記錄過交付日之後內容又改動，交付日不得早於最後一次改動的日期（#1312，接 #845、#1071）。
--
-- 現況：草稿的契約內容（fields）改動時，觸發器 org.contracts_review_delivery_guard（0350）清空交付日。
-- 但業者能填回同一個舊日期，審閱期照樣通過，對方沒有看過改後的條款。
--
-- 法規依據（一手來源，已讀全文）：
--   消費者保護法第 11 條之 1 第 1 項：訂立定型化契約前，應給消費者合理期間審閱「全部條款內容」。
--   第 3 項：沒有給審閱期的條款不構成契約內容。
--   法律沒有明文規定交付日能不能早於改動日。主控定案（#1312【主控】留言）選最不會違法的做法。
--
-- 規則（【主控】留言的三條）：
--   1. 還沒記錄過交付日的草稿：填寫與修改內容都沒有下限。交付日是業者的聲明，維持得填平台外更早的日期，不得晚於今天（#1164）。
--   2. 記錄過交付日之後，內容又改動：交付日清空，重新記錄時不得早於最後一次改動的台北日期。之後每再改一次，
--      下限跟著往後移，即使當時還沒重新記錄。
--   3. 只改簽署方式、簽名框（signature_fields、signing_method）：不清空，也不設下限。
--
-- 新欄位 org.contracts.changed_after_delivery_on：「記錄過交付日之後」最後一次內容改動的台北日期，由觸發器寫（請求傳的值一律丟掉）。
--   NULL 是沒有下限。寫的條件：OLD.status = 'draft'、fields 的值有變（IS DISTINCT FROM），而且曾經記錄過交付日：
--   OLD.review_delivered_on 有值，或這個欄位已經有值（清空之後還沒重新記錄）。第一次填內容、記錄之前的修改都不寫。
--
-- 不改內容就把交付日清成空值：0350 以前的觸發器允許（直接 UPDATE 設成 NULL），而且會讓之後的內容改動不再設下限
--   （清空後交付日與下限都是 NULL，看起來像沒記錄過）。這是繞過下限的路徑。應用程式沒有這樣的功能，
--   所以改成擋下：草稿有交付日時，交付日只能因內容改動而清空（42501）。沒有交付日時設成 NULL 沒有變動，不受影響。
--
-- 既有草稿：新欄位不補值，一律是 NULL，沒有下限。理由：updated_at 會被簽署方式、簽名框的存檔更新，不能代表內容改動日。
--   代價：這個檔執行之前就記錄過交付日的草稿，要等下一次內容改動才有下限（改動時 OLD.review_delivered_on 有值，會寫入）。
--
-- 新舊版本交錯：這個檔只先加欄位與換函式本體，舊版程式照常運作。舊版的 SELECT 有列出欄位名稱，不受新欄位影響；
--   觸發器在資料庫，舊版程式存檔草稿時一樣會寫這個欄位。舊版記錄交付日時沒有先檢查下限，被觸發器擋下會得到 23514。
--
-- 只換函式本體。觸發器、權限與擁有者不變（CREATE OR REPLACE 保留）。其餘規則與 0350 相同：
--   a. 新增的列沒有交付日，也沒有下限。
--   b. 交付日有變動時：合約必須是草稿；設定新值時日期不得晚於台北日期的今天，也不得早於下限；
--      填寫的時間與人由資料庫寫。
--   c. 交付日沒有變動時，填寫的時間與人不得被改。草稿的 fields 有改動，交付日一起清空。
ALTER TABLE org.contracts ADD COLUMN changed_after_delivery_on date;

CREATE OR REPLACE FUNCTION org.contracts_review_delivery_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
    NEW.changed_after_delivery_on := NULL;
    RETURN NEW;
  END IF;

  -- 下限：只有「記錄過交付日之後」的草稿 fields 改動才更新，日期用台北時間。請求傳的值一律丟掉
  NEW.changed_after_delivery_on := OLD.changed_after_delivery_on;
  IF OLD.status = 'draft'
     AND NEW.fields IS DISTINCT FROM OLD.fields
     AND (OLD.review_delivered_on IS NOT NULL OR OLD.changed_after_delivery_on IS NOT NULL) THEN
    NEW.changed_after_delivery_on := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
  END IF;

  IF NEW.review_delivered_on IS DISTINCT FROM OLD.review_delivered_on THEN
    IF OLD.status <> 'draft' OR NEW.status <> 'draft' THEN
      RAISE EXCEPTION '合約離開草稿之後，交付日不得修改' USING ERRCODE = '42501';
    END IF;
    IF NEW.review_delivered_on IS NULL THEN
      -- 交付日只能因內容改動而清空。內容沒變就清成空值，會讓之後的內容改動不再設下限，所以擋下
      IF NEW.fields IS NOT DISTINCT FROM OLD.fields THEN
        RAISE EXCEPTION '交付日只能因契約內容改動而清空' USING ERRCODE = '42501';
      END IF;
      NEW.review_delivered_at := NULL;
      NEW.review_delivered_by_party_id := NULL;
    ELSE
      IF NEW.review_delivered_on > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
        RAISE EXCEPTION '交付日不得晚於今天' USING ERRCODE = '23514';
      END IF;
      IF coalesce(current_setting('app.party_id', true), '') = '' THEN
        RAISE EXCEPTION '記錄交付日必須有目前請求的使用者' USING ERRCODE = '42501';
      END IF;
      IF NEW.changed_after_delivery_on IS NOT NULL AND NEW.review_delivered_on < NEW.changed_after_delivery_on THEN
        RAISE EXCEPTION '交付日不得早於交付之後的內容最後改動日' USING ERRCODE = '23514';
      END IF;
      NEW.review_delivered_at := control.clock_now();
      PERFORM control.note_demo_write('org.contracts.review_delivered_at', NEW.review_delivered_at);
      NEW.review_delivered_by_party_id := current_setting('app.party_id', true);
    END IF;
    RETURN NEW;
  END IF;

  NEW.review_delivered_at := OLD.review_delivered_at;
  NEW.review_delivered_by_party_id := OLD.review_delivered_by_party_id;
  IF OLD.review_delivered_on IS NOT NULL
     AND OLD.status = 'draft'
     AND NEW.fields IS DISTINCT FROM OLD.fields THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
  END IF;
  RETURN NEW;
END
$$;
