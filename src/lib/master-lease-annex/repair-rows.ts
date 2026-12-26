// 附件三明細表的列（#862、#1319）。包租契約書的附件三（repair.ts）與轉租契約書的附件三（operator-repair.ts）共用：
// 兩份公告的區域、設備與順序相同，欄位不同，所以欄位由呼叫端帶入。只有純函式，沒有 fs，client 端也能引用。

import { box } from '../official-forms';

/** 明細表的區域與設備，順序照官方。 */
export const REPAIR_ANNEX_ITEMS: readonly (readonly [area: string, items: readonly string[]])[] = [
  ['室外', ['大門', '門鎖', '門鈴', '對講機', '房門', '門口燈', '其他']],
  ['客餐廳及臥室', ['落地門窗', '紗門', '玻璃窗', '天花板', '內牆壁', '室內地板', '其他']],
  ['廚房及衛浴設備等', ['洗臉台', '流理台', '排水孔', '水龍頭', '馬桶', '浴缸', '門窗', '天花板', '地板', '牆壁', '其他']],
];
export const EXTRA_AREA = '其他';
/** 每一區最後一列的「其他」。公告沒有另外的名稱欄，設備名稱寫在備註。 */
const OTHER_ITEM = '其他';

/** 一個勾選項：存的值與印的文字。契約 PDF 與畫面都引用同一份。 */
export interface AnnexOption<V extends string = string> {
  value: V;
  label: string;
}
/** 點交狀態，兩份公告相同。 */
export const HANDOVER_OPTIONS = [
  { value: 'as_is', label: '現狀' },
  { value: 'after_repair', label: '修繕後點交' },
] as const satisfies readonly AnnexOption[];

/** 印一組勾選框，一項一行。 */
export function optionLines(options: readonly AnnexOption[], selected: string): string {
  return options.map((option) => `${box(selected === option.value)}${option.label}`).join('\n');
}
/** 官方明細表最後的空白列數。 */
const EXTRA_ROWS = 3;

/** 一列已清理的填寫內容：每個欄位都是去掉頭尾空白的字串，沒填是空字串。 */
export type CleanEntry<K extends string> = Record<K, string>;

export interface RepairRow<K extends string> {
  area: string;
  item: string;
  /** 使用者自己加的列。 */
  extra: boolean;
  /** 這一列在內容裡的位置：官方列出的設備是「區域:設備」，自己加的是「extras:第幾個（從 0 起）」。 */
  key: string;
  entry: CleanEntry<K>;
}

/** 內容存在合約欄位的 JSON。形狀不對的值當成沒填。 */
function clean<K extends string>(value: unknown, keys: readonly K[]): CleanEntry<K> {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(keys.map((key) => [key, typeof source[key] === 'string' ? (source[key] as string).trim() : ''])) as CleanEntry<K>;
}

/** 明細表的全部列：官方列出的設備，加上自己加的設備（不足三列補空白列）。 */
export function repairRowsOf<K extends string>(annex: { entries?: unknown; extras?: unknown } | undefined, keys: readonly K[]): RepairRow<K>[] {
  const entries = (annex?.entries ?? {}) as Record<string, unknown>;
  const listed = REPAIR_ANNEX_ITEMS.flatMap(([area, items]) =>
    items.map((item): RepairRow<K> => {
      const key = `${area}:${item}`;
      return { area, item, extra: false, key, entry: clean(entries[key], keys) };
    }),
  );
  const extras: readonly unknown[] = Array.isArray(annex?.extras) ? annex.extras : [];
  const added = Array.from({ length: Math.max(extras.length, EXTRA_ROWS) }, (_, index): RepairRow<K> => {
    const item = (extras[index] as { item?: unknown } | null | undefined)?.item;
    return { area: EXTRA_AREA, item: typeof item === 'string' ? item.trim() : '', extra: true, key: `extras:${index}`, entry: clean(extras[index], keys) };
  });
  return [...listed, ...added];
}

/** 這一列有沒有填過：自己加的列有名稱，或任何一欄有值。 */
export function isRepairRowFilled<K extends string>(row: RepairRow<K>): boolean {
  return (row.extra && row.item !== '') || Object.values<string>(row.entry).some((value) => value !== '');
}

/**
 * 這一區的「其他」填了內容，卻沒有在備註寫明是什麼設備（#1316）。契約只印「其他×1 無」時，可能被主張這一區其他設備都算在內。
 * 自己加的列另有名稱欄，由呼叫端看 `item`。
 */
export function lacksOtherItemName(row: RepairRow<'note'>): boolean {
  return !row.extra && row.item === OTHER_ITEM && row.entry.note === '' && isRepairRowFilled(row);
}
export const OTHER_ITEM_NAME_MESSAGE = '請在備註寫明是什麼設備或設施';
