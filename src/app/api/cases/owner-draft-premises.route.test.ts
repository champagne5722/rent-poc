import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { POST as reload } from '@/app/api/contracts/[id]/premises/reload/route';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { expectSwitchedCallsReviewed, installSwitchedCallRecorder, type SwitchedRegistryCalls } from '@/lib/case-custody-record/switched-registry-calls-test-kit';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { withTx } from '@/lib/pg/database';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { writePremisesMark } from '@/lib/premises-mark/repository';
import type { PremisesMark } from '@/lib/premises-mark';
import type { RequestContext } from '@/lib/request-context';
import { POST as postTerminate } from './[id]/terminate/route';

// 屋主對接手的草稿重新帶入登記標示（#1594 預審「之後再說」9）。
// 登記標示是物件的事實，由屋主維護。案件的資料放在前一手業者的組織，業者因為申請而讀到的那一份在委託結束後讀不到，
// 所以屋主切過去處理草稿時，要回自己的組織讀自己物件的登記標示。業者經手時照舊讀它因為申請而讀得到的那一份。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'owner-draft-premises-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

let switchedCalls!: SwitchedRegistryCalls;
const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  switchedCalls = await installSwitchedCallRecorder(kit);
  return { kit, driver: switchedCalls.driver, close: () => kit.close() };
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const as = async (rc: RequestContext, call: () => Promise<Response>): Promise<Reply> => {
  const res = await callAs(rc, call);
  return { status: res.status, body: (await res.json()) as Reply['body'] };
};
const inOrg = <T>(orgId: string, sql: string, values: unknown[] = [], caseId?: string) =>
  withTx({ kind: 'org', orgId, record: caseId ? { kind: 'case', id: caseId } : undefined }, async (tx) => (await tx.query<T>(sql, values)).rows);

const MARK: PremisesMark = { landSection: '大安段', landSubSection: '二小段', landLotNos: '123', mainUse: '住家用' };
const CHANGED: PremisesMark = { ...MARK, landLotNos: '123、124' };

async function ownerOf(d: Draft): Promise<Draft['host']> {
  const [lessor] = await inOrg<{ party_id: string }>(d.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [d.caseId]);
  return { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor.party_id, role: 'admin', requestId: 't' };
}
async function terminate(d: Draft): Promise<void> {
  const [link] = await inOrg<{ id: string }>(d.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]);
  expect((await as(d.host, () => postTerminate(post({ reason: '雙方合意終止' }), ids(link.id)))).status).toBe(200);
}
/** 案件的租賃單位。換手之前由業者讀。 */
const unitOf = async (d: Draft) => (await inOrg<{ unit: string }>(d.host.orgId, 'SELECT rental_unit_id AS unit FROM org.cases WHERE id = $1', [d.caseId]))[0].unit;
/** 屋主在自己的組織改物件的登記標示。 */
const ownerWritesMark = async (owner: Draft['host'], unit: string, mark: PremisesMark) =>
  expect(await withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, (tx) => writePremisesMark(tx, unit, mark, null))).toBe('ok');
const premisesOf = async (owner: Draft['host'], d: Draft) =>
  (await inOrg<{ premises: PremisesMark | null }>(owner.orgId, `SELECT fields -> 'premises' AS premises FROM org.contracts WHERE id = $1`, [d.contractId], d.caseId))[0].premises;

describe('屋主對接手的草稿重新帶入登記標示', () => {
  it('讀屋主自己物件當時的登記標示，整份取代草稿的；之後屋主再改物件，重新帶入拿到新的', async () => {
    const d = await t.d.build.managed_lease();
    const owner = await ownerOf(d);
    const unit = await unitOf(d);
    await ownerWritesMark(owner, unit, MARK);
    await terminate(d);

    const first = await as(owner, () => reload(post(), ids(d.contractId)));
    expect(first, JSON.stringify(first.body)).toMatchObject({ status: 200, body: { data: { id: d.contractId, premises: MARK } } });
    expect(await premisesOf(owner, d)).toEqual(MARK);

    await ownerWritesMark(owner, unit, CHANGED);
    expect(await premisesOf(owner, d)).toEqual(MARK);
    const second = await as(owner, () => reload(post(), ids(d.contractId)));
    expect(second).toMatchObject({ status: 200, body: { data: { premises: CHANGED } } });
    expect(await premisesOf(owner, d)).toEqual(CHANGED);
  });

  it('前一手業者對交出去的草稿：回應和合約不存在相同', async () => {
    const d = await t.d.build.managed_lease();
    await terminate(d);
    const mine = await as(d.host, () => reload(post(), ids(d.contractId)));
    expect(mine).toEqual(await as(d.host, () => reload(post(), ids(newUlid()))));
    expect(mine.status).toBe(404);
  });
});

describe('業者經手時不變', () => {
  it('委託有效：業者重新帶入，讀到屋主維護的那一份', async () => {
    const d = await t.d.build.managed_lease();
    const owner = await ownerOf(d);
    await ownerWritesMark(owner, await unitOf(d), MARK);
    expect(await as(d.host, () => reload(post(), ids(d.contractId)))).toMatchObject({ status: 200, body: { data: { premises: MARK } } });
  });
});

describe('屋主切過去的交易', () => {
  it('重新帶入登記標示的流程裡呼叫的 registry 函式都審過', () => expectSwitchedCallsReviewed(switchedCalls.seen));
});
