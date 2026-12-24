// 委託管理契約範本 v3 的公告對照資料（MIL-238）。
//
// 依內政部 108 年 9 月 5 日台內地字第 1080264470 號公告「租賃住宅委託管理定型化契約應記載及不得記載事項」
// （108 年 12 月 1 日生效）。公告原文見 docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md。
// 這個檔案只有常數與純函式，沒有 fs，client 端的 wizard 也能引用。

import { boundTemplateVersion, rightsScopeText } from './contract-clauses';
import type { MandateItem } from './mandate-schedule';
import type {
  ManagementContractFields,
  ManagementFixedItemCode,
  ManagementOptionalItemCode,
  ManagementUnitMark,
  TemplateBinding,
} from './types';
import { MANAGEMENT_FIXED_ITEM_CODES, MANAGEMENT_OPTIONAL_ITEM_CODES } from './types';

/** 委託管理範本從這個版本起，條文逐點對應公告（MIL-238）。 */
export const MANAGEMENT_NOTICE_SINCE_VERSION = 3;

/** 這份合約是否用公告逐點的條文與欄位。v2 以下的合約與已簽的合約不變，有欄位也不印。 */
export function usesManagementNotice(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= MANAGEMENT_NOTICE_SINCE_VERSION;
}

/**
 * 委託管理範本從這個版本起（#1313），標示的地號、專有部分面積、車位送簽前必填，
 * 沒有附屬建物與共有部分時條文印「無」，現況確認書選「已記載」必須寫內容。v4 以下的條文、檢核與版面不變（ADR-0005）。
 */
export const MANAGEMENT_BLANKS_CLOSED_SINCE_VERSION = 5;

/** 這份合約是否適用 v5 的規則：送簽前不留空白、條文不印「未填」就能送簽。 */
export function closesManagementBlanks(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= MANAGEMENT_BLANKS_CLOSED_SINCE_VERSION;
}

/**
 * 委託管理範本從這個版本起（#1321），第十三條的委託人同意只印委託人本人的選擇：還沒選印「尚未選擇」，
 * 代辦帳號印以郵寄通知。v5 以下照勾選印，條文不變（ADR-0005）。送簽前要委託人選過，各版本都適用。
 */
export const MANAGEMENT_MANDATOR_CHOICE_SINCE_VERSION = 6;

/** 這份合約的條文是否只印委託人本人的選擇。 */
export function mandatorChoiceRequired(binding: TemplateBinding): boolean {
  return boundTemplateVersion(binding) >= MANAGEMENT_MANDATOR_CHOICE_SINCE_VERSION;
}

/** 平台沒有、委託人也還沒填的欄位，條文印這個詞，不留空白讓人事後補寫。 */
export const UNFILLED_TEXT = '未填';

export interface NoticePointDef {
  point: number;
  title: string;
}

/** 公告「應記載事項」的十五點，點次與標題照公告原文。涵蓋測試用它核對條文。 */
export const MANAGEMENT_NOTICE_POINTS: readonly NoticePointDef[] = [
  { point: 1, title: '契約審閱期間' },
  { point: 2, title: '委託管理標的' },
  { point: 3, title: '委託管理期間' },
  { point: 4, title: '報酬約定及給付' },
  { point: 5, title: '委託管理項目' },
  { point: 6, title: '違反使用限制之處理' },
  { point: 7, title: '修繕之處理' },
  { point: 8, title: '委託人之義務及責任' },
  { point: 9, title: '受託人之義務及責任' },
  { point: 10, title: '租賃住宅返還之處理' },
  { point: 11, title: '委託人提前終止契約' },
  { point: 12, title: '受託人提前終止契約' },
  { point: 13, title: '履行本契約之通知' },
  { point: 14, title: '契約及相關附件效力' },
  { point: 15, title: '當事人及相關人員基本資料' },
];

/** 公告「不得記載事項」的五點，內容照公告原文。反向測試用它列出每一點。 */
export const MANAGEMENT_PROHIBITED_POINTS: readonly NoticePointDef[] = [
  { point: 1, title: '不得記載拋棄契約審閱期間' },
  { point: 2, title: '不得記載廣告僅供參考' },
  { point: 3, title: '不得記載委託人須繳回契約書' },
  { point: 4, title: '不得記載本契約之通知僅以電話方式為之' },
  { point: 5, title: '不得記載違反強制或禁止規定' },
];

/**
 * 不得記載事項的檢查樣式，每一點一組。自由填寫的欄位（其他約定事項、各項備註）用它擋下，
 * 條文本身也用測試守住（management-notice-clauses.test.ts）。
 */
export const MANAGEMENT_PROHIBITED_PATTERNS: Readonly<Record<number, readonly RegExp[]>> = {
  1: [/拋棄[^。\n]*審閱/, /放棄[^。\n]*審閱/, /審閱[^。\n]*(?:拋棄|放棄|免除)/, /免除[^。\n]*審閱/, /無須審閱|無需審閱|不須審閱|不需審閱/],
  2: [/廣告[^。\n]*僅供參考/, /僅供參考/],
  3: [/繳回[^。\n]*契約/, /契約書[^。\n]*(?:繳回|收回)/, /返還契約書/],
  4: [/僅以電話/, /僅得以電話/, /以電話為限/, /以電話方式為之/],
  5: [/違反強制/, /排除[^。\n]*強制規定/, /違反[^。\n]*禁止規定/],
};

/** 文字違反哪幾點不得記載事項，回傳點次與標題。沒有違反回空陣列。 */
export function prohibitedPointsIn(text: string): NoticePointDef[] {
  return MANAGEMENT_PROHIBITED_POINTS.filter((p) => MANAGEMENT_PROHIBITED_PATTERNS[p.point].some((pattern) => pattern.test(text)));
}

// ---------------------------------------------------------------------------
// 委託管理項目（公告應記載事項第五點）
// ---------------------------------------------------------------------------

/** 固定七項。款次照公告：（一）到（七）。 */
export const MANAGEMENT_FIXED_ITEMS: Readonly<Record<ManagementFixedItemCode, string>> = {
  handover: '屋況與設備點交',
  occupant_verification: '居住者身分之確認',
  rent_dunning: '向承租人催收（繳）租金及相關費用',
  repair: '日常修繕維護事項：租賃住宅及其附屬設備檢查及維護，修繕費用通報及修繕或督促修繕',
  dispute_mediation: '糾紛協調處理',
  settlement: '結算相關費用',
  return_urging: '租賃關係消滅時，督促承租人返還租賃住宅並遷出戶籍或其他登記',
};

/** 選配七項。目次照公告：第（八）款第 1 目到第 7 目。 */
export const MANAGEMENT_OPTIONAL_ITEMS: Readonly<Record<ManagementOptionalItemCode, string>> = {
  rent_collection: '收取租金',
  deposit_collection: '收取押金',
  deposit_management: '管理押金',
  advance_payment: '墊付相關費用',
  common_area_cleaning: '處理委託管理標的專有部分之共用空間清潔業務',
  leftover_handling: '遺留物之處理',
  furniture_procurement: '租購家具、電器設備',
};

export { MANAGEMENT_FIXED_ITEM_CODES, MANAGEMENT_OPTIONAL_ITEM_CODES };

/** 選配項目的勾選結果：只留認得的代碼，順序照公告，去掉重複。 */
export function selectedOptionalItems(fields: Pick<ManagementContractFields, 'managementTerms'>): ManagementOptionalItemCode[] {
  const chosen = fields.managementTerms?.optionalItems ?? [];
  return MANAGEMENT_OPTIONAL_ITEM_CODES.filter((code) => chosen.includes(code));
}

/**
 * 勾選的項目對應到委託標的清單的委託範圍代碼（`MandateScope`）。
 * 修繕與點交是固定項目，一定在；收租與押金管理依勾選。清單的委託範圍與它不一致時，送簽前檢核擋下。
 */
export function mandateScopesForItems(fields: Pick<ManagementContractFields, 'managementTerms'>): Array<'rent_collection' | 'deposit_management' | 'repair' | 'handover'> {
  const optional = selectedOptionalItems(fields);
  const scopes: Array<'rent_collection' | 'deposit_management' | 'repair' | 'handover'> = [];
  if (optional.includes('rent_collection')) scopes.push('rent_collection');
  if (optional.includes('deposit_management')) scopes.push('deposit_management');
  scopes.push('repair', 'handover');
  return scopes;
}

// ---------------------------------------------------------------------------
// 標示（公告應記載事項第二點第一款）
// ---------------------------------------------------------------------------

export function unitMarkOf(fields: Pick<ManagementContractFields, 'units'>, propertyId: string): ManagementUnitMark {
  return fields.units?.[propertyId] ?? {};
}

function orUnfilled(value: string | undefined): string {
  return value && value.trim() ? value.trim() : UNFILLED_TEXT;
}

function yesNo(value: boolean | null | undefined, yes: string, no: string): string {
  if (value === true) return yes;
  if (value === false) return no;
  return UNFILLED_TEXT;
}

function areaText(value: number | null | undefined): string {
  return value == null ? UNFILLED_TEXT : `${value} 平方公尺`;
}

function parkingText(mark: ManagementUnitMark): string {
  if (mark.hasParking === false) return '無';
  if (mark.hasParking !== true) return UNFILLED_TEXT;
  const cars = mark.parkingCars == null ? UNFILLED_TEXT : `${mark.parkingCars} 個`;
  const motorcycles = mark.parkingMotorcycles == null ? UNFILLED_TEXT : `${mark.parkingMotorcycles} 個`;
  return `有（汽車停車位 ${cars}、機車停車位 ${motorcycles}）`;
}

/**
 * 附屬建物與共有部分：公告第二點列有這兩項，沒有這類標的的物件沒填就印「無」。
 * 不擋送簽的依據是票 #1313 的驗收條件「沒有附屬建物或共有部分時，不擋送簽」，不是公告原文。
 */
function orNone(value: string | undefined, none: boolean): string {
  return none && !(value && value.trim()) ? '無' : orUnfilled(value);
}

/**
 * 一個租賃單位的標示一行：門牌、建號、權利範圍、面積、主附建物、共有部分、車位、他項權利與查封登記。
 * @param noneWhenBlank 範本 v5 起 true：附屬建物與共有部分沒填印「無」。
 */
export function unitMarkText(item: Pick<MandateItem, 'propertyName' | 'propertyAddress'>, mark: ManagementUnitMark, noneWhenBlank = false): string {
  const scope = mark.rightsScope ? rightsScopeText(mark.rightsScope) : UNFILLED_TEXT;
  const encumbrance =
    mark.hasEncumbrance === true ? `有，權利種類：${orUnfilled(mark.encumbranceKinds)}` : yesNo(mark.hasEncumbrance, '有', '無');
  return [
    `${item.propertyName}，門牌：${orUnfilled(item.propertyAddress)}（基地坐落地號：${orUnfilled(mark.lotNo)}）。`,
    `專有部分建號：${orUnfilled(mark.buildingNo)}，權利範圍：${scope}，面積共計：${areaText(mark.totalArea)}。`,
    `主建物：${orUnfilled(mark.mainBuilding)}。附屬建物：${orNone(mark.accessoryBuilding, noneWhenBlank)}。`,
    `共有部分：${orNone(mark.commonPart, noneWhenBlank)}。車位：${parkingText(mark)}。`,
    `他項權利：${encumbrance}。查封登記：${yesNo(mark.hasSeizure, '有', '無')}。`,
  ].join('');
}

/** 一個租賃單位的委託管理範圍：全部或一部。 */
export function unitRangeText(mark: ManagementUnitMark): string {
  if (mark.range === 'whole') return '租賃住宅全部';
  if (mark.range === 'part') return `租賃住宅一部：${orUnfilled(mark.rangeNote)}`;
  return UNFILLED_TEXT;
}

/** 這份合約有哪些租賃單位是共有（權利範圍是應有部分）。回傳 propertyId。 */
export function coOwnedUnitIds(fields: Pick<ManagementContractFields, 'units'>): string[] {
  return Object.entries(fields.units ?? {}).flatMap(([id, mark]) => (mark.rightsScope?.kind === 'share' ? [id] : []));
}

/** 委託標的清單的每個租賃單位，出租權源都已通過平台核對。清單是空的回 false。 */
export function allUnitsVerified(fields: Pick<ManagementContractFields, 'units'>, items: readonly MandateItem[]): boolean {
  if (items.length === 0) return false;
  return items.every((item) => fields.units?.[item.propertyId]?.platformVerified === true);
}

/** 條文裡列出多個租賃單位的名稱：信義小宅、大安套房。 */
export function listNames(names: readonly string[]): string {
  return names.join('、');
}
