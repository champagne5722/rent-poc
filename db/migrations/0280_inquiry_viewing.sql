-- #869：刊登者記下和承租人談好的看屋時間與會合地點（ADR-0101 決議 9、ADR-0108 決議 8 的 2026-12-18 修訂）。
-- 平台不提議時段、不帶看、不代約。viewing_note 是承租人送出詢問時寫的文字，和這裡的兩欄不同。

ALTER TABLE org.listing_inquiries
  ADD COLUMN viewing_at timestamptz,
  ADD COLUMN viewing_place text,
  ADD CONSTRAINT listing_inquiries_viewing CHECK (
    (viewing_at IS NULL AND viewing_place IS NULL)
    OR (viewing_at IS NOT NULL AND viewing_place IS NOT NULL AND btrim(viewing_place) <> '' AND char_length(viewing_place) <= 200)
  );

-- 刪除聯絡資料時，看屋時間與地點也必須一起刪除。
ALTER TABLE org.listing_inquiries DROP CONSTRAINT listing_inquiries_contact;
ALTER TABLE org.listing_inquiries ADD CONSTRAINT listing_inquiries_contact CHECK (
  (contact_purged_at IS NULL AND name IS NOT NULL AND phone IS NOT NULL AND email IS NOT NULL)
  OR (contact_purged_at IS NOT NULL AND name IS NULL AND phone IS NULL AND email IS NULL AND message IS NULL AND viewing_note IS NULL
      AND viewing_at IS NULL AND viewing_place IS NULL)
);
