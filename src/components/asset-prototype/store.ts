import { startStore, storeKeyOf, type AssetParams } from '@/lib/design-system/prototype-asset/pages';
import type { Store } from '@/lib/design-system/prototype-asset/store';

// 兩頁共用的記憶體：在主頁記的事，到賣掉那一頁也看得到。只在瀏覽器裡，重新整理就回到起點；伺服器端永遠是起點的樣子。

/** 每個起點的初始資料，只算一次。內容不會被改（每個動作都回一份新的）。 */
const starts = new Map<string, Store>();
const live = new Map<string, Store>();
const listeners = new Set<() => void>();

export function startOf(p: AssetParams): Store {
  const key = storeKeyOf(p);
  const found = starts.get(key) ?? startStore(p);
  starts.set(key, found);
  return found;
}
export const storeOf = (p: AssetParams): Store => live.get(storeKeyOf(p)) ?? startOf(p);
export function setStore(p: AssetParams, next: Store | null): void {
  if (next) live.set(storeKeyOf(p), next);
  else live.delete(storeKeyOf(p));
  listeners.forEach((run) => run());
}
export function subscribe(run: () => void): () => void {
  listeners.add(run);
  return () => listeners.delete(run);
}
