-- 印出既有案件裡，有效的發起退租讀不出來的筆數（#1784，規則在 0631）。不改任何資料，能重跑，空資料庫印 0 件。
--
-- 兩類：舊事件的先後確定不了（unconfirmed），與終止日不是存在的日期（invalid_date）。
-- 這兩類的案件，取消應收期別、結算、結束此案件都會先擋下並說明，等人確認，不動帳。
-- 執行身分是 app_owner，org 的表是 FORCE RLS，所以逐一換組織脈絡，做完換回空的（和 0515 相同）。
-- 部署紀錄是公開的，只印筆數，不印案件編號。要知道是哪幾件，由有權限的人在那個組織的脈絡下查 org.case_move_out(案件)。
DO $$
DECLARE
  v_org  record;
  v_row  record;
  v_n    integer[] := ARRAY[0, 0, 0, 0];
BEGIN
  FOR v_org IN SELECT id FROM control.orgs LOOP
    PERFORM set_config('app.org_id', v_org.id, true);
    SELECT count(*) FILTER (WHERE m.status = 'unconfirmed') AS unconfirmed,
           count(*) FILTER (WHERE m.status = 'unconfirmed' AND k.state <> 'closed') AS unconfirmed_open,
           count(*) FILTER (WHERE m.status = 'invalid_date') AS invalid,
           count(*) FILTER (WHERE m.status = 'invalid_date' AND k.state <> 'closed') AS invalid_open
      INTO v_row
      FROM org.cases k CROSS JOIN LATERAL org.case_move_out(k.id) m
     WHERE k.org_id = v_org.id AND k.case_kind IN ('lease', 'sublease', 'master_lease');
    v_n := ARRAY[v_n[1] + v_row.unconfirmed, v_n[2] + v_row.unconfirmed_open, v_n[3] + v_row.invalid, v_n[4] + v_row.invalid_open];
  END LOOP;
  PERFORM set_config('app.org_id', '', true);
  RAISE NOTICE '發起與取消退租的先後確定不了、待人確認的案件 % 件（其中還沒結案 % 件），沒有改動', v_n[1], v_n[2];
  RAISE NOTICE '終止日不是存在的日期的案件 % 件（其中還沒結案 % 件），沒有改動', v_n[3], v_n[4];
END
$$;
