import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openCaseLedger } from '@/lib/case-ledger';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postReceipt } from './[id]/receipts/route';

// #1721：登錄入帳的三種新拒絕（入帳日的範圍、押金上限、通過權限檢查後案件被結案）。
// 接縫是 route handler 的回應與 GET /api/cases/[id]/ledger。連線是 PGlite 的 app_rw，RLS 與 authorize() 都生效。
// 並行的行為在 src/lib/ledger/receipt-settlement-race.pg.test.ts（真實 PostgreSQL）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// PGlite 只有一個連線，模擬不了「權限檢查通過之後，別的請求把案件結案」。
// 這裡在交易內的權限檢查通過之後插一步，做出同樣的先後：檢查時案件還在結算中，寫入前已經結案。
const afterAuthorize = vi.hoisted(() => ({ run: null as null | ((tx: unknown) => Promise<void>) }));
vi.mock('@/lib/authorize', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/authorize')>();
  return {
    ...real,
    authorize: async (...args: Parameters<typeof real.authorize>) => {
      const grant = await real.authorize(...args);
      await afterAuthorize.run?.(args[0]);
      return grant;
    },
  };
});

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  afterAuthorize.run = null;
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (payload: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
const getReq = () => new NextRequest('http://localhost/api/x', { method: 'GET' });
// 三期：2026-11、2026-12、2027-01，押金約定 60000
const TERMS = { deposit: 60000, startDate: '2026-11-01', endDate: '2027-01-31', payDay: 5, rent: 30000 };
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function insertCase(state = 'active'): Promise<string> {
  const caseId = newUlid();
  await inA(async (tx) => {
    await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '板橋區某某路 3 樓')`, [caseId, kit.orgA, state]);
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await openCaseLedger(tx, caseId, TERMS);
  });
  return caseId;
}

async function newAccount(): Promise<string> {
  const id = newUlid();
  await inA((tx) =>
    tx.query(
      `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
       VALUES ($1, $2, '王先生的帳戶', 'other', $3, 'general', '812', '0123')`,
      [id, kit.orgA, `持有人${id}`],
    ),
  );
  return id;
}

const body = (accountId: string, over: Record<string, unknown> = {}) => ({
  idempotencyKey: `form-${newUlid()}`,
  purpose: 'rent',
  amount: 30000,
  valueDate: '2026-11-08',
  paymentAccountId: accountId,
  ...over,
});
const today = async (offset = 0) =>
  (await inA((tx) => tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date + $1::int, 'YYYY-MM-DD') AS d`, [offset]))).rows[0].d;
const ledgerOf = async (caseId: string) => (await json(await getLedger(getReq(), ctx(caseId)))).data;

describe('POST /api/cases/[id]/receipts：#1721 的三種拒絕', () => {
  describe('入帳日的範圍', () => {
    it.each(['2099-01-01', '1900-01-01'])('入帳日 %s：400 value_date_out_of_range，帶能接受的範圍，什麼都不寫', async (valueDate) => {
      const caseId = await insertCase();
      const res = await postReceipt(jsonReq(body(await newAccount(), { valueDate })), ctx(caseId));
      expect(res.status).toBe(400);
      const latest = await today();
      expect(await json(res)).toEqual({ error: `入帳日必須在 2025-10-31 到 ${latest} 之間`, code: 'value_date_out_of_range', earliest: '2025-10-31', latest });
      expect((await ledgerOf(caseId)).receipts).toEqual([]);
    });

    it('明天：400；今天與租期開始前一年內的日期：201', async () => {
      const caseId = await insertCase();
      const account = await newAccount();
      expect((await postReceipt(jsonReq(body(account, { valueDate: await today(1) })), ctx(caseId))).status).toBe(400);
      expect((await postReceipt(jsonReq(body(account, { amount: 100, valueDate: await today() })), ctx(caseId))).status).toBe(201);
      expect((await postReceipt(jsonReq(body(account, { amount: 100, valueDate: '2025-11-01' })), ctx(caseId))).status).toBe(201);
    });
  });

  describe('押金上限', () => {
    const deposit = (account: string, amount: number) => jsonReq(body(account, { purpose: 'security_deposit', amount }));

    it('約定 6 萬，三次各登錄 6 萬：第一次 201，之後 422，押金餘額停在 6 萬', async () => {
      const caseId = await insertCase();
      const account = await newAccount();
      expect((await postReceipt(deposit(account, 60000), ctx(caseId))).status).toBe(201);
      const second = await postReceipt(deposit(account, 60000), ctx(caseId));
      expect(second.status).toBe(422);
      expect(await json(second)).toEqual({
        error: '押金超過約定金額：約定 60,000 元，目前押金餘額 60,000 元，最多還能登錄 0 元',
        code: 'deposit_exceeds_expected',
        expectedAmount: 60000,
        balance: 60000,
        acceptable: 0,
      });
      expect((await postReceipt(deposit(account, 60000), ctx(caseId))).status).toBe(422);
      const ledger = await ledgerOf(caseId);
      expect([ledger.depositBalance, ledger.depositCollected, ledger.receipts.length]).toEqual([60000, 60000, 1]);
    });

    it('分次收與補收差額：收到約定金額為止都是 201', async () => {
      const caseId = await insertCase();
      const account = await newAccount();
      expect((await postReceipt(deposit(account, 20000), ctx(caseId))).status).toBe(201);
      expect((await postReceipt(deposit(account, 30000), ctx(caseId))).status).toBe(201);
      const over = await postReceipt(deposit(account, 10001), ctx(caseId));
      expect((await json(over)).acceptable).toBe(10000);
      expect((await postReceipt(deposit(account, 10000), ctx(caseId))).status).toBe(201);
      expect((await ledgerOf(caseId)).depositBalance).toBe(60000);
    });
  });

  describe('通過權限檢查之後案件被結案', () => {
    it('409 wrong_state，什麼都不寫', async () => {
      const caseId = await insertCase('settling');
      const account = await newAccount();
      // route 檢查權限兩次：寫檔前一次（另一個交易），寫入的交易內一次。在第二次通過之後才結案
      let checks = 0;
      afterAuthorize.run = async (tx) => {
        checks += 1;
        if (checks === 2) await (tx as OrgTx).query(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [caseId]);
      };
      const res = await postReceipt(jsonReq(body(account)), ctx(caseId));
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: '案件已經結案或不在能登錄入帳的狀態，請重新整理頁面', code: 'wrong_state' });
      expect(checks).toBe(2);
      afterAuthorize.run = null;
      const rows = await inA((tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.ledger_journals WHERE case_id = $1`, [caseId]));
      expect(rows.rows[0].n).toBe(0);
    });
  });
});
