import type { MovableCode, OrgCode, PartyCode, UnitCode } from './codes';
import type { SpecDate } from './dates';
import type { HolderShare } from './properties';

// 動產（規格 2.2）。類別與種類照 #461：平台預設六個類別、十個預設種類。
// 規格沒有逐一列出十個預設種類，這裡取動產清單用到的十種：
// 家電（冷氣、洗衣機、冰箱、熱水器、除濕機）、家具（書桌、沙發、床）、服務（網路、第四台）。

export type CategoryName = '家電' | '家具' | '車輛' | '藝術品與收藏' | '其他' | '服務' | '珠寶' | '古董' | '智慧設備';
export type KindName =
  | '冷氣' | '洗衣機' | '冰箱' | '熱水器' | '除濕機' | '書桌' | '沙發' | '床' | '網路' | '第四台'
  | '項鍊' | '自用小客車' | '字畫' | '錄放影機' | '電子門鎖';

export interface CatalogCategory {
  name: CategoryName;
  scope: 'platform' | OrgCode;
  /** 實體類別才有數量欄。 */
  physical: boolean;
  enabled: boolean;
}
export interface CatalogKind {
  name: KindName;
  category: CategoryName;
  scope: 'platform' | OrgCode;
  enabled: boolean;
}

export const MOVABLE_CATEGORIES = [
  { name: '家電', scope: 'platform', physical: true, enabled: true },
  { name: '家具', scope: 'platform', physical: true, enabled: true },
  { name: '車輛', scope: 'platform', physical: true, enabled: true },
  { name: '藝術品與收藏', scope: 'platform', physical: true, enabled: true },
  { name: '其他', scope: 'platform', physical: true, enabled: true },
  { name: '服務', scope: 'platform', physical: false, enabled: true },
  { name: '珠寶', scope: 'OW-LIN', physical: true, enabled: true },
  { name: '古董', scope: 'OW-CHEN', physical: true, enabled: false },
  { name: '智慧設備', scope: 'B', physical: true, enabled: true },
] as const satisfies readonly CatalogCategory[];

export const MOVABLE_KINDS = [
  { name: '冷氣', category: '家電', scope: 'platform', enabled: true },
  { name: '洗衣機', category: '家電', scope: 'platform', enabled: true },
  { name: '冰箱', category: '家電', scope: 'platform', enabled: true },
  { name: '熱水器', category: '家電', scope: 'platform', enabled: true },
  { name: '除濕機', category: '家電', scope: 'platform', enabled: true },
  { name: '書桌', category: '家具', scope: 'platform', enabled: true },
  { name: '沙發', category: '家具', scope: 'platform', enabled: true },
  { name: '床', category: '家具', scope: 'platform', enabled: true },
  { name: '網路', category: '服務', scope: 'platform', enabled: true },
  { name: '第四台', category: '服務', scope: 'platform', enabled: true },
  { name: '項鍊', category: '珠寶', scope: 'OW-LIN', enabled: true },
  { name: '自用小客車', category: '車輛', scope: 'OW-LIN', enabled: true },
  { name: '字畫', category: '藝術品與收藏', scope: 'OW-CHEN', enabled: true },
  { name: '錄放影機', category: '家電', scope: 'OW-CHEN', enabled: false },
  { name: '電子門鎖', category: '智慧設備', scope: 'B', enabled: true },
] as const satisfies readonly CatalogKind[];

export type MovableHolding =
  | { form: 'sole'; holder: PartyCode | OrgCode }
  | { form: 'tenants_in_common'; holders: readonly HolderShare[]; presumed: boolean }
  /** 外部所有權人：組織來源，第三人資料的聲明已記。 */
  | { form: 'external'; ownerName: string; thirdPartyDeclared: true }
  /** 沒有有效持有關係，歸屬待確認。 */
  | { form: 'unknown' };

export type RetireReason = 'replaced' | 'given_away' | 'scrapped' | 'entry_error';

export interface MovableRec {
  code: MovableCode;
  org: OrgCode;
  category: CategoryName;
  kind: KindName;
  name: string;
  /** 服務類沒有數量。 */
  quantity: number | null;
  unit: UnitCode | null;
  locationNote?: string;
  holding: MovableHolding;
  holdingSource: 'default' | 'user' | 'split_copy' | 'none';
  status: 'in_use' | 'retired';
  retired?: { on: SpecDate; reason: RetireReason };
  /** 拆分：原本數量與拆分來源。 */
  originalQuantity?: number;
  splitFrom?: MovableCode;
  replacedBy?: MovableCode;
  duplicateOf?: MovableCode;
  scenario: string;
  note: string;
}

// 陳家的預設持有：四人分別共有，各 1/4，推定。
const CHEN_DEFAULT: MovableHolding = {
  form: 'tenants_in_common',
  presumed: true,
  holders: [
    { party: 'PT-CHEN-MING', share: [1, 4] },
    { party: 'PT-CHEN-HUA', share: [1, 4] },
    { party: 'PT-CHEN-MEI', share: [1, 4] },
    { party: 'PT-CHEN-AN', share: [1, 4] },
  ],
};
const chenMing: MovableHolding = { form: 'sole', holder: 'PT-CHEN-MING' };
const NOTE = '示範資料';

export const MOVABLES = [
  { code: 'MV-01', org: 'OW-LIN', category: '家電', kind: '冷氣', name: '分離式冷氣 2.8kW', quantity: 2, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', originalQuantity: 3, scenario: '情境 1、4', note: NOTE },
  { code: 'MV-02', org: 'OW-LIN', category: '家電', kind: '冷氣', name: '分離式冷氣 2.8kW', quantity: 1, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'split_copy', status: 'retired', retired: { on: '2026-08-31', reason: 'replaced' }, splitFrom: 'MV-01', replacedBy: 'MV-03', scenario: '情境 4、5、10', note: NOTE },
  { code: 'MV-03', org: 'OW-LIN', category: '家電', kind: '冷氣', name: '變頻冷氣 2.8kW', quantity: 1, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '情境 4（取代 MV-02）', note: NOTE },
  { code: 'MV-04', org: 'OW-LIN', category: '家電', kind: '洗衣機', name: '直立式 12kg', quantity: 1, unit: 'RE-01/0000', holding: { form: 'external', ownerName: '示範家電租賃有限公司', thirdPartyDeclared: true }, holdingSource: 'user', status: 'in_use', scenario: '外部所有權人', note: NOTE },
  { code: 'MV-05', org: 'OW-LIN', category: '服務', kind: '網路', name: '光纖 300M', quantity: null, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '情境 6', note: NOTE },
  { code: 'MV-06', org: 'OW-LIN', category: '服務', kind: '第四台', name: '有線電視基本頻道', quantity: null, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '情境 6', note: NOTE },
  { code: 'MV-07', org: 'OW-LIN', category: '家具', kind: '書桌', name: '木製書桌', quantity: 1, unit: 'RE-01/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'retired', retired: { on: '2026-09-01', reason: 'given_away' }, scenario: '情境 5', note: NOTE },
  { code: 'MV-08', org: 'OW-LIN', category: '車輛', kind: '自用小客車', name: '五人座小客車', quantity: 1, unit: null, holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '情境 7（無位置）', note: NOTE },
  { code: 'MV-09', org: 'OW-LIN', category: '珠寶', kind: '項鍊', name: '金項鍊', quantity: 1, unit: null, locationNote: '銀行保管箱', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '情境 9（無位置，有位置說明）', note: NOTE },
  { code: 'MV-10', org: 'OW-LIN', category: '家電', kind: '冰箱', name: '單門冰箱', quantity: 1, unit: 'RE-02/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '刊登帶出設備', note: NOTE },
  { code: 'MV-11', org: 'OW-LIN', category: '家電', kind: '熱水器', name: '電熱水器', quantity: 1, unit: 'RE-02/0000', holding: { form: 'sole', holder: 'PT-LIN' }, holdingSource: 'default', status: 'in_use', scenario: '刊登帶出設備', note: NOTE },

  { code: 'MV-20', org: 'OW-CHEN', category: '家電', kind: '冷氣', name: '窗型冷氣', quantity: 1, unit: 'RE-03/0001', holding: chenMing, holdingSource: 'user', status: 'in_use', scenario: '情境 2、3', note: NOTE },
  { code: 'MV-21', org: 'OW-CHEN', category: '家電', kind: '冷氣', name: '窗型冷氣', quantity: 1, unit: 'RE-03/0002', holding: chenMing, holdingSource: 'user', status: 'in_use', scenario: '情境 2、3', note: NOTE },
  { code: 'MV-22', org: 'OW-CHEN', category: '家電', kind: '冷氣', name: '窗型冷氣', quantity: 1, unit: 'RE-03/0003', holding: chenMing, holdingSource: 'user', status: 'in_use', scenario: '情境 2、3', note: NOTE },
  { code: 'MV-23', org: 'OW-CHEN', category: '家電', kind: '冷氣', name: '窗型冷氣', quantity: 1, unit: 'RE-03/0004', holding: chenMing, holdingSource: 'user', status: 'in_use', scenario: '情境 2、3', note: NOTE },
  { code: 'MV-24', org: 'OW-CHEN', category: '家電', kind: '熱水器', name: '瓦斯熱水器', quantity: 1, unit: null, locationNote: 'RE-03 公共陽台', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'in_use', scenario: '情境 2', note: NOTE },
  { code: 'MV-25', org: 'OW-CHEN', category: '家電', kind: '洗衣機', name: '投幣式洗衣機', quantity: 1, unit: null, locationNote: 'RE-03 公共陽台', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'retired', retired: { on: '2026-10-20', reason: 'scrapped' }, scenario: '情境 5', note: NOTE },
  { code: 'MV-26', org: 'OW-CHEN', category: '家電', kind: '冰箱', name: '雙門冰箱', quantity: 1, unit: 'RE-03/0001', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'retired', retired: { on: '2026-11-02', reason: 'entry_error' }, duplicateOf: 'MV-27', scenario: '情境 5（登錄錯誤，與 MV-27 重複）', note: NOTE },
  { code: 'MV-27', org: 'OW-CHEN', category: '家電', kind: '冰箱', name: '雙門冰箱', quantity: 1, unit: 'RE-03/0001', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'in_use', scenario: '—', note: NOTE },
  { code: 'MV-28', org: 'OW-CHEN', category: '藝術品與收藏', kind: '字畫', name: '水墨山水畫', quantity: 1, unit: null, holding: CHEN_DEFAULT, holdingSource: 'default', status: 'in_use', scenario: '情境 7、9', note: NOTE },
  { code: 'MV-29', org: 'OW-CHEN', category: '家電', kind: '錄放影機', name: '錄放影機', quantity: 1, unit: 'RE-04/0000', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'in_use', scenario: '情境 12（種類已停用，使用中）', note: NOTE },
  { code: 'MV-30', org: 'OW-CHEN', category: '服務', kind: '網路', name: '光纖 500M', quantity: null, unit: null, locationNote: 'RE-03 全層共用', holding: CHEN_DEFAULT, holdingSource: 'default', status: 'in_use', scenario: '情境 6', note: NOTE },

  { code: 'MV-40', org: 'D', category: '家具', kind: '沙發', name: '雙人布沙發', quantity: 1, unit: 'RE-03/0001', holding: { form: 'sole', holder: 'D' }, holdingSource: 'default', status: 'in_use', scenario: '情境 3（主辦組織提供）', note: NOTE },
  { code: 'MV-41', org: 'D', category: '家具', kind: '書桌', name: '書桌附椅', quantity: 1, unit: 'RE-03/0002', holding: { form: 'sole', holder: 'D' }, holdingSource: 'default', status: 'in_use', scenario: '情境 3', note: NOTE },

  { code: 'MV-50', org: 'B', category: '家具', kind: '床', name: '單人加大床', quantity: 1, unit: 'RE-10/0001', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '包租業者自己添購', note: NOTE },
  { code: 'MV-51', org: 'B', category: '家具', kind: '床', name: '單人加大床', quantity: 1, unit: 'RE-10/0002', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '包租業者自己添購', note: NOTE },
  { code: 'MV-52', org: 'B', category: '家具', kind: '床', name: '單人加大床', quantity: 1, unit: 'RE-10/0003', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '包租業者自己添購', note: NOTE },
  { code: 'MV-53', org: 'B', category: '家具', kind: '床', name: '單人加大床', quantity: 1, unit: 'RE-10/0004', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '包租業者自己添購', note: NOTE },
  { code: 'MV-54', org: 'B', category: '家具', kind: '床', name: '單人加大床', quantity: 1, unit: 'RE-10/0005', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '包租業者自己添購', note: NOTE },
  { code: 'MV-55', org: 'B', category: '智慧設備', kind: '電子門鎖', name: '密碼門鎖', quantity: 1, unit: 'RE-10/0001', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '自訂類別', note: NOTE },
  { code: 'MV-56', org: 'B', category: '智慧設備', kind: '電子門鎖', name: '密碼門鎖', quantity: 1, unit: 'RE-10/0002', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '自訂類別', note: NOTE },
  { code: 'MV-57', org: 'B', category: '智慧設備', kind: '電子門鎖', name: '密碼門鎖', quantity: 1, unit: 'RE-10/0003', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '自訂類別', note: NOTE },
  { code: 'MV-58', org: 'B', category: '智慧設備', kind: '電子門鎖', name: '密碼門鎖', quantity: 1, unit: 'RE-10/0004', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '自訂類別', note: NOTE },
  { code: 'MV-59', org: 'B', category: '智慧設備', kind: '電子門鎖', name: '密碼門鎖', quantity: 1, unit: 'RE-10/0005', holding: { form: 'sole', holder: 'B' }, holdingSource: 'default', status: 'in_use', scenario: '自訂類別', note: NOTE },

  { code: 'MV-60', org: 'OW-HAOJU', category: '家電', kind: '冷氣', name: '分離式冷氣', quantity: 5, unit: null, locationNote: 'RE-10 各房', holding: { form: 'sole', holder: 'PT-HAOJU' }, holdingSource: 'default', status: 'in_use', scenario: '轉租案件第一版不帶屋主的動產，驗證附件只列 B 的', note: NOTE },
  { code: 'MV-61', org: 'E', category: '家電', kind: '除濕機', name: '16 公升除濕機', quantity: 2, unit: null, locationNote: '工作室倉庫', holding: { form: 'unknown' }, holdingSource: 'none', status: 'in_use', scenario: '情境 8（歸屬待確認）', note: NOTE },

  { code: 'MV-70', org: 'OW-WANG', category: '家電', kind: '熱水器', name: '電熱水器', quantity: 1, unit: 'RE-07/0000', holding: { form: 'sole', holder: 'PT-WANG' }, holdingSource: 'default', status: 'in_use', scenario: '情境 11（連到修繕紀錄 RP-01）', note: NOTE },
  { code: 'MV-71', org: 'OW-WANG', category: '家電', kind: '冷氣', name: '分離式冷氣', quantity: 2, unit: 'RE-07/0000', holding: { form: 'sole', holder: 'PT-WANG' }, holdingSource: 'default', status: 'in_use', scenario: '報修中 RP-02', note: NOTE },
  { code: 'MV-72', org: 'OW-WANG', category: '家電', kind: '冰箱', name: '雙門冰箱', quantity: 1, unit: 'RE-07/0000', holding: { form: 'sole', holder: 'PT-WANG' }, holdingSource: 'default', status: 'in_use', scenario: '—', note: NOTE },
  { code: 'MV-80', org: 'OW-HUANG', category: '家電', kind: '冷氣', name: '分離式冷氣', quantity: 1, unit: 'RE-06/0000', holding: { form: 'sole', holder: 'PT-HUANG-TING' }, holdingSource: 'default', status: 'in_use', scenario: '—', note: NOTE },
] as const satisfies readonly MovableRec[];
