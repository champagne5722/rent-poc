// 住宅租賃契約書附件三「承租人負責修繕項目及範圍確認書」的型別（#1338）。純型別，types.ts 可以安全引用。
// 規則與產出文字在 repair-annex.ts。

/** 明細表的四個租賃住宅範圍，順序照公告。 */
export const TENANT_REPAIR_ZONES = ['outdoor', 'living', 'kitchen_bath', 'other'] as const;
export type TenantRepairZone = (typeof TENANT_REPAIR_ZONES)[number];

/** 附註 3 修繕聯絡方式的三個選項：同契約的出租人基本資料、租賃住宅代管業、其他聯絡方式。 */
export const TENANT_REPAIR_CONTACTS = ['lessor_basic', 'rental_manager', 'other'] as const;
export type TenantRepairContact = (typeof TENANT_REPAIR_CONTACTS)[number];

/** 直接加在明細表的一列（不是設備表裡的設備，例如門鎖、燈泡）。 */
export interface TenantRepairRow {
  zone: TenantRepairZone;
  /** 設備或設施項目。 */
  item: string;
  quantity: string;
  note: string;
}

/** 選「租賃住宅代管業」時要填的四格。 */
export interface TenantRepairManager {
  name: string;
  address: string;
  phone: string;
  email: string;
}

/**
 * 附件三的內容，收在 `LeaseContractFields.tenantRepairAnnex`，隨草稿保存，送簽後不再改動。範本 v7 起才印。
 * 列在明細表的項目由承租人負責修繕，沒有列的由出租人負責修繕（公告第十一點第三項、附註 2）。
 * 明細表的列有兩個來源：契約設備表（`equipmentAnnex`）裡修繕責任是承租人的列，自動列入，這裡只存它屬於哪個範圍（`equipmentZones`，以動產編號為鍵）；
 * 以及直接加的項目（`rows`）。
 */
export interface TenantRepairAnnex {
  version: number;
  /** 明細表的填表日期（YYYY-MM-DD）。 */
  filledOn: string;
  rows: TenantRepairRow[];
  equipmentZones: Record<string, TenantRepairZone>;
  contact: TenantRepairContact | null;
  manager: TenantRepairManager;
  /** 選「其他聯絡方式」時填的內容。 */
  contactOther: string;
}
