// 刊登的地址處理（#760）。前台只顯示到路段，門牌、樓層不公開。
// 縣市與鄉鎮市區給搜尋用。「台」一律換成「臺」，搜尋時同樣換，兩種寫法都找得到。

export interface ListingArea {
  city: string;
  district: string;
  publicAddress: string;
}

const AREA = /^(.{1,3}?[市縣])(.{1,4}?[區鄉鎮市])/;
const ROAD = /^(.*?(?:大道|路|街)(?:[一二三四五六七八九十0-9０-９]+段)?)/;

export function normalizeAreaName(value: string): string {
  return value.trim().replace(/台/g, '臺');
}

/** 從物件地址取縣市、鄉鎮市區與到路段的地址。取不到縣市或鄉鎮市區時回 null。 */
export function listingAreaOf(address: string): ListingArea | null {
  const compact = normalizeAreaName(address).replace(/\s+/g, '');
  const area = AREA.exec(compact);
  if (!area) return null;
  const [, city, district] = area;
  const road = ROAD.exec(compact.slice(city.length + district.length));
  return { city, district, publicAddress: `${city}${district}${road ? road[1] : ''}` };
}
