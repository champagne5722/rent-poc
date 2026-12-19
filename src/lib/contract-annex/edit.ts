import type { ConditionAnnex, RepairAnnex, RepairEntry } from '../master-lease-annex/types';

// 附件的編輯（#862）：純函式，回傳新物件，不改傳入的物件。畫面只管把操作轉成這些呼叫。

/** 選一個項目。同一個鍵只留一個值；value 是 null 時取消。 */
export function chooseOption(annex: ConditionAnnex, key: string, value: string | null): ConditionAnnex {
  const choices = { ...annex.choices };
  const values = { ...annex.values };
  if (value === null) {
    delete choices[key];
    // 取消勾選時，同一個鍵的數量或文字一起清掉（附屬設備的數量），不留看不到的舊值
    delete values[key];
  } else choices[key] = value;
  return { ...annex, choices, values };
}

export function setValue(annex: ConditionAnnex, key: string, text: string): ConditionAnnex {
  return { ...annex, values: { ...annex.values, [key]: text } };
}

export function setFilledOn(annex: ConditionAnnex, date: string): ConditionAnnex {
  return { ...annex, filledOn: date };
}

/** 改官方列出的設備。key 是「區域:設備」。 */
export function patchEntry(annex: RepairAnnex, key: string, patch: Partial<RepairEntry>): RepairAnnex {
  return { ...annex, entries: { ...annex.entries, [key]: { ...annex.entries[key], ...patch } } };
}

export function addExtra(annex: RepairAnnex): RepairAnnex {
  return { ...annex, extras: [...annex.extras, { item: '' }] };
}

export function patchExtra(annex: RepairAnnex, index: number, patch: Partial<RepairEntry & { item: string }>): RepairAnnex {
  return { ...annex, extras: annex.extras.map((extra, i) => (i === index ? { ...extra, ...patch } : extra)) };
}

export function removeExtra(annex: RepairAnnex, index: number): RepairAnnex {
  return { ...annex, extras: annex.extras.filter((_, i) => i !== index) };
}
