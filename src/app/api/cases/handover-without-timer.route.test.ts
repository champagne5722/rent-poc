import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { custodies, day, inOrg, midnight, OWNER, OWNER_USER, ownerSql, runDailyTimers, seedManagedLease, seedNextMandate, seedPeople, setMandateTerm, TENANT } from '@/lib/case-store/handover-test-kit';
import { openCaseLedger } from '@/lib/case-ledger/open';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postAccount } from '../payment-accounts/route';
import { POST as tenantRepair } from '../tenant/cases/[id]/repairs/route';
import { GET as listCases } from './route';
import { GET as getCase } from './[id]/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { GET as getRepairs, POST as postRepair } from './[id]/repairs/route';
import { GET as getHandedOver } from './[id]/handed-over/route';

// 權限的那條線和換手的那條線是同一條（#1594 盲審必改 1、10，ADR-0124 決議 2、4）。
// 委託結束的那一刻起，屋主能處理全部的事、業者不能再動，不看排程有沒有跑：
// 每一個交易開始時，資料庫先把已經到期、還沒寫下來的換手補完（registry.settle_handovers），再執行後面的讀寫。
// 這個檔的測試都不執行每日排程，除非測試名稱寫明。接縫是 route handler 的回應。連線是 PGlite 的 app_rw。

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

const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwner = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });
const asTenant = () => actAsContext({ kind: 'party', userId: newUlid(), partyId: TENANT, requestId: 't' });
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const repair = (caseId: string) => postRepair(req('POST', { description: '冷氣不冷' }), ids(caseId));
const reply = async (res: Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: await r.text() };
};
const statusOf = async (res: Promise<Response>) => (await res).status;
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis]);
const noticesOf = (orgId: string) => inOrg<{ kind: string; body: string }>(orgId, `SELECT kind, body FROM org.notifications WHERE kind LIKE 'mandate.%' ORDER BY id`);
/** 稽核寫在哪一條鏈。用稽核擁有者的身分讀，看得到每一條。 */
const chainsOf = (action: string, caseId: string) =>
  kit.asAudit(async (db) => (await db.query<{ chain_id: string }>(`SELECT chain_id FROM audit.events WHERE action = $1 AND payload ->> 'caseId' = $2 ORDER BY occurred_at, seq`, [action, caseId])).rows.map((r) => (r.chain_id === kit.orgB ? '屋主' : '業者')));
const setSwitch = (name: string, enabled: boolean) =>
  kit.asOwner((db) => db.query(`INSERT INTO control.switches (name, enabled) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`, [name, enabled]));

describe('委託期滿的隔天，排程一次都沒跑', () => {
  it('屋主第一個動作就成立；同一刻起業者不能寫。經手的起日是期滿日的隔天 00:00，不是屋主第一次操作的時間', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis])).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(rows[1]).toMatchObject({ basis_id: mandate.caseId, started_at: midnight(day(0)), ended_at: null });
    expect(rows[0].ended_at).toEqual(midnight(day(0)));
    asPractice();
    expect(await reply(repair(leaseCaseId))).toEqual(await reply(repair(newUlid())));
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
  });

  it('屋主的第一個動作是讀：案件清單、案件、帳都讀得到，不必先寫一筆', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asOwner();
    const listed = (((await (await listCases(req('GET'))).json()).data ?? []) as { id: string }[]).map((c) => c.id);
    expect(listed).toContain(leaseCaseId);
    expect(await statusOf(getCase(req('GET'), ids(leaseCaseId)))).toBe(200);
    // 出租人本來就讀得到自己的案件；要證明的是他已經是經手方：帳的頁面開放登錄收款
    const ledger = await getLedger(req('GET'), ids(leaseCaseId));
    expect(ledger.status).toBe(200);
    expect((await ledger.json()).data.canRecordPayment).toBe(true);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
  });

  it('屋主接著登錄收款：選自己的帳戶就成立，不必等排程', async () => {
    // 委託還有效時由業者開帳（合約簽完時系統會做的事），之後委託期滿
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      openCaseLedger(tx, leaseCaseId, { deposit: '40000', startDate: day(-60), endDate: day(305), payDay: '5', rent: '20000' }));
    await setMandateTerm(kit, mandate.caseId, { start: day(-300), end: day(-1) });
    asOwner();
    const account = await postAccount(req('POST', { name: '租金帳戶', holderKind: 'other', holderName: '持有人', method: 'bank', bankCode: '812', accountLast4: '2222' }));
    expect(account.status).toBe(201);
    const paymentAccountId = (await account.json()).data.id as string;
    const receipt = await reply(postReceipt(req('POST', { idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: 20000, valueDate: day(0), paymentAccountId }), ids(leaseCaseId)));
    expect(receipt.status, receipt.body.slice(0, 300)).toBe(201);
  });

  it('業者的第一個動作是讀：已經是前一手，回應和案件不存在相同，清單裡也沒有', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asPractice();
    expect(await reply(getCase(req('GET'), ids(leaseCaseId)))).toEqual(await reply(getCase(req('GET'), ids(newUlid()))));
    const listed = (((await (await listCases(req('GET'))).json()).data ?? []) as { id: string }[]).map((c) => c.id);
    expect(listed).not.toContain(leaseCaseId);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
  });

  it('第一個動作的是承租人（沒有組織的案件成員）：報修成立，稽核寫在屋主的鏈，不寫在業者的鏈', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asTenant();
    expect(await statusOf(tenantRepair(req('POST', { description: '水龍頭漏水' }), ids(leaseCaseId)))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    expect(await chainsOf('repair.create', leaseCaseId)).toEqual(['屋主']);
  });

  it('兩邊各收到一則通知，寫的起日是期滿日的隔天；之後排程才跑，不多寫經手紀錄與通知', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    const once = await custodies(kit, leaseCaseId);
    const [owner, practice] = [await noticesOf(kit.orgB), await noticesOf(kit.orgA)];
    expect([owner.map((n) => n.kind), practice.map((n) => n.kind)]).toEqual([['mandate.handed_over'], ['mandate.handed_over']]);
    expect(owner[0].body).toContain(day(0));
    await runDailyTimers();
    await runDailyTimers(day(1));
    expect(await inOrg(kit.orgA, 'SELECT state FROM org.cases WHERE id = $1', [mandate.caseId])).toEqual([{ state: 'expired' }]);
    expect(await custodies(kit, leaseCaseId)).toEqual(once);
    expect([await noticesOf(kit.orgB), await noticesOf(kit.orgA)]).toEqual([owner, practice]);
  });
});

describe('排程晚三天，一次都沒跑', () => {
  it('屋主照樣能寫，經手的起日仍是期滿日的隔天 00:00', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-3) });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    const rows = await custodies(kit, leaseCaseId);
    expect(rows[1]).toMatchObject({ handler_org_id: kit.orgB, basis: 'mandate_ended', started_at: midnight(day(-2)), ended_at: null });
  });
});

describe('委託還有效', () => {
  it('期間的最後一天：屋主讀寫都不會換手，業者照常能寫', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(0) });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    await listCases(req('GET'));
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
  });
});

describe('兩期委託之間的空檔結束：新的委託起日到了，對帳一次都沒跑', () => {
  it('業者第一個動作就成立，同一刻起屋主不能寫；換回的時間是當下，不回填到新委託的起日', async () => {
    const granted = await seedPeople(kit);
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-5), granted });
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    // 新的委託預先簽好，起日是三天前：對帳沒有跑過
    const next = await seedNextMandate(kit, granted, { start: day(5), end: day(300) });
    await setMandateTerm(kit, next.caseId, { start: day(-3), end: day(300) });
    const before = Date.now();
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis])).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'mandate_started']]);
    expect(rows[2].started_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    asOwner();
    expect(await reply(repair(leaseCaseId))).toEqual(await reply(repair(newUlid())));
  });
});

describe('空檔由屋主經手，之後換回業者：屋主經手期間做的事，之後永遠查得到（盲審必改 3）', () => {
  it('新的委託預先簽好。屋主在空檔登錄的報修，換回之後仍在屋主的紀錄裡：換回的時間是真正換回的當下，晚於屋主寫的每一筆', async () => {
    const granted = await seedPeople(kit);
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-5), granted });
    // 新的委託在空檔裡就簽好了，起日還沒到
    const next = await seedNextMandate(kit, granted, { start: day(5), end: day(300) });
    asOwner();
    const beforeWrite = Date.now();
    expect(await statusOf(postRepair(req('POST', { description: '空檔裡報修的熱水器' }), ids(leaseCaseId)))).toBe(201);

    // 時間往前走：新委託的起日是三天前，對帳一次都沒跑。屋主再寫時已經不是經手方
    await setMandateTerm(kit, next.caseId, { start: day(-3), end: day(300) });
    expect(await reply(repair(leaseCaseId))).toEqual(await reply(repair(newUlid())));
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis])).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'mandate_started']]);
    // 沒有回填到新委託的起日（三天前）或它簽完的時間（屋主寫入之前）
    expect(rows[1].ended_at!.getTime()).toBeGreaterThanOrEqual(beforeWrite);

    // 屋主現在是前一手：讀自己經手期間的紀錄，那一筆報修在裡面
    const mine = await getHandedOver(req('GET'), ids(leaseCaseId));
    expect(mine.status).toBe(200);
    expect(JSON.stringify(await mine.json())).toContain('空檔裡報修的熱水器');
    // 業者接回之後讀得到現在的資料，包含屋主在空檔寫的
    asPractice();
    const repairs = await getRepairs(req('GET'), ids(leaseCaseId));
    expect(repairs.status).toBe(200);
    expect(JSON.stringify(await repairs.json())).toContain('空檔裡報修的熱水器');
  });
});

describe('上線時委託已經無效的既有案件，補換手的腳本還沒執行（或執行失敗）', () => {
  const baseline = () => {
    const file = path.join(process.cwd(), 'db/migrations/0575_one_line_for_handover.sql');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('-- baseline:start')[1].split('-- baseline:end')[0] : 'SELECT 1';
  };

  it.each(['terminated', 'expired'])('委託在上線前就 %s：屋主當下能處理，起日是上線當下，不回填到上線之前', async (ended) => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-20) });
    await ownerSql(kit, 'UPDATE org.cases SET state = $2 WHERE id = $1', [mandate.caseId, ended]);
    // 上線：migration 記下這時已經無效的委託
    const liveAt = Date.now();
    await kit.asOwner((db) => db.exec(baseline()));
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);

    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    const rows = await custodies(kit, leaseCaseId);
    expect(rows[1]).toMatchObject({ handler_org_id: kit.orgB, basis: 'mandate_ended', basis_id: mandate.caseId, ended_at: null });
    expect(rows[1].started_at.getTime()).toBeGreaterThanOrEqual(liveAt - 1000);
    asPractice();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
  });
});

describe('開關與舊版程式', () => {
  it('換手被維運關掉：屋主的讀寫不會換手；打開之後第一個動作就換手', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    await setSwitch('handover:mandate_ended', false);
    asOwner();
    expect(await statusOf(repair(leaseCaseId))).toBe(404);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    await setSwitch('handover:mandate_ended', true);
    expect(await statusOf(repair(leaseCaseId))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
  });

  it('舊版程式的交易（不帶新版的記號）問經手方：不會換手。舊版處理不了已經換手的案件，流量切換之前與退版之後都不得替它換', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    // 舊版程式開交易的寫法：只設定組織，沒有 app.handover_line
    const mine = await kit.asOwner(async (db) => {
      await db.exec(`BEGIN; SET LOCAL ROLE app_rw; SELECT set_config('app.org_id', '${kit.orgB}', true)`);
      try {
        const { rows } = await db.query<{ mine: boolean }>(`SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine`, [kit.orgB, leaseCaseId]);
        return rows[0].mine;
      } finally {
        await db.exec('ROLLBACK');
      }
    });
    expect(mine).toBe(false);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    // 新版程式的交易：同一個問題，當場換手
    expect(await withTx({ kind: 'org', orgId: kit.orgB }, async (tx) => (await tx.query<{ mine: boolean }>(`SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine`, [kit.orgB, leaseCaseId])).rows)).toEqual([{ mine: true }]);
  });
});
