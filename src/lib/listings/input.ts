// 刊登的輸入檢查（#760，ADR-0101 決議 6、8）。資料庫另有 CHECK，這裡先擋並給看得懂的訊息。

/** 刊登者在地圖上標的位置（#820）。只屬於刊登者的組織，前台只看得到大概位置。 */
export interface MarkedLocation {
  lat: number;
  lng: number;
}

export interface ListingInput {
  title: string;
  description: string;
  rent: number;
  deposit: number;
  management_fee: number;
  available_from: string | null;
  building_age: number | null;
  legal_use: string | null;
  /** 沒有這個欄位代表不改位置，null 代表清掉位置。 */
  location?: MarkedLocation | null;
}

/** 位置的範圍：臺灣、澎湖、金門與馬祖。資料庫有相同的 CHECK（0276）。 */
export const LOCATION_BOUNDS = { minLat: 21.8, maxLat: 26.5, minLng: 118.1, maxLng: 122.2 } as const;

/** 讀 marked_lat 與 marked_lng。兩個都沒帶時回 undefined，兩個都是 null 時回 null，不合格時回錯誤訊息。 */
function parseLocation(lat: unknown, lng: unknown): MarkedLocation | null | undefined | string {
  if (lat === undefined && lng === undefined) return undefined;
  if (lat === null && lng === null) return null;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return '位置必須同時有緯度與經度';
  const b = LOCATION_BOUNDS;
  if (lat < b.minLat || lat > b.maxLat || lng < b.minLng || lng > b.maxLng) return '位置必須在臺灣與離島內';
  return { lat, lng };
}

export type ListingInputResult = { ok: true; value: ListingInput } | { ok: false; error: string };

/** 送出時比對的禁用字串（ADR-0101 決議 8）。歧視字句的清單在法務清單 #209。 */
export const BANNED_PHRASES = ['廣告僅供參考', '不可設籍', '不可申報', '不可申請租金補貼'] as const;

export function bannedPhrasesIn(...texts: string[]): string[] {
  const joined = texts.join('\n').replace(/\s+/g, '');
  return BANNED_PHRASES.filter((p) => joined.includes(p));
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function int(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

export function parseListingInput(body: unknown): ListingInputResult {
  if (typeof body !== 'object' || body === null) return { ok: false, error: '刊登的內容格式不對' };
  const b = body as Record<string, unknown>;
  const title = typeof b.title === 'string' ? b.title.trim() : '';
  if (!title || title.length > 60) return { ok: false, error: '標題必填，60 字以內' };
  const description = typeof b.description === 'string' ? b.description.trim() : '';
  if (description.length > 2000) return { ok: false, error: '說明 2000 字以內' };
  const rent = int(b.rent);
  if (rent === null || rent < 1 || rent > 10_000_000) return { ok: false, error: '租金必須是正整數' };
  const deposit = int(b.deposit);
  if (deposit === null || deposit < 0) return { ok: false, error: '押金必須是 0 以上的整數' };
  if (deposit > rent * 2) return { ok: false, error: '押金不得超過兩個月租金' };
  const fee = b.management_fee === undefined || b.management_fee === null ? 0 : int(b.management_fee);
  if (fee === null || fee < 0) return { ok: false, error: '管理費必須是 0 以上的整數' };
  const availableFrom = b.available_from === undefined || b.available_from === null || b.available_from === '' ? null : b.available_from;
  if (availableFrom !== null && (typeof availableFrom !== 'string' || !DATE.test(availableFrom))) return { ok: false, error: '可入住日的格式不對' };
  const age = b.building_age === undefined || b.building_age === null ? null : int(b.building_age);
  if (b.building_age !== undefined && b.building_age !== null && (age === null || age < 0 || age > 200)) return { ok: false, error: '屋齡必須是 0 到 200 的整數' };
  const legalUse = typeof b.legal_use === 'string' && b.legal_use.trim() ? b.legal_use.trim() : null;
  if (legalUse && legalUse.length > 40) return { ok: false, error: '法定用途 40 字以內' };
  const location = parseLocation(b.marked_lat, b.marked_lng);
  if (typeof location === 'string') return { ok: false, error: location };
  const banned = bannedPhrasesIn(title, description);
  if (banned.length > 0) return { ok: false, error: `刊登不得含「${banned.join('」「')}」（租賃住宅市場發展及管理條例第 13 條）` };
  return {
    ok: true,
    value: { title, description, rent, deposit, management_fee: fee, available_from: availableFrom as string | null, building_age: age, legal_use: legalUse, ...(location === undefined ? {} : { location }) },
  };
}
