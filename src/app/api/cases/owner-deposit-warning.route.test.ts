import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { POST as postAccount } from '@/app/api/payment-accounts/route';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { DEPOSIT_HOLDER_MESSAGE_KEYS } from '@/lib/deposit-rules';
import { DEPOSIT_HOLDER_MESSAGE_TEXT } from '@/lib/labels/case-ledger-labels';
import { expectSwitchedCallsReviewed, installSwitchedCallRecorder, type SwitchedRegistryCalls } from '@/lib/case-custody-record/switched-registry-calls-test-kit';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { withTx } from '@/lib/pg/database';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { RequestContext } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 押金還在業者手上的警告，不得因為換手而消失（#1594 預審「之後再說」4，法規查證 T7-10）。
// 押金是業者經手期間收進業者帳戶的。委託結束、案件交給屋主之後，照自管規則重算會落到放行，屋主看不出押金還沒交回來。
// 做法：收進前一手帳戶的押金，照收款當時的規則判斷，警告留著，訊息改成「還在前一手的帳戶」；屋主自己登錄的帳戶照今天的規則。
// 押金移轉的分錄與交還清單不在這裡（#1557、#1595、#1761）。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'owner-deposit-warning-')) };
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
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const as = async (rc: RequestContext, call: () => Promise<Response>): Promise<Reply> => {
  const res = await callAs(rc, call);
  return { status: res.status, body: (await res.json()) as Reply['body'] };
};
async function ok(rc: RequestContext, call: () => Promise<Response>, status = 200): Promise<Reply['body']> {
  const reply = await as(rc, call);
  expect(reply.status, JSON.stringify(reply.body).slice(0, 400)).toBe(status);
  return reply.body;
}
const inOrg = <T>(orgId: string, sql: string, values: unknown[] = []) => withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<T>(sql, values)).rows);
const today = () => taipeiDateOf(new Date());

async function ownerOf(d: Draft): Promise<Draft['host']> {
  const [lessor] = await inOrg<{ party_id: string }>(d.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [d.caseId]);
  return { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor.party_id, role: 'admin', requestId: 't' };
}
async function terminate(d: Draft): Promise<void> {
  const [link] = await inOrg<{ id: string }>(d.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]);
  await ok(d.host, () => postTerminate(req('POST', { reason: '雙方合意終止' }), ids(link.id)));
}
async function signedLease(): Promise<Draft> {
  const d = await t.d.build.managed_lease();
  expect(await t.d.send(d)).toMatchObject({ status: 200 });
  for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
  return d;
}
const newAccount = async (rc: RequestContext, holderKind: 'manager' | 'other', last4: string) =>
  (await ok(rc, () => postAccount(req('POST', { name: '押金帳戶', holderKind, holderName: '持有人', method: 'bank', bankCode: '812', accountLast4: last4 })), 201)).data.id as string;
const deposit = (paymentAccountId: string, amount: number) => ({ idempotencyKey: `form-${newUlid()}`, purpose: 'security_deposit', amount, valueDate: today(), paymentAccountId, acknowledgeHolderWarning: true });
const conflictsOf = async (rc: RequestContext, d: Draft) => (await ok(rc, () => getLedger(req('GET'), ids(d.caseId)))).data.holderConflicts as Record<string, unknown>[];

describe('押金收在業者的帳戶，委託結束後由屋主經手', () => {
  it('換手之前業者看得到警告；換手之後屋主仍看得到，寫明押金還在前一手的帳戶；屋主自己收的押金照自管規則，不警告', async () => {
    const d = await signedLease();
    const owner = await ownerOf(d);
    const practiceAccount = await newAccount(d.host, 'manager', '1111');
    await ok(d.host, () => postReceipt(req('POST', deposit(practiceAccount, 30000)), ids(d.caseId)), 201);

    const before = await conflictsOf(d.host, d);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ paymentAccountId: practiceAccount, holderKind: 'manager', collectedAmount: 30000 });

    await terminate(d);
    const after = await conflictsOf(owner, d);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      paymentAccountId: practiceAccount,
      holderKind: 'manager',
      collectedAmount: 30000,
      action: 'warn',
      messageKey: DEPOSIT_HOLDER_MESSAGE_KEYS.warnHeldByPreviousHandler,
    });
    expect(DEPOSIT_HOLDER_MESSAGE_TEXT[after[0].messageKey as string]).toContain('前一手');

    // 屋主用自己的帳戶補收剩下的押金：這一筆照自管規則，不列警告；前一手那一筆仍然列著
    const ownerAccount = await newAccount(owner, 'other', '2222');
    await ok(owner, () => postReceipt(req('POST', deposit(ownerAccount, 10000)), ids(d.caseId)), 201);
    const both = await conflictsOf(owner, d);
    expect(both.map((c) => c.paymentAccountId)).toEqual([practiceAccount]);
  });
});

describe('屋主切過去的交易', () => {
  it('讀帳與入帳的流程裡呼叫的 registry 函式都審過', () => expectSwitchedCallsReviewed(switchedCalls.seen));
});
