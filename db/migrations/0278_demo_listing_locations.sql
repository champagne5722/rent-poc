-- #819 故事 33：示範站的示範刊登補上位置。部署不會自動跑種子，所以舊版種子建的兩筆示範刊登在這裡補。
-- 只認標題與行政區都還是種子原值、而且沒有位置的刊登，使用者改過的不動。沒有示範刊登的資料庫（正式環境、測試）什麼都不會發生。
-- 位置和 src/lib/demo-seed/seed.ts 的 DEMO_LISTED 相同。org.listings 有 FORCE RLS，所以逐組織設定脈絡。
DO $$
DECLARE
  v_org   text;
  v_done  integer := 0;
  v_rows  integer;
  v_total integer;
  v_left  integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs WHERE kind = 'owner' LOOP
    PERFORM set_config('app.org_id', v_org, true);
    UPDATE org.listings l SET marked_lat = d.lat, marked_lng = d.lng
      FROM (VALUES
        ('示範刊登：信義區採光套房，近捷運', '信義區', 25.0331::double precision, 121.5637::double precision),
        ('示範刊登：中山區兩房，適合小家庭', '中山區', 25.0527, 121.5331)
      ) AS d (title, district, lat, lng)
     WHERE l.title = d.title AND l.district = d.district AND l.marked_lat IS NULL;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    v_done := v_done + v_rows;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  SELECT count(*), count(*) FILTER (WHERE approx_lat IS NULL) INTO v_total, v_left FROM control.published_listings;
  RAISE NOTICE '示範刊登補上位置 % 筆。刊登中 % 筆，其中沒有位置 % 筆', v_done, v_total, v_left;
END
$$;
