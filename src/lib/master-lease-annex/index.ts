// 附件一「租賃標的現況確認書」（#862、ADR-0112 決議 5）：內容的形狀、產出文字與缺漏檢核。
// 包租契約書範本 v4 起附在同一份文件。只有純函式，沒有 fs，client 端也能引用。PDF 的畫法在 pdf-condition-annex.ts。

import { box, fill, rocDate } from '../official-forms';
import { isCalendarDate } from '../review-period';
import { CONDITION_ANNEX_EQUIPMENT, CONDITION_ANNEX_ITEMS, CONDITION_ANNEX_VERSION } from './definition';
import type { AnnexSigningMethod, ConditionAnnex } from './types';

export { CONDITION_ANNEX_DEVIATIONS, CONDITION_ANNEX_EQUIPMENT, CONDITION_ANNEX_ITEMS, CONDITION_ANNEX_VERSION } from './definition';
export type { AnnexSigningMethod, ConditionAnnex } from './types';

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

/** 12 項的文字。沒有內容時是官方的空白表單。 */
export function renderConditionAnnex(annex: ConditionAnnex | undefined): ConditionAnnexRow[] {
  return CONDITION_ANNEX_ITEMS.map(({ no, content, remark }) => ({
    no,
    content: content
      .replace(/\[([^\]=]+)=([^\]]+)\]/g, (_mark, key: string, value: string) => box(read(annex?.choices, key) === value))
      .replace(/\{([^}]+)\}/g, (_mark, key: string) => fill(read(annex?.values, key))),
    remark,
  }));
}

/** 附件一簽署欄的日期句。電子簽署以完成日為準；紙本簽署由簽署人自己填。PDF 與畫面用同一句。 */
export function conditionAnnexSigningDateLine(signingMethod: AnnexSigningMethod): string {
  return signingMethod === 'paper' ? '簽章日期：＿年＿月＿日' : '簽章日期：以電子簽署完成日為準';
}

/** 「填表日期民國＿年＿月＿日」。 */
export function conditionAnnexDateLine(annex: ConditionAnnex | undefined): string {
  return `填表日期民國${rocDate(read(annex, 'filledOn'))}`;
}

/** 缺漏的說明，每一條帶官方的項次。沒有問題回空陣列。 */
export function conditionAnnexIssues(annex: ConditionAnnex | undefined): string[] {
  const issues: string[] = [];
  const choice = (key: string) => read(annex?.choices, key);
  const value = (key: string) => read(annex?.values, key);
  const add = (no: number, missing: boolean, message: string) => {
    if (missing) issues.push(`現況確認書第 ${no} 項${message}`);
  };
  /** 選了「其他」就要寫內容。 */
  const handlingMissing = (key: string) => choice(key) === '' || (choice(key) === 'other' && value(`${key}Other`) === '');

  if (!isCalendarDate(read(annex, 'filledOn'))) issues.push('現況確認書請填填表日期');

  add(1, choice('unregistered') === '', '請選有無未登記之改建、增建、加建或違建');
  if (choice('unregistered') === 'yes') {
    const places: [string, string[]][] = [
      ['unregisteredFirst', ['unregisteredFirstArea']],
      ['unregisteredFloor', ['unregisteredFloorNo', 'unregisteredFloorArea']],
      ['unregisteredRoof', ['unregisteredRoofArea']],
      ['unregisteredOther', ['unregisteredOtherPlace', 'unregisteredOtherArea']],
    ];
    const chosen = places.filter(([key]) => choice(key) === 'on');
    add(1, chosen.length === 0 || chosen.some(([, keys]) => keys.some((k) => value(k) === '')), '請選未登記部分的位置並填面積');
  }
  add(2, value('buildingType') === '', '請填建物型態');
  add(2, ['rooms', 'halls', 'baths'].some((k) => value(k) === ''), '請填房、廳、衛的數量');
  add(2, choice('partition') === '', '請選有無隔間');
  add(4, choice('smokeAlarm') === '', '請選有無住宅用火災警報器');
  add(4, choice('fireEquipment') === '', '請選有無其他消防設施');
  add(4, choice('fireEquipment') === 'yes' && value('fireEquipment1') === '', '請填其他消防設施的項目');
  add(4, choice('fireInspection') === '', '請選有無定期辦理消防安全檢查');
  add(5, choice('leak') === '', '請選有無滲漏水');
  add(5, choice('leak') === 'yes' && value('leakPlace') === '', '請填滲漏水處');
  add(5, choice('leak') === 'yes' && handlingMissing('leakHandling'), '請選滲漏水的處理方式');
  add(6, choice('radiationTest') === '', '請選有無做過輻射屋檢測');
  add(6, choice('radiationTest') === 'yes' && choice('radiationAbnormal') === '', '請選輻射檢測是否異常');
  add(6, choice('radiationAbnormal') === 'yes' && handlingMissing('radiationHandling'), '請選輻射異常的處理方式');
  add(7, choice('chlorideTest') === '', '請選有無做過氯離子含量檢測');
  add(7, choice('chlorideTest') === 'yes' && value('chlorideResult') === '', '請填氯離子檢測結果');
  add(8, choice('deathDuring') === '', '請選產權持有期間有無非自然死亡之情事');
  add(8, choice('deathBefore') === '', '請選產權持有前有無非自然死亡之情事');
  add(9, choice('water') === '', '請選供水及排水是否正常');
  add(9, choice('water') === 'no' && choice('waterRepair') === '', '請選由誰負責維修');
  add(10, choice('bylaws') === '', '請選有無公寓大廈規約');
  add(10, choice('bylaws') === 'yes' && choice('bylawsAttached') === '', '請選有無檢附規約');
  add(11, choice('committee') === '', '請選有無管理委員會');
  add(11, choice('committee') === 'yes' && choice('managementFee') === '', '請選租賃住宅管理費的繳納方式');
  for (const [key, label] of [['managementFee', '租賃住宅管理費'], ['parkingFee', '停車位管理費']] as const) {
    const suffix = choice(key).replace(/^./, (c) => c.toUpperCase());
    add(11, suffix !== '' && value(`${key}${suffix}`) === '', `請填${label}的金額`);
  }
  add(11, choice('arrears') === '', '請選有無積欠管理費');
  add(11, choice('arrears') === 'yes' && value('arrearsAmount') === '', '請填積欠的管理費金額');
  return issues;
}
