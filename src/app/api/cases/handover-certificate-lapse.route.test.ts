import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMandate } from '@/lib/case-store/entry-test-kit';
import { day, inOrg, OWNER, OWNER_USER, ownerSql, runDailyTimers, seedPeople } from '@/lib/case-store/handover-test-kit';
import { seedCertificateCase, type CertificateCaseSeed } from '@/lib/inspection-certificates/test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { POST as createContract } from '../contracts/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postSimulate } from './[id]/inspections/[inspectionId]/certificates/[certId]/simulate/route';
import { POST as postVoid } from './[id]/inspections/[inspectionId]/certificates/[certId]/void/route';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 退租點交證明正在簽的時候委託結束，之後這份證明簽不成（#1594 預審必改 3，ADR-0124 決議 7）。
// 屋主照自管，不需要點交證明：證明一失效，案件當下就進入結算，屋主不必等隔天的每日對帳。
// 證明失效只有三條路：有人拒簽、撤回（屋主手動撤回，或服務商回報撤回，逾期由服務商撤回時也走這一條）、沒有服務商任務時的撤回。
// 業者仍經手的案件不變：點交證明失效後留在退租中，要重新產出。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。簽署走 mock 模式。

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

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const jsonReq = (payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const certCtx = (seed: CertificateCaseSeed, certId: string) => ({ params: Promise.resolve({ id: seed.caseId, inspectionId: seed.recordId, certId }) });
const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwner = () => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: OWNER_USER, partyId: OWNER, role: 'admin', requestId: 't' });
/** 專任管理人員：登錄裡的陳怡君。 */
const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: null };
const SCOPES = ['repair', 'handover', 'rent_collection', 'deposit_management'];

/** 案件與證明現在的狀態，用資料表擁有者的身分讀，不受誰經手影響。 */
async function stateOf(seed: CertificateCaseSeed, certId: string): Promise<{ case: string; certificate: string; lapse: string | null }> {
  return kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    const { rows } = await db.query<{ case: string; certificate: string; lapse: string | null }>(
      `SELECT k.state AS case, c.state AS certificate, c.lapse_reason AS lapse FROM org.cases k JOIN org.inspection_certificates c ON c.org_id = k.org_id AND c.case_id = k.id
        WHERE k.id = $1 AND c.id = $2`,
      [seed.caseId, certId],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
    return rows[0];
  });
}

/** 業者的代管租賃案件在退租中，承租人已確認退租點交，業者送簽了點交證明（簽署中）。 */
async function signingMoveOutCertificate(): Promise<{ seed: CertificateCaseSeed; certId: string; mandateCaseId: string }> {
  const granted = await seedPeople(kit);
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: OWNER, scopes: SCOPES });
  asPractice();
  const created = await createContract(jsonReq({ case_kind: 'lease', property_id: granted.propertyId }));
  expect(created.status).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
  await ownerSql(kit, `UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
  await ownerSql(
    kit,
    `UPDATE org.contracts SET status = 'completed', fields = fields || '{"equipmentAnnex":[{"movableId":"01MVB0000000000000BHVEJFKE","provider":"host","name":"冷氣","quantity":1,"repair":"landlord","note":""}]}'::jsonb WHERE id = $1`,
    [contractId],
  );
  const seed = await seedCertificateCase(kit, { variant: 'managed', record: 'confirmed', recordKind: 'move_out', existing: { caseId, contractId } });
  asPractice();
  const generated = await postGenerate(jsonReq(), { params: Promise.resolve({ id: seed.caseId, inspectionId: seed.recordId }) });
  expect(generated.status).toBe(201);
  const certId = (await json(generated)).data.id as string;
  const sent = await postSend(jsonReq({ practitioner: CHEN }), certCtx(seed, certId));
  expect({ status: sent.status, body: await json(sent) }).toMatchObject({ status: 200 });
  expect(await stateOf(seed, certId)).toEqual({ case: 'move_out', certificate: 'signing', lapse: null });
  return { seed, certId, mandateCaseId: mandate.caseId };
}

async function terminate(mandateCaseId: string): Promise<void> {
  asPractice();
  expect((await postTerminate(jsonReq({ reason: '雙方合意終止' }), ids(mandateCaseId))).status).toBe(200);
}

const LAPSES = {
  屋主撤回: { act: (seed: CertificateCaseSeed, certId: string) => postVoid(jsonReq(), certCtx(seed, certId)), lapse: 'voided' },
  有人拒簽: { act: (seed: CertificateCaseSeed, certId: string) => postSimulate(jsonReq({ event: 'declined', reason: '內容有誤' }), certCtx(seed, certId)), lapse: 'declined' },
} as const;

describe('退租點交證明簽署中，委託結束、屋主接手', () => {
  it('換手當下：證明還在簽，案件留在退租中等它走完', async () => {
    const { seed, certId, mandateCaseId } = await signingMoveOutCertificate();
    await terminate(mandateCaseId);
    expect(await stateOf(seed, certId)).toEqual({ case: 'move_out', certificate: 'signing', lapse: null });
    expect(await inOrg(kit.orgB, `SELECT org.lock_handled_case($1, $2) IS NOT NULL AS mine`, [kit.orgB, seed.caseId])).toEqual([{ mine: true }]);
  });

  it.each(Object.entries(LAPSES))('%s：案件當下進入結算，屋主不必等每日對帳就結得了案', async (_name, { act, lapse }) => {
    const { seed, certId, mandateCaseId } = await signingMoveOutCertificate();
    await terminate(mandateCaseId);

    asOwner();
    const res = await act(seed, certId);
    expect({ status: res.status, body: await json(res) }).toMatchObject({ status: 200 });
    // 沒有跑每日排程
    expect(await stateOf(seed, certId)).toEqual({ case: 'settling', certificate: 'lapsed', lapse });

    const settled = await postSettlement(jsonReq({ settledOn: day(0), note: '結清', unsettledReason: '押金另行返還' }), ids(seed.caseId));
    expect({ status: settled.status, body: await json(settled) }).toMatchObject({ status: 201, body: { data: { state: 'closed' } } });
  });

  it('推進只寫一次：之後的每日對帳不再寫案件事件', async () => {
    const { seed, certId, mandateCaseId } = await signingMoveOutCertificate();
    await terminate(mandateCaseId);
    asOwner();
    expect((await postVoid(jsonReq(), certCtx(seed, certId))).status).toBe(200);
    const events = () =>
      kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        const { rows } = await db.query(`SELECT type, from_state, to_state FROM org.case_events WHERE case_id = $1 AND to_state = 'settling'`, [seed.caseId]);
        await db.query(`SELECT set_config('app.org_id', '', false)`);
        return rows;
      });
    const once = await events();
    expect(once).toEqual([{ type: 'move_out_inspection_completed', from_state: 'move_out', to_state: 'settling' }]);
    await runDailyTimers();
    expect(await events()).toEqual(once);
  });
});

describe('業者仍經手的案件不變', () => {
  it.each(Object.entries(LAPSES))('%s：證明失效後案件留在退租中，要重新產出點交證明', async (_name, { act, lapse }) => {
    const { seed, certId } = await signingMoveOutCertificate();
    asPractice();
    expect((await act(seed, certId)).status).toBe(200);
    expect(await stateOf(seed, certId)).toEqual({ case: 'move_out', certificate: 'lapsed', lapse });
  });
});
