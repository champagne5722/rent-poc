import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { withTx } from '@/lib/pg/database';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { contractSubject, signing } from '@/lib/signing-module';
import { GET as getLedger } from '../cases/[id]/ledger/route';
import { POST as postReceipt } from '../cases/[id]/receipts/route';
import { POST as advanceContract } from '../mock/advance/route';
import { POST as postConfirm } from '../paper-confirm/[code]/confirm/route';
import { POST as postPaymentAccount } from '../payment-accounts/route';
import { POST as createProperty } from '../properties/route';
import { GET as getContract, PUT as putContract } from './[id]/route';
import { POST as uploadScan } from './[id]/paper-signing/route';
import { POST as send } from './[id]/send/route';
import { DELIVERED_LONG_AGO, deliverDraft } from './review-delivery-test-kit';
import { POST as createContract } from './route';

// #1721：入帳日的下限，從建約、送簽、簽完到登錄入帳，每一步都走正式的 route handler，不直接寫表。
// 三種來源：電子簽署（模擬服務商）、紙本簽署（上傳掃描檔、對方按確認）、租約先開始之後才在這裡簽的舊約。
// 「補登租約」還沒有自己的入口（#1752），所以舊約用現有的兩種簽署方式走。
// 簽署時間是真實的現在，日期都從今天往前後推算。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'receipt-date-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
}, 120_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
/** 台北日期，今天加上 days 天。 */
const day = (days = 0) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 欄位齊全、已交付審閱的租賃自管草稿。押金 4 萬，月租 2 萬。 */
async function draft(startDate: string, endDate: string): Promise<{ id: string; caseId: string }> {
  const property = await createProperty(req('POST', { name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }));
  const propertyId = (await json(property)).data.id;
  await verifyProperty(kit, propertyId);
  const { id, case_id: caseId } = (await json(await createContract(req('POST', { property_id: propertyId, case_kind: 'lease' })))).data;
  const fields = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com', startDate, endDate, rent: 20000, deposit: 40000, payDay: 5 };
  const saved = await putContract(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id));
  expect(saved.status, await saved.clone().text()).toBe(200);
  await deliverDraft(id, DELIVERED_LONG_AGO);
  return { id, caseId };
}

const ok = async (res: Response, status = 200) => {
  expect(res.status, await res.clone().text()).toBe(status);
  return json(res);
};
interface Lease {
  caseId: string;
  accountId: string;
}
async function newAccount(): Promise<string> {
  const account = await ok(await postPaymentAccount(req('POST', { name: '收款帳戶', holderKind: 'lessor', holderName: '林房東', method: 'bank', bankCode: '812', accountLast4: '0123' })), 201);
  return account.data.id;
}
async function leaseOf({ id, caseId }: { id: string; caseId: string }): Promise<Lease> {
  expect((await ok(await getContract(req('GET'), ctx(id)))).data.status).toBe('completed');
  return { caseId, accountId: await newAccount() };
}

/** 電子簽署：線上送簽，雙方現在依序簽完。 */
async function signedOnline(startDate: string, endDate: string): Promise<Lease> {
  const contract = await draft(startDate, endDate);
  await ok(await send(req('POST', { method: 'online' }), ctx(contract.id)));
  for (const event of ['signed', 'signed', 'completed']) await ok(await advanceContract(req('POST', { contract_id: contract.id, event })));
  return leaseOf(contract);
}

/** 紙本簽署：送出、上傳掃描檔並填簽署日。回傳對方的確認連結代碼。 */
async function uploadedOnPaper(startDate: string, endDate: string, signedOn: string): Promise<{ id: string; caseId: string; code: string }> {
  const { id, caseId } = await draft(startDate, endDate);
  await ok(await send(req('POST', { method: 'paper' }), ctx(id)));
  const form = new FormData();
  form.append('file', new File([new TextEncoder().encode('%PDF-1.7\n掃描檔\n%%EOF')], 'scan.pdf', { type: 'application/pdf' }));
  form.append('signed_on', signedOn);
  for (const name of ['declared_scan_complete', 'declared_counterparty_informed', 'declared_authorized']) form.append(name, 'true');
  const uploaded = await ok(await uploadScan(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), ctx(id)), 201);
  return { id, caseId, code: uploaded.data.links[0].code };
}
/** 對方今天按確認，合約完成。 */
async function confirmedOnPaper(startDate: string, endDate: string, signedOn: string): Promise<Lease> {
  const { code, ...contract } = await uploadedOnPaper(startDate, endDate, signedOn);
  const request = new Request('http://localhost/api/paper-confirm/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'receipt-date-test' },
    body: JSON.stringify({ noticeVersion: PAPER_NOTICE_VERSION, statementVersion: PAPER_STATEMENT_VERSION }),
  }) as never;
  await ok(await postConfirm(request, { params: Promise.resolve({ code }) }));
  return leaseOf(contract);
}

const receive = (lease: Lease, valueDate: string, over: { purpose?: string; amount?: number } = {}) =>
  postReceipt(req('POST', { idempotencyKey: `form-${newUlid()}`, purpose: 'security_deposit', amount: 100, valueDate, paymentAccountId: lease.accountId, ...over }), ctx(lease.caseId));
const refusedBefore = (earliest: string, basis: 'signed_on' | 'term_start') => ({
  error: basis === 'signed_on' ? `入帳日不得早於簽約日 ${earliest}` : `入帳日不得早於租約開始日 ${earliest}`,
  code: 'value_date_before_lease',
  earliest,
  basis,
});
const refused = async (res: Response, status: number, body: unknown) => expect([res.status, await json(res)]).toEqual([status, body]);
const receiptsOf = async (lease: Lease) => (await ok(await getLedger(req('GET'), ctx(lease.caseId)))).data.receipts;

describe('入帳日的下限：從簽約走到登錄入帳（#1721）', () => {
  describe('新租約，起租日在簽約之後', () => {
    it('電子簽署：簽約日是今天。今天的押金可記，昨天與明天擋下', async () => {
      const lease = await signedOnline(day(10), day(374));
      await refused(await receive(lease, day(-1)), 400, refusedBefore(day(), 'signed_on'));
      await refused(await receive(lease, day(1)), 400, { error: `入帳日不得晚於今天 ${day()}`, code: 'value_date_in_future', latest: day() });
      expect(await receiptsOf(lease)).toEqual([]);
      await ok(await receive(lease, day(), { amount: 40000 }), 201);
      expect(await receiptsOf(lease)).toHaveLength(1);
    });

    it('電子簽署：全部完成的事件先到，先擋下請人補簽約日；當事人自己的簽署事件晚到後，同一天的押金可記（#1793）', async () => {
      const contract = await draft(day(10), day(374));
      await ok(await send(req('POST', { method: 'online' }), ctx(contract.id)));
      await ok(await advanceContract(req('POST', { contract_id: contract.id, event: 'signed' })));
      await ok(await advanceContract(req('POST', { contract_id: contract.id, event: 'completed' })));
      const lease = await leaseOf(contract);
      const early = await receive(lease, day());
      expect([early.status, (await json(early)).code]).toEqual([409, 'signing_date_missing']);

      const pending = (await signing.getProgress(contractSubject(contract.id)))!.signers.find((s) => s.signedAt === null)!;
      const taskRef = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ ref: string }>('SELECT provider_task_ref AS ref FROM org.sign_tasks WHERE subject_id = $1', [contract.id])).rows[0].ref);
      const event = { resource_id: taskRef, resource_type: 'task', action_name: 'signed', event_email: pending.email, event_datetime: Math.ceil(Date.now() / 1000) };
      expect((await signing.ingestWebhook(JSON.stringify(event), new Headers())).status).toBe(200);
      await ok(await receive(lease, day(), { amount: 40000 }), 201);
    });

    it('紙本簽署：簽約日是登記的簽署日。當天、簽約到起租之間的押金可記，早一天擋下', async () => {
      const lease = await confirmedOnPaper(day(10), day(374), day(-20));
      await refused(await receive(lease, day(-21)), 400, refusedBefore(day(-20), 'signed_on'));
      await ok(await receive(lease, day(-20), { amount: 20000 }), 201);
      await ok(await receive(lease, day(-3), { amount: 20000 }), 201);
    });

    it('紙本簽署：只上傳了掃描檔、對方還沒確認時，不能登錄入帳', async () => {
      const { caseId } = await uploadedOnPaper(day(10), day(374), day(-20));
      expect((await receive({ caseId, accountId: await newAccount() }, day(-3))).status).toBe(404);
    });
  });

  describe('補登的舊約，租約早就開始', () => {
    it('電子簽署：今天才簽，原租約開始日以後的款項可記，早一天擋下', async () => {
      const lease = await signedOnline(day(-400), day(100));
      await refused(await receive(lease, day(-401)), 400, refusedBefore(day(-400), 'term_start'));
      await ok(await receive(lease, day(-400), { amount: 40000 }), 201);
      await ok(await receive(lease, day(-370), { purpose: 'rent', amount: 20000 }), 201);
    });

    it('紙本簽署，起租之後才簽：以原租約開始日為準', async () => {
      const lease = await confirmedOnPaper(day(-400), day(100), day(-30));
      await refused(await receive(lease, day(-401)), 400, refusedBefore(day(-400), 'term_start'));
      await ok(await receive(lease, day(-400)), 201);
    });

    it('紙本簽署，登記當年的簽署日：以簽署日為準', async () => {
      const lease = await confirmedOnPaper(day(-400), day(100), day(-410));
      await refused(await receive(lease, day(-411)), 400, refusedBefore(day(-410), 'signed_on'));
      await ok(await receive(lease, day(-410)), 201);
    });
  });
});
