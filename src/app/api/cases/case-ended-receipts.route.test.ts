import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { withTx } from '@/lib/pg/database';
import { seedLedgerCase, seedLedgerMember, setCaseState } from '@/lib/pg/ledger-test-kit';
import { actAsContext, setupRouteDb, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postReceipt } from './[id]/receipts/route';

// 案件已結束才送出入帳（#1781）：頁面開著的時候案件被結束，或直接開已結束的案件。
// 接縫是 route 的 response。同時送出的情形在 case-closed-ledger.pg.test.ts（真實 PostgreSQL）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const stored = new Map<string, Uint8Array>();
const writes: string[] = [];
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      writes.push(key);
      stored.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    delete: async (key: string) => void stored.delete(key),
  }),
}));

let kit: RouteDb;
let partyId = '';
let accountId = '';
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  stored.clear();
  writes.length = 0;
  ({ partyId, accountId } = await seedLedgerMember(withTx, kit.orgA));
  as(kit.orgA, partyId);
});

const as = (orgId: string, who: string, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: who, role, requestId: 't' });
const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId }, fn);
const newCase = (state: string) => inA((tx) => seedLedgerCase(tx, kit.orgA, { state }));
const renewed = (sourceCaseId: string, caseId: string) =>
  inA((tx) => tx.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, caseId, sourceCaseId]));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const form = (over: Record<string, string> = {}, file = false) => {
  const data = new FormData();
  const fields = { idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: '30000', valueDate: '2026-11-08', paymentAccountId: accountId, ...over };
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  if (file) data.set('evidence', new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a])], '匯款.pdf', { type: 'application/pdf' }));
  return data;
};
const send = async (caseId: string, data = form()) => {
  const res = await postReceipt(new NextRequest('http://localhost/api/x', { method: 'POST', body: data }), ctx(caseId));
  return { status: res.status, text: await res.text() };
};
const sent = async (caseId: string, data?: FormData) => {
  const { status, text } = await send(caseId, data);
  return { status, ...(JSON.parse(text) as { error?: string; code?: string; renewalCaseId?: string | null; data?: { duplicate: boolean; confirmation: { id: string } } }) };
};
const journalCount = async (caseId: string) => (await inA((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]))).rows[0].n;
const NOT_FOUND = { status: 404, text: JSON.stringify({ error: '案件不存在' }) };
const LEFTOVER = '這份租約還沒結清的款項，請在系統外處理並留存憑證。';

describe('案件已結束：說明這筆錢沒有記進去、要記到哪裡', () => {
  it.each(['closed', 'aborted'])('沒有續約的案件（%s）：409，說明下一步，什麼都沒有寫，也沒有留下證明檔', async (state) => {
    const caseId = await newCase(state);
    expect(await sent(caseId, form({}, true))).toEqual({
      status: 409,
      code: 'case_ended',
      error: `這筆錢沒有記進去。這件案件已結束，不能再登錄入帳。屬於另一份租約的錢，請到那一件案件登錄；${LEFTOVER}`,
      renewalCaseId: null,
    });
    expect([await journalCount(caseId), writes, stored.size]).toEqual([0, [], 0]);
  });

  it('有續約案件：指到那一件，照它說的去那裡登錄就成功', async () => {
    const [source, renewal] = [await newCase('closed'), await newCase('active')];
    await renewed(source, renewal);
    const refused = await sent(source);
    expect(refused).toEqual({ status: 409, code: 'case_ended', error: `這筆錢沒有記進去。這件案件已結束，不能再登錄入帳。續約後的租金與押金，請到續約案件登錄；${LEFTOVER}`, renewalCaseId: renewal });
    expect((await sent(refused.renewalCaseId!)).status).toBe(201);
    expect([await journalCount(source), await journalCount(renewal)]).toEqual([0, 1]);
  });

  it.each(['draft', 'signing'])('續約案件還沒生效（%s）：寫明要等它生效', async (state) => {
    const [source, renewal] = [await newCase('closed'), await newCase(state)];
    await renewed(source, renewal);
    expect(await sent(source)).toMatchObject({ status: 409, error: expect.stringContaining('續約案件還沒生效，續約後的租金與押金，等它生效後在那裡登錄'), renewalCaseId: renewal });
  });

  it('續約再續約：指到還沒結束的那一件；放棄的續約案件不算；全部結束就沒有可以去的案件', async () => {
    const [first, given, second, third] = [await newCase('closed'), await newCase('aborted'), await newCase('closed'), await newCase('active')];
    await renewed(first, given);
    await renewed(first, second);
    await renewed(second, third);
    expect((await sent(first)).renewalCaseId).toBe(third);
    await inA((tx) => setCaseState(tx, third, 'closed'));
    expect((await sent(first)).renewalCaseId).toBeNull();
  });

  it('第一次已經記進去、之後案件才結束，同一張表單重送：回原本那一筆，不說沒有記進去；內容不同照舊是衝突', async () => {
    const caseId = await newCase('active');
    const idempotencyKey = `form-${newUlid()}`;
    const first = await sent(caseId, form({ idempotencyKey }));
    expect(first.status).toBe(201);
    await inA((tx) => setCaseState(tx, caseId, 'closed'));
    expect(await sent(caseId, form({ idempotencyKey }))).toMatchObject({ status: 200, data: { duplicate: true, confirmation: { id: first.data!.confirmation.id } } });
    expect(await sent(caseId, form({ idempotencyKey, amount: '1' }))).toMatchObject({ status: 409, code: 'idempotency_conflict' });
    expect(await journalCount(caseId)).toBe(1);
  });

  it('帳務頁：本來能登錄的人看得到同一份說法；進行中的案件是 null', async () => {
    const [source, renewal] = [await newCase('closed'), await newCase('active')];
    await renewed(source, renewal);
    const ledger = async (id: string) => ((await (await getLedger(new NextRequest('http://localhost/api/x'), ctx(id))).json()) as { data: Record<string, unknown> }).data;
    expect(await ledger(source)).toMatchObject({ canRecordPayment: false, caseEnded: { message: `這件案件已結束，不能再登錄入帳。續約後的租金與押金，請到續約案件登錄；${LEFTOVER}`, renewalCaseId: renewal } });
    expect(await ledger(renewal)).toMatchObject({ canRecordPayment: true, caseEnded: null });
    as(kit.orgA, partyId, 'viewer');
    expect(await ledger(source)).toMatchObject({ canRecordPayment: false, caseEnded: null });
  });
});

describe('沒有登錄權限的人：看不出案件存在或已結束', () => {
  it('viewer、別的組織、別的組織的出租人成員、不存在的案件：回應逐位元相同', async () => {
    const caseId = await newCase('closed');
    const lessor = await inA(async (tx) => {
      const id = await findOrCreateParty(tx, 'lessor-ended@example.com', '別組織的出租人');
      await insertCaseMember(tx, caseId, { partyId: id, relation: 'lessor' }, new Date('2026-01-01T00:00:00.000Z'));
      return id;
    });
    expect(await send(newUlid())).toEqual(NOT_FOUND);
    as(kit.orgA, partyId, 'viewer');
    expect(await send(caseId)).toEqual(NOT_FOUND);
    as(kit.orgB, partyId);
    expect(await send(caseId)).toEqual(NOT_FOUND);
    as(kit.orgB, lessor);
    expect(await send(caseId)).toEqual(NOT_FOUND);
  });

  it('控制組：案件還沒生效時，回應和以前一樣是案件不存在', async () => {
    expect(await send(await newCase('signing'))).toEqual(NOT_FOUND);
  });
});
