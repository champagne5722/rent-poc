// 一次造訪（#824）：同一個瀏覽器分頁，30 分鐘沒有動作就算結束。存在 sessionStorage，不用 cookie。
// 純函式，儲存與送出在 track.ts。

export interface Visit {
  id: string;
  /** 最後一次動作的時間（毫秒） */
  last: number;
  /** 這次造訪點進過的租屋。只留在瀏覽器，用來避免重複計算，不送出 */
  opened: string[];
  /** 這個分頁送過詢問的租屋。換造訪也保留：重複送出的詢問不重算 */
  inquired: string[];
}

export const VISIT_IDLE_MS = 30 * 60 * 1000;

/** 讀出目前的造訪。沒有、格式壞掉或太久沒有動作時換一個新的。 */
export function currentVisit(stored: string | null, now: number, newId: () => string): Visit {
  let old: Partial<Visit> | null = null;
  try {
    old = stored ? (JSON.parse(stored) as Partial<Visit>) : null;
  } catch {
    // 格式壞掉時當成沒有
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const inquired = list(old?.inquired);
  if (!old || typeof old.id !== 'string' || typeof old.last !== 'number' || now - old.last > VISIT_IDLE_MS) return { id: newId(), last: now, opened: [], inquired };
  return { id: old.id, last: now, opened: list(old.opened), inquired };
}

/** 第一次才算。回傳要不要記，以及更新後的造訪。 */
export function countOnce(visit: Visit, kind: 'opened' | 'inquired', listingId: string): { first: boolean; visit: Visit } {
  if (visit[kind].includes(listingId)) return { first: false, visit };
  return { first: true, visit: { ...visit, [kind]: [...visit[kind], listingId] } };
}
