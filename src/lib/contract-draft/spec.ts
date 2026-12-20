import { contractTypeDefinition, partyOf, partyFieldLabels } from '../contract-types';
import type { LettingMandateFields } from '../letting-mandate/types';
import { LETTING_FEE_CAP_HINT, LETTING_MANDATE_FIELDS, lettingMandateIssues } from '../letting-mandate/fields';
import { FEE_PAY_METHOD_LABELS, FEE_PERIOD_HINT, ITEMS_HINT, MANDATOR_CONTACT_STATUS, UNIT_RANGE_LABELS, UNIT_RANGE_NOTE_HINT } from '../labels/management-wizard-labels';
import { SUBLEASE_MAILING_ADDRESS_LABEL } from '../labels/lease-family-labels';
import { usesConditionAnnex } from '../master-lease-clauses';
import { MANAGEMENT_OPTIONAL_ITEMS, usesManagementNotice } from '../management-notice';
import { MAX_DELIVERY_DAYS } from '../management-notice-clauses';
import type { MandateItem } from '../mandate-schedule';
import { statusAnnexRequired } from '../status-annex';
import { MANAGEMENT_FEE_PAY_METHODS, MANAGEMENT_OPTIONAL_ITEM_CODES, type Contract } from '../types';

// 草稿續編的欄位清單（#949）。純函式，沒有 I/O：一份草稿合約要顯示哪些區塊、哪些欄位可填、哪些是唯讀。
// 必填集合不在這裡重寫：缺漏的判斷仍是各合約類型的 missingFieldsForSend（和送簽 API 同一組函式）。
// 這裡只回答「缺的那一項，使用者去哪一格填」：欄位的 match 列出送簽前檢核用的標籤。
// 當事人與標的由建立時帶入（#948），草稿不能改，所以只放在唯讀區。平台帶入的與委託人自己填的欄位也是唯讀。

export type FieldKind = 'text' | 'textarea' | 'number' | 'date' | 'select' | 'bool' | 'check' | 'checks' | 'period' | 'status-annex';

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
}

export interface ReadoutSpec {
  id: string;
  title: string;
  note?: string;
  rows: ReadoutRow[];
}

export interface DraftSpec {
  readouts: ReadoutSpec[];
  sections: SectionSpec[];
}

type Fields = Record<string, unknown>;

export const anchorId = (path: readonly string[]): string => `f-${path.join('-')}`;
export const REVIEW_ANCHOR = 'f-review-delivery';
/** 簽署區（簽名框與 PDF 預覽）的錨點（#950）。簽名框的缺項連結帶到這裡。 */
export const SIGNATURE_ANCHOR = 'signature-area';
/** 標的的唯讀區。有它時第一項叫「當事人與標的」。 */
export const SUBJECT_READOUT = 'subject';

const field = (path: string[], label: string, kind: FieldKind, extra: Partial<FieldSpec> = {}): FieldSpec => ({ id: anchorId(path), path, label, kind, ...extra });

export const getAt = (fields: Fields, path: readonly string[]): unknown => path.reduce<unknown>((value, key) => (value as Fields | null | undefined)?.[key], fields);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const filled = (value: string): string => (value.trim() === '' ? '尚未填寫' : value);

function leaseFamilySections(contract: Contract): SectionSpec[] {
  const type = contract.contract_type;
  const fields = contract.fields as unknown as Fields;
  const terms: FieldSpec[] = [
    field(['startDate'], '租期起日', 'date', { hint: '租賃開始的那一天。', match: ['租期起日', '租期起迄'] }),
    field(['endDate'], '租期迄日', 'date', { hint: '租賃結束的那一天，不得早於起日。租期不得少於三十日。', match: ['租期迄日', '租期起迄', '租期'] }),
  ];
  const money: FieldSpec[] = [
    field(['rent'], '月租金', 'number', { unit: '元', min: 0, hint: '每個月收的租金，填新臺幣金額，不加逗號，例如 28000。', match: ['月租金', '租金'] }),
    field(['deposit'], '押金', 'number', { unit: '元', min: 0, hint: '填新臺幣金額，例如 56000。最高不得超過二個月租金。', match: ['押金'], optional: true }),
    field(['payDay'], '每月付款日', 'number', { unit: '日', min: 1, max: 31, hint: '每個月付租金的日期，填 1 到 31，例如 5。', optional: true }),
  ];
  const sections: SectionSpec[] = [
    { id: 'term', title: '租賃期間', fields: terms },
    { id: 'money', title: '租金與押金', fields: money },
  ];
  if (type === 'sublease') {
    sections.push({ id: 'subtenant', title: '承租人聯絡資料', fields: [field(['terms', 'partyB', 'mailingAddress'], SUBLEASE_MAILING_ADDRESS_LABEL, 'text', { hint: '收信的地址，寫到門牌與樓層。', match: [SUBLEASE_MAILING_ADDRESS_LABEL] })] });
  }
  if (type === 'master_lease' && usesConditionAnnex(contract.fields as never)) {
    sections.push({ id: 'contract-date', title: '立約日', fields: [field(['contractDate'], '立約日', 'date', { hint: '雙方訂立這份合約的日期。', match: ['立約日'] })] });
  }
  if (statusAnnexRequired((fields as { routing?: unknown }).routing, type, contract.fields as never)) {
    sections.push({ id: 'status-annex', title: '現況確認附件', fields: [field(['statusAnnex'], '現況確認附件', 'status-annex', { hint: STATUS_ANNEX_HINT, matchPrefix: ['現況確認附件'] })] });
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
        field(['termStart'], '委託期間起日', 'date', { hint: '委託管理開始的那一天。', match: ['委託期間起日'] }),
        field(['termEnd'], '委託期間迄日', 'date', { hint: '委託管理結束的那一天，不得早於起日。', match: ['委託期間迄日'] }),
        field(['feeMode'], '報酬約定', 'select', { options: FEE_MODE_OPTIONS, hint: '選每月收固定的金額，或按租金的百分比計算。', match: ['報酬約定'] }),
        field(['feeValue'], '報酬金額', 'number', { min: 0, unit: '元或百分比', hint: '每月固定金額填新臺幣金額，例如 2000。租金的百分比填數字，例如 10。', match: ['報酬金額'] }),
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
        field(t('feePayDay'), '每期給付日', 'number', { unit: '日', min: 1, max: 31, hint: '每一期給付報酬的日期，填 1 到 31，例如 10。', match: ['報酬給付日'] }),
        field(t('feePayMethods'), '報酬給付方式', 'checks', { options: MANAGEMENT_FEE_PAY_METHODS.map((m) => ({ value: m, label: FEE_PAY_METHOD_LABELS[m] })), hint: '勾選給付報酬的方式，至少選一種。', match: ['報酬給付方式'] }),
        field(t('feeBankName'), '轉帳的金融機構', 'text', { hint: '寫出銀行與分行，例如臺灣銀行大安分行。', match: ['報酬轉帳的金融機構'], visible: () => methods.includes('transfer') }),
        field(t('feeAccountName'), '轉帳的戶名', 'text', { hint: '和存摺上的寫法相同。', match: ['報酬轉帳的戶名'], visible: () => methods.includes('transfer') }),
        field(t('feeAccountNo'), '轉帳的帳號', 'text', { hint: '填完整的帳號，例如 012345678901。', match: ['報酬轉帳的帳號'], visible: () => methods.includes('transfer') }),
        field(t('feeOtherNote'), '其他給付方式', 'text', { hint: '寫出給付的方式，例如以支票給付。', match: ['報酬給付方式（其他）', '報酬給付方式（其他）'], visible: () => methods.includes('other') }),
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
        field(t('dunningDays'), '繳款期限屆滿後幾日內催收', 'number', { unit: '日', min: 1, hint: '填天數，例如 7。', match: ['催收租金的期限日數'] }),
        field(t('deliveryDays'), '代收款項後幾日內交付', 'number', {
          unit: '日',
          min: 1,
          max: MAX_DELIVERY_DAYS,
          hint: `不得超過 ${MAX_DELIVERY_DAYS} 日。`,
          match: ['交付代收款項的期限日數'],
          visible: () => optional.includes('rent_collection') || optional.includes('deposit_collection'),
        }),
        field(t('rentDeliveryNote'), '收取租金的交付方式', 'text', { hint: '寫出租金交給委託人的方式，例如匯入委託人指定的帳戶。', match: ['收取租金的交付方式'], visible: () => optional.includes('rent_collection') }),
        field(t('depositDeliveryNote'), '收取押金的交付方式', 'text', { hint: '寫出押金交給委託人的方式，例如匯入委託人指定的帳戶。', match: ['收取押金的交付方式'], visible: () => optional.includes('deposit_collection') }),
      ],
    },
    {
      id: 'mandatary',
      title: '受託人與管理人員',
      fields: [
        field(['mandatary', 'representative'], '受託人代表人姓名', 'text', { hint: '公司登記的代表人姓名。', match: ['受託人代表人姓名'] }),
        field(['mandatary', 'registeredAddress'], '受託人營業地址', 'text', { hint: '公司登記的營業地址，寫到門牌與樓層。', match: ['受託人營業地址'] }),
        field(['mandatary', 'phone'], '受託人聯絡電話', 'text', { hint: '市話含區碼，例如 02-2700-0000。', match: ['受託人聯絡電話'] }),
        field(['manager', 'mailingAddress'], '管理人員通訊地址', 'text', { hint: '收信的地址，寫到門牌與樓層。', match: ['租賃住宅管理人員通訊地址'] }),
        field(['manager', 'phone'], '管理人員聯絡電話', 'text', { hint: '例如 0912-345-678。', match: ['租賃住宅管理人員聯絡電話'] }),
      ],
    },
  );
  for (const item of items) {
    const p = (key: string) => ['units', item.propertyId, key];
    const name = item.propertyName;
    const hasEncumbrance = getAt(fields, p('hasEncumbrance'));
    const range = getAt(fields, p('range'));
    sections.push({
      id: `unit-${item.propertyId}`,
      title: `租賃單位：${name}`,
      fields: [
        field(p('hasEncumbrance'), '有無設定他項權利', 'bool', { hint: '依這個租賃單位的登記謄本填，例如設定了抵押權選「是」。', match: [`${name}有無設定他項權利`] }),
        field(p('encumbranceKinds'), '他項權利的種類', 'text', { hint: '寫出種類，例如抵押權。', match: [`${name}的他項權利種類`], visible: () => hasEncumbrance === true }),
        field(p('hasSeizure'), '有無查封登記', 'bool', { hint: '依這個租賃單位的登記謄本填。', match: [`${name}有無查封登記`] }),
        field(p('range'), '委託管理的範圍', 'select', {
          options: [
            { value: 'whole', label: UNIT_RANGE_LABELS.whole },
            { value: 'part', label: UNIT_RANGE_LABELS.part },
          ],
          hint: '整個租賃單位都委託管理選全部，只委託其中一部分選一部。',
          match: [`${name}的委託管理範圍（全部或一部）`],
        }),
        field(p('rangeNote'), '一部的範圍說明', 'text', { hint: UNIT_RANGE_NOTE_HINT, match: [`${name}的委託管理範圍說明`], visible: () => range === 'part' }),
      ],
    });
  }
  sections.push(
    { id: 'status-annex', title: '委託管理標的現況確認書', fields: [field(['statusAnnex'], '現況確認書', 'status-annex', { hint: '每一項選現況，要補充的情形寫在備註。', matchPrefix: ['現況確認書'] })] },
    { id: 'extra', title: '其他約定', fields: [field(['extra'], '其他約定事項', 'textarea', { optional: true, hint: '沒有請留空。內容不得記載公告的不得記載事項。' })] },
  );
  return sections;
}

/** 現況確認附件與現況確認書的填法。 */
const STATUS_ANNEX_HINT = '每一項選現況。有瑕疵的項目要在備註寫明情形。';

/** 委託租賃合約必填欄位的填法。欄位定義（letting-mandate/fields.ts）已有說明的沿用那一句，這裡只補沒有的。 */
const LETTING_HINTS: Record<string, string> = {
  'mandatorContact.phone': '例如 0912-345-678。',
  'mandatorContact.mailingAddress': '收信的地址，寫到門牌與樓層。',
  'mandatorContact.registeredAddress': '寫到門牌與樓層。',
  'mandatary.phone': '市話含區碼，例如 02-2700-0000。',
  'mandatary.mailingAddress': '收信的地址，寫到門牌與樓層。',
  'mandatary.registeredAddress': '公司登記的地址，寫到門牌與樓層。',
  'mandatary.representative': '公司登記的負責人姓名。',
  'property.owners': '依登記謄本填。有多位時用頓號分開。',
  'property.address': '依登記謄本的門牌填，寫到樓層。',
  'property.mainArea': '依登記謄本填，例如 85.5。',
  'condition.kind': '選房屋現在的使用情形。',
  'condition.tenantName': '現在承租這個物件的人的姓名。',
  'condition.tenancyEnd': '現有租約到期的那一天。',
  'condition.note': '寫出現況，例如裝修中。',
  termStart: '委託開始的那一天。',
  termEnd: '委託結束的那一天，不得早於起日。',
  rent: '委託出租的租金，填新臺幣金額，不加逗號，例如 28000。',
  collectEvery: '填數字並選單位，例如每 1 個月收一次填 1、選個月。',
  paymentMethod: '選承租人付租金的方式。',
  paymentNote: '寫出收取的方式，例如匯款。',
  'keyMoney.extraRent': '收押租金以外另外收租金選「是」。',
  purpose: '例如住家。',
  subletting: '選承租人能不能把物件再租給別人。',
  leaseTerm: '填數字並選單位，例如 1 年。',
  feeOnSigningPercent: '填 0 到 100 的數字，和交付房屋時支付的百分比合計必須是 100，例如 50。',
  feeOnDeliveryPercent: '填 0 到 100 的數字，和簽訂租賃契約時支付的百分比合計必須是 100，例如 50。',
  mandatorSubleasing: '委託人把自己承租的物件再出租時，選轉租全部或一部。',
  depositCollection: '選是否授權受託人代收承租人的定金。',
  forfeitedDepositPercent: '填 0 到 100 的數字，例如 50。',
  advertising: '選是否同意受託人張貼這個物件的租賃廣告。',
  dispute: '選發生爭議時的處理方式。',
};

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
      hint: def?.hint ?? LETTING_HINTS[key],
      match: def ? [def.label] : [],
      optional: !def?.required,
      ...(LETTING_SELECTS[key] ? { options: LETTING_SELECTS[key] } : {}),
      ...extra,
    });
  };
  const tenanted = () => f.condition.kind === 'tenanted';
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
        make('condition.kind', 'select'),
        make('condition.tenantName', 'text', { visible: tenanted }),
        make('condition.tenancyEnd', 'date', { visible: tenanted }),
        make('condition.note', 'text', { visible: () => f.condition.kind === 'other' }),
      ],
    },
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

function readoutsOf(contract: Contract, items: readonly MandateItem[] | null): ReadoutSpec[] {
  const type = contract.contract_type;
  const def = contractTypeDefinition(type);
  const a = partyOf(contract, 'party_a');
  const b = partyOf(contract, 'party_b');
  const [aName, aEmail] = partyFieldLabels(type, 'party_a');
  const [bName, bEmail] = partyFieldLabels(type, 'party_b');
  const row = (key: string, label: string, value: string, match: string[] = [label]): ReadoutRow => ({ id: `r-${key}`, label, value: filled(value), match });
  const readouts: ReadoutSpec[] = [
    {
      id: 'parties',
      title: '當事人',
      note: '當事人由建立案件時帶入，草稿不能修改。',
      rows: [
        row('a-name', `${def.labels.partyA}`, a.name, [aName]),
        row('a-email', `${def.labels.partyA} Email`, a.email, [aEmail]),
        row('b-name', `${def.labels.partyB}`, b.name, [bName]),
        row('b-email', `${def.labels.partyB} Email`, b.email, [bEmail]),
      ],
    },
  ];
  const fields = contract.fields as unknown as Fields;
  // 標的：租賃類是建立時選的物件，委託管理是委託標的清單。委託租賃的房屋標示是可填的欄位，不在這裡
  if (type === 'lease' || type === 'master_lease' || type === 'sublease') {
    readouts.push({
      id: SUBJECT_READOUT,
      title: '租賃標的',
      rows: [row('s-name', '名稱', text(getAt(fields, ['propertyName'])), []), row('s-address', '地址', text(getAt(fields, ['propertyAddress'])), [])],
    });
  }
  if (type === 'management' && items && items.length > 0) {
    readouts.push({ id: SUBJECT_READOUT, title: '委託標的清單', rows: items.map((i) => row(`s-${i.propertyId}`, i.propertyName, i.propertyAddress, [])) });
  }
  if (type === 'management') {
    const g = (path: string[]) => text(getAt(fields, path));
    readouts.push(
      {
        id: 'mandator-contact',
        title: '委託人填寫的資料',
        note: MANDATOR_CONTACT_STATUS.readonlyHint,
        rows: [
          row('mc-reg', '委託人戶籍地址', g(['mandatorContact', 'registeredAddress'])),
          row('mc-mail', '委託人通訊地址', g(['mandatorContact', 'mailingAddress'])),
          row('mc-phone', '委託人聯絡電話', g(['mandatorContact', 'phone'])),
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
          row('p-memail', '租賃住宅管理人員電子郵件信箱', g(['manager', 'email'])),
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
export function buildDraftSpec(contract: Contract, items: readonly MandateItem[] | null): DraftSpec {
  const type = contract.contract_type;
  let sections: SectionSpec[];
  if (type === 'management') sections = managementSections(contract, items ?? []);
  else if (type === 'letting_mandate') sections = lettingSections(contract);
  else sections = leaseFamilySections(contract);
  // 審閱期：租賃、轉租、委託管理受閘門管（包租不擋，但也能記錄）
  sections.push({ id: 'review', title: '審閱期', fields: [{ id: REVIEW_ANCHOR, path: ['__review_delivered_on'], label: '交付契約全文的日期', kind: 'date', optional: false, hint: '把契約全文交給對方的日期，不得晚於今天。交付滿三個曆日後才能送簽。改動合約內容後交付日會清空，要重新記錄。' }] });
  return { readouts: readoutsOf(contract, items), sections };
}

export const specFields = (spec: DraftSpec): FieldSpec[] => spec.sections.flatMap((s) => s.fields);

// 項目：續編頁一次只顯示一項（一組欄位），右欄列出全部項目。
// 項目的來源是上面的區塊（sections）：一個區塊一項，欄位少而且相關的區塊併成一項（併法在下面三張表）。
// 前後另有固定的項目：開頭是唯讀的當事人與標的，包租合約範本 v4 起有合約附件，最後是簽署方式與簽名框、確認送簽。
// 步驟的數量與名稱只在這裡決定，畫面與缺項的歸屬（stepIndexOfAnchor）都讀這一份。

export type DraftStepKind = 'readout' | 'fields' | 'annex' | 'signature' | 'confirm';

export interface DraftStep {
  key: string;
  title: string;
  /** 一句話：這一項要做什麼。 */
  intro: string;
  kind: DraftStepKind;
  /** 這一項包含的區塊（DraftSpec.sections 的 id），照顯示順序。只有 fields 有。 */
  sectionIds: string[];
}

interface StepGroup {
  key: string;
  title: string;
  intro: string;
  /** 併進這一項的區塊 id。 */
  sections?: readonly string[];
  /** 併進這一項的區塊 id 開頭（委託管理每個租賃單位一個區塊，id 是 unit-〈物件〉）。 */
  prefix?: string;
}

const EXTRA_GROUP: StepGroup = { key: 'extra', title: '其他約定', intro: '有另外約定的事項才寫，沒有就留空。', sections: ['extra'] };
const REVIEW_GROUP: StepGroup = { key: 'review', title: '審閱期', intro: '記錄把契約全文交給對方的日期。', sections: ['review'] };

/** 租賃、包租、轉租。包租合約範本 v4 起的立約日併進租賃期間。 */
const LEASE_FAMILY_GROUPS: readonly StepGroup[] = [
  { key: 'term', title: '租賃期間', intro: '填這份合約從哪一天租到哪一天。', sections: ['term', 'contract-date'] },
  { key: 'money', title: '租金與押金', intro: '填每個月收多少租金、押金收多少、每個月幾號付。', sections: ['money'] },
  { key: 'subtenant', title: '承租人聯絡資料', intro: '填承租人收信的地址。', sections: ['subtenant'] },
  { key: 'status-annex', title: '現況確認附件', intro: '逐項確認租賃標的交付時的現況。', sections: ['status-annex'] },
  EXTRA_GROUP,
  REVIEW_GROUP,
];

/** 委託管理：十一個以上的區塊併成七項。報酬的給付併進期間與報酬，催收與交付併進委託管理項目，每個租賃單位併成一項。 */
const MANAGEMENT_GROUPS: readonly StepGroup[] = [
  { key: 'term', title: '委託期間與報酬', intro: '填委託管理從哪一天到哪一天、報酬怎麼算、怎麼給付。', sections: ['term', 'fee-payment'] },
  { key: 'items', title: '委託管理項目', intro: '勾選要委託的項目，並填催收與交付代收款項的期限。', sections: ['items', 'delivery'] },
  { key: 'mandatary', title: '受託人與管理人員', intro: '填受託人與租賃住宅管理人員的聯絡資料。', sections: ['mandatary'] },
  { key: 'units', title: '租賃單位的標示', intro: '逐一填每個租賃單位的他項權利、查封登記與委託管理的範圍。', prefix: 'unit-' },
  { key: 'status-annex', title: '委託管理標的現況確認書', intro: '逐項確認委託管理標的的現況。', sections: ['status-annex'] },
  EXTRA_GROUP,
  REVIEW_GROUP,
];

const LETTING_GROUPS: readonly StepGroup[] = [
  { key: 'mandator', title: '委託人聯絡資料', intro: '填委託人的電話與地址。', sections: ['mandator'] },
  { key: 'mandatary', title: '受託人與經紀人', intro: '填受託人與經紀人的電話與地址。', sections: ['mandatary'] },
  { key: 'property', title: '房屋標示', intro: '依登記謄本填房屋的所有權人、地址與面積。', sections: ['property'] },
  { key: 'use', title: '使用範圍與房屋現況', intro: '填委託出租的範圍，以及房屋現在的使用情形。', sections: ['use'] },
  { key: 'term', title: '委託期間與租金條件', intro: '填委託從哪一天到哪一天，以及出租的租金與條件。', sections: ['term'] },
  { key: 'fee', title: '服務報酬與其他約定', intro: '填服務報酬，以及代收定金、廣告與爭議處理的約定。', sections: ['fee'] },
  REVIEW_GROUP,
];

export const STEP_GROUPS: Record<Contract['contract_type'], readonly StepGroup[]> = {
  lease: LEASE_FAMILY_GROUPS,
  master_lease: LEASE_FAMILY_GROUPS,
  sublease: LEASE_FAMILY_GROUPS,
  management: MANAGEMENT_GROUPS,
  letting_mandate: LETTING_GROUPS,
};

export const PARTIES_STEP = 'parties';
export const ANNEX_STEP = 'annex';
export const SIGNATURE_STEP = 'signature';
export const CONFIRM_STEP = 'confirm';

/**
 * 這份合約要完成的項目，照順序。
 * 沒有任何區塊的分組不列（例如租賃合約沒有承租人聯絡資料）。分組表沒涵蓋的區塊各自成一項，排在審閱期之前，不會漏掉。
 */
export function buildDraftSteps(contract: Contract, spec: DraftSpec): DraftStep[] {
  const type = contract.contract_type;
  const ids = spec.sections.map((s) => s.id);
  const taken = new Set<string>();
  const grouped: DraftStep[] = [];
  for (const group of STEP_GROUPS[type]) {
    const sectionIds = ids.filter((id) => !taken.has(id) && (group.sections?.includes(id) || (group.prefix !== undefined && id.startsWith(group.prefix))));
    if (sectionIds.length === 0) continue;
    sectionIds.forEach((id) => taken.add(id));
    // 立約日併進來時，名稱與說明要寫到它
    const withDate = group.key === 'term' && sectionIds.includes('contract-date');
    grouped.push({
      key: group.key,
      title: withDate ? '租賃期間與立約日' : group.title,
      intro: withDate ? '填這份合約從哪一天租到哪一天，以及雙方訂立合約的日期。' : group.intro,
      kind: 'fields',
      sectionIds,
    });
  }
  const rest: DraftStep[] = spec.sections.filter((s) => !taken.has(s.id)).map((s) => ({ key: s.id, title: s.title, intro: `填${s.title}。`, kind: 'fields', sectionIds: [s.id] }));
  const reviewAt = grouped.findIndex((step) => step.key === REVIEW_GROUP.key);
  const before = reviewAt < 0 ? grouped : grouped.slice(0, reviewAt);
  const after = reviewAt < 0 ? [] : grouped.slice(reviewAt);
  const hasSubject = spec.readouts.some((r) => r.id === SUBJECT_READOUT);
  const steps: DraftStep[] = [
    {
      key: PARTIES_STEP,
      title: hasSubject ? '當事人與標的' : '當事人',
      intro: hasSubject ? '核對當事人與標的。這一項的資料不能在這裡修改。' : '核對當事人。這一項的資料不能在這裡修改。',
      kind: 'readout',
      sectionIds: [],
    },
    ...before,
    ...rest,
  ];
  if (type === 'master_lease' && usesConditionAnnex(contract.fields as never)) {
    steps.push({ key: ANNEX_STEP, title: '合約附件', intro: '附件在各自的頁面填寫，填完再回來。', kind: 'annex', sectionIds: [] });
  }
  steps.push(...after, { key: SIGNATURE_STEP, title: '簽署方式與簽名框', intro: '選線上或紙本簽署。線上簽署要替每位簽署人放簽名框。', kind: 'signature', sectionIds: [] });
  // 送簽之後的合約只能看，沒有確認送簽這一項
  if (contract.status === 'draft') steps.push({ key: CONFIRM_STEP, title: '確認送簽', intro: '核對合約與簽署順序，再送簽。', kind: 'confirm', sectionIds: [] });
  return steps;
}

/**
 * 錨點（欄位、唯讀列、簽署區）在第幾項。對不上回 -1。
 * 複合欄位裡的控制項 id 是「欄位 id-選項」，所以也比對開頭；同時符合多個欄位時取最長的。
 */
export function stepIndexOfAnchor(steps: readonly DraftStep[], spec: DraftSpec, anchor: string): number {
  if (anchor === SIGNATURE_ANCHOR) return steps.findIndex((step) => step.kind === 'signature');
  if (spec.readouts.some((r) => r.rows.some((row) => row.id === anchor))) return steps.findIndex((step) => step.kind === 'readout');
  let hit: { sectionId: string; length: number } | null = null;
  for (const section of spec.sections) {
    for (const f of section.fields) {
      if ((anchor === f.id || anchor.startsWith(`${f.id}-`)) && (!hit || f.id.length > hit.length)) hit = { sectionId: section.id, length: f.id.length };
    }
  }
  if (!hit) return -1;
  const sectionId = hit.sectionId;
  return steps.findIndex((step) => step.sectionIds.includes(sectionId));
}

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
export function blockerAnchor(contract: Contract, items: readonly MandateItem[] | null, blocker: string): string | null {
  const label = labelOfBlocker(blocker);
  const spec = buildDraftSpec(contract, items);
  const labels = [label, stripNote(label)];
  // 一個缺項可能對到兩個欄位（例如「租期起迄」對到起日與迄日）：先給還空著的那一個，都填了或都空著給第一個
  const hits = specFields(spec).filter((f) => f.match?.some((m) => labels.includes(m)) || f.matchPrefix?.some((p) => label.startsWith(p)));
  const values = contract.fields as unknown as Fields;
  const blank = (f: FieldSpec) => {
    const value = getAt(values, f.path);
    return value === null || value === undefined || value === '';
  };
  const hit = hits.find(blank) ?? hits[0];
  if (hit) return hit.id;
  for (const r of spec.readouts) for (const row of r.rows) if (row.match?.some((m) => labels.includes(m))) return row.id;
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
