-- #1337：住宅租賃契約的位置格局示意圖（公告第二點（二）1，出租一部分時標註租賃範圍的圖）。
-- 一份契約一張圖。只存重新編碼過的 JPEG（原始檔與拍攝位置都不留，做法同 ADR-0114）。
-- 圖的編號放在契約欄位最上層 fields.layoutDiagramId，只有伺服器寫（PUT /api/contracts/[id] 丟掉請求帶的值）。
-- 編號在契約欄位裡，所以換圖會照既有規則清空審閱期的交付日（contracts_review_delivery_guard），送簽之後跟著契約內容一起凍結（contracts_content_freeze）。
--
-- 這支 migration 新增表、兩個守門觸發器與契約欄位上的引用檢查，不改既有的表與函式。

-- 1. org.contract_layout_diagrams -------------------------------------------------
-- 檔案位置固定是 org/<組織>/layout-diagram/<編號>.jpg，所以兩個組織不會共用同一個檔。
CREATE TABLE org.contract_layout_diagrams (
  id         text PRIMARY KEY CHECK (id ~ '^[0-9A-HJKMNP-TV-Z]{26}$'),
  org_id     text NOT NULL REFERENCES control.orgs (id),
  object_key text NOT NULL,
  sha256     text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- 重新編碼後的實際尺寸（像素）。長邊上限 2000 是 src/lib/lease-premises/layout-diagram-image.ts 的設定值，不是法律要求
  width      integer NOT NULL CHECK (width BETWEEN 1 AND 2000),
  height     integer NOT NULL CHECK (height BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  CONSTRAINT contract_layout_diagrams_key_prefix CHECK (object_key = 'org/' || org_id || '/layout-diagram/' || id || '.jpg')
);

REVOKE ALL ON org.contract_layout_diagrams FROM PUBLIC;
REVOKE TRUNCATE ON org.contract_layout_diagrams FROM app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON org.contract_layout_diagrams TO app_rw;

ALTER TABLE org.contract_layout_diagrams ENABLE ROW LEVEL SECURITY;
ALTER TABLE org.contract_layout_diagrams FORCE ROW LEVEL SECURITY;
CREATE POLICY org_isolation ON org.contract_layout_diagrams
  USING (org_id = current_setting('app.org_id', true))
  WITH CHECK (org_id = current_setting('app.org_id', true));

-- 2. 守門：建立後不得改寫；還有契約引用時不得刪 --------------------------------------------
-- 引用在契約欄位（jsonb），不是外鍵，所以由這支觸發器檢查。契約只是撤回或拒簽的也算引用：複製為新草稿與續約會沿用同一張圖。
-- 刪除時先鎖這一列再查引用。對面（contracts_layout_diagram_ref）寫入引用時對這一列取 FOR KEY SHARE：
-- 兩邊同時進行時，後到的一方等前一方提交，再看到前一方的結果（READ COMMITTED 的每個陳述各取新快照），不會留下懸空的引用。
CREATE FUNCTION org.contract_layout_diagrams_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '位置格局示意圖建立後不得修改，請上傳新的圖';
  END IF;
  PERFORM 1 FROM org.contract_layout_diagrams d WHERE d.org_id = OLD.org_id AND d.id = OLD.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM org.contracts c WHERE c.org_id = OLD.org_id AND c.fields ->> 'layoutDiagramId' = OLD.id) THEN
    RAISE EXCEPTION '還有契約引用這張位置格局示意圖，不得刪除' USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END
$$;
REVOKE ALL ON FUNCTION org.contract_layout_diagrams_guard() FROM PUBLIC;
CREATE TRIGGER contract_layout_diagrams_guard BEFORE UPDATE OR DELETE ON org.contract_layout_diagrams
  FOR EACH ROW EXECUTE FUNCTION org.contract_layout_diagrams_guard();

-- 3. 契約欄位的引用檢查 -----------------------------------------------------------------------
-- 契約的 fields.layoutDiagramId 必須是同一個組織的圖。用呼叫者的權限查，RLS 看不到別的組織的列，所以引用別的組織的圖和引用不存在的圖一樣被擋下。
-- 只在新增，以及更新時這個值有變動才檢查，所以狀態轉移與簽名框的存檔不受影響。
CREATE FUNCTION org.contracts_layout_diagram_ref() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF jsonb_typeof(NEW.fields -> 'layoutDiagramId') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION '位置格局示意圖編號必須是文字' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM org.contract_layout_diagrams d WHERE d.org_id = NEW.org_id AND d.id = NEW.fields ->> 'layoutDiagramId' FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '位置格局示意圖不存在，或不屬於這個組織' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION org.contracts_layout_diagram_ref() FROM PUBLIC;
CREATE TRIGGER contracts_layout_diagram_ref_insert BEFORE INSERT ON org.contracts
  FOR EACH ROW WHEN (NEW.fields -> 'layoutDiagramId' IS NOT NULL) EXECUTE FUNCTION org.contracts_layout_diagram_ref();
CREATE TRIGGER contracts_layout_diagram_ref_update BEFORE UPDATE OF fields ON org.contracts
  FOR EACH ROW WHEN (NEW.fields -> 'layoutDiagramId' IS NOT NULL AND NEW.fields -> 'layoutDiagramId' IS DISTINCT FROM OLD.fields -> 'layoutDiagramId')
  EXECUTE FUNCTION org.contracts_layout_diagram_ref();

-- 找「有沒有契約引用這張圖」用
CREATE INDEX contracts_by_layout_diagram ON org.contracts (org_id, (fields ->> 'layoutDiagramId')) WHERE fields ->> 'layoutDiagramId' IS NOT NULL;
