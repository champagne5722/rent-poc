import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { withTx } from '@/lib/pg/database';
import { recordMoveOutStarted } from '@/lib/pg/ledger-test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { openSignedCaseLedger } from '@/lib/pg/signed-contract-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postCancelPeriods } from './[id]/ledger/cancel-periods/route';
import { POST as postSettlement } from './[id]/settlement/route';

// R14（ADR-0050 決議 5）：提前終止時，終止日之後的應收期別改為已取消，終止日所在的期別不自動調整。
// 接縫是 route 的回應與 GET /api/cases/[id]/ledger 的期別。連線是 PGlite 的 app_rw，RLS 與 authorize() 都生效。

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
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
// 三期：2026-11、2026-12、2027-01
const TERMS = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };

/** 案件記下的終止日（發起退租時填的）。取消應收期別必須用同一天（#1784）。傳 null 是沒有記下終止日。 */
const RECORDED = '2026-12-10';

async function insertCase(orgId: string, over: { state?: string; businessType?: string; caseKind?: string; terminationDate?: string | null } = {}): Promise<string> {
  const caseId = newUlid();
  await withTx({ kind: 'org', orgId }, async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, $3, $4, $5, '板橋區某某路 3 樓')`,
      [caseId, orgId, over.caseKind ?? 'lease', over.state ?? 'settling', over.businessType ?? 'self_managed'],
    );
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await openSignedCaseLedger(tx, caseId, TERMS);
    const terminationDate = over.terminationDate === undefined ? RECORDED : over.terminationDate;
    if (terminationDate !== null) await recordMoveOutStarted(tx, caseId, { endReason: 'early_termination', terminationDate });
  });
  return caseId;
}

const asOrg = (orgId: string, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

const periodStates = async (caseId: string) =>
  (await json(await getLedger(getReq(), ctx(caseId)))).data.periods.map((p: { periodKey: string; state: string }) => [p.periodKey, p.state]);

describe('POST /api/cases/[id]/ledger/cancel-periods（R14）', () => {
  it('終止日之後才開始的期別改為已取消，終止日所在的期別不動；回應列出被取消的期別', async () => {
    const caseId = await insertCase(kit.orgA);
    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 0 } });
    expect(await periodStates(caseId)).toEqual([
      ['2026-11', 'active'],
      ['2026-12', 'active'],
      ['2027-01', 'cancelled'],
    ]);
  });

  it('終止日所在的期別金額不自動調整', async () => {
    const caseId = await insertCase(kit.orgA);
    await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    const periods = (await json(await getLedger(getReq(), ctx(caseId)))).data.periods as Array<{ periodKey: string; amount: number }>;
    expect(periods.find((p) => p.periodKey === '2026-12')?.amount).toBe(30000);
  });

  it('重送同一個終止日：200，沒有再取消任何期別', async () => {
    const caseId = await insertCase(kit.orgA);
    await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    const again = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    expect(again.status).toBe(200);
    expect((await json(again)).data.cancelledPeriods).toEqual([]);
  });

  it('寫稽核事件，payload 只放數量，不放日期以外的內容', async () => {
    const caseId = await insertCase(kit.orgA);
    await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    const rows = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'case_ledger.cancel_periods'`)).rows,
    );
    expect(rows.map((r) => r.payload)).toEqual([{ cancelled_count: 1 }]);
  });

  it.each([
    ['沒有帶終止日', {}],
    ['格式不是 YYYY-MM-DD', { terminationDate: '2026/12/10' }],
    ['不存在的日期', { terminationDate: '2026-02-30' }],
    ['不是字串', { terminationDate: 20261210 }],
  ])('終止日有誤（%s）：400，什麼都不改', async (_label, payload) => {
    const caseId = await insertCase(kit.orgA);
    const res = await postCancelPeriods(jsonReq(payload), ctx(caseId));
    expect(res.status).toBe(400);
    expect((await periodStates(caseId)).every(([, state]: string[]) => state === 'active')).toBe(true);
  });

  it('沒有本文：400', async () => {
    const caseId = await insertCase(kit.orgA);
    expect((await postCancelPeriods(jsonReq(), ctx(caseId))).status).toBe(400);
  });

  describe('終止日必須在租期內（#1038）', () => {
    it.each([
      ['早於租期開始', '2026-10-31'],
      ['晚於租期結束', '2027-02-01'],
    ])('沒有案件租期時以應收期別的起訖為準：%s回 400 out_of_term，期別不動', async (_label, terminationDate) => {
      const caseId = await insertCase(kit.orgA);
      const res = await postCancelPeriods(jsonReq({ terminationDate }), ctx(caseId));
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('out_of_term');
      expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
    });

    it.each(['2026-11-01', '2027-01-31'])('租期的第一天與最後一天都可以（%s）', async (terminationDate) => {
      const caseId = await insertCase(kit.orgA, { terminationDate });
      expect((await postCancelPeriods(jsonReq({ terminationDate }), ctx(caseId))).status).toBe(200);
    });

    it('案件有租期時以案件租期為準', async () => {
      const caseId = await insertCase(kit.orgA);
      await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
        tx.query(`UPDATE org.cases SET term_start = '2026-11-15', term_end = '2027-01-14' WHERE id = $1`, [caseId]),
      );
      expect((await postCancelPeriods(jsonReq({ terminationDate: '2026-11-10' }), ctx(caseId))).status).toBe(400);
      expect((await postCancelPeriods(jsonReq({ terminationDate: '2027-01-20' }), ctx(caseId))).status).toBe(400);
      expect((await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId))).status).toBe(200);
    });
  });

  describe('終止日必須和案件記下的終止日相同（#1784）', () => {
    it('不同：409 termination_date_mismatch，帶記下的終止日，期別不動', async () => {
      const caseId = await insertCase(kit.orgA);
      const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-11-20' }), ctx(caseId));
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: '終止日必須和案件記下的終止日相同（2026-12-10）', code: 'termination_date_mismatch', terminationDate: RECORDED });
      expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
    });

    it('案件沒有記下終止日：409 no_termination_date，期別不動', async () => {
      const caseId = await insertCase(kit.orgA, { terminationDate: null });
      const res = await postCancelPeriods(jsonReq({ terminationDate: RECORDED }), ctx(caseId));
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('no_termination_date');
      expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
    });

    it('結束原因是到期：409 no_termination_date', async () => {
      const caseId = await insertCase(kit.orgA, { terminationDate: null });
      await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => recordMoveOutStarted(tx, caseId, { endReason: 'expiry' }));
      expect((await json(await postCancelPeriods(jsonReq({ terminationDate: RECORDED }), ctx(caseId)))).code).toBe('no_termination_date');
    });
  });

  it('預繳三期後提前終止（#1784）：沒有先取消時結算被擋下；取消後租金轉成預收租金，回應與帳務頁都看得到金額，結算成立', async () => {
    const caseId = await insertCase(kit.orgA, { state: 'active', terminationDate: '2026-11-20' });
    await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
      const account = { id: newUlid() };
      await tx.query(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
         VALUES ($1, $2, '王先生的帳戶', 'other', '持有人', 'general', '812', '0123')`,
        [account.id, kit.orgA],
      );
      const received = await confirmReceipt(tx, {
        source: 'manual', externalId: newUlid(), caseId, purpose: 'rent', amount: 90000, valueDate: '2026-11-08',
        paymentAccountId: account.id, recordedByPartyId: TEST_PARTY_ID, onBehalf: false,
      });
      expect(received.ok).toBe(true);
      await tx.query(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [caseId]);
    });
    expect((await json(await getLedger(getReq(), ctx(caseId)))).data.prepaidBalance).toBe(0);

    // 沒有先取消就記錄系統外結算：擋下，說明要先取消哪幾期；案件仍在結算中
    const settle = () => postSettlement(jsonReq({ settledOn: '2026-01-15', note: '已在系統外結清' }), ctx(caseId));
    const blocked = await settle();
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({
      error: '終止日（2026-11-20）之後還有 2 期應收期別沒有取消（2026-12、2027-01），上面已經收了 60,000 元租金。你可以取消：請先在這個案件的「取消終止日之後的應收期別」按「取消應收期別」，再記錄結算',
      code: 'periods_pending_cancellation',
      terminationDate: '2026-11-20',
      periodKeys: ['2026-12', '2027-01'],
      allocated: 60000,
      cancelBy: ['host_org'],
      callerCanCancel: true,
    });

    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-11-20' }), ctx(caseId));
    expect(await json(res)).toEqual({ data: { cancelledPeriods: ['2026-12', '2027-01'], releasedToPrepaid: 60000 } });
    const ledger = (await json(await getLedger(getReq(), ctx(caseId)))).data;
    expect(ledger.prepaidBalance).toBe(60000);
    expect(ledger.periods.map((p: { periodKey: string; status: string; allocated: number }) => [p.periodKey, p.status, p.allocated])).toEqual([
      ['2026-11', 'paid', 30000],
      ['2026-12', 'cancelled', 0],
      ['2027-01', 'cancelled', 0],
    ]);
    // 取消之後結算成立
    expect((await settle()).status).toBe(201);
  });

  it.each(['active', 'move_out', 'closed'])('案件在 %s：409 wrong_state，期別不動（取消不能復原，只在結算中做）', async (state) => {
    const caseId = await insertCase(kit.orgA, { state });
    const res = await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId));
    // closed 是終態，動作表擋下寫入，回應與案件不存在相同
    if (state === 'closed') expect(await snap(res)).toEqual(NOT_FOUND);
    else {
      expect(res.status).toBe(409);
      expect((await json(res)).code).toBe('wrong_state');
    }
    expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
  });

  describe('誰能做', () => {
    it('viewer、別的組織與不存在的案件：回應都與案件不存在逐位元相同，期別不動', async () => {
      const caseId = await insertCase(kit.orgA);
      asOrg(kit.orgA, 'viewer');
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId)))).toEqual(NOT_FOUND);
      asOrg(kit.orgB);
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId)))).toEqual(NOT_FOUND);
      actAs(kit.orgA);
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(newUlid())))).toEqual(NOT_FOUND);
      expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
    });

    it('staff 可以做', async () => {
      const caseId = await insertCase(kit.orgA);
      asOrg(kit.orgA, 'staff');
      expect((await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId))).status).toBe(200);
    });

    it('代管案件沒有生效中的委託：拒絕，回應與案件不存在相同', async () => {
      const caseId = await insertCase(kit.orgA, { businessType: 'managed' });
      expect(await snap(await postCancelPeriods(jsonReq({ terminationDate: '2026-12-10' }), ctx(caseId)))).toEqual(NOT_FOUND);
      expect((await periodStates(caseId)).every(([, s]: string[]) => s === 'active')).toBe(true);
    });
  });
});
