// 委託管理契約範本 v3 的欄位檢核與寫入（MIL-238）。
//
// 欄位依來源分三種：
// 1. 平台帶入：租賃單位的建號、權利範圍、出租權源核對結果，受託人的公司名稱、統一編號、登記證字號，
//    管理人員的姓名、證書字號與 email。由伺服器端寫入，使用者的輸入一律丟掉（`applyPlatformManagementData`）。
// 2. 委託人填：委託人的戶籍地址、通訊地址與聯絡電話。只有委託人自己填，不從別處帶入。
// 3. 受託人（業者）擬約時填：其餘各項。使用者的輸入經 `applyManagementNoticeInput` 寫入，只收白名單內的鍵。
// 只有純函式，沒有 fs，client 端的 wizard 也能引用。

import { MAX_DELIVERY_DAYS, MIN_REVIEW_DAYS } from './management-notice-clauses';
import { MANDATOR_NOTICE_CHOICE_LABEL, MANDATOR_NOTICE_PENDING_MESSAGE, mandatorNoticeState } from './mandator-notice-choice';
import {
  MANAGEMENT_OPTIONAL_ITEM_CODES,
  closesManagementBlanks,
  mandateScopesForItems,
  prohibitedPointsIn,
  selectedOptionalItems,
  unitMarkOf,
  usesManagementNotice,
} from './management-notice';
import { contactAfterAssignment, type PlatformPractitioner } from './lease-party-contact/practitioner-contact';
import type { MandateItem } from './mandate-schedule';
import { managementStatusAnnexIssues } from './status-annex';
import type { StatusAnnex } from './status-annex';
import type {
  ManagementContractFields,
  ManagementTerms,
  ManagementUnitMark,
  RightsScope,
  LeaseManagerContact,
  LeasePartyContact,
} from './types';

const filled = (value: string | null | undefined): boolean => !!value && value.trim() !== '';

function isInteger(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** 自由填寫的欄位與它在畫面上的名稱，用來檢查不得記載事項。 */
function freeTexts(f: ManagementContractFields): Array<[string, string | undefined]> {
  const t = f.managementTerms ?? {};
  const texts: Array<[string, string | undefined]> = [
    ['其他約定事項', f.extra],
    ['報酬給付方式（其他）', t.feeOtherNote],
    ['收取租金的交付方式', t.rentDeliveryNote],
    ['收取押金的交付方式', t.depositDeliveryNote],
  ];
  for (const [id, mark] of Object.entries(f.units ?? {})) {
    texts.push([`租賃單位 ${id} 的委託管理範圍說明`, mark.rangeNote], [`租賃單位 ${id} 的他項權利種類`, mark.encumbranceKinds]);
  }
  return texts;
}

/**
 * 範本 v3 欄位的格式檢核：只檢查有填的值，沒填的不算問題。wizard 與送簽共用。
 * 回傳的字串是畫面上的欄位名稱加原因，與 `missingFields` 的其他項目並列。
 */
export function managementNoticeInputIssues(f: ManagementContractFields): string[] {
  return managementNoticeInputIssueItems(f).map((item) => item.label);
}

/** 精靈的哪一步填這個欄位：parties 是「雙方與期間」，content 是「委託內容」（#261）。 */
export type ManagementWizardStepGroup = 'parties' | 'content';

/** 「其他約定事項」在「雙方與期間」的通知卡片填，其餘欄位都在「委託內容」。 */
const FREE_TEXT_STEP: Record<string, ManagementWizardStepGroup> = { 其他約定事項: 'parties' };

/**
 * 同 `managementNoticeInputIssues`，每一項多標明填這個欄位的精靈步驟。順序與標籤和 `managementNoticeInputIssues` 完全相同。
 * 步驟歸屬跟著檢查項走，不靠比對顯示文字。
 */
export function managementNoticeInputIssueItems(f: ManagementContractFields): Array<{ label: string; step: ManagementWizardStepGroup }> {
  if (!usesManagementNotice(f)) return [];
  const issues: Array<{ label: string; step: ManagementWizardStepGroup }> = [];
  const add = (label: string, step: ManagementWizardStepGroup = 'content') => issues.push({ label, step });
  const t = f.managementTerms ?? {};
  if (t.reviewDays != null && !(isInteger(t.reviewDays) && t.reviewDays >= MIN_REVIEW_DAYS)) {
    add(`審閱日數（至少 ${MIN_REVIEW_DAYS} 日）`);
  }
  if (t.feePeriodMonths != null && !(isInteger(t.feePeriodMonths) && t.feePeriodMonths >= 1)) add('報酬給付週期（至少 1 個月）');
  if (t.feePayDay != null && !(isInteger(t.feePayDay) && t.feePayDay >= 1 && t.feePayDay <= 31)) add('報酬給付日（1 到 31）');
  if (t.dunningDays != null && !(isInteger(t.dunningDays) && t.dunningDays >= 1)) add('催收租金的期限日數（至少 1 日）');
  if (t.deliveryDays != null && !(isInteger(t.deliveryDays) && t.deliveryDays >= 1 && t.deliveryDays <= MAX_DELIVERY_DAYS)) {
    add(`交付代收款項的期限日數（1 到 ${MAX_DELIVERY_DAYS} 日）`);
  }
  for (const [label, text] of freeTexts(f)) {
    if (!text) continue;
    for (const point of prohibitedPointsIn(text)) add(`${label}（${point.title}）`, FREE_TEXT_STEP[label] ?? 'content');
  }
  return issues;
}

/**
 * 委託人自己填的三個欄位在「送簽前缺少欄位」清單裡的名稱。順序：戶籍地址、通訊地址、聯絡電話。
 * 這三個欄位只由委託人填（MIL-212 資料段二），送簽被擋下時 route 用它們判斷要回 `mandator_contact_required`。
 */
export const MANDATOR_CONTACT_LABELS: readonly string[] = ['委託人戶籍地址', '委託人通訊地址', '委託人聯絡電話'];

/**
 * 只有委託人本人能處理的缺項：三個聯絡資料，加上電子通知的同意（#1321）。
 * 送簽被擋下時回 `mandator_contact_required`，畫面寫「等委託人」，不叫業者去補。
 */
export const MANDATOR_PENDING_LABELS: readonly string[] = [...MANDATOR_CONTACT_LABELS, MANDATOR_NOTICE_CHOICE_LABEL];

/** 委託人缺項的說明：聯絡資料寫「請委託人填寫」，電子通知寫「正在等委託人選擇」。 */
export function mandatorPendingMessage(label: string): string {
  return label === MANDATOR_NOTICE_CHOICE_LABEL ? MANDATOR_NOTICE_PENDING_MESSAGE : `${label}還沒填，請委託人填寫`;
}

/**
 * 範本 v3 送簽前的必填檢核。公告應記載事項的欄位都要有值，沒有的欄位不得用空白讓人事後補寫。
 * 不含 `managementNoticeInputIssues`，呼叫端兩個一起用。
 * @param mandateItems 委託標的清單。沒有帶（呼叫端沒載入）時不檢查租賃單位的標示。
 */
export function managementNoticeSendIssues(f: ManagementContractFields, mandateItems?: readonly MandateItem[]): string[] {
  if (!usesManagementNotice(f)) return [];
  const missing: string[] = [];
  const t = f.managementTerms ?? {};

  // 第十五點：當事人與管理人員
  const mandator = f.mandatorContact ?? {};
  if (!filled(mandator.registeredAddress)) missing.push(MANDATOR_CONTACT_LABELS[0]);
  if (!filled(mandator.mailingAddress)) missing.push(MANDATOR_CONTACT_LABELS[1]);
  if (!filled(mandator.phone)) missing.push(MANDATOR_CONTACT_LABELS[2]);
  // 第十三點：電子通知的同意由委託人本人選。還沒選不當作同意，也不當作不同意（#1321）。代辦帳號不問這一題
  if (mandatorNoticeState(f) === 'pending') missing.push(MANDATOR_NOTICE_CHOICE_LABEL);
  const mandatary = f.mandatary ?? {};
  if (!filled(mandatary.entityName)) missing.push('受託人公司名稱');
  if (!filled(mandatary.representative)) missing.push('受託人代表人姓名');
  if (!filled(mandatary.taxId)) missing.push('受託人統一編號');
  if (!filled(mandatary.licenseNo)) missing.push('受託人登記證字號');
  if (!filled(mandatary.registeredAddress)) missing.push('受託人營業地址');
  if (!filled(mandatary.phone)) missing.push('受託人聯絡電話');
  const manager = f.manager ?? {};
  if (!filled(manager.name)) missing.push('租賃住宅管理人員姓名');
  if (!filled(manager.certificateNo)) missing.push('租賃住宅管理人員證書字號');
  if (!filled(manager.mailingAddress)) missing.push('租賃住宅管理人員通訊地址');
  if (!filled(manager.phone)) missing.push('租賃住宅管理人員聯絡電話');
  if (!filled(manager.email)) missing.push('租賃住宅管理人員電子郵件信箱');

  // 第四點：報酬的給付
  if (t.feePeriodMonths == null) missing.push('報酬給付週期');
  if (t.feePayDay == null) missing.push('報酬給付日');
  const methods = t.feePayMethods ?? [];
  if (methods.length === 0) missing.push('報酬給付方式');
  if (methods.includes('transfer')) {
    if (!filled(t.feeBankName)) missing.push('報酬轉帳的金融機構');
    if (!filled(t.feeAccountName)) missing.push('報酬轉帳的戶名');
    if (!filled(t.feeAccountNo)) missing.push('報酬轉帳的帳號');
  }
  if (methods.includes('other') && !filled(t.feeOtherNote)) missing.push('報酬給付方式（其他）');

  // 第五點與第九點：委託管理項目的期限與交付方式
  if (t.dunningDays == null) missing.push('催收租金的期限日數');
  const optional = selectedOptionalItems(f);
  if (optional.includes('rent_collection') && !filled(t.rentDeliveryNote)) missing.push('收取租金的交付方式');
  if (optional.includes('deposit_collection') && !filled(t.depositDeliveryNote)) missing.push('收取押金的交付方式');
  if ((optional.includes('rent_collection') || optional.includes('deposit_collection')) && t.deliveryDays == null) {
    missing.push('交付代收款項的期限日數');
  }

  // 第二點：每個租賃單位的標示與範圍
  const closed = closesManagementBlanks(f);
  if (mandateItems) {
    for (const item of mandateItems) {
      const mark = unitMarkOf(f, item.propertyId);
      const name = item.propertyName;
      if (!filled(mark.buildingNo)) missing.push(`${name}的建號（平台核對後帶入）`);
      if (!mark.rightsScope) missing.push(`${name}的權利範圍（平台核對後帶入）`);
      if (mark.hasEncumbrance == null) missing.push(`${name}有無設定他項權利`);
      else if (mark.hasEncumbrance && !filled(mark.encumbranceKinds)) missing.push(`${name}的他項權利種類`);
      if (mark.hasSeizure == null) missing.push(`${name}有無查封登記`);
      if (!mark.range) missing.push(`${name}的委託管理範圍（全部或一部）`);
      else if (mark.range === 'part' && !filled(mark.rangeNote)) missing.push(`${name}的委託管理範圍說明`);
      if (!sameScopes(item.scopes, mandateScopesForItems(f))) missing.push(`${name}的委託範圍與委託管理項目不一致`);
      if (closed) missing.push(...unitMarkBlankIssues(name, mark));
    }
  }

  // 第八點第一項：委託管理標的現況確認書
  missing.push(...managementStatusAnnexIssues(f.statusAnnex, f));
  return missing;
}

/**
 * 範本 v5 起（#1313）：標示的地號、專有部分面積共計、主建物、車位有無必填；選有車位時汽車與機車車位數必填，不可都是 0。
 * 附屬建物與共有部分不擋送簽：依據是票 #1313 的驗收條件「沒有附屬建物或共有部分時，不擋送簽」；公告列有這兩項，所以沒有的物件條文印「無」。有填的面積與車位數另檢查格式。
 */
function unitMarkBlankIssues(name: string, mark: ManagementUnitMark): string[] {
  const missing: string[] = [];
  if (!filled(mark.lotNo)) missing.push(`${name}的基地坐落地號`);
  if (mark.totalArea == null) missing.push(`${name}的專有部分面積共計`);
  else if (!(typeof mark.totalArea === 'number' && mark.totalArea > 0)) missing.push(`${name}的專有部分面積共計（須大於 0）`);
  if (!filled(mark.mainBuilding)) missing.push(`${name}的主建物面積與用途`);
  if (mark.hasParking == null) {
    missing.push(`${name}有無車位`);
  } else if (mark.hasParking) {
    const counts: Array<[string, number | null | undefined]> = [
      ['汽車', mark.parkingCars],
      ['機車', mark.parkingMotorcycles],
    ];
    for (const [kind, count] of counts) {
      if (count == null) missing.push(`${name}的${kind}停車位數`);
      else if (!isCount(count)) missing.push(`${name}的${kind}停車位數（0 以上的整數）`);
    }
    if (counts.every(([, count]) => isCount(count)) && !counts.some(([, count]) => (count ?? 0) > 0)) {
      missing.push(`${name}選了有車位，汽車與機車車位數不可都是 0`);
    }
  }
  return missing;
}

function isCount(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function sameScopes(actual: readonly string[], expected: readonly string[]): boolean {
  const a = [...new Set(actual)].sort();
  const b = [...new Set(expected)].sort();
  return a.length === b.length && a.every((scope, i) => scope === b[i]);
}

// ---------------------------------------------------------------------------
// 寫入
// ---------------------------------------------------------------------------

/** 管理人員由使用者填的聯絡資料。 */
export const MANAGEMENT_MANAGER_CONTACT_ITEMS = ['mailingAddress', 'phone'] as const;

/**
 * 帶入管理人員（#1665）：通訊地址與電話跟著人走，規則和包租、轉租共用（contactAfterAssignment）。
 * Email 使用者改不了，一律用平台的。換了人而平台沒有新的人的 Email 時是空的，不留前一位的。
 */
export function withPlatformManager(stored: LeaseManagerContact | undefined, manager: PlatformPractitioner, from: Pick<LeaseManagerContact, 'mailingAddress' | 'phone'> = {}): LeaseManagerContact {
  return { ...contactAfterAssignment(stored, manager, from, MANAGEMENT_MANAGER_CONTACT_ITEMS), ...(manager.email !== undefined ? { email: manager.email } : {}) };
}

/** 平台從已驗證的執業主體、執業人員與已核對的所有權部取得的資料。 */
export interface ManagementPlatformData {
  entity?: { name: string; taxId?: string; licenseNo?: string };
  manager?: PlatformPractitioner;
  /** 以委託標的清單的 propertyId 為鍵。 */
  units?: Record<string, { buildingNo?: string; rightsScope?: RightsScope; platformVerified?: boolean }>;
  /**
   * 代辦申請的屋主在確認頁填的三項（MIL-265）。代辦帳號沒有人能登入，所以由申請帶入合約草稿，
   * 與本人登入填寫的是同一個欄位 `mandatorContact`。一般申請的委託人自己登入填，這裡沒有值。
   */
  mandatorContact?: { registeredAddress: string; mailingAddress: string; phone: string };
}

/**
 * 把平台的資料寫進欄位快照，回傳新物件。只動平台帶入的鍵，使用者填的鍵原樣留著。
 * 平台沒有給的值不覆蓋，也不清空既有的值。例外是管理人員換成另一位時，前一位的聯絡資料清掉（withPlatformManager）。
 */
export function applyPlatformManagementData(f: ManagementContractFields, data: ManagementPlatformData): ManagementContractFields {
  const next: ManagementContractFields = { ...f };
  if (data.entity) {
    // 當事人名稱是公司的登記名稱，簽署人姓名在 mandatary.signatoryName（#1287）
    next.mandataryName = data.entity.name;
    next.mandatary = {
      ...f.mandatary,
      entityName: data.entity.name,
      ...(data.entity.taxId !== undefined ? { taxId: data.entity.taxId } : {}),
      ...(data.entity.licenseNo !== undefined ? { licenseNo: data.entity.licenseNo } : {}),
    };
  }
  if (data.manager) next.manager = withPlatformManager(f.manager, data.manager);
  if (data.mandatorContact) {
    next.mandatorContact = { ...f.mandatorContact, ...data.mandatorContact };
  }
  if (data.units) {
    const units: Record<string, ManagementUnitMark> = { ...f.units };
    for (const [id, platform] of Object.entries(data.units)) {
      units[id] = {
        ...units[id],
        ...(platform.buildingNo !== undefined ? { buildingNo: platform.buildingNo } : {}),
        ...(platform.rightsScope !== undefined ? { rightsScope: platform.rightsScope } : {}),
        ...(platform.platformVerified !== undefined ? { platformVerified: platform.platformVerified } : {}),
      };
    }
    next.units = units;
  }
  return next;
}

/** 租賃單位的標示中，使用者可以填的鍵。平台帶入的鍵不在其中。 */
const USER_UNIT_KEYS = [
  'lotNo',
  'hasEncumbrance',
  'encumbranceKinds',
  'hasSeizure',
  'range',
  'rangeNote',
  'totalArea',
  'mainBuilding',
  'accessoryBuilding',
  'commonPart',
  'hasParking',
  'parkingCars',
  'parkingMotorcycles',
] as const satisfies readonly (keyof ManagementUnitMark)[];

/** 使用者（委託人與受託人）在擬約時填的欄位。平台帶入的鍵與交付日不在其中。 */
export interface ManagementNoticeInput {
  /** 委託人的戶籍地址、通訊地址與聯絡電話。 */
  mandatorContact?: Pick<LeasePartyContact, 'registeredAddress' | 'mailingAddress' | 'phone'>;
  /** 受託人的代表人姓名、營業地址與聯絡電話。公司名稱、統一編號與登記證字號由平台帶入。 */
  mandatary?: Pick<LeasePartyContact, 'representative' | 'registeredAddress' | 'phone'>;
  /** 管理人員的通訊地址與聯絡電話。姓名、證書字號與 email 由平台帶入。 */
  manager?: Pick<LeaseManagerContact, 'mailingAddress' | 'phone'>;
  units?: Record<string, Pick<ManagementUnitMark, (typeof USER_UNIT_KEYS)[number]>>;
  managementTerms?: ManagementTerms;
  statusAnnex?: StatusAnnex;
  extra?: string;
}

/** 舊版把審閱時間存在 managementTerms，現在由合約欄位 review_delivered_on 取代。請求帶這些鍵一律丟掉。 */
const DROPPED_TERMS_KEYS: ReadonlySet<string> = new Set(['reviewProvidedAt', 'reviewDeliveredOn', 'reviewDeliveredAt']);

function pick<T extends object, K extends keyof T>(source: T | undefined, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  if (!source) return out;
  for (const key of keys) if (key in source) out[key] = source[key];
  return out;
}

/**
 * 把使用者在擬約畫面填的值併回欄位快照，回傳新物件。沒給的區塊沿用底稿。
 * 只收白名單內的鍵：平台帶入的鍵（建號、權利範圍、核對結果、公司名稱、統一編號、登記證字號、證書字號）一律不收，使用者傳了也丟掉。
 * 交付契約全文的日期存在合約欄位 review_delivered_on（MIL-242），不在 `fields`。舊版的 `reviewProvidedAt` 與同名的鍵也丟掉。
 */
export function applyManagementNoticeInput(f: ManagementContractFields, input: ManagementNoticeInput): ManagementContractFields {
  const next: ManagementContractFields = { ...f };
  if (input.mandatorContact) {
    next.mandatorContact = { ...f.mandatorContact, ...pick(input.mandatorContact, ['registeredAddress', 'mailingAddress', 'phone'] as const) };
  }
  if (input.mandatary) {
    next.mandatary = { ...f.mandatary, ...pick(input.mandatary, ['representative', 'registeredAddress', 'phone'] as const) };
  }
  if (input.manager) {
    next.manager = { ...f.manager, ...pick(input.manager, MANAGEMENT_MANAGER_CONTACT_ITEMS) };
  }
  if (input.units) {
    const units: Record<string, ManagementUnitMark> = { ...f.units };
    for (const [id, user] of Object.entries(input.units)) units[id] = { ...units[id], ...pick(user, USER_UNIT_KEYS) };
    next.units = units;
  }
  if (input.managementTerms) {
    // 交付日只由專門的 route 寫在合約欄位（POST /api/contracts/[id]/review-delivery），fields 裡帶同名的值一律丟掉
    const terms: ManagementTerms = Object.fromEntries(
      Object.entries(input.managementTerms).filter(([key]) => !DROPPED_TERMS_KEYS.has(key)),
    );
    next.managementTerms = { ...f.managementTerms, ...terms };
    if (terms.optionalItems) {
      next.managementTerms.optionalItems = MANAGEMENT_OPTIONAL_ITEM_CODES.filter((code) => terms.optionalItems?.includes(code));
    }
  }
  if (input.statusAnnex) next.statusAnnex = input.statusAnnex;
  if (input.extra !== undefined) next.extra = input.extra;
  return next;
}
