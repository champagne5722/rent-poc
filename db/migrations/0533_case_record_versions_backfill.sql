-- 上線前就有的案件資料各補一版紀錄（#1593，規則在 0532）
--
-- 0532 的觸發器只記得它建立之後的變動。上線前就有、之後一直沒改過的列沒有版本，換手之後前一手會讀不到它，所以各補一版。
-- 這些列什麼時候變成現在的樣子已經查不出來，時間記成 -infinity，視為「上線前就存在」。
-- 編號用負的：補的這一版永遠排在真正的版本之前。補的途中有人改了同一列，那個版本仍然比較新。
--
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（做法同 0531）。
-- 帳務的兩張表只給 app_rw 讀，這裡暫時加一條讀取政策，做完拿掉。
-- 能重跑：已經有任何版本的列略過。空資料庫只印 0 筆。部署紀錄是公開的，只印筆數。
CREATE POLICY backfill_read ON org.ledger_journals FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));
CREATE POLICY backfill_read ON org.ledger_entries FOR SELECT TO app_owner USING (org_id = nullif(current_setting('app.org_id', true), ''));

DO $$
DECLARE
  v_org   record;
  t       record;
  v_first bigint := 0;
  v_min   bigint;
  v_n     integer := 0;
  v_rows  integer;
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT min(v.id) INTO v_min FROM org.case_record_versions v;
    v_first := least(v_first, v_min);
  END LOOP;
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    -- 表與欄位取自觸發器的參數，和之後的紀錄用同一份清單
    FOR t IN
      SELECT c.relname AS name, substring(pg_get_triggerdef(g.oid) FROM $re$capture_case_record\('(\w+)'$re$) AS scope_column
        FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
       WHERE g.tgfoid = 'org.capture_case_record()'::regprocedure AND c.relnamespace = 'org'::regnamespace
       ORDER BY 1
    LOOP
      EXECUTE format(
        $sql$
          INSERT INTO org.case_record_versions (id, org_id, source_table, row_id, scope_id, recorded_at, content)
          OVERRIDING SYSTEM VALUE
          SELECT $1 - row_number() OVER (ORDER BY x.id), x.org_id, %1$L, x.id, x.%2$I, '-infinity', to_jsonb(x)
            FROM org.%1$I x
           WHERE x.org_id = $2
             AND NOT EXISTS (SELECT 1 FROM org.case_record_versions v WHERE v.org_id = x.org_id AND v.source_table = %1$L AND v.row_id = x.id)
        $sql$, t.name, t.scope_column)
      USING v_first, v_org.id;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_first := v_first - v_rows;
      v_n := v_n + v_rows;
    END LOOP;
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '上線前的案件資料補了版本紀錄 % 筆', v_n;
END
$$;

DROP POLICY backfill_read ON org.ledger_journals;
DROP POLICY backfill_read ON org.ledger_entries;
