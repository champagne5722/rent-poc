// 住宅租賃契約書附件三「承租人負責修繕項目及範圍確認書」（#1338）：產出文字、缺漏檢核與存草稿的格式檢查。
//
// 依內政部「住宅租賃定型化契約應記載及不得記載事項」附件三與第十一點第三項撰寫（114 年 4 月 18 日修正）。原文見
// docs/research/asset-mgmt-platform/legal-sources/lease-notice-text.md。範本 v7 起附上（lease-notice/clauses.ts 第十一條引用它）。
// 方向和包租、轉租的附件三相反：列在明細表的項目由承租人負責修繕，沒有列的由出租人負責修繕（附註 2）。
// 所以明細表沒有任何一列不算缺漏；修繕聯絡方式（附註 3）必選。
// 定義另做，不沿用包租附件三（master-lease-annex/repair.ts）的列模型：公告的明細表只有四個分區，每列只有項目、數量、備註，沒有預列設備。
// 明細表的列有兩個來源：契約設備表裡修繕責任是承租人的列（設備只填一次），以及直接加的項目。不從包租或轉租合約帶入任何列。
// 只有純函式，沒有 fs，client 端也能引用。PDF 的畫法在 pdf-tenant-repair-annex.ts。

import { ELECTRONIC_CONTRACT_DAY } from '../master-lease-annex/contract-date';
import { box, fill, rocDate, type OfficialDeviation } from '../official-forms';
import { isCalendarDate } from '../review-period';
import type { SigningMethod } from '../signing-module/provider';
import type { EquipmentAnnexRow } from '../types';
import {
  TENANT_REPAIR_CONTACTS,
  TENANT_REPAIR_ZONES,
  type TenantRepairAnnex,
  type TenantRepairContact,
  type TenantRepairRow,
  type TenantRepairZone,
} from './repair-annex-types';

export { TENANT_REPAIR_CONTACTS, TENANT_REPAIR_ZONES } from './repair-annex-types';
export type { TenantRepairAnnex, TenantRepairContact, TenantRepairManager, TenantRepairRow, TenantRepairZone } from './repair-annex-types';

export const TENANT_REPAIR_ANNEX_VERSION = 1;
export const TENANT_REPAIR_ANNEX_NUMBER = '附件三';
export const TENANT_REPAIR_ANNEX_TITLE = '承租人負責修繕項目及範圍確認書';
export const TENANT_REPAIR_SCHEDULE_TITLE = '承租人負責修繕項目及範圍明細表';
export const TENANT_REPAIR_COLUMNS: readonly string[] = ['租賃住宅範圍', '設備或設施項目', '數量', '備註'];
export const TENANT_REPAIR_SIGNERS: readonly string[] = ['出租人', '承租人'];

export const TENANT_REPAIR_ZONE_LABELS: Readonly<Record<TenantRepairZone, string>> = {
  outdoor: '室外',
  living: '客餐廳及臥室',
  kitchen_bath: '廚房及衛浴設備',
  other: '其他',
};

export const TENANT_REPAIR_CONTACT_LABELS: Readonly<Record<TenantRepairContact, string>> = {
  lessor_basic: '同本契約出租人基本資料',
  rental_manager: '租賃住宅代管業',
  other: '其他聯絡方式',
};

/** 開頭「茲依本契約第＿點第＿項」：第十一條第三項（條次就是公告的點次）。 */
export const TENANT_REPAIR_CLAUSE_REF = '第十一條第三項';
/** 附註 3「同本契約第＿點出租人基本資料」：第二十三條當事人及其基本資料。 */
export const TENANT_REPAIR_BASIC_DATA_CLAUSE = '第二十三條';

/** 給承租人看的說明。畫面印在明細表上方。 */
export const TENANT_REPAIR_EXPLANATION =
  '列在明細表的項目壞了，由承租人負責修繕；沒有列出的項目，由出租人負責修繕（損壞是承租人造成的除外）。明細表沒有任何項目時，全部由出租人負責修繕。';

/** 什麼都沒填的附件三。 */
export function blankTenantRepairAnnex(): TenantRepairAnnex {
  return {
    version: TENANT_REPAIR_ANNEX_VERSION,
    filledOn: '',
    rows: [],
    equipmentZones: {},
    contact: null,
    manager: { name: '', address: '', phone: '', email: '' },
    contactOther: '',
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (source: unknown, key: string): string => {
  if (!isRecord(source)) return '';
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
};
const isZone = (value: unknown): value is TenantRepairZone => typeof value === 'string' && (TENANT_REPAIR_ZONES as readonly string[]).includes(value);
const isContact = (value: unknown): value is TenantRepairContact => typeof value === 'string' && (TENANT_REPAIR_CONTACTS as readonly string[]).includes(value);

/** 存在合約欄位的 JSON 形狀不一定對：讀不懂的值當成沒填，產出 PDF 才不會因為壞資料失敗。 */
function directRows(annex: TenantRepairAnnex | undefined): TenantRepairRow[] {
  const rows: unknown[] = Array.isArray(annex?.rows) ? annex.rows : [];
  return rows.map((row) => ({
    zone: isRecord(row) && isZone(row.zone) ? row.zone : 'other',
    item: text(row, 'item'),
    quantity: text(row, 'quantity'),
    note: text(row, 'note'),
  }));
}

function contactOf(annex: TenantRepairAnnex | undefined): TenantRepairContact | null {
  return isContact(annex?.contact) ? annex.contact : null;
}

/** 明細表的一列：來自設備表（以動產編號對回），或直接加的（`row` 是第幾列，從 1 起）。`zone` 是 null 代表設備還沒選範圍。 */
export type TenantRepairPrintedRow =
  | { source: 'equipment'; movableId: string; zone: TenantRepairZone | null; item: string; quantity: string; note: string }
  | { source: 'direct'; row: number; zone: TenantRepairZone; item: string; quantity: string; note: string };

/** 明細表的所有列：設備表裡修繕責任是承租人的列在前，直接加的在後。 */
export function tenantRepairRowsOf(annex: TenantRepairAnnex | undefined, equipment: readonly EquipmentAnnexRow[]): TenantRepairPrintedRow[] {
  const zones: Record<string, unknown> = isRecord(annex?.equipmentZones) ? annex.equipmentZones : {};
  return [
    ...equipment
      .filter((row) => row.repair === 'tenant')
      .map((row) => {
        const zone = zones[row.movableId];
        return {
          source: 'equipment' as const,
          movableId: row.movableId,
          zone: isZone(zone) ? zone : null,
          item: row.name,
          quantity: String(row.quantity),
          note: row.note ?? '',
        };
      }),
    ...directRows(annex).map((row, index) => ({ source: 'direct' as const, row: index + 1, ...row })),
  ];
}

/** 和公告原文不同的地方。repair-annex.test.ts 逐字核對開頭、簽章日期與附註。 */
export const TENANT_REPAIR_ANNEX_DEVIATIONS: readonly OfficialDeviation[] = [
  ...['附件三開頭（紙本簽署）', '附件三開頭（線上簽署）'].map((where) => ({
    where,
    official: '茲依本契約第點第項',
    ours: `茲依本契約${TENANT_REPAIR_CLAUSE_REF}`,
    reason: '依據的條文是固定的（公告第十一點第三項），由系統填，不給人填。契約的條次就是公告的點次，點改寫成條（lease-notice/deviations.ts 的全文差異）。',
  })),
  {
    where: '附件三開頭（線上簽署）',
    official: '並於民國年月日簽訂',
    ours: `並於${ELECTRONIC_CONTRACT_DAY}簽訂`,
    reason: '線上簽署的簽約日是租賃雙方完成電子簽署之日，契約送簽前就定稿，印不出那一天（和契約書第二十二條相同）。紙本簽署印公告的空白日期，由當事人填寫。',
  },
  {
    where: '附件三簽署欄（線上簽署）',
    official: '民國年月日',
    ours: '以電子簽署完成日為準',
    reason: '同附件一的簽章日期：線上以電子簽署的完成日為準，紙本印公告的空白日期。',
  },
  {
    where: '附件三附註 3',
    official: '同本契約第點出租人基本資料',
    ours: `同本契約${TENANT_REPAIR_BASIC_DATA_CLAUSE}出租人基本資料`,
    reason: '當事人基本資料是第二十三條，由系統填。',
  },
  {
    where: '附件三簽署欄',
    official: '出租人、承租人簽章在開頭敘述之後、明細表之前',
    ours: '簽署欄在明細表與附註之後另起一頁，版面同契約書簽署欄',
    reason: '簽章涵蓋明細表與修繕聯絡方式；簽名框的落點由版面決定（drawSignatureBlock）。兩方與順序照公告。',
  },
  {
    where: '附件三明細表',
    official: '（空白的租賃住宅範圍）',
    ours: '無',
    reason: '沒有任何項目的範圍印「無」，讀的人知道這一區沒有由承租人負責修繕的項目，不是漏填。',
  },
];

export interface TenantRepairAnnexDocument {
  title: string;
  letter: string;
  signers: readonly string[];
  /** 簽署欄的日期句。 */
  signingDate: string;
  scheduleTitle: string;
  filledOnLine: string;
  columns: readonly string[];
  rows: string[][];
  notes: string[];
}

/** 附件三的全部文字。沒有內容時是公告的空白表單（範圍印「無」）。 */
export function renderTenantRepairAnnex(
  annex: TenantRepairAnnex | undefined,
  equipment: readonly EquipmentAnnexRow[],
  context: { lessorName: string; tenantName: string; signingMethod: SigningMethod },
): TenantRepairAnnexDocument {
  const online = context.signingMethod !== 'paper';
  const day = online ? ELECTRONIC_CONTRACT_DAY : `民國${rocDate('')}`;
  const letter = `承租人${fill(context.tenantName)}向出租人${fill(context.lessorName)}承租住宅，並於${day}簽訂住宅租賃契約書在案，茲依本契約${TENANT_REPAIR_CLAUSE_REF}約定本租賃住宅由承租人負責修繕項目及範圍之確認書如附明細表。（以下僅為例示，應由租賃雙方依實際情形自行約定後確認之）`;

  const printed = tenantRepairRowsOf(annex, equipment);
  const rows = TENANT_REPAIR_ZONES.flatMap((zone) => {
    const inZone = printed.filter((r) => (r.zone ?? 'other') === zone);
    if (inZone.length === 0) return [[TENANT_REPAIR_ZONE_LABELS[zone], '無', '', '']];
    return inZone.map((r, i) => [i === 0 ? TENANT_REPAIR_ZONE_LABELS[zone] : '', r.item, r.quantity, r.note]);
  });

  const contact = contactOf(annex);
  const manager = contact === 'rental_manager' ? annex?.manager : undefined;
  const other = contact === 'other' ? text(annex, 'contactOther') : '';
  const notes = [
    '1.以上修繕項目及範圍請出租人逐項說明填載，並由承租人確認；如附屬設備或設施有不及填載時，得於其他欄填載。',
    '2.設備或設施未經租賃雙方約明確認由承租人負責修繕者，除其損壞係可歸責於承租人之事由外，由出租人負責修繕。',
    [
      '3.修繕聯絡方式：',
      `${box(contact === 'lessor_basic')}同本契約${TENANT_REPAIR_BASIC_DATA_CLAUSE}出租人基本資料。`,
      `${box(contact === 'rental_manager')}租賃住宅代管業：（1）名稱：${fill(text(manager, 'name'))}`,
      `（2）營業地址：${fill(text(manager, 'address'))}`,
      `（3）聯絡電話：${fill(text(manager, 'phone'))}`,
      `（4）電子郵件信箱：${fill(text(manager, 'email'))}`,
      `${box(contact === 'other')}其他聯絡方式：（如有，請另行填載）${other}`,
    ].join('\n'),
  ];

  return {
    title: TENANT_REPAIR_ANNEX_TITLE,
    letter,
    signers: TENANT_REPAIR_SIGNERS,
    signingDate: online ? '以電子簽署完成日為準' : `民國${rocDate('')}`,
    scheduleTitle: TENANT_REPAIR_SCHEDULE_TITLE,
    filledOnLine: `填表日期${rocDate(text(annex, 'filledOn'))}`,
    columns: TENANT_REPAIR_COLUMNS,
    rows,
    notes,
  };
}

/** 一條缺漏。`code` 是穩定的代碼；`row` 是明細表直接加的第幾列（從 1 起），`movableId` 是設備表的動產編號，對不到列時是 null。 */
export interface TenantRepairAnnexIssue {
  code: string;
  row: number | null;
  movableId: string | null;
  message: string;
}

/** 缺漏清單。送簽前檢查與畫面用同一份文字。沒有問題回空陣列。 */
export function tenantRepairAnnexIssueList(annex: TenantRepairAnnex | undefined, equipment: readonly EquipmentAnnexRow[]): TenantRepairAnnexIssue[] {
  const issues: TenantRepairAnnexIssue[] = [];
  const add = (code: string, message: string, at: { row?: number; movableId?: string } = {}) =>
    issues.push({ code: `repair_annex.${code}`, row: at.row ?? null, movableId: at.movableId ?? null, message: `附件三${message}` });
  const printed = tenantRepairRowsOf(annex, equipment);

  if (printed.length > 0 && !isCalendarDate(text(annex, 'filledOn'))) add('filled_on', '請填明細表的填表日期');
  for (const row of printed) {
    if (row.source !== 'equipment' || row.zone !== null) continue;
    const no = equipment.findIndex((e) => e.movableId === row.movableId) + 1;
    add('equipment_zone', `請選設備附件第 ${no} 列「${row.item}」屬於哪一個租賃住宅範圍`, { movableId: row.movableId });
  }
  for (const row of printed) {
    if (row.source === 'direct' && row.item === '') add('row_item', `明細表第 ${row.row} 列請填設備或設施項目`, { row: row.row });
  }

  const contact = contactOf(annex);
  if (contact === null) add('contact', '請選修繕聯絡方式');
  if (contact === 'rental_manager') {
    const fields: [string, string][] = [
      ['name', '名稱'],
      ['address', '營業地址'],
      ['phone', '聯絡電話'],
      ['email', '電子郵件信箱'],
    ];
    for (const [key, label] of fields) if (text(annex?.manager, key) === '') add(`manager_${key}`, `請填租賃住宅代管業的${label}`);
  }
  if (contact === 'other' && text(annex, 'contactOther') === '') add('contact_other', '請填其他聯絡方式');
  return issues;
}

export function tenantRepairAnnexIssues(annex: TenantRepairAnnex | undefined, equipment: readonly EquipmentAnnexRow[]): string[] {
  return tenantRepairAnnexIssueList(annex, equipment).map((issue) => issue.message);
}

const ROWS_MAX = 50;
const ZONES_MAX = 200;
const ITEM_MAX = 100;
const QUANTITY_MAX = 20;
const NOTE_MAX = 200;
const MANAGER_MAX: readonly [string, string, number][] = [
  ['name', '名稱', 100],
  ['address', '營業地址', 200],
  ['phone', '聯絡電話', 30],
  ['email', '電子郵件信箱', 254],
];

function stringError(label: string, value: unknown, max: number): string | null {
  if (typeof value !== 'string') return `附件三的${label}格式不正確`;
  return value.length > max ? `附件三的${label}不得超過 ${max} 字` : null;
}

/**
 * 存草稿時檢查 `fields.tenantRepairAnnex` 的格式與長度。只檢查形狀，填沒填完由送簽前的檢核（tenantRepairAnnexIssueList）擋。
 * 沒有帶（undefined）或格式正確回 null，不合格回給使用者看的說明。
 */
export function tenantRepairAnnexInputError(value: unknown): string | null {
  if (value === undefined) return null;
  if (!isRecord(value) || typeof value.version !== 'number') return '附件三的格式不正確';
  if (typeof value.filledOn !== 'string' || value.filledOn.length > 10) return '附件三的填表日期格式不正確';
  if (!Array.isArray(value.rows)) return '附件三的格式不正確';
  if (value.rows.length > ROWS_MAX) return '附件三的項目過多';
  for (const row of value.rows) {
    if (!isRecord(row)) return '附件三的明細格式不正確';
    if (!isZone(row.zone)) return '附件三的租賃住宅範圍不正確';
    const error = stringError('設備或設施項目', row.item, ITEM_MAX) ?? stringError('數量', row.quantity, QUANTITY_MAX) ?? stringError('備註', row.note, NOTE_MAX);
    if (error) return error;
  }
  if (!isRecord(value.equipmentZones)) return '附件三的格式不正確';
  const zones = Object.entries(value.equipmentZones);
  if (zones.length > ZONES_MAX) return '附件三的項目過多';
  for (const [key, zone] of zones) {
    if (key.length > ITEM_MAX) return '附件三的格式不正確';
    if (!isZone(zone)) return '附件三的租賃住宅範圍不正確';
  }
  if (value.contact !== null && !isContact(value.contact)) return '附件三的修繕聯絡方式不正確';
  const manager = value.manager;
  if (!isRecord(manager)) return '附件三的租賃住宅代管業格式不正確';
  for (const [key, label, max] of MANAGER_MAX) {
    if (typeof manager[key] !== 'string') return '附件三的租賃住宅代管業格式不正確';
    const error = stringError(`租賃住宅代管業${label}`, manager[key], max);
    if (error) return error;
  }
  return stringError('其他聯絡方式', value.contactOther, NOTE_MAX);
}
