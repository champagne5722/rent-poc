-- #763 後續：物件修改後，刊登的公開欄位跟著物件更新（條例第 13 條第 1 項，廣告內容必須與事實相符）。
-- 物件地址讀不到縣市與鄉鎮市區時，刊登中的刊登自動下架，下架原因是 property_changed。
-- 同步由應用程式在修改物件的同一個交易做（src/lib/listings/repository.ts 的 syncListingsWithProperty）。
ALTER TABLE org.listings DROP CONSTRAINT listings_unlisted_reason_check;
ALTER TABLE org.listings ADD CONSTRAINT listings_unlisted_reason_check
  CHECK (unlisted_reason IN ('manual', 'case_signing', 'property_changed'));
