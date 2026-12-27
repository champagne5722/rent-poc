import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postInspection } from './[id]/inspections/route';
import { POST as postRepair } from './[id]/repairs/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 守門：案件與合約底下的每一支 API，屋主接手之後都認得那件案件（#1594）。
// 資料放在業者的組織，所以任何一支在授權之前就用自己的組織查資料，屋主就會得到「不存在」。
// 做法：對每一支、每一種方法，用屋主接手的案件與一個不存在的編號各打一次。兩次的回應相同，就是那一支不認得接手的案件。
// 新增一支 API 而屋主用不到它時，在 NOT_FOR_OWNER 寫原因。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'handled-elsewhere-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = path.join(process.cwd(), 'src/app/api');
/** 磁碟上每一支帶案件或合約編號的 API，例如 `cases/[id]/ledger`。新增的自動納入。 */
const ROUTES = ['cases', 'contracts'].flatMap((root) =>
  (fs.readdirSync(path.join(API, root), { recursive: true }) as string[]).filter((f) => f.startsWith('[id]') && path.basename(f) === 'route.ts').map((f) => `${root}/${path.dirname(f)}`),
);

/** 屋主接手的代管租賃案件用不到的 API，與原因。 */
const NOT_FOR_OWNER: Readonly<Record<string, string>> = {};

describe('屋主接手的案件，每一支 API 都認得', () => {
  let active: Draft;
  let draft: Draft;
  let owner: Draft['host'];
  let sub: Record<string, string>;
  const known = new Map<string, boolean>();

  const send = async (handler: Handler, method: string, params: Record<string, string>) => {
    const init = method === 'GET' || method === 'DELETE' ? { method } : { method, headers: { 'content-type': 'application/json' }, body: '{}' };
    const res = await callAs(owner, () => handler(new NextRequest('http://localhost/api/x', init), { params: Promise.resolve(params) }));
    return `${res.status} ${res.headers.get('content-type')?.includes('json') ? await res.text() : 'binary'}`;
  };

  beforeAll(async () => {
    const handOver = async (d: Draft) => {
      const rows = await t.db.kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [t.db.kit.orgA]);
        const { rows: found } = await db.query<{ mandate: string; lessor: string }>(
          `SELECT l.prerequisite_case_id AS mandate, m.party_id AS lessor FROM org.case_links l
             JOIN org.case_members m ON m.org_id = l.org_id AND m.case_id = l.case_id AND m.relation = 'lessor'
            WHERE l.case_id = $1 AND l.kind = 'managed_under'`, [d.caseId]);
        await db.query(`SELECT set_config('app.org_id', '', false)`);
        return found;
      });
      const res = await callAs(d.host, () => postTerminate(new NextRequest('http://localhost/api/x', { method: 'POST', body: JSON.stringify({ reason: '合意' }) }), { params: Promise.resolve({ id: rows[0].mandate }) }));
      expect(res.status).toBe(200);
      return rows[0].lessor;
    };
    active = await t.d.build.managed_lease();
    expect(await t.d.send(active)).toMatchObject({ status: 200 });
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(active, event)).toMatchObject({ status: 200 });
    draft = await t.d.build.managed_lease();
    const lessor = await handOver(active);
    await handOver(draft);
    owner = { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor, role: 'admin', requestId: 't' };
    const make = async (handler: typeof postInspection, body: unknown) => {
      const res = await callAs(owner, () => handler(new NextRequest('http://localhost/api/x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: active.caseId }) }));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(201);
      return (json.data.record?.id ?? json.data.id) as string;
    };
    sub = { inspectionId: await make(postInspection, { kind: 'move_in' }), repairId: await make(postRepair as typeof postInspection, { description: '水龍頭漏水' }) };

    // 先讀、後寫；會結束案件或刪掉合約的最後打
    const order = (key: string) => (key.startsWith('GET') ? 0 : /abandon|void|DELETE|move-out|settlement|submit/.test(key) ? 2 : 1);
    const calls: { key: string; handler: Handler; method: string; name: string }[] = [];
    for (const name of ROUTES) {
      const loaded = (await import(/* @vite-ignore */ path.join(API, name, 'route.ts'))) as Partial<Record<string, Handler>>;
      for (const method of METHODS) if (loaded[method]) calls.push({ key: `${method} ${name}`, handler: loaded[method], method, name });
    }
    calls.sort((a, b) => order(a.key) - order(b.key));
    for (const { key, handler, method, name } of calls) {
      const others = Object.fromEntries([...name.matchAll(/\[(\w+)\]/g)].map((m) => m[1]).filter((p) => p !== 'id').map((p) => [p, sub[p] ?? newUlid()]));
      let seen = false;
      for (const d of [active, draft]) {
        const id = name.startsWith('contracts/') ? d.contractId : d.caseId;
        seen ||= (await send(handler, method, { ...others, id })) !== (await send(handler, method, { ...others, id: newUlid() }));
      }
      known.set(key, seen);
    }
  }, 180_000);

  it('找得到 API', () => {
    expect(ROUTES.length).toBeGreaterThan(80);
  });

  it('除了寫明原因的，每一支都認得屋主接手的案件', () => {
    expect([...known].filter(([, seen]) => !seen).map(([key]) => key).sort()).toEqual(Object.keys(NOT_FOR_OWNER).sort());
  });
});
