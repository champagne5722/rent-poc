import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPeriods, openCaseLedger } from '@/lib/case-ledger';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase } from '@/lib/case-store/entry-test-kit';
import { taiwanDate } from '@/lib/cases';
import { addDays } from '@/lib/contracts/renewal-draft';
import { DATA_DIR } from '@/lib/db';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { timerRegistry } from '@/lib/jobs/timers';
import { confirmReceipt } from '@/lib/ledger/receipts';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { registerPaymentAccount } from '@/lib/payment-accounts';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as send } from '../contracts/[id]/send/route';
import { POST as postContract } from '../contracts/route';
import { POST as mockAdvance } from '../mock/advance/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postRenewal } from './[id]/renewal/route';
import { GET as getCases } from './route';

// 新約起租日到了，上一件案件自動結束並轉入押金（#1557，規格 #1553）。
// 接縫是真正的入口：每日排程（runScanTimers 配正式的註冊處）與簽完的回報；看的是案件詳情、案件列表、帳務 API 與租賃單位履歷的回應。
// 規則的細節與真實 PostgreSQL 的並行在 src/lib/case-store/renewal-settlement-suite.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-renewal-settlement-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (method = 'GET', body?: unknown) => new NextRequest('http://localhost/api/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows;
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const today = () => taiwanDate(new Date());
const TENANT = { tenantName: '王租客', tenantEmail: 'tenant@example.com' };
const DEPOSIT = 40_000;
const RENT = 20_000;

interface Seeded {
  sourceId: string;
  renewalId: string;
  renewalContractId: string;
  propertyId: string;
  start: string;
}

/** 上一件案件（生效中、租金收足），與它的續約草稿。續約的起租日是上一件迄日的隔天。 */
async function seed(startIn: number, deposit = DEPOSIT): Promise<Seeded> {
  const start = addDays(today(), startIn);
  const term = { startDate: addDays(start, -90), endDate: addDays(start, -1) };
  const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
  const created = await postContract(req('POST', { property_id: propertyId, case_kind: 'lease' }));
  expect(created.status).toBe(201);
  const { id: contractId, case_id: sourceId } = (await json(created)).data as { id: string; case_id: string };
  await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [contractId, JSON.stringify({ ...TENANT, rent: RENT, deposit: DEPOSIT, ...term })]);
  await inA(async (tx) => {
    await insertCaseMember(tx, sourceId, { partyId: await findOrCreateParty(tx, TENANT.tenantEmail, TENANT.tenantName), relation: 'lessee' }, new Date());
  });
  await activateCase(kit, kit.orgA, sourceId, term);
  const opened = await inA((tx) => openCaseLedger(tx, sourceId, { deposit: DEPOSIT, ...term, payDay: 5, rent: RENT }));
  if (!opened.opened) throw new Error('開帳務失敗');
  const account = await inA((tx) => registerPaymentAccount(tx, { name: '收租帳戶', holderKind: 'other', holderName: '測試屋主', method: 'bank', bankCode: '812', accountLast4: '0123' }, null));
  if (!account.ok) throw new Error('登錄收款帳戶失敗');
  const receive = async (purpose: 'rent' | 'security_deposit', amount: number) => {
    const result = await inA((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: sourceId, purpose, amount, valueDate: today(), paymentAccountId: account.id, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.failure));
  };
  // 剛好收足，最後不滿一個月的那一期照比例；多收會變成預收租金，系統就不會自動結束
  await receive('rent', await inA(async (tx) => (await listPeriods(tx, sourceId)).reduce((sum, p) => sum + p.amount, 0)));
  if (deposit > 0) await receive('security_deposit', deposit);

  const renewed = await postRenewal(req('POST'), ids(sourceId));
  expect(renewed.status, await renewed.clone().text()).toBe(201);
  const { case_id: renewalId, contract_id: renewalContractId } = (await json(renewed)).data as { case_id: string; contract_id: string };
  return { sourceId, renewalId, renewalContractId, propertyId, start };
}

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

/** 續約契約送簽並由雙方簽完，走真正的簽署回報。 */
async function sign(s: Seeded): Promise<void> {
  const [{ fields }] = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [s.renewalContractId])) as { fields: Record<string, unknown> }[];
  expect((await putContract(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ids(s.renewalContractId))).status).toBe(200);
  await deliverDraft(s.renewalContractId);
  const sent = await send(req('POST', { method: 'online' }), ids(s.renewalContractId));
  expect(sent.status, await sent.clone().text()).toBe(200);
  for (const event of ['signed', 'completed']) {
    expect((await mockAdvance(req('POST', { contract_id: s.renewalContractId, event }))).status).toBe(200);
  }
}

const daily = (day = today()) => runScanTimers(timerRegistry, { today: day, limit: 100 });
async function detail(caseId: string) {
  const loaded = await loadCaseDetailNext(caseId, new Date());
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return loaded.detail;
}
const ledger = async (caseId: string) => (await json(await getLedger(req(), ids(caseId)))).data;

describe('簽完時起租日已過', () => {
  it('當下就結束上一件，押金轉入續約案件', async () => {
    const s = await seed(-3);
    await sign(s);
    expect((await detail(s.renewalId)).state).toBe('active');
    expect(await detail(s.sourceId)).toMatchObject({ state: 'closed', endSource: 'renewal' });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT, depositCollected: DEPOSIT });
    expect(await ledger(s.sourceId)).toMatchObject({ depositBalance: 0 });
    // 之後的每日排程不再做一次
    await daily();
    const closed = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.case_events WHERE case_id = $1 AND type = 'closed'`, [s.sourceId])).rows);
    expect(closed).toHaveLength(1);
  });

  it('案件列表與租賃單位履歷：結束原因是續約，履歷的結束日期是新約起租日，不是簽完的那一天', async () => {
    const s = await seed(-3);
    await sign(s);
    const rows = (await json(await getCases(new NextRequest('http://localhost/api/cases')))).data as { id: string; endSource?: unknown }[];
    expect(rows.find((r) => r.id === s.sourceId)?.endSource).toBe('renewal');
    const history = (await json(await getCaseHistory(req(), ids(s.propertyId)))).data as Record<string, unknown>[];
    expect(JSON.stringify(history)).toContain(s.start);
    const [row] = (await kit.asOwner(async (db) => (await db.query(`SELECT end_reason, to_char(ended_on, 'YYYY-MM-DD') AS ended_on FROM registry.rental_unit_history WHERE case_id = $1`, [s.sourceId])).rows)) as Record<string, unknown>[];
    expect(row).toEqual({ end_reason: 'renewal', ended_on: s.start });
  });
});

describe('簽完時起租日還沒到，由每日排程處理', () => {
  it('起租日前不結束；到了那一天結束', async () => {
    const s = await seed(5);
    await sign(s);
    await daily();
    expect((await detail(s.sourceId)).state).toBe('active');
    // 起租日到了的樣子：把兩件的租期往前移，等於過了 5 天
    // 先移上一件，再移續約案件：同一個租賃單位的租期不得重疊
    for (const id of [s.sourceId, s.renewalId]) await ownerSql(`UPDATE org.cases SET term_start = term_start - 5, term_end = term_end - 5 WHERE id = $1`, [id]);
    // 上一件的應收期別一起往前移，期別才蓋得滿移動後的租期
    await ownerSql('ALTER TABLE org.receivable_periods DISABLE TRIGGER USER');
    await ownerSql(`UPDATE org.receivable_periods SET period_start = period_start - 5, period_end = period_end - 5, due_date = due_date - 5 WHERE case_id = $1`, [s.sourceId]);
    await ownerSql('ALTER TABLE org.receivable_periods ENABLE TRIGGER USER');
    const result = await daily();
    expect(result.failures).toEqual([]);
    expect(await detail(s.sourceId)).toMatchObject({ state: 'closed', endSource: 'renewal' });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT });
  });
});

describe('上一件沒有登錄過押金', () => {
  it('照樣結束；續約案件的下一步提醒登錄，登錄之後提醒消失', async () => {
    const s = await seed(0, 0);
    await sign(s);
    expect((await detail(s.sourceId)).state).toBe('closed');
    const before = await detail(s.renewalId);
    expect(before.renewal?.depositToRecord).toBe(true);
    expect(before.nextStep).toMatchObject({ tone: 'warning', headline: expect.stringContaining('登錄') });
    const [{ id: accountId }] = await inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.payment_accounts WHERE name = '收租帳戶'`)).rows);
    const recorded = await inA((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: s.renewalId, purpose: 'security_deposit', amount: DEPOSIT, valueDate: today(), paymentAccountId: accountId, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
    );
    expect(recorded.ok).toBe(true);
    const after = await detail(s.renewalId);
    expect(after.renewal?.depositToRecord).toBe(false);
    expect(after.nextStep.headline).not.toContain('沒有押金轉入');
  });
});

describe('續約案件已登錄押金，上一件也還有押金', () => {
  it('每日排程不結束也不轉，請屋主核對一次；隔天再跑不重複通知', async () => {
    const s = await seed(0);
    // 上線前的樣子：簽完時還沒有自動結束，屋主自己在續約案件登錄了押金
    const [{ id: accountId }] = await inA(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM org.payment_accounts WHERE name = '收租帳戶'`)).rows);
    await inA((tx) => openCaseLedger(tx, s.renewalId, { deposit: DEPOSIT, startDate: s.start, endDate: addDays(s.start, 364), payDay: 5, rent: RENT }));
    const recorded = await inA((tx) =>
      confirmReceipt(tx, { source: 'manual', externalId: newUlid(), caseId: s.renewalId, purpose: 'security_deposit', amount: DEPOSIT, valueDate: today(), paymentAccountId: accountId, recordedByPartyId: TEST_PARTY_ID, onBehalf: false }),
    );
    expect(recorded.ok).toBe(true);
    await sign(s);
    for (const day of [today(), addDays(today(), 1)]) expect((await daily(day)).failures).toEqual([]);
    expect((await detail(s.sourceId)).state).toBe('active');
    expect(await ledger(s.sourceId)).toMatchObject({ depositBalance: DEPOSIT });
    expect(await ledger(s.renewalId)).toMatchObject({ depositBalance: DEPOSIT });
    const notices = await inA(async (tx) => (await tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'case.renewal_on_hold'`)).rows);
    expect(notices).toHaveLength(1);
  });
});
