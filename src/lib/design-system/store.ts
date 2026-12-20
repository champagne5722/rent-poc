import type { Tx } from '../pg/with-tx';
import { isHex, type Hex } from './brand';

// 品牌色的儲存（control.platform_theme，全平台一筆）。沒有列代表用主題檔的預設值。
// 讀取：任何脈絡都能讀（app_rw 有 SELECT）。寫入：只經資料庫函式 control.set_platform_brand，
// 它檢查平台營運者身分與色碼格式，並在同一個交易寫稽核事件 platform_theme.update。

/** 目前的覆寫值。沒有覆寫是 null。資料庫的值不是 #rrggbb 時（CHECK 擋得住，這裡再擋一次）當成沒有覆寫。 */
export async function readBrandOverride(tx: Tx): Promise<Hex | null> {
  const { rows } = await tx.query<{ brand: string }>(`SELECT brand FROM control.platform_theme WHERE id`);
  const brand = rows[0]?.brand;
  return isHex(brand) ? brand : null;
}

/**
 * 寫入品牌色，null 代表還原成預設。必須在平台營運者的脈絡內（withTx 的 operator 脈絡，組織是平台組織），否則資料庫以 42501 拒絕。
 * 回傳這次有沒有變更；值相同時不寫稽核。對比的檢查在呼叫端（route）：底色的正本在主題檔。
 */
export async function writeBrandOverride(tx: Tx<'operator'>, brand: Hex | null): Promise<{ changed: boolean }> {
  if (brand !== null && !isHex(brand)) throw new Error('品牌色必須是小寫的 #rrggbb');
  const { rows } = await tx.query<{ changed: boolean }>(`SELECT changed FROM control.set_platform_brand($1)`, [brand]);
  return { changed: rows[0].changed };
}
