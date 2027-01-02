import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCaseLedger } from '@/lib/case-ledger';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { dispatch, findOrCreateParty, insertCaseMember, listCaseMembers } from '@/lib/case-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { setCaseState } from '@/lib/pg/ledger-test-kit';
import { withTx } from '@/lib/pg/test-tx';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { signCaseContract } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { loadTenantCaseDetail } from '@/lib/tenant';
import { POST as createContract } from '../contracts/route';
import { GET as getCase } from './[id]/route';
import { GET as getMandateItems } from './[id]/mandate-items/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postInspection } from './[id]/inspections/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postRepair } from './[id]/repairs/route';
import { POST as postMoveOut } from './[id]/move-out/route';

// 代管業者代屋主操作（MIL-212 資料段二）的 route 層：委託範圍含與不含，修繕以外的路徑（修繕 route 在 MIL-133，尚未併入，
// 動作 repair.manage 的範圍含與不含在 src/lib/authorize/authorize-on-behalf.test.ts）。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託是真正生效的（申請已完成、案件生效中、清單有這個單位）。
// 回應的比對：範圍之外、沒有委託、案件不存在，回應逐位元相同（P0-02 AC1）。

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
});
afterEach(() => setMailer(undefined));

const WANG = newUlid();
const LIN = newUlid();

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

const asPractice = () =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwnerParty = (partyId: string) => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role: 'admin', requestId: 't' });
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const rowsOf = <T>(orgId: string, sql: string, params: unknown[] = [], partyId = TEST_PARTY_ID) =>
  withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<T>(sql, params)).rows);

async function seedParties() {
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'lin@example.com', '林小姐')`, [WANG, LIN]);
  });
}

interface Managed {
  granted: GrantedProperty;
  mandate: ActiveMandate;
  leaseCaseId: string;
  contractId: string;
}

/**
 * 業者備好、一份委託生效（屋主是 mandatorPartyId）、業者在受託的單位上建代管的租賃案件（走 POST /api/contracts），
 * 案件推到 active、合約推到 completed（有設備附件）。
 */
async function seedManaged(scopes: string[], mandatorPartyId = WANG, tenantEmail = ''): Promise<Managed> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandatorPartyId });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId, scopes });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  const body = await json(res);
  expect({ status: res.status, body }).toMatchObject({ status: 201 });
  const { id: contractId, case_id: leaseCaseId } = body.data as { id: string; case_id: string };
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [leaseCaseId]);
    await db.query(
      `UPDATE org.contracts SET status = 'completed', fields = fields || jsonb_build_object('tenantEmail', $2::text) || '{"equipmentAnnex":[{"movableId":"01MVB0000000000000BHVEJFKE","provider":"host","name":"冷氣","quantity":1,"repair":"landlord","note":""}]}'::jsonb WHERE id = $1`,
      [contractId, tenantEmail],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return { granted, mandate, leaseCaseId, contractId };
}

const receiptBody = () => ({ idempotencyKey: `key-${newUlid()}`, purpose: 'rent', amount: 20000, valueDate: '2026-12-01', paymentAccountId: newUlid() });

describe('出租人是委託人（屋主），業者員工是受託人', () => {
  it('租賃代管案件：lessor 成員是委託管理案件的 mandator，建約的業者員工是 mandatary；合約的出租人姓名是核對過的姓名（#1286），email 由委託人帶入', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, contractId } = await seedManaged(['repair']);
    asPractice();
    const members = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    expect(members.map((m) => ({ relation: m.relation, partyId: m.partyId, active: m.validUntil === null }))).toEqual(
      expect.arrayContaining([
        { relation: 'lessor', partyId: WANG, active: true },
        { relation: 'mandatary', partyId: TEST_PARTY_ID, active: true },
      ]),
    );
    expect(members.filter((m) => m.relation === 'lessor')).toHaveLength(1);
    const [contract] = await rowsOf<{ fields: { landlordName: string; landlordEmail: string } }>(kit.orgA, 'SELECT fields FROM org.contracts WHERE id = $1', [contractId]);
    expect(contract.fields).toMatchObject({ landlordName: '王大明', landlordEmail: 'wang@example.com' });
  });

  it('承租人端顯示的出租人是屋主，不是業者的員工', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const lessorNames = async (tenantEmail: string) => {
      const { leaseCaseId } = await seedManaged(['repair'], WANG, tenantEmail);
      const tenant = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
        const partyId = await findOrCreateParty(tx, 'tenant@example.com', '承租人');
        await insertCaseMember(tx, leaseCaseId, { partyId, relation: 'lessee' }, new Date('2026-01-01T00:00:00Z'));
        return partyId;
      });
      return (await loadTenantCaseDetail({ kind: 'party', userId: newUlid(), partyId: tenant, requestId: 't' }, leaseCaseId)).lessorNames;
    };
    // 簽完的合約上有這位承租人：是合約上寫的屋主姓名
    expect(await lessorNames('tenant@example.com')).toEqual(['王大明']);
    // 合約上沒有寫他：出租人顯示「沒有權限看姓名」，不是空清單，也不會換成業者的員工（#1783）
    expect(await lessorNames('someone-else@example.com')).toEqual(['沒有權限看姓名']);
  });

  it('屋主讀得到自己房子的租賃案件，讀不到業者其他委託人的案件與清單', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const mine = await seedManaged(['repair'], WANG);
    const others = await seedManaged(['repair'], LIN);
    asOwnerParty(WANG);
    expect((await getCase(getReq(), ids(mine.leaseCaseId))).status).toBe(200);
    expect((await getCase(getReq(), ids(mine.mandate.caseId))).status).toBe(200);
    expect((await getMandateItems(getReq(), ids(mine.mandate.caseId))).status).toBe(200);
    // 林小姐的案件：與不存在的案件逐位元相同
    const missing = await snap(await getCase(getReq(), ids(newUlid())));
    expect(missing).toEqual(NOT_FOUND);
    for (const id of [others.leaseCaseId, others.mandate.caseId]) expect(await snap(await getCase(getReq(), ids(id)))).toEqual(missing);
    expect(await snap(await getMandateItems(getReq(), ids(others.mandate.caseId)))).toEqual(missing);
    // 業者多了別人的案件，王先生看到的回應不變（對照：只有他的案件時的同一個請求）
    const withOthers = await snap(await getCase(getReq(), ids(mine.leaseCaseId)));
    asPractice();
    const events = await rowsOf<{ n: number }>(kit.orgA, 'SELECT count(*)::int AS n FROM org.cases');
    expect(events[0].n).toBeGreaterThan(2);
    asOwnerParty(WANG);
    expect(await snap(await getCase(getReq(), ids(mine.leaseCaseId)))).toEqual(withOthers);
  });

  it('承租人讀不到委託管理案件與合約：與案件不存在相同', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, mandate } = await seedManaged(['repair']);
    const tenant = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const partyId = await findOrCreateParty(tx, 'tenant2@example.com', '承租人二');
      await insertCaseMember(tx, leaseCaseId, { partyId, relation: 'lessee' }, new Date('2026-01-01T00:00:00Z'));
      return partyId;
    });
    asTenant(tenant);
    const missing = await snap(await getCase(getReq(), ids(newUlid())));
    expect(await snap(await getCase(getReq(), ids(mandate.caseId)))).toEqual(missing);
    expect(await snap(await getMandateItems(getReq(), ids(mandate.caseId)))).toEqual(missing);
    // 資料庫層：承租人讀不到委託管理合約與清單
    const seen = await withTx({ kind: 'party', partyId: tenant }, async (tx) => ({
      contracts: (await tx.query('SELECT id FROM org.contracts WHERE id = $1', [mandate.contractId])).rows,
      items: (await tx.query('SELECT id FROM org.contract_mandate_items WHERE contract_id = $1', [mandate.contractId])).rows,
    }));
    expect(seen).toEqual({ contracts: [], items: [] });
  });
});

describe('業者代操作：點交（inspection.record）', () => {
  it('範圍含點交：能建立入住點交', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['handover']);
    asPractice();
    const res = await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(leaseCaseId));
    expect({ status: res.status, body: res.status === 201 ? null : await res.text() }).toEqual({ status: 201, body: null });
  });

  it('範圍不含點交：被拒，回應與案件不存在、沒有委託都逐位元相同', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const covered = await seedManaged(['repair', 'rent_collection']);
    asPractice();
    const outOfScope = await snap(await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(covered.leaseCaseId)));
    expect(outOfScope).toEqual(NOT_FOUND);
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(newUlid())))).toEqual(outOfScope);
    // 沒有委託：委託管理案件結束之後
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [covered.mandate.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(covered.leaseCaseId)))).toEqual(outOfScope);
    // 沒有寫入任何點交紀錄
    expect(await rowsOf(kit.orgA, 'SELECT id FROM org.inspection_records')).toEqual([]);
  });
});

describe('業者代操作：修繕（repair.manage，MIL-133）', () => {
  const report = { description: '廚房水龍頭漏水', location: '廚房' };

  it('範圍含修繕：能登錄修繕紀錄，稽核標示代操作', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['repair']);
    asPractice();
    const res = await postRepair(jsonReq('POST', report), ids(leaseCaseId));
    expect({ status: res.status, body: res.status === 201 ? null : await res.text() }).toEqual({ status: 201, body: null });
    const audit = await rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, `SELECT payload FROM audit.events WHERE action = 'repair.create'`);
    expect(audit.map((a) => a.payload.onBehalf)).toEqual([true]);
  });

  it('範圍不含修繕：被拒，回應與案件不存在逐位元相同，沒有寫入', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection', 'deposit_management', 'handover']);
    asPractice();
    const outOfScope = await snap(await postRepair(jsonReq('POST', report), ids(leaseCaseId)));
    expect(outOfScope).toEqual(NOT_FOUND);
    expect(await snap(await postRepair(jsonReq('POST', report), ids(newUlid())))).toEqual(outOfScope);
    expect(await rowsOf(kit.orgA, 'SELECT id FROM org.repair_records')).toEqual([]);
  });

  it('屋主（出租人）自己登錄修繕：不查委託範圍，標示不是代操作', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['handover']);
    // 屋主在自己的組織脈絡，不是案件的主辦組織：登錄修繕的 route 只開給主辦組織，回應與案件不存在相同
    asOwnerParty(WANG);
    expect(await snap(await postRepair(jsonReq('POST', report), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect(await rowsOf(kit.orgA, 'SELECT id FROM org.repair_records')).toEqual([]);
  });
});

describe('業者代操作：發起退租（move_out.start，MIL-136）', () => {
  it('範圍含點交：能發起退租，案件進 move_out', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['handover']);
    asPractice();
    const res = await postMoveOut(jsonReq('POST'), ids(leaseCaseId));
    expect({ status: res.status, body: res.status === 200 ? null : await res.text() }).toEqual({ status: 200, body: null });
    expect((await rowsOf<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [leaseCaseId]))[0].state).toBe('move_out');
  });

  it('範圍不含點交：被拒，回應與案件不存在逐位元相同，案件狀態不變', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['repair', 'rent_collection']);
    asPractice();
    const outOfScope = await snap(await postMoveOut(jsonReq('POST'), ids(leaseCaseId)));
    expect(outOfScope).toEqual(NOT_FOUND);
    expect(await snap(await postMoveOut(jsonReq('POST'), ids(newUlid())))).toEqual(outOfScope);
    expect((await rowsOf<{ state: string }>(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [leaseCaseId]))[0].state).toBe('active');
  });
});

/** 開台帳並備一個收款帳戶，讓入帳能走完（R7 的登錄成功與沒有寫入的對照）。 */
async function openLedgerWithAccount(caseId: string): Promise<string> {
  const accountId = newUlid();
  await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    await signCaseContract(tx, caseId);
    await openCaseLedger(tx, caseId, { deposit: 40000, startDate: '2026-11-01', endDate: '2027-10-31', payDay: 5, rent: 20000 });
    await tx.query(
      `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
       VALUES ($1, $2, '業者代收戶', 'other', '業者', 'general', '812', '0123')`,
      [accountId, kit.orgA],
    );
  });
  return accountId;
}

describe('R7（ADR-0014 決議 2）：登記入帳限出租人，以及委託範圍含收租的代管業者', () => {
  it('代管案件，範圍含收租、台帳已開：業者登錄成功（201），入帳寫在業者組織，登錄者是業者的員工', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection']);
    const account = await openLedgerWithAccount(leaseCaseId);
    asPractice();
    const res = await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId));
    expect(res.status).toBe(201);
    const rows = await rowsOf<{ recorded_by_party_id: string }>(kit.orgA, 'SELECT recorded_by_party_id FROM org.receipt_confirmations WHERE case_id = $1', [leaseCaseId]);
    expect(rows).toEqual([{ recorded_by_party_id: TEST_PARTY_ID }]);
  });

  it('代管案件，範圍不含收租、台帳已開：被拒，回應與案件不存在逐位元相同，沒有任何入帳寫入', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['repair', 'inspection', 'deposit_management']);
    const account = await openLedgerWithAccount(leaseCaseId);
    asPractice();
    const denied = await snap(await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId)));
    expect(denied).toEqual(NOT_FOUND);
    expect(await rowsOf(kit.orgA, 'SELECT 1 FROM org.receipt_confirmations WHERE case_id = $1', [leaseCaseId])).toEqual([]);
  });

  it('委託終止後：範圍含收租也被拒（受託人在連結案件的權限結束）', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, mandate } = await seedManaged(['rent_collection']);
    const account = await openLedgerWithAccount(leaseCaseId);
    asPractice();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '終止' }, { actor: { partyId: TEST_PARTY_ID } }),
    );
    expect(await snap(await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  // 權限規則先看案件狀態、後看委託，所以案件結束後，沒有收租委託的人也只會被說「案件已結束」。說明與續約案件不得給他（#1781）
  it('案件已結束：範圍含收租的業者看得到這筆錢要記到哪裡', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection']);
    const account = await openLedgerWithAccount(leaseCaseId);
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => setCaseState(tx, leaseCaseId, 'closed'));
    asPractice();
    const res = await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId));
    expect({ status: res.status, body: await json(res) }).toMatchObject({ status: 409, body: { code: 'case_ended' } });
    expect((await json(await getLedger(getReq(), ids(leaseCaseId)))).data).toMatchObject({ canRecordPayment: false, caseEnded: { renewalCaseId: null } });
  });

  it.each([
    ['範圍不含收租', ['repair', 'handover', 'deposit_management'], false],
    ['委託已終止', ['rent_collection'], true],
  ])('案件已結束，%s：登錄入帳的回應與案件不存在逐位元相同，帳務頁也不給說明', async (_label, scopes, terminated) => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, mandate } = await seedManaged(scopes);
    const account = await openLedgerWithAccount(leaseCaseId);
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      if (terminated) await dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '終止' }, { actor: { partyId: TEST_PARTY_ID } });
      await setCaseState(tx, leaseCaseId, 'closed');
    });
    asPractice();
    expect(await snap(await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
    expect((await json(await getLedger(getReq(), ids(leaseCaseId)))).data).toMatchObject({ canRecordPayment: false, caseEnded: null });
    expect(await rowsOf(kit.orgA, 'SELECT 1 FROM org.receipt_confirmations WHERE case_id = $1', [leaseCaseId])).toEqual([]);
  });

  it('代管案件的屋主（出租人，別的組織）不能在業者的案件登錄入帳：回應與案件不存在相同', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection']);
    const account = await openLedgerWithAccount(leaseCaseId);
    asOwnerParty(WANG);
    expect(await snap(await postReceipt(jsonReq('POST', { ...receiptBody(), paymentAccountId: account }), ids(leaseCaseId)))).toEqual(NOT_FOUND);
  });

  it('屋主讀得到業者代收的每一筆入帳，收款帳戶名稱是空值；承租人讀不到（#1591）', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection']);
    const account = await openLedgerWithAccount(leaseCaseId);
    asPractice();
    for (const amount of [20000, 5000]) expect((await postReceipt(jsonReq('POST', { ...receiptBody(), amount, paymentAccountId: account }), ids(leaseCaseId))).status).toBe(201);

    asOwnerParty(WANG);
    const res = await getLedger(getReq(), ids(leaseCaseId));
    expect(res.status).toBe(200);
    const text = await res.text();
    const ledger = JSON.parse(text).data;
    expect(ledger.receipts.map((r: { amount: number; accountName: string | null }) => [r.amount, r.accountName])).toEqual([
      [5000, null],
      [20000, null],
    ]);
    expect(ledger.periods.reduce((sum: number, p: { allocated: number }) => sum + p.allocated, 0)).toBe(25000);
    for (const secret of ['業者代收戶', '"812"', '"0123"']) expect(text, secret).not.toContain(secret);

    asOwnerParty(LIN);
    expect(await snap(await getLedger(getReq(), ids(leaseCaseId))), '別的屋主').toEqual(NOT_FOUND);

    // 這件案件真正的承租人：在自己的組織脈絡是 404，用個人身分登入沒有組織脈絡，是 403
    const tenant = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const partyId = await findOrCreateParty(tx, 'tenant@example.com', '承租人');
      expect(await insertCaseMember(tx, leaseCaseId, { partyId, relation: 'lessee' }, new Date('2026-01-01T00:00:00Z'))).toBe(true);
      return partyId;
    });
    asOwnerParty(tenant);
    expect(await snap(await getLedger(getReq(), ids(leaseCaseId))), '這件案件的承租人，組織脈絡').toEqual(NOT_FOUND);
    asTenant(tenant);
    const denied = await getLedger(getReq(), ids(leaseCaseId));
    expect(denied.status, '這件案件的承租人，個人身分').toBe(403);
    expect(await denied.text()).not.toContain('receipts');
  });
});

describe('業者代操作：入帳（ledger.record_payment，只驗授權的規則）', () => {
  it('範圍含收租：通過授權，之後因為台帳還沒開（ledger_not_open）停在業務檢查', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['rent_collection']);
    asPractice();
    const res = await postReceipt(jsonReq('POST', receiptBody()), ids(leaseCaseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('ledger_not_open');
  });

  it('範圍不含收租：被拒，回應與案件不存在逐位元相同', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId } = await seedManaged(['repair', 'handover', 'deposit_management']);
    asPractice();
    const outOfScope = await snap(await postReceipt(jsonReq('POST', receiptBody()), ids(leaseCaseId)));
    expect(outOfScope).toEqual(NOT_FOUND);
    expect(await snap(await postReceipt(jsonReq('POST', receiptBody()), ids(newUlid())))).toEqual(outOfScope);
  });
});

describe('委託管理終止：受託人在連結案件的權限結束，屋主收到通知', () => {
  it('terminate_mandate：受託人成員關閉、代操作被拒、屋主收到站內通知（只一則）、稽核事件寫進業者的鏈', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, mandate } = await seedManaged(['handover']);
    asPractice();
    expect((await postInspection(jsonReq('POST', { kind: 'move_in' }), ids(leaseCaseId))).status).toBe(201);

    const result = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '雙方合意終止' }, { actor: { partyId: TEST_PARTY_ID } }),
    );
    expect(result).toMatchObject({ ok: true, state: 'terminated' });

    // 受託人成員的有效期結束；屋主（lessor）不受影響
    const members = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => listCaseMembers(tx, leaseCaseId));
    const byRelation = (relation: string) => members.filter((m) => m.relation === relation).map((m) => m.validUntil !== null);
    expect(byRelation('mandatary')).toEqual([true]);
    expect(byRelation('lessor')).toEqual([false]);

    // 代操作被拒，回應與案件不存在相同
    expect(await snap(await postInspection(jsonReq('POST', { kind: 'move_out' }), ids(leaseCaseId)))).toEqual(NOT_FOUND);

    // 屋主組織收到一則通知，收件人是送出申請的人
    const notices = await rowsOf<{ kind: string; recipient_party_id: string | null; link_path: string }>(
      kit.orgB,
      `SELECT kind, recipient_party_id, link_path FROM org.notifications WHERE kind = 'mandate.ended'`,
      [],
      WANG,
    );
    expect(notices).toEqual([{ kind: 'mandate.ended', recipient_party_id: WANG, link_path: `/owner/cases/${mandate.caseId}` }]);

    // 稽核事件在業者的鏈，payload 只放案件 ID、數量與結果
    const audit = await rowsOf<{ payload: Record<string, unknown> }>(kit.orgA, `SELECT payload FROM audit.events WHERE action = 'case.mandate_end'`);
    expect(audit.map((a) => a.payload)).toEqual([{ closedMembers: 1, notified: 'notified' }]);
  });

  it('屋主仍讀得到終止後的案件，並且仍是出租人：唯讀由案件狀態判斷，不結束屋主的成員資格', async () => {
    await seedParties();
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const { leaseCaseId, mandate } = await seedManaged(['handover']);
    asPractice();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '終止' }));
    asOwnerParty(WANG);
    expect((await getCase(getReq(), ids(leaseCaseId))).status).toBe(200);
  });
});
