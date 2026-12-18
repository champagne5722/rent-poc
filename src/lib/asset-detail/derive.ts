import type { AssetFact, AssetHolding } from '../asset-list/row';

// 資產詳情屬性欄的文字（#888）。純函式，不讀資料。

const NO_ARRANGEMENT = '還沒有出租安排';

/**
 * 出租方式：每個租賃單位由 case-model 的 deriveOwnerUnitView 推導（asset-list 的 AssetUnit.rentalMode）；
 * 這裡只把各單位的結果合成一句，不自己判斷。各單位相同時只寫一次，不同時每種寫出租賃單位數。
 */
export function rentalModeSummary(units: readonly { rentalMode: string | null }[]): string {
  const modes = units.map((u) => u.rentalMode ?? NO_ARRANGEMENT);
  const distinct = [...new Set(modes)];
  if (distinct.length === 0) return NO_ARRANGEMENT;
  if (distinct.length === 1) return distinct[0];
  return distinct.map((m) => `${m}（${modes.filter((x) => x === m).length} 個租賃單位）`).join('、');
}

/**
 * 持有方式與依據：同名的列合成一列。公同共有一定寫出依據，資料沒有記時寫「未載明」（data-model 2.1：依據記未載明）。
 */
export function holdingFacts(holding: AssetHolding): AssetFact[] {
  const out: AssetFact[] = [{ label: '持有方式', value: holding.text }];
  for (const line of holding.lines) {
    // 公同共有的「共有人」也是所有權人：屬性欄統一寫「所有權人」
    const label = line.label === '共有人' ? '所有權人' : line.label;
    const same = out.find((f) => f.label === label);
    if (same) same.value = `${same.value}、${line.value}`;
    else out.push({ label, value: line.value });
  }
  if (holding.form === 'joint_ownership' && !out.some((f) => f.label === '依據')) out.push({ label: '依據', value: '未載明' });
  return out;
}
