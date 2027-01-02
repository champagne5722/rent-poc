import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../../next.config';
import Unauthorized from '../../app/unauthorized';
import { PATH_HEADER, SESSION_COOKIE } from '../auth/config';
import { seedUpcomingLease } from '../before-start-cancellation/test-kit';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '../pg/test-tx';
import { newUlid } from '../pg/ulid';
import { BODIES, FIXED_PARAMS, rowsFor } from './stale-membership-samples-test-kit';
import { renderServer, setupStaleMembership, type Call, type Outcome, type Read, type Row } from './stale-membership-test-kit';

// 守門：請求做到一半，這個人被移出組織或角色被改掉，不論是哪一個 API 或頁面、停在第幾個交易，都是一般的拒絕，不是伺服器錯誤（議題 #1789）。
// 逐一走過 src/app 底下每一個 route 的每一種方法、每一個頁面與 layout，新增的自動納入。每一個都這樣走：
//   1. 用示範種子的資料與真的登入紀錄呼叫一次，資格全程都在，數它開了幾個交易。
//   2. 對每一個交易再各呼叫兩次：在那個交易開始之前，被移出組織，或角色被改成唯讀。
// 身分、登錄、連結的代碼都走正式的查詢，沒有替身。拒絕寫入由 withTx 保證（with-tx.pg.test.ts、org-membership-race.pg.test.ts），這裡看拒絕有沒有變成回應。

const request = vi.hoisted(() => ({ token: '', path: '/' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: request.token }), getAll: () => [], has: () => true }),
  headers: async () => new Headers({ [PATH_HEADER]: request.path, cookie: `${SESSION_COOKIE}=${request.token}` }),
}));
// 上傳的檔案寫進這次測試自己的暫存資料夾
vi.mock('@/lib/db', async (original) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join: joinPath } = await import('node:path');
  return { ...(await original<object>()), DATA_DIR: mkdtempSync(joinPath(tmpdir(), 'stale-membership-')) };
});
// 字型由打包工具產生，測試裡沒有
vi.mock('next/font/google', () => ({ Huninn: () => ({ variable: '' }) }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), connection: async () => {} }));

const APP = join(__dirname, '..', '..', 'app');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function files(dir: string, names: string[]): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path, names);
      return names.includes(name) ? [path] : [];
    });
}
/** src/app 底下的資料夾路徑，去掉檔名與括號分組。 */
const nameOf = (file: string) =>
  relative(APP, file)
    .split(sep)
    .slice(0, -1)
    .filter((part) => !/^\(.*\)$/.test(part))
    .join('/');

/**
 * 不靠組織成員資格的入口：不必登入的、承租人的、平台營運者的，與屋主以案件當事人本人的身分使用的（最後三個；離開組織後仍是當事人，照樣能用）。
 * 它們不會因為離開組織被拒絕，只看有沒有伺服器錯誤。
 */
const NOT_FOR_MEMBERS =
  /^(auth|demo|desk|health|home|internal|meta|mock|onboarding|paper-confirm|practice-entities|proxy-confirm|registry|rent|settings\/design-system|sublease-consent|tenant|webhooks|confirm|login|cases\/\[id\]\/(master-lease-contract|mandator-contact)|owner\/cases\/\[id\]\/repairs)(\/|$)/;

const PARAM = /\[(\.\.\.)?(\w+)\]/g;
const valueOf = (key: string, row: Row) => row[key] ?? FIXED_PARAMS[key];
/** 路徑參數與填好的網址。 */
function address(name: string, row: Row): { params: Record<string, string | string[]>; url: string } {
  const values = Object.fromEntries([...name.matchAll(PARAM)].map((m) => [m[2], valueOf(m[2], row) ?? newUlid()]));
  const params = Object.fromEntries([...name.matchAll(PARAM)].map((m) => [m[2], m[1] ? [values[m[2]]] : values[m[2]]]));
  return { params, url: `/${name.replace(PARAM, (_, _rest, key) => values[key])}` };
}

let kit: Awaited<ReturnType<typeof setupStaleMembership>>;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupStaleMembership((token) => (request.token = token), async (call, read) => {
    await issueCertificate(call, read);
    await proposeCancellation(call, read);
  });
}, 400_000);
afterAll(async () => {
  await kit?.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/** 種子沒有點交證明：用正式的入口產出一份，點交證明底下的入口才走得到後面的交易。 */
async function issueCertificate(call: Call, read: Read): Promise<void> {
  const { POST } = await import('../../app/api/cases/[id]/inspections/[inspectionId]/certificates/route');
  for (const row of await read(`SELECT org_id, case_id id, id "inspectionId" FROM org.inspection_records WHERE state = 'confirmed' ORDER BY id`)) {
    const params = Promise.resolve({ id: row.id, inspectionId: row.inspectionId });
    const { status } = await call(row.org_id, 0, 'removed', false, () => POST(new NextRequest('http://localhost/', { method: 'POST' }), { params }));
    if (status === 201) return;
  }
  throw new Error('種子裡沒有能產出點交證明的點交紀錄');
}

/** 種子的自管租賃都已經起租：建兩件還沒起租的，其中一件用正式的入口送出起租前解除，它底下的入口才走得到後面的交易。 */
async function proposeCancellation(call: Call, read: Read): Promise<void> {
  const { POST } = await import('../../app/api/cases/[id]/before-start-cancellations/route');
  const [host] = await read<{ org_id: string; party_id: string }>(
    `SELECT c.org_id, m.party_id FROM org.cases c JOIN org.case_members m ON m.case_id = c.id AND m.relation = 'lessor' WHERE c.case_kind = 'lease' AND c.business_type = 'self_managed' AND c.state = 'active' ORDER BY c.id LIMIT 1`,
  );
  const lease = () => seedUpcomingLease(withTx, { orgId: host.org_id, lessorPartyId: host.party_id });
  await lease();
  const { caseId } = await lease();
  const request = new NextRequest('http://localhost/', { method: 'POST', body: JSON.stringify({ reason: '測試' }) });
  const { status, detail } = await call(host.org_id, 0, 'removed', false, () => POST(request, { params: Promise.resolve({ id: caseId }) }));
  if (status !== 201) throw new Error(`送出起租前解除失敗：${status} ${detail}`);
}

/** 走一個入口，回所有不該出現的結果。`forMembers`：給組織成員用的，資格消失必須真的被拒絕過；其餘的（含只畫外框的 layout）只看有沒有伺服器錯誤。 */
async function walk(name: string, title: string, readOnly: boolean, forMembers: boolean, fn: (row: Row, token: string) => Promise<Response | void>): Promise<string[]> {
  const show = (o: Outcome) => `${o.status} ${o.threw ?? o.detail}`.trim();
  let best: { row: Row; outcome: Outcome } | undefined;
  for (const row of (await rowsFor(kit.read, name)).filter((r) => kit.orgs.has(r.org_id)).slice(0, 50)) {
    const outcome = await kit.call(row.org_id, 0, 'removed', readOnly, (token) => fn(row, token));
    const ok = outcome.status < 400;
    const bestOk = best !== undefined && best.outcome.status < 400;
    if (!best || (ok && !bestOk) || (ok === bestOk && outcome.txs > best.outcome.txs)) best = { row, outcome };
    if (ok && !readOnly) break;
  }
  if (!best) return ['種子裡沒有這個入口用得到的資料：在 stale-membership-samples-test-kit.ts 補候選資料'];
  const { row, outcome: healthy } = best;
  const problems: string[] = [];
  if (healthy.threw) problems.push(`資格全程都在時就失敗：${healthy.threw}`);
  let refused = 0;
  for (const how of ['removed', 'demoted'] as const) {
    for (let at = 1; at <= healthy.txs; at++) {
      const outcome = await kit.call(row.org_id, at, how, readOnly, (token) => fn(row, token));
      if (outcome.threw || (outcome.status >= 500 && outcome.status !== healthy.status)) problems.push(`第 ${at} 個交易之前 ${how}：${show(outcome)}`);
      if (at > 1 && outcome.status >= 400 && outcome.status < 500 && outcome.status !== healthy.status) refused += 1;
    }
  }
  if (!forMembers) return problems;
  if (healthy.status === 400) problems.push(`停在格式檢查，走不到後面的交易：在 stale-membership-samples-test-kit.ts 補請求內容。${healthy.detail}`);
  // 沒有開交易就做完的（轉址、固定回找不到的路徑），沒有「做到一半」可言
  if (refused === 0 && healthy.txs > 0 && problems.length === 0) problems.push('資格在第一個交易之後消失，卻沒有任何一次被拒絕');
  return problems;
}

/** 分給幾個測試檔同時跑：清單照順序輪流分，每一份都由檔名的編號決定，合起來一定是全部。 */
const partOf = <T>(all: T[], part: number, parts: number) => all.filter((_, index) => index % parts === part - 1);

export function describeApi(part: number, parts: number): void {
  describe(`請求做到一半資格消失：API（${part}/${parts}）`, () => {
    const routes = files(join(APP, 'api'), ['route.ts']);
    it('掃得到 route', () => {
      expect(routes.length).toBeGreaterThan(100);
    });
    for (const file of partOf(routes, part, parts)) {
      const name = nameOf(file).replace(/^api\//, '');
      it(name, { timeout: 120_000 }, async () => {
        const route = (await import(file)) as Partial<Record<(typeof METHODS)[number], (request: NextRequest, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>>>;
        const problems: Record<string, string[]> = {};
        for (const method of METHODS) {
          const handler = route[method];
          if (!handler) continue;
          problems[method] = await walk(name, `${method} ${name}`, method === 'GET', !NOT_FOR_MEMBERS.test(name), async (row, token) => {
            const { params, url } = address(name, row);
            const sample = method === 'GET' ? undefined : ((await BODIES[`${method} ${name}`]?.(row, kit.read)) ?? {});
            const body = sample === undefined || sample instanceof FormData ? sample : JSON.stringify(sample);
            const headers = { cookie: `${SESSION_COOKIE}=${token}`, ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) };
            return handler(new NextRequest(`http://localhost/api${url}`, { method, headers, body }), { params: Promise.resolve(params) });
          });
        }
        expect(Object.entries(problems).filter(([, found]) => found.length > 0), name).toEqual([]);
      });
    }
  });
}

export function describePages(part: number, parts: number): void {
  describe(`請求做到一半資格消失：頁面與 layout（${part}/${parts}）`, () => {
    const pages = files(APP, ['page.tsx', 'layout.tsx']);
    it('掃得到頁面', () => {
      expect(pages.length).toBeGreaterThan(40);
    });
    it('沒有接住的拒絕有地方去：設定開著，導向登入頁並帶回原本的頁面', () => {
      expect(nextConfig.experimental?.authInterrupts).toBe(true);
      const target = (path: string) => {
        try {
          return renderToStaticMarkup(createElement(PathnameContext.Provider, { value: path }, createElement(Unauthorized)));
        } catch (error) {
          return isRedirectError(error) ? getURLFromRedirectError(error) : String(error);
        }
      };
      expect([target('/owner'), target('/')]).toEqual(['/login?next=%2Fowner', '/login']);
    });
    for (const file of partOf(pages, part, parts)) {
      const name = nameOf(file);
      const title = relative(APP, file).split(sep).join('/');
      it(title, { timeout: 120_000 }, async () => {
        const page = (await import(file)) as { default: (props: object) => Promise<React.ReactNode>; generateMetadata?: (props: object) => Promise<unknown> };
        const problems = await walk(name, title, true, !NOT_FOR_MEMBERS.test(name) && !file.endsWith('layout.tsx'), async (row) => {
          const { params, url } = address(name, row);
          request.path = url;
          const props = () => ({ params: Promise.resolve(params), searchParams: Promise.resolve({}), children: null });
          await page.generateMetadata?.(props());
          await renderServer(page.default(props()));
        });
        expect(problems, title).toEqual([]);
      });
    }
  });
}
