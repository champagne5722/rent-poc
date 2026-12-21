import type { AccountEmail, InquiryCode, ListingCode, OrgCode, UnitCode } from './codes';
import type { SpecDate } from './dates';

// 刊登與詢問（規格 3.4）。刊登建在租賃單位上（ADR-0101）。
// 位置只存縣市、行政區與大概座標；前台顯示的偏移照 ADR-0109 由應用程式處理，這裡不存精確位置。

export type ListingStatus = 'public' | 'delisted';
export type DelistReason = 'lease_signing' | 'mandate_expired';

export interface ListingRec {
  code: ListingCode;
  /** 前台與後台顯示的標題（1 到 60 字）。內容只寫這份資料裡有的事實：地點、樓層、格局、坪數與設備。 */
  title: string;
  unit: UnitCode;
  lister: OrgCode;
  /** 經紀業者的刊登必須指定自家的經紀人（ADR-0106 決議 10）。 */
  designatedBroker?: AccountEmail;
  brokerConfirmedOn?: SpecDate;
  status: ListingStatus;
  publishedOn: SpecDate;
  /** 租賃案件進入簽署的那一天。仲介成交的租約先送簽不動產說明書，所以是說明書送簽日（#1206）。 */
  delistedOn?: SpecDate;
  delistReason?: DelistReason;
  /** 下架的刊登不再有條件欄。 */
  terms: { rent: number; deposit: number; managementFee: number; availableFrom: SpecDate | 'immediate' } | null;
  photoCount: number;
  /** 前台地圖的大概座標（行政區中心附近）。 */
  approxLocation: { lat: number; lng: number } | null;
  note: string;
}

export const LISTINGS = [
  { code: 'LS-01', title: '信義區松仁路 7 樓套房，室內 10 坪', unit: 'RE-02/0000', lister: 'OW-LIN', status: 'public', publishedOn: '2026-11-05', terms: { rent: 18000, deposit: 36000, managementFee: 800, availableFrom: '2027-01-01' }, photoCount: 4, approxLocation: { lat: 25.0330, lng: 121.5654 }, note: '示範資料' },
  { code: 'LS-02', title: '中山區民生東路三段分租雅房，附冷氣', unit: 'RE-03/0004', lister: 'D', designatedBroker: 'd.broker@example.com', brokerConfirmedOn: '2026-12-01', status: 'public', publishedOn: '2026-12-01', terms: { rent: 9000, deposit: 18000, managementFee: 0, availableFrom: '2026-12-20' }, photoCount: 3, approxLocation: { lat: 25.0636, lng: 121.5332 }, note: '示範資料' },
  { code: 'LS-03', title: '南港區忠孝東路七段 9 樓套房，室內 11 坪', unit: 'RE-08/0000', lister: 'OW-WANG', status: 'public', publishedOn: '2026-12-10', terms: { rent: 16000, deposit: 32000, managementFee: 1000, availableFrom: '2027-01-15' }, photoCount: 5, approxLocation: { lat: 25.0549, lng: 121.6075 }, note: '示範資料' },
  { code: 'LS-04', title: '板橋區文化路一段分租套房，附密碼門鎖', unit: 'RE-10/0004', lister: 'B', status: 'public', publishedOn: '2026-12-02', terms: { rent: 8500, deposit: 17000, managementFee: 500, availableFrom: 'immediate' }, photoCount: 4, approxLocation: { lat: 25.0143, lng: 121.4637 }, note: '示範資料' },
  { code: 'LS-05', title: '板橋區文化路一段分租套房，附單人加大床', unit: 'RE-10/0005', lister: 'B', status: 'public', publishedOn: '2026-12-02', terms: { rent: 9000, deposit: 18000, managementFee: 500, availableFrom: 'immediate' }, photoCount: 4, approxLocation: { lat: 25.0143, lng: 121.4637 }, note: '示範資料' },
  { code: 'LS-06', title: '文山區木柵路一段 3 樓套房，室內 9 坪', unit: 'RE-06/0000', lister: 'C', designatedBroker: 'c.broker@example.com', brokerConfirmedOn: '2026-08-20', status: 'delisted', publishedOn: '2026-08-20', delistedOn: '2026-09-18', delistReason: 'lease_signing', terms: null, photoCount: 3, approxLocation: null, note: '示範資料' },
  { code: 'LS-07', title: '新店區中正路 5 樓整戶，室內 28 坪', unit: 'RE-05/0000', lister: 'C', designatedBroker: 'c.broker@example.com', brokerConfirmedOn: '2026-09-05', status: 'delisted', publishedOn: '2026-09-05', delistedOn: '2026-10-20', delistReason: 'lease_signing', terms: null, photoCount: 3, approxLocation: null, note: '示範資料' },
  { code: 'LS-08', title: '內湖區成功路四段 6 樓兩房，室內 26 坪', unit: 'RE-07/0000', lister: 'C', designatedBroker: 'c.broker@example.com', brokerConfirmedOn: '2025-12-05', status: 'delisted', publishedOn: '2025-12-05', delistedOn: '2026-02-28', delistReason: 'mandate_expired', terms: null, photoCount: 3, approxLocation: null, note: '示範資料' },
] as const satisfies readonly ListingRec[];

export type InquiryStatus = 'new' | 'contacted' | 'drafted' | 'closed';

export interface InquiryRec {
  code: InquiryCode;
  listing: ListingCode;
  name: string;
  phone: string;
  /** 畫面會顯示。用像真人的假 email，不帶規格代號；成交的承租人用承租人定義的那一個。
   *  同一則刊登 24 小時內相同的 email 會併成一則（org.submit_listing_inquiry），所以示範「重複」的 IQ-04、IQ-05 是同一支手機、不同 email。 */
  email: string;
  status: InquiryStatus;
  receivedOn: SpecDate;
  message: string;
  /** 雙方談好的看屋時間（台北時間）與會合地點（#869）。日期和其他日期一樣平移。 */
  viewing?: { on: SpecDate; time: `${number}:${number}`; place: string };
}

export const INQUIRIES = [
  { code: 'IQ-01', listing: 'LS-01', name: '吳雅婷', phone: '0900-000-031', email: 'yating.wu@example.com', status: 'new', receivedOn: '2026-12-15', message: '想預約週末看屋' },
  { code: 'IQ-02', listing: 'LS-01', name: '林志明', phone: '0900-000-032', email: 'zhiming.lin@example.com', status: 'contacted', receivedOn: '2026-11-20', message: '請問可以養貓嗎', viewing: { on: '2026-12-20', time: '14:00', place: '示範大樓一樓大廳' } },
  { code: 'IQ-03', listing: 'LS-01', name: '蔡宜庭', phone: '0900-000-009', email: 't.cai@example.com', status: 'drafted', receivedOn: '2026-11-25', message: '看屋後決定承租，請擬約' },
  { code: 'IQ-04', listing: 'LS-02', name: '趙文傑', phone: '0900-000-033', email: 'wenjie.zhao@example.com', status: 'new', receivedOn: '2026-12-14', message: '想預約看屋' },
  { code: 'IQ-05', listing: 'LS-02', name: '趙文傑', phone: '0900-000-033', email: 'zhao.wenjie@example.com', status: 'new', receivedOn: '2026-12-14', message: '想預約看屋（同一支手機重送）' },
  { code: 'IQ-06', listing: 'LS-03', name: '孫怡君', phone: '0900-000-034', email: 'yijun.sun@example.com', status: 'new', receivedOn: '2026-12-16', message: '請問可否提早一週入住' },
  { code: 'IQ-07', listing: 'LS-04', name: '何佳蓉', phone: '0900-000-035', email: 'jiarong.he@example.com', status: 'new', receivedOn: '2026-12-16', message: '想看屋，下班後方便' },
  { code: 'IQ-08', listing: 'LS-06', name: '楊淑芬', phone: '0900-000-007', email: 't.yang@example.com', status: 'closed', receivedOn: '2026-08-25', message: '看屋後成交' },
  { code: 'IQ-09', listing: 'LS-06', name: '蕭育誠', phone: '0900-000-036', email: 'yucheng.xiao@example.com', status: 'closed', receivedOn: '2026-08-28', message: '想了解租期' },
  { code: 'IQ-10', listing: 'LS-06', name: '羅家瑜', phone: '0900-000-037', email: 'jiayu.luo@example.com', status: 'closed', receivedOn: '2026-09-02', message: '想預約看屋' },
  { code: 'IQ-11', listing: 'LS-07', name: '何俊宏', phone: '0900-000-006', email: 't.he@example.com', status: 'closed', receivedOn: '2026-09-10', message: '看屋後成交' },
] as const satisfies readonly InquiryRec[];
