import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asCallerOf, setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';

// 守門：請求身分查過之後、動資料之前被移出組織的人，不論呼叫哪一個 API，都得到一般的拒絕：不會成功，也不是伺服器錯誤（議題 #1789）。
// 逐一呼叫 src/app/api 底下每一個 route 的每一種方法。新的 route 自動納入。
// 拒絕寫入由 withTx 保證（with-tx.pg.test.ts、org-membership-race.pg.test.ts）；這裡看那個拒絕有沒有轉成回應。請求內容是空的，所以有些 route 在查身分之前就回 400。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const API = join(__dirname, '..', '..', 'app', 'api');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === 'route.ts' ? [path] : [];
  });
}

let kit: RouteDb;
let stale: Extract<RequestContext, { kind: 'org' }>;
beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  stale = { kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: newUlid(), partyId: newUlid(), role: 'admin', requestId: 't' };
  // 有帳號、沒有成員資格：測試工具只替沒有帳號的人補資格
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stale@example.com', '被移除的人')`, [stale.partyId]);
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [stale.userId, stale.partyId]);
  });
}, 120_000);
afterAll(async () => {
  await kit.close();
});

/** 本來就不需要組織身分、或只回登入狀態的方法。其他方法回成功就是漏了檢查。 */
const NO_ORG_DATA = new Set([
  'POST auth/logout',
  'GET auth/me',
  'GET health',
  'GET meta',
  'GET practice-entities/lookup',
  'GET registry/areas',
  'GET rent/listings',
  'POST webhooks/dottedsign',
]);

describe('已經不是成員的人呼叫 API', () => {
  const files = routeFiles(API);
  it('掃得到 route', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  for (const file of files) {
    const name = relative(API, file).split(sep).join('/').replace('/route.ts', '');
    it(name, async () => {
      const route = (await import(file)) as Record<string, ((request: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>) | undefined>;
      const params = Object.fromEntries([...name.matchAll(/\[(?:\.\.\.)?(\w+)\]/g)].map((m) => [m[1], newUlid()]));
      for (const method of METHODS) {
        const handler = route[method];
        if (!handler) continue;
        const request = new NextRequest(`http://localhost/api/${name}`, { method, ...(method === 'GET' ? {} : { body: JSON.stringify({}), headers: { 'content-type': 'application/json' } }) });
        const response = await asCallerOf(stale, () => handler(request, { params: Promise.resolve(params) }));
        // 503 是這個環境沒有設定的服務（例如排程的金鑰），和身分無關
        expect(response.status, `${method} ${name}`).not.toBe(500);
        expect(response.status < 300, `${method} ${name}：回 ${response.status}`).toBe(NO_ORG_DATA.has(`${method} ${name}`));
      }
    });
  }
});
