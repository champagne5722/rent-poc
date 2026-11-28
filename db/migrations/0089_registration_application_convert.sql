-- 既有資料轉成「登錄是申請，核對通過物件才成立」（MIL-221 資料段第一部分，ADR-0031）。
-- 由 runner 以 app_owner 執行。0088 建好欄位、索引與函式，這份只轉資料，不改任何結構。與 0088 同一次發佈。
--
-- 轉換規則：
--   1. 已成立：有通過核對而且沒有失效的節點，而且還有物件列指著它的錨點。
--      「有通過核對而且沒有失效的節點」以 registry.verified_ownership_keys 的列判斷：判定函式在節點轉已驗證時寫入，
--      節點失效時 lapse_ownership_node 在同一個交易刪除，兩者永遠一起變。這樣不必繞過組織表的 RLS。
--      「還有物件列指著它」以租賃單位的 holder_count > 0 判斷（0032 的觸發器維護）。
--      成立時間取核對通過的時間，鍵取已驗證的鍵（營運者比對過的那一組）。
--      被合併的錨點（兩方並存）不設成立時間，由存續的錨點代表。
--   2. 其餘都是登錄申請。原本撞號的後來一方：宣稱的鍵原本只存在審核項目，這裡寫回它自己的錨點。
--   3. 未結的撞號與撞號超限審核項目關閉（resolution = converted）。
--   4. 兩個已成立的錨點有相同的鍵（並存併入之前的舊資料）時，這份 migration 失敗並印出數量，不自己挑一個。
--      處理方式：由營運者決定哪一個留下，把另一個併入，再重新套用。
--   5. 每一類轉換的筆數用 RAISE NOTICE 印出。這份檔可以重跑：已轉換的列不會再被選中。
--
-- 轉換不改任何存取：不新增、不移除 org.properties 的列，不動節點與送件。各組織讀得到的物件在轉換前後相同。
-- 上 demo 前要先查的資料見 Linear MIL-221 的留言（已成立又被刪除的錨點、已有分租單位的申請）。

-- 1. 前置檢查：不符合就停下來，什麼都還沒改 ------------------------------------------------
DO $$
DECLARE
  v_dup integer;
BEGIN
  SELECT count(*) INTO v_dup FROM (
    SELECT v.city_code, v.town_code, v.section_code, v.building_no, v.sub_no
      FROM registry.anchors a
      JOIN registry.verified_ownership_keys v ON v.anchor_id = a.id
     WHERE a.status IN ('pending_verification', 'keyed') AND a.established_at IS NULL
       AND EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = a.id AND u.holder_count > 0)
     GROUP BY v.city_code, v.town_code, v.section_code, v.building_no, v.sub_no
    HAVING count(*) > 1
  ) d;
  IF v_dup > 0 THEN
    RAISE EXCEPTION '有 % 個建號同時有多個應成立的錨點（兩方並存之前的舊資料）。必須先由營運者決定哪一個留下並把另一個併入，再套用 0089', v_dup;
  END IF;
END
$$;

-- 2. 轉換 -------------------------------------------------------------------------------------
-- 成立時間由守門觸發器擋（只有平台營運者的脈絡能設）。轉換由 migration 的擁有者做，暫停觸發器，結束前恢復。
ALTER TABLE registry.anchors DISABLE TRIGGER anchors_established_guard;

DO $$
DECLARE
  v_established integer;
  v_written_back integer;
  v_collision_keys integer;
  v_items_collision integer;
  v_items_limit integer;
  v_applications integer;
  v_orphans integer;
BEGIN
  -- 2.1 已成立。鍵取已驗證的鍵（撞號後來的成立的舊缺陷：鍵原本在先前的錨點，後來的錨點是空的，這裡寫給後來的錨點）
  SELECT count(*) INTO v_written_back
    FROM registry.anchors a
   WHERE a.status IN ('pending_verification', 'keyed') AND a.established_at IS NULL AND a.city_code IS NULL
     AND EXISTS (SELECT 1 FROM registry.verified_ownership_keys v WHERE v.anchor_id = a.id)
     AND EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = a.id AND u.holder_count > 0);
  WITH converted AS (
    UPDATE registry.anchors a
       SET established_at = v.verified_at, status = 'keyed',
           city_code = v.city_code, town_code = v.town_code, section_code = v.section_code,
           building_no = v.building_no, sub_no = v.sub_no, updated_at = now()
      FROM registry.verified_ownership_keys v
     WHERE v.anchor_id = a.id
       AND a.status IN ('pending_verification', 'keyed') AND a.established_at IS NULL
       AND EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = a.id AND u.holder_count > 0)
    RETURNING a.id
  )
  SELECT count(*) INTO v_established FROM converted;
  RAISE NOTICE '0089：已成立的物件 % 筆（其中 % 筆的鍵原本不在自己的錨點，已從已驗證的鍵寫回）', v_established, v_written_back;

  -- 2.2 登錄申請：撞號的後來一方，宣稱的鍵從未結的撞號項目寫回自己的錨點
  WITH written AS (
    UPDATE registry.anchors a
       SET city_code = r.payload #>> '{claimed_key,city_code}', town_code = r.payload #>> '{claimed_key,town_code}',
           section_code = r.payload #>> '{claimed_key,section_code}', building_no = r.payload #>> '{claimed_key,building_no}',
           sub_no = r.payload #>> '{claimed_key,sub_no}', status = 'keyed', updated_at = now()
      FROM registry.review_items r
     WHERE r.type = 'anchor_collision' AND r.status = 'open' AND r.subject_id = a.id
       AND a.city_code IS NULL AND a.established_at IS NULL AND a.status IN ('pending_verification', 'keyed')
    RETURNING a.id
  )
  SELECT count(*) INTO v_collision_keys FROM written;
  RAISE NOTICE '0089：撞號的後來一方，宣稱的鍵寫回自己的錨點 % 筆', v_collision_keys;

  -- 2.3 關閉未結的撞號與撞號超限項目
  WITH closed AS (
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolution = 'converted'
     WHERE r.type = 'anchor_collision' AND r.status = 'open'
    RETURNING r.id
  )
  SELECT count(*) INTO v_items_collision FROM closed;
  WITH closed AS (
    UPDATE registry.review_items r
       SET status = 'resolved', resolved_at = now(), resolution = 'converted'
     WHERE r.type = 'anchor_collision_limit' AND r.status = 'open'
    RETURNING r.id
  )
  SELECT count(*) INTO v_items_limit FROM closed;
  RAISE NOTICE '0089：關閉未結的撞號項目 % 筆、撞號超限項目 % 筆', v_items_collision, v_items_limit;

  -- 2.4 統計：還有物件列、沒有成立的錨點是登錄申請；有已驗證的鍵、卻沒有物件列指著的錨點沒有轉換（已成立又被刪除）
  SELECT count(*) INTO v_applications
    FROM registry.anchors a
   WHERE a.status IN ('pending_verification', 'keyed') AND a.established_at IS NULL
     AND EXISTS (SELECT 1 FROM registry.rental_units u WHERE u.anchor_id = a.id AND u.holder_count > 0);
  SELECT count(*) INTO v_orphans
    FROM registry.verified_ownership_keys v
    JOIN registry.anchors a ON a.id = v.anchor_id
   WHERE a.status IN ('pending_verification', 'keyed') AND a.established_at IS NULL;
  RAISE NOTICE '0089：登錄申請 % 筆。已驗證的鍵所屬的錨點沒有物件列指著（已成立又被刪除，沒有轉換）% 筆', v_applications, v_orphans;
END
$$;

ALTER TABLE registry.anchors ENABLE TRIGGER anchors_established_guard;
