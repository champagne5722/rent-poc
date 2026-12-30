import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { proxyAccountEmail } from '@/lib/auth/reserved-email';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { callAs, overlapping, pausableDriver, setupPgRouteDb, type ConcurrentRouteDb, type PausableDriver } from '@/lib/pg/concurrent-route-test-kit';
import { useTxDriver as installTxDriver, withTx } from '@/lib/pg/database';
import { LEDGER_TEST_TERMS, ledgerFacts, moveToSettling, recordMoveOutStarted, setCaseState } from '@/lib/pg/ledger-test-kit';
import { TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { RequestContext } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postCancelMoveOut } from './[id]/move-out/cancel/route';
import { POST as postTerminate } from './[id]/terminate/route';

// #1784 在真實 PostgreSQL 的驗證：委託終止與業者取消應收期別同時進行時，只有兩種結果。
// - 委託先終止：業者的取消被拒絕，帳不變，改由屋主取消。
// - 取消先成立：取消算數，委託之後才終止。
// 沒有「委託已經終止、業者的取消仍然寫入」這一種。兩邊都從使用者的入口（route）走，先到的停在交易裡，確認後到的真的在等鎖才放行。
// 業者取消退租與屋主取消應收期別同時進行也一樣：取消退租先成立，終止日不再算數，期別不取消；取消期別先成立，退租不能再取消。
// 兩邊互等時資料庫會中止其中一個交易，route 丟出錯誤，下面的斷言就不成立。只在有 TEST_DATABASE_URL 時執行。
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));

const adminUrl = process.env.TEST_DATABASE_URL;
const WANG = newUlid();
const TERMINATION = '2026-11-20';
const ROUNDS = 10;
type Scope = 'repair' | 'handover' | 'rent_collection' | 'deposit_management';
const NO_RENT: Scope[] = ['repair', 'handover', 'deposit_management'];
const ALL_SCOPES: Scope[] = [...NO_RENT, 'rent_collection'];

const BEFORE_CANCEL = {
  balances: { 'asset.bank': 90000, 'income.rent': 90000 },
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'active'],
    ['2027-01', 'active'],
  ],
};
const AFTER_CANCEL = {
  balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'cancelled'],
    ['2027-01', 'cancelled'],
  ],
};
const CANCELLED = { status: 200, body: { data: { cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 } } };
const NOT_FOUND = { status: 404, body: { error: '案件不存在' } };

describe.skipIf(!adminUrl)('委託終止與取消應收期別同時進行：真實 PostgreSQL', () => {
  let db: ConcurrentRouteDb;
  let kit: RouteDb;
  let pausable: PausableDriver;
  let practice: RequestContext;
  const owner: RequestContext = { kind: 'party', userId: newUlid(), partyId: WANG, requestId: 't' };

  beforeAll(async () => {
    db = await setupPgRouteDb(adminUrl!, 6);
    kit = db.kit as RouteDb;
    pausable = pausableDriver(db.driver);
    installTxDriver(pausable.driver);
    setMailer(createMockMailer());
    practice = { kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' };
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
  }, 300_000);
  afterAll(async () => {
    setMailer(undefined);
    await db?.close();
  });

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const ids = (id: string) => ({ params: Promise.resolve({ id }) });
  const jsonReq = (payload: unknown) => new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const reply = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
  const cancel = (rc: RequestContext, caseId: string, forOwner = false) => callAs(rc, async () => reply(await postCancelPeriods(jsonReq({ terminationDate: TERMINATION, forOwner }), ids(caseId))));
  const endMandate = (mandateCaseId: string) => callAs(practice, async () => reply(await postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandateCaseId))));
  const books = async (caseId: string) => {
    const { balances, periods } = await inA((tx) => ledgerFacts(tx, caseId));
    return { balances, periods };
  };
  const stateOf = async (caseId: string) => (await inA((tx) => tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))).rows[0].state;

  /** 委託生效、代管的租賃案件預繳三期後提前終止，在結算中。 */
  async function settlingLease(scopes: Scope[] = ALL_SCOPES, ownerPartyId = WANG): Promise<{ caseId: string; mandateCaseId: string; requestId: string }> {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: ownerPartyId });
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: ownerPartyId, scopes });
    const caseId = await prepaidCase({ case_kind: 'lease', property_id: granted.propertyId });
    await inA((tx) => moveToSettling(tx, caseId, TERMINATION));
    return { caseId, mandateCaseId: mandate.caseId, requestId: granted.requestId };
  }

  /** 屋主是王先生的包租案件，預繳三期後提前終止，停在退租中，原租期已過：屋主有「結束此案件」的出口，能在退租中取消應收期別。 */
  async function moveOutMasterLease(): Promise<string> {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
    const caseId = await prepaidCase({ case_kind: 'master_lease', property_id: granted.propertyId, request_id: granted.requestId });
    await inA(async (tx) => {
      await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
      await tx.query(`UPDATE org.cases SET term_end = (now() AT TIME ZONE 'Asia/Taipei')::date - 1 WHERE id = $1`, [caseId]);
      await setCaseState(tx, caseId, 'move_out');
    });
    return caseId;
  }

  /** 業者建案件、開帳、預繳三期。 */
  async function prepaidCase(contract: Record<string, unknown>): Promise<string> {
    const created = await callAs(practice, async () => reply(await createContract(jsonReq(contract))));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const caseId = (created.body.data as { case_id: string }).case_id;
    await inA(async (tx) => {
      await openSignedCaseLedger(tx, caseId, LEDGER_TEST_TERMS);
      const account = await registerPaymentAccount(tx, { name: '收款帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, TEST_PARTY_ID);
      if (!account.ok) throw new Error('登錄收款帳戶失敗');
      const received = await confirmReceipt(tx, {
        source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 90000, valueDate: '2026-11-08',
        paymentAccountId: account.id, recordedByPartyId: TEST_PARTY_ID, onBehalf: false,
      });
      if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
    });
    return caseId;
  }

  it('委託先終止、還沒提交：業者的取消等它提交，然後被拒絕，帳不變；改由屋主取消', async () => {
    const { caseId, mandateCaseId } = await settlingLease();
    const [ended, cancelled] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.cases SET state/), () => endMandate(mandateCaseId), () => cancel(practice, caseId));
    expect(ended.status).toBe(200);
    expect(cancelled).toEqual(NOT_FOUND);
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
    expect(await cancel(owner, caseId)).toEqual(CANCELLED);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('屋主使用代辦帳號，委託先終止、還沒提交：業者原本確認的取消等它提交，然後要求重新確認，帳與稽核不變；以代屋主身分重新確認才成立', async () => {
    const [proxyParty, proxyUser, proxyOrg] = [newUlid(), newUlid(), newUlid()];
    await kit.asOwner((x) => x.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '代辦屋主')`, [proxyParty, proxyAccountEmail(proxyParty)]));
    const { caseId, mandateCaseId, requestId } = await settlingLease(ALL_SCOPES, proxyParty);
    await kit.asOwner(async (x) => {
      await x.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '代辦屋主的組織')`, [proxyOrg]);
      await x.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [proxyUser, proxyParty]);
      await x.query(`INSERT INTO registry.proxy_owners (org_id, user_id, party_id, request_id) VALUES ($1, $2, $3, $4)`, [proxyOrg, proxyUser, proxyParty, requestId]);
    });
    const audits = async () =>
      (await inA((tx) => tx.query<{ payload: unknown }>(`SELECT payload FROM audit.events WHERE action = 'case_ledger.cancel_periods' AND object_id = $1`, [caseId]))).rows.map((r) => r.payload);

    const [ended, cancelled] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.cases SET state/), () => endMandate(mandateCaseId), () => cancel(practice, caseId));
    expect(ended.status).toBe(200);
    expect(cancelled).toMatchObject({ status: 409, body: { code: 'cancel_authority_changed' } });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
    expect(await audits()).toEqual([]);
    expect(await cancel(practice, caseId, true)).toEqual(CANCELLED);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await audits()).toEqual([{ cancelled_count: 2, on_behalf_of: 'proxy_owner' }]);
  });

  it.each([
    ['剛讀到委託有效、還沒寫入', /registry\.on_behalf_mandate/],
    ['已改好期別、還沒提交', /UPDATE org\.receivable_periods/],
  ])('業者的取消先到（%s）：委託的終止等它提交，取消算數，委託之後才終止', async (_name, sql) => {
    const { caseId, mandateCaseId } = await settlingLease();
    const [cancelled, ended] = await overlapping(db, pausable.pauseAfter(sql), () => cancel(practice, caseId), () => endMandate(mandateCaseId));
    expect(cancelled).toEqual(CANCELLED);
    expect(ended.status).toBe(200);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await stateOf(mandateCaseId)).toBe('terminated');
  });

  it('屋主的取消（業者的委託範圍不含收租）和委託終止：不論先後都由屋主取消，兩邊都成立', async () => {
    const first = await settlingLease(NO_RENT);
    const [ended, afterEnd] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.cases SET state/), () => endMandate(first.mandateCaseId), () => cancel(owner, first.caseId));
    expect([ended.status, afterEnd]).toEqual([200, CANCELLED]);
    const second = await settlingLease(NO_RENT);
    const [beforeEnd, endedLater] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.receivable_periods/), () => cancel(owner, second.caseId), () => endMandate(second.mandateCaseId));
    expect([beforeEnd, endedLater.status]).toEqual([CANCELLED, 200]);
    expect(await books(first.caseId)).toEqual(AFTER_CANCEL);
    expect(await books(second.caseId)).toEqual(AFTER_CANCEL);
  });

  describe('業者取消退租與屋主取消應收期別（退租中的包租案件）', () => {
    const cancelMoveOut = (caseId: string) => callAs(practice, async () => reply(await postCancelMoveOut(jsonReq({}), ids(caseId))));

    it('取消應收期別先到（已改好期別、還沒提交）：取消退租等它提交，然後被拒絕，案件留在退租中', async () => {
      const caseId = await moveOutMasterLease();
      const [cancelled, back] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.receivable_periods/), () => cancel(owner, caseId), () => cancelMoveOut(caseId));
      expect(cancelled).toEqual(CANCELLED);
      expect(back).toMatchObject({ status: 409, body: { code: 'periods_cancelled' } });
      expect(await stateOf(caseId)).toBe('move_out');
      expect(await books(caseId)).toEqual(AFTER_CANCEL);
    });

    it('取消退租先到（已改好狀態、還沒提交）：取消應收期別等它提交，然後被拒絕，期別與帳都不變', async () => {
      const caseId = await moveOutMasterLease();
      const [back, cancelled] = await overlapping(db, pausable.pauseAfter(/UPDATE org\.cases SET state/), () => cancelMoveOut(caseId), () => cancel(owner, caseId));
      expect(back).toEqual({ status: 200, body: { data: { state: 'active' } } });
      expect(cancelled).toMatchObject({ status: 409, body: { code: 'wrong_state' } });
      expect(await stateOf(caseId)).toBe('active');
      expect(await books(caseId)).toEqual(BEFORE_CANCEL);
    });
  });

  // 主控 2026-12-29 第二次退回後的定案：授權的先後以「判斷和寫入在同一個交易、照固定的鎖順序」為準。
  // 委託終止和取消互相排隊（上面幾項）。執業資格與任職不在這把鎖底下：判斷之後才被另一個交易改掉，視為取消先成立，可以接受，
  // 不為此多鎖資格的表。這一項把這個語意寫下來：哪一邊先成立，就照哪一邊。
  describe('業者的執業資格（專任管理人員的任職）與取消的先後', () => {
    const LAPSE = `UPDATE registry.practitioner_employments SET state = $2, ended_on = $3::date
                    WHERE certificate_kind = 'rental_housing_manager' AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`;
    const lapse = () => kit.asOwner((x) => x.query(LAPSE, [kit.orgA, 'lapsed', '2026-02-01']));
    const restore = () => kit.asOwner((x) => x.query(LAPSE, [kit.orgA, 'verified', null]));

    it('資格喪失先成立（已提交）：業者的取消被拒絕，帳不變，改由屋主取消', async () => {
      const { caseId } = await settlingLease();
      await lapse();
      try {
        expect(await cancel(practice, caseId)).toEqual(NOT_FOUND);
        expect(await books(caseId)).toEqual(BEFORE_CANCEL);
        expect(await cancel(owner, caseId)).toEqual(CANCELLED);
        expect(await books(caseId)).toEqual(AFTER_CANCEL);
      } finally {
        await restore();
      }
    });

    it('取消先成立（同一個交易已經判斷完、還沒寫入時，資格才被另一個交易改掉並提交）：取消算數；之後的案件輪到屋主', async () => {
      const { caseId } = await settlingLease();
      const next = await settlingLease();
      // 停在判斷之後、寫入之前：誰能取消（periodCancellers）已經讀完，接著才讀終止日與改期別
      const paused = pausable.pauseAfter(/org\.case_move_out\(/);
      const cancelling = cancel(practice, caseId);
      try {
        await paused.reached;
        await lapse();
        paused.resume();
        expect(await cancelling).toEqual(CANCELLED);
        expect(await books(caseId)).toEqual(AFTER_CANCEL);
        // 資格已經喪失：下一件案件業者不能取消，由屋主取消
        expect(await cancel(practice, next.caseId)).toEqual(NOT_FOUND);
        expect(await cancel(owner, next.caseId)).toEqual(CANCELLED);
      } finally {
        paused.resume();
        await cancelling.catch(() => {});
        await restore();
      }
    });
  });

  it(`業者取消、屋主取消與委託終止同時送出 ${ROUNDS} 回：沒有互等；期別只被取消一次，轉回預收的金額只有一份`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { caseId, mandateCaseId } = await settlingLease();
      const [byPractice, byOwner, ended] = await Promise.all([cancel(practice, caseId), cancel(owner, caseId), endMandate(mandateCaseId)]);
      expect(ended.status, `第 ${round + 1} 回`).toBe(200);
      expect([200, 404], `第 ${round + 1} 回`).toContain(byPractice.status);
      expect([200, 404], `第 ${round + 1} 回`).toContain(byOwner.status);
      const done = [byPractice, byOwner].filter((r) => r.status === 200);
      // 兩邊都被拒絕只有一種可能：業者在終止之後、屋主在終止之前。這時候期別都還在，屋主再按一次就成立
      expect(await books(caseId), `第 ${round + 1} 回`).toEqual(done.length > 0 ? AFTER_CANCEL : BEFORE_CANCEL);
      if (done.length === 0) expect(await cancel(owner, caseId)).toEqual(CANCELLED);
    }
  });
});
