// 從列表打開一筆之後，詳情頁首的「第 n／共 m」與上一筆、下一筆（#877）。
// 列表把畫面上看得到的順序存在這個分頁的 sessionStorage，詳情頁讀回來。直接開網址時沒有順序，頁首不顯示。
// 只存 ID，不存名稱或其他資料。讀寫失敗（例如瀏覽器停用儲存）時當作沒有順序。

export type OrderedList = 'contracts' | 'cases';

export interface RecordPosition {
  /** 第幾筆，從 1 起算。 */
  index: number;
  total: number;
  prev: string | null;
  next: string | null;
}

const storageKey = (list: OrderedList) => `rent-poc:order:${list}`;

export function positionIn(ids: readonly string[], id: string): RecordPosition | null {
  const at = ids.indexOf(id);
  if (at < 0) return null;
  return { index: at + 1, total: ids.length, prev: ids[at - 1] ?? null, next: ids[at + 1] ?? null };
}

export function parseOrder(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every((v): v is string => typeof v === 'string') ? value : [];
  } catch {
    return [];
  }
}

export function rememberOrder(list: OrderedList, ids: readonly string[]): void {
  try {
    sessionStorage.setItem(storageKey(list), JSON.stringify(ids));
  } catch {
    // 上一筆、下一筆只是輔助，存不了就不顯示
  }
}

export function recallPosition(list: OrderedList, id: string): RecordPosition | null {
  try {
    return positionIn(parseOrder(sessionStorage.getItem(storageKey(list))), id);
  } catch {
    return null;
  }
}
