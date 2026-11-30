import { listCities, normalizeAnchorKey, sectionLabel, type AnchorKeyInput } from '@/lib/registry/section-code';
import { SECTION_CODE_SEED } from '@/lib/registry/section-code/seed-data';

// 確認頁顯示的建號文字（MIL-258）。純函式，沒有 I/O。
// 代填資料存的是業者送來的原始鍵（縣市、鄉鎮市區、段可以是名稱或代碼），這裡正規化後組成「縣市 鄉鎮市區 段小段 建號 00000-000」。
// 正規化失敗（存放的值不信任）回 null，呼叫端顯示固定的空白文字，確認時 registerProperty 會再驗證一次。

/** 代填資料的建號鍵轉成給屋主讀的文字。 */
export function buildingTextOf(rawKey: unknown): string | null {
  if (typeof rawKey !== 'object' || rawKey === null || Array.isArray(rawKey)) return null;
  const record = rawKey as Record<string, unknown>;
  const input: AnchorKeyInput = {
    city: typeof record.city === 'string' ? record.city : '',
    town: typeof record.town === 'string' ? record.town : '',
    section: typeof record.section === 'string' ? record.section : '',
    buildingNo: typeof record.buildingNo === 'string' ? record.buildingNo : '',
    subNo: typeof record.subNo === 'string' ? record.subNo : '',
  };
  const result = normalizeAnchorKey(SECTION_CODE_SEED, input);
  if (!result.ok) return null;
  const city = listCities(SECTION_CODE_SEED).find((c) => c.code === result.key.cityCode);
  const town = SECTION_CODE_SEED.towns.find((t) => t.cityCode === result.key.cityCode && t.code === result.key.townCode);
  if (!city || !town) return null;
  return `${city.name} ${town.name} ${sectionLabel(result.section)} 建號 ${result.key.buildingNo}-${result.key.subNo}`;
}
