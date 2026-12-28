import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PATCH as patchInspection } from '@/app/api/cases/[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from '@/app/api/cases/[id]/inspections/[inspectionId]/submit/route';
import { PUT as putDefaults } from '@/app/api/cases/[id]/default-accounts/route';
import { POST as postInspection } from '@/app/api/cases/[id]/inspections/route';
import { POST as postMoveOut } from '@/app/api/cases/[id]/move-out/route';
import { POST as postReceipt } from '@/app/api/cases/[id]/receipts/route';
import { POST as postSettlement } from '@/app/api/cases/[id]/settlement/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { POST as postDeactivate } from '@/app/api/payment-accounts/[id]/deactivate/route';
import { POST as postAccount } from '@/app/api/payment-accounts/route';
import { POST as tenantConfirm } from '@/app/api/tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { getHandedOverCase } from '../case-custody-record';
import { useAbandonKit as setupDraftKit, type Draft } from '../contracts/abandon-sending-suite';
import { DATA_DIR } from '../db';
import { runScanTimers } from '../jobs/scan-timers';
import { timerRegistry } from '../jobs/timers';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '../pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import type { RequestContext } from '../request-context';
import { taipeiDateOf } from '../review-period';

// 換手和其他寫入同時發生（#1594，做法留言第四節的並行情境）。兩條連線的真實 PostgreSQL，只在有 TEST_DATABASE_URL 時執行。
// 先開始的一方停在交易裡，等後到的一方真的卡在鎖上，再放行。兩邊互等時資料庫會中止其中一個，下面的斷言就不成立。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'handover-concurrency-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const adminUrl = process.env.TEST_DATABASE_URL;
const HANDED = /hand_over_ended_mandate/;

describe.skipIf(!adminUrl)('換手和其他寫入同時發生（真實 PostgreSQL）', () => {
  let pausable: PausableDriver;
  const t = setupDraftKit(async (): Promise<ConcurrentRouteDb> => {
    const db = await setupPgRouteDb(adminUrl!, 5);
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
    return db;
  });

  const ids = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
  const req = (payload?: unknown, method = 'POST') =>
    new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const day = (days: number) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
  const as = async (rc: RequestContext, call: () => Promise<Response>) => {
    const res = await callAs(rc, call);
    return { status: res.status, body: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  async function ok(rc: RequestContext, call: () => Promise<Response>, status = 200) {
    const reply = await as(rc, call);
    expect(reply.status, JSON.stringify(reply.body).slice(0, 400)).toBe(status);
    return reply.body.data;
  }
  /** 看資料庫裡真正寫了什麼，不受經手方影響。 */
  const rows = <T>(sql: string, values: unknown[]) =>
    t.db.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [t.db.kit.orgA]);
      const result = await db.query<T>(sql, values);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      return result.rows;
    });
  const handlers = async (d: Draft) =>
    (await rows<{ h: string }>('SELECT handler_org_id AS h FROM org.case_custodies WHERE case_id = $1 ORDER BY started_at', [d.caseId])).map((r) => (r.h === t.db.kit.orgB ? '屋主' : '業者'));
  const stateOf = async (d: Draft) => (await rows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [d.caseId]))[0].state;
  const mandateOf = async (d: Draft) => (await rows<{ id: string }>(`SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]))[0].id;
  const partyOf = async (d: Draft, relation: string) => (await rows<{ p: string }>('SELECT party_id AS p FROM org.case_members WHERE case_id = $1 AND relation = $2', [d.caseId, relation]))[0].p;
  const ownerOf = async (d: Draft): Promise<Draft['host']> => ({ kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: await partyOf(d, 'lessor'), role: 'admin', requestId: 't' });
  const terminate = (d: Draft, mandateCaseId: string) => as(d.host, () => postTerminate(req({ reason: '雙方合意終止' }), ids({ id: mandateCaseId })));
  const notices = async (mandateCaseId: string) => {
    const counts: number[] = [];
    for (const orgId of [t.db.kit.orgA, t.db.kit.orgB]) {
      counts.push((await withTx({ kind: 'org', orgId }, (tx) => tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'mandate.handed_over' AND link_path LIKE '%' || $1`, [mandateCaseId]))).rows.length);
    }
    return counts;
  };
  /** 業者送簽、全員簽完、案件生效。 */
  async function signedLease(): Promise<{ d: Draft; mandate: string }> {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
    return { d, mandate: await mandateOf(d) };
  }
  const newAccount = async (rc: RequestContext) =>
    (await ok(rc, () => postAccount(req({ name: '租金帳戶', holderKind: 'other', holderName: '持有人', method: 'bank', bankCode: '812', accountLast4: String(Math.floor(1000 + Math.random() * 8999)) })), 201)).id as string;
  const receive = (d: Draft, paymentAccountId: string) =>
    as(d.host, () => postReceipt(req({ idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: 20000, valueDate: day(0), paymentAccountId }), ids({ id: d.caseId })));
  const receipts = async (d: Draft) => (await rows('SELECT 1 FROM org.receipt_confirmations WHERE case_id = $1', [d.caseId])).length;
  /** 每日排程同一天只執行一次，所以每次呼叫用不同的一天當冪等鍵。換手的時間由資料庫當下的時間決定，不看這個日期。 */
  let runs = 0;
  const daily = () => runScanTimers(timerRegistry, { today: day(-(runs += 1)), limit: 500 });

  it('入帳寫到一半遇到換手：換手等入帳提交，前一手的紀錄有那一筆', async () => {
    const { d, mandate } = await signedLease();
    const account = await newAccount(d.host);
    const [received, ended] = await overlapping(t.db, pausable.pauseAfter(/INSERT INTO org\.receipt_confirmations/), () => receive(d, account), () => terminate(d, mandate));
    expect([received.status, ended.status]).toEqual([201, 200]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    const record = await withTx({ kind: 'org', orgId: d.host.orgId }, (tx) => getHandedOverCase(tx, d.caseId));
    expect(record!.receipts).toHaveLength(1);
  });

  it('換手寫到一半，業者入帳：業者等到後得到「不存在」，沒有分錄', async () => {
    const { d, mandate } = await signedLease();
    const account = await newAccount(d.host);
    const [ended, received] = await overlapping(t.db, pausable.pauseAfter(HANDED), () => terminate(d, mandate), () => receive(d, account));
    expect(ended.status).toBe(200);
    expect(received).toEqual({ status: 404, body: { error: '案件不存在' } });
    expect(await receipts(d)).toBe(0);
  });

  it('設定預設帳戶寫到一半遇到換手：設定成立，換手後預設是空的', async () => {
    const { d, mandate } = await signedLease();
    const account = await newAccount(d.host);
    const [set, ended] = await overlapping(
      t.db,
      pausable.pauseAfter(/UPDATE org\.cases SET default_rent_account_id/),
      () => as(d.host, () => putDefaults(req({ rentAccountId: account }, 'PUT'), ids({ id: d.caseId }))),
      () => terminate(d, mandate),
    );
    expect([set.status, ended.status]).toEqual([200, 200]);
    expect(await rows('SELECT default_rent_account_id AS id FROM org.cases WHERE id = $1', [d.caseId])).toEqual([{ id: null }]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
  });

  it('換手寫到一半，業者停用這件案件用過的帳戶：不互等，兩邊都成立', async () => {
    const { d, mandate } = await signedLease();
    const account = await newAccount(d.host);
    expect((await receive(d, account)).status).toBe(201);
    const [ended, stopped] = await overlapping(
      t.db,
      pausable.pauseAfter(HANDED),
      () => terminate(d, mandate),
      () => as(d.host, () => postDeactivate(req(), ids({ id: account }))),
    );
    expect([ended.status, stopped.status], JSON.stringify(stopped.body)).toEqual([200, 200]);
    expect(await rows('SELECT locked_at_handover AS locked, deactivated_at IS NOT NULL AS stopped FROM org.payment_accounts WHERE id = $1', [account])).toEqual([{ locked: true, stopped: true }]);
  });

  it('屋主用自己的帳戶入帳寫到一半，同時停用它：停用等入帳提交，之後不能再用', async () => {
    const { d, mandate } = await signedLease();
    const owner = await ownerOf(d);
    expect((await terminate(d, mandate)).status).toBe(200);
    const account = await newAccount(owner);
    const mine = { ...d, host: owner };
    const [received, stopped] = await overlapping(
      t.db,
      pausable.pauseAfter(/INSERT INTO org\.receipt_confirmations/),
      () => receive(mine, account),
      () => as(owner, () => postDeactivate(req(), ids({ id: account }))),
    );
    expect([received.status, stopped.status], JSON.stringify([received.body, stopped.body])).toEqual([201, 200]);
    expect(await receive(mine, account)).toMatchObject({ status: 422, body: { code: 'account_not_usable' } });
  });

  it('手動終止與每日對帳同時：對帳先鎖住案件，終止等到之後換手，只換一次，通知各一則', async () => {
    const { d, mandate } = await signedLease();
    // 對帳看不到還沒提交的終止，所以先由對帳那一邊拿鎖：入帳之類的寫入也走同一把鎖
    const locking = () => withTx({ kind: 'org', orgId: d.host.orgId }, async (tx) => {
      await tx.query('SELECT org.lock_mandate_leases($1)', [mandate]);
      return (await tx.query<{ handed_over: number }>('SELECT handed_over FROM registry.reconcile_case_handlers(clock_timestamp(), NULL)')).rows[0].handed_over;
    });
    const [none, ended] = await overlapping(t.db, pausable.pauseAfter(/lock_mandate_leases/), locking, () => terminate(d, mandate));
    expect([none, ended.status]).toEqual([0, 200]);
    // 終止提交之後排程照常再跑一次，不多換
    expect((await daily()).failures).toEqual([]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    expect(await notices(mandate)).toEqual([1, 1]);
  });

  it('終止還沒提交時，每日排程照常跑完，不等也不換；提交之後只換一次', async () => {
    const { d, mandate } = await signedLease();
    const paused = pausable.pauseAfter(HANDED);
    const ending = terminate(d, mandate);
    await paused.reached;
    const timers = await daily();
    paused.resume();
    expect((await ending).status).toBe(200);
    expect(timers.failures).toEqual([]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    expect(await notices(mandate)).toEqual([1, 1]);
  });

  it('兩個對帳同時：只換一次，通知各一則', async () => {
    const { d, mandate } = await signedLease();
    await rows(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [mandate]);
    // 兩個交易開始時都要補同一件：先到的補完、停在還沒提交的地方，後到的等在經手紀錄的鎖上，等到之後沒有要補的。
    // 交易開始時已經補過，所以之後明確呼叫的對帳兩邊都是 0（#1594，0575）
    const reconcile = () => withTx({ kind: 'org', orgId: d.host.orgId }, (tx) => tx.query('SELECT handed_over FROM registry.reconcile_case_handlers(clock_timestamp(), NULL)'));
    const [first, second] = await overlapping(t.db, pausable.pauseAfter(/reconcile_case_handlers/), reconcile, reconcile);
    expect([first.rows, second.rows]).toEqual([[{ handed_over: 0 }], [{ handed_over: 0 }]]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    expect(await notices(mandate)).toEqual([1, 1]);
  });

  it('業者撤回先開始：撤回成立，之後換手', async () => {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    const mandate = await mandateOf(d);
    const [withdrawn, ended] = await overlapping(t.db, pausable.pauseAfter(/UPDATE org\.contracts\s+SET status/), () => t.d.withdraw(d), () => terminate(d, mandate));
    expect([withdrawn.status, ended.status]).toEqual([200, 200]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    expect(await stateOf(d)).toBe('draft');
  });

  it('換手先開始：業者的撤回不成立，由屋主撤回', async () => {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    const mandate = await mandateOf(d);
    const [ended, withdrawn] = await overlapping(t.db, pausable.pauseAfter(HANDED), () => terminate(d, mandate), () => t.d.withdraw(d));
    expect([ended.status, withdrawn.status]).toEqual([200, 404]);
    expect(await stateOf(d)).toBe('signing');
    expect(await t.d.withdraw({ ...d, host: await ownerOf(d) })).toMatchObject({ status: 200 });
  });

  it('簽署回報與換手：狀態正確，換手後的稽核在屋主的鏈', async () => {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    const mandate = await mandateOf(d);
    const owner = await ownerOf(d);
    for (const event of ['signed', 'signed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
    const [completed, ended] = await overlapping(t.db, pausable.pauseAfter(/UPDATE org\.contracts\s+SET status/), () => t.d.advance(d, 'completed'), () => terminate(d, mandate));
    expect([completed.status, ended.status]).toEqual([200, 200]);
    expect(await stateOf(d)).toBe('active');
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    const chain = await withTx({ kind: 'org', orgId: owner.orgId }, async (tx) => (await tx.query<{ action: string }>(`SELECT action FROM audit.events WHERE object_id = $1`, [d.caseId])).rows);
    expect(chain).toContainEqual({ action: 'case.handover' });
  });

  it('發起退租先開始：帶著「退租中」換手', async () => {
    const { d, mandate } = await signedLease();
    const [moved, ended] = await overlapping(
      t.db,
      pausable.pauseAfter(/UPDATE org\.cases SET state/),
      () => as(d.host, () => postMoveOut(req({ endReason: 'expiry' }), ids({ id: d.caseId }))),
      () => terminate(d, mandate),
    );
    expect([moved.status, ended.status]).toEqual([200, 200]);
    expect([await stateOf(d), await handlers(d)]).toEqual(['move_out', ['業者', '屋主']]);
  });

  it('業者結案先提交：不換手', async () => {
    const { d, mandate } = await signedLease();
    await rows(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [d.caseId]);
    const [closed, ended] = await overlapping(
      t.db,
      pausable.pauseAfter(/UPDATE org\.cases SET state/),
      () => as(d.host, () => postSettlement(req({ settledOn: day(0), note: '結清' }), ids({ id: d.caseId }))),
      () => terminate(d, mandate),
    );
    expect([closed.status, ended.status], JSON.stringify([closed.body, ended.body])).toEqual([201, 200]);
    expect([await stateOf(d), await handlers(d)]).toEqual(['closed', ['業者']]);
  });

  it('承租人確認退租點交與換手：確認成立，案件不會卡在退租中', async () => {
    const { d, mandate } = await signedLease();
    const owner = await ownerOf(d);
    const tenant: RequestContext = { kind: 'party', userId: newUlid(), partyId: await partyOf(d, 'lessee'), requestId: 't' };
    await ok(d.host, () => postMoveOut(req({ endReason: 'expiry' }), ids({ id: d.caseId })));
    const { record } = await ok(d.host, () => postInspection(req({ kind: 'move_out' }), ids({ id: d.caseId })), 201);
    const at = ids({ id: d.caseId, inspectionId: record.id as string });
    await ok(d.host, () => patchInspection(req({ inspectedOn: day(0), meters: { electricity: 1, gas: 1, water: null }, rows: [] }, 'PATCH'), at));
    await ok(d.host, () => postSubmit(req(), at));
    const [confirmed, ended] = await overlapping(t.db, pausable.pauseAfter(/INSERT INTO org\.inspection_confirmations/), () => as(tenant, () => tenantConfirm(req(), at)), () => terminate(d, mandate));
    expect([confirmed.status, ended.status]).toEqual([200, 200]);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
    expect((await daily()).failures).toEqual([]);
    expect(await stateOf(d)).toBe('settling');
    expect(await as(owner, () => postSettlement(req({ settledOn: day(0), note: '結清' }), ids({ id: d.caseId })))).toMatchObject({ status: 201 });
  });

  it('兩件委託用過同一個收款帳戶，同時終止：不互等，兩件都換手', async () => {
    const [a, b] = [await signedLease(), await signedLease()];
    const account = await newAccount(a.d.host);
    for (const { d } of [a, b]) expect((await receive(d, account)).status).toBe(201);
    const [first, second] = await overlapping(t.db, pausable.pauseAfter(HANDED), () => terminate(a.d, a.mandate), () => terminate(b.d, b.mandate));
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([await handlers(a.d), await handlers(b.d)]).toEqual([['業者', '屋主'], ['業者', '屋主']]);
  });

  it('送簽寫入「送簽處理中」時終止：終止等它提交後換手，送簽不成立，服務商的任務收回', async () => {
    const d = await t.d.build.managed_lease();
    const mandate = await mandateOf(d);
    let ending!: ReturnType<typeof terminate>;
    const [sent, ended] = await overlapping(
      t.db,
      pausable.pauseAfter(/INSERT INTO org\.outbox/),
      () => t.d.send(d, { during: async () => void (await ending) }),
      () => (ending = terminate(d, mandate)),
    );
    expect(ended.status).toBe(200);
    expect(sent.status).toBeGreaterThanOrEqual(400);
    expect(createTaskHook.created).toHaveLength(1);
    expect(createTaskHook.voided).toEqual(createTaskHook.created);
    expect(await handlers(d)).toEqual(['業者', '屋主']);
  });
});
