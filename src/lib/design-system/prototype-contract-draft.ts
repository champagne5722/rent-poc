import type { FieldDef, FieldOption, FormGroupDef, FormValues } from '@/components/reui/templates/form-fields';
import { visibleFields } from '@/components/reui/templates/form-fields';
import { fieldId } from '@/components/reui/templates/FormFields';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { partyFieldLabels } from '@/lib/contract-types';
import { LEASE_FEE_ITEM_LABELS } from '@/lib/lease-family-terms';
import { LEASE_SCOPE_TEXT } from '@/lib/labels/lease-family-labels';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import { REVIEW_DELIVERY_TEXT } from '@/lib/labels/review-period-labels';
import { PROTOTYPE_MARK, prototypeShell, viewerOfCase } from './prototype-cases';
import { contractCaseOf, contractDocHref, contractDraftHref, type ContractCase } from './prototype-contract-case';

// 屋主自租的擬約頁原型（#1468、ADR-0119）：住宅租賃契約書的草稿續編，整頁表單的版型（DashboardFormTemplate）。資料全是假的，不讀資料庫、不寫入資料。
// 依據：使用者 2026-12-24「你從列表、詳情，然後簽約跟合約，你先用假資料讓我知道整個東西怎麼走就好，先不用串接。」
// 欄位、選項與擋下訊息的來源（每一組標在 groups 的註解）：
//   正式草稿頁（lib/contract-draft/spec.ts 的租賃欄位、send-blockers.ts 的「〈欄位〉還沒填」、labels 的簽署方式與交付日）
//   #1335 留言 8038353915（雙方要選的項目、法定效果、押金與租期的擋下）
//   #1336 留言 8038410056（租金支付、費用與稅費）
//   #1337 留言 8038469250（標示與當事人）
//   #1338 留言 8038506970（附屬設備、附件一、附件三）
// 協調者 2026-12-24 轉達的假設 (a) 租金只做月繳：畫面上那一欄標「待確認」。
// 租賃標的的地號、登記面積、車位：使用者 2026-12-24 16:08 UTC 決定記在物件上，契約從物件帶入、可以修改（取代先前的假設 (b)）。
// 第一批只做每一組的必填與有擋下條件的欄位，其餘列在回報的「第二批」。

const ID_PREFIX = 'contract-draft';
export const draftFieldId = (name: string) => fieldId(ID_PREFIX, name);
export const PENDING_CONFIRM = '待確認';

const options = (...labels: readonly (readonly [string, string])[]): FieldOption[] => labels.map(([value, label]) => ({ value, label }));
const YES_NO = options(['yes', '有'], ['no', '無']);
const PAYERS = options(['landlord', '由出租人負擔'], ['tenant', '由承租人負擔'], ['other', '其他']);
const isNot = (name: string, value: string) => (v: FormValues) => v[name] !== value;

/** 租期的天數（迄日當天算進去）。日期不完整時是 null。 */
export function termDays(start: string | undefined, end: string | undefined): number | null {
  if (!start || !end) return null;
  const from = Date.parse(`${start}T00:00:00Z`);
  const to = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86_400_000) + 1;
}

// 擋下條件的文字：#1335 留言「三、送簽前擋下的條件」
export const DEPOSIT_OVER_TEXT = '押金最高不得超過二個月租金的總額';
export const TERM_SHORT_TEXT = '租賃期間至少三十日';
const PARKING_ZERO_TEXT = '有車位時，汽車與機車停車位不能都是 0 個';
const EMAIL_TEXT = 'Email 的格式不對';
/** 交付日沒記錄：正式草稿頁的同一句（lib/contract-draft/review-field.ts 的 reviewMissingItem）。 */
export const REVIEW_MISSING_TEXT = '還沒記錄交付契約全文的日期';

/**
 * 日期欄：寫成 YYYY-MM-DD（和正式頁 antd DatePicker 的格式相同）。不用原生的日期欄：它的格式跟著瀏覽器的介面語系，
 * 英文介面會顯示成 mm/dd/yyyy，和頁面上唯讀的日期寫法不同。
 */
const DATE = { placeholder: 'YYYY-MM-DD', pattern: { regex: /^\d{4}-\d{2}-\d{2}$/, message: '日期請寫成 YYYY-MM-DD，例如 2026-12-18' } } as const;

const depositCheck = (v: FormValues) => (Number(v.deposit) > Number(v.rent || 0) * 2 && v.rent ? DEPOSIT_OVER_TEXT : null);
const termCheck = (v: FormValues) => {
  const days = termDays(v.startDate, v.endDate);
  return days !== null && days < 30 ? TERM_SHORT_TEXT : null;
};

/** 附屬設備（設備只填一張表，#1338 主控的判斷 1）：從物件帶入的假資料。 */
export interface PrototypeEquipment {
  name: string;
  quantity: string;
}
const EQUIPMENT: readonly PrototypeEquipment[] = [
  { name: '冷氣', quantity: '2 臺' },
  { name: '冰箱', quantity: '1 臺' },
  { name: '洗衣機', quantity: '1 臺' },
  { name: '熱水器', quantity: '1 臺' },
  { name: '床組(頭)', quantity: '1 件' },
];
const LONG_EQUIPMENT: readonly PrototypeEquipment[] = [
  ...EQUIPMENT,
  ...['電視', '電視櫃', '沙發', '茶几', '餐桌(椅)', '鞋櫃', '窗簾', '燈飾', '書櫃', '衣櫃', '梳妝台', '書桌椅', '置物櫃', '電話', '保全設施'].map((name) => ({ name, quantity: '1 件' })),
  { name: '客廳與主臥室共用的變頻分離式冷氣（含室外機與遙控器，室外機放在後陽台的鐵架上）', quantity: '1 組' },
];
export const equipmentOf = (long: boolean) => (long ? LONG_EQUIPMENT : EQUIPMENT);
const repairName = (i: number) => `repair.${i}`;
/** 改成承租人修的設備：自動進附件三（#1338 主控的判斷 3）。 */
export const tenantRepairItems = (values: FormValues, equipment: readonly PrototypeEquipment[]) => equipment.filter((_, i) => values[repairName(i)] === 'tenant');

const fee = (key: keyof typeof LEASE_FEE_ITEM_LABELS, choices = PAYERS): FieldDef[] => [
  { kind: 'radio', name: `fee.${key}`, label: LEASE_FEE_ITEM_LABELS[key], options: choices },
  ...(choices.some((c) => c.value === 'other') ? [{ kind: 'text', name: `fee.${key}.other`, label: `${LEASE_FEE_ITEM_LABELS[key]}的其他約定`, hidden: isNot(`fee.${key}`, 'other') } satisfies FieldDef] : []),
];

/** 欄位定義，照畫面上的順序。第一個可操作的項目是簽署方式（#1137 的【補充需求】）。 */
export function contractDraftGroups(equipment: readonly PrototypeEquipment[] = EQUIPMENT): FormGroupDef[] {
  const [landlordName] = partyFieldLabels('lease', 'party_a');
  const [tenantName, tenantEmail] = partyFieldLabels('lease', 'party_b');
  return [
    // 正式草稿頁：簽署方式（labels/paper-signing-labels.ts）、交付日（labels/review-period-labels.ts）
    {
      id: 'signing',
      title: `${SIGNING_METHOD_TEXT.title}與${REVIEW_DELIVERY_TEXT.dateLabel}`,
      rows: [
        [
          {
            kind: 'radio',
            name: 'signingMethod',
            label: SIGNING_METHOD_TEXT.title,
            options: options(['online', SIGNING_METHOD_TEXT.online], ['paper', SIGNING_METHOD_TEXT.paper]),
            description: (v) => (v.signingMethod === 'online' ? SIGNING_METHOD_TEXT.onlineHint : v.signingMethod === 'paper' ? SIGNING_METHOD_TEXT.paperHint : undefined),
          },
        ],
        [{ kind: 'text', name: 'deliveredOn', label: REVIEW_DELIVERY_TEXT.dateLabel, description: REVIEW_DELIVERY_TEXT.gateRule, ...DATE }],
      ],
    },
    // #1337 分組四、五：當事人的姓名、地址、電話。姓名由平台帶入（正式草稿頁的唯讀區）
    {
      id: 'landlord',
      title: '出租人',
      rows: [
        [{ kind: 'text', name: 'landlordName', label: landlordName, disabled: true, description: '由平台帶入，不能修改。' }],
        [{ kind: 'text', name: 'landlordRegisteredAddress', label: '出租人戶籍地址' }],
        [{ kind: 'text', name: 'landlordMailingAddress', label: '出租人通訊地址' }],
        [{ kind: 'text', name: 'landlordPhone', label: '出租人聯絡電話', type: 'tel', autoComplete: 'section-landlord tel' }],
      ],
    },
    {
      id: 'tenant',
      title: '承租人',
      rows: [
        [
          { kind: 'text', name: 'tenantName', label: tenantName, autoComplete: 'section-tenant name' },
          { kind: 'text', name: 'tenantEmail', label: tenantEmail, type: 'email', autoComplete: 'section-tenant email', pattern: { regex: /^[^@\s]+@[^@\s]+$/, message: EMAIL_TEXT } },
        ],
        [{ kind: 'text', name: 'tenantRegisteredAddress', label: '承租人戶籍地址' }],
        [{ kind: 'text', name: 'tenantMailingAddress', label: '承租人通訊地址' }],
        [{ kind: 'text', name: 'tenantPhone', label: '承租人聯絡電話', type: 'tel', autoComplete: 'section-tenant tel' }],
      ],
    },
    // #1337 分組一到三，主控的判斷：門牌一格、地號三格合一、權利範圍由平台算出不能改。地號、登記面積、車位從物件帶入（使用者 2026-12-24 16:08 UTC）
    {
      id: 'property',
      title: '租賃標的',
      description: '門牌、地號、面積與車位從物件帶入，可以修改。',
      rows: [
        [{ kind: 'text', name: 'propertyAddress', label: '門牌' }],
        // 名稱照 #1478 留言 8039257261 的登記標示清單（物件與契約同一組名稱）
        [
          { kind: 'text', name: 'landSection', label: '基地坐落：段' },
          { kind: 'text', name: 'landSubSection', label: '小段', description: '沒有小段就留空' },
          { kind: 'text', name: 'landNo', label: '地號', description: '多筆寫在同一格，用頓號分開' },
        ],
        [
          { kind: 'text', name: 'buildingNo', label: '專有部分建號' },
          { kind: 'text', name: 'rightsScope', label: '權利範圍（專有部分）', disabled: true },
          { kind: 'number', name: 'area', label: '專有部分面積共計（平方公尺）', min: 0 },
        ],
        [{ kind: 'radio', name: 'leaseScope', label: LEASE_SCOPE_TEXT.scopeLabel, options: options(['whole', LEASE_SCOPE_TEXT.whole], ['part', LEASE_SCOPE_TEXT.part]) }],
        [{ kind: 'text', name: 'scopeNote', label: LEASE_SCOPE_TEXT.noteLabel, hidden: isNot('leaseScope', 'part') }],
        [{ kind: 'radio', name: 'parking', label: '車位', options: YES_NO }],
        [
          { kind: 'number', name: 'carCount', label: '汽車停車位', min: 0, hidden: isNot('parking', 'yes'), check: (v) => (v.parking === 'yes' && Number(v.carCount) === 0 && Number(v.scooterCount || 0) === 0 ? PARKING_ZERO_TEXT : null) },
          { kind: 'number', name: 'scooterCount', label: '機車停車位', min: 0, hidden: isNot('parking', 'yes') },
        ],
        [{ kind: 'radio', name: 'encumbrance', label: '有無設定他項權利', options: YES_NO }],
        [{ kind: 'text', name: 'encumbranceKind', label: '權利種類', hidden: isNot('encumbrance', 'yes') }],
        [{ kind: 'radio', name: 'seizure', label: '有無查封登記', options: YES_NO }],
      ],
    },
    // 正式草稿頁的「租賃期間」（spec.ts 的租期起日、租期迄日）；擋下條件 #1335
    {
      id: 'term',
      title: '租賃期間',
      rows: [
        [
          { kind: 'text', name: 'startDate', label: '租期起日', ...DATE },
          { kind: 'text', name: 'endDate', label: '租期迄日', check: termCheck, ...DATE },
        ],
      ],
    },
    // #1336 分組一；押金照正式草稿頁（spec.ts 的押金與提示），擋下條件 #1335
    {
      id: 'money',
      title: '租金與押金',
      description: '出租人於租賃期間不得藉任何理由要求調漲租金。',
      rows: [
        [
          { kind: 'number', name: 'rent', label: '每月租金（新臺幣，元整）', min: 0 },
          { kind: 'number', name: 'payDay', label: '每月付款日', min: 1, max: 31, badge: PENDING_CONFIRM, description: `${PENDING_CONFIRM}：只做月繳，每期繳一個月租金。` },
        ],
        [{ kind: 'radio', name: 'payMethod', label: '租金支付方式', options: options(['cash', '現金繳付'], ['transfer', '轉帳繳付'], ['other', '其他']) }],
        [
          { kind: 'text', name: 'payBank', label: '金融機構', hidden: isNot('payMethod', 'transfer') },
          { kind: 'text', name: 'payAccountName', label: '戶名', hidden: isNot('payMethod', 'transfer') },
          { kind: 'text', name: 'payAccount', label: '帳號', inputMode: 'numeric', hidden: isNot('payMethod', 'transfer') },
        ],
        [{ kind: 'text', name: 'payOther', label: '其他支付方式', hidden: isNot('payMethod', 'other') }],
        [{ kind: 'number', name: 'deposit', label: '押金', min: 0, description: '最高不得超過二個月租金。', check: depositCheck }],
      ],
    },
    // #1336 分組二、三（主控的判斷：其他費用、其他稅費沒填時印「無」）
    {
      id: 'fees',
      title: '費用與稅費',
      description: '房屋稅、地價稅由出租人負擔。',
      rows: [
        fee('management').slice(0, 1),
        [{ kind: 'number', name: 'fee.management.amount', label: '租賃住宅每月（元整）', min: 0, hidden: isNot('fee.management', 'tenant') }],
        fee('management').slice(1),
        ...fee('water').map((f) => [f]),
        [{ kind: 'radio', name: 'fee.electricity', label: LEASE_FEE_ITEM_LABELS.electricity, options: PAYERS.slice(0, 2) }],
        [{ kind: 'radio', name: 'fee.electricity.billing', label: '電費計費方式', options: options(['metered', '以用電度數計費'], ['flat', '非以用電度數計費']), hidden: isNot('fee.electricity', 'tenant'), description: (v) => (v['fee.electricity.billing'] === 'metered' ? '每度電費不得超過電費單「當期每度平均電價」。' : v['fee.electricity.billing'] === 'flat' ? '每期電費總金額不得超過電費單的每期電費總額。' : undefined) }],
        ...fee('gas').map((f) => [f]),
        ...fee('internet').map((f) => [f]),
        [{ kind: 'textarea', name: 'otherFees', label: '其他費用及其支付方式', rows: 2, description: '沒有請留空，契約印「無」。' }],
        [{ kind: 'textarea', name: 'otherTaxes', label: '其他稅費及其支付方式', rows: 2, description: '沒有請留空，契約印「無」。' }],
      ],
    },
    // #1335 一、雙方要選的項目；二、法定效果的說明；四、連動。公證費 #1336 分組三
    {
      id: 'terms',
      title: '雙方約定事項',
      rows: [
        [{ kind: 'radio', name: 'interiorReturn', label: '室內裝修的返還方式', options: options(['restore', '負責回復原狀'], ['as_is', '現況返還'], ['other', '其他']) }],
        [{ kind: 'textarea', name: 'interiorReturnNote', label: '其他返還方式的說明', rows: 2, maxLength: 200, hidden: isNot('interiorReturn', 'other') }],
        [
          {
            kind: 'radio',
            name: 'terminable',
            label: '得否任意終止租約',
            options: options(['yes', '得任意終止'], ['no', '不得任意終止']),
            description: (v) =>
              v.terminable === 'yes'
                ? '至少在終止前一個月通知對方。沒有先通知就終止的一方，賠償對方的違約金最高一個月租金。出租人已預收的租金要返還。'
                : v.terminable === 'no'
                  ? '期滿前只能依公告列的事由提前終止（出租人的事由在第十七點，承租人的事由在第十八點）。'
                  : undefined,
          },
        ],
        [{ kind: 'radio', name: 'eNotice', label: '是否約定以電子方式通知', options: options(['yes', '約定（郵寄以外另得以電子方式通知）'], ['no', '不約定（只以郵寄通知）']) }],
        [{ kind: 'checks', name: 'eNoticeWays', label: '電子通知的方式', options: options(['email', '電子郵件信箱'], ['sms', '手機簡訊'], ['im', '即時通訊軟體']), hidden: isNot('eNotice', 'yes') }],
        [
          {
            kind: 'radio',
            name: 'notarize',
            label: '是否辦理公證',
            options: options(['yes', '同意辦理公證'], ['no', '不同意辦理公證']),
            description: (v) => (v.notarize === 'no' && (termDays(v.startDate, v.endDate) ?? 0) > 5 * 365 ? '租期超過五年又沒有公證：房屋所有權讓與他人時，「契約對受讓人繼續存在」的規定不適用。' : undefined),
          },
        ],
        [{ kind: 'radio', name: 'enforcement', label: '公證書是否載明逕受強制執行', options: options(['yes', '同意'], ['no', '不同意']), hidden: isNot('notarize', 'yes') }],
        [
          {
            kind: 'checks',
            name: 'enforcementItems',
            label: '逕受強制執行的事項',
            options: options(['return', '一、承租人租期屆滿後不返還租賃住宅'], ['arrears', '二、承租人欠繳的租金、費用與違約金'], ['deposit', '三、出租人應返還的押金']),
            hidden: (v) => v.notarize !== 'yes' || v.enforcement !== 'yes',
          },
        ],
        [
          { kind: 'number', name: 'notaryFee', label: '公證費（元整）', min: 0, hidden: isNot('notarize', 'yes') },
          { kind: 'radio', name: 'notaryPayer', label: '公證費負擔人', options: options(['landlord', '由出租人負擔'], ['tenant', '由承租人負擔'], ['split', '由租賃雙方平均負擔'], ['other', '其他']), hidden: isNot('notarize', 'yes') },
        ],
      ],
    },
    // #1338 主控的判斷「設備只填一次」：一張設備表，每一列選由誰修，預設出租人
    {
      id: 'equipment',
      title: '附屬設備',
      description: '設備表帶進附件一第 12 項；改成承租人修的項目自動列進附件三。',
      rows: equipment.map((item, i) => [{ kind: 'radio', name: repairName(i), label: `${item.name}（${item.quantity}）由誰修`, options: options(['landlord', '出租人修'], ['tenant', '承租人修']) } satisfies FieldDef]),
    },
    // #1338 第一段項 5、項 8（第一批只做這兩項，其餘在第二批）
    {
      id: 'annex1',
      title: '附件一　租賃標的現況確認書',
      rows: [
        [{ kind: 'radio', name: 'leak', label: '有無滲漏水之情形', options: YES_NO }],
        [{ kind: 'text', name: 'leakPlace', label: '滲漏水處', hidden: isNot('leak', 'yes') }],
        [{ kind: 'radio', name: 'leakHandling', label: '滲漏水處之處理', options: options(['landlord', '由出租人修繕後交屋'], ['tenant', '由承租人修繕'], ['as_is', '以現況交屋'], ['other', '其他']), hidden: isNot('leak', 'yes') }],
        [{ kind: 'radio', name: 'deathDuring', label: '於產權持有期間有無曾發生兇殺、自殺、一氧化碳中毒或其他非自然死亡之情事', options: YES_NO }],
        [{ kind: 'radio', name: 'deathBefore', label: '於產權持有前', options: options(['none', '無上列情事'], ['known', '知道曾發生上列情事'], ['unknown', '不知道曾否發生上列情事']) }],
      ],
    },
    // #1338 第二段：附件三可以留空；修繕聯絡方式必選
    {
      id: 'annex3',
      title: '附件三　承租人負責修繕項目及範圍確認書',
      description: (v) => {
        const items = tenantRepairItems(v, equipment).map((e) => e.name);
        return items.length > 0 ? `列出的項目壞了由承租人修，沒有列出的由出租人修。目前列出：${items.join('、')}。` : '目前沒有由承租人修的項目，全部由出租人修繕。';
      },
      rows: [
        [{ kind: 'radio', name: 'repairContact', label: '修繕聯絡方式', options: options(['landlord', '同本契約出租人基本資料'], ['agency', '租賃住宅代管業'], ['other', '其他聯絡方式']) }],
        [
          { kind: 'text', name: 'agency.name', label: '代管業名稱', hidden: isNot('repairContact', 'agency') },
          { kind: 'text', name: 'agency.phone', label: '代管業聯絡電話', hidden: isNot('repairContact', 'agency') },
        ],
        [{ kind: 'text', name: 'agency.address', label: '代管業營業地址', hidden: isNot('repairContact', 'agency') }],
        [{ kind: 'text', name: 'agency.email', label: '代管業電子郵件信箱', hidden: isNot('repairContact', 'agency') }],
        [{ kind: 'text', name: 'repairOther', label: '其他聯絡方式', hidden: isNot('repairContact', 'other') }],
      ],
    },
    // 正式草稿頁的「其他約定」（spec.ts）
    { id: 'extra', title: '其他約定', rows: [[{ kind: 'textarea', name: 'extra', label: '其他約定事項', rows: 3, description: '沒有請留空。' }]] },
  ];
}

/** 送簽前要有值的欄位（看得到時才算）。選填的欄位（其他費用、其他稅費、其他約定、附屬設備、交付日由簽署方式決定）不在這裡。 */
const SEND_REQUIRED: ReadonlySet<string> = new Set([
  'landlordRegisteredAddress', 'landlordMailingAddress', 'landlordPhone',
  'tenantName', 'tenantEmail', 'tenantRegisteredAddress', 'tenantMailingAddress', 'tenantPhone',
  'propertyAddress', 'landSection', 'landNo', 'buildingNo', 'area', 'leaseScope', 'scopeNote', 'parking', 'carCount', 'scooterCount', 'encumbrance', 'encumbranceKind', 'seizure',
  'startDate', 'endDate',
  'rent', 'payDay', 'payMethod', 'payBank', 'payAccountName', 'payAccount', 'payOther',
  'fee.management', 'fee.management.amount', 'fee.management.other', 'fee.water', 'fee.water.other', 'fee.electricity', 'fee.electricity.billing', 'fee.gas', 'fee.gas.other', 'fee.internet', 'fee.internet.other',
  'interiorReturn', 'interiorReturnNote', 'terminable', 'eNotice', 'eNoticeWays', 'notarize', 'enforcement', 'enforcementItems', 'notaryFee', 'notaryPayer',
  'leak', 'leakPlace', 'leakHandling', 'deathDuring', 'deathBefore',
  'repairContact', 'agency.name', 'agency.phone', 'agency.address', 'agency.email', 'repairOther',
]);

export interface DraftBlocker {
  key: string;
  text: string;
  /** 要去填的欄位。 */
  field: string;
}

const empty = (value: string | undefined) => (value ?? '').trim() === '' || (value ?? '').split(',').every((v) => v.trim() === '');

/**
 * 送簽前還差（#1167 的寫法，原因文字照正式草稿頁）：
 * 1. 還沒選簽署方式時第一項是「選簽署方式」（SIGNING_METHOD_TEXT.required），交付日的缺項不列（它只管線上，send-blockers.ts 的 ONLINE_ONLY_CODES）。
 * 2. 選線上簽署而沒有交付日：列 REVIEW_MISSING_TEXT。紙本不列。
 * 3. 看得到、送簽前要有值的欄位沒填：「〈欄位〉還沒填」（send-blockers.ts 的 fields_missing）。
 * 4. 押金、租期、車位的擋下條件：欄位旁的同一句。
 * 改選簽署方式不清掉已填的內容：這裡只讀值，不改值。
 */
export function draftBlockers(groups: readonly FormGroupDef[], values: FormValues): DraftBlocker[] {
  const out: DraftBlocker[] = [];
  const method = values.signingMethod ?? '';
  if (method === '') out.push({ key: 'signingMethod', text: SIGNING_METHOD_TEXT.required, field: 'signingMethod' });
  if (method === 'online' && empty(values.deliveredOn)) out.push({ key: 'deliveredOn', text: REVIEW_MISSING_TEXT, field: 'deliveredOn' });
  for (const field of visibleFields(groups, values)) {
    if (SEND_REQUIRED.has(field.name) && empty(values[field.name])) {
      out.push({ key: field.name, text: `${field.label}還沒填`, field: field.name });
      continue;
    }
    // 格式不對的值存檔時存成空白（正式草稿頁的承租人 Email，save-status.ts），所以也算還沒填
    if (SEND_REQUIRED.has(field.name) && field.pattern && !field.pattern.regex.test(values[field.name] ?? '')) {
      out.push({ key: field.name, text: `${field.label}還沒填`, field: field.name });
      continue;
    }
    const message = field.check && !empty(values[field.name]) ? field.check(values) : null;
    if (message) out.push({ key: `${field.name}:check`, text: message, field: field.name });
  }
  return out;
}

// ---- 假資料 ----

const RIGHTS_SCOPE = '全部';

/** 填齊、可以送簽的草稿（線上簽署，交付日已過三日）。草稿可以送簽、送簽後的各狀態都用這一份。 */
export function readyValues(c: ContractCase, equipment: readonly PrototypeEquipment[] = EQUIPMENT): FormValues {
  return {
    signingMethod: 'online',
    deliveredOn: '2026-12-18',
    landlordName: c.landlord,
    landlordRegisteredAddress: '臺北市大安區和平東路二段 18 號 6 樓',
    landlordMailingAddress: '臺北市大安區和平東路二段 18 號 6 樓',
    landlordPhone: '0912-345-678',
    tenantName: c.tenant,
    tenantEmail: 'tenant@example.com',
    tenantRegisteredAddress: '新北市板橋區文化路一段 25 號 3 樓',
    tenantMailingAddress: '新北市板橋區文化路一段 25 號 3 樓',
    tenantPhone: '0987-654-321',
    propertyAddress: c.assetTitle,
    // 門牌在桃園市中壢區（案件原型的那一筆），基地坐落用同一區的段，沒有小段
    landSection: '興南段',
    landSubSection: '',
    landNo: '123-4',
    buildingNo: '01234-000',
    rightsScope: RIGHTS_SCOPE,
    area: '86.5',
    leaseScope: 'whole',
    // 門牌寫了地下二層的平面車位，車位是「有」、汽車停車位 1 個
    parking: 'yes',
    carCount: '1',
    scooterCount: '0',
    encumbrance: 'no',
    seizure: 'no',
    startDate: '2027-02-01',
    endDate: '2028-01-31',
    rent: '32000',
    payDay: '5',
    payMethod: 'transfer',
    payBank: '示範銀行大安分行',
    payAccountName: c.landlord,
    payAccount: '000123456789',
    deposit: '64000',
    'fee.management': 'landlord',
    'fee.water': 'tenant',
    'fee.electricity': 'tenant',
    'fee.electricity.billing': 'metered',
    'fee.gas': 'tenant',
    'fee.internet': 'tenant',
    interiorReturn: 'restore',
    terminable: 'no',
    eNotice: 'yes',
    eNoticeWays: 'email,sms',
    notarize: 'no',
    ...Object.fromEntries(equipment.map((_, i) => [repairName(i), i === 3 ? 'tenant' : 'landlord'])),
    leak: 'no',
    deathDuring: 'no',
    deathBefore: 'none',
    repairContact: 'landlord',
    extra: '',
  };
}

/** 草稿還差幾項：還沒選簽署方式、沒有交付日、出租人電話與室內裝修的返還方式沒填。 */
export function missingValues(c: ContractCase, equipment?: readonly PrototypeEquipment[]): FormValues {
  return { ...readyValues(c, equipment), signingMethod: '', deliveredOn: '', landlordPhone: '', interiorReturn: '' };
}

/** 欄位沒有值：只有平台帶入的姓名、標示與權利範圍。 */
export function emptyValues(c: ContractCase): FormValues {
  return { landlordName: c.landlord, propertyAddress: c.assetTitle, rightsScope: RIGHTS_SCOPE };
}

const LONG_TEXT = '承租人得於租賃期間內在陽台放置盆栽，但不得影響排水與鄰居通行；出租人每年十二月安排一次冷氣清洗，費用由出租人負擔，承租人應配合開門並在場。';
export function longValues(c: ContractCase): FormValues {
  return {
    ...readyValues(c, LONG_EQUIPMENT),
    landlordRegisteredAddress: '桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137 與屋頂儲藏室）',
    landlordMailingAddress: '桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（管理委員會登記的門牌另有一個）',
    tenantName: `${c.tenant}（另有英文名 Alexander Montgomery-Fitzgerald）`,
    tenantRegisteredAddress: '新北市板橋區文化路一段 188 巷 25 弄 7 號 12 樓之 3（社區名稱：板橋文化新都心第二期 B 棟）',
    payAccountName: `${c.landlord}（信託財產專戶，受託人示範銀行股份有限公司信託部）`,
    interiorReturn: 'other',
    interiorReturnNote: '承租人自行加裝的層板、窗簾軌道與冷氣支架於返還時不必拆除，但牆面因固定造成的孔洞，承租人應以同色補土修補平整；其他室內裝修照現況返還。出租人於點交時拍照留存，雙方各執一份照片，作為返還時比對的依據。牆面若因承租人使用而有明顯汙損，承租人負責重新粉刷。',
    otherFees: '社區大樓的公共區域清潔費每月 300 元，由承租人負擔，隨租金一起支付；停車場的磁扣遺失補發費用每個 500 元，由遺失的一方負擔。',
    extra: `${LONG_TEXT}${LONG_TEXT}${LONG_TEXT}`,
  };
}

// ---- 原型的狀況與頁面 ----

const SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'empty', label: '欄位沒有值' },
  { id: 'long', label: '資料很長' },
  { id: 'invalid', label: '欄位錯誤' },
  { id: 'half', label: '選到一半' },
  { id: 'deposit', label: '押金超過二個月' },
  { id: 'short', label: '租期少於三十日' },
  { id: 'property-gaps', label: '物件缺標示' },
  { id: 'save-failed', label: '存檔失敗' },
  { id: 'unsaved', label: '離開前有未存的內容' },
  { id: 'forbidden', label: '沒有權限' },
  { id: 'missing', label: '找不到' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;
type Situation = (typeof SITUATIONS)[number]['id'];
export const CONTRACT_DRAFT_SITUATIONS: readonly Situation[] = SITUATIONS.map((s) => s.id);

const METHODS = [
  { id: 'none', label: '還沒選' },
  { id: 'online', label: SIGNING_METHOD_TEXT.online },
  { id: 'paper', label: SIGNING_METHOD_TEXT.paper },
] as const;

/** 存檔的文字：正式草稿頁（lib/contract-draft/save-status.ts、components/contract-draft/draft-saver.ts）。 */
const SAVE_TEXT = { idle: '變更會自動儲存', dirty: '還沒儲存', saving: '儲存中…', saved: '已儲存', failed: '儲存失敗：儲存失敗，請再試一次' };
const LEAVE = { title: '確定離開這一頁？', description: '有內容還沒儲存，離開後不會保留。', confirm: '離開', cancel: '繼續填寫' };
export const DRAFT_TITLE_SUFFIX = '（草稿）';

export interface ContractParams {
  state?: string | string[];
  contract?: string | string[];
  method?: string | string[];
  tab?: string | string[];
  sent?: string | string[];
  copied?: string | string[];
}

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);

/** 擬約頁打開時的值：依合約文件頁的樣本（還差幾項或可以送簽）與狀況。 */
export function draftStartValues(c: ContractCase, situation: Situation, sample: string | undefined): FormValues {
  const base = sample === 'draft-ready' ? readyValues(c) : missingValues(c);
  switch (situation) {
    case 'empty':
      return emptyValues(c);
    case 'long':
      return { ...longValues(c), signingMethod: base.signingMethod, deliveredOn: base.deliveredOn };
    case 'invalid':
      return { ...base, tenantEmail: 'tenant@', deposit: '96000' };
    case 'half':
      return { ...base, payMethod: 'transfer', payAccountName: '', payAccount: '', 'fee.electricity.billing': '', eNotice: 'yes', eNoticeWays: '', notarize: 'yes', enforcement: '' };
    case 'deposit':
      return { ...base, deposit: '96000' };
    case 'short':
      return { ...base, startDate: '2027-02-01', endDate: '2027-02-20' };
    // 物件還沒填地號、登記面積與車位：從物件帶不進來，送簽前還差列出這幾項
    case 'property-gaps':
      return { ...base, landSection: '', landSubSection: '', landNo: '', area: '', parking: '' };
    default:
      return base;
  }
}

export function contractDraftPrototype(segment: string, params: ContractParams = {}): PrototypeTemplateProps {
  const situation: Situation = SITUATIONS.find((s) => s.id === one(params.state))?.id ?? 'normal';
  const sample = one(params.contract);
  const method = METHODS.find((m) => m.id === one(params.method))?.id;
  const c = contractCaseOf(segment);
  const keep = (extra: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ contract: sample, state: situation === 'normal' ? undefined : situation, method, ...extra })) if (v) q.set(k, v);
    return q.toString();
  };
  const here = (extra: Record<string, string | undefined>) => contractDraftHref(segment, keep(extra));
  const docHref = (contract: string, method?: string) => contractDocHref(segment, new URLSearchParams({ contract, ...(method ? { method } : {}) }).toString());
  const title = c ? `${c.documentName}${DRAFT_TITLE_SUFFIX}` : '找不到合約';
  const parent = c ? { label: c.documentName, href: docHref(sample === 'draft-ready' ? 'draft-ready' : 'draft-missing') } : { label: '案件', href: contractDocHref(segment, '') };
  const base = {
    title,
    mark: PROTOTYPE_MARK,
    // 外框的身分跟著案件：屋主自租的案件由屋主本人看
    shell: prototypeShell('cases', c ? viewerOfCase(c.caseId) : 'practice'),
    parent,
    situations: [
      { label: '切換要看的狀況', current: situation, options: SITUATIONS.map((s) => ({ ...s, href: here({ state: s.id === 'normal' ? '' : s.id }) })), showLabel: true },
      { label: '切換簽署方式', current: method ?? '', options: METHODS.map((m) => ({ ...m, href: here({ method: m.id }) })), showLabel: true },
    ],
  };
  const equipment = equipmentOf(situation === 'long');
  const groups = contractDraftGroups(equipment);
  let start = c ? draftStartValues(c, situation, sample) : {};
  if (method) start = { ...start, signingMethod: method === 'none' ? '' : method };
  const unavailable = !c || situation === 'missing' ? '這份草稿不存在，或已經送簽。請回到案件詳情選擇文件。' : situation === 'forbidden' ? '目前的身分沒有編輯這份合約的權限。請從左上角切換身分。' : undefined;
  const dirty = situation === 'save-failed' || situation === 'unsaved';
  return {
    ...base,
    form: {
      idPrefix: ID_PREFIX,
      groups,
      initialValues: dirty ? { ...start, landlordPhone: '0912-345-678' } : start,
      pristineValues: start,
      // 回合約文件頁：填齊時是「草稿可以送簽」，還差時是「草稿還差幾項」；帶著選的簽署方式
      done: { label: '回合約文件頁', href: (values) => docHref(draftBlockers(groups, values).length === 0 ? 'draft-ready' : 'draft-missing', values.signingMethod || undefined) },
      autosave: {
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 500));
          return situation !== 'save-failed';
        },
        text: SAVE_TEXT,
        startFailed: situation === 'save-failed',
        // 離開前有未存的內容：存檔還沒開始（停手後一分鐘才存），看得到「還沒儲存」與離開前的確認
        delayMs: situation === 'unsaved' ? 60_000 : undefined,
      },
      checklist: (values) => ({ title: '送簽前還差', empty: '都填好了，回合約文件頁就能送簽。', items: draftBlockers(groups, values) }),
      // 頁面很長：送簽前還差之下列出本頁的段落，按下捲到那一組
      sectionLinks: '本頁段落',
      // 第一個可操作的項目是簽署方式：送簽前還差與段落連結排在簽署方式那一組之後
      checklistAfter: 'signing',
      leave: LEAVE,
      start: situation === 'invalid' || situation === 'deposit' || situation === 'short' ? { showErrors: true } : {},
      state: situation === 'loading' ? { kind: 'loading' } : situation === 'error' ? { kind: 'error', text: '草稿讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: here({ state: '' }) } } : undefined,
      unavailable,
    },
  };
}
