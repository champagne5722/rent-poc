import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getCase } from '@/app/api/cases/[id]/route';
import { POST as postRelease } from '@/app/api/cases/[id]/release/route';
import { POST as postRepair } from '@/app/api/cases/[id]/repairs/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { custodies, day, OWNER, OWNER_USER, runDailyTimers, seedManagedLease } from '@/lib/case-store/handover-test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';

// 舊版程式配新資料庫實跑（#1594 預審必改 2）。這個檔不在這個分支的測試清單裡（vitest 只收 src/）：
// scripts/handover/rehearse-old-code.mjs 把它放進舊版程式的工作目錄，資料庫套上這個分支的 migration 之後執行。
// 要回答三件事：
//   1. migration 跑完、流量還在舊版時，屋主與業者至少有一方能寫，舊的出口還在。
//   2. 新版換手之後直接退回舊版會怎樣（所以退版前必須先換回）。
//   3. 關掉換手並換回業者之後，舊版程式回到上線前的行為。
// 換手與換回用的是 scripts/handover/ 的 SQL（HANDOVER_SQL_DIR），不用新版的 TypeScript。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const sqlDir = process.env.HANDOVER_SQL_DIR;
if (!sqlDir) throw new Error('缺少環境變數 HANDOVER_SQL_DIR：請用 scripts/handover/rehearse-old-code.mjs 執行');
const sql = (name: string) => fs.readFileSync(path.join(sqlDir, name), 'utf8');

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
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const statusOf = async (res: Promise<Response>) => (await res).status;
const repair = (caseId: string) => statusOf(postRepair(jsonReq({ description: '冷氣不冷' }), ids(caseId)));
const release = (caseId: string) => statusOf(postRelease(jsonReq(), ids(caseId)));
const read = (caseId: string) => statusOf(getCase(new NextRequest('http://localhost/api/x'), ids(caseId)));
const handlers = async (caseId: string) => (await custodies(kit, caseId)).map((c) => [c.handler_org_id === kit.orgB ? '屋主' : '業者', c.basis]);
/** 用資料表擁有者的身分讀，不受誰經手影響。 */
const stateOf = (caseId: string) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows[0]?.state;
  });
const script = (name: string) =>
  kit.asOwner(async (db) => {
    await db.exec('BEGIN');
    try {
      await db.exec(sql(name));
      await db.exec('COMMIT');
    } catch (error) {
      await db.exec('ROLLBACK');
      throw error;
    }
    return (await db.query<{ result: Record<string, number> }>(`SELECT current_setting('handover.result', true)::jsonb AS result`)).rows[0].result;
  });
const disableHandover = () => kit.asOwner((db) => db.query(`INSERT INTO control.switches (name, enabled) VALUES ('handover:mandate_ended', false)`));
const terminate = async (mandateCaseId: string) => {
  asPractice();
  expect(await statusOf(postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandateCaseId)))).toBe(200);
};

describe('migration 跑完、流量還在舊版程式', () => {
  it('委託有效：業者照常能寫', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    asPractice();
    expect(await repair(leaseCaseId)).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
  });

  it('委託由舊版程式終止：沒有換手，業者被凍結；業者的管理員按結束此案件成功（舊的出口還在）', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(mandate.caseId);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    asPractice();
    expect(await read(leaseCaseId)).toBe(200);
    // 凍結：委託無效，寫入的回應和案件不存在相同
    expect(await repair(leaseCaseId)).toBe(404);
    expect(await release(leaseCaseId)).toBe(200);
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('委託由舊版程式終止：屋主按結束此案件成功', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(mandate.caseId);
    asOwner();
    expect(await release(leaseCaseId)).toBe(200);
    expect(await stateOf(leaseCaseId)).toBe('closed');
  });

  it('委託期滿：舊版的每日排程照常標成到期，沒有失敗，不換手；部署前的件數查詢數得到這一件', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    expect(await script('count.sql')).toMatchObject({ hand_over: 1, term_passed: 1 });
    await runDailyTimers();
    expect(await stateOf(mandate.caseId)).toBe('expired');
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    expect(await script('count.sql')).toMatchObject({ hand_over: 1, expired: 1 });
    asPractice();
    expect(await release(leaseCaseId)).toBe(200);
  });
});

describe('新版換手之後退回舊版程式', () => {
  it('沒有先換回：舊版程式下屋主與業者都寫不進去，也沒有結束的出口（所以退版前必須先換回）', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended']]);
    asPractice();
    expect([await read(leaseCaseId), await repair(leaseCaseId), await release(leaseCaseId)]).toEqual([404, 404, 404]);
    asOwner();
    expect([await repair(leaseCaseId), await release(leaseCaseId)]).toEqual([404, 404]);
    expect(await stateOf(leaseCaseId)).toBe('active');
  });

  it('關掉換手並換回業者之後：業者讀得到案件，業者的管理員與屋主結束此案件的出口都回來了', async () => {
    const first = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(first.mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    await disableHandover();
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    expect(await handlers(first.leaseCaseId)).toEqual([['業者', 'case_created'], ['屋主', 'mandate_ended'], ['業者', 'handover_reverted']]);

    asPractice();
    expect(await read(first.leaseCaseId)).toBe(200);
    expect(await repair(first.leaseCaseId)).toBe(404);
    // 舊版的每日排程在換回之後照常執行，不會再換手
    await runDailyTimers();
    expect(await handlers(first.leaseCaseId)).toHaveLength(3);
    asOwner();
    expect(await release(first.leaseCaseId)).toBe(200);
    expect(await stateOf(first.leaseCaseId)).toBe('closed');
  });
});
