-- 資產清冊的讀取入口與資產參照（#514，規格 #461「資產清冊的讀取」、ADR-0111 決議 5）。
--
-- 資產沒有主檔表。每件資產用資產參照指稱：資產類型（asset_type）加資產編號（asset_id）。
--   property  物件。編號是存續錨點的編號，被合併的錨點沿合併鏈走到存續的那一個。
--   movable   動產。編號是動產自己的編號。
-- 之後加土地或其他資產，函式多回一種類型，既有的呼叫端不用改。

-- registry.owned_property_assets：呼叫者組織持有的物件，一件一列，租賃單位是子項。
-- 誰能呼叫：app_rw，在組織脈絡內。營運者脈絡與沒有組織脈絡回零列。
-- 範圍：物件已成立，而且呼叫者組織自己的所有權節點是已核對。
--   持有關係的資料在 registry.holdings（#855 丁段）：下面的持有摘要讀它。物件的範圍仍以已核對的節點判斷，因為沒有所有權部的舊物件沒有持有關係。受託管理的物件、登錄申請與所有權已變更的物件都不在內。
-- 只讀呼叫者組織自己的營運資料、節點與所有權部裡對應到自己節點的那一列，不回其他共有人。
-- 警告：共有人加入既有物件時，asset_id 是先成立的那一方的錨點編號。伺服端以外不得直接露出它：
--   共有人能從「編號不是自己的」推知別人已經在平台上（ADR-0028 決議 1）。
CREATE FUNCTION registry.owned_property_assets()
RETURNS TABLE (asset_id text, display_name text, location_summary text, holdings jsonb, usage_status text, units jsonb)
LANGUAGE plpgsql STABLE
SECURITY DEFINER
SET search_path = registry, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org text := nullif(current_setting('app.org_id', true), '');
BEGIN
  IF v_org IS NULL OR nullif(current_setting('app.operator_id', true), '') IS NOT NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH nodes AS (
    SELECT n.id AS node_id, n.anchor_id, registry.anchor_survivor(n.anchor_id) AS asset_id, n.holder_masked
      FROM org.ownership_nodes n
     WHERE n.org_id = v_org AND n.status = 'verified' AND registry.anchor_established(n.anchor_id)
  ), unit_rows AS (
    SELECT nd.asset_id, u.id AS rental_unit_id, u.suffix, u.label, p.name, p.address, p.archived_at
      FROM nodes nd
      JOIN registry.rental_units u ON u.anchor_id = nd.anchor_id
      JOIN LATERAL (
        SELECT x.name, x.address, x.archived_at FROM org.properties x
         WHERE x.org_id = v_org AND x.rental_unit_id = u.id ORDER BY (x.archived_at IS NOT NULL), x.id DESC LIMIT 1
      ) p ON true
  ), holders AS (
    SELECT DISTINCT ON (nd.node_id) nd.asset_id, nd.node_id,
           coalesce((SELECT x.name FROM registry.titleholder_versions x WHERE x.titleholder_id = h.titleholder_id ORDER BY x.version_no DESC LIMIT 1),
                    nd.holder_masked) AS name,
           h.mode, coalesce(h.share_num, h.potential_num) AS share_num, coalesce(h.share_den, h.potential_den) AS share_den,
           coalesce(h.is_presumed, false) AS presumed
      FROM nodes nd
      LEFT JOIN registry.live_holdings h ON h.node_id = nd.node_id
     ORDER BY nd.node_id, h.started_on DESC NULLS LAST, h.id DESC NULLS LAST
  )
  SELECT u.asset_id,
         (array_agg(u.name ORDER BY (u.archived_at IS NOT NULL), u.suffix))[1],
         (array_agg(u.address ORDER BY (u.archived_at IS NOT NULL), u.suffix))[1],
         (SELECT jsonb_agg(jsonb_build_object('name', h.name, 'mode', h.mode, 'share_num', h.share_num, 'share_den', h.share_den, 'is_presumed', h.presumed) ORDER BY h.node_id)
            FROM holders h WHERE h.asset_id = u.asset_id),
         CASE WHEN bool_and(u.archived_at IS NOT NULL) THEN 'retired' ELSE 'in_use' END,
         jsonb_agg(jsonb_build_object('rental_unit_id', u.rental_unit_id, 'name', u.name, 'label', u.label, 'suffix', u.suffix, 'archived', u.archived_at IS NOT NULL) ORDER BY u.suffix, u.rental_unit_id)
    FROM unit_rows u
   GROUP BY u.asset_id;
END
$$;
REVOKE ALL ON FUNCTION registry.owned_property_assets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION registry.owned_property_assets() TO app_rw;

-- org.asset_inventory：一個組織的全部資產，橫跨類型。資產清冊唯一的讀取入口。
-- 以呼叫者的身分執行，動產與營運資料的 RLS 生效。營運者脈絡回零列（營運端不讀動產，規格 #461）。
-- 篩選條件，NULL 是不篩：
--   p_asset_type    property 或 movable。
--   p_category_id   動產的類別。有值時只回動產。
--   p_usage_status  in_use 使用中（預設）、retired 不再使用或全部封存。
--   p_unconfirmed   true 只回歸屬待確認的動產，false 只回歸屬已確認的資產。
-- 欄位：
--   asset_class       分類：real_estate 不動產、movable 動產。
--   location_summary  物件是地址。動產是租賃單位的名稱，沒有放在租賃單位時是位置說明。
--   holdings          持有摘要，只含使用中的資產。空陣列而且 is_unconfirmed 是 true，就是歸屬待確認。
--   category_nature   性質是服務的動產照樣列出。計數與彙總由呼叫端排除它。
CREATE FUNCTION org.asset_inventory(
  p_asset_type   text DEFAULT NULL,
  p_category_id  text DEFAULT NULL,
  p_usage_status text DEFAULT 'in_use',
  p_unconfirmed  boolean DEFAULT NULL
)
RETURNS TABLE (asset_type text, asset_id text, asset_class text, display_name text, location_summary text, holdings jsonb, is_unconfirmed boolean,
               usage_status text, category_id text, category_name text, category_nature text, quantity integer, units jsonb)
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  WITH assets AS (
    SELECT 'property'::text AS asset_type, o.asset_id, 'real_estate'::text AS asset_class, o.display_name, o.location_summary,
           CASE WHEN o.usage_status = 'in_use' THEN o.holdings ELSE '[]'::jsonb END AS holdings, false AS is_unconfirmed, o.usage_status,
           NULL::text AS category_id, NULL::text AS category_name, NULL::text AS category_nature, NULL::integer AS quantity, o.units
      FROM registry.owned_property_assets() o
     WHERE p_asset_type IS DISTINCT FROM 'movable' AND p_category_id IS NULL
    UNION ALL
    SELECT 'movable', m.id, 'movable', v.name || coalesce('（' || m.name || '）', ''),
           coalesce((SELECT p.name FROM org.properties p WHERE p.org_id = m.org_id AND p.rental_unit_id = m.rental_unit_id
                      ORDER BY (p.archived_at IS NOT NULL), p.id DESC LIMIT 1), m.location_note),
           coalesce(h.holdings, '[]'::jsonb), m.status = 'in_use' AND h.holdings IS NULL, m.status,
           c.id, c.name, c.nature, CASE WHEN c.nature = 'service' THEN NULL ELSE m.quantity END, '[]'::jsonb
      FROM org.movables m
      JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
      JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('name', s.holder_name, 'mode', s.mode, 'share_num', s.share_num, 'share_den', s.share_den, 'is_presumed', s.is_presumed) ORDER BY s.holding_id) AS holdings
          FROM registry.movable_holding_summary(ARRAY[m.id]) s
      ) h ON m.status = 'in_use'
     WHERE p_asset_type IS DISTINCT FROM 'property' AND (p_category_id IS NULL OR c.id = p_category_id)
       AND nullif(current_setting('app.operator_id', true), '') IS NULL
  )
  SELECT a.asset_type, a.asset_id, a.asset_class, a.display_name, a.location_summary, a.holdings, a.is_unconfirmed, a.usage_status,
         a.category_id, a.category_name, a.category_nature, a.quantity, a.units
    FROM assets a
   WHERE (p_usage_status IS NULL OR a.usage_status = p_usage_status)
     AND (p_unconfirmed IS NULL OR a.is_unconfirmed = p_unconfirmed)
   ORDER BY a.asset_type DESC, a.asset_id
$$;
REVOKE ALL ON FUNCTION org.asset_inventory(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org.asset_inventory(text, text, text, boolean) TO app_rw;
