// vitest 的外掛：測試載入 route handler 時，把匯出的 GET、POST… 包一層檢查（#1720）。
//
// 被拒絕的請求不得留下寫入。檢查本體在 src/lib/pg/half-write-test-kit.ts 的 auditedRoute：
// route 回應 400 以上，過程中卻有交易提交了寫入時，丟錯讓測試失敗。
// 包在這裡而不是改每一支 route：正式程式不變，而且之後新增的 route 自動受檢。
//
// 只認 `export async function <方法>(` 這一種寫法（目前 310 支都是）。
// 其他匯出寫法這裡包不到，由 scripts/ci/route-audit-plugin.test.mjs 列出磁碟上的 route 檔逐一確認都包得到。

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const HANDLER = new RegExp(`^export\\s+async\\s+function\\s+(${METHODS.join('|')})\\s*\\(`, 'gm');
const ANY_HANDLER_EXPORT = new RegExp(`^export\\s+(?:(?:async\\s+)?function\\s*\\*?|const|let|var)\\s+(${METHODS.join('|')})\\b|^export\\s*\\{[^}]*\\b(${METHODS.join('|')})\\b`, 'gm');

export const ROUTE_FILE = /\/src\/app\/api\/.*\/route\.ts$/;
export const AUDIT_MODULE = '@/lib/pg/half-write-test-kit';

/** route 檔匯出了哪些 HTTP 方法（任何寫法）。 */
export function exportedMethods(code) {
  const found = new Set();
  for (const match of code.matchAll(ANY_HANDLER_EXPORT)) found.add(match[1] ?? match[2]);
  return [...found].sort();
}

/**
 * 把 `export async function POST(` 改名成內部函式，檔尾再匯出包過的版本。
 * 回傳改過的程式與包到的方法。沒有可包的 handler 時 code 原樣回傳。
 */
export function wrapRouteHandlers(code, label) {
  const wrapped = [];
  const renamed = code.replace(HANDLER, (_all, method) => {
    wrapped.push(method);
    return `async function __audited_${method}(`;
  });
  if (wrapped.length === 0) return { code, wrapped };
  const tail = [
    `import { auditedRoute as __auditedRoute } from ${JSON.stringify(AUDIT_MODULE)};`,
    ...wrapped.map((method) => `export const ${method} = __auditedRoute(__audited_${method}, ${JSON.stringify(`${method} ${label}`)});`),
  ];
  return { code: `${renamed}\n${tail.join('\n')}\n`, wrapped };
}

/** 從絕對路徑取 `/api/...` 的標籤，錯誤訊息用。 */
export function routeLabel(id) {
  const at = id.indexOf('/src/app/api/');
  return id.slice(at + '/src/app'.length).replace(/\/route\.ts$/, '');
}

export function routeAuditPlugin() {
  return {
    name: 'rent-poc:route-half-write-audit',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0];
      if (!ROUTE_FILE.test(file)) return null;
      const result = wrapRouteHandlers(code, routeLabel(file));
      return result.wrapped.length === 0 ? null : { code: result.code, map: null };
    },
  };
}
