// 住宅轉租契約書附件三「包租業負責修繕項目及範圍確認書」（#1319）：範本 v5 起附在同一份文件，第十一條第二項指到它。
//
// 依內政部「住宅轉租定型化契約應記載及不得記載事項」附件三撰寫（113 年 11 月 21 日台內地字第 1130266382 號公告修正，PDF 第 16 至 18 頁）。
// 只有包租業簽章。明細表的設備是公告的例示，由租賃雙方依實際情形約定，所以不要求每一列都填。
// 和包租契約書的附件三（repair.ts）共用明細表的列（repair-rows.ts）與格式檢查（input.ts）。兩份公告不同的地方列在 REPAIR_ANNEX_VARIANT_DIFFERENCES。
// 只有純函式，沒有 fs，client 端也能引用。PDF 的畫法在 pdf-operator-repair-annex.ts。

import { box, fill, type OfficialDeviation } from '../official-forms';
import type { TemplateBinding } from '../types';
import { CONTACT, HANDOVER, OTHER_MAX, QUANTITY_MAX, REPAIR_EXTRAS_MAX, TEXT_MAX, isRecord, optionError, textFieldError } from './input';
import { EXTRA_AREA, HANDOVER_OPTIONS, OTHER_ITEM_NAME_MESSAGE, REPAIR_ANNEX_ITEMS, isRepairRowFilled, lacksOtherItemName, optionLines, repairRowsOf, type AnnexOption } from './repair-rows';
import type { AnnexSigningMethod, OperatorRepairAnnex, OperatorRepairEntry, RepairAnnex } from './types';

export type { OperatorRepairAnnex, OperatorRepairEntry } from './types';

/** 住宅轉租契約書範本從這個版本起附上附件三，第十一條第二項引用公告原文，附件一第 4 項備註用公告的用詞（#1319）。v4 以下不變（ADR-0005）。 */
export const OPERATOR_REPAIR_ANNEX_SINCE_VERSION = 5;

/** 這份轉租合約是否附附件三。沒有綁版本是 v1。 */
export function usesOperatorRepairAnnex(binding: TemplateBinding): boolean {
  return (binding.templateVersion ?? 1) >= OPERATOR_REPAIR_ANNEX_SINCE_VERSION;
}

export const OPERATOR_REPAIR_ANNEX_VERSION = 1;
export const OPERATOR_REPAIR_ANNEX_NUMBER = '附件三';
export const OPERATOR_REPAIR_ANNEX_TITLE = '包租業負責修繕項目及範圍確認書';
export const OPERATOR_REPAIR_SCHEDULE_TITLE = '包租業負責修繕項目及範圍明細表';
/** 簽章的人，照公告只有包租業。 */
export const OPERATOR_REPAIR_SIGNERS: readonly string[] = ['包租業'];
export const OPERATOR_REPAIR_COLUMNS: readonly string[] = ['區域', '設備或設施及數量', '點交狀態', '租賃期間損壞之修繕責任', '備註'];
/** 附註，照公告原文。最後一條後面接修繕聯絡方式的兩個選項。 */
export const OPERATOR_REPAIR_NOTES: readonly string[] = [
  '1. 以上修繕項目及範圍請逐戶填載；如附屬設備有不及填載時，得於其他欄填載。',
  '2. 未經約定確認之設備或設施，除其損壞係可歸責於承租人之事由外，由包租業負責修繕。',
  '3. 如為現狀點交者，建議拍照存證。',
  '4. 如為修繕後點交，亦應載明修繕方式。',
  '5. 修繕聯絡方式：',
];
/** 指到附件三的條次，與包租業基本資料的條次。公告留空白，由平台填。 */
export const OPERATOR_REPAIR_CLAUSE_REF = '第十一條第二項';
export const OPERATOR_REPAIR_BASIC_DATA_CLAUSE = '第二十四條';
/** 租賃期間損壞之修繕責任：包租業有、無修繕責任。 */
export const OPERATOR_REPAIR_RESPONSIBILITIES = [
  { value: 'yes', label: '有' },
  { value: 'no', label: '無' },
] as const satisfies readonly AnnexOption[];
/** 修繕聯絡方式。 */
export const OPERATOR_REPAIR_CONTACTS = [
  { value: 'clause', label: `同本契約${OPERATOR_REPAIR_BASIC_DATA_CLAUSE}包租業基本資料` },
  { value: 'other', label: '其他聯絡方式' },
] as const satisfies readonly AnnexOption[];
const [CONTACT_CLAUSE, CONTACT_OTHER] = OPERATOR_REPAIR_CONTACTS;

const SIGNING_DATE = { paper: '中華民國＿年＿月＿日', online: '中華民國　簽署日期以電子簽署完成日為準' } as const;
/** 本文裡轉租契約書的簽訂日。 */
const CONTRACT_DAY = { paper: '民國＿年＿月＿日', online: '租賃雙方完成電子簽署之日' } as const;

/** 和公告原文不同的地方。寫明是哪一處文字的由 operator-repair.test.ts 逐字核對；明細表與簽署欄的列是版面差異。 */
export const OPERATOR_REPAIR_DEVIATIONS: readonly OfficialDeviation[] = [
  { where: '附件三本文', official: '依本契約第＿點第＿項約定', ours: `依本契約${OPERATOR_REPAIR_CLAUSE_REF}約定`, reason: '指到附件三的是轉租契約書第十一條第二項。公告的「點」在契約書是「條」。' },
  {
    where: '附件三本文（線上簽署）',
    official: CONTRACT_DAY.paper,
    ours: CONTRACT_DAY.online,
    reason: '轉租契約送簽前就定稿，印不出簽訂那一天。紙本簽署印公告的空白日期，由簽署人填寫。',
  },
  {
    where: '附件三簽署欄（線上簽署）',
    official: SIGNING_DATE.paper,
    ours: SIGNING_DATE.online,
    reason: '日期以電子簽署的完成日為準。紙本簽署印公告的空白日期，由簽署人填寫。',
  },
  {
    where: '附件三附註 5',
    official: '同本契約第＿點包租業基本資料',
    ours: CONTACT_CLAUSE.label,
    reason: '包租業基本資料在轉租契約書第二十四條。公告的「點」在契約書是「條」。',
  },
  { where: '附件三簽署欄', official: '包租業＿（簽章）', ours: '包租業：（名稱）／日期／簽章：', reason: '簽署欄用固定的版面，簽名框的落點由版面決定。只有包租業簽章，和公告相同。' },
  { where: '附件三明細表', official: '同一區域合併成一格，沒有欄名', ours: '加「區域」欄，每一列都印區域', reason: '換頁時每一列都看得到所屬區域。' },
  { where: '附件三明細表', official: '最後三列「其他」整列空白', ours: '三列都印勾選框', reason: '自己加的設備也要選點交狀態與修繕責任。' },
];

/** 一個差異：包租公告附件三的原文換成轉租公告附件三的原文。`part` 是附件的哪一段。 */
export interface RepairAnnexVariantDifference {
  part: string;
  masterLease: string;
  sublease: string;
  /** 兩份公告為什麼不同。 */
  why: string;
}

/**
 * 包租與轉租兩份公告附件三的差異，逐項列出（#1319 驗收條件）。operator-repair.test.ts 用兩份公告的原文核對：
 * 包租原文套用這份清單之後要等於轉租原文，漏列或多列都讓測試失敗。明細表的設備與點交狀態兩份公告相同，沒有列。
 */
export const REPAIR_ANNEX_VARIANT_DIFFERENCES: readonly RepairAnnexVariantDifference[] = [
  { part: '標題', masterLease: '出租人負擔修繕費用之項目及範圍確認書', sublease: '包租業負責修繕項目及範圍確認書', why: '包租約定出租人負擔的費用，轉租約定包租業負責的修繕。' },
  { part: '本文', masterLease: '出租人＿將住宅出租予包租業＿公司', sublease: '包租業＿將住宅出租予承租人＿', why: '轉租契約的當事人是包租業與承租人。' },
  { part: '本文', masterLease: '住宅包租契約書', sublease: '住宅轉租契約書', why: '附在不同的契約書。' },
  { part: '本文', masterLease: '第＿條第＿項', sublease: '第＿點第＿項', why: '包租是契約書範本，用「條」；轉租是應記載事項，用「點」。' },
  { part: '本文', masterLease: '負擔修繕費用之項目及範圍之確認書如附明細表。(以下僅為例示', sublease: '負責修繕項目及範圍之確認書如附明細表(僅為例示', why: '同標題；例示的說明轉租公告寫在句子裡。' },
  { part: '本文', masterLease: '後確認之)', sublease: '後確認之)。', why: '轉租公告的句號在括號後面。' },
  { part: '受文者與簽章', masterLease: '此致包租業，出租人簽章', sublease: '此致承租人，包租業簽章', why: '出具確認書的人與收受的人不同。' },
  { part: '明細表標題', masterLease: '出租人負擔修繕費用之項目及範圍明細表', sublease: '包租業負責修繕項目及範圍明細表', why: '同標題。' },
  { part: '明細表欄位', masterLease: '租賃期間損壞責任歸屬｜修繕費用之負擔', sublease: '租賃期間損壞之修繕責任', why: '包租有責任歸屬與費用負擔兩欄，轉租只有修繕責任一欄。' },
  { part: '修繕責任', masterLease: '□包租業□出租人□其他：＿', sublease: '□有□無', why: '包租選由誰負責，轉租選包租業有無修繕責任。' },
  { part: '附註', masterLease: '以上損壞責任歸屬及費用負擔請逐戶填載', sublease: '以上修繕項目及範圍請逐戶填載', why: '欄位不同。' },
  {
    part: '附註',
    masterLease: '2. 如為現狀點交者',
    sublease: '2. 未經約定確認之設備或設施，除其損壞係可歸責於承租人之事由外，由包租業負責修繕。3.如為現狀點交者',
    why: '轉租公告多一條：沒有約定的設備由包租業負責修繕。',
  },
  { part: '附註', masterLease: '3.如為修繕後點交', sublease: '4.如為修繕後點交', why: '編號順延。' },
  { part: '附註', masterLease: '4.修繕聯絡方式：□同本契約第＿條之出租人及包租業基本資料', sublease: '5.修繕聯絡方式：□同本契約第＿點包租業基本資料', why: '編號順延；轉租由包租業負責修繕，只引用包租業基本資料。' },
];

export function blankOperatorRepairAnnex(): OperatorRepairAnnex {
  return { version: OPERATOR_REPAIR_ANNEX_VERSION, entries: {}, extras: [], contact: null, contactNote: '' };
}

const ENTRY_KEYS = ['quantity', 'handover', 'repair', 'note'] as const;
const rowsOf = (annex: OperatorRepairAnnex | undefined) => repairRowsOf(annex, ENTRY_KEYS);

/**
 * 包租契約附件三已填的設備帶入轉租契約：設備、數量與點交狀態。包租附件三的責任歸屬與費用負擔是出租人與包租業的約定，不帶入；
 * 備註與聯絡方式寫的是包租雙方的內容，也不帶入。只填了責任或備註的設備沒有能帶的內容，不列。包租契約沒有附件三時是空白的附件三。
 */
export function operatorRepairAnnexFromMaster(master: RepairAnnex | undefined): OperatorRepairAnnex {
  const annex = blankOperatorRepairAnnex();
  const extras: (OperatorRepairEntry & { item: string })[] = [];
  for (const row of repairRowsOf(master, ['quantity', 'handover'])) {
    const { quantity, handover } = row.entry;
    const carried: OperatorRepairEntry = {
      ...(quantity === '' ? {} : { quantity }),
      ...(handover === 'as_is' || handover === 'after_repair' ? { handover } : {}),
    };
    if (row.extra) {
      if (row.item !== '') extras.push({ item: row.item, ...carried });
    } else if (Object.keys(carried).length > 0) annex.entries[row.key] = carried;
  }
  return { ...annex, extras };
}

export interface OperatorRepairAnnexDocument {
  number: string;
  title: string;
  body: string;
  addressee: readonly [string, string];
  /** 包租業簽署欄的日期句。 */
  signingDateLine: string;
  scheduleTitle: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  notes: readonly string[];
}

/** 附件三的全部文字。沒有內容時是公告的空白表單。 */
export function renderOperatorRepairAnnex(
  annex: OperatorRepairAnnex | undefined,
  { operatorName, lesseeName, signingMethod }: { operatorName: string; lesseeName: string; signingMethod: AnnexSigningMethod },
): OperatorRepairAnnexDocument {
  const contact = annex?.contact;
  return {
    number: OPERATOR_REPAIR_ANNEX_NUMBER,
    title: OPERATOR_REPAIR_ANNEX_TITLE,
    body: `包租業${fill(operatorName)}將住宅出租予承租人${fill(lesseeName)}，並於${CONTRACT_DAY[signingMethod]}簽訂住宅轉租契約書在案，茲同意依本契約${OPERATOR_REPAIR_CLAUSE_REF}約定出具本租賃住宅負責修繕項目及範圍之確認書如附明細表（僅為例示，應由租賃雙方依實際情形自行約定後確認之）。`,
    addressee: ['此致', '承租人'],
    signingDateLine: SIGNING_DATE[signingMethod],
    scheduleTitle: OPERATOR_REPAIR_SCHEDULE_TITLE,
    columns: OPERATOR_REPAIR_COLUMNS,
    rows: rowsOf(annex).map(({ area, item, entry }) => [
      area,
      entry.quantity ? `${item}×${entry.quantity}` : item,
      optionLines(HANDOVER_OPTIONS, entry.handover),
      optionLines(OPERATOR_REPAIR_RESPONSIBILITIES, entry.repair),
      entry.note,
    ]),
    notes: [
      ...OPERATOR_REPAIR_NOTES.slice(0, -1),
      `${OPERATOR_REPAIR_NOTES.at(-1)}\n${box(contact === CONTACT_CLAUSE.value)}${CONTACT_CLAUSE.label}。\n${box(
        contact === CONTACT_OTHER.value,
      )}${CONTACT_OTHER.label}：（如有，請另行填載）${fill(typeof annex?.contactNote === 'string' ? annex.contactNote : '')}。`,
    ],
  };
}

/** 一條缺漏。`code` 是穩定的代碼；`row` 是明細表的列（`室外:大門`、`extras:0`），不屬於某一列時是 null。 */
export interface OperatorRepairAnnexIssue {
  code: string;
  row: string | null;
  message: string;
}

/** 缺漏清單。送簽前檢查與畫面用同一份文字。規則和包租附件三相同：至少一項，填過的列要填完，各區的「其他」要寫明是什麼設備（#1316），聯絡方式必選。 */
export function operatorRepairAnnexIssueList(annex: OperatorRepairAnnex | undefined): OperatorRepairAnnexIssue[] {
  const issues: OperatorRepairAnnexIssue[] = [];
  const add = (code: string, row: string | null, message: string) =>
    issues.push({ code: `operator_repair_annex.${code}`, row, message: `${OPERATOR_REPAIR_ANNEX_NUMBER}${message}` });
  const filled = rowsOf(annex).filter(isRepairRowFilled);
  if (filled.length === 0) add('rows', null, '請至少填一項設備或設施');
  for (const row of filled) {
    const { area, item, key, entry } = row;
    if (item === '') {
      add('item', key, `「${EXTRA_AREA}」第 ${Number(key.slice('extras:'.length)) + 1} 列請填設備或設施`);
      continue;
    }
    const at = `「${area} ${item}」`;
    if (lacksOtherItemName(row)) add('other_item', key, `${at}${OTHER_ITEM_NAME_MESSAGE}`);
    if (!HANDOVER.includes(entry.handover)) add('handover', key, `${at}請選點交狀態`);
    if (entry.handover === 'after_repair' && entry.note === '') add('repair_method', key, `${at}是修繕後點交，請在備註填修繕方式`);
    if (!REPAIR.includes(entry.repair)) add('repair', key, `${at}請選租賃期間損壞之修繕責任`);
  }
  const contact = annex?.contact;
  if (contact !== 'clause' && contact !== 'other') add('contact', null, '請選修繕聯絡方式');
  if (contact === 'other' && !(typeof annex?.contactNote === 'string' && annex.contactNote.trim())) add('contact_note', null, '請填其他修繕聯絡方式');
  return issues;
}

export function operatorRepairAnnexIssues(annex: OperatorRepairAnnex | undefined): string[] {
  return operatorRepairAnnexIssueList(annex).map((issue) => issue.message);
}

const REPAIR: readonly string[] = OPERATOR_REPAIR_RESPONSIBILITIES.map((option) => option.value);
const ITEM_KEYS: ReadonlySet<string> = new Set(REPAIR_ANNEX_ITEMS.flatMap(([area, items]) => items.map((item) => `${area}:${item}`)));

function rowError(row: unknown, extra: boolean): string | null {
  const label = OPERATOR_REPAIR_ANNEX_NUMBER;
  if (!isRecord(row)) return `${label}的明細格式不正確`;
  const known: readonly string[] = extra ? ['item', ...ENTRY_KEYS] : ENTRY_KEYS;
  if (Object.keys(row).some((key) => !known.includes(key))) return `${label}的明細有不認得的欄位`;
  if (extra && typeof row.item !== 'string') return `${label}的設備名稱格式不正確`;
  return (
    (extra ? textFieldError(label, '設備名稱', row.item, OTHER_MAX) : null) ??
    textFieldError(label, '數量', row.quantity, QUANTITY_MAX) ??
    optionError(label, '點交狀態', row.handover, HANDOVER) ??
    optionError(label, '修繕責任', row.repair, REPAIR) ??
    textFieldError(label, '備註', row.note, TEXT_MAX)
  );
}

/**
 * 存草稿時檢查 `fields.operatorRepairAnnex` 的格式與長度。只檢查形狀，填沒填完由送簽前的檢查（operatorRepairAnnexIssueList）擋。
 * 沒有帶（undefined）或格式正確回 null，不合格回給使用者看的說明。
 */
export function operatorRepairAnnexInputError(value: unknown): string | null {
  if (value === undefined) return null;
  const label = OPERATOR_REPAIR_ANNEX_NUMBER;
  if (!isRecord(value) || typeof value.version !== 'number' || !isRecord(value.entries) || !Array.isArray(value.extras)) return `${label}的格式不正確`;
  for (const [key, row] of Object.entries(value.entries)) {
    if (!ITEM_KEYS.has(key)) return `${label}有不認得的設備`;
    const error = rowError(row, false);
    if (error) return error;
  }
  if (value.extras.length > REPAIR_EXTRAS_MAX) return `${label}自己加的設備過多`;
  for (const row of value.extras) {
    const error = rowError(row, true);
    if (error) return error;
  }
  const contact = optionError(label, '修繕聯絡方式', value.contact, CONTACT);
  if (contact) return contact;
  if (typeof value.contactNote !== 'string') return `${label}的修繕聯絡方式說明格式不正確`;
  return textFieldError(label, '修繕聯絡方式說明', value.contactNote, TEXT_MAX);
}
