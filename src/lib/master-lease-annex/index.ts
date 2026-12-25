// 附件一「租賃標的現況確認書」（#862、ADR-0112 決議 5）：內容的形狀、產出文字與缺漏檢核。
// 包租契約書範本 v4 起附在同一份文件。只有純函式，沒有 fs，client 端也能引用。PDF 的畫法在 pdf-condition-annex.ts。
// 住宅轉租契約書範本 v4 起也附附件一（#1318），文字照轉租公告（sublease.ts）。函式的 variant 參數選公告，沒帶是包租。
// 住宅租賃契約書範本 v7 起也附附件一（#1338），文字照住宅租賃公告（lease.ts），第 12 項由設備表產生（leaseConditionAnnexOf）。

import { box, fill, rocDate } from '../official-forms';
import { isCalendarDate } from '../review-period';
import { CONDITION_ANNEX_EQUIPMENT, CONDITION_ANNEX_ITEMS, CONDITION_ANNEX_VERSION, type ConditionAnnexItem } from './definition';
import { LEASE_CONDITION_ANNEX_ITEMS } from './lease';
import { SUBLEASE_AGREEMENT_KEYS, SUBLEASE_CONDITION_ANNEX_ITEMS, SUBLEASE_CONDITION_ANNEX_V4_ITEMS } from './sublease';
import type { AnnexSigningMethod, ConditionAnnex, ConditionAnnexVariant } from './types';

export { CONDITION_ANNEX_DEVIATIONS, CONDITION_ANNEX_EQUIPMENT, CONDITION_ANNEX_ITEMS, CONDITION_ANNEX_VERSION } from './definition';
export { SUBLEASE_CONDITION_ANNEX_DEVIATIONS, SUBLEASE_CONDITION_ANNEX_ITEMS, SUBLEASE_CONDITION_ANNEX_SIGNERS } from './sublease';
export { LEASE_CONDITION_ANNEX_DEVIATIONS, LEASE_CONDITION_ANNEX_EQUIPMENT_ITEM, LEASE_CONDITION_ANNEX_ITEMS, LEASE_CONDITION_ANNEX_SIGNERS } from './lease';
export type { AnnexSigningMethod, ConditionAnnex, ConditionAnnexVariant } from './types';

/** 這份公告的 12 項。 */
export function conditionAnnexItemsOf(variant: ConditionAnnexVariant = 'master_lease'): readonly ConditionAnnexItem[] {
  return ITEMS[variant];
}

const ITEMS: Record<ConditionAnnexVariant, readonly ConditionAnnexItem[]> = {
  master_lease: CONDITION_ANNEX_ITEMS,
  sublease: SUBLEASE_CONDITION_ANNEX_ITEMS,
  sublease_v4: SUBLEASE_CONDITION_ANNEX_V4_ITEMS,
  lease: LEASE_CONDITION_ANNEX_ITEMS,
};

/** 每個勾選鍵在這份公告能選的值，取自內容標記。 */
const OPTIONS: Record<ConditionAnnexVariant, ReadonlyMap<string, ReadonlySet<string>>> = {
  master_lease: optionsOf(CONDITION_ANNEX_ITEMS),
  sublease: optionsOf(SUBLEASE_CONDITION_ANNEX_ITEMS),
  sublease_v4: optionsOf(SUBLEASE_CONDITION_ANNEX_V4_ITEMS),
  lease: optionsOf(LEASE_CONDITION_ANNEX_ITEMS),
};

function optionsOf(items: readonly ConditionAnnexItem[]): ReadonlyMap<string, ReadonlySet<string>> {
  const map = new Map<string, Set<string>>();
  for (const { content, gate } of items) {
    if (gate) map.set(gate.key, new Set(['yes', 'no']));
    for (const [, key, value] of content.matchAll(/\[([^\]=]+)=([^\]]+)\]/g)) {
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(value);
    }
  }
  return map;
}

export const CONDITION_ANNEX_NUMBER = '附件一';
export const CONDITION_ANNEX_TITLE = '租賃標的現況確認書';

/** 什麼都沒填的附件一，印出來就是官方的空白表單。 */
export function blankConditionAnnex(): ConditionAnnex {
  return { version: CONDITION_ANNEX_VERSION, filledOn: '', choices: {}, values: {} };
}

/** 附屬設備的名稱比對：括號的全形半形不同視為同一項。 */
const equipmentName = (name: string) => name.trim().replace(/\(/g, '（').replace(/\)/g, '）');

/**
 * 預設內容：第 12 項由包租契約的設備清單帶入，其他項目空白。
 * 官方沒有列的設備寫在「其他」，所以契約條文與附件一列的設備一致。
 */
export function conditionAnnexFromEquipment(equipment: readonly { name: string; quantity: number }[]): ConditionAnnex {
  const annex = blankConditionAnnex();
  const others: string[] = [];
  for (const { name, quantity } of equipment) {
    const item = CONDITION_ANNEX_EQUIPMENT.find((e) => e.name === equipmentName(name));
    if (!item) {
      others.push(`${name}×${quantity}`);
      continue;
    }
    annex.choices[`equipment:${item.name}`] = 'on';
    if (item.unit) annex.values[`equipment:${item.name}`] = String(quantity);
  }
  if (others.length > 0) {
    annex.choices['equipment:other'] = 'on';
    annex.values['equipment:other'] = others.join('、');
  }
  return annex;
}

/**
 * 住宅租賃附件一的內容（#1338）：第 12 項附屬設備由契約的設備表產生，已存的第 12 項內容不算數，其他項目照存的內容。
 * 設備只在設備表填一次，所以契約條文、附件一與附件三列的設備一致。畫面與 PDF 用這一份。
 * 送簽前檢查（contract-types/lease.ts）直接傳存的 `fields.conditionAnnex`，不經這個函式；結果相同，因為缺漏檢核不檢查第 12 項（只看第 1 到 11 項），第 12 項是否由設備表覆蓋不影響結果。
 */
export function leaseConditionAnnexOf(annex: ConditionAnnex | undefined, equipment: readonly { name: string; quantity: number }[]): ConditionAnnex {
  const fromEquipment = conditionAnnexFromEquipment(equipment);
  const base = annex ?? blankConditionAnnex();
  const notEquipment = (source: unknown) =>
    Object.fromEntries(Object.entries(source && typeof source === 'object' ? (source as Record<string, string>) : {}).filter(([key]) => !key.startsWith('equipment:')));
  return {
    ...base,
    choices: { ...notEquipment(base.choices), ...fromEquipment.choices },
    values: { ...notEquipment(base.values), ...fromEquipment.values },
  };
}

/** 讀一個鍵。內容存在合約欄位的 JSON，形狀不對的值當成沒填，產出 PDF 才不會因為壞資料失敗。 */
function read(source: unknown, key: string): string {
  if (!source || typeof source !== 'object' || !Object.hasOwn(source, key)) return '';
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

export interface ConditionAnnexRow {
  no: number;
  content: string;
  remark: string;
}

/**
 * 包租契約已填的附件一帶入轉租契約（#1318）。屋況的事實照帶，業者能改；誰修繕、誰維修是各自契約的約定（SUBLEASE_AGREEMENT_KEYS），
 * 不帶入；轉租公告沒有的選項不帶入；填表日期留空。第 12 項附屬設備照轉租契約自己的設備清單，和條文列的設備一致。
 * 包租契約沒有附件一時，只帶入設備。
 */
export function subleaseConditionAnnexOf(
  master: ConditionAnnex | undefined,
  equipment: readonly { name: string; quantity: number }[],
): ConditionAnnex {
  const annex = conditionAnnexFromEquipment(equipment);
  if (!master) return annex;
  const carried = (key: string) => !key.startsWith('equipment:') && !SUBLEASE_AGREEMENT_KEYS.includes(key);
  for (const key of Object.keys(master.choices ?? {})) {
    const value = read(master.choices, key);
    if (carried(key) && OPTIONS.sublease.get(key)?.has(value)) annex.choices[key] = value;
  }
  for (const key of Object.keys(master.values ?? {})) {
    const value = read(master.values, key);
    if (carried(key) && value !== '') annex.values[key] = value;
  }
  return annex;
}

/** 讀一個勾選。值不在這份公告的選項內就當沒選（包租、轉租與住宅租賃都一樣）：畫面與 PDF 印空白勾選框，送簽前列為缺漏。 */
function readChoice(annex: ConditionAnnex | undefined, key: string, variant: ConditionAnnexVariant): string {
  const value = read(annex?.choices, key);
  return OPTIONS[variant].get(key)?.has(value) ? value : '';
}

/** 12 項的文字。沒有內容時是官方的空白表單。 */
export function renderConditionAnnex(annex: ConditionAnnex | undefined, variant: ConditionAnnexVariant = 'master_lease'): ConditionAnnexRow[] {
  return conditionAnnexItemsOf(variant).map(({ no, content, remark, gate }) => ({
    no,
    content: gate && readChoice(annex, gate.key, variant) === 'no' ? gate.noneText : content
      .replace(/\[([^\]=]+)=([^\]]+)\]/g, (_mark, key: string, value: string) => box(readChoice(annex, key, variant) === value))
      .replace(/\{([^}]+)\}/g, (_mark, key: string) => fill(read(annex?.values, key))),
    remark,
  }));
}

/** 附件一簽署欄的日期句。電子簽署以完成日為準；紙本簽署由簽署人自己填。PDF 與畫面用同一句。住宅租賃公告的紙本日期有「民國」二字。 */
export function conditionAnnexSigningDateLine(signingMethod: AnnexSigningMethod, variant: ConditionAnnexVariant = 'master_lease'): string {
  if (signingMethod !== 'paper') return '簽章日期：以電子簽署完成日為準';
  return variant === 'lease' ? '簽章日期：民國＿年＿月＿日' : '簽章日期：＿年＿月＿日';
}

/** 「填表日期民國＿年＿月＿日」。轉租與住宅租賃公告的表頭沒有「民國」二字：「填表日期＿年＿月＿日」。 */
export function conditionAnnexDateLine(annex: ConditionAnnex | undefined, variant: ConditionAnnexVariant = 'master_lease'): string {
  return `填表日期${variant === 'master_lease' ? '民國' : ''}${rocDate(read(annex, 'filledOn'))}`;
}

/** 缺漏的說明，每一條帶官方的項次。沒有問題回空陣列。送簽前檢核與畫面用這一份文字。 */
export function conditionAnnexIssues(annex: ConditionAnnex | undefined, variant: ConditionAnnexVariant = 'master_lease'): string[] {
  return conditionAnnexIssueList(annex, variant).map((issue) => issue.message);
}

/** 一條缺漏。`code` 是穩定的代碼，畫面用它對到附件的位置；`item` 是公告附件一的項次，填表日期是 null。 */
export interface ConditionAnnexIssue {
  code: string;
  item: number | null;
  message: string;
}

/** 缺漏清單，帶穩定的代碼（#1318）。文字和 conditionAnnexIssues 相同，順序也相同。 */
export function conditionAnnexIssueList(annex: ConditionAnnex | undefined, variant: ConditionAnnexVariant = 'master_lease'): ConditionAnnexIssue[] {
  const issues: ConditionAnnexIssue[] = [];
  const choice = (key: string) => readChoice(annex, key, variant);
  const value = (key: string) => read(annex?.values, key);
  const add = (no: number, missing: boolean, message: string, code: string) => {
    if (missing) issues.push({ code: `condition_annex.${code}`, item: no, message: `現況確認書第 ${no} 項${message}` });
  };
  /** 選了「其他」就要寫內容。 */
  const handlingMissing = (key: string) => choice(key) === '' || (choice(key) === 'other' && value(`${key}Other`) === '');

  if (!isCalendarDate(read(annex, 'filledOn'))) issues.push({ code: 'condition_annex.filled_on', item: null, message: '現況確認書請填填表日期' });

  add(1, choice('unregistered') === '', '請選有無未登記之改建、增建、加建或違建', 'item1.unregistered');
  if (choice('unregistered') === 'yes') {
    const places: [string, string[]][] = [
      ['unregisteredFirst', ['unregisteredFirstArea']],
      ['unregisteredFloor', ['unregisteredFloorNo', 'unregisteredFloorArea']],
      ['unregisteredRoof', ['unregisteredRoofArea']],
      ['unregisteredOther', ['unregisteredOtherPlace', 'unregisteredOtherArea']],
    ];
    const chosen = places.filter(([key]) => choice(key) === 'on');
    add(1, chosen.length === 0 || chosen.some(([, keys]) => keys.some((k) => value(k) === '')), '請選未登記部分的位置並填面積', 'item1.unregistered_place');
  }
  add(2, value('buildingType') === '', '請填建物型態', 'item2.building_type');
  add(2, ['rooms', 'halls', 'baths'].some((k) => value(k) === ''), '請填房、廳、衛的數量', 'item2.layout');
  add(2, choice('partition') === '', '請選有無隔間', 'item2.partition');
  // 住宅租賃第 3 項（#1338）：有車位時要選有無獨立權狀、有無檢附分管協議及圖說。沒有車位或還沒選不擋送簽
  if (variant === 'lease' && choice('parking') === 'yes') {
    add(3, choice('carDeed') === '', '請選有無獨立權狀', 'item3.car_deed');
    add(3, choice('carPlan') === '', '請選有無檢附分管協議及圖說', 'item3.car_plan');
  }
  add(4, choice('smokeAlarm') === '', '請選有無住宅用火災警報器', 'item4.smoke_alarm');
  add(4, choice('fireEquipment') === '', '請選有無其他消防設施', 'item4.fire_equipment');
  add(4, choice('fireEquipment') === 'yes' && value('fireEquipment1') === '', '請填其他消防設施的項目', 'item4.fire_equipment_items');
  add(4, choice('fireInspection') === '', '請選有無定期辦理消防安全檢查', 'item4.fire_inspection');
  add(5, choice('leak') === '', '請選有無滲漏水', 'item5.leak');
  add(5, choice('leak') === 'yes' && value('leakPlace') === '', '請填滲漏水處', 'item5.leak_place');
  add(5, choice('leak') === 'yes' && handlingMissing('leakHandling'), '請選滲漏水的處理方式', 'item5.leak_handling');
  add(6, choice('radiationTest') === '', '請選有無做過輻射屋檢測', 'item6.radiation_test');
  add(6, choice('radiationTest') === 'yes' && choice('radiationAbnormal') === '', '請選輻射檢測是否異常', 'item6.radiation_abnormal');
  add(6, choice('radiationAbnormal') === 'yes' && handlingMissing('radiationHandling'), '請選輻射異常的處理方式', 'item6.radiation_handling');
  add(7, choice('chlorideTest') === '', '請選有無做過氯離子含量檢測', 'item7.chloride_test');
  add(7, choice('chlorideTest') === 'yes' && value('chlorideResult') === '', '請填氯離子檢測結果', 'item7.chloride_result');
  if (variant === 'lease') {
    add(7, choice('chlorideTest') === 'yes' && choice('chlorideExceeded') === '', '請選有無超過容許值含量', 'item7.chloride_exceeded');
    add(7, choice('chlorideTest') === 'yes' && choice('chlorideExceeded') === 'yes' && handlingMissing('chlorideHandling'), '請選超過容許值的處理方式', 'item7.chloride_handling');
  }
  add(8, choice('deathDuring') === '', '請選產權持有期間有無非自然死亡之情事', 'item8.death_during');
  add(8, choice('deathBefore') === '', '請選產權持有前有無非自然死亡之情事', 'item8.death_before');
  add(9, choice('water') === '', '請選供水及排水是否正常', 'item9.water');
  if (variant === 'lease') add(9, choice('water') === 'no' && handlingMissing('waterHandling'), '請選供水及排水不正常的處理方式', 'item9.water_handling');
  else add(9, choice('water') === 'no' && choice('waterRepair') === '', '請選由誰負責維修', 'item9.water_repair');
  add(10, choice('bylaws') === '', '請選有無公寓大廈規約', 'item10.bylaws');
  add(10, choice('bylaws') === 'yes' && choice('bylawsAttached') === '', '請選有無檢附規約', 'item10.bylaws_attached');
  add(11, choice('committee') === '', '請選有無管理委員會', 'item11.committee');
  add(11, choice('committee') === 'yes' && choice('managementFee') === '', '請選租賃住宅管理費的繳納方式', 'item11.management_fee');
  for (const [key, label] of [['managementFee', '租賃住宅管理費'], ['parkingFee', '停車位管理費']] as const) {
    const suffix = choice(key).replace(/^./, (c) => c.toUpperCase());
    add(11, suffix !== '' && value(`${key}${suffix}`) === '', `請填${label}的金額`, `item11.${key === 'managementFee' ? 'management_fee' : 'parking_fee'}_amount`);
  }
  add(11, choice('arrears') === '', '請選有無積欠管理費', 'item11.arrears');
  add(11, choice('arrears') === 'yes' && value('arrearsAmount') === '', '請填積欠的管理費金額', 'item11.arrears_amount');
  return issues;
}
