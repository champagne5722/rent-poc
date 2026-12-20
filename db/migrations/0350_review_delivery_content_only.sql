-- 審閱期交付日只在契約內容改動時清空（#1071，接 #845 B 線、#950）。
--
-- 現況：觸發器 org.contracts_review_delivery_guard（0040）在 fields 或 signature_fields 任一改動時清空交付日。
-- 業者只是移動、新增或刪除簽名框，就得重記交付日，最早可簽日跟著往後延。
--
-- 新規則：只有契約內容（fields）改動才清空交付日。signature_fields 改動不清。
--
-- 法規依據（一手來源，已讀全文）：
--   消費者保護法第 11 條之 1 第 1 項：訂立定型化契約前，應給消費者合理期間審閱全部條款內容。
--   內政部「住宅租賃定型化契約應記載及不得記載事項」應記載事項第 1 點：契約經承租人攜回審閱，審閱期間至少三日
--   （https://glrs.moi.gov.tw/LawContent.aspx?id=GL000907 ，114 年 4 月 18 日修正）。
-- 兩處的審閱對象都是契約條款內容。簽名框在文件上的位置不是條款內容，法律沒有明文把它列入審閱對象。
-- 主控定案（#1071）：只在契約內容改動時重算審閱期。簽署方式（signing_method）已用同樣理由排除（0040）。
--
-- 只換函式本體。觸發器、權限與擁有者不變（CREATE OR REPLACE 保留）。其餘規則與 0040 相同：
--   a. 新增的列沒有交付日。
--   b. 交付日有變動時：合約必須是草稿；設定新值時日期不得晚於台北日期的今天，填寫的時間與人由資料庫寫；清成空值時三欄一起清。
--   c. 交付日沒有變動時，填寫的時間與人不得被改。草稿的 fields 有改動，交付日一起清空。
--      signature_fields 改動、值沒變的 UPDATE（例如只改狀態、重存同樣的內容）都不清。
CREATE OR REPLACE FUNCTION org.contracts_review_delivery_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
    RETURN NEW;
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
