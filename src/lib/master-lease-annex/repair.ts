// 附件三「出租人負擔修繕費用之項目及範圍確認書」（#862）：包租契約書第十條第二項指到它，和附件一一樣放在同一份文件。
//
// 依內政部「住宅包租契約書範本」附件三撰寫（108 年 2 月 23 日內授中辦地字第 1080260815 號函，PDF 第 16 至 19 頁）。
// 只有出租人簽章。明細表的設備是官方的例示，由租賃雙方依實際情形約定，所以不要求每一列都填。
// 只有純函式，沒有 fs，client 端也能引用。PDF 的畫法在 pdf-repair-annex.ts。

import { BLANK, box, fill, rocDate, type OfficialDeviation } from '../official-forms';
import { contractDayText, lessorLetterSigningDateLine, type ContractDatePrint } from './contract-date';
import type { AnnexSigningMethod, RepairAnnex, RepairEntry } from './types';

export type { RepairAnnex, RepairEntry } from './types';

/** 附件三簽署欄的日期句。電子簽署以完成日為準；紙本簽署由簽署人自己填。PDF 與畫面用同一句。 */
export function repairAnnexSigningDateLine(signingMethod: AnnexSigningMethod): string {
  return signingMethod === 'paper' ? '中華民國＿年＿月＿日' : '中華民國　簽署日期以電子簽署完成日為準';
}

export const REPAIR_ANNEX_TITLE = '出租人負擔修繕費用之項目及範圍確認書';

/** 明細表的區域與設備，順序照官方。 */
export const REPAIR_ANNEX_ITEMS: readonly (readonly [area: string, items: readonly string[]])[] = [
  ['室外', ['大門', '門鎖', '門鈴', '對講機', '房門', '門口燈', '其他']],
  ['客餐廳及臥室', ['落地門窗', '紗門', '玻璃窗', '天花板', '內牆壁', '室內地板', '其他']],
  ['廚房及衛浴設備等', ['洗臉台', '流理台', '排水孔', '水龍頭', '馬桶', '浴缸', '門窗', '天花板', '地板', '牆壁', '其他']],
];
const EXTRA_AREA = '其他';
/** 官方明細表最後的空白列數。 */
const EXTRA_ROWS = 3;

/** 和官方原文不同的地方。逐字比對的測試涵蓋兩處條號，其餘是版面與日期。 */
export const REPAIR_ANNEX_DEVIATIONS: readonly OfficialDeviation[] = [
  { where: '附件三本文', official: '依本契約第＿條第＿項約定', ours: '依本契約第十條第二項約定', reason: '指到附件三的是包租契約書第十條第二項。' },
  { where: '附件三簽署欄', official: '中華民國＿年＿月＿日', ours: '中華民國　簽署日期以電子簽署完成日為準', reason: '範本 v4。日期以電子簽署的完成日為準。紙本簽署時印官方的空白日期（repairAnnexSigningDateLine）。' },
  {
    where: '附件三本文（範本 v5 起，線上簽署）',
    official: '民國＿年＿月＿日',
    ours: '租賃雙方完成電子簽署之日',
    reason: '#1315：線上簽署的簽約日是租賃雙方完成電子簽署之日（#845 主控的決定），契約在送簽前就定稿，印不出那一天。紙本簽署印契約書的立約日，和官方的填寫處相同。',
  },
  {
    where: '附件三簽署欄（範本 v5 起，線上簽署）',
    official: '中華民國＿年＿月＿日',
    ours: '中華民國　簽署日期以租賃雙方完成電子簽署之日（簽約日）為準',
    reason: '#1315：和契約書同一個簽約日（contract-date.ts 的 lessorLetterSigningDateLine）。',
  },
  {
    where: '附件三簽署欄（範本 v5 起，紙本簽署）',
    official: '中華民國＿年＿月＿日',
    ours: '中華民國（印契約書的立約日）',
    reason: '#1315：官方留空白由簽署人填寫。紙本簽署由業者填立約日，契約書與三份附件印同一天。',
  },
  { where: '附件三附註 4', official: '同本契約第＿條之出租人及包租業基本資料', ours: '同本契約第二十三條之出租人及包租業基本資料', reason: '基本資料在包租契約書第二十三條。' },
  { where: '附件三明細表', official: '客餐廳及臥室的「天花板」印了兩組相同的勾選框', ours: '一組', reason: '官方檔案的重複印刷。' },
  { where: '附件三明細表', official: '最後三列「其他」整列空白', ours: '三列都印勾選框', reason: '自己加的設備也要選點交狀態、責任歸屬與費用負擔。' },
  { where: '附件三明細表', official: '同一區域合併成一格', ours: '每一列都印區域', reason: '換頁時每一列都看得到所屬區域。' },
];

export function blankRepairAnnex(): RepairAnnex {
  return { version: 1, entries: {}, extras: [], contact: null, contactNote: '' };
}

/** 預設內容：契約原本填的「出租人負擔修繕費用之項目及範圍」寫進「其他」的第一列。 */
export function repairAnnexFromScopeNote(scopeNote: string): RepairAnnex {
  const item = scopeNote.trim();
  if (item === '') return blankRepairAnnex();
  return { ...blankRepairAnnex(), extras: [{ item, cost: 'lessor' }] };
}

type CleanEntry = { [K in keyof Required<RepairEntry>]: string };
const ENTRY_KEYS = ['quantity', 'handover', 'damage', 'damageOther', 'cost', 'costOther', 'note'] as const;

/** 內容存在合約欄位的 JSON。形狀不對的值當成沒填。 */
function clean(value: unknown): CleanEntry {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(ENTRY_KEYS.map((key) => [key, typeof source[key] === 'string' ? (source[key] as string).trim() : ''])) as CleanEntry;
}

interface Row {
  area: string;
  item: string;
  /** 使用者自己加的列。 */
  extra: boolean;
  entry: CleanEntry;
}

function rowsOf(annex: RepairAnnex | undefined): Row[] {
  const entries = (annex?.entries ?? {}) as Record<string, unknown>;
  const listed = REPAIR_ANNEX_ITEMS.flatMap(([area, items]) =>
    items.map((item): Row => ({ area, item, extra: false, entry: clean(entries[`${area}:${item}`]) })),
  );
  const extras = Array.isArray(annex?.extras) ? annex.extras : [];
  const added = extras.map((extra): Row => {
    const item = (extra as { item?: unknown } | null)?.item;
    return { area: EXTRA_AREA, item: typeof item === 'string' ? item.trim() : '', extra: true, entry: clean(extra) };
  });
  while (added.length < EXTRA_ROWS) added.push({ area: EXTRA_AREA, item: '', extra: true, entry: clean(null) });
  return [...listed, ...added];
}

const isFilled = (row: Row) => (row.extra && row.item !== '') || ENTRY_KEYS.some((key) => row.entry[key] !== '');

function payerText(payer: string, other: string): string {
  return `${box(payer === 'operator')}包租業\n${box(payer === 'lessor')}出租人\n${box(payer === 'other')}其他：${fill(other)}`;
}

export interface RepairAnnexDocument {
  number: string;
  title: string;
  body: string;
  addressee: readonly [string, string];
  /** 出租人簽署欄的日期句。只有包租契約書範本 v5 起才有（#1315）；沒有時依簽署方式印 repairAnnexSigningDateLine。 */
  signingDateLine?: string;
  scheduleTitle: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
  notes: readonly string[];
}

/**
 * 附件三的全部文字。沒有內容時是官方的空白表單。
 * @param contractDate 包租契約書上印的立約日（YYYY-MM-DD）。還沒有這個欄位時傳 null，印底線。
 * @param contractDatePrint 包租契約書範本 v5 起的簽約日（#1315，contract-date.ts 的 contractDatePrintOf）。
 *   有給時本文與簽署欄都照它印，不看 contractDate；v4 以下不給，照舊印 contractDate。
 */
export function renderRepairAnnex(
  annex: RepairAnnex | undefined,
  {
    lessorName,
    operatorName,
    contractDate,
    contractDatePrint,
  }: { lessorName: string; operatorName: string; contractDate: string | null; contractDatePrint?: ContractDatePrint | null },
): RepairAnnexDocument {
  // 範本的填寫處後面接「公司」，填了名稱就不重複印
  const operator = operatorName.trim() || `${BLANK}公司`;
  const contact = annex?.contact;
  return {
    number: '附件三',
    title: REPAIR_ANNEX_TITLE,
    body: `出租人${fill(lessorName)}將住宅出租予包租業${operator}，並於${
      contractDatePrint ? contractDayText(contractDatePrint) : `民國${rocDate(contractDate)}`
    }簽訂住宅包租契約書在案，茲同意依本契約第十條第二項約定出具本租賃住宅負擔修繕費用之項目及範圍之確認書如附明細表。（以下僅為例示，應由租賃雙方依實際情形自行約定後確認之）`,
    addressee: ['此致', '包租業'],
    ...(contractDatePrint ? { signingDateLine: lessorLetterSigningDateLine(contractDatePrint) } : {}),
    scheduleTitle: '出租人負擔修繕費用之項目及範圍明細表',
    columns: ['區域', '設備或設施及數量', '點交狀態', '租賃期間損壞責任歸屬', '修繕費用之負擔', '備註'],
    rows: rowsOf(annex).map(({ area, item, entry }) => [
      area,
      entry.quantity ? `${item}×${entry.quantity}` : item,
      `${box(entry.handover === 'as_is')}現狀\n${box(entry.handover === 'after_repair')}修繕後點交`,
      payerText(entry.damage, entry.damageOther),
      payerText(entry.cost, entry.costOther),
      entry.note,
    ]),
    notes: [
      '1. 以上損壞責任歸屬及費用負擔請逐戶填載；如附屬設備有不及填載時，得於其他欄填載。',
      '2. 如為現狀點交者，建議拍照存證。',
      '3. 如為修繕後點交，亦應載明修繕方式。',
      `4. 修繕聯絡方式：\n${box(contact === 'clause')}同本契約第二十三條之出租人及包租業基本資料。\n${box(
        contact === 'other',
      )}其他聯絡方式：（如有，請另行填載）${fill(typeof annex?.contactNote === 'string' ? annex.contactNote : '')}。`,
    ],
  };
}

/** 缺漏的說明。沒有問題回空陣列。 */
export function repairAnnexIssues(annex: RepairAnnex | undefined): string[] {
  const issues: string[] = [];
  const rows = rowsOf(annex);
  if (!rows.some(isFilled)) issues.push('附件三請至少填一項設備或設施');
  rows.filter(isFilled).forEach((row) => {
    const { entry } = row;
    if (row.item === '') {
      const index = rows.filter((r) => r.extra).indexOf(row) + 1;
      issues.push(`附件三「${EXTRA_AREA}」第 ${index} 列請填設備或設施`);
      return;
    }
    const at = `附件三「${row.area} ${row.item}」`;
    if (entry.handover === '') issues.push(`${at}請選點交狀態`);
    if (entry.handover === 'after_repair' && entry.note === '') issues.push(`${at}是修繕後點交，請在備註填修繕方式`);
    for (const [payer, other, label] of [
      [entry.damage, entry.damageOther, '損壞責任歸屬'],
      [entry.cost, entry.costOther, '修繕費用之負擔'],
    ]) {
      if (payer === '') issues.push(`${at}請選${label}`);
      if (payer === 'other' && other === '') issues.push(`${at}請填其他的${label}`);
    }
  });
  const contact = annex?.contact;
  if (contact !== 'clause' && contact !== 'other') issues.push('附件三請選修繕聯絡方式');
  if (contact === 'other' && !annex?.contactNote?.trim()) issues.push('附件三請填其他修繕聯絡方式');
  return issues;
}
