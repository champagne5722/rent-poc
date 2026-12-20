-- 屋主唯讀業者在自己物件上的刊登（#1024，規格 #845）。安全相關：跨組織讀取。
--
-- 刊登屬於刊登者的組織（org.listings，RLS 隔離）。業者憑包租或委託租賃案件刊登屋主的租賃單位時，屋主要能在自己的物件詳情看到，
-- 而且只能看，不能改。誰能看這筆刊登的判斷只有一個函式：registry.listing_viewer_is_owner。列表與詳情都經過它，不各自寫條件。
--
-- 一、registry.listing_viewer_is_owner(p_viewer_org, p_viewer_party, p_listing_org, p_source_case_id) -> boolean
--   誰能呼叫：只有其他定義者函式。app_rw 與 PUBLIC 沒有 EXECUTE。
--   只判斷「看的人是不是這筆刊登所憑案件的屋主」。刊登者看自己的刊登走自己組織的 RLS，不經這裡。
--   回 true：刊登憑據的案件（p_source_case_id）是刊登者組織的包租或委託租賃案件，而且下列兩種關係至少一種成立：
--     1. 案件來自一份申請，申請的屋主組織就是看的人的組織（registry.request_cases 與 registry.mandate_requests）。
--     2. 看的人的 party 是這件案件的 lessor（包租的出租人）、mandator（委託人）或 owner 成員。
--   兩條路徑的時間條件一致，都不看案件是否已結束，也不看成員關係的有效期間（主控定案）。
--   唯一的門檻在 registry.owner_visible_listings：看的組織現在仍在該租賃單位上有物件。
--   回 false：其他一切情形，包含看的人就是刊登者、沒有來源案件的刊登，與承租人、經紀人等其他關係。
--   函式結束時把 app.org_id 還原成呼叫者原本的值。
--
-- 二、registry.owner_visible_listings(p_unit_id, p_listing_id) -> 刊登的公開欄位
--   誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。PUBLIC 不能執行。
--   參數：租賃單位編號，與選填的刊登編號（有值時是詳情，沒有時是列表）。刊登所在的組織由系統從案件鏡像
--         registry.case_terms 找出，呼叫者不能指定。
--   下列條件全部成立才回一列，任何一條不成立都是零列，與沒有刊登逐位元相同：
--     1. 呼叫者的組織有這個租賃單位的物件。
--     2. 刊登的租賃單位就是參數的單位，憑據案件是別的組織的包租或委託租賃案件，並涵蓋這個單位。
--     3. 刊登不是草稿（刊登中或已下架）。草稿是刊登者還在寫的內容。
--     4. registry.listing_viewer_is_owner 回 true。案件已結束時仍讀得到，屋主在委託或包租結束後看得到該單位的已下架刊登。
--   回傳的欄位固定是公開欄位：標題、說明、租金、押金、管理費、可入住日、屋齡、法定用途、縣市、行政區、公開地址、類型、坪數、設備、
--   刊登者標示、狀態與時間、憑據案件的種類。不回案件編號、申請編號、刊登者的組織、標的位置座標、照片檔案與指定的經紀人。
--   沒有任何寫入路徑。

CREATE FUNCTION registry.listing_viewer_is_owner(p_viewer_org text, p_viewer_party text, p_listing_org text, p_source_case_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
DECLARE
  v_prev   text := current_setting('app.org_id', true);
  v_member boolean;
BEGIN
  IF p_viewer_org IS NULL OR p_listing_org IS NULL OR p_viewer_org = p_listing_org OR p_source_case_id IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM registry.case_terms t
                  WHERE t.case_id = p_source_case_id AND t.org_id = p_listing_org AND t.case_kind IN ('master_lease', 'letting_mandate')) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM registry.request_cases rc JOIN registry.mandate_requests r ON r.id = rc.request_id
              WHERE rc.case_id = p_source_case_id AND rc.org_id = p_listing_org AND r.owner_org_id = p_viewer_org) THEN
    RETURN true;
  END IF;
  IF nullif(p_viewer_party, '') IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.org_id', p_listing_org, true);
  SELECT EXISTS (SELECT 1 FROM org.case_members m
                  WHERE m.org_id = p_listing_org AND m.case_id = p_source_case_id AND m.party_id = p_viewer_party
                    AND m.relation IN ('lessor', 'mandator', 'owner'))
    INTO v_member;
  PERFORM set_config('app.org_id', coalesce(v_prev, ''), true);
  RETURN v_member;
END
$$;
REVOKE ALL ON FUNCTION registry.listing_viewer_is_owner(text, text, text, text) FROM PUBLIC;

CREATE FUNCTION registry.owner_visible_listings(p_unit_id text, p_listing_id text DEFAULT NULL)
RETURNS TABLE (id text, status text, title text, description text, rent integer, deposit integer, management_fee integer, available_from date,
               building_age integer, legal_use text, city text, district text, public_address text, property_type text, size double precision,
               equipment jsonb, lister_label text, published_at timestamptz, unlisted_at timestamptz, unlisted_reason text, source_case_kind text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org   text := nullif(current_setting('app.org_id', true), '');
  v_party text := nullif(current_setting('app.party_id', true), '');
  v_host  record;
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM org.properties p WHERE p.org_id = v_org AND p.rental_unit_id = p_unit_id) THEN
    RETURN;
  END IF;
  FOR v_host IN
    SELECT DISTINCT t.org_id AS host_org, t.case_id AS host_case, t.case_kind AS host_kind
      FROM registry.case_terms t
     WHERE t.rental_unit_id = p_unit_id AND t.case_kind IN ('master_lease', 'letting_mandate') AND t.org_id <> v_org
     ORDER BY 1, 2
  LOOP
    PERFORM set_config('app.org_id', v_host.host_org, true);
    RETURN QUERY
    SELECT l.id, l.status, l.title, l.description, l.rent, l.deposit, l.management_fee, l.available_from,
           l.building_age, l.legal_use, l.city, l.district, l.public_address, l.property_type, l.size,
           l.equipment, l.lister_label, l.published_at, l.unlisted_at, l.unlisted_reason, v_host.host_kind
      FROM org.listings l
     WHERE l.org_id = v_host.host_org AND l.source_case_id = v_host.host_case AND l.rental_unit_id = p_unit_id
       AND l.status IN ('published', 'unlisted')
       AND (p_listing_id IS NULL OR l.id = p_listing_id)
       AND registry.listing_viewer_is_owner(v_org, coalesce(v_party, ''), v_host.host_org, v_host.host_case);
  END LOOP;
  PERFORM set_config('app.org_id', v_org, true);
END
$$;
REVOKE ALL ON FUNCTION registry.owner_visible_listings(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owner_visible_listings(text, text) TO app_rw;
