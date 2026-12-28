import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '@/lib/pg/database';
import { databaseDay, insertDepositTransferIn, seedLedgerCase, type LedgerCaseOptions } from '@/lib/pg/receipt-limits-test-kit';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postReceipt } from './[id]/receipts/route';

// #1721：登錄入帳被擋下時，使用者看到的文字與狀態碼。接縫是 route handler 的回應與 GET /api/cases/[id]/ledger。
// 連線是 PGlite 的 app_rw，RLS 與 authorize() 都生效。
// 日期的邊界在 src/app/api/contracts/contracts.receipt-date.route.test.ts（從簽約走起）與 src/lib/ledger/confirm-receipt-limits.pglite.test.ts，
// 並行在 case-receipts-limits.pg.test.ts（真實 PostgreSQL）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 120_000);
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);

async function setup(options: LedgerCaseOptions = {}): Promise<{ caseId: string; accountId: string }> {
  const accountId = newUlid();
  const caseId = await inA(async (tx) => {
    await tx.query(
      `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
       VALUES ($1, $2, '王先生的帳戶', 'other', '王先生', 'general', '812', '0123')`,
      [accountId, kit.orgA],
    );
    return seedLedgerCase(tx, kit.orgA, options);
  });
  return { caseId, accountId };
}

const receive = (target: { caseId: string; accountId: string }, over: Record<string, unknown> = {}) =>
  postReceipt(
    new NextRequest('http://localhost/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: `form-${newUlid()}`, purpose: 'security_deposit', amount: 60000, valueDate: '2026-11-08', paymentAccountId: target.accountId, ...over }),
    }),
    ctx(target.caseId),
  );
const ledgerOf = async (caseId: string) => (await json(await getLedger(new NextRequest('http://localhost/api/x'), ctx(caseId)))).data;
const reply = async (res: Response) => ({ status: res.status, body: await json(res) });

describe('POST /api/cases/[id]/receipts：日期或押金金額填錯時的回應（#1721）', () => {
  it('入帳日晚於今天：400，說明最晚能填哪一天，什麼都不寫', async () => {
    const target = await setup();
    const latest = await inA((tx) => databaseDay(tx));
    expect(await reply(await receive(target, { valueDate: '2099-01-01' }))).toEqual({
      status: 400,
      body: { error: `入帳日不得晚於今天 ${latest}`, code: 'value_date_in_future', latest },
    });
    expect((await ledgerOf(target.caseId)).receipts).toEqual([]);
  });

  it('沒有簽約日的紀錄：409，說明要先補什麼', async () => {
    const target = await setup({ signing: null });
    expect(await reply(await receive(target))).toEqual({
      status: 409,
      body: { error: '這件案件沒有簽約日的紀錄，無法判斷入帳日對不對，還不能登錄入帳。請備妥雙方簽好的合約，聯絡平台補上簽約日，補好後再送一次', code: 'signing_date_missing' },
    });
    expect((await ledgerOf(target.caseId)).receipts).toEqual([]);
  });

  it('有簽約日、沒有租約開始日，入帳日早於簽約日：409，說明缺哪一項、請誰補，不說日期填錯', async () => {
    const target = await setup({ terms: { payDay: null } });
    const signedOn = await inA((tx) => databaseDay(tx));
    expect(await reply(await receive(target, { valueDate: '2026-11-08' }))).toEqual({
      status: 409,
      body: {
        error: `這件案件沒有租約開始日的紀錄，無法判斷早於簽約日 ${signedOn} 的款項是不是租期內收的，還不能登錄。請備妥雙方簽好的合約，聯絡平台補上租約開始日，補好後再送一次`,
        code: 'term_start_missing',
        signedOn,
      },
    });
    expect((await ledgerOf(target.caseId)).receipts).toEqual([]);
  });

  it('押金超過約定：422，說明約定、餘額與最多還能登錄多少；改成可收的金額就成功', async () => {
    const target = await setup();
    expect((await receive(target, { amount: 50000 })).status).toBe(201);
    expect(await reply(await receive(target, { amount: 60000 }))).toEqual({
      status: 422,
      body: {
        error: '押金超過約定金額：約定 60,000 元，目前押金餘額 50,000 元，最多還能登錄 10,000 元',
        code: 'deposit_exceeds_expected',
        expectedAmount: 60000,
        balance: 50000,
        acceptable: 10000,
      },
    });
    expect((await receive(target, { amount: 10000 })).status).toBe(201);
    const ledger = await ledgerOf(target.caseId);
    expect([ledger.depositBalance, ledger.receipts.length]).toEqual([60000, 2]);
  });

  it('合約約定押金是 0 元：422，一樣寫出約定、餘額與還能登錄多少', async () => {
    const target = await setup({ terms: { deposit: null } });
    const refused = (balance: number, shown: string) => ({
      status: 422,
      body: {
        error: `押金超過約定金額：約定 0 元，目前押金餘額 ${shown} 元，最多還能登錄 0 元。合約沒有約定押金；這筆如果是租金，請把用途改成租金`,
        code: 'deposit_exceeds_expected',
        expectedAmount: 0,
        balance,
        acceptable: 0,
      },
    });
    expect(await reply(await receive(target, { amount: 1 }))).toEqual(refused(0, '0'));
    // 舊帳已有 5,000 元押金
    await inA((tx) => insertDepositTransferIn(tx, { ...target, amount: 5000 }));
    expect(await reply(await receive(target, { amount: 1 }))).toEqual(refused(5000, '5,000'));
  });
});
