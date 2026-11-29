-- 契約審閱期：業者記錄交付契約全文的日期（MIL-242 資料段）。
-- 由 runner 以 app_owner 執行。編號 0121：派工單指定（0120 給 MIL-247）。
--
-- 租賃、轉租、委託管理三種契約的公告都要求至少三日的審閱期。點點簽沒有「最早簽署時間」的參數，
-- 所以閘門放在平台的送簽：業者記錄交付日，滿三個曆日才能線上送簽。閘門在 TypeScript（合約訂閱者的 beforeSend）。
-- 這份 migration 只管資料：三個欄位，加一個觸發器守住「誰能寫、什麼時候清空」。
--
-- 沒有新表。沒有新的 app_rw 可呼叫的函式。不改任何既有的政策與授權：app_rw 對 org.contracts 原本就有 UPDATE，新欄位沿用。

-- 1. 三個欄位 -----------------------------------------------------------------------------------------------------
--   review_delivered_on          業者聲明的交付日（台北日期）。契約可能已經在平台外交付，平台記錄業者聲明的日期。
--   review_delivered_at          伺服端記下填寫的時間。使用者傳的值一律丟掉（觸發器寫）。
--   review_delivered_by_party_id 填寫的人（觸發器取自 app.party_id）。
-- 三個欄位一起有值或一起沒有值。
ALTER TABLE org.contracts
  ADD COLUMN review_delivered_on          date,
  ADD COLUMN review_delivered_at          timestamptz,
  ADD COLUMN review_delivered_by_party_id text REFERENCES control.parties (id);

ALTER TABLE org.contracts
  ADD CONSTRAINT contracts_review_delivery_complete
  CHECK ((review_delivered_on IS NULL) = (review_delivered_at IS NULL)
     AND (review_delivered_on IS NOT NULL OR review_delivered_by_party_id IS NULL));

-- 2. 觸發器 -------------------------------------------------------------------------------------------------------
-- 以呼叫者的身分執行（沒有 SECURITY DEFINER），只讀 OLD、NEW 與 app.party_id，不查別的表。
-- 規則：
--   a. 新增的列沒有交付日。新建與撤回後複製的草稿都要重新交付（派工單決定 7）。
--   b. 交付日有變動時：合約必須是草稿（送簽之後凍結）。設定新值時，日期不得晚於台北日期的今天，
--      填寫的時間用資料庫的 now()，填寫的人用 app.party_id，呼叫端傳的值一律覆寫。清成空值時，三個欄位一起清。
--   c. 交付日沒有變動時，填寫的時間與人不得被改。草稿的 fields 或 signature_fields 有改動，交付日一起清空：
--      內容變了，審閱要重算。值沒變的 UPDATE（例如只改狀態、重存同樣的內容）不清。
-- c 放在資料庫而不放在 saveDraft：寫 fields 的路徑不只一條（草稿存檔、指派執業人員、送簽前重新帶入平台欄位、
--   委託人自己填聯絡資料），放在這裡才不會漏掉任何一條，也不會有人繞過。
CREATE FUNCTION org.contracts_review_delivery_guard() RETURNS trigger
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
      IF NEW.review_delivered_on > (now() AT TIME ZONE 'Asia/Taipei')::date THEN
        RAISE EXCEPTION '交付日不得晚於今天' USING ERRCODE = '23514';
      END IF;
      IF coalesce(current_setting('app.party_id', true), '') = '' THEN
        RAISE EXCEPTION '記錄交付日必須有目前請求的使用者' USING ERRCODE = '42501';
      END IF;
      NEW.review_delivered_at := now();
      NEW.review_delivered_by_party_id := current_setting('app.party_id', true);
    END IF;
    RETURN NEW;
  END IF;

  NEW.review_delivered_at := OLD.review_delivered_at;
  NEW.review_delivered_by_party_id := OLD.review_delivered_by_party_id;
  IF OLD.review_delivered_on IS NOT NULL
     AND OLD.status = 'draft'
     AND (NEW.fields IS DISTINCT FROM OLD.fields OR NEW.signature_fields IS DISTINCT FROM OLD.signature_fields) THEN
    NEW.review_delivered_on := NULL;
    NEW.review_delivered_at := NULL;
    NEW.review_delivered_by_party_id := NULL;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_review_delivery_guard() FROM PUBLIC;

CREATE TRIGGER contracts_review_delivery_guard BEFORE INSERT OR UPDATE ON org.contracts
  FOR EACH ROW EXECUTE FUNCTION org.contracts_review_delivery_guard();
