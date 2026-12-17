// 前台的資料寫法（front-site-ui 的「台灣租屋資料的寫法」）。只做格式，不碰資料庫。
import type { PublishedListing } from '@/lib/listings/public';

const money = (n: number) => `NT$ ${n.toLocaleString('en-US')}`;

export function formatRent(rent: number): string {
  return `${money(rent)} / 月`;
}

/** 地圖標籤的租金不加「/ 月」，因為標籤空間小（#818 定案補充第 9 點）。其他地方一律用 formatRent。 */
export function formatPinRent(rent: number): string {
  return money(rent);
}

/** 押金寫月數與金額。月數由押金除以租金算出，除不盡時只寫金額。 */
export function formatDeposit(deposit: number, rent: number): string {
  if (deposit === 0) return '無押金';
  if (rent > 0 && deposit % rent === 0) return `${deposit / rent} 個月（${money(deposit)}）`;
  return money(deposit);
}

export function formatManagementFee(fee: number): string {
  return fee === 0 ? '無管理費' : `管理費 ${money(fee)} / 月`;
}

/** 沒有日期或已過寫「即可入住」，其他寫「12 月 20 日起」。today 是 YYYY-MM-DD（台北日期）。 */
export function formatAvailableFrom(availableFrom: string | null, today: string): string {
  if (!availableFrom || availableFrom <= today) return '即可入住';
  const [, month, day] = availableFrom.split('-').map(Number);
  return `${month} 月 ${day} 日起`;
}

export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(now);
}

export const formatSize = (size: number) => `${size} 坪`;
export const formatBuildingAge = (age: number) => `屋齡 ${age} 年`;

/** 公開地址去掉縣市，卡片與租屋頁用「行政區加路段」。 */
export function areaAndRoad(listing: Pick<PublishedListing, 'city' | 'public_address'>): string {
  return listing.public_address.startsWith(listing.city) ? listing.public_address.slice(listing.city.length) : listing.public_address;
}

/** 卡片第三行：類型、坪數、行政區與路段。沒有坪數就不寫。 */
export function metaLine(listing: PublishedListing): string {
  return [listing.property_type, listing.size === null ? null : formatSize(listing.size), areaAndRoad(listing)].filter(Boolean).join('・');
}
