// 房屋委託租賃契約書的欄位型別（#862）。純型別。
// 甲方是委託人（屋主），乙方是受託人（經紀業者），和委託管理合約相同。還沒填的選項是 null，還沒填的文字是空字串。

import type { EquipmentItem, TemplateBinding } from '../types';

export interface LettingPartyContact {
  phone: string;
  mailingAddress: string;
  /** 範本的「地址」。個人是戶籍地址，公司是營業地址。 */
  registeredAddress: string;
}

/** 第一條第一款「房屋標示」。 */
export interface LettingPropertyMark {
  owners: string;
  /** 完整地址。範本拆成縣市到樓九欄，平台存一個地址。 */
  address: string;
  /** 建築物完成日期（YYYY-MM-DD）。 */
  completedOn: string;
  /** 面積（平方公尺）。 */
  mainArea: number | null;
  annexArea: number | null;
  sharedArea: number | null;
  buildingNo: string;
  rightsScope: string;
  sharedBuildingNo: string;
  sharedRightsScope: string;
  /** 有無設定他項權利、權利種類。 */
  encumbrance: string;
  /** 有無租賃或占用之情形。 */
  occupancy: string;
  note: string;
}

/** 第一條第二款的車位。 */
export interface LettingParking {
  /** 地上、地面、地下。 */
  position: 'above' | 'surface' | 'under' | null;
  access: 'ramp' | 'lift' | null;
  accessLevel: string;
  kind: 'flat' | 'mechanical' | null;
  level: string;
  number: string;
}

/** 幾年或幾個月。 */
export interface LettingPeriod {
  unit: 'year' | 'month';
  count: number;
}

export interface LettingMandateFields extends TemplateBinding {
  mandatorName: string;
  mandatorEmail: string;
  mandatorContact: LettingPartyContact;
  mandataryName: string;
  mandataryEmail: string;
  /** `signatoryName` 是代表受託人簽署的人（#1287）：平台依所選的簽署人帶入（他帳號的顯示名稱，平台沒有核對過），使用者不能改。 */
  mandatary: LettingPartyContact & { representative: string; taxId: string; signatoryName?: string };
  /** 經紀人。經紀業條例第 22 條第 1 項第 1 款要求簽章。 */
  broker: LettingPartyContact & { name: string; certificateNo: string };

  property: LettingPropertyMark;
  /** 沒有車位是 null。 */
  parking: LettingParking | null;
  use: {
    wholeHouse: boolean;
    floor: string;
    rooms: string;
    roomNo: string;
    parking: 'whole' | 'part_time' | null;
    parkingTime: string;
    other: string;
  };
  condition: {
    kind: 'owner_occupied' | 'vacant' | 'tenanted' | 'other' | null;
    tenantName: string;
    tenancyEnd: string;
    note: string;
  };
  equipment: readonly EquipmentItem[];

  termStart: string;
  termEnd: string;

  /** 每個月租金（元）。 */
  rent: number | null;
  collectEvery: LettingPeriod | null;
  paymentMethod: 'cash' | 'bill' | 'other' | null;
  paymentNote: string;
  /** 擔保金（元）。不收是 null。 */
  deposit: number | null;
  /** 押租金。不收是 null。 */
  keyMoney: { amount: number | null; extraRent: boolean | null } | null;
  purpose: string;
  subletting: 'allowed' | 'not_allowed' | null;
  leaseTerm: LettingPeriod | null;
  /** 第四條第六款，自由填寫。 */
  otherTerms: string;

  /** 委託人給付的服務報酬，實際成交租金的幾個月。 */
  feeMonths: number | null;
  feeOnSigningPercent: number | null;
  feeOnDeliveryPercent: number | null;

  /** 專任委託：委託人在委託期間內不得自行出租或另行委託。不勾選是一般委託。 */
  exclusive: boolean;
  /** 委託人本身是承租人，把房屋轉租時選全部或一部。屋主自己的房屋選 none。 */
  mandatorSubleasing: 'none' | 'whole' | 'part' | null;
  /** 權狀影本、使用執照影本、鑰匙以外另外交付的東西。 */
  handoverItems: string;
  depositCollection: 'agreed' | 'not_agreed' | null;
  forfeitedDepositPercent: number | null;
  advertising: 'agreed' | 'not_agreed' | null;
  dispute: 'court' | 'arbitration' | null;
}
