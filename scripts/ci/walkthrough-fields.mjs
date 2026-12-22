// 五種業務走查（#1278）：把一份契約欄位的值展開成「欄位路徑加值」的清單，給走查在草稿續編頁逐欄填寫。純函式，不碰瀏覽器。
// 欄位在畫面上的 id 與草稿欄位清單的錨點同一個規則（src/lib/contract-draft/spec.ts 的 anchorId）：f- 加路徑，用連字號接起來。

export const fieldId = (path) => `f-${path.join('-')}`;

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const sameKey = (list, path) => (list ?? []).some((p) => p.join('.') === path.join('.'));

/**
 * @param {Record<string, unknown>} fields 契約欄位
 * @param {{ period?: string[][], items?: string[][], checks?: string[][], presence?: string[][] }} kinds 整個當成一個欄位的路徑：
 *   period 是 { unit, count }，items 是設備清單，checks 是複選，presence 是「有或沒有」的物件（先勾選，再展開子欄位）。
 * @returns {Array<{ path: string[], value: unknown, kind?: string }>} 值是空字串、null、空陣列的略過；沒有指定種類的陣列也略過。
 */
export function flattenFields(fields, kinds = {}) {
  const out = [];
  const walk = (value, path) => {
    for (const [key, child] of Object.entries(value)) {
      const here = [...path, key];
      if (child === null || child === undefined || child === '') continue;
      if (sameKey(kinds.period, here)) out.push({ path: here, value: child, kind: 'period' });
      else if (sameKey(kinds.items, here)) {
        if (Array.isArray(child) && child.length > 0) out.push({ path: here, value: child, kind: 'items' });
      } else if (sameKey(kinds.checks, here)) {
        if (Array.isArray(child) && child.length > 0) out.push({ path: here, value: child, kind: 'checks' });
      } else if (sameKey(kinds.presence, here)) {
        out.push({ path: here, value: true, kind: 'presence' });
        if (isPlainObject(child)) walk(child, here);
      } else if (isPlainObject(child)) walk(child, here);
      else if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') out.push({ path: here, value: child });
    }
  };
  walk(fields, []);
  return out;
}
