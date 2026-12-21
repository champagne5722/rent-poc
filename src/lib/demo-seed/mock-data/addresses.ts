import type { PropertyCode } from './codes';
import { PROPERTIES } from './properties';

// 種子寫入資料庫的文字用：示範資料的物件代號換成地址。

const PROPERTY_LIST: readonly (typeof PROPERTIES)[number][] = PROPERTIES;

/** 物件的地址：縣市、行政區加路段門牌。 */
export function addressOfProperty(code: PropertyCode): string {
  const p = PROPERTY_LIST.find((x) => x.code === code)!;
  return `${p.city}${p.district}${p.address}`;
}

/** 位置說明裡寫的物件代號換成地址（畫面不出現內部代號）。種子寫進資料庫時用它。 */
export const withAddresses = (note: string) => note.replace(/RE-\d{2}/g, (code) => addressOfProperty(code as PropertyCode));
