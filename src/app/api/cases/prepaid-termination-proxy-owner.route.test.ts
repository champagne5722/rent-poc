import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelPeriods, getCancelPeriodsStatus } from '@/components/case-detail/settlement/cancel-periods-api';
import { proxyAccountEmail } from '@/lib/auth/reserved-email';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { activateMandate } from '@/lib/case-store/entry-test-kit';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { actAsAccount, json, loginNow, ownerAccount, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { createOwnerOrg } from '@/lib/orgs/onboarding';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { withTx } from '@/lib/pg/test-tx';
import { LEDGER_TEST_TERMS, ledgerFacts, recordMoveOutStarted } from '@/lib/pg/ledger-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { confirmRequest, proxyToAccepted } from '@/lib/proxy-requests/proxy-management-kit';
import { createProxy } from '@/lib/proxy-requests/test-kit';
import type { OrgRole } from '@/lib/request-context';
import { POST as createContract } from '../contracts/route';
import { GET as getCancelPeriods, POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postRelease } from './[id]/release/route';
import { GET as getSettlement, POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// #1784：屋主使用代辦帳號（沒有人能登入）時，終止日之後的應收期別由業者的管理員代屋主取消。
// 不這樣做的話，依規則輪到屋主取消的案件，結算與「結束此案件」會一直被擋下，沒有人能按。
// 案件從真的代辦申請走出來：業者建立申請、屋主在確認頁確認、營運者核對、業者接受、委託生效、業者建代管的租賃案件。
// 屋主的代辦帳號不是測試自己寫進資料庫的。接縫是 route 的回應、案件的帳與稽核。
// 期別：2026-11、2026-12、2027-01 各 30000。終止日 2026-11-20 在第一期內，後兩期該取消。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as import('@/lib/file-store').FileStore | undefined }));
vi.mock('@/lib/file-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/file-store')>();
  return { ...original, getFileStore: (...args: Parameters<typeof original.getFileStore>) => holder.store ?? original.getFileStore(...args) };
});

let pk: PracticeKit;
let practice: Account;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await pk.close();
});
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const TERMINATION = '2026-11-20';
type Scope = 'repair' | 'handover' | 'rent_collection' | 'deposit_management';
const ALL_SCOPES: Scope[] = ['repair', 'handover', 'rent_collection', 'deposit_management'];
const NO_RENT: Scope[] = ['repair', 'handover', 'deposit_management'];

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const as = (role: OrgRole) => actAsAccount(practice, 'practice', role);
const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, fn);
const stateOf = async (caseId: string) => (await inOrg((tx) => tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]))).rows[0].state;
const books = async (caseId: string) => {
  const facts = await inOrg((tx) => ledgerFacts(tx, caseId));
  return { balances: facts.balances, activeAllocations: facts.activeAllocations, periods: facts.periods };
};
const audits = async (caseId: string) =>
  (await inOrg((tx) => tx.query<{ payload: unknown }>(`SELECT payload FROM audit.events WHERE action = 'case_ledger.cancel_periods' AND object_id = $1 ORDER BY seq`, [caseId]))).rows.map((r) => r.payload);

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
const HEAD = '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。屋主使用代辦帳號，不能登入，由業者的管理員代屋主取消';

const setState = (caseId: string, state: string) =>
  pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [practice.orgId]);
    await db.query(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });

/** 代辦申請走到委託生效，業者建代管的租賃案件，預繳三期後提前終止，停在指定的狀態。 */
async function proxyManagedLease(options: { scopes: Scope[]; state: 'active' | 'move_out' | 'settling' }): Promise<{ caseId: string; mandateCaseId: string; ownerPartyId: string }> {
  const p = await createProxy(practice);
  expect((await confirmRequest(p.code)).status).toBe(200);
  const side = await proxyToAccepted(pk, practice, p);
  const { rows } = await inOrg((tx) => tx.query<{ id: string; rental_unit_id: string }>('SELECT id, rental_unit_id FROM org.properties WHERE archived_at IS NULL'));
  const granted = { propertyId: rows[0].id, unitId: rows[0].rental_unit_id, ownerPropertyId: rows[0].id, requestId: p.id };
  const mandate = await activateMandate(pk.kit, { practiceOrgId: practice.orgId, granted, mandatorPartyId: side.partyId, scopes: options.scopes });
  as('admin');
  const created = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  if (created.status !== 201) throw new Error(`建代管租賃案件失敗：${created.status} ${await created.text()}`);
  const caseId = ((await json(created)).data as { case_id: string }).case_id;
  // 案件的出租人就是代辦帳號
  const members = await inOrg((tx) => tx.query<{ party_id: string; email: string }>(`SELECT m.party_id, p.email FROM org.case_members m JOIN control.parties p ON p.id = m.party_id WHERE m.case_id = $1 AND m.relation = 'lessor'`, [caseId]));
  expect(members.rows).toEqual([{ party_id: side.partyId, email: proxyAccountEmail(side.partyId) }]);
  await setState(caseId, 'active');
  await inOrg(async (tx) => {
    await openSignedCaseLedger(tx, caseId, LEDGER_TEST_TERMS);
    const account = await registerPaymentAccount(tx, { name: '收款帳戶', holderKind: 'lessor', holderName: '某人', method: 'bank', bankCode: '812', accountLast4: '0123' }, practice.partyId);
    if (!account.ok) throw new Error('登錄收款帳戶失敗');
    const received = await confirmReceipt(tx, {
      source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 90000, valueDate: '2026-11-08',
      paymentAccountId: account.id, recordedByPartyId: practice.partyId, onBehalf: false,
    });
    if (!received.ok) throw new Error(`入帳失敗：${received.failure.code}`);
    await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate: TERMINATION });
  });
  await setState(caseId, options.state);
  return { caseId, mandateCaseId: mandate.caseId, ownerPartyId: side.partyId };
}

const endMandate = async (mandateCaseId: string) => {
  as('admin');
  expect((await postTerminate(jsonReq('POST', { reason: '雙方合意終止' }), ids(mandateCaseId))).status).toBe(200);
};
const settle = (caseId: string) => postSettlement(jsonReq('POST', { settledOn: '2026-01-15', note: '已在系統外結清' }), ids(caseId));
const cancel = (caseId: string, forOwner = false) => postCancelPeriods(jsonReq('POST', { terminationDate: TERMINATION, forOwner }), ids(caseId));
/** 管理員看過寫明「代屋主取消」的確認視窗之後送出。 */
const cancelForOwner = (caseId: string) => cancel(caseId, true);
const release = (caseId: string) => postRelease(jsonReq('POST'), ids(caseId));
const cancelStatus = async (caseId: string) => (await json(await getCancelPeriods(jsonReq('GET'), ids(caseId)))).data;
/** 業者案件頁的「結束此案件」。沒有這一區時是 undefined。 */
const releaseEntry = async (caseId: string) => {
  const loaded = await loadCaseDetailNext(caseId);
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return loaded.detail.release;
};

describe('屋主使用代辦帳號：由業者的管理員代屋主取消', () => {
  it('結算中、委託有效但範圍不含收租：業務人員與管理員結算都被擋下，訊息寫實際能按的人；管理員取消後結算成立，稽核寫明代屋主', async () => {
    const { caseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });

    as('staff');
    const byStaff = await settle(caseId);
    expect(byStaff.status).toBe(409);
    expect(await json(byStaff)).toEqual({
      ...PENDING,
      error: `${HEAD}：請管理員在這個案件的「取消終止日之後的應收期別」按「取消應收期別」。取消之後，再記錄結算`,
      cancelBy: ['host_admin_for_owner'],
      callerCanCancel: false,
    });
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: false, forOwner: false, cancelBy: ['host_admin_for_owner'] });
    expect((await json(await getSettlement(jsonReq('GET'), ids(caseId)))).meta).toMatchObject({ canClose: true, canCancelPeriods: false, cancelForOwner: false });
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);

    as('admin');
    const byAdmin = await settle(caseId);
    expect(await json(byAdmin)).toEqual({
      ...PENDING,
      error: `${HEAD}。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算`,
      cancelBy: ['host_admin_for_owner'],
      callerCanCancel: true,
    });
    expect(await stateOf(caseId)).toBe('settling');
    expect(await audits(caseId)).toEqual([]);
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: true, forOwner: true, cancelBy: ['host_admin_for_owner'], pending: { periodKeys: ['2026-12', '2027-01'], allocated: 60000 } });
    expect((await json(await getSettlement(jsonReq('GET'), ids(caseId)))).meta).toMatchObject({ canClose: true, canCancelPeriods: true, cancelForOwner: true, terminationDate: TERMINATION });

    const done = await cancelForOwner(caseId);
    expect({ status: done.status, body: await json(done) }).toEqual({ status: 200, body: { data: { cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 } } });
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2, on_behalf_of: 'proxy_owner' }]);
    // 重送：什麼都不寫
    expect((await json(await cancelForOwner(caseId))).data).toEqual({ cancelledPeriods: [], releasedToPrepaid: 0 });
    expect(await audits(caseId)).toHaveLength(1);

    as('staff');
    expect((await settle(caseId)).status).toBe(201);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  }, 60_000);

  it('結算中、委託已終止：管理員取消後，業者結算成立', async () => {
    const { caseId, mandateCaseId } = await proxyManagedLease({ scopes: ALL_SCOPES, state: 'settling' });
    await endMandate(mandateCaseId);
    as('admin');
    expect(await json(await settle(caseId))).toMatchObject({ ...PENDING, cancelBy: ['host_admin_for_owner'], callerCanCancel: true });
    expect((await cancelForOwner(caseId)).status).toBe(200);
    expect((await settle(caseId)).status).toBe(201);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2, on_behalf_of: 'proxy_owner' }]);
  }, 60_000);

  it('退租中、委託已終止：管理員「結束此案件」被擋下，取消後結束成立；業務人員不能取消', async () => {
    const { caseId, mandateCaseId } = await proxyManagedLease({ scopes: ALL_SCOPES, state: 'move_out' });
    await endMandate(mandateCaseId);
    // 業者的案件頁有「結束此案件」：委託終止後業者不能再做點交，這是退租中唯一的出口
    as('staff');
    expect(await releaseEntry(caseId)).toEqual({ canRelease: false, ownerCannotSignIn: true });
    as('admin');
    expect(await releaseEntry(caseId)).toEqual({ canRelease: true, ownerCannotSignIn: true });
    const blocked = await release(caseId);
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({
      ...PENDING,
      error: `${HEAD}。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再結束此案件`,
      cancelBy: ['host_admin_for_owner'],
      callerCanCancel: true,
    });
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: true, forOwner: true });
    as('staff');
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: false, forOwner: false });
    as('admin');
    expect((await cancelForOwner(caseId)).status).toBe(200);
    expect((await release(caseId)).status).toBe(200);
    expect(await stateOf(caseId)).toBe('closed');
    expect(await releaseEntry(caseId)).toBeUndefined();
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2, on_behalf_of: 'proxy_owner' }]);
  }, 60_000);

  it('委託有效、範圍含收租：照舊以業者自己的授權取消，稽核不寫代屋主', async () => {
    const { caseId } = await proxyManagedLease({ scopes: ALL_SCOPES, state: 'settling' });
    as('staff');
    expect(await json(await settle(caseId))).toMatchObject({ ...PENDING, cancelBy: ['host_org'], callerCanCancel: true });
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: true, forOwner: false });
    expect((await cancel(caseId)).status).toBe(200);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2 }]);
  }, 60_000);

  it('沒有被擋下的情況不開放：退租中而委託仍然有效、生效中而委託已終止', async () => {
    const { caseId, mandateCaseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'move_out' });
    as('admin');
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: false, cancelBy: [] });
    expect(await releaseEntry(caseId)).toBeUndefined();
    await setState(caseId, 'active');
    await endMandate(mandateCaseId);
    expect((await cancel(caseId)).status).not.toBe(200);
    expect(await audits(caseId)).toEqual([]);
  }, 60_000);
});

describe('確認視窗開著的時候，授權方式變了：要重新確認，不沿用原本的確認', () => {
  /** 畫面的 API 呼叫接到真的 route：確認視窗看到什麼、送出什麼，都是畫面實際用的那一份。 */
  beforeEach(() => {
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const handler = init.method === 'POST' ? postCancelPeriods : getCancelPeriods;
      return handler(new NextRequest(`http://localhost${url}`, { method: init.method, headers: init.headers, body: init.body as string | undefined }), ids(url.split('/')[3]));
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const openWindow = async (caseId: string) => {
    const status = await getCancelPeriodsStatus(caseId);
    if (!status?.canCancel || !status.terminationDate) throw new Error('畫面沒有取消的按鈕');
    return { forOwner: status.forOwner === true, confirm: () => cancelPeriods(caseId, status.terminationDate as string, status.forOwner === true) };
  };

  it('以業者自己的授權開啟，送出前委託終止：拒絕並請人重新確認，帳與稽核不動；重新載入後以代屋主身分確認才取消', async () => {
    const { caseId, mandateCaseId } = await proxyManagedLease({ scopes: ALL_SCOPES, state: 'settling' });
    as('admin');
    const before = await books(caseId);
    const stale = await openWindow(caseId);
    expect(stale.forOwner).toBe(false);
    await endMandate(mandateCaseId);

    // 重送同一個視窗也一樣
    for (let i = 0; i < 2; i += 1) {
      const refused = await stale.confirm();
      expect(refused).toMatchObject({ ok: false, status: 409, code: 'cancel_authority_changed' });
      expect(refused.ok ? '' : refused.message).toContain('現在是由你代屋主取消');
      expect(refused.ok ? '' : refused.message).toContain('重新整理');
    }
    expect(await books(caseId)).toEqual(before);
    expect(await audits(caseId)).toEqual([]);

    const fresh = await openWindow(caseId);
    expect(fresh.forOwner).toBe(true);
    expect(await fresh.confirm()).toEqual({ ok: true, cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 });
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2, on_behalf_of: 'proxy_owner' }]);
  }, 60_000);

  it('反過來：確認的是代屋主，送出時是業者自己的授權，一樣要重新確認；沒有帶這個值時當成沒有看過代屋主的說明', async () => {
    const own = await proxyManagedLease({ scopes: ALL_SCOPES, state: 'settling' });
    as('admin');
    const before = await books(own.caseId);
    const refused = await cancelForOwner(own.caseId);
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'cancel_authority_changed' });
    await endMandate(own.mandateCaseId);
    const missing = await postCancelPeriods(jsonReq('POST', { terminationDate: TERMINATION }), ids(own.caseId));
    expect({ status: missing.status, code: (await json(missing)).code }).toEqual({ status: 409, code: 'cancel_authority_changed' });
    expect(await books(own.caseId)).toEqual(before);
    expect(await audits(own.caseId)).toEqual([]);
  }, 60_000);
});

describe('屋主能登入時照舊由屋主取消，業者不得超出委託範圍', () => {
  /** 加一位出租人。ended 是 true 時案件關係昨天已經結束。 */
  const addLessor = (caseId: string, partyId: string, ended = false) =>
    inOrg((tx) =>
      tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
         VALUES ($1, current_setting('app.org_id', true), $2, $3, 'lessor', tstzrange(now() - interval '2 days', CASE WHEN $4 THEN now() - interval '1 day' END, '[)'))`,
        [newUlid(), caseId, partyId, ended],
      ),
    );
  const partyOf = async (email: string) => (await pk.registry<{ id: string }>(`SELECT id FROM control.parties WHERE email = $1`, [email]))[0].id;
  const NOT_READY = '這些期別由屋主取消，但目前沒有一位屋主有可以登入操作的帳號';

  it('出租人除了代辦帳號，還有一位真的能登入操作的屋主（走登入與建立組織建出來的帳號）：由那位屋主取消，管理員不能', async () => {
    const { caseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });
    const real = await ownerAccount(pk, 'real-owner@example.com', '共有人');
    await addLessor(caseId, real.partyId);
    as('admin');
    const blocked = await json(await settle(caseId));
    expect(blocked).toMatchObject({ cancelBy: ['lessor'], callerCanCancel: false });
    expect(blocked).not.toHaveProperty('lessorNotReady');
    expect(blocked.error).toContain('請屋主登入後開啟這個案件');
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    actAsAccount(real, 'owner');
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: true, forOwner: false, cancelBy: ['lessor'] });
    expect((await cancel(caseId)).status).toBe(200);
    expect(await audits(caseId)).toEqual([{ cancelled_count: 2 }]);
  }, 60_000);

  // 「能登入」看的是本人真的有帳號、有效的案件關係，而且從正常入口走得到按鈕，不是有一筆非代辦的當事人紀錄。
  // 這兩種都還不能：訊息照實寫，但不因此讓管理員代為取消（出租人的 Email 是業者能填的，「沒有帳號」不能當成代為取消的依據）。
  it.each([
    ['只有當事人紀錄，沒有帳號', async (email: string) => (await pk.registry(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '共有人')`, [newUlid(), email]), null)],
    ['有帳號，但還沒建立組織（登入過，屋主頁進不去）', async (email: string) => (await loginNow(pk, email)).token],
  ])('另一位出租人不是代辦帳號，但%s：仍由屋主取消，訊息寫明屋主還沒有能登入操作的帳號；管理員不能代為取消', async (_name, prepare) => {
    const { caseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });
    const before = await books(caseId);
    const loggedIn = await prepare('co-owner@example.com');
    await addLessor(caseId, await partyOf('co-owner@example.com'));
    as('admin');
    const blocked = await json(await settle(caseId));
    expect(blocked).toMatchObject({ ...PENDING, cancelBy: ['lessor'], callerCanCancel: false, lessorNotReady: true });
    expect(blocked.error).toContain(NOT_READY);
    expect(blocked.error).toContain('建立屋主組織');
    expect(await cancelStatus(caseId)).toMatchObject({ canCancel: false, forOwner: false, cancelBy: ['lessor'] });
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
    expect(await books(caseId)).toEqual(before);
    expect(await audits(caseId)).toEqual([]);

    // 屋主登入、建立屋主組織之後：就是能登入操作的屋主，照常取消
    const token = loggedIn ?? (await loginNow(pk, 'co-owner@example.com')).token;
    expect((await createOwnerOrg(token, { name: '共有人' }, { now: new Date() })).status).toBe('ok');
    const rc = await resolveRequestContext(token, new Date(), 'test');
    if (rc.kind !== 'org') throw new Error('建完組織後應該是組織身分');
    const owner = { orgId: rc.orgId, partyId: rc.partyId, userId: rc.userId };
    as('admin');
    expect(await json(await settle(caseId))).not.toHaveProperty('lessorNotReady');
    actAsAccount(owner, 'owner');
    expect((await cancel(caseId)).status).toBe(200);
    expect(await books(caseId)).toEqual(AFTER_CANCEL);
  }, 60_000);

  it('能登入操作的那一位，出租人關係已經結束：不算數；剩下的出租人都是代辦帳號，由管理員代屋主取消', async () => {
    const { caseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });
    const former = await ownerAccount(pk, 'former-owner@example.com', '前共有人');
    await addLessor(caseId, former.partyId, true);
    as('admin');
    expect(await json(await settle(caseId))).toMatchObject({ cancelBy: ['host_admin_for_owner'], callerCanCancel: true });
    actAsAccount(former, 'owner');
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
  }, 60_000);

  it('判斷只對自己組織的案件作答：別的組織、不存在的案件一律回 not_ready，不會回「全部是代辦帳號」', async () => {
    const { caseId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });
    const signIn = ({ orgId, partyId }: { orgId: string; partyId: string }, id: string) => withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<{ s: string }>('SELECT registry.case_lessor_sign_in($1) AS s', [id])).rows[0].s);
    expect(await signIn(practice, caseId)).toBe('proxy_only');
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    expect(await signIn(other, caseId)).toBe('not_ready');
    expect(await signIn(practice, newUlid())).toBe('not_ready');
  }, 60_000);

  it('Email 用了保留網域、但不是代辦申請建立的帳號：不算代辦帳號，管理員不能代為取消', async () => {
    const { caseId, ownerPartyId } = await proxyManagedLease({ scopes: NO_RENT, state: 'settling' });
    const fake = newUlid();
    await pk.registry(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '自己填的')`, [fake, proxyAccountEmail(fake)]);
    await pk.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practice.orgId]);
      await db.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE case_id = $1 AND party_id = $2 AND relation = 'lessor'`, [caseId, ownerPartyId]);
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessor', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), practice.orgId, caseId, fake]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    as('admin');
    expect(await json(await settle(caseId))).toMatchObject({ cancelBy: ['lessor'], callerCanCancel: false });
    expect(await snap(await cancel(caseId))).toEqual(NOT_FOUND);
  }, 60_000);
});
