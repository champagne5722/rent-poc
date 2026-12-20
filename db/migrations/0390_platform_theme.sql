-- 後台的品牌色（#1132，重做 PR 1094 第四輪）。全平台一筆設定：平台營運者在「設定 › 設計系統」調整，後台的根版型把它套成 CSS 變數。
-- 預設值的正本是 src/components/reui/theme-linear.css 的 --brand。這張表沒有列，代表用預設值。
--
-- control.platform_theme
-- 不屬於任何組織，所以放在 control，不掛 RLS。至多一列（主鍵固定是 true）。
-- brand 只收小寫的 #rrggbb：值會被寫進頁面的 <style>，格式由資料庫的 CHECK 再擋一次，程式漏了驗證也進不來。
-- 對比的門檻（白字在品牌色上、品牌色在三層底色上）由程式檢查：底色的正本在主題檔，資料庫讀不到。
-- updated_by 是營運者的帳號 ID。帳號不刪除，所以外鍵不設 ON DELETE。
CREATE TABLE control.platform_theme (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  brand      text NOT NULL CHECK (brand ~ '^#[0-9a-f]{6}$'),
  updated_by text NOT NULL REFERENCES control.users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON control.platform_theme FROM PUBLIC;

REVOKE ALL ON control.platform_theme FROM app_rw;

-- 只給讀取：每個後台頁面的根版型都要讀，當下可能還沒有登入（control 脈絡）。內容只有一個色碼，不是個資。
-- 不給 INSERT、UPDATE、DELETE：寫入只經下面的函式，它檢查平台營運者身分並寫稽核事件。
GRANT SELECT ON control.platform_theme TO app_rw;

-- control.set_platform_brand
-- 誰能呼叫：app_rw，必須在平台營運者的脈絡內（app.operator_id 是平台組織的成員、app.org_id 是平台組織）。
--   其他脈絡 42501（registry.assert_operator）。
-- 參數：品牌色，小寫的 #rrggbb。空值代表還原成預設（刪掉那一列）。格式不符 22023。
-- 稽核：同一個交易寫一筆 platform_theme.update 到平台組織的鏈，行為者是營運者（audit.append 從脈絡取）。
--   payload 只放變更前後的色碼（空值代表預設）。值沒有變時不寫稽核，也不動資料。
-- 回什麼：changed 是這次有沒有變更，brand 是寫入後的值（空值代表預設）。
CREATE FUNCTION control.set_platform_brand(p_brand text)
RETURNS TABLE (changed boolean, brand text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, control, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_op     text := registry.assert_operator();
  v_before text;
BEGIN
  IF p_brand IS NOT NULL AND p_brand !~ '^#[0-9a-f]{6}$' THEN
    RAISE EXCEPTION '品牌色必須是小寫的 #rrggbb' USING ERRCODE = '22023';
  END IF;

  -- 兩位營運者同時存檔時，稽核事件的「變更前」才會是真的前一個值。表還沒有列時 FOR UPDATE 鎖不到東西，
  -- 所以先拿一把交易層級的 advisory lock，把同一時間的寫入排成一個接一個
  PERFORM pg_advisory_xact_lock(hashtextextended('control.platform_theme', 0));
  SELECT t.brand INTO v_before FROM control.platform_theme t WHERE t.id;

  IF v_before IS NOT DISTINCT FROM p_brand THEN
    RETURN QUERY SELECT false, p_brand;
    RETURN;
  END IF;

  IF p_brand IS NULL THEN
    DELETE FROM control.platform_theme t WHERE t.id;
  ELSE
    INSERT INTO control.platform_theme (id, brand, updated_by, updated_at)
    VALUES (true, p_brand, v_op, now())
    ON CONFLICT (id) DO UPDATE SET brand = EXCLUDED.brand, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  END IF;

  PERFORM audit.append('platform_theme.update', 'platform_theme', NULL, jsonb_build_object('before', v_before, 'after', p_brand));

  RETURN QUERY SELECT true, p_brand;
END
$$;
REVOKE ALL ON FUNCTION control.set_platform_brand(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.set_platform_brand(text) TO app_rw;
