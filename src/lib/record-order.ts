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

// 列表版型（#1131、#1128 G18）：列表存每一列的詳情網址，鍵是列表的網址。詳情頁用自己的網址找位置，
// 上一筆、下一筆直接是網址，所以一個列表混了不同種類的詳情頁（審核台）也能連看。
// 「從列表打開」另記一個標記：在列表上點一列、或在詳情頁點上一筆、下一筆時寫入那一筆的網址。
// 列表每次存順序時清掉標記，所以回到列表後直接打詳情的網址，看不到「第 n／共 m」。
const listKey = (listPath: string) => `rent-poc:order:list:${listPath}`;
const openedKey = (listPath: string) => `rent-poc:order:opened:${listPath}`;

export function rememberListOrder(listPath: string, hrefs: readonly string[]): void {
  try {
    sessionStorage.setItem(listKey(listPath), JSON.stringify(hrefs));
    sessionStorage.setItem(openedKey(listPath), '');
  } catch {
    // 上一筆、下一筆只是輔助，存不了就不顯示
  }
}

export function markOpenedFromList(listPath: string, href: string): void {
  try {
    sessionStorage.setItem(openedKey(listPath), href);
  } catch {
    // 同上
  }
}

export function recallListPosition(listPath: string, href: string): RecordPosition | null {
  try {
    if (sessionStorage.getItem(openedKey(listPath)) !== href) return null;
    return positionIn(parseOrder(sessionStorage.getItem(listKey(listPath))), href);
  } catch {
    return null;
  }
}
