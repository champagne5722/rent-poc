import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getCase } from '@/app/api/cases/[id]/route';
import { POST as postRelease } from '@/app/api/cases/[id]/release/route';
import { POST as postRepair } from '@/app/api/cases/[id]/repairs/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { createCaseFromProperty } from '@/lib/case-store/property-entry';
import { custodies, day, OWNER, OWNER_USER, rawRows, runDailyTimers, seedManagedLease, TENANT } from '@/lib/case-store/handover-test-kit';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import { POST as tenantRepair } from '@/app/api/tenant/cases/[id]/repairs/route';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';

// 舊版程式配新資料庫實跑（#1594 預審必改 2）。這個檔不在這個分支的測試清單裡（vitest 只收 src/）：
// scripts/handover/rehearse-old-code.mjs 把它放進舊版程式的工作目錄，資料庫套上這個分支的 migration 之後執行。
// 要回答五件事：
//   1. migration 跑完、流量還在舊版時，屋主與業者至少有一方能寫，舊的出口還在。
//   2. 舊版程式的交易不會觸發換手：到期的換手只由新版程式的交易補上（0575 的 app.handover_line），舊版的組織、承租人與排程都不會。
//   3. 新版換手之後直接退回舊版會怎樣（所以退版前必須先換回）。
//   4. 關掉換手並換回業者之後，舊版程式回到上線前的行為；退版期間寫進來的紀錄，重新上線之後留在業者經手的期間裡。
//   5. 屋主在換手期間建的續約草稿，退版之後舊版程式認不得它的上一件案件：資料庫不讓它送簽。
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

describe('舊版程式的交易不會觸發換手', () => {
  const asTenant = () => actAsContext({ kind: 'party', userId: newUlid(), partyId: TENANT, requestId: 't' });

  it('委託昨天期滿、排程沒跑：業者讀寫、屋主讀寫、承租人報修，經手紀錄都不動（新版程式的第一個交易才會補上）', async () => {
    const { leaseCaseId } = await seedManagedLease(kit, { validUntil: day(-1) });
    asPractice();
    expect([await read(leaseCaseId), await repair(leaseCaseId)]).toEqual([200, 404]);
    asOwner();
    await read(leaseCaseId);
    expect(await repair(leaseCaseId)).toBe(404);
    asTenant();
    expect(await statusOf(tenantRepair(jsonReq({ description: '水龍頭漏水' }), ids(leaseCaseId)))).toBe(201);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
    // 舊版的交易沒有新版的記號：直接呼叫補換手的函式也什麼都不做
    expect((await withTx({ kind: 'org', orgId: kit.orgB }, (tx) => tx.query<{ n: number }>('SELECT registry.settle_handovers() AS n'))).rows).toEqual([{ n: 0 }]);
    expect(await handlers(leaseCaseId)).toEqual([['業者', 'case_created']]);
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

  it('退版期間承租人寫進來的報修：重新上線、打開換手之後，案件再交給屋主，起日晚於那一筆，它留在業者經手的期間裡', async () => {
    const { mandate, leaseCaseId } = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    await disableHandover();
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    // 退版期間：舊版程式服務，承租人報修
    actAsContext({ kind: 'party', userId: newUlid(), partyId: TENANT, requestId: 't' });
    expect(await statusOf(tenantRepair(jsonReq({ description: '退版期間的報修' }), ids(leaseCaseId)))).toBe(201);
    const [{ at }] = await rawRows<{ at: Date }>(kit, kit.orgA, `SELECT max(recorded_at) AS at FROM org.case_record_versions WHERE scope_id = $1 AND source_table = 'repair_records'`, [leaseCaseId]);
    // 重新上線：打開換手，整批補上
    await kit.asOwner((db) => db.query(`UPDATE control.switches SET enabled = true, updated_at = now() WHERE name = 'handover:mandate_ended'`));
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    const rows = await custodies(kit, leaseCaseId);
    expect(rows.map((c) => c.basis)).toEqual(['case_created', 'mandate_ended', 'handover_reverted', 'mandate_ended']);
    expect(rows[3].started_at.getTime()).toBeGreaterThan(at.getTime());
  });

  it('屋主在換手期間建的續約草稿，退版換回之後：舊版程式把合約改成簽署中會被資料庫擋下，不會當成一般新約送出去', async () => {
    const { mandate, leaseCaseId, granted } = await seedManagedLease(kit, { validUntil: day(300) });
    await terminate(mandate.caseId);
    expect(await script('run.sql')).toEqual({ handed_over: 1 });
    // 屋主自己組織的一件自管租賃案件與草稿，記成續約自那一件接手的案件（新版程式在換手期間寫下的資料）
    const renewalCaseId = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) =>
      createCaseFromProperty(tx, { orgId: kit.orgB, hostRole: 'owner', lessorPartyId: OWNER, property: { id: granted.ownerPropertyId, name: '地址', address: '地址', rental_unit_id: granted.unitId }, caseKind: 'lease' }, new Date()),
    );
    const contractId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgB]);
      try {
        await db.query(
          `INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields, case_id) VALUES ($1, $2, $3, 'lease', 'draft', '{}'::jsonb, '[]'::jsonb, $4)`,
          [contractId, kit.orgB, granted.ownerPropertyId, renewalCaseId],
        );
        await db.query(`INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id, source_org_id) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), kit.orgB, renewalCaseId, leaseCaseId, kit.orgA]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    const send = () => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, (tx) => tx.query(`UPDATE org.contracts SET status = 'signing' WHERE id = $1 RETURNING id`, [contractId]));
    await disableHandover();
    expect(await script('revert.sql')).toEqual({ reverted: 1 });
    await expect(send()).rejects.toThrow(/上一件案件現在不是由你經手/);
    expect(await rawRows(kit, kit.orgB, 'SELECT status FROM org.contracts WHERE id = $1', [contractId])).toEqual([{ status: 'draft' }]);
  });
});
