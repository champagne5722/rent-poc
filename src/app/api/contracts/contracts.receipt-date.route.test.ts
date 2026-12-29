import crypto from 'node:crypto';
import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber } from '@/lib/contract-signing';
import { DATA_DIR } from '@/lib/db';
import { getFileStore } from '@/lib/file-store';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { PAPER_NOTICE_VERSION, PAPER_STATEMENT_VERSION } from '@/lib/paper-signing/texts';
import { withTx } from '@/lib/pg/database';
import { insertRawReceipt } from '@/lib/pg/receipt-limits-test-kit';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { contractSubject, signing } from '@/lib/signing-module';
import { createDottedSignProvider } from '@/lib/signing-module/dottedsign-adapter';
import { createSigningModule } from '@/lib/signing-module/module';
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

/** 盤點裡不是 0 的類別。 */
const inventory = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) =>
    Object.fromEntries((await tx.query<{ category: string; n: number }>('SELECT category, n::int AS n FROM org.receipt_limit_violations() WHERE n > 0')).rows.map((r) => [r.category, r.n])),
  );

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
      await signing.simulateEvent(contractSubject(contract.id), 'completed');
      const lease = await leaseOf(contract);
      const early = await receive(lease, day());
      expect([early.status, (await json(early)).code]).toEqual([409, 'signing_date_missing']);

      const pending = (await signing.getProgress(contractSubject(contract.id)))!.signers.find((s) => s.signedAt === null)!;
      const taskRef = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ ref: string }>('SELECT provider_task_ref AS ref FROM org.sign_tasks WHERE subject_id = $1', [contract.id])).rows[0].ref);
      const event = { resource_id: taskRef, resource_type: 'task', action_name: 'signed', event_email: pending.email, event_datetime: Math.ceil(Date.now() / 1000) };
      expect((await signing.ingestWebhook(JSON.stringify(event), new Headers())).status).toBe(200);
      await ok(await receive(lease, day(), { amount: 40000 }), 201);
    });

    it('模擬簽署的入口只送全部完成：還沒簽的人先逐一簽完，每一位都有自己的簽署事件，當天的押金可記（#1793）', async () => {
      const contract = await draft(day(10), day(374));
      await ok(await send(req('POST', { method: 'online' }), ctx(contract.id)));
      await ok(await advanceContract(req('POST', { contract_id: contract.id, event: 'completed' })));
      await ok(await receive(await leaseOf(contract), day()), 201);
      expect(await inventory()).toEqual({});
    });

    // 模擬服務商和點點簽用同一個判斷。舊值照修正前的程式放：全部完成時把完成時間填給沒有個別事件的人（#1793 第五次盲審）
    it('模擬簽署，更新之前只收到全部完成、填的是完成時間：分不清，入帳擋下，盤點列出這件；逐人簽的那件照收、不列', async () => {
      const contract = await draft(day(10), day(374));
      await ok(await send(req('POST', { method: 'online' }), ctx(contract.id)));
      await signing.simulateEvent(contractSubject(contract.id), 'completed');
      await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('UPDATE org.signers SET signed_at = now() WHERE signed_at IS NULL'));
      const lease = await leaseOf(contract);
      const res = await receive(lease, day());
      expect([res.status, (await json(res)).code]).toEqual([409, 'signing_date_missing']);
      await ok(await receive(await signedOnline(day(10), day(374)), day()), 201);
      expect(await inventory()).toEqual({ case_signing_date_missing: 1 });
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

  // 事件都經點點簽的 webhook 入口（驗簽、寫進 inbox、套用），不直接寫處理狀態。
  // 出租人 8 天前簽、承租人 7 天前簽、4 天前起租，所以簽約日是 7 天前。
  describe('點點簽：簽約日只採通過時間檢查、對得到同一位簽署人的簽署事件（#1793 第三次盲審）', () => {
    const SECRET = 'receipt-date-secret';
    const [LANDLORD, TENANT] = ['landlord@example.com', 'tenant@example.com'];
    // 基準固定：同一個 days 送出的事件內容一字不差，才測得到重送
    const NOW = Date.now();
    const at = (days: number) => new Date(NOW + days * 86_400_000);
    const dotted = createSigningModule({
      provider: {
        ...createDottedSignProvider({ request: async () => ({ data: { task_id: 346 } }), clientSecret: SECRET }),
        // 服務商那邊 15 分鐘前已經全部完成，通知沒有送達
        fetchTerminalEvent: async () => ({ type: 'completed' as const, occurredAt: new Date(NOW - 15 * 60_000).toISOString() }),
      },
      subscribers: { contract: createContractSubscriber() },
      files: getFileStore('signed-document'),
    });
    /** days 是 null 時，事件沒有帶時間。 */
    const deliver = async (action: 'signed' | 'completed', email: string, days: number | null) => {
      const body = JSON.stringify({ resource_id: 346, resource_type: 'task', action_name: action, event_email: email, event_datetime: days === null ? null : Math.floor(at(days).getTime() / 1000) });
      const ack = await dotted.ingestWebhook(body, new Headers({ signature: crypto.createHmac('sha256', SECRET).update(body).digest('hex') }));
      expect(ack.status).toBe(200);
      return ack.body;
    };
    const IGNORED = { ok: true, ignored: true };

    /** 預設 9 天前送簽。案件與合約的建立時間也要早於事件，用擁有者的身分改到送簽的前一天。 */
    async function sent({ sentDays = -9, emails = [LANDLORD, TENANT] } = {}): Promise<{ id: string; caseId: string }> {
      const contract = await draft(day(-4), day(360));
      await kit.asOwner(async (pg) => {
        await pg.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        for (const [table, id] of [['contracts', contract.id], ['cases', contract.caseId]]) {
          await pg.exec(`ALTER TABLE org.${table} DISABLE TRIGGER USER`);
          await pg.query(`UPDATE org.${table} SET created_at = $2 WHERE id = $1`, [id, at(sentDays - 1)]);
          await pg.exec(`ALTER TABLE org.${table} ENABLE TRIGGER USER`);
        }
        await pg.query(`SELECT set_config('app.org_id', '', false)`);
      });
      const pdf = { fileName: '租賃合約', pdf: new Uint8Array([37, 80, 68, 70]), pageSize: { width: 595.28, height: 841.89 } };
      const signers = [
        { role: 'party_a' as const, name: '林房東', email: emails[0], signatureFields: [] },
        { role: 'party_b' as const, name: '王租客', email: emails[1], signatureFields: [] },
      ];
      await kit.asSeed(() => dotted.send(contractSubject(contract.id), pdf, signers, { at: at(sentDays) }));
      return contract;
    }
    /** 既有的一筆：出租人簽了、承租人還沒簽的那一天入帳。規則裝好之前才寫得進去，所以寫的時候關掉觸發器。 */
    async function existingReceiptBeforeSigning(lease: Lease) {
      const triggers = (state: 'DISABLE' | 'ENABLE') => kit.asOwner((pg) => pg.exec(`ALTER TABLE org.receipt_confirmations ${state} TRIGGER receipt_confirmations_limits`));
      await triggers('DISABLE');
      await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => insertRawReceipt(tx, { ...lease, valueDate: day(-8) }));
      await triggers('ENABLE');
    }

    it('已經有有效的簽署時間：晚到、時間不同的事件不能把簽約日改早或改晚，入帳與盤點都一樣', async () => {
      const contract = await sent();
      await deliver('signed', LANDLORD, -8);
      await deliver('signed', TENANT, -7);
      await deliver('completed', 'Server', -7);
      const lease = await leaseOf(contract);
      await existingReceiptBeforeSigning(lease);

      const check = async (label: string) => {
        expect([(await receive(lease, day(-8))).status, await inventory()], label).toEqual([400, { value_date_before_lease: 1 }]);
        await ok(await receive(lease, day(-7)), 201);
      };
      await check('只有正常的事件');
      expect(await deliver('signed', TENANT, -30)).toEqual(IGNORED);
      await check('時間早於送簽，沒有通過時間檢查');
      expect(await deliver('signed', TENANT, -8.5)).toEqual(IGNORED);
      await check('時間有效但比較早');
      expect(await deliver('signed', TENANT, -2)).toEqual(IGNORED);
      await check('時間有效但比較晚');
      expect(await deliver('signed', 'someone-else@example.com', -8.5)).toEqual(IGNORED);
      await check('不是這件的簽署人');
    });

    it('全部完成先到：時間無效的事件不算，照樣請人補；有效的事件晚到後補得上，重送同一內容不受影響', async () => {
      const contract = await sent();
      await deliver('signed', LANDLORD, -8);
      await deliver('completed', 'Server', -6);
      const lease = await leaseOf(contract);
      await existingReceiptBeforeSigning(lease);
      const missing = async () => {
        const res = await receive(lease, day(-5));
        expect([res.status, (await json(res)).code, await inventory()]).toEqual([409, 'signing_date_missing', { signing_date_missing: 1, case_signing_date_missing: 1 }]);
      };
      await missing();
      // 時間早於送簽：處理失敗，留在 inbox 重試，用完次數為止
      expect(await deliver('signed', TENANT, -30)).toEqual({ ok: true, queued: true });
      await missing();
      let result = await dotted.drainInbox(10);
      while (result.some((r) => r.kind === 'failed' && r.status === 'pending')) result = await dotted.drainInbox(10);
      expect(result).toMatchObject([{ kind: 'failed', status: 'dead' }]);
      await missing();

      for (const attempt of ['晚到', '重送']) {
        expect(await deliver('signed', TENANT, -7), attempt).toEqual(IGNORED);
        await refused(await receive(lease, day(-8)), 400, refusedBefore(day(-7), 'signed_on'));
        await ok(await receive(lease, day(-7)), 201);
        expect(await inventory()).toEqual({ value_date_before_lease: 1 });
      }
    });

    // 能推進簽署進度的寫法，就必須能當入帳的日期來源（#1793 第五次盲審）。簽署人與事件兩邊都可能帶空白或大小寫不同
    describe.each([
      ['普通空格', (e: string) => ` ${e} `],
      ['Tab', (e: string) => `${e}\t`],
      ['換行與全形空格', (e: string) => `\u3000${e}\r\n`],
      ['大小寫不同', (e: string) => e.toUpperCase()],
    ])('Email 的寫法不同：%s', (_label, write) => {
      const expectSignedSevenDaysAgo = async (lease: Lease) => {
        expect(await inventory()).toEqual({});
        await refused(await receive(lease, day(-8)), 400, refusedBefore(day(-7), 'signed_on'));
        await ok(await receive(lease, day(-7)), 201);
      };
      const written = [write(LANDLORD), write(TENANT)];

      it.each([
        ['事件', [LANDLORD, TENANT], written],
        ['簽署人', written, [LANDLORD, TENANT]],
      ])('%s的寫法不同，依序簽完：簽約日是後簽的那一天', async (_who, emails, [landlord, tenant]) => {
        const contract = await sent({ emails });
        expect(await deliver('signed', landlord, -8)).toEqual({ ok: true });
        expect(await deliver('signed', tenant, -7)).toEqual({ ok: true });
        await deliver('completed', 'Server', -6);
        await expectSignedSevenDaysAgo(await leaseOf(contract));
      });

      it('全部完成先到，個別事件之後才到：補得上', async () => {
        const contract = await sent();
        await deliver('completed', 'Server', -6);
        const lease = await leaseOf(contract);
        expect(await inventory()).toEqual({ case_signing_date_missing: 1 });
        await deliver('signed', written[1], -7);
        await deliver('signed', written[0], -8);
        await expectSignedSevenDaysAgo(lease);
      });
    });

    // 補償排程只看系統最近一次處理到簽署進度的時間，不從簽署時間推（#1793 第五次盲審）
    describe('15 天前送簽、20 分鐘前才簽完，全部完成的通知沒有送達：補償排程去查，合約完成並開帳', () => {
      /** 個別事件是 20 分鐘前收到並處理的。 */
      const processedMinutesAgo = (minutes: number) =>
        kit.asOwner((pg) => pg.query(`UPDATE control.inbox_messages SET received_at = now() - $1 * interval '1 minute', processed_at = now() - $1 * interval '1 minute'`, [minutes]));
      const TWENTY_MINUTES = -20 / 1440;

      it.each([
        ['兩位都沒有帶時間', null, null, 'signing_date_missing'],
        ['前一位有時間、最後一位沒有', -14.9, null, 'signing_date_missing'],
        ['兩位都有時間', -14.9, TWENTY_MINUTES, null],
      ])('%s', async (_label, landlordDays, tenantDays, missing) => {
        const contract = await sent({ sentDays: -15 });
        await deliver('signed', LANDLORD, landlordDays);
        await deliver('signed', TENANT, tenantDays);
        await processedMinutesAgo(20);
        // 最後一位簽完不改合約狀態，要等全部完成
        expect((await ok(await getContract(req('GET'), ctx(contract.id)))).data.status).toBe('awaiting_tenant');

        expect(await dotted.reconcileStalled(kit.orgA, 20)).toEqual([{ kind: 'applied', event: 'completed', result: { kind: 'done' } }]);

        const lease = await leaseOf(contract);
        expect(await receiptsOf(lease)).toEqual([]);
        // 已開帳。有沒有簽約日照原本的規則：沒有帶時間的仍算缺
        const res = await receive(lease, day());
        expect([res.status, (await json(res)).code ?? null]).toEqual(missing ? [409, missing] : [201, null]);
      });
    });

    // 更新之前的程式會把別的時間填進簽署時間：全部完成先到時填完成時間，事件沒帶時間時填處理的時間。
    // 這種值沒有同一個人、同一個時間的「已簽」事件佐證。這裡照舊版的結果放進去，之後的事件都走現在的 webhook 入口。
    describe('更新之前填了別的時間（#1793 第四次盲審）', () => {
      const legacyFill = (emails: string[], days: number) =>
        withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
          const { rows } = await tx.query('UPDATE org.signers SET signed_at = $2 WHERE email = ANY($1::text[]) RETURNING id', [emails, new Date(Math.floor(at(days).getTime() / 1000) * 1000)]);
          expect(rows).toHaveLength(emails.length);
        });
      const expectMissing = async (lease: Lease, label = '') => {
        const res = await receive(lease, day(-5));
        expect([res.status, (await json(res)).code, await inventory()], label).toEqual([409, 'signing_date_missing', { case_signing_date_missing: 1 }]);
      };
      /** 簽約日是 7 天前：前一天擋下，當天可以，盤點沒有缺簽約日的案件。 */
      const expectSignedSevenDaysAgo = async (lease: Lease, label = '') => {
        await refused(await receive(lease, day(-8)), 400, refusedBefore(day(-7), 'signed_on'));
        await ok(await receive(lease, day(-7)), 201);
        expect(await inventory(), label).toEqual({});
      };
      const ledgerRows = () =>
        withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => {
          const rows = async (table: string) => (await tx.query(`SELECT to_jsonb(t) AS row FROM org.${table} t ORDER BY id`)).rows;
          return [await rows('receipt_confirmations'), await rows('ledger_journals'), await rows('ledger_entries')];
        });

      it('填的是完成時間：別人的、時間無效的事件不算；有效的事件晚到後改用它，入帳恢復、盤點改判，之後的事件不再改，既有的帳不變', async () => {
        const contract = await sent();
        await deliver('signed', LANDLORD, -8);
        await deliver('completed', 'Server', -6);
        await legacyFill([TENANT], -6);
        const lease = await leaseOf(contract);
        await existingReceiptBeforeSigning(lease);
        const existing = await ledgerRows();
        const stillMissing = async (label: string) => {
          const res = await receive(lease, day(-5));
          expect([res.status, (await json(res)).code, await inventory()], label).toEqual([409, 'signing_date_missing', { signing_date_missing: 1, case_signing_date_missing: 1 }]);
        };
        await stillMissing('只有完成時間');
        expect(await deliver('signed', 'someone-else@example.com', -7)).toEqual(IGNORED);
        await stillMissing('不是這件的簽署人');
        expect(await deliver('signed', LANDLORD, -7.5)).toEqual(IGNORED);
        await stillMissing('另一位簽署人的事件');
        expect(await deliver('signed', TENANT, null)).toEqual(IGNORED);
        await stillMissing('沒有帶時間');
        // 時間早於送簽：處理失敗，留在 inbox 重試。有效的事件排在它後面，由排程接著處理
        expect(await deliver('signed', TENANT, -30)).toEqual({ ok: true, queued: true });
        expect(await deliver('signed', TENANT, -7)).toEqual({ ok: true, queued: true });
        await stillMissing('有效的事件還在排隊');
        let result = await dotted.drainInbox(10);
        while (result.some((r) => r.kind === 'failed' && r.status === 'pending')) result = await dotted.drainInbox(10);
        expect(result).toMatchObject([{ kind: 'failed', status: 'dead' }, { kind: 'ignored' }]);
        expect(await inventory()).toEqual({ value_date_before_lease: 1 });
        expect(await ledgerRows()).toEqual(existing);

        for (const [email, days] of [[TENANT, -7], [TENANT, -8.5], [TENANT, -2], [LANDLORD, -3], [TENANT, -30]] as const) {
          expect(await deliver('signed', email, days)).toEqual(IGNORED);
          await refused(await receive(lease, day(-8)), 400, refusedBefore(day(-7), 'signed_on'));
          await ok(await receive(lease, day(-7)), 201);
        }
      });

      it.each([
        ['出租人的先到', [LANDLORD, TENANT]],
        ['承租人的先到', [TENANT, LANDLORD]],
      ])('雙方都填了完成時間，%s：兩位的事件都到了才算有簽約日', async (_label, [first, second]) => {
        const signedAt = (email: string) => (email === LANDLORD ? -8 : -7);
        const contract = await sent();
        await deliver('completed', 'Server', -6);
        await legacyFill([LANDLORD, TENANT], -6);
        const lease = await leaseOf(contract);
        await expectMissing(lease);
        await deliver('signed', first, signedAt(first));
        await expectMissing(lease, '只到一位');
        await deliver('signed', second, signedAt(second));
        await expectSignedSevenDaysAgo(lease);
      });

      it('填的完成時間剛好等於他自己的簽署時間：事件到了就算數', async () => {
        const contract = await sent();
        await deliver('signed', LANDLORD, -8);
        await deliver('completed', 'Server', -7);
        await legacyFill([TENANT], -7);
        const lease = await leaseOf(contract);
        await expectMissing(lease);
        await deliver('signed', TENANT, -7);
        await expectSignedSevenDaysAgo(lease);
      });

      it('更新時還在簽署中，出租人填的是處理的時間：他的有效事件到了就改用它，之後照常簽完', async () => {
        const contract = await sent();
        await deliver('signed', LANDLORD, null);
        await legacyFill([LANDLORD], -5);
        await deliver('signed', LANDLORD, -8);
        await deliver('signed', TENANT, -7);
        await deliver('completed', 'Server', -6);
        await expectSignedSevenDaysAgo(await leaseOf(contract));
      });

      // 限制：更新之前就收到、當時被略過的事件，重送會被去重，不會自動補。照 src/lib/ledger/README.md 由平台人員改成那則事件的時間
      it('個別事件在更新之前就收過：仍算缺簽約日並列入盤點，人工改成那則事件的時間後可以入帳', async () => {
        const contract = await sent();
        await deliver('signed', LANDLORD, -8);
        await deliver('completed', 'Server', -6);
        await deliver('signed', TENANT, -7);
        await legacyFill([TENANT], -6);
        const lease = await leaseOf(contract);
        expect(await deliver('signed', TENANT, -7)).toEqual(IGNORED);
        await expectMissing(lease);
        await legacyFill([TENANT], -7);
        await expectSignedSevenDaysAgo(lease);
      });
    });
  });
});
