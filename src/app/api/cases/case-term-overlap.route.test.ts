import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrCreateParty, insertCaseMember } from '@/lib/case-store';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { addDays } from '@/lib/contracts/renewal-draft';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/test-tx';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { MIGRATIONS_DIR } from '@/lib/pg/test-harness';
import { newUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as postSend } from '../contracts/[id]/send/route';
import { POST as postVoid } from '../contracts/[id]/void/route';
import { createTaskHook } from '../contracts/create-task-hook-test-kit';
import { deliverDraft } from '../contracts/review-delivery-test-kit';
import { POST as postContract } from '../contracts/route';
import { checkThenSend } from '../contracts/send-check-test-kit';
import { POST as mockAdvance } from '../mock/advance/route';
import { POST as postSublet } from '../properties/[id]/sublet-units/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { POST as postAbandon } from './[id]/abandon/route';
import { POST as postDeem } from './[id]/inspections/[inspectionId]/deem-complete/route';
import { POST as postNotice } from './[id]/inspections/[inspectionId]/demand-notices/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as submitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postInspection } from './[id]/inspections/route';
import { POST as cancelMoveOut } from './[id]/move-out/cancel/route';
import { POST as startMoveOut } from './[id]/move-out/route';
import { POST as postRenewal } from './[id]/renewal/route';
import { GET as getCase } from './[id]/route';

// 同一個單位的租約或轉租期間重疊時，送簽前擋下（#1605，規格 #1585「期間重疊」，與 #1260 留言 8058661090）。
// 接縫是 GET /api/contracts/[id]/send-check、POST /api/contracts/[id]/send（checkThenSend 斷言兩者一致）與退租的 route。
// 甲組織（kit.orgA）是出租人或包租業者。佔著期間的那一件用 activateCase 直接寫成生效中，被擋的那一件一律走 route。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-term-overlap-')) };
});
vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('../contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);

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
const inspectionCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const req = (method: string, body?: unknown) => new NextRequest('http://localhost/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
const ok = async (res: Response, status = 200) => {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await json(res)).data;
};
const ownerSql = (sql: string, params: unknown[] = []) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      return (await db.query(sql, params)).rows as Record<string, unknown>[];
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const TODAY = taipeiDateOf(new Date());
const day = (offset: number) => addDays(TODAY, offset);
interface Term {
  startDate: string;
  endDate: string;
}
const term = (from: number, to: number): Term => ({ startDate: day(from), endDate: day(to) });
interface Draft {
  id: string;
  case_id: string;
}

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const PARTIES = { landlordName: '林房東', landlordEmail: 'landlord@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com' };

/** 擋下的說明。who 是「整戶」或「分租單位「301」」，noun 是「租約」或「轉租」。 */
const overlapMessage = (who: string, noun: string, start: string, end: string) => `這個物件的${who}在 ${start} 到 ${end} 已經有${noun}，期間不得重疊`;

async function splitRoom(propertyId: string, label: string): Promise<string> {
  return (await ok(await postSublet(req('POST', { label, confirmed: true }), ctx(propertyId)), 201)).id as string;
}
const createDraft = async (propertyId: string, kind: 'lease' | 'sublease'): Promise<Draft> => ok(await postContract(req('POST', { property_id: propertyId, case_kind: kind })), 201);

/** 填好、選線上簽署並記交付日的草稿，可以送簽。 */
async function readyLease(propertyId: string, t: Term): Promise<Draft> {
  const draft = await createDraft(propertyId, 'lease');
  await ok(await putContract(req('PUT', { fields: { ...PARTIES, ...t, rent: 21000 }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(draft.id)));
  await deliverDraft(draft.id);
  return draft;
}
/** 生效中的租約，承租人是案件成員。回傳案件編號與承租人。 */
async function activeLease(propertyId: string, t: Term): Promise<{ caseId: string; contractId: string; lessee: string }> {
  const draft = await createDraft(propertyId, 'lease');
  await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [draft.id, JSON.stringify({ ...PARTIES, rent: 21000, deposit: 42000, ...t })]);
  const lessee = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
    const partyId = await findOrCreateParty(tx, PARTIES.tenantEmail, PARTIES.tenantName);
    await insertCaseMember(tx, draft.case_id, { partyId, relation: 'lessee' }, new Date());
    return partyId;
  });
  await activateCase(kit, kit.orgA, draft.case_id, t);
  return { caseId: draft.case_id, contractId: draft.id, lessee };
}

/** 檢查與送簽都被擋下，說明相同，而且沒有建立簽署任務、合約仍是草稿。 */
async function expectBlocked(contractId: string, message: string, blockedBy: 'whole_unit' | 'sublet_unit'): Promise<void> {
  const { res, check } = await checkThenSend(contractId);
  expect(check.reasons.filter((r) => r.code === 'term_overlap').map((r) => r.message)).toEqual([message]);
  expect(res.status).toBe(409);
  expect(await json(res)).toMatchObject({ error: message, code: 'term_overlap', blocked_by: blockedBy });
  expect(await ownerSql('SELECT status FROM org.contracts WHERE id = $1', [contractId])).toEqual([{ status: 'draft' }]);
  await expectNotStarted(contractId);
}
const signTasksOf = async (contractId: string) => (await ownerSql(`SELECT 1 FROM org.sign_tasks WHERE subject_id = $1`, [contractId])).length;
/** 沒有走到簽署服務商：建立任務之前一定先寫一列送出佇列（已提交，失敗也留著），一列都沒有才算在建立任務之前擋下。 */
async function expectNotStarted(contractId: string): Promise<void> {
  expect(await signTasksOf(contractId)).toBe(0);
  expect(await ownerSql(`SELECT action, status FROM org.outbox WHERE subject_id = $1`, [contractId])).toEqual([]);
}
async function sendOk(contractId: string): Promise<void> {
  const { res, check } = await checkThenSend(contractId);
  expect(check.reasons).toEqual([]);
  expect(res.status, await res.clone().text()).toBe(200);
}
/** 送簽 contractId，在服務商建立任務的期間執行 during。給 refusal 時，服務商之後拒絕。 */
async function sendWhile(contractId: string, during: () => Promise<void>, refusal?: Error): Promise<Response> {
  let ran = false;
  createTaskHook.during = async () => {
    await during();
    ran = true;
    if (refusal) throw refusal;
  };
  const res = await postSend(req('POST'), ctx(contractId));
  expect(ran, await res.clone().text()).toBe(true);
  return res;
}
/** 取消退租寫的稽核：撤回退租點交，與取消退租本身。 */
const cancelAudits = () =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
    (await tx.query(`SELECT action, object_type, object_id, payload FROM audit.events WHERE action IN ('inspection.withdraw', 'move_out.cancel') ORDER BY seq`)).rows,
  );
const caseStateOf = async (caseId: string) => (await ok(await getCase(req('GET'), ctx(caseId)))).case.state as string;

/** 退租點交送出，承租人確認。確認日是今天。 */
async function submitMoveOut(caseId: string): Promise<string> {
  const view = await ok(await postInspection(req('POST', { kind: 'move_out' }), ctx(caseId)), 201);
  const id = view.record.id as string;
  await ok(await patchInspection(req('PATCH', { inspectedOn: TODAY, meters: { electricity: 1, gas: 1, water: null }, rows: view.record.rows.map((r: { rowNo: number }) => ({ rowNo: r.rowNo, condition: '正常' })) }), inspectionCtx(caseId, id)));
  await ok(await submitInspection(req('POST'), inspectionCtx(caseId, id)));
  return id;
}
async function confirmMoveOut(o: { caseId: string; lessee: string }): Promise<void> {
  const id = await submitMoveOut(o.caseId);
  actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: o.lessee, requestId: 't' });
  await ok(await tenantConfirm(req('POST'), inspectionCtx(o.caseId, id)));
  actAs(kit.orgA);
}

/** 承租人不會同：送出點交、登錄催告，期限過後標記視為完成，案件推進到結算中。 */
async function deemMoveOut(caseId: string): Promise<void> {
  const id = await submitMoveOut(caseId);
  await ok(await postNotice(req('POST', { noticedOn: TODAY, deadlineOn: day(5), method: 'registered_letter', content: '請會同點交' }), inspectionCtx(caseId, id)), 201);
  // 催告的期限過了才能標記。只撥檢查期限用的「今天」，完成的時間仍是現在
  await kit.asOwner((db) => db.exec(`CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + 6 $$`));
  await ok(await postDeem(req('POST'), inspectionCtx(caseId, id)));
}

describe('租賃：期間重疊在送簽前擋下', () => {
  const property = () => createPropertyAt(kit, 'verified', { orgId: kit.orgA });

  it('租賃對租賃：同一個整戶，訊息寫重疊的那一段與整戶', async () => {
    const id = await property();
    await activeLease(id, term(-30, 300));
    const next = await readyLease(id, term(200, 500));
    await expectBlocked(next.id, overlapMessage('整戶', '租約', day(200), day(300)), 'whole_unit');
  });

  it('租賃對租賃：同一個分租單位，訊息寫是哪一個分租單位', async () => {
    const id = await property();
    const room = await splitRoom(id, '301');
    await activeLease(room, term(-30, 300));
    const next = await readyLease(room, term(100, 200));
    await expectBlocked(next.id, overlapMessage('分租單位「301」', '租約', day(100), day(200)), 'sublet_unit');
  });

  it('整戶對分租：分租單位先有租約，整戶送簽擋下', async () => {
    const id = await property();
    const room = await splitRoom(id, '301');
    await activeLease(room, term(-30, 300));
    const whole = await readyLease(id, term(300, 600));
    await expectBlocked(whole.id, overlapMessage('分租單位「301」', '租約', day(300), day(300)), 'sublet_unit');
  });

  it('分租對整戶：整戶先有租約，分租單位送簽擋下', async () => {
    const id = await property();
    const room = await splitRoom(id, '301');
    await activeLease(id, term(-30, 300));
    const lease = await readyLease(room, term(10, 400));
    await expectBlocked(lease.id, overlapMessage('整戶', '租約', day(10), day(300)), 'whole_unit');
  });

  it('舊約對新約：續約的起日落在舊約期間內，擋下的原因也列出重疊的期間', async () => {
    const old = await activeLease(await property(), term(-300, 30));
    const renewal = await ok(await postRenewal(req('POST'), ctx(old.caseId)), 201);
    await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb, signing_method = 'online' WHERE id = $1`, [renewal.contract_id, JSON.stringify(term(20, 400))]);
    const { res, check } = await checkThenSend(renewal.contract_id, 'online');
    expect(check.reasons.filter((r) => r.code === 'term_overlap').map((r) => r.message)).toEqual([overlapMessage('整戶', '租約', day(20), day(30))]);
    expect(res.status).toBeGreaterThanOrEqual(400);
    await expectNotStarted(renewal.contract_id);
  });

  it('接在隔天能送簽', async () => {
    const id = await property();
    await activeLease(id, term(-30, 300));
    await sendOk((await readyLease(id, term(301, 600))).id);
  });

  it('續約接在舊約隔天能送簽', async () => {
    const old = await activeLease(await property(), term(-300, 30));
    const renewal = await ok(await postRenewal(req('POST'), ctx(old.caseId)), 201);
    const fields = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [renewal.contract_id]))[0]!.fields;
    await ok(await putContract(req('PUT', { fields, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(renewal.contract_id)));
    await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb WHERE id = $1`, [renewal.contract_id, JSON.stringify(term(31, 395))]);
    await deliverDraft(renewal.contract_id);
    await sendOk(renewal.contract_id);
  });

  it('草稿不佔期間，先送簽的那一件成功，另一件之後才被擋下', async () => {
    const id = await property();
    const first = await readyLease(id, term(10, 300));
    const second = await readyLease(id, term(10, 300));
    await sendOk(first.id);
    await expectBlocked(second.id, overlapMessage('整戶', '租約', day(10), day(300)), 'whole_unit');
  });

  it('兩個分租單位彼此不擋', async () => {
    const id = await property();
    await activeLease(await splitRoom(id, '301'), term(-30, 300));
    await sendOk((await readyLease(await splitRoom(id, '302'), term(-30, 300))).id);
  });
});

describe('租賃：另一件正在送簽處理中（#1639）', () => {
  it('整戶與分租單位：檢查與送簽都擋下，說明和已經佔著時是同一句；先到的不受影響', async () => {
    const id = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const room = await splitRoom(id, '301');
    const first = await readyLease(room, term(10, 300));
    const second = await readyLease(id, term(300, 600));
    const message = overlapMessage('分租單位「301」', '租約', day(300), day(300));
    expect((await sendWhile(first.id, () => expectBlocked(second.id, message, 'sublet_unit'))).status).toBe(200);
    await expectBlocked(second.id, message, 'sublet_unit');
  });

  it('先到的被服務商拒絕：後到的檢查通過，能送簽', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const first = await readyLease(id, term(10, 300));
    const second = await readyLease(id, term(10, 300));
    const res = await sendWhile(first.id, () => expectBlocked(second.id, overlapMessage('整戶', '租約', day(10), day(300)), 'whole_unit'), new Error('服務商拒絕'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    vi.restoreAllMocks();
    await sendOk(second.id);
  });
});

describe('轉租：業者送簽前就擋下', () => {
  const WANG = newUlid();
  const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

  /** 整戶的包租已生效，附件二的範圍是「全部」，之後分出兩間。 */
  async function masterLeased(): Promise<{ whole: string; room: string; room2: string }> {
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    asPractice();
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG });
    const master = (await ok(await postContract(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId })), 201)) as Draft;
    const consent = newUlid();
    const fieldValues = { units: [{ address: '地址', scope: 'whole', partLocation: '', ...term(-365, 1095), earlyTermination: true }] };
    await ownerSql(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', $4::jsonb)`, [consent, kit.orgA, master.case_id, JSON.stringify(fieldValues)]);
    await ownerSql(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [consent]);
    await ownerSql(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [consent]);
    await activateCase(kit, kit.orgA, master.case_id, term(-365, 1095));
    return { whole: g.propertyId, room: await splitRoom(g.propertyId, '301'), room2: await splitRoom(g.propertyId, '302') };
  }
  /** 欄位填齊、選線上簽署的轉租草稿。業者與執業人員的席位沒有指派，所以清單可能另有原因，但期間重疊排在它們前面。 */
  async function subleaseDraft(propertyId: string, t: Term): Promise<Draft> {
    const draft = await createDraft(propertyId, 'sublease');
    await ownerSql(`UPDATE org.contracts SET fields = fields || $2::jsonb, signing_method = 'online' WHERE id = $1`, [draft.id, JSON.stringify({ tenantName: '李小姐', tenantEmail: 'miss-li@example.com', rent: 20000, deposit: 40000, payDay: 5, ...t })]);
    return draft;
  }
  async function activeSublease(propertyId: string, t: Term): Promise<void> {
    await activateCase(kit, kit.orgA, (await subleaseDraft(propertyId, t)).case_id, t);
  }
  /** 檢查列出重疊，送簽被擋、沒有走到簽署服務商。席位沒指派，送簽先回那個原因；資料齊全時回 409 同一句、照舊能送簽，在 master-lease-practice-flow.route.test.ts。 */
  async function expectSubleaseBlocked(contractId: string, message: string): Promise<void> {
    const { res, check } = await checkThenSend(contractId);
    expect(check.reasons.filter((r) => r.code === 'term_overlap').map((r) => r.message)).toEqual([message]);
    expect(res.status).toBeGreaterThanOrEqual(400);
    await expectNotStarted(contractId);
  }
  const overlapCodes = async (contractId: string) => (await checkThenSend(contractId)).check.reasons.filter((r) => r.code === 'term_overlap');

  it('轉租對轉租：同一個單位擋下', async () => {
    const m = await masterLeased();
    await activeSublease(m.whole, term(-30, 300));
    await expectSubleaseBlocked((await subleaseDraft(m.whole, term(200, 500))).id, overlapMessage('整戶', '轉租', day(200), day(300)));
  });

  it('整戶的轉租先佔著：分租單位送簽擋下，說整戶佔著', async () => {
    const m = await masterLeased();
    await activeSublease(m.whole, term(-30, 300));
    await expectSubleaseBlocked((await subleaseDraft(m.room, term(300, 500))).id, overlapMessage('整戶', '轉租', day(300), day(300)));
  });

  it('分租單位的轉租先佔著：整戶送簽擋下，說是哪一個分租單位', async () => {
    const m = await masterLeased();
    await activeSublease(m.room, term(-30, 300));
    await expectSubleaseBlocked((await subleaseDraft(m.whole, term(100, 500))).id, overlapMessage('分租單位「301」', '轉租', day(100), day(300)));
  });

  it('接在隔天、分租單位彼此之間：不擋', async () => {
    const m = await masterLeased();
    await activeSublease(m.room, term(-30, 300));
    expect(await overlapCodes((await subleaseDraft(m.whole, term(301, 500))).id)).toEqual([]);
    expect(await overlapCodes((await subleaseDraft(m.room2, term(-30, 300))).id)).toEqual([]);
  });
});

describe('期間的終點：租期迄日、終止日、退租點交完成日，取最早的一天', () => {
  const earlyEnd = (terminationDate: string) => ({ endReason: 'early_termination', terminationDate, reason: '工作調動' });
  async function occupied(): Promise<{ propertyId: string; caseId: string; contractId: string; lessee: string }> {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    return { propertyId, ...(await activeLease(propertyId, term(-30, 300))) };
  }

  it('提前終止：終止日當天仍佔著，隔天起能送簽', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    await expectBlocked((await readyLease(o.propertyId, term(60, 400))).id, overlapMessage('整戶', '租約', day(60), day(60)), 'whole_unit');
    await sendOk((await readyLease(o.propertyId, term(61, 400))).id);
  });

  it('退租點交完成日早於終止日：以點交完成日為準，隔天起能送簽', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    await confirmMoveOut(o);
    await expectBlocked((await readyLease(o.propertyId, term(0, 400))).id, overlapMessage('整戶', '租約', day(0), day(0)), 'whole_unit');
    await sendOk((await readyLease(o.propertyId, term(1, 400))).id);
  });

  it('到期退租、點交還沒完成：終點仍是租期迄日', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(o.caseId)));
    await expectBlocked((await readyLease(o.propertyId, term(61, 400))).id, overlapMessage('整戶', '租約', day(61), day(300)), 'whole_unit');
  });

  it('點交完成日早於起租日：不佔期間，也沒有系統錯誤', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const o = { propertyId, ...(await activeLease(propertyId, term(30, 300))) };
    await ok(await startMoveOut(req('POST'), ctx(o.caseId)));
    await confirmMoveOut(o);
    expect(await caseStateOf(o.caseId)).toBe('settling');
    await sendOk((await readyLease(o.propertyId, term(30, 300))).id);
  });

  it('取消退租：延後的那一段已有另一份簽署中的契約時擋下，同一句說明，案件與退租點交都不變', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    const inspectionId = await submitMoveOut(o.caseId);
    await sendOk((await readyLease(o.propertyId, term(61, 400))).id);

    const res = await cancelMoveOut(req('POST'), ctx(o.caseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: overlapMessage('整戶', '租約', day(61), day(300)), code: 'term_overlap', blocked_by: 'whole_unit' });
    expect(await caseStateOf(o.caseId)).toBe('move_out');
    expect(await ownerSql('SELECT state FROM org.inspection_records WHERE id = $1', [inspectionId])).toEqual([{ state: 'pending_lessee_confirmation' }]);
    // 整個交易回滾，沒有留下撤回或取消的稽核
    expect(await cancelAudits()).toEqual([]);
  });

  it('取消退租：延後的那一段正由別的契約送簽處理中時擋下，同一句說明，案件不變；那次送簽失敗之後能取消', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const o = await occupied();
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    const next = await readyLease(o.propertyId, term(61, 400));
    const cancelBlocked = async () => {
      const res = await cancelMoveOut(req('POST'), ctx(o.caseId));
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: overlapMessage('整戶', '租約', day(61), day(300)), code: 'term_overlap', blocked_by: 'whole_unit' });
      expect(await caseStateOf(o.caseId)).toBe('move_out');
      expect(await cancelAudits()).toEqual([]);
    };
    expect((await sendWhile(next.id, cancelBlocked, new Error('服務商拒絕'))).status).toBe(502);
    vi.restoreAllMocks();
    expect(await ok(await cancelMoveOut(req('POST'), ctx(o.caseId)))).toEqual({ state: 'active' });
  });

  it('取消退租：和送簽相同，拿到物件的鎖之後才寫稽核（順序相反時兩邊會互等）；撤回與取消各記一筆', async () => {
    const o = await occupied();
    const next = await readyLease(o.propertyId, term(301, 400));
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    const inspectionId = await submitMoveOut(o.caseId);
    // 寫稽核會握住組織的稽核鏈。記下每一筆稽核寫入的當下，這個交易有沒有握著物件的鎖（pg_advisory_xact_lock）
    // 稽核表不屬於 app_owner，所以用測試庫的管理者裝這個記錄
    const asSuperuser = <T,>(fn: Parameters<typeof kit.asOwner<T>>[0]) =>
      kit.asOwner(async (db) => {
        await db.exec('RESET ROLE');
        return fn(db);
      });
    await asSuperuser((db) =>
      db.exec(`
        CREATE TABLE public.test_lock_log (n serial, action text, property_locked boolean);
        CREATE FUNCTION public.test_log_lock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
          INSERT INTO public.test_lock_log (action, property_locked) VALUES (NEW.action, EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory'));
          RETURN NULL;
        END $$;
        CREATE TRIGGER test_log_lock AFTER INSERT ON audit.events FOR EACH ROW EXECUTE FUNCTION public.test_log_lock();`),
    );
    const takeLog = () =>
      asSuperuser(async (db) => (await db.query<{ action: string; property_locked: boolean }>('WITH d AS (DELETE FROM public.test_lock_log RETURNING *) SELECT action, property_locked FROM d ORDER BY n')).rows);

    await ok(await cancelMoveOut(req('POST'), ctx(o.caseId)));
    expect(await takeLog()).toEqual([{ action: 'inspection.withdraw', property_locked: true }, { action: 'move_out.cancel', property_locked: true }]);
    expect(await cancelAudits()).toEqual([
      { action: 'inspection.withdraw', object_type: 'inspection', object_id: inspectionId, payload: { caseId: o.caseId } },
      { action: 'move_out.cancel', object_type: 'case', object_id: o.caseId, payload: { caseId: o.caseId } },
    ]);

    await sendOk(next.id);
    const sent = await takeLog();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((r) => !r.property_locked)).toEqual([]);
  });

  it('退租點交視為完成：以標記視為完成的那一天為準，隔天起能送簽', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(o.caseId)));
    await deemMoveOut(o.caseId);
    await expectBlocked((await readyLease(o.propertyId, term(0, 400))).id, overlapMessage('整戶', '租約', day(0), day(0)), 'whole_unit');
    await sendOk((await readyLease(o.propertyId, term(1, 400))).id);
  });

  it('規則上線前就完成的退租點交：部署時補上完成日，隔天起能送簽', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(o.caseId)));
    await kit.asOwner((db) => db.query('ALTER TABLE org.inspection_records DISABLE TRIGGER inspection_records_mirror_handed_back'));
    await confirmMoveOut(o);
    await kit.asOwner((db) => db.query('ALTER TABLE org.inspection_records ENABLE TRIGGER inspection_records_mirror_handed_back'));
    const next = await readyLease(o.propertyId, term(1, 400));
    await expectBlocked(next.id, overlapMessage('整戶', '租約', day(1), day(300)), 'whole_unit');
    await kit.asOwner((db) => db.exec(readFileSync(path.join(MIGRATIONS_DIR, '0515_case_term_overlap_backfill.sql'), 'utf8')));
    await sendOk(next.id);
  });

  it('取消退租：延後的那一段沒有別的契約時照常取消，期間回到租期迄日', async () => {
    const o = await occupied();
    await ok(await startMoveOut(req('POST', earlyEnd(day(60))), ctx(o.caseId)));
    await ok(await cancelMoveOut(req('POST'), ctx(o.caseId)));
    expect(await caseStateOf(o.caseId)).toBe('active');
    await expectBlocked((await readyLease(o.propertyId, term(61, 400))).id, overlapMessage('整戶', '租約', day(61), day(300)), 'whole_unit');
  });
});

describe('原租約已到期、房子還沒點交歸還（#1705）', () => {
  const holdover = (who: string) => `這個物件的${who}，原租約已到期或終止，房子還沒點交歸還，不能再簽給別人。原租約完成退租點交，或登錄催告後推進到結算中，才能送簽。同一位承租人續約而換了 Email 時，請先在原租約的案件更正 Email`;
  /** 昨天到期的生效中租約。 */
  async function expired(): Promise<{ propertyId: string; caseId: string; contractId: string; lessee: string }> {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    return { propertyId, ...(await activeLease(propertyId, term(-366, -1))) };
  }
  /** 填好、可以送簽的草稿，承租人是另一位。 */
  async function otherTenant(propertyId: string): Promise<Draft> {
    const draft = await createDraft(propertyId, 'lease');
    await ok(await putContract(req('PUT', { fields: { ...PARTIES, tenantName: '陳新客', tenantEmail: 'new-tenant@example.com', ...term(10, 375), rent: 21000 }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(draft.id)));
    await deliverDraft(draft.id);
    return draft;
  }

  it('生效中與退租中都擋下，回 409 與看得懂的說明；承租人確認退租點交後能送簽', async () => {
    const o = await expired();
    const next = await otherTenant(o.propertyId);
    await expectBlocked(next.id, holdover('整戶'), 'whole_unit');
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(o.caseId)));
    await expectBlocked(next.id, holdover('整戶'), 'whole_unit');
    await confirmMoveOut(o);
    await sendOk(next.id);
  });

  it('出租人離開且原租約到期未歸還：放棄前說明限制，重建後原承租人能續租，換人要先點交', async () => {
    const old = await expired();
    const renewal = await ok(await postRenewal(req('POST'), ctx(old.caseId)), 201);
    await ok(await putContract(req('PUT', { fields: term(0, 364), signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(renewal.contract_id)));
    await deliverDraft(renewal.contract_id);

    const colleague = { kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: newUlid(), partyId: newUlid(), role: 'admin', requestId: 't' } as const;
    await ownerSql('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [kit.orgA, TEST_USER_ID]);
    actAsContext(colleague);
    const { check, res } = await checkThenSend(renewal.contract_id);
    const message = '出租人已離開組織，重新加入後可沿用這份草稿。若要放棄案件再從物件重建，先確認上一份租約的房子是否已歸還，租約到期未歸還時，換承租人請先完成退租點交，同一組織與原承租人續租免做退租點交。';
    expect(check.reasons).toContainEqual(expect.objectContaining({ code: 'lessor_left', message }));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'lessor_left', error: message });
    await expectNotStarted(renewal.contract_id);
    await ok(await postAbandon(req('POST'), ctx(renewal.case_id)));

    const sameTenant = await readyLease(old.propertyId, term(10, 375));
    await sendOk(sameTenant.id);
    await ok(await postVoid(req('POST', { reason: '結束原承租人的送簽情境' }), ctx(sameTenant.id)));

    const newTenant = await otherTenant(old.propertyId);
    await expectBlocked(newTenant.id, holdover('整戶'), 'whole_unit');
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(old.caseId)));
    await confirmMoveOut(old);
    actAsContext(colleague);
    expect(await caseStateOf(old.caseId)).toBe('settling');
    await sendOk(newTenant.id);
  });

  it('登錄催告後推進到結算中，能送簽', async () => {
    const o = await expired();
    const next = await otherTenant(o.propertyId);
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(o.caseId)));
    await deemMoveOut(o.caseId);
    expect(await caseStateOf(o.caseId)).toBe('settling');
    await sendOk(next.id);
  });

  it('屋主自租的續約在到期後才送簽，不被自己的舊約擋下', async () => {
    const o = await expired();
    const renewal = await ok(await postRenewal(req('POST'), ctx(o.caseId)), 201);
    const fields = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [renewal.contract_id]))[0]!.fields;
    await ok(await putContract(req('PUT', { fields: { ...(fields as object), ...term(0, 364) }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(renewal.contract_id)));
    await deliverDraft(renewal.contract_id);
    await sendOk(renewal.contract_id);
  });

  it('屋主自租的續約換了 Email：只列「先更正 Email」，不同時叫屋主去做退租點交', async () => {
    const o = await expired();
    const renewal = await ok(await postRenewal(req('POST'), ctx(o.caseId)), 201);
    const fields = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [renewal.contract_id]))[0]!.fields;
    await ok(await putContract(req('PUT', { fields: { ...(fields as object), ...term(0, 364), tenantEmail: 'changed@example.com' }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(renewal.contract_id)));
    await deliverDraft(renewal.contract_id);
    const { res, check } = await checkThenSend(renewal.contract_id);
    expect(check.reasons.map((r) => r.code)).toEqual(['renewal_lessee_changed']);
    expect(res.status).toBe(409);
  });

  it('續約換了 Email，同時有別家業者的包租還沒歸還（#1710）：兩個原因都列出，不把包租藏起來', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const [{ rental_unit_id: unitId }] = await ownerSql('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
    await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, (tx) =>
      tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title, rental_unit_id, term_start, term_end) VALUES ($1, $2, 'master_lease', 'active', '包租', $3, $4, $5)`, [newUlid(), kit.orgB, unitId, day(-800), day(-400)]),
    );
    // 規則上線前就簽好的租約：關掉守衛寫入
    await kit.asOwner((db) => db.query('ALTER TABLE registry.case_terms DISABLE TRIGGER case_terms_no_overlap'));
    const o = await activeLease(propertyId, term(-300, 20));
    await kit.asOwner((db) => db.query('ALTER TABLE registry.case_terms ENABLE TRIGGER case_terms_no_overlap'));
    const renewal = await ok(await postRenewal(req('POST'), ctx(o.caseId)), 201);
    const fields = (await ownerSql('SELECT fields FROM org.contracts WHERE id = $1', [renewal.contract_id]))[0]!.fields;
    await ok(await putContract(req('PUT', { fields: { ...(fields as object), ...term(21, 385), tenantEmail: 'changed@example.com' }, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(renewal.contract_id)));
    await deliverDraft(renewal.contract_id);
    const { check } = await checkThenSend(renewal.contract_id);
    expect(check.reasons.map((r) => r.code).sort()).toEqual(['renewal_lessee_changed', 'term_overlap']);
    expect(check.reasons.find((r) => r.code === 'term_overlap')!.message).toMatch(/^這個物件的整戶，原包租已到期或終止/);
  });

  it('規則上線前的承租人：補資料之後認得出同一位；補資料能重跑，不改案件', async () => {
    const o = await expired();
    const same = await readyLease(o.propertyId, term(10, 375));
    await ownerSql('DELETE FROM registry.case_lessee_parties');
    await expectBlocked(same.id, holdover('整戶'), 'whole_unit');
    const before = await ownerSql('SELECT * FROM org.cases ORDER BY id');
    const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0541_case_lessee_mirror_backfill.sql'), 'utf8');
    for (let i = 0; i < 2; i += 1) await kit.asOwner((db) => db.exec(backfill));
    expect(await ownerSql('SELECT * FROM org.cases ORDER BY id')).toEqual(before);
    expect(await ownerSql('SELECT party_id FROM registry.case_lessee_parties WHERE case_id = $1', [o.caseId])).toEqual([{ party_id: o.lessee }]);
    await sendOk(same.id);
  });
});

describe('已經佔著期間的案件只改狀態、資料庫擋下', () => {
  /** 規則上線前就重疊的兩件：關掉守衛寫入第二件。 */
  async function legacyOverlap(fn: () => Promise<void>): Promise<void> {
    await kit.asOwner((db) => db.query('ALTER TABLE registry.case_terms DISABLE TRIGGER case_terms_no_overlap'));
    await fn();
    await kit.asOwner((db) => db.query('ALTER TABLE registry.case_terms ENABLE TRIGGER case_terms_no_overlap'));
  }

  it('既有的重疊：簽完、發起退租、取消到期退租、點交完成進結算都不擋', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const sending = await readyLease(propertyId, term(10, 300));
    await sendOk(sending.id);
    let legacy = { caseId: '', lessee: '' };
    await legacyOverlap(async () => {
      legacy = await activeLease(propertyId, term(-30, 300));
    });
    await ok(await mockAdvance(req('POST', { contract_id: sending.id, event: 'completed' })));
    expect(await caseStateOf(sending.case_id)).toBe('active');
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(sending.case_id)));
    await ok(await cancelMoveOut(req('POST'), ctx(sending.case_id)));
    expect(await caseStateOf(sending.case_id)).toBe('active');
    await ok(await startMoveOut(req('POST', { endReason: 'expiry' }), ctx(legacy.caseId)));
    await confirmMoveOut(legacy);
    expect(await caseStateOf(legacy.caseId)).toBe('settling');
  });

  it('檢查通過之後才被佔走：資料庫擋下時回 409 與檢查相同的說明，合約與案件仍是草稿', async () => {
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    await activeLease(propertyId, term(-30, 300));
    const next = await readyLease(propertyId, term(200, 500));
    // 模擬檢查的當下還沒有重疊：檢查函式回空值，只剩資料庫的守衛
    await kit.asOwner((db) => db.exec(`CREATE OR REPLACE FUNCTION registry.case_term_overlap(p_case_id text, p_term_start date, p_term_end date) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT NULL::jsonb $$`));
    const res = await postSend(req('POST'), ctx(next.id));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: overlapMessage('整戶', '租約', day(200), day(300)), code: 'term_overlap', blocked_by: 'whole_unit' });
    expect(await ownerSql('SELECT status FROM org.contracts WHERE id = $1', [next.id])).toEqual([{ status: 'draft' }]);
    expect(await caseStateOf(next.case_id)).toBe('draft');
  });
});
