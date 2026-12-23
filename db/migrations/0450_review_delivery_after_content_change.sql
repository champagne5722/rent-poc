-- 交付日不得早於契約內容最後一次改動的日期（#1312，接 #845、#1071）。
--
-- 現況：草稿的契約內容（fields）改動時，觸發器 org.contracts_review_delivery_guard（0350）清空交付日。
-- 但業者能填回同一個舊日期，審閱期照樣通過，對方沒有看過改後的條款。
--
-- 法規依據（一手來源，已讀全文）：
--   消費者保護法第 11 條之 1 第 1 項：訂立定型化契約前，應給消費者合理期間審閱「全部條款內容」。
--   第 3 項：沒有給審閱期的條款不構成契約內容。
--   法律沒有明文規定交付日能不能早於改動日。主控定案（#1312）選最不會違法的做法：不得早於最後改動日。
--
-- 新規則：
--   1. 新欄位 org.contracts.content_changed_on：草稿的 fields 最後一次改動的台北日期，由觸發器寫（請求傳的值一律丟掉）。
--      判斷與清空交付日同一條：OLD.status = 'draft' 而且 fields 的值有變（IS DISTINCT FROM）。
--      signature_fields、signing_method 與值沒變的 UPDATE 都不算，所以不改這個日期。
--   2. 記錄新的交付日時（交付日有變動而且不是清成空值），日期不得早於 content_changed_on，否則 23514。
--      同一個 UPDATE 同時改 fields，用改動後的日期比。
--   3. 沒有改動過的契約（content_changed_on 是 NULL）沒有下限，維持得填建立日之前的交付日，只是不得晚於今天（#1164）。
--
-- 既有草稿：新欄位不補值，一律是 NULL，也就是「沒有紀錄」，當成沒有改動過，不擋。
--   理由：updated_at 會被簽署方式、簽名框的存檔更新，不能代表內容改動日；用它回補會把沒改過內容的契約誤擋。
--   代價：這個檔執行之前就改過內容的草稿，要等下一次內容改動才有下限。這些草稿的交付日早已被 0350 的觸發器清過一次。
--
-- 新舊版本交錯：這個檔只先加欄位與換函式本體，舊版程式照常運作。
--   觸發器在資料庫，舊版程式存檔草稿時一樣會寫 content_changed_on；舊版的 SELECT 有列出欄位名稱，不受新欄位影響。
--   舊版記錄交付日時沒有先檢查下限，被觸發器擋下會得到 23514 的錯誤。
--
-- 只換函式本體。觸發器、權限與擁有者不變（CREATE OR REPLACE 保留）。其餘規則與 0350 相同：
--   a. 新增的列沒有交付日，也沒有內容改動日。
--   b. 交付日有變動時：合約必須是草稿；設定新值時日期不得晚於台北日期的今天，也不得早於內容最後改動日；
--      填寫的時間與人由資料庫寫；清成空值時三欄一起清。
--   c. 交付日沒有變動時，填寫的時間與人不得被改。草稿的 fields 有改動，交付日一起清空。
ALTER TABLE org.contracts ADD COLUMN content_changed_on date;

CREATE OR REPLACE FUNCTION org.contracts_review_delivery_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
    NEW.content_changed_on := NULL;
    RETURN NEW;
  END IF;

  -- 內容最後改動日：只有草稿的 fields 改動才更新，日期用台北時間。請求傳的值一律丟掉
  NEW.content_changed_on := OLD.content_changed_on;
  IF OLD.status = 'draft' AND NEW.fields IS DISTINCT FROM OLD.fields THEN
    NEW.content_changed_on := (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date;
  END IF;

  IF NEW.review_delivered_on IS DISTINCT FROM OLD.review_delivered_on THEN
    IF OLD.status <> 'draft' OR NEW.status <> 'draft' THEN
      RAISE EXCEPTION '合約離開草稿之後，交付日不得修改' USING ERRCODE = '42501';
    END IF;
    IF NEW.review_delivered_on IS NULL THEN
      NEW.review_delivered_at := NULL;
      NEW.review_delivered_by_party_id := NULL;
    ELSE
      IF NEW.review_delivered_on > (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date THEN
        RAISE EXCEPTION '交付日不得晚於今天' USING ERRCODE = '23514';
      END IF;
      IF coalesce(current_setting('app.party_id', true), '') = '' THEN
        RAISE EXCEPTION '記錄交付日必須有目前請求的使用者' USING ERRCODE = '42501';
      END IF;
      IF NEW.content_changed_on IS NOT NULL AND NEW.review_delivered_on < NEW.content_changed_on THEN
        RAISE EXCEPTION '交付日不得早於契約內容最後改動日' USING ERRCODE = '23514';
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
