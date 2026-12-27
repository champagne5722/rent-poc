-- 補既有案件的承租人鏡像，並印出現在算「還沒歸還」的件數（#1705，規則在 0540）
--
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（同 0515）。能重跑：每次都重新算出。
-- 只寫 registry.case_lessee_parties，不改任何一件案件、合約或成員。部署紀錄是公開的，所以只印筆數與類別。
-- 要知道是哪幾件，由有權限的人在資料庫執行 SELECT DISTINCT case_id FROM registry.case_terms t WHERE registry.holds_over(t)。
DO $$
DECLARE
  v_org record;
  v_row record;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    PERFORM registry.refresh_case_lessee_parties(k.org_id, k.id) FROM org.cases k WHERE k.org_id = v_org.id AND k.case_kind IN ('lease', 'sublease');
  END LOOP;
  PERFORM set_config('app.org_id', '', true);

  FOR v_row IN
    SELECT k.kind, k.label, (SELECT count(DISTINCT t.case_id) FROM registry.case_terms t WHERE t.case_kind = k.kind AND registry.holds_over(t)) AS n
      FROM (VALUES ('lease', '租賃'), ('sublease', '轉租')) AS k (kind, label)
  LOOP
    RAISE NOTICE '已到期或終止、還沒點交歸還的%案件 % 件，完成點交或推進到結算中之前，同一個單位不能簽給別人', v_row.label, v_row.n;
  END LOOP;
END
$$;
