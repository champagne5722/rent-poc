import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate } from '@/lib/case-store/entry-test-kit';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { withTx } from '@/lib/pg/database';
import { LEDGER_TEST_TERMS, ledgerFacts, recordMoveOutCancelled, recordMoveOutEvent, recordMoveOutStarted, withLegacyEvents } from '@/lib/pg/ledger-test-kit';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { GET as getCancelPeriods, POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postCancelMoveOut } from './[id]/move-out/cancel/route';
import { POST as postStartMoveOut } from './[id]/move-out/route';
import { POST as postRelease } from './[id]/release/route';
import { GET as getSettlement, POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// #1784（#1721 拆出，PR #1735 盲審必改 2）：多收的租金不會因為誰按結案就變成收入。
// 結算與「結束此案件」遇到終止日之後還沒取消的應收期別，一律先擋下，不看是誰按的；被擋的每一種人都有人能取消：
// - 業者的委託範圍不含收租：由屋主取消。
// - 委託已失效、屋主還沒接手：屋主本人取消（結算中，或要「結束此案件」的退租中）。
// - 包租案件屋主要「結束此案件」：屋主取消。
// 接縫是 route 的回應與案件的帳。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託是真正生效的。
// 甲組織（kit.orgA）是業者，屋主是王先生（乙組織 kit.orgB 的成員，或沒有組織的個人）。
// 期別：2026-11、2026-12、2027-01 各 30000。終止日 2026-11-20 在第一期內，後兩期該取消。預繳 9 萬。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  setMailer(createMockMailer());
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'stranger@example.com', '路人') ON CONFLICT DO NOTHING`, [WANG, STRANGER]);
    // 王先生是真的能登入操作的屋主：有帳號，也是乙組織的成員（屋主頁要組織身分）。只有當事人紀錄的屋主在 prepaid-termination-proxy-owner.route.test.ts
    await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [WANG_USER, WANG]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), kit.orgB, WANG_USER]);
  });
});
afterEach(() => setMailer(undefined));

const WANG = newUlid();
const WANG_USER = newUlid();
const STRANGER = newUlid();
const TERMINATION = '2026-11-20';
type Scope = 'repair' | 'handover' | 'rent_collection' | 'deposit_management';
const ALL_SCOPES: Scope[] = ['repair', 'handover', 'rent_collection', 'deposit_management'];
const NO_RENT: Scope[] = ['repair', 'handover', 'deposit_management'];

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
/** 台北今天加減幾天，YYYY-MM-DD。 */
const taipeiDay = (offsetDays = 0): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date(Date.now() + offsetDays * 86_400_000));

const asPractice = (role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
const asOwnerOrg = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: WANG_USER, partyId: WANG, role: 'admin', requestId: 't' });
const asParty = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const stateOf = async (caseId: string) => (await inA((tx) => tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))).rows[0].state;
const books = async (caseId: string) => {
  const facts = await inA((tx) => ledgerFacts(tx, caseId));
  return { balances: facts.balances, activeAllocations: facts.activeAllocations, periods: facts.periods };
};
const BEFORE_CANCEL = {
  balances: { 'asset.bank': 90000, 'income.rent': 90000 },
  activeAllocations: [
    ['2026-11', 30000],
    ['2026-12', 30000],
    ['2027-01', 30000],
  ],
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'active'],
    ['2027-01', 'active'],
  ],
};
const AFTER_CANCEL = {
  balances: { 'asset.bank': 90000, 'income.rent': 30000, 'liability.prepaid_rent': 60000 },
  activeAllocations: [['2026-11', 30000]],
  periods: [
    ['2026-11', 'active'],
    ['2026-12', 'cancelled'],
    ['2027-01', 'cancelled'],
  ],
};
const PENDING = { code: 'periods_pending_cancellation', terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'], allocated: 60000 };

const setCase = (caseId: string, patch: { state: string; termStart?: string; termEnd?: string }) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = $2, term_start = coalesce($3::date, term_start), term_end = coalesce($4::date, term_end) WHERE id = $1`, [
      caseId,
      patch.state,
      patch.termStart ?? null,
      patch.termEnd ?? null,
    ]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });

interface SeedOptions {
  /** false 時不記提前終止。 */
  terminate?: boolean;
  /** false 時一元都沒收。 */
  prepaid?: boolean;
  /** false 時不開帳，案件沒有任何應收期別（舊租約）。 */
  ledger?: boolean;
}

/** 開帳、預繳三期 9 萬，記下提前終止（終止日在第一期內）。案件的狀態由呼叫端另外設。 */
async function prepayAndTerminate(caseId: string, options: SeedOptions = {}): Promise<void> {
  if (options.ledger === false) return;
  await inA(async (tx) => {
    await openSignedCaseLedger(tx, caseId, LEDGER_TEST_TERMS);
    const account = await registerPaymentAccount(tx, { name: '收款帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, TEST_PARTY_ID);
    if (!account.ok) throw new Error('登錄收款帳戶失敗');
    if (options.prepaid !== false) {
      const received = await confirmReceipt(tx, {
        source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 90000, valueDate: '2026-11-08',
        paymentAccountId: account.id, recordedByPartyId: TEST_PARTY_ID, onBehalf: false,
      });
      if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
    }
    if (options.terminate !== false) await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
  });
}

/** 委託生效（屋主是王先生），業者在受託的單位上建代管的租賃案件，預繳三期後提前終止，停在指定的狀態。 */
async function seedManaged(options: SeedOptions & { scopes?: Scope[]; state: 'move_out' | 'settling' | 'active' }): Promise<{ caseId: string; mandate: ActiveMandate }> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: options.scopes ?? ALL_SCOPES });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  expect(res.status).toBe(201);
  const caseId = ((await json(res)).data as { case_id: string }).case_id;
  await setCase(caseId, { state: 'active' });
  await prepayAndTerminate(caseId, options);
  await setCase(caseId, { state: options.state });
  return { caseId, mandate };
}

/** 業者因為已接受的包租申請建包租案件（屋主是 lessor），預繳三期後提前終止，租期昨天已過。 */
async function seedMaster(state: 'move_out' | 'settling' | 'active', options: SeedOptions = {}): Promise<string> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
  asPractice();
  const res = await createContract(jsonReq('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
  expect(res.status).toBe(201);
  const caseId = ((await json(res)).data as { case_id: string }).case_id;
  await setCase(caseId, { state: 'active' });
  await prepayAndTerminate(caseId, options);
  await setCase(caseId, { state, termEnd: taipeiDay(-1) });
  return caseId;
}

async function endMandate(mandateCaseId: string): Promise<void> {
  asPractice('admin');
  expect((await postTerminate(jsonReq('POST', { reason: '雙方合意終止' }), ids(mandateCaseId))).status).toBe(200);
}

const settle = (caseId: string) => postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(caseId));
const cancel = (caseId: string, terminationDate = TERMINATION) => postCancelPeriods(jsonReq('POST', { terminationDate }), ids(caseId));
const release = (caseId: string) => postRelease(jsonReq('POST'), ids(caseId));
const cancelStatus = async (caseId: string) => json(await getCancelPeriods(jsonReq('GET'), ids(caseId)));

describe('代管租賃，業者的委託範圍不含收租：結算擋下，由屋主取消', () => {
  it('業者結算被擋下，訊息寫明由屋主取消；業者自己不能取消；屋主取消後，業者結算成立，帳是租金 3 萬、預收 6 萬', async () => {
    const { caseId } = await seedManaged({ scopes: NO_RENT, state: 'settling' });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);

    asPractice();
    const blocked = await settle(caseId);
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({
      ...PENDING,
      error:
        '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。這些期別由屋主取消：請屋主登入後開啟這個案件，在「取消終止日之後的應收期別」按「取消應收期別」。屋主取消之後，再記錄結算',
      cancelBy: ['lessor'],
      callerCanCancel: false,
    });
    expect(await stateOf(caseId)).toBe('settling');
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
    // 業者沒有收租範圍：取消的回應與案件不存在相同（和以前一樣）
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect((await cancelStatus(caseId)).data).toMatchObject({ canCancel: false, cancelBy: ['lessor'], terminationDate: TERMINATION, pending: { periodKeys: ['2026-12', '2027-01'], allocated: 60000 } });

    // 屋主（沒有組織的個人）：讀得到自己能取消，取消成立
    asParty(WANG);
    expect((await cancelStatus(caseId)).data).toMatchObject({ canCancel: true, cancelBy: ['lessor'], terminationDate: TERMINATION, pending: { periodKeys: ['2026-12', '2027-01'], allocated: 60000 } });
    const cancelled = await cancel(caseId);
    expect({ status: cancelled.status, body: await json(cancelled) }).toEqual({ status: 200, body: { data: { cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 } } });
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect((await cancelStatus(caseId)).data).toMatchObject({ pending: null });

    asPractice();
    expect((await settle(caseId)).status).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('屋主是另一個組織的成員時也一樣能取消', async () => {
    const { caseId } = await seedManaged({ scopes: NO_RENT, state: 'settling' });
    asOwnerOrg();
    expect((await cancel(caseId)).status).toBe(200);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('屋主填的終止日和案件記下的不同：409，帶記下的終止日，什麼都不改', async () => {
    const { caseId } = await seedManaged({ scopes: NO_RENT, state: 'settling' });
    asParty(WANG);
    const res = await cancel(caseId, '2026-12-10');
    expect({ status: res.status, body: await json(res) }).toEqual({
      status: 409,
      body: { error: '終止日必須和案件記下的終止日相同（2026-11-20）', code: 'termination_date_mismatch', terminationDate: TERMINATION },
    });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });

  it('不是這個案件的人：取消與讀取的回應都與案件不存在相同', async () => {
    const { caseId } = await seedManaged({ scopes: NO_RENT, state: 'settling' });
    asParty(STRANGER);
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect(await snap(await getCancelPeriods(jsonReq('GET'), ids(caseId)))).toEqual(NOT_FOUND);
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });
});

describe('代管租賃，委託有效、範圍含收租：由業者取消，屋主不能', () => {
  it('屋主取消的回應與案件不存在相同；業者結算被擋下時寫明自己可以取消；業者取消後結算成立', async () => {
    const { caseId } = await seedManaged({ state: 'settling' });
    asParty(WANG);
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect((await cancelStatus(caseId)).data).toMatchObject({ canCancel: false, cancelBy: ['host_org'] });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);

    asPractice();
    const blocked = await json(await settle(caseId));
    expect(blocked).toMatchObject({ ...PENDING, cancelBy: ['host_org'], callerCanCancel: true });
    expect((await cancel(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });
});

describe('代管租賃，一元都沒收（#1784）', () => {
  const HEAD = '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），這幾期尚未收款。';
  const UNPAID = { ...PENDING, allocated: 0 };
  const PERIODS_CANCELLED = { balances: {}, activeAllocations: [], periods: AFTER_CANCEL.periods };

  it('結算：照樣擋下，訊息寫明尚未收款；取消後不寫分錄，結算成立', async () => {
    const { caseId } = await seedManaged({ state: 'settling', prepaid: false });
    asPractice('staff');
    expect(await json(await settle(caseId))).toEqual({
      ...UNPAID,
      error: `${HEAD}你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算`,
      cancelBy: ['host_org'],
      callerCanCancel: true,
    });
    expect((await json(await cancel(caseId))).data).toEqual({ cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 0 });
    expect(await books(caseId)).toEqual(PERIODS_CANCELLED);
    expect((await settle(caseId)).status).toBe(201);
  });

  it('「結束此案件」：照樣擋下，訊息寫明尚未收款；屋主取消後結束成立', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'move_out', prepaid: false });
    await endMandate(mandate.caseId);
    asPractice('admin');
    expect(await json(await release(caseId))).toMatchObject({ ...UNPAID, error: expect.stringContaining(`${HEAD}這些期別由屋主取消`), cancelBy: ['lessor'], callerCanCancel: false });
    asParty(WANG);
    expect((await cancel(caseId)).status).toBe(200);
    expect(await books(caseId)).toEqual(PERIODS_CANCELLED);
    expect((await release(caseId)).status).toBe(200);
  });
});

describe('代管租賃，委託有效但業者資格失效：業者不能代收租金，由屋主取消', () => {
  const IN_PRACTICE = `entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`;
  it.each([
    ['代管業別失效', `UPDATE registry.practice_licenses SET state = 'lapsed' WHERE kind = 'management' AND ${IN_PRACTICE}`],
    ['沒有可簽章的專任管理人員', `UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE certificate_kind = 'rental_housing_manager' AND ${IN_PRACTICE}`],
  ])('%s：業者結算被擋下、不能取消；屋主取消後，業者結算成立', async (_name, lapse) => {
    const { caseId } = await seedManaged({ state: 'settling' });
    await kit.asOwner((db) => db.query(lapse, [kit.orgA]));
    asPractice();
    expect(await json(await settle(caseId))).toMatchObject({ ...PENDING, cancelBy: ['lessor'], callerCanCancel: false });
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect((await cancelStatus(caseId)).data).toMatchObject({ canCancel: false, forOwner: false, cancelBy: ['lessor'] });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
    asParty(WANG);
    expect((await cancelStatus(caseId)).data).toMatchObject({ canCancel: true, forOwner: false });
    expect((await cancel(caseId)).status).toBe(200);
    asPractice();
    expect((await settle(caseId)).status).toBe(201);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });
});

describe('代管租賃，委託已失效、屋主還沒接手', () => {
  it('結算中：業者與屋主的結算都被擋下；屋主取消後，屋主結算成立', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'settling' });
    await endMandate(mandate.caseId);

    asPractice();
    expect(await json(await settle(caseId))).toMatchObject({ ...PENDING, cancelBy: ['lessor'], callerCanCancel: false });
    // 委託失效後業者的寫入凍結：不能取消
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);

    asParty(WANG);
    const blocked = await settle(caseId);
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({
      ...PENDING,
      error: '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算',
      cancelBy: ['lessor'],
      callerCanCancel: true,
    });
    expect(await stateOf(caseId)).toBe('settling');
    // 屋主的結算讀取結果：能取消，有終止日（畫面用這兩個欄位決定要不要顯示取消）
    expect((await json(await getSettlement(jsonReq('GET'), ids(caseId)))).meta).toMatchObject({ canClose: true, canCancelPeriods: true, terminationDate: TERMINATION });

    expect((await cancel(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('退租中，「結束此案件」：管理員與屋主都被擋下；屋主在退租中就能取消；取消後結束成立', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'move_out' });
    await endMandate(mandate.caseId);

    asPractice('admin');
    const byAdmin = await release(caseId);
    expect(byAdmin.status).toBe(409);
    expect(await json(byAdmin)).toEqual({
      ...PENDING,
      error:
        '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。這些期別由屋主取消：請屋主登入後開啟這個案件，在「取消終止日之後的應收期別」按「取消應收期別」。屋主取消之後，再結束此案件',
      cancelBy: ['lessor'],
      callerCanCancel: false,
    });
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);

    asParty(WANG);
    expect(await json(await release(caseId))).toMatchObject({ ...PENDING, cancelBy: ['lessor'], callerCanCancel: true });
    expect(await stateOf(caseId)).toBe('move_out');
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);

    const cancelled = await cancel(caseId);
    expect({ status: cancelled.status, body: await json(cancelled) }).toEqual({ status: 200, body: { data: { cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 } } });
    const released = await release(caseId);
    expect({ status: released.status, body: await json(released) }).toEqual({ status: 200, body: { data: { state: 'closed' } } });
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('退租中、委託仍然有效：屋主不能取消（退租還能取消，照正常流程走到結算中再取消）', async () => {
    const { caseId } = await seedManaged({ state: 'move_out' });
    asParty(WANG);
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    asPractice();
    const res = await cancel(caseId);
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });

  it('生效中、退租取消過：之前記下的終止日不算數，「結束此案件」不擋', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'active' });
    await inA((tx) => recordMoveOutCancelled(tx, caseId));
    await endMandate(mandate.caseId);
    asParty(WANG);
    expect((await release(caseId)).status).toBe(200);
  });

  it('沒有提前終止（生效中）：「結束此案件」照常成立', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'active', terminate: false });
    await endMandate(mandate.caseId);
    asPractice('admin');
    expect((await release(caseId)).status).toBe(200);
  });
});

describe('包租案件：屋主「結束此案件」（PR #1735 盲審舉的例子：提前終止的包租案件留到原租期屆滿）', () => {
  it.each(['move_out', 'settling'] as const)('%s：屋主結束被擋下；屋主取消後結束成立，帳是租金 3 萬、預收 6 萬', async (state) => {
    const caseId = await seedMaster(state);
    asOwnerOrg();
    const blocked = await release(caseId);
    expect(blocked.status).toBe(409);
    const body = await json(blocked);
    expect(body).toMatchObject({ ...PENDING, callerCanCancel: true });
    expect(body.cancelBy).toContain('lessor');
    expect(await stateOf(caseId)).toBe(state);
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);

    expect((await cancel(caseId)).status).toBe(200);
    expect((await release(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('結算中：業者也能取消，取消後業者結算成立', async () => {
    const caseId = await seedMaster('settling');
    asPractice();
    expect(await json(await settle(caseId))).toMatchObject({ ...PENDING, callerCanCancel: true });
    expect((await cancel(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  });

  it('租期還沒過：屋主沒有結束的出口，也不能取消', async () => {
    const caseId = await seedMaster('move_out');
    await setCase(caseId, { state: 'move_out', termEnd: taipeiDay(30) });
    asOwnerOrg();
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });

  it('屋主在退租中取消應收期別之後，業者不能再取消退租（取消不能復原）', async () => {
    const caseId = await seedMaster('move_out');
    asOwnerOrg();
    expect((await cancel(caseId)).status).toBe(200);
    asPractice();
    const res = await postCancelMoveOut(jsonReq('POST'), ids(caseId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'periods_cancelled' });
    expect(await stateOf(caseId)).toBe('move_out');
  });

  it('沒有提前終止：屋主結束照常成立', async () => {
    const caseId = await seedMaster('active', { terminate: false });
    asOwnerOrg();
    expect((await release(caseId)).status).toBe(200);
  });
});

// 第二次盲審必改 1、2、3：終止日、結束原因、結案事件的來源、租賃單位履歷採同一筆有效的發起退租（org.case_move_out）。
// 規則的對照表在 src/lib/case-ledger/move-out-source.test.ts，這裡從使用者的入口走到寫入的結果。
describe('哪一筆發起退租有效：從入口走到結案事件與租賃單位履歷', () => {
  const EARLY = { endReason: 'early_termination', terminationDate: TERMINATION, endReasonText: '承租人調職' };
  type Step = { type: 'move_out_started' | 'move_out_cancelled'; payload?: Record<string, unknown>; legacy?: boolean };
  /** 依寫入的先後寫事件；事件編號與服務的時鐘都和寫入的先後相反（先寫的編號比較大、時間比較晚）。 */
  async function writeEvents(caseId: string, steps: Step[]): Promise<void> {
    const eventIds = steps.map(() => newUlid()).sort().reverse();
    await withLegacyEvents(
      (sql) => kit.asOwner((db) => db.exec(sql)),
      async () => {
        for (const [i, step] of steps.entries()) await inA((tx) => recordMoveOutEvent(tx, caseId, step.type, { ...step, id: eventIds[i], secondsFromNow: (steps.length - i) * 30 }));
      },
    );
  }
  const closedPayload = async (caseId: string) =>
    (await inA((tx) => tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [caseId]))).rows[0].payload;
  /** 租賃單位履歷：這件案件寫入的結束原因、原因文字與期間迄日。 */
  const history = (caseId: string) =>
    kit.asOwner(async (db) => {
      const { rows } = await db.query<{ end_reason: string; end_reason_text: string | null; period_end: string | null }>(
        `SELECT end_reason, end_reason_text, to_char(period_end, 'YYYY-MM-DD') AS period_end FROM registry.rental_unit_history WHERE case_id = $1`,
        [caseId],
      );
      return rows;
    });
  const termEndOf = async (caseId: string) =>
    (await inA((tx) => tx.query<{ d: string | null }>(`SELECT to_char(term_end, 'YYYY-MM-DD') AS d FROM org.cases WHERE id = $1`, [caseId]))).rows[0].d;

  /** 誰從哪個出口結案：原始的結案事件（種類、按的人、結束的來源），加上稽核的結束方。 */
  const exitOf = async (caseId: string) => {
    const event = (
      await inA((tx) => tx.query<{ type: string; via: string | null; actor: string; source: string | null }>(`SELECT type, payload ->> 'via' AS via, actor_party_id AS actor, payload ->> 'endSource' AS source FROM org.case_events WHERE case_id = $1 AND to_state = 'closed'`, [caseId]))
    ).rows;
    const audit = await inA((tx) => tx.query<{ by: string }>(`SELECT payload ->> 'by' AS by FROM audit.events WHERE action = 'case.release' AND object_id = $1`, [caseId]));
    return { event, by: audit.rows.map((r) => r.by) };
  };
  /** 業者在案件詳情看到的結束來源。 */
  const endSourceOf = async (caseId: string) => {
    asPractice();
    const loaded = await loadCaseDetailNext(caseId);
    if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
    return loaded.detail.endSource;
  };

  it('上線前發起又取消的退租（取消的編號比較小）不會復活：委託失效後，屋主從生效中「結束此案件」照常成立', async () => {
    const { caseId, mandate } = await seedManaged({ state: 'active', terminate: false });
    await writeEvents(caseId, [
      { type: 'move_out_started', payload: EARLY, legacy: true },
      { type: 'move_out_cancelled', legacy: true },
    ]);
    await endMandate(mandate.caseId);
    asParty(WANG);
    expect(await cancelStatus(caseId)).toMatchObject({ data: { terminationDate: null, pending: null } });
    expect((await release(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });

  it('上線前重新發起、兩次的終止日不同、先後確定不了：取消與結算都擋下並說明，帳不動；不會照舊的日期多取消一期', async () => {
    const { caseId } = await seedManaged({ state: 'active', terminate: false });
    await writeEvents(caseId, [
      { type: 'move_out_started', payload: EARLY, legacy: true },
      { type: 'move_out_cancelled', legacy: true },
      { type: 'move_out_started', payload: { ...EARLY, terminationDate: '2026-12-20' }, legacy: true },
    ]);
    await setCase(caseId, { state: 'settling' });
    asPractice();
    for (const date of [TERMINATION, '2026-12-20']) {
      const res = await cancel(caseId, date);
      expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'termination_unconfirmed' });
    }
    const blocked = await settle(caseId);
    expect(blocked.status).toBe(409);
    const body = await json(blocked);
    expect(body).toMatchObject({ code: 'termination_date_unusable', problem: 'unconfirmed' });
    expect(body.error).toContain('待人確認');
    expect(await stateOf(caseId)).toBe('settling');
    expect(await books(caseId)).toEqual(BEFORE_CANCEL);
  });

  it('先登記到期、取消退租、再登記提前終止，後一筆的時間比較早：取消、結案事件的來源、履歷都照提前終止', async () => {
    const { caseId } = await seedManaged({ state: 'active', terminate: false });
    await writeEvents(caseId, [{ type: 'move_out_started', payload: { endReason: 'expiry' } }, { type: 'move_out_cancelled' }, { type: 'move_out_started', payload: EARLY }]);
    await setCase(caseId, { state: 'settling' });
    asPractice();
    expect((await cancel(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await closedPayload(caseId)).toMatchObject({ endSource: 'early_termination' });
    expect(await history(caseId)).toEqual([{ end_reason: 'early_termination', end_reason_text: '承租人調職', period_end: TERMINATION }]);
  });

  it('兩次都提前終止、日期不同，後一筆的時間比較早：履歷的迄日和取消期別用的終止日是同一天', async () => {
    const { caseId } = await seedManaged({ state: 'active', terminate: false });
    await writeEvents(caseId, [
      { type: 'move_out_started', payload: { ...EARLY, terminationDate: '2026-12-20', endReasonText: '第一次的原因' } },
      { type: 'move_out_cancelled' },
      { type: 'move_out_started', payload: EARLY },
    ]);
    await setCase(caseId, { state: 'settling' });
    asPractice();
    expect(await json(await settle(caseId))).toMatchObject({ code: 'periods_pending_cancellation', terminationDate: TERMINATION, periodKeys: ['2026-12', '2027-01'] });
    expect((await cancel(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await history(caseId)).toEqual([{ end_reason: 'early_termination', end_reason_text: '承租人調職', period_end: TERMINATION }]);
  });

  it('先登記提前終止、取消退租、再登記到期：沒有要取消的期別，結案事件的來源與履歷都是到期，迄日是租期迄日', async () => {
    const { caseId } = await seedManaged({ state: 'active', terminate: false });
    await writeEvents(caseId, [{ type: 'move_out_started', payload: EARLY }, { type: 'move_out_cancelled' }, { type: 'move_out_started', payload: { endReason: 'expiry' } }]);
    await setCase(caseId, { state: 'settling' });
    asPractice();
    expect((await settle(caseId)).status).toBe(201);
    expect(await closedPayload(caseId)).toMatchObject({ endSource: 'expiry' });
    expect(await history(caseId)).toEqual([{ end_reason: 'expiry', end_reason_text: null, period_end: await termEndOf(caseId) }]);
  });

  // 第四次盲審：包租業者上線前更正過知悉日（取消退租再發起一次），通知期限跟著變。這兩項只記在事件裡，結案、帳與履歷都不用它們，
  // 所以兩次的終止日、結束原因與原因文字相同時就是同一個終止，不是待人確認。
  describe('上線前取消退租再發起一次：只看結案、帳與履歷採用的內容相不相同', () => {
    const FIRST = { endReason: 'early_termination', terminationDate: TERMINATION, reason: '屋主收回自住', terminatedByLessor: true, knownOn: '2026-11-03' };
    /** 發起、取消、再發起都走正式的入口，事件是上線前的格式（沒有寫入序號）。預繳三期 9 萬。 */
    async function restarted(second: Record<string, unknown>, { state, managed }: { state: 'move_out' | 'settling'; managed?: boolean }): Promise<string> {
      // 租賃案件的入口不再收舊的「提前終止」（#1786），代管租賃改送雙方同意提前終止：知悉日換成雙方同意的日期，原因換成補充說明。
      // 寫進事件的結束原因、終止日與原因文字和原本相同；只記在事件裡、結案與帳不用的那一項，從知悉日變成同意日
      const forCase = (payload: Record<string, unknown>) =>
        managed && payload.endReason === 'early_termination'
          ? { endReason: 'mutual_termination', agreedOn: payload.knownOn, terminationDate: payload.terminationDate, note: payload.reason }
          : payload;
      const { caseId, mandate } = managed ? await seedManaged({ state: 'active', terminate: false }) : { caseId: await seedMaster('active', { terminate: false }), mandate: null };
      asPractice();
      await withLegacyEvents(
        (sql) => kit.asOwner((db) => db.exec(sql)),
        async () => {
          expect((await postStartMoveOut(jsonReq('POST', forCase(FIRST)), ids(caseId))).status).toBe(200);
          expect((await postCancelMoveOut(jsonReq('POST'), ids(caseId))).status).toBe(200);
          expect((await postStartMoveOut(jsonReq('POST', forCase(second)), ids(caseId))).status).toBe(200);
        },
      );
      await setCase(caseId, { state });
      if (mandate) await endMandate(mandate.caseId);
      return caseId;
    }
    const startedEvents = async (caseId: string) =>
      (
        await inA((tx) =>
          tx.query<{ seq: string | null; known: string }>(
            `SELECT seq, coalesce(payload ->> 'knownOn', payload ->> 'agreedOn') AS known FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started' ORDER BY 2`,
            [caseId],
          ),
        )
      ).rows;
    /** 業者的結算頁籤讀到的終止日。 */
    const settlementDate = async (caseId: string) => {
      asPractice();
      return (await json(await getSettlement(jsonReq('GET'), ids(caseId)))).meta.terminationDate;
    };
    const masterByOwner = { signIn: asOwnerOrg, close: release, closed: 200, event: { type: 'closed', via: 'owner_release', actor: WANG, source: 'early_termination' }, by: ['lessor'] };
    /** 案件從這兩種狀態走得到的每一個結案入口。 */
    const exits = [
      { exit: '包租，退租中，屋主「結束此案件」', state: 'move_out' as const, ...masterByOwner },
      { exit: '包租，結算中，屋主「結束此案件」', state: 'settling' as const, ...masterByOwner },
      { exit: '包租，結算中，業者結算', state: 'settling' as const, signIn: () => asPractice(), close: settle, closed: 201, event: { type: 'closed', via: null, actor: TEST_PARTY_ID, source: 'early_termination' }, by: [] as string[] },
      { exit: '委託已失效的代管租賃，退租中，屋主「結束此案件」', state: 'move_out' as const, managed: true, signIn: () => asParty(WANG), close: release, closed: 200, event: { type: 'handed_over', via: null, actor: WANG, source: 'early_termination' }, by: ['lessor'] },
    ];

    it.each(exits)('只更正知悉日（$exit）：讀得到終止日，取消與結案都成立，履歷與帳照這個終止日', async ({ signIn, close, closed, event, by, ...seed }) => {
      const caseId = await restarted({ ...FIRST, knownOn: '2026-11-04' }, seed);
      expect(await startedEvents(caseId)).toEqual([
        { seq: null, known: '2026-11-03' },
        { seq: null, known: '2026-11-04' },
      ]);
      expect(await settlementDate(caseId)).toBe(TERMINATION);
      signIn();
      expect(await cancelStatus(caseId)).toMatchObject({ data: { terminationDate: TERMINATION, canCancel: true, pending: { periodKeys: ['2026-12', '2027-01'], allocated: 60000 } } });
      const blocked = await close(caseId);
      expect(blocked.status).toBe(409);
      expect(await json(blocked)).toMatchObject({ ...PENDING, callerCanCancel: true });
      expect(await books(caseId)).toEqual(BEFORE_CANCEL);

      expect((await cancel(caseId)).status).toBe(200);
      expect((await close(caseId)).status).toBe(closed);
      expect(await stateOf(caseId)).toBe('closed');
      expect(await books(caseId)).toEqual(AFTER_CANCEL);
      expect(await history(caseId)).toEqual([{ end_reason: 'early_termination', end_reason_text: '屋主收回自住', period_end: TERMINATION }]);
      expect(await exitOf(caseId)).toEqual({ event: [event], by });
      expect(await endSourceOf(caseId)).toBe('early_termination');
    });

    it.each(
      [
        { name: '終止日不同', second: { ...FIRST, terminationDate: '2026-12-20' } },
        { name: '原因文字不同', second: { ...FIRST, reason: '雙方合意終止' } },
        { name: '結束原因不同', second: { endReason: 'expiry' } },
      ].flatMap((c) => exits.map((e) => ({ ...c, ...e }))),
    )('$name（$exit）：維持待人確認，取消與結案都擋下，帳與履歷不動', async ({ second, signIn, close, ...seed }) => {
      const caseId = await restarted(second, seed);
      expect(await settlementDate(caseId)).toBeNull();
      signIn();
      expect(await cancelStatus(caseId)).toMatchObject({ data: { terminationDate: null, pending: null } });
      const cancelled = await cancel(caseId);
      expect({ status: cancelled.status, code: (await json(cancelled)).code }).toEqual({ status: 409, code: 'termination_unconfirmed' });
      const blocked = await close(caseId);
      expect(blocked.status).toBe(409);
      const body = await json(blocked);
      expect(body).toMatchObject({ code: 'termination_date_unusable', problem: 'unconfirmed' });
      expect(body.error).toContain('結束原因、原因文字或終止日不同');
      expect(await stateOf(caseId)).toBe(seed.state);
      expect(await books(caseId)).toEqual(BEFORE_CANCEL);
      expect(await history(caseId)).toEqual([]);
    });

    it.each([
      { name: '只差知悉日', second: { ...FIRST, knownOn: '2026-11-04' }, before: TERMINATION },
      { name: '終止日不同，待人確認', second: { ...FIRST, terminationDate: '2026-12-20' }, before: null },
    ])('上線後在退租中取消退租、改一個終止日重新發起（舊事件$name）：以新的為準，舊的不再算數', async ({ second, before }) => {
      const caseId = await restarted(second, { state: 'move_out' });
      expect(await settlementDate(caseId)).toBe(before);
      expect((await postCancelMoveOut(jsonReq('POST'), ids(caseId))).status).toBe(200);
      expect(await settlementDate(caseId)).toBeNull();
      expect((await postStartMoveOut(jsonReq('POST', { ...FIRST, terminationDate: '2026-12-10' }), ids(caseId))).status).toBe(200);
      expect(await settlementDate(caseId)).toBe('2026-12-10');
      asOwnerOrg();
      expect(await json(await cancel(caseId, '2026-12-10'))).toMatchObject({ data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 } });
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual([{ end_reason: 'early_termination', end_reason_text: '屋主收回自住', period_end: '2026-12-10' }]);
    });
  });

  // 第三次盲審：從「結束此案件」直接結案時，以前履歷只記出口（移交、屋主結束），期間留到原租期迄日。
  // 誰從哪個出口結案另外留在結案事件（種類、via、按的人）與稽核（by），不佔用履歷的結束原因。
  describe('從「結束此案件」直接結案：履歷記實際搬走的日期與提前終止的原因，誰從哪個出口結案另外保留', () => {
    const MOVED_OUT_EARLY = [{ period_end: TERMINATION, end_reason: 'early_termination', end_reason_text: '承租人調職' }];

    it.each([
      ['業者的管理員', () => asPractice('admin'), { event: [{ type: 'handed_over', via: null, actor: TEST_PARTY_ID, source: 'early_termination' }], by: ['host_org'] }],
      ['屋主', () => asParty(WANG), { event: [{ type: 'handed_over', via: null, actor: WANG, source: 'early_termination' }], by: ['lessor'] }],
    ])('委託已失效的代管租賃，由%s結束', async (_name, signIn, exit) => {
      const { caseId, mandate } = await seedManaged({ state: 'active', terminate: false });
      await writeEvents(caseId, [{ type: 'move_out_started', payload: EARLY }]);
      await setCase(caseId, { state: 'move_out', termEnd: '2027-01-31' });
      await endMandate(mandate.caseId);
      asParty(WANG);
      expect((await cancel(caseId)).status).toBe(200);
      signIn();
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual(MOVED_OUT_EARLY);
      expect(await exitOf(caseId)).toEqual(exit);
      expect(await endSourceOf(caseId)).toBe('early_termination');
      expect(await books(caseId)).toEqual(AFTER_CANCEL);
    });

    it.each(['move_out', 'settling'] as const)('等到原租期屆滿的包租（%s），由屋主結束', async (state) => {
      const caseId = await seedMaster('active', { terminate: false });
      await writeEvents(caseId, [{ type: 'move_out_started', payload: EARLY }]);
      await setCase(caseId, { state });
      asOwnerOrg();
      expect((await cancel(caseId)).status).toBe(200);
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual(MOVED_OUT_EARLY);
      expect(await exitOf(caseId)).toEqual({ event: [{ type: 'closed', via: 'owner_release', actor: WANG, source: 'early_termination' }], by: ['lessor'] });
      expect(await endSourceOf(caseId)).toBe('early_termination');
      expect(await books(caseId)).toEqual(AFTER_CANCEL);
    });

    it('發起退租記的是到期：結束原因是到期，迄日是租期迄日', async () => {
      const caseId = await seedMaster('active', { terminate: false });
      await writeEvents(caseId, [{ type: 'move_out_started', payload: { endReason: 'expiry' } }]);
      await setCase(caseId, { state: 'move_out' });
      asOwnerOrg();
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual([{ period_end: await termEndOf(caseId), end_reason: 'expiry', end_reason_text: null }]);
      expect((await exitOf(caseId)).event).toMatchObject([{ via: 'owner_release', source: 'expiry' }]);
      expect(await endSourceOf(caseId)).toBe('expiry');
    });

    const withoutSource: { name: string; steps: Step[]; state: 'active' | 'move_out' }[] = [
      { name: '取消過退租', steps: [{ type: 'move_out_started', payload: EARLY }, { type: 'move_out_cancelled' }], state: 'active' },
      { name: '發起退租沒有填原因', steps: [{ type: 'move_out_started' }], state: 'move_out' },
    ];
    it.each(withoutSource)('$name，代管租賃：結案事件不寫來源，履歷照舊記出口，迄日是租期迄日，案件沒有結束來源', async ({ steps, state }) => {
      const { caseId, mandate } = await seedManaged({ state: 'active', terminate: false });
      await writeEvents(caseId, steps);
      await setCase(caseId, { state, termEnd: '2027-01-31' });
      await endMandate(mandate.caseId);
      asPractice('admin');
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual([{ period_end: '2027-01-31', end_reason: 'handover', end_reason_text: null }]);
      expect((await exitOf(caseId)).event).toMatchObject([{ type: 'handed_over', source: null }]);
      expect(await endSourceOf(caseId)).toBeNull();
    });
    it.each(withoutSource)('$name，包租：結案事件不寫來源，履歷照舊記出口，迄日是租期迄日，案件沒有結束來源', async ({ steps, state }) => {
      const caseId = await seedMaster('active', { terminate: false });
      await writeEvents(caseId, steps);
      await setCase(caseId, { state });
      asOwnerOrg();
      expect((await release(caseId)).status).toBe(200);
      expect(await history(caseId)).toEqual([{ period_end: await termEndOf(caseId), end_reason: 'owner_release', end_reason_text: null }]);
      expect((await exitOf(caseId)).event).toMatchObject([{ via: 'owner_release', source: null }]);
      expect(await endSourceOf(caseId)).toBeNull();
    });
  });

  // 第三次盲審：以前先看有沒有期別要取消，沒有就放行，租期外的終止日會寫進履歷（把租期延長，或迄日早於起日）。
  describe('舊資料的終止日不在租期內：不管有沒有待取消的期別，兩個結案入口都在寫入前擋下並說明', () => {
    const TERM_START = '2026-11-01';
    const seeded = {
      '結算（代管租賃）': async (options: SeedOptions) => ({ caseId: (await seedManaged({ ...options, state: 'active' })).caseId, state: 'settling', signIn: asPractice, close: settle }),
      '結束此案件（代管租賃）': async (options: SeedOptions) => {
        const { caseId, mandate } = await seedManaged({ ...options, state: 'active' });
        await endMandate(mandate.caseId);
        return { caseId, state: 'move_out', signIn: () => asParty(WANG), close: release };
      },
      '結束此案件（包租）': async (options: SeedOptions) => ({ caseId: await seedMaster('active', options), state: 'move_out', signIn: asOwnerOrg, close: release }),
    };
    it.each(
      Object.entries(seeded).flatMap(([entry, seed]) => [
        { entry, seed, name: '晚於租期迄日，之後沒有期別要取消', date: '2027-03-01', ledger: true },
        { entry, seed, name: '早於租期起日，案件沒有任何期別', date: '2026-10-01', ledger: false },
      ]),
    )('$entry：$name', async ({ seed, date, ledger }) => {
      const { caseId, state, signIn, close } = await seed({ terminate: false, ledger });
      await writeEvents(caseId, [{ type: 'move_out_started', payload: { ...EARLY, terminationDate: date } }]);
      const termEnd = (await termEndOf(caseId)) ?? '2027-01-31';
      await setCase(caseId, { state, termStart: TERM_START, termEnd });
      const before = await books(caseId);
      signIn();
      const blocked = await close(caseId);
      expect(blocked.status).toBe(409);
      const body = await json(blocked);
      expect(body).toMatchObject({ code: 'termination_date_unusable', problem: 'out_of_term', terminationDate: date, termStart: TERM_START, termEnd });
      expect(body.error).toContain(`終止日（${date}）不在租期內（${TERM_START} 至 ${termEnd}）`);
      expect(await stateOf(caseId)).toBe(state);
      expect(await history(caseId)).toEqual([]);
      expect(await books(caseId)).toEqual(before);
    });
  });

  it.each([
    ['有生效的期別', true],
    ['沒有生效的期別（舊租約沒有產生應收期別）', false],
  ])('終止日不是存在的日期，%s：結算在寫入前回 409 與說明，不是資料庫錯誤；案件留在結算中', async (_name, withPeriods) => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ALL_SCOPES });
    asPractice();
    const caseId = ((await json(await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId })))).data as { case_id: string }).case_id;
    await setCase(caseId, { state: 'active' });
    if (withPeriods) await inA((tx) => openSignedCaseLedger(tx, caseId, LEDGER_TEST_TERMS));
    await writeEvents(caseId, [{ type: 'move_out_started', payload: { endReason: 'early_termination', terminationDate: '2026-02-30' } }]);
    await setCase(caseId, { state: 'settling' });
    asPractice();
    const blocked = await settle(caseId);
    expect(blocked.status).toBe(409);
    const body = await json(blocked);
    expect(body).toMatchObject({ code: 'termination_date_unusable', problem: 'missing' });
    expect(body.error).toContain('不是存在的日期');
    expect(await stateOf(caseId)).toBe('settling');
    expect(await history(caseId)).toEqual([]);
  });
});

// 第二次盲審指出的缺口：同一個帳號既是主辦組織的成員、又是案件的出租人時，讀取（GET）與寫入（POST）必須給同一個答案。
describe('同一個帳號既是業者的成員，又是這件案件的出租人', () => {
  /** 王先生（案件的出租人）同時是業者組織的成員。 */
  async function asBoth(role: OrgRole): Promise<void> {
    await kit.asOwner((db) => db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, WANG_USER, role]));
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: WANG_USER, partyId: WANG, role, requestId: 't' });
  }

  it.each(['admin', 'staff', 'viewer'] as const)('%s：輪到屋主取消時，讀取說能不能取消，和實際送出取消的結果相同', async (role) => {
    const { caseId } = await seedManaged({ scopes: NO_RENT, state: 'settling' });
    await asBoth(role);
    const { canCancel } = (await cancelStatus(caseId)).data as { canCancel: boolean };
    const posted = await cancel(caseId);
    expect({ role, canCancel, cancelled: posted.status === 200 }).toEqual({ role, canCancel, cancelled: canCancel });
    expect(await books(caseId)).toEqual(canCancel ? AFTER_CANCEL : BEFORE_CANCEL);
  });
});

// 瀏覽器走查發現：屋主從資產總覽、物件頁、案件列表點進去的是新版案件頁（/cases/[id]），那一頁以前沒有取消與結束的入口，
// 擋下的訊息卻請屋主「開啟這個案件」去按。「能登入」要連同「從正常入口走得到按鈕」一起成立。
describe('屋主從正常入口點進的案件頁（新版），有屋主的入口', () => {
  const ownerActions = async (caseId: string) => {
    const loaded = await loadCaseDetailNext(caseId);
    if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
    return { scope: loaded.detail.scope, ownerActions: loaded.detail.ownerActions };
  };

  it.each(['move_out', 'settling'] as const)('代管租賃 %s：出租人看到取消的區塊與通往屋主案件頁的入口', async (state) => {
    const { caseId, mandate } = await seedManaged({ state });
    await endMandate(mandate.caseId);
    asOwnerOrg();
    expect(await ownerActions(caseId)).toEqual({ scope: 'member', ownerActions: { href: `/owner/cases/${caseId}` } });
  });

  it('包租案件的屋主也有；生效中的案件沒有（沒有要屋主按的事）；業者自己的頁面沒有', async () => {
    const master = await seedMaster('move_out');
    asOwnerOrg();
    expect((await ownerActions(master)).ownerActions).toEqual({ href: `/owner/cases/${master}` });
    const { caseId } = await seedManaged({ state: 'active', terminate: false });
    asOwnerOrg();
    expect((await ownerActions(caseId)).ownerActions).toBeUndefined();
    asPractice();
    expect(await ownerActions(master)).toEqual({ scope: 'host', ownerActions: undefined });
  });
});
