import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { seedCertificateCase, type CertificateCaseSeed } from '@/lib/inspection-certificates/test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { certificateSubject, signing } from '@/lib/signing-module';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createContract } from '../contracts/route';
import { GET as getOptions } from './[id]/inspections/[inspectionId]/certificates/[certId]/practitioner-options/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postOnSite } from './[id]/inspections/[inspectionId]/on-site-confirm/route';

// 租賃代管案件的點交證明（MIL-138 畫面段，補段二留言要求的 route 測試）。
// 段二當時業者的路徑被 no_mandate_link 擋下；MIL-212 資料段二併入後，委託生效且範圍含點交時，業者員工代屋主操作。
// 租賃代管案件的合約沒有專任管理人員席位，所以送簽前檢查一定列出「尚未指派」，要由畫面選人（practitioner-options）。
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

const WANG = newUlid();
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const listCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });

const asPractice = () =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

/** 租賃代管案件的專任管理人員：登錄裡的陳怡君（租賃住宅管理人員，專任）。 */
const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: null };

/**
 * 業者備好、一份委託生效（屋主是王先生），業者在受託的單位上建租賃代管案件（走 POST /api/contracts），
 * 案件推到 active、合約推到 completed，再補上承租人與一筆已確認的入住點交。
 */
async function seedManaged(scopes: string[], record: 'pending' | 'confirmed' = 'confirmed'): Promise<CertificateCaseSeed> {
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]);
  });
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'lease', property_id: granted.propertyId }));
  const body = await json(res);
  expect({ status: res.status, body }).toMatchObject({ status: 201 });
  const { id: contractId, case_id: caseId } = body.data as { id: string; case_id: string };
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]);
    await db.query(
      `UPDATE org.contracts SET status = 'completed', fields = fields || '{"equipmentAnnex":[{"movableId":"01MVB0000000000000BHVEJFKE","provider":"host","name":"冷氣","quantity":1,"repair":"landlord","note":""}]}'::jsonb WHERE id = $1`,
      [contractId],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return seedCertificateCase(kit, { variant: 'managed', record, existing: { caseId, contractId } });
}

const generate = async (seed: CertificateCaseSeed) => {
  asPractice();
  const res = await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
  expect({ status: res.status }).toEqual({ status: 201 });
  return (await json(res)).data.id as string;
};
const check = (seed: CertificateCaseSeed, certId: string, body?: unknown) => postCheck(jsonReq('POST', body), certCtx(seed.caseId, seed.recordId, certId));

describe('租賃代管案件：業者代屋主產出與送簽點交證明', () => {
  it('範圍含點交：能產出。合約沒有專任管理人員席位，送簽前檢查列出「尚未指派」', async () => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    const body = (await json(await check(seed, id))).data;
    expect(body.ok).toBe(false);
    expect(body.reasons.map((r: { code: string }) => r.code)).toEqual(['practitioner_not_assigned']);
  });

  it('候選清單：席位是案件受託人的專任管理人員，沒有當事人簽署人欄，沒有 email', async () => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    const res = await getOptions(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, id));
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ available: true });
    expect(data.seats).toHaveLength(1);
    expect(data.seats[0]).toMatchObject({ ruleId: 'handover_certificate.managed.practitioner', partyRole: null, licenseKind: 'management' });
    const beichen = data.seats[0].entities.find((e: { id: string }) => e.id === 'org-pe-beichen');
    expect(beichen.practitioners.map((p: { id: string }) => p.id)).toContain('pr-chen');
    expect(JSON.stringify(data)).not.toContain('@');
  });

  it('選了專任管理人員：檢查通過，簽署順序是承租人、出租人（屋主）、專任管理人員，送簽後進入簽署中', async () => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    const checked = (await json(await check(seed, id, { practitioner: CHEN }))).data;
    expect(checked).toMatchObject({ ok: true, sendable: true, reasons: [] });
    expect(checked.signers).toEqual([
      { role: 'party_b', title: '承租人', name: '王大同' },
      // 出租人是屋主送件核對過的姓名（#1286，test-kit 預設），不是帳號的顯示名稱
      { role: 'party_a', title: '出租人', name: '王大明' },
      { role: 'practitioner', title: '執業人員', name: '陳怡君' },
    ]);
    const sent = await postSend(jsonReq('POST', { practitioner: CHEN }), certCtx(seed.caseId, seed.recordId, id));
    expect(sent.status).toBe(200);
    expect(await json(sent)).toEqual({ data: { id, mock: true, notices: [] } });
    const progress = (await signing.getProgress(certificateSubject(id)))!;
    expect(progress.signers.map((s) => s.role)).toEqual(['party_b', 'party_a', 'practitioner']);
  });

  it('沒有選人就送簽：400 加原因清單，不建立簽署任務', async () => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    const res = await postSend(jsonReq('POST', {}), certCtx(seed.caseId, seed.recordId, id));
    expect(res.status).toBe(400);
    expect((await json(res)).reasons.map((r: { code: string }) => r.code)).toEqual(['practitioner_not_assigned']);
    expect(await signing.getProgress(certificateSubject(id))).toBeNull();
  });

  it('委託範圍不含點交：產出、檢查、候選清單都被擋下，回應與案件不存在逐位元相同', async () => {
    const seed = await seedManaged(['repair', 'rent_collection']);
    asPractice();
    const missing = newUlid();
    expect(await snap(await postGenerate(jsonReq('POST'), listCtx(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
    expect(await snap(await getOptions(jsonReq('GET'), certCtx(seed.caseId, seed.recordId, missing)))).toEqual(NOT_FOUND);
    expect(await snap(await check(seed, missing))).toEqual(NOT_FOUND);
  });
});

describe('租賃代管案件：業者代屋主記錄現場確認（R6）', () => {
  it('委託範圍含點交：業者記錄後紀錄進入已確認，確認列記方式 on_site，記錄的人是業者的成員', async () => {
    const seed = await seedManaged(['handover'], 'pending');
    asPractice();
    const res = await postOnSite(jsonReq('POST'), listCtx(seed.caseId, seed.recordId));
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toMatchObject({ completed: true, caseAdvanced: false });
    expect(data.view.confirmations[0]).toMatchObject({ method: 'on_site' });
  });

  it('委託範圍不含點交：不能記錄，回應與案件不存在逐位元相同，紀錄不變', async () => {
    const seed = await seedManaged(['repair', 'rent_collection'], 'pending');
    asPractice();
    expect(await snap(await postOnSite(jsonReq('POST'), listCtx(seed.caseId, seed.recordId)))).toEqual(NOT_FOUND);
  });
});
