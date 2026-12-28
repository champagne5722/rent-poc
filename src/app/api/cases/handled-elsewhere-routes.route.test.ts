import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { expectSwitchedCallsReviewed, installSwitchedCallRecorder, type SwitchedRegistryCalls } from '@/lib/case-custody-record/switched-registry-calls-test-kit';
import { taipeiDateOf } from '@/lib/review-period';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postInspection } from './[id]/inspections/route';
import { POST as postMoveOut } from './[id]/move-out/route';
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

let switchedCalls!: SwitchedRegistryCalls;
const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  switchedCalls = await installSwitchedCallRecorder(kit);
  return { kit, driver: switchedCalls.driver, close: () => kit.close() };
});

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const API = path.join(process.cwd(), 'src/app/api');
/** 磁碟上每一支帶案件或合約編號的 API，例如 `cases/[id]/ledger`。新增的自動納入。 */
const ROUTES = ['cases', 'contracts'].flatMap((root) =>
  (fs.readdirSync(path.join(API, root), { recursive: true }) as string[]).filter((f) => f.startsWith('[id]') && path.basename(f) === 'route.ts').map((f) => `${root}/${path.dirname(f)}`),
);

/** 屋主接手的代管租賃案件用不到的 API，與原因。 */
const OTHER_KIND = {
  management: '只有委託管理案件有；屋主接手的是底下的租賃案件',
  sublease: '只有轉租案件有',
  masterLease: '只有包租案件有',
  brokering: '只有委託租賃案件底下的仲介成交有',
  document: '附件二與不動產說明書：代管租賃案件沒有這兩種文件，所以一律是文件不存在',
};
const NOT_FOR_OWNER: Readonly<Record<string, string>> = {
  'GET cases/[id]/mandate-items': OTHER_KIND.management,
  'GET cases/[id]/mandator-contact': OTHER_KIND.management,
  'PUT cases/[id]/mandator-contact': OTHER_KIND.management,
  'POST cases/[id]/terminate': OTHER_KIND.management,
  'POST contracts/[id]/mandator-reminder': OTHER_KIND.management,
  'GET cases/[id]/master-lease-contract': OTHER_KIND.masterLease,
  'GET cases/[id]/sublease-consent-delivery': OTHER_KIND.sublease,
  'POST cases/[id]/sublease-consent-delivery': OTHER_KIND.sublease,
  'POST cases/[id]/sublease-consent-delivery/link': OTHER_KIND.sublease,
  'GET cases/[id]/sublease-owner-notice': OTHER_KIND.sublease,
  'POST cases/[id]/sublease-owner-notice': OTHER_KIND.sublease,
  'GET cases/[id]/sublease-owner-notice/evidence': OTHER_KIND.sublease,
  'POST cases/[id]/sublease-owner-notice/record': OTHER_KIND.sublease,
  'PUT cases/[id]/brokering/[leaseCaseId]/broker': OTHER_KIND.brokering,
  'POST cases/[id]/brokering/[leaseCaseId]/disclosure': OTHER_KIND.brokering,
  'GET cases/[id]/documents/[documentId]/file': OTHER_KIND.document,
  'GET cases/[id]/documents/[documentId]/sign-link': OTHER_KIND.document,
  'POST cases/[id]/documents/[documentId]/advance': OTHER_KIND.document,
  'POST cases/[id]/documents/[documentId]/resend': OTHER_KIND.document,
  'POST cases/[id]/documents/[documentId]/void': OTHER_KIND.document,
  'GET cases/[id]/handed-over': '給交出去的那一方讀自己經手期間的紀錄；屋主是現在的經手方，讀案件本身',
  'GET cases/[id]/handed-over/files/[kind]/[fileId]': '同上',
  'POST cases/[id]/release': '沒有屋主能接手時業者才有的動作；屋主照自管走結算結案',
  'POST cases/[id]/repair-forwards': '業者記下「已轉知屋主」；屋主自己處理修繕',
  'PUT cases/[id]/social-housing': '社宅代管旗標只有代管業者能改；租賃自管不適用',
  'POST contracts/[id]/co-owner-consents/[consentId]/withdraw': '這件物件是單獨所有，沒有同意書，所以沒有編號能給。清單那一支有涵蓋',
  'GET contracts/[id]/co-owner-consents/[consentId]/file': '同上',
};

/** 內容不合法時，很多 API 在查案件之前就回 400，分不出認不認得案件。這裡給合法的內容。 */
const today = taipeiDateOf(new Date());
const tomorrow = taipeiDateOf(new Date(Date.now() + 86_400_000));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const photo = () => {
  const form = new FormData();
  form.set('photo', new File([new Uint8Array(PNG)], 'a.png', { type: 'image/png' }));
  return form;
};
const BODIES: Readonly<Record<string, () => unknown>> = {
  'POST cases/[id]/receipts': () => ({ idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: 1000, valueDate: today, paymentAccountId: newUlid() }),
  'POST cases/[id]/repair-forwards': () => ({ description: '冷氣不冷' }),
  'POST cases/[id]/repairs': () => ({ description: '冷氣不冷' }),
  'PATCH cases/[id]/repairs/[repairId]': () => ({ impactScope: '浴室' }),
  'POST cases/[id]/repairs/[repairId]/notes': () => ({ body: '已約師傅' }),
  'POST cases/[id]/repairs/[repairId]/photos': photo,
  'POST cases/[id]/repairs/[repairId]/transition': () => ({ type: 'start' }),
  'PUT cases/[id]/social-housing': () => ({ value: true, reason: '測試' }),
  'POST cases/[id]/sublease-owner-notice/record': () => ({ noticedOn: today, method: 'email' }),
  'POST cases/[id]/inspections/[inspectionId]/demand-notices': () => ({ noticedOn: today, deadlineOn: tomorrow, method: 'email', content: '請確認點交' }),
  'POST cases/[id]/inspections/[inspectionId]/external-completion': () => ({ completedOn: today, note: '測試' }),
  'POST cases/[id]/inspections/[inspectionId]/photos': photo,
  'POST cases/[id]/inspections/[inspectionId]/supplements': () => ({ body: '補充' }),
  'POST contracts/[id]/review-delivery': () => ({ delivered_on: today }),
  'POST contracts/[id]/co-owner-consents/notice': () => ({ decision: 'agree', version: 1 }),
  'POST cases/[id]/settlement': () => ({ settledOn: today, note: '結清' }),
};

describe('屋主接手的案件，每一支 API 都認得', () => {
  let active: Draft;
  let draft: Draft;
  let leaving: Draft;
  let owner: Draft['host'];
  const sub = new Map<string, Record<string, string>>();
  const known = new Map<string, boolean>();

  const send = async (handler: Handler, key: string, params: Record<string, string>) => {
    const method = key.split(' ')[0];
    const body = BODIES[key]?.() ?? {};
    const init =
      method === 'GET' || method === 'DELETE' ? { method } : body instanceof FormData ? { method, body } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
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
    const signed = async () => {
      const d = await t.d.build.managed_lease();
      expect(await t.d.send(d)).toMatchObject({ status: 200 });
      for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
      return d;
    };
    active = await signed();
    leaving = await signed();
    draft = await t.d.build.managed_lease();
    const lessor = await handOver(active);
    await handOver(draft);
    await handOver(leaving);
    owner = { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor, role: 'admin', requestId: 't' };
    // 共有人同意書的函式另外查呼叫的人是不是組織的成員
    await t.db.kit.asOwner(async (db) => {
      await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [owner.userId, lessor]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), owner.orgId, owner.userId]);
    });
    const make = async (d: Draft, handler: typeof postInspection, body: unknown, status = 201) => {
      const res = await callAs(owner, () => handler(new NextRequest('http://localhost/api/x', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: d.caseId }) }));
      const json = await res.json();
      expect(res.status, JSON.stringify(json)).toBe(status);
      return (json.data.record?.id ?? json.data.id) as string;
    };
    await make(leaving, postMoveOut as typeof postInspection, { endReason: 'expiry' }, 200);
    for (const [d, kind] of [[active, 'move_in'], [leaving, 'move_out']] as const) {
      sub.set(d.caseId, { inspectionId: await make(d, postInspection, { kind }), repairId: await make(d, postRepair as typeof postInspection, { description: '水龍頭漏水' }) });
    }

    // 先讀、後寫；會結束案件或刪掉合約的最後打
    const order = (key: string) => (key.startsWith('GET') ? 0 : /abandon|void|DELETE|move-out|settlement|submit/.test(key) ? 2 : 1);
    const calls: { key: string; handler: Handler; name: string }[] = [];
    for (const name of ROUTES) {
      const loaded = (await import(/* @vite-ignore */ path.join(API, name, 'route.ts'))) as Partial<Record<string, Handler>>;
      for (const method of METHODS) if (loaded[method]) calls.push({ key: `${method} ${name}`, handler: loaded[method], name });
    }
    calls.sort((a, b) => order(a.key) - order(b.key));
    for (const { key, handler, name } of calls) {
      let seen = false;
      for (const d of [active, draft, leaving]) {
        const id = name.startsWith('contracts/') ? d.contractId : d.caseId;
        const others = Object.fromEntries([...name.matchAll(/\[(\w+)\]/g)].map((m) => m[1]).filter((p) => p !== 'id').map((p) => [p, sub.get(d.caseId)?.[p] ?? newUlid()]));
        seen ||= (await send(handler, key, { ...others, id })) !== (await send(handler, key, { ...others, id: newUlid() }));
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

  // 上面每一支 API 都用屋主的身分打過。屋主的交易切到業者的組織之後直接呼叫的 registry 函式，必須都審過：
  // 這些函式多數只看 app.org_id，會把屋主當成業者回答（switched-registry-calls-test-kit.ts）
  it('屋主切過去的交易裡呼叫的 registry 函式都審過', () => {
    expect(switchedCalls.seen.size).toBeGreaterThan(0);
    expectSwitchedCallsReviewed(switchedCalls.seen);
  });
});
