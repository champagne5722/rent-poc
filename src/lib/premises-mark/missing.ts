import type { MissingPremisesItem, PremisesMark, PremisesMarkItem } from './types';

// 「契約需要的項目還差哪幾項」只寫在這裡（#1480，規格 #1478 第 5 點）。
// 物件的讀取介面用它回報物件還差哪幾項。#1337 的送簽前檢查對契約上的標示呼叫同一個函式，不另寫一份必填集合。
//
// 必填的規則：
// - 段與地號必填。小段得留空：有的段沒有小段（#1478 留言，主控 2026-12-25）。
// - 專有部分面積共計必填。
// - 主建物至少一層，用途必填。
// - 車位有無必須選。選有車位時，汽車與機車個數兩種都要填，沒有的填 0，而且不得都是 0。
//   有汽車位時，地上或地下、樓層、平面或機械、編號都必填。有機車位時，樓層與編號必填。
// - 無門牌時，房屋稅籍編號必填。
// - 附屬建物與共有部分得不填。

/** 每一項的中文標籤，照 #1337 欄位清單的標籤。 */
export const PREMISES_MARK_ITEM_LABELS: Readonly<Record<PremisesMarkItem, string>> = {
  houseTaxNo: '房屋稅籍編號',
  landSection: '基地坐落：段',
  landLotNos: '地號',
  exclusiveArea: '專有部分面積共計',
  mainFloors: '主建物各層面積',
  mainUse: '主建物用途',
  hasParking: '車位',
  parkingSpaces: '車位個數',
  carParking: '汽車停車位的位置',
  motorcycleParking: '機車停車位的位置',
};

const filled = (value: string | undefined): boolean => typeof value === 'string' && value.trim() !== '';

/** 讀一份登記標示，回傳契約需要但還沒填的項目。沒有登記標示（null）時列出所有基本的必填項目。 */
export function missingPremisesItems(mark: PremisesMark | null): MissingPremisesItem[] {
  const m = mark ?? {};
  const missing: PremisesMarkItem[] = [];
  if (m.noDoorplate === true && !filled(m.houseTaxNo)) missing.push('houseTaxNo');
  if (!filled(m.landSection)) missing.push('landSection');
  if (!filled(m.landLotNos)) missing.push('landLotNos');
  if (m.exclusiveArea === undefined) missing.push('exclusiveArea');
  if (!m.mainFloors || m.mainFloors.length === 0) missing.push('mainFloors');
  if (!filled(m.mainUse)) missing.push('mainUse');
  if (m.hasParking === undefined) missing.push('hasParking');
  if (m.hasParking === true) {
    const cars = m.carSpaces ?? 0;
    const motorcycles = m.motorcycleSpaces ?? 0;
    // 兩種個數都要填，沒有的填 0；只填一種時契約不得把另一種印成 0 個（#1337）
    if (m.carSpaces === undefined || m.motorcycleSpaces === undefined || (cars === 0 && motorcycles === 0)) missing.push('parkingSpaces');
    const car = m.carParking ?? {};
    if (cars > 0 && !(car.level && filled(car.floor) && car.kind && filled(car.spaceNo))) missing.push('carParking');
    const motorcycle = m.motorcycleParking ?? {};
    if (motorcycles > 0 && !(filled(motorcycle.floor) && filled(motorcycle.spaceNo))) missing.push('motorcycleParking');
  }
  return missing.map((key) => ({ key, label: PREMISES_MARK_ITEM_LABELS[key] }));
}
