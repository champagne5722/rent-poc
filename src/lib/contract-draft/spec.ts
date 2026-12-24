import { contractTypeDefinition, partyOf, partyFieldLabels } from '../contract-types';
import { signatoryNameOf } from '../contract-types/signatory';
import { OPERATOR_REPRESENTATIVE_LABEL } from '../contract-types/lease-family';
import type { LettingMandateFields } from '../letting-mandate/types';
import { LETTING_FEE_CAP_HINT, LETTING_MANDATE_FIELDS, lettingMandateIssues } from '../letting-mandate/fields';
import { FEE_PAY_METHOD_LABELS, FEE_PERIOD_HINT, ITEMS_HINT, MANDATOR_CONTACT_STATUS, UNIT_RANGE_LABELS, UNIT_RANGE_NOTE_HINT } from '../labels/management-wizard-labels';
import { LEASE_SCOPE_TEXT, SUBLEASE_MAILING_ADDRESS_LABEL } from '../labels/lease-family-labels';
import { TERMS } from '../labels';
import { usesEquipmentAnnex } from '../contract-clauses';
import { usesConditionAnnex } from '../master-lease-clauses';
import { requiresContractDate } from '../master-lease-annex/contract-date';
import { MANAGEMENT_OPTIONAL_ITEMS, closesManagementBlanks, usesManagementNotice } from '../management-notice';
import { REVIEW_DELIVERY_TEXT, formatRecordedAt } from '../labels/review-period-labels';
import { MANDATOR_CONTACT_KEYS } from '../mandator-contact-rules';
import { MANDATOR_NOTICE_CHOICE_LABEL, isProxyMandator, mandatorNoticeState, recordedMandatorChoice } from '../mandator-notice-choice';
import { reviewGateApplies } from '../review-period';
import { MAX_DELIVERY_DAYS } from '../management-notice-clauses';
import type { MandateItem } from '../mandate-schedule';
import { statusAnnexNoteMax, statusAnnexRequired } from '../status-annex';
import { entityPartyRoles } from '../practitioner-assignment/seats';
import { evaluateRouting } from '../signature-routing';
import { MANAGEMENT_FEE_PAY_METHODS, MANAGEMENT_OPTIONAL_ITEM_CODES, type Contract, type ContractPartyRole, type ManagementContractFields } from '../types';

// 草稿續編的欄位清單（#949）。純函式，沒有 I/O：一份草稿合約要顯示哪些區塊、哪些欄位可填、哪些是唯讀。
// 必填集合不在這裡重寫：缺漏的判斷仍是各合約類型的 missingFieldsForSend（和送簽 API 同一組函式）。
// 這裡只回答「缺的那一項，使用者去哪一格填」：欄位的 match 列出送簽前檢核用的標籤。
// 當事人與標的由建立時帶入（#948），草稿不能改，所以只放在唯讀區。平台帶入的與委託人自己填的欄位也是唯讀。
// 例外：租賃與轉租的承租人建立案件時不一定有（只有從詢問擬約的租賃會帶入），草稿階段由業者或屋主填姓名與 Email（#1281）。
// 草稿以外的狀態，承租人回到唯讀區。包租的乙方是業者自己，由平台帶入，不開放。
// 租賃的不動產說明書已在簽署或已完成時，後端不接受換承租人（409 disclosure_locked），承租人也留在唯讀區（tenantLock）。

export type FieldKind = 'text' | 'email' | 'textarea' | 'number' | 'date' | 'select' | 'bool' | 'check' | 'checks' | 'period' | 'status-annex'
  // 有或沒有一組子欄位（委託租賃的車位）：勾選時值是物件，取消是 null
  | 'presence'
  // 名稱加數量的清單（委託租賃的附屬設備）
  | 'items'
  // 租賃類合約的設備附件：數量、修繕責任、備註與從動產加列（#1122）
  | 'equipment-annex';

export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldSpec {
  /** 網頁上的 id，也是缺項連結的錨點。 */
  id: string;
  /** 欄位在合約 fields 裡的路徑。 */
  path: string[];
  label: string;
  kind: FieldKind;
  options?: readonly FieldOption[];
  hint?: string;
  unit?: string;
  min?: number;
  max?: number;
  /** 送簽前檢核列出這個欄位時用的標籤（去掉「還沒填」與括號說明後比對，也比對完整標籤）。 */
  match?: readonly string[];
  /** 送簽前檢核用的標籤開頭。 */
  matchPrefix?: readonly string[];
  /** 這個欄位現在要不要顯示。 */
  visible?: (fields: Record<string, unknown>) => boolean;
  /** 這是選填的欄位。 */
  optional?: boolean;
  /** 要向伺服器載入候選資料的欄位帶合約編號（設備附件載入可挑的動產）。 */
  contractId?: string;
  /** 現況確認書：選「已記載」的項目必須寫內容（委託管理範本 v5 起，#1313）。 */
  recordedNeedsContent?: boolean;
  /** 瀏覽器的 autocomplete 值。填的是別人的資料時用區段名稱，瀏覽器不把操作者自己的資料填進去。 */
  autoComplete?: string;
}

/** 不動產說明書的狀態讓承租人不能改的原因（#1281）。後端 PUT 以 409 disclosure_locked 拒絕，說法和後端相同。 */
export type TenantLock = 'signing' | 'completed';
export const TENANT_LOCK_TEXT: Record<TenantLock, string> = {
  signing: '不動產說明書還在簽署中，不能改出租人與承租人。請先撤回不動產說明書',
  completed: '出租人與承租人已簽署不動產說明書，不能換人。要換人時請放棄案件，再重新擬約',
};

export interface DraftSpecOptions {
  /** 草稿頁讀到的說明書狀態。有值時承租人留在唯讀區。 */
  tenantLock?: TenantLock | null;
}

export interface SectionSpec {
  id: string;
  title: string;
  fields: FieldSpec[];
}

export interface ReadoutRow {
  id: string;
  label: string;
  value: string;
  match?: readonly string[];
  /** 缺項連結要去的錨點。沒有時連到這一列自己（#1282：由指派帶入的當事人，缺項連到執業人員簽章區）。 */
  anchor?: string;
}

export interface ReadoutSpec {
  id: string;
  title: string;
  note?: string;
  rows: ReadoutRow[];
  /** 委託人還有事沒做完（聯絡資料、電子通知的選擇）：區塊內放「通知委託人」（#1321）。代辦帳號與草稿以外沒有。 */
  remindMandator?: boolean;
}

export interface DraftSpec {
  readouts: ReadoutSpec[];
  sections: SectionSpec[];
}

type Fields = Record<string, unknown>;

export const anchorId = (path: readonly string[]): string => `f-${path.join('-')}`;
export const REVIEW_ANCHOR = 'f-review-delivery';
/** 承租人 Email 欄位的錨點（#1281）。 */
export const TENANT_EMAIL_ANCHOR = anchorId(['tenantEmail']);
/** 簽署區（簽名框與 PDF 預覽）的錨點（#950）。簽名框的缺項連結帶到這裡。 */
export const SIGNATURE_ANCHOR = 'signature-area';
/** 執業人員簽章區（指派執業主體、執業人員與當事人簽署人，#1282）的錨點。執業人員相關的缺項連結帶到這裡。 */
export const PRACTITIONER_ANCHOR = 'practitioner-area';

/** 執業人員簽章區的名稱。唯讀區的說明用它指出當事人在哪裡選。 */
export const PRACTITIONER_AREA_TITLE = '執業人員簽章';

/**
 * 由簽章區選的「當事人簽署人」帶入姓名與 Email 的當事人（#1282）。依分流條件的執業人員席位判定，
 * 和指派 API 補當事人欄位用同一個函式（entityPartyRoles）。
 */
function assignedPartyRoles(contract: Contract): ContractPartyRole[] {
  const routing = evaluateRouting((contract.fields as { routing?: unknown }).routing, contract.contract_type);
  return routing.ok ? entityPartyRoles(routing.plan) : [];
}

const field = (path: string[], label: string, kind: FieldKind, extra: Partial<FieldSpec> = {}): FieldSpec => ({ id: anchorId(path), path, label, kind, ...extra });

export const getAt = (fields: Fields, path: readonly string[]): unknown => path.reduce<unknown>((value, key) => (value as Fields | null | undefined)?.[key], fields);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const filled = (value: string): string => (value.trim() === '' ? '尚未填寫' : value);

/** 業者在草稿頁看到的委託人電子通知選擇（#1321）：唯讀，寫明選了什麼、什麼時候選；還沒選寫在等委託人。 */
export const MANDATOR_NOTICE_READOUT = {
  pending: '尚未選擇，等委託人在自己的案件頁選',
  proxy: '不適用：委託人是代辦帳號，收不到平台的信，契約寫以郵寄通知',
  choice: (email: boolean, platform: boolean) => `電子郵件信箱：${email ? '同意' : '不同意'}；平台站內通知：${platform ? '同意' : '不同意'}`,
  chosenAtLabel: '委託人選擇的時間',
} as const;

/** 草稿還在等委託人：三個聯絡資料沒填完，或電子通知還沒選。代辦帳號沒有人能登入，不算。 */
function mandatorStillPending(contract: Contract): boolean {
  const f = contract.fields as unknown as ManagementContractFields;
  if (contract.status !== 'draft' || isProxyMandator(f)) return false;
  const contactMissing = MANDATOR_CONTACT_KEYS.some((key) => {
    const v = f.mandatorContact?.[key];
    return typeof v !== 'string' || v.trim() === '';
  });
  return contactMissing || mandatorNoticeState(f) === 'pending';
}

function mandatorNoticeRows(f: ManagementContractFields, row: (key: string, label: string, value: string) => ReadoutRow): ReadoutRow[] {
  const state = mandatorNoticeState(f);
  if (state === 'not_applicable') return [];
  if (state === 'proxy') return [row('mc-notice', MANDATOR_NOTICE_CHOICE_LABEL, MANDATOR_NOTICE_READOUT.proxy)];
  const choice = recordedMandatorChoice(f);
  if (!choice) return [row('mc-notice', MANDATOR_NOTICE_CHOICE_LABEL, MANDATOR_NOTICE_READOUT.pending)];
  return [
    row('mc-notice', MANDATOR_NOTICE_CHOICE_LABEL, MANDATOR_NOTICE_READOUT.choice(choice.email, choice.platform)),
    row('mc-notice-at', MANDATOR_NOTICE_READOUT.chosenAtLabel, formatRecordedAt(choice.chosenAt)),
  ];
}

/** 租賃與轉租的草稿，承租人（乙方）能在草稿填。其他類型與草稿以外的狀態都不能。 */
const tenantEditable = (contract: Contract, lock: TenantLock | null | undefined): boolean => contract.status === 'draft' && !lock && (contract.contract_type === 'lease' || contract.contract_type === 'sublease');

function tenantFields(contract: Contract): FieldSpec[] {
  const [nameLabel, emailLabel] = partyFieldLabels(contract.contract_type, 'party_b');
  // 填的是承租人的資料：autocomplete 用區段名稱，瀏覽器不把操作者自己的姓名與 Email 填進去（做法同加入共同承租人）
  return [
    field(['tenantName'], nameLabel, 'text', { match: [nameLabel], autoComplete: 'section-tenant name' }),
    field(['tenantEmail'], emailLabel, 'email', { match: [emailLabel], autoComplete: 'section-tenant email' }),
  ];
}

function leaseFamilySections(contract: Contract, lock: TenantLock | null | undefined): SectionSpec[] {
  const type = contract.contract_type;
  const fields = contract.fields as unknown as Fields;
  const terms: FieldSpec[] = [
    field(['startDate'], '租期起日', 'date', { match: ['租期起日', '租期起迄'] }),
    field(['endDate'], '租期迄日', 'date', { match: ['租期迄日', '租期起迄', '租期'] }),
  ];
  const money: FieldSpec[] = [
    field(['rent'], '月租金', 'number', { unit: '元', min: 0, match: ['月租金', '租金'] }),
    field(['deposit'], '押金', 'number', { unit: '元', min: 0, hint: '最高不得超過二個月租金。', match: ['押金'], optional: true }),
    field(['payDay'], '每月付款日', 'number', { unit: '日', min: 1, max: 31, optional: true }),
  ];
  const sections: SectionSpec[] = [
    { id: 'term', title: '租賃期間', fields: terms },
    { id: 'money', title: '租金與押金', fields: money },
  ];
  const editable = tenantEditable(contract, lock);
  if (type === 'sublease') {
    const mailing = field(['terms', 'partyB', 'mailingAddress'], SUBLEASE_MAILING_ADDRESS_LABEL, 'text', { match: [SUBLEASE_MAILING_ADDRESS_LABEL] });
    sections.push({ id: 'subtenant', title: '承租人聯絡資料', fields: [...(editable ? tenantFields(contract) : []), mailing] });
  } else if (editable) {
    sections.push({ id: 'tenant', title: '承租人', fields: tenantFields(contract) });
  }
  // 包租業的代表人姓名（#1287）：應記載事項要求記載，登錄沒有這筆資料，由業者填。公司名稱、統一編號與登記證字號由平台帶入，不在這裡
  if (type === 'master_lease' || type === 'sublease') {
    const side = type === 'sublease' ? 'partyA' : 'partyB';
    sections.push({ id: 'operator', title: TERMS.masterLessor, fields: [field(['terms', side, 'representative'], OPERATOR_REPRESENTATIVE_LABEL, 'text', { match: [OPERATOR_REPRESENTATIVE_LABEL] })] });
  }
  // 立約日：範本 v4 一律要填；v5 起只有紙本要填，線上以租賃雙方完成電子簽署之日為簽約日，不顯示這一欄（#1315）
  if (type === 'master_lease' && usesConditionAnnex(contract.fields as never) && requiresContractDate(contract.fields as never, contract.signing_method ?? null)) {
    sections.push({ id: 'contract-date', title: '立約日', fields: [field(['contractDate'], '立約日', 'date', { match: ['立約日'] })] });
  }
  if (statusAnnexRequired((fields as { routing?: unknown }).routing, type, contract.fields as never)) {
    sections.push({ id: 'status-annex', title: '現況確認附件', fields: [field(['statusAnnex'], '現況確認附件', 'status-annex', { matchPrefix: ['現況確認附件'] })] });
  }
  // 選填：包租與轉租的租賃範圍（#1122）。沒選時條文印「全部」
  if (type === 'master_lease' || type === 'sublease') {
    const part = () => getAt(fields, ['terms', 'scope']) === 'part';
    sections.push({
      id: 'scope',
      title: LEASE_SCOPE_TEXT.card,
      fields: [
        field(['terms', 'scope'], LEASE_SCOPE_TEXT.scopeLabel, 'select', {
          optional: true,
          hint: '沒選時視為租賃住宅全部。',
          options: [
            { value: 'whole', label: LEASE_SCOPE_TEXT.whole },
            { value: 'part', label: LEASE_SCOPE_TEXT.part },
          ],
        }),
        field(['terms', 'scopeNote'], LEASE_SCOPE_TEXT.noteLabel, 'text', { optional: true, hint: LEASE_SCOPE_TEXT.noteHint, visible: part }),
      ],
    });
  }
  // 選填：設備附件。租賃範本 v1 的設備寫在本文，不給編輯；包租與轉租列在租賃標的條
  if (type !== 'lease' || usesEquipmentAnnex(contract.fields as never)) {
    sections.push({ id: 'equipment', title: '設備附件', fields: [field(['equipmentAnnex'], '設備附件', 'equipment-annex', { optional: true, contractId: contract.id })] });
  }
  sections.push({ id: 'extra', title: '其他約定', fields: [field(['extra'], '其他約定事項', 'textarea', { optional: true, hint: '沒有請留空。' })] });
  return sections;
}

const FEE_MODE_OPTIONS: FieldOption[] = [
  { value: 'monthly_fixed', label: '每月固定金額' },
  { value: 'rent_percentage', label: '租金的百分比' },
];

function managementSections(contract: Contract, items: readonly MandateItem[]): SectionSpec[] {
  const fields = contract.fields as unknown as Fields;
  const sections: SectionSpec[] = [
    {
      id: 'term',
      title: '委託期間與報酬',
      fields: [
        field(['termStart'], '委託期間起日', 'date', { match: ['委託期間起日'] }),
        field(['termEnd'], '委託期間迄日', 'date', { match: ['委託期間迄日'] }),
        field(['feeMode'], '報酬約定', 'select', { options: FEE_MODE_OPTIONS, match: ['報酬約定'] }),
        field(['feeValue'], '報酬金額', 'number', { min: 0, unit: '元或百分比', match: ['報酬金額'] }),
      ],
    },
  ];
  if (!usesManagementNotice(contract.fields as never)) {
    sections.push({ id: 'extra', title: '其他約定', fields: [field(['extra'], '其他約定事項', 'textarea', { optional: true })] });
    return sections;
  }
  const methods = (getAt(fields, ['managementTerms', 'feePayMethods']) as string[] | undefined) ?? [];
  const optional = (getAt(fields, ['managementTerms', 'optionalItems']) as string[] | undefined) ?? [];
  const t = (key: string) => ['managementTerms', key];
  sections.push(
    {
      id: 'fee-payment',
      title: '報酬的給付',
      fields: [
        field(t('feePeriodMonths'), '報酬給付週期', 'number', { unit: '個月', min: 1, hint: FEE_PERIOD_HINT, match: ['報酬給付週期'] }),
        field(t('feePayDay'), '每期給付日', 'number', { unit: '日', min: 1, max: 31, match: ['報酬給付日'] }),
        field(t('feePayMethods'), '報酬給付方式', 'checks', { options: MANAGEMENT_FEE_PAY_METHODS.map((m) => ({ value: m, label: FEE_PAY_METHOD_LABELS[m] })), match: ['報酬給付方式'] }),
        field(t('feeBankName'), '轉帳的金融機構', 'text', { match: ['報酬轉帳的金融機構'], visible: () => methods.includes('transfer') }),
        field(t('feeAccountName'), '轉帳的戶名', 'text', { match: ['報酬轉帳的戶名'], visible: () => methods.includes('transfer') }),
        field(t('feeAccountNo'), '轉帳的帳號', 'text', { match: ['報酬轉帳的帳號'], visible: () => methods.includes('transfer') }),
        field(t('feeOtherNote'), '其他給付方式', 'text', { match: ['報酬給付方式（其他）', '報酬給付方式（其他）'], visible: () => methods.includes('other') }),
      ],
    },
    {
      id: 'items',
      title: '委託管理項目',
      fields: [
        field(t('optionalItems'), '選配項目', 'checks', {
          options: MANAGEMENT_OPTIONAL_ITEM_CODES.map((code) => ({ value: code, label: MANAGEMENT_OPTIONAL_ITEMS[code] })),
          hint: `${ITEMS_HINT.optional}${ITEMS_HINT.derivedScope}`,
          optional: true,
          match: ['委託標的清單'],
          matchPrefix: items.map((i) => `${i.propertyName}的委託範圍與委託管理項目不一致`),
        }),
      ],
    },
    {
      id: 'delivery',
      title: '催收與交付',
      fields: [
        field(t('dunningDays'), '繳款期限屆滿後幾日內催收', 'number', { unit: '日', min: 1, match: ['催收租金的期限日數'] }),
        field(t('deliveryDays'), '代收款項後幾日內交付', 'number', {
          unit: '日',
          min: 1,
          max: MAX_DELIVERY_DAYS,
          hint: `不得超過 ${MAX_DELIVERY_DAYS} 日。`,
          match: ['交付代收款項的期限日數'],
          visible: () => optional.includes('rent_collection') || optional.includes('deposit_collection'),
        }),
        field(t('rentDeliveryNote'), '收取租金的交付方式', 'text', { match: ['收取租金的交付方式'], visible: () => optional.includes('rent_collection') }),
        field(t('depositDeliveryNote'), '收取押金的交付方式', 'text', { match: ['收取押金的交付方式'], visible: () => optional.includes('deposit_collection') }),
      ],
    },
    {
      id: 'mandatary',
      title: '受託人與管理人員',
      fields: [
        field(['mandatary', 'representative'], '受託人代表人姓名', 'text', { match: ['受託人代表人姓名'] }),
        field(['mandatary', 'registeredAddress'], '受託人營業地址', 'text', { match: ['受託人營業地址'] }),
        field(['mandatary', 'phone'], '受託人聯絡電話', 'text', { match: ['受託人聯絡電話'] }),
        field(['manager', 'mailingAddress'], '管理人員通訊地址', 'text', { match: ['租賃住宅管理人員通訊地址'] }),
        field(['manager', 'phone'], '管理人員聯絡電話', 'text', { match: ['租賃住宅管理人員聯絡電話'] }),
      ],
    },
  );
  for (const item of items) {
    const p = (key: string) => ['units', item.propertyId, key];
    const name = item.propertyName;
    const hasEncumbrance = getAt(fields, p('hasEncumbrance'));
    const range = getAt(fields, p('range'));
    const hasParking = getAt(fields, p('hasParking'));
    // 範本 v5（#1313）起，地號、專有部分面積、主建物與車位有無必填；v4 以下條文印「未填」，維持選填
    const closed = closesManagementBlanks(contract.fields as never);
    const markField = (key: string, label: string, kind: FieldKind, extra: Partial<FieldSpec>): FieldSpec => field(p(key), label, kind, { ...(closed ? {} : { optional: true }), ...extra });
    sections.push({
      id: `unit-${item.propertyId}`,
      title: `租賃單位：${name}`,
      fields: [
        markField('lotNo', '基地坐落地號', 'text', { hint: '例：信義段一小段 45 地號。', match: [`${name}的基地坐落地號`] }),
        markField('totalArea', '專有部分面積共計', 'number', {
          unit: '平方公尺',
          min: 0,
          hint: '專有部分的主建物、附屬建物加共有部分持分的面積合計。',
          match: [`${name}的專有部分面積共計`],
          matchPrefix: [`${name}的專有部分面積共計（`],
        }),
        markField('mainBuilding', '主建物面積與用途', 'text', { hint: '例：五層 45.5 平方公尺，用途住家。', match: [`${name}的主建物面積與用途`] }),
        field(p('accessoryBuilding'), '附屬建物用途與面積', 'text', { optional: true, hint: closed ? '沒有請留空，條文印「無」。' : '沒有請填「無」。' }),
        field(p('commonPart'), '共有部分建號、權利範圍與持分面積', 'text', { optional: true, hint: closed ? '沒有請留空，條文印「無」。' : '沒有請填「無」。' }),
        markField('hasParking', '有無車位', 'bool', { match: [`${name}有無車位`] }),
        markField('parkingCars', '汽車停車位數', 'number', {
          unit: '個',
          min: 0,
          match: [`${name}的汽車停車位數`, `${name}選了有車位，汽車與機車車位數不可都是 0`],
          matchPrefix: [`${name}的汽車停車位數（`],
          visible: () => hasParking === true,
        }),
        markField('parkingMotorcycles', '機車停車位數', 'number', {
          unit: '個',
          min: 0,
          match: [`${name}的機車停車位數`],
          matchPrefix: [`${name}的機車停車位數（`],
          visible: () => hasParking === true,
        }),
        field(p('hasEncumbrance'), '有無設定他項權利', 'bool', { match: [`${name}有無設定他項權利`] }),
        field(p('encumbranceKinds'), '他項權利的種類', 'text', { match: [`${name}的他項權利種類`], visible: () => hasEncumbrance === true }),
        field(p('hasSeizure'), '有無查封登記', 'bool', { match: [`${name}有無查封登記`] }),
        field(p('range'), '委託管理的範圍', 'select', {
          options: [
            { value: 'whole', label: UNIT_RANGE_LABELS.whole },
            { value: 'part', label: UNIT_RANGE_LABELS.part },
          ],
          match: [`${name}的委託管理範圍（全部或一部）`],
        }),
        field(p('rangeNote'), '一部的範圍說明', 'text', { hint: UNIT_RANGE_NOTE_HINT, match: [`${name}的委託管理範圍說明`], visible: () => range === 'part' }),
      ],
    });
  }
  // 委託人的同意由委託人本人在自己的案件頁選（#1321），業者在這裡只選受託人的部分，委託人的選擇列在「委託人填寫的資料」
  const consent = (who: 'mandatary', way: 'email' | 'platform') =>
    field(['managementTerms', 'electronicNotice', who, way], `${TERMS[who]}同意以${way === 'email' ? '契約記載的電子郵件信箱' : '平台站內通知'}作為書面通知`, 'check', { optional: true });
  sections.push(
    {
      id: 'notice',
      title: '電子通知與審閱日數',
      fields: [
        consent('mandatary', 'email'),
        consent('mandatary', 'platform'),
        field(['managementTerms', 'reviewDays'], '審閱日數', 'number', { unit: '日', min: 3, optional: true, hint: '至少 3 日。沒填時條文印 3 日。受託人沒有勾選的電子通知，條文印「不同意」。', match: ['審閱日數'] }),
      ],
    },
    {
      id: 'status-annex',
      title: '委託管理標的現況確認書',
      // max 是備註的字數上限：範本 v5 起 200 字，之前 30 字（#1313）
      fields: [field(['statusAnnex'], '現況確認書', 'status-annex', { matchPrefix: ['現況確認書'], max: statusAnnexNoteMax('management', contract.fields as never), recordedNeedsContent: closesManagementBlanks(contract.fields as never) })],
    },
    { id: 'extra', title: '其他約定', fields: [field(['extra'], '其他約定事項', 'textarea', { optional: true, hint: '沒有請留空。內容不得記載公告的不得記載事項。' })] },
  );
  return sections;
}

const LETTING_SELECTS: Record<string, FieldOption[]> = {
  'condition.kind': [
    { value: 'owner_occupied', label: '自住' },
    { value: 'vacant', label: '空屋' },
    { value: 'tenanted', label: '有承租人' },
    { value: 'other', label: '其他' },
  ],
  paymentMethod: [
    { value: 'cash', label: '現金' },
    { value: 'bill', label: '繳款單' },
    { value: 'other', label: '其他' },
  ],
  subletting: [
    { value: 'allowed', label: '得轉租' },
    { value: 'not_allowed', label: '不得轉租' },
  ],
  mandatorSubleasing: [
    { value: 'none', label: '否（屋主自己的房屋）' },
    { value: 'whole', label: '是，轉租全部' },
    { value: 'part', label: '是，轉租一部' },
  ],
  depositCollection: [
    { value: 'agreed', label: '授權' },
    { value: 'not_agreed', label: '不授權' },
  ],
  advertising: [
    { value: 'agreed', label: '同意' },
    { value: 'not_agreed', label: '不同意' },
  ],
  dispute: [
    { value: 'court', label: '法院訴訟' },
    { value: 'arbitration', label: '仲裁' },
  ],
};

function lettingSections(contract: Contract): SectionSpec[] {
  const f = contract.fields as unknown as LettingMandateFields;
  const defs = new Map(LETTING_MANDATE_FIELDS.map((d) => [d.key, d]));
  const make = (key: string, kind: FieldKind, extra: Partial<FieldSpec> = {}): FieldSpec => {
    const def = defs.get(key);
    const path = key.split('.');
    return field(path, def?.label ?? key, kind, {
      hint: def?.hint,
      match: def ? [def.label] : [],
      optional: !def?.required,
      ...(LETTING_SELECTS[key] ? { options: LETTING_SELECTS[key] } : {}),
      ...extra,
    });
  };
  const tenanted = () => f.condition.kind === 'tenanted';
  const parked = () => !!f.parking;
  const parkingField = (key: keyof NonNullable<LettingMandateFields['parking']>, label: string, kind: FieldKind, options?: FieldOption[]) =>
    field(['parking', key], label, kind, { optional: true, visible: parked, ...(options ? { options } : {}) });
  return [
    { id: 'mandator', title: '委託人聯絡資料', fields: [make('mandatorContact.phone', 'text'), make('mandatorContact.mailingAddress', 'text'), make('mandatorContact.registeredAddress', 'text')] },
    {
      id: 'mandatary',
      title: '受託人與經紀人',
      fields: [
        make('mandatary.phone', 'text'),
        make('mandatary.mailingAddress', 'text'),
        make('mandatary.registeredAddress', 'text'),
        make('mandatary.representative', 'text'),
        make('broker.phone', 'text'),
        make('broker.mailingAddress', 'text'),
        make('broker.registeredAddress', 'text'),
      ],
    },
    {
      id: 'property',
      title: '房屋標示',
      fields: [
        make('property.owners', 'text'),
        make('property.address', 'text'),
        make('property.completedOn', 'date'),
        make('property.mainArea', 'number', { min: 0 }),
        make('property.annexArea', 'number', { min: 0 }),
        make('property.sharedArea', 'number', { min: 0 }),
        make('property.buildingNo', 'text'),
        make('property.rightsScope', 'text'),
        make('property.sharedBuildingNo', 'text'),
        make('property.sharedRightsScope', 'text'),
        make('property.encumbrance', 'text'),
        make('property.occupancy', 'text'),
        make('property.note', 'text'),
      ],
    },
    {
      id: 'use',
      title: '使用範圍與房屋現況',
      fields: [
        field(['use', 'wholeHouse'], '使用整間房屋', 'check', { match: ['使用範圍'], optional: true }),
        field(['use', 'floor'], '使用樓層', 'text', { optional: true, visible: () => !f.use.wholeHouse }),
        field(['use', 'rooms'], '使用房間數', 'text', { optional: true, visible: () => !f.use.wholeHouse }),
        field(['use', 'roomNo'], '房間編號', 'text', { optional: true, visible: () => !f.use.wholeHouse }),
        field(['use', 'other'], '其他使用範圍', 'text', { optional: true }),
        field(['parking'], '有車位', 'presence', { optional: true }),
        parkingField('position', '車位位置', 'select', [
          { value: 'above', label: '地上' },
          { value: 'surface', label: '地面' },
          { value: 'under', label: '地下' },
        ]),
        parkingField('level', '車位樓層', 'text'),
        parkingField('number', '車位編號', 'text'),
        parkingField('access', '進出方式', 'select', [
          { value: 'ramp', label: '坡道式' },
          { value: 'lift', label: '升降式' },
        ]),
        parkingField('accessLevel', '進出的樓層', 'text'),
        parkingField('kind', '車位型式', 'select', [
          { value: 'flat', label: '平面式' },
          { value: 'mechanical', label: '機械式' },
        ]),
        field(['use', 'parking'], '車位的使用範圍', 'select', {
          // 有車位時送簽前必填（lettingMandateIssues），所以不標選填
          visible: parked,
          match: ['請選車位的使用範圍'],
          options: [
            { value: 'whole', label: '全部' },
            { value: 'part_time', label: '只在日間或夜間' },
          ],
        }),
        field(['use', 'parkingTime'], '車位的使用時間', 'text', { visible: () => parked() && f.use.parking === 'part_time', match: ['請填車位的使用時間'] }),
        make('condition.kind', 'select'),
        make('condition.tenantName', 'text', { visible: tenanted }),
        make('condition.tenancyEnd', 'date', { visible: tenanted }),
        make('condition.note', 'text', { visible: () => f.condition.kind === 'other' }),
      ],
    },
    { id: 'equipment', title: '附屬設備', fields: [field(['equipment'], '附屬設備', 'items', { optional: true })] },
    {
      id: 'term',
      title: '委託期間與租金條件',
      fields: [
        make('termStart', 'date'),
        make('termEnd', 'date'),
        make('rent', 'number', { unit: '元', min: 0 }),
        make('collectEvery', 'period'),
        make('paymentMethod', 'select'),
        make('paymentNote', 'text', { visible: () => f.paymentMethod === 'other' }),
        make('deposit', 'number', { unit: '元', min: 0 }),
        make('keyMoney.amount', 'number', { unit: '元', min: 0, hint: '擔保金與押租金合計不得超過二個月租金。不收時留空。', match: ['押租金金額'] }),
        make('keyMoney.extraRent', 'bool', { visible: () => f.keyMoney !== null, match: ['是否另收租金'] }),
        make('purpose', 'text'),
        make('subletting', 'select'),
        make('leaseTerm', 'period'),
        make('otherTerms', 'textarea'),
      ],
    },
    {
      id: 'fee',
      title: '服務報酬與其他約定',
      fields: [
        make('feeMonths', 'number', { unit: '個月租金', min: 0, hint: LETTING_FEE_CAP_HINT }),
        make('feeOnSigningPercent', 'number', { unit: '%', min: 0, max: 100, visible: () => f.feeMonths !== 0 }),
        make('feeOnDeliveryPercent', 'number', { unit: '%', min: 0, max: 100, visible: () => f.feeMonths !== 0 }),
        make('exclusive', 'check'),
        make('mandatorSubleasing', 'select'),
        make('handoverItems', 'textarea'),
        make('depositCollection', 'select'),
        make('forfeitedDepositPercent', 'number', { unit: '%', min: 0, max: 100 }),
        make('advertising', 'select'),
        make('dispute', 'select'),
      ],
    },
  ];
}

function readoutsOf(contract: Contract, items: readonly MandateItem[] | null, lock: TenantLock | null | undefined): ReadoutSpec[] {
  const type = contract.contract_type;
  const def = contractTypeDefinition(type);
  const a = partyOf(contract, 'party_a');
  const b = partyOf(contract, 'party_b');
  const [aName, aEmail] = partyFieldLabels(type, 'party_a');
  const [bName, bEmail] = partyFieldLabels(type, 'party_b');
  const row = (key: string, label: string, value: string, match: string[] = [label], anchor?: string): ReadoutRow => ({ id: `r-${key}`, label, value: filled(value), match, ...(anchor ? { anchor } : {}) });
  // 由簽章區帶入的當事人：缺項連到簽章區；Email 是簽署人的真實 Email，畫面不顯示，只說有沒有帶入（#1282）
  const assigned = assignedPartyRoles(contract);
  const party = (role: ContractPartyRole, p: { name: string; email: string }, names: readonly [string, string], title: string): ReadoutRow[] => {
    const anchor = assigned.includes(role) ? PRACTITIONER_ANCHOR : undefined;
    const prefix = role === 'party_a' ? 'a' : 'b';
    const rows = [row(`${prefix}-name`, title, p.name, [names[0]], anchor), row(`${prefix}-email`, `${title} Email`, anchor && p.email.trim() !== '' ? '已由系統帶入' : p.email, [names[1]], anchor)];
    // 執業主體那一方的名稱是公司的登記名稱，簽署的人另列（#1287）。簽署人姓名是所選簽署人帳號的顯示名稱
    const signatory = signatoryNameOf(contract, role);
    return signatory === undefined ? rows : [...rows, row(`${prefix}-signatory`, `${title}的簽署人`, signatory, [`${title}的簽署人`], anchor)];
  };
  const partyA = party('party_a', a, [aName, aEmail], def.labels.partyA);
  const partyB = party('party_b', b, [bName, bEmail], def.labels.partyB);
  // 委託租賃的受託人：名稱取自公司登錄（每次存檔與改派都重新帶入），只有 Email 來自所選的當事人簽署人
  const originOf = (role: ContractPartyRole, label: string): string => {
    if (!assigned.includes(role)) return `${label}由建立案件時帶入`;
    if (type === 'letting_mandate' && role === 'party_b') return `${label}的名稱取自公司登錄，Email 由${PRACTITIONER_AREA_TITLE}區選的當事人簽署人帶入`;
    return `${label}由${PRACTITIONER_AREA_TITLE}區選的當事人簽署人帶入`;
  };
  // 承租人能在草稿填的類型：唯讀區只剩甲方，說明寫明承租人在哪裡填（#1281）
  const editable = tenantEditable(contract, lock);
  const readouts: ReadoutSpec[] = [
    {
      id: 'parties',
      title: '當事人',
      note: editable
        ? `${originOf('party_a', def.labels.partyA)}，草稿不能修改。${def.labels.partyB}請在下方填寫。`
        : contract.status !== 'draft'
          ? '合約已離開草稿，當事人不能修改。'
          : lock
            ? `${originOf('party_a', def.labels.partyA)}，草稿不能修改。${def.labels.partyB}也不能在這裡改：${TENANT_LOCK_TEXT[lock]}。`
            : assigned.length > 0
              ? `${originOf('party_a', def.labels.partyA)}，${originOf('party_b', def.labels.partyB)}，草稿不能在這裡修改。`
              : '當事人由建立案件時帶入，草稿不能修改。',
      rows: editable ? partyA : [...partyA, ...partyB],
    },
  ];
  const fields = contract.fields as unknown as Fields;
  if (type === 'management') {
    const g = (path: string[]) => text(getAt(fields, path));
    readouts.push(
      {
        id: 'mandator-contact',
        title: '委託人填寫的資料',
        note: MANDATOR_CONTACT_STATUS.readonlyHint,
        remindMandator: mandatorStillPending(contract),
        rows: [
          row('mc-reg', '委託人戶籍地址', g(['mandatorContact', 'registeredAddress'])),
          row('mc-mail', '委託人通訊地址', g(['mandatorContact', 'mailingAddress'])),
          row('mc-phone', '委託人聯絡電話', g(['mandatorContact', 'phone'])),
          ...mandatorNoticeRows(contract.fields as unknown as ManagementContractFields, row),
        ],
      },
      {
        id: 'platform',
        title: '由平台帶入的資料',
        note: '這些欄位依登錄資料與已核對的所有權部帶入，不能在這裡改。',
        rows: [
          row('p-entity', '受託人公司名稱', g(['mandatary', 'entityName'])),
          row('p-tax', '受託人統一編號', g(['mandatary', 'taxId'])),
          row('p-license', '受託人登記證字號', g(['mandatary', 'licenseNo'])),
          row('p-mname', '租賃住宅管理人員姓名', g(['manager', 'name'])),
          row('p-mcert', '租賃住宅管理人員證書字號', g(['manager', 'certificateNo'])),
          // 管理人員的 Email 取自登錄與帳號，畫面不顯示，只說有沒有帶入（#1282）
          row('p-memail', '租賃住宅管理人員電子郵件信箱', g(['manager', 'email']) ? '已由系統帶入' : ''),
          ...(items ?? []).flatMap((i) => [
            row(`p-${i.propertyId}-b`, `${i.propertyName}的建號`, g(['units', i.propertyId, 'buildingNo']), [`${i.propertyName}的建號（平台核對後帶入）`]),
            row(`p-${i.propertyId}-r`, `${i.propertyName}的權利範圍`, getAt(fields, ['units', i.propertyId, 'rightsScope']) ? '已帶入' : '', [`${i.propertyName}的權利範圍（平台核對後帶入）`]),
          ]),
        ],
      },
    );
  }
  if (type === 'letting_mandate') {
    const g = (path: string[]) => text(getAt(fields, path));
    readouts.push({
      id: 'platform',
      title: '由平台帶入的資料',
      note: '這些欄位依登錄資料帶入，不能在這裡改。',
      rows: [
        row('p-tax', '受託人統一編號', g(['mandatary', 'taxId']), ['受託人統一編號']),
        row('p-broker', '經紀人姓名', g(['broker', 'name']), ['經紀人姓名']),
        row('p-cert', '經紀人證書字號', g(['broker', 'certificateNo']), ['經紀人證書字號']),
      ],
    });
  }
  if (type === 'sublease') {
    const start = text(getAt(fields, ['masterLeaseStart']));
    const end = text(getAt(fields, ['masterLeaseEnd']));
    if (start && end) readouts.push({ id: 'master-term', title: '包租契約的租賃期間', note: '轉租期間不得逾包租期間，由包租案件帶入，不能修改。', rows: [row('ml', '包租期間', `${start} 至 ${end}`)] });
  }
  return readouts;
}

/** 這份草稿要顯示的區塊與欄位。委託管理合約要帶委託標的清單；其他類型傳 null。 */
export function buildDraftSpec(contract: Contract, items: readonly MandateItem[] | null, options: DraftSpecOptions = {}): DraftSpec {
  const type = contract.contract_type;
  let sections: SectionSpec[];
  if (type === 'management') sections = managementSections(contract, items ?? []);
  else if (type === 'letting_mandate') sections = lettingSections(contract);
  else sections = leaseFamilySections(contract, options.tenantLock);
  // 審閱期：租賃、轉租、委託管理受閘門管，包租不套審閱期（#910），交付日選填。是否受管用 reviewGateApplies，和送簽 API 同一個函式（#1164）
  const gated = reviewGateApplies(type);
  sections.push({
    id: 'review',
    title: '審閱期',
    fields: [
      {
        id: REVIEW_ANCHOR,
        path: ['__review_delivered_on'],
        label: '交付契約全文的日期',
        kind: 'date',
        optional: !gated,
        // 滿三日的規則只擋線上送簽，還沒選簽署方式時不寫（#1137）
        hint: gated ? `把契約全文交給對方的日期，不得晚於今天。${contract.signing_method ? REVIEW_DELIVERY_TEXT.gateRule : ''}改動合約內容後交付日會清空，要重新記錄。` : REVIEW_DELIVERY_TEXT.optionalNote,
      },
    ],
  });
  return { readouts: readoutsOf(contract, items, options.tenantLock), sections };
}

export const specFields = (spec: DraftSpec): FieldSpec[] => spec.sections.flatMap((s) => s.fields);

const stripNote = (label: string): string => label.replace(/（[^（）]*）$/, '');

/** 缺漏項的文字去掉「還沒填」。 */
const labelOfBlocker = (blocker: string): string => (blocker.endsWith('還沒填') ? blocker.slice(0, -3) : blocker);

/** 包租契約書附件一、附件三的缺漏項在自己的頁面填。 */
export function annexKindOfBlocker(blocker: string): 'condition' | 'repair' | null {
  if (blocker.startsWith('附件三')) return 'repair';
  if (/^現況確認書(第 \d+ 項|請填)/.test(blocker)) return 'condition';
  return null;
}

/**
 * 送簽前缺漏項對應的欄位錨點（沒有 `#`）。對不上回 null。
 * 委託租賃的檢核訊息不是欄位標籤，用 lettingMandateIssues 的鍵對回欄位。
 */
export function blockerAnchor(contract: Contract, items: readonly MandateItem[] | null, blocker: string, options: DraftSpecOptions = {}): string | null {
  const label = labelOfBlocker(blocker);
  const spec = buildDraftSpec(contract, items, options);
  const labels = [label, stripNote(label)];
  for (const f of specFields(spec)) {
    if (f.match?.some((m) => labels.includes(m)) || f.matchPrefix?.some((p) => label.startsWith(p))) return f.id;
  }
  for (const r of spec.readouts) for (const row of r.rows) if (row.match?.some((m) => labels.includes(m))) return row.anchor ?? row.id;
  if (contract.contract_type === 'letting_mandate') {
    const issue = lettingMandateIssues(contract.fields as unknown as LettingMandateFields).find((i) => i.message === label);
    if (issue) {
      const key = issue.key;
      const hit = specFields(spec).find((f) => f.path.join('.') === key) ?? specFields(spec).find((f) => f.path.join('.').startsWith(`${key}.`));
      if (hit) return hit.id;
    }
  }
  return null;
}
