import { CASES } from './cases';
import { CONTRACTS } from './contracts';
import { shiftDeep } from './dates';
import { DEPOSIT_LEDGER, RECEIVABLES } from './ledger';
import { INQUIRIES, LISTINGS } from './listings';
import { MOVABLE_CATEGORIES, MOVABLE_KINDS, MOVABLES } from './movables';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { PARTIES, TENANTS } from './parties';
import { PROPERTIES, REVIEW_ITEMS } from './properties';
import { REPAIRS } from './repairs';
import { REQUESTS } from './requests';

// 示範資料（E 線，規格第 1 到 3 節與 3.4）的資料檔。只有資料與純函式，不連資料庫。
// 把資料寫進資料庫的程式在新資料結構（#855）合併後再做，照 build-order.ts 的順序。

export const MOCK_DATA = {
  organizations: ORGANIZATIONS,
  accounts: ACCOUNTS,
  parties: PARTIES,
  tenants: TENANTS,
  properties: PROPERTIES,
  reviewItems: REVIEW_ITEMS,
  movableCategories: MOVABLE_CATEGORIES,
  movableKinds: MOVABLE_KINDS,
  movables: MOVABLES,
  requests: REQUESTS,
  cases: CASES,
  contracts: CONTRACTS,
  listings: LISTINGS,
  inquiries: INQUIRIES,
  repairs: REPAIRS,
  receivables: RECEIVABLES,
  depositLedger: DEPOSIT_LEDGER,
} as const;

export type MockData = typeof MOCK_DATA;

/** 全部日期平移 offsetDays 天（規格第 0 節第 3 點）。 */
export function shiftMockData(data: MockData, offsetDays: number): MockData {
  return shiftDeep(data, offsetDays);
}

export * from './codes';
export * from './dates';
export * from './build-order';
export * from './views';
export { contractNameOf, CONTRACT_NAMES } from './cases';
