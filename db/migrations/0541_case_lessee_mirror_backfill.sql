-- 補既有案件的承租人鏡像（#1705，鏡像在 0540，用它的規則在 0542）
--
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（同 0515）。能重跑：每次都重新算出。
-- 只寫 registry.case_lessee_parties，不改任何一件案件、合約或成員。
DO $$
DECLARE
  v_org record;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    PERFORM registry.refresh_case_lessee_parties(k.org_id, k.id) FROM org.cases k WHERE k.org_id = v_org.id AND k.case_kind IN ('lease', 'sublease');
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
END
$$;
