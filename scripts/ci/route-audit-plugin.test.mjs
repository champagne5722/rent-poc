import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { exportedMethods, ROUTE_FILE, routeLabel, wrapRouteHandlers } from './route-audit-plugin.mjs';

// route 的自動檢查（#1720）只認 `export async function <方法>(`。這裡列出磁碟上全部的 route 檔，
// 確認每一支匯出的每一個方法都包得到：有人改用別的匯出寫法時，這裡失敗，不會靜靜地漏檢。

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API = path.join(ROOT, 'src/app/api');

function routeFiles(dir = API) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === 'route.ts' ? [full] : [];
  });
}

test('wrapRouteHandlers：改名並在檔尾匯出包過的版本', () => {
  const source = "import x from 'y';\nexport async function POST(request: Request) {\n  return x(request);\n}\nexport async function GET() {\n  return x();\n}\n";
  const { code, wrapped } = wrapRouteHandlers(source, '/api/cases/[id]');
  assert.deepEqual(wrapped, ['POST', 'GET']);
  assert.match(code, /^async function __audited_POST\(request: Request\) \{$/m);
  assert.match(code, /^export const POST = __auditedRoute\(__audited_POST, "POST \/api\/cases\/\[id\]"\);$/m);
  assert.match(code, /^export const GET = __auditedRoute\(__audited_GET, "GET \/api\/cases\/\[id\]"\);$/m);
  assert.doesNotMatch(code, /^export async function/m);
});

test('wrapRouteHandlers：沒有 handler 的檔原樣回傳', () => {
  const source = 'export const dynamic = "force-dynamic";\n';
  assert.deepEqual(wrapRouteHandlers(source, '/api/x'), { code: source, wrapped: [] });
});

test('routeLabel 與 ROUTE_FILE：只認 src/app/api 底下的 route.ts', () => {
  assert.equal(routeLabel('/repo/src/app/api/cases/[id]/move-out/route.ts'), '/api/cases/[id]/move-out');
  assert.ok(ROUTE_FILE.test('/repo/src/app/api/health/route.ts'));
  assert.ok(!ROUTE_FILE.test('/repo/src/app/api/cases/case-move-out.route.test.ts'));
  assert.ok(!ROUTE_FILE.test('/repo/src/app/cases/page.tsx'));
});

test('磁碟上每一支 route 匯出的每一個方法都包得到', () => {
  const files = routeFiles();
  assert.ok(files.length > 200, `route 檔只找到 ${files.length} 支，路徑可能改了`);
  const missed = [];
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    const exported = exportedMethods(code);
    const wrapped = wrapRouteHandlers(code, routeLabel(file)).wrapped.sort();
    assert.ok(exported.length > 0, `${path.relative(ROOT, file)} 沒有匯出任何 HTTP 方法`);
    if (exported.join() !== wrapped.join()) missed.push(`${path.relative(ROOT, file)}：匯出 ${exported.join('、')}，包到 ${wrapped.join('、') || '無'}`);
  }
  assert.deepEqual(missed, [], '這些 route 的匯出寫法包不到。改回 `export async function <方法>(`，或擴充 route-audit-plugin.mjs');
});
