import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { seedCertificateCase, type CertificateCaseSeed } from '@/lib/inspection-certificates/test-kit';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createContract } from '../contracts/route';
import { GET as getOptions } from './[id]/inspections/[inspectionId]/certificates/[certId]/practitioner-options/route';
import { POST as postCheck } from './[id]/inspections/[inspectionId]/certificates/[certId]/check/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { GET as getSignLink } from './[id]/inspections/[inspectionId]/certificates/[certId]/sign-link/route';
import { GET as getSigning } from './[id]/inspections/[inspectionId]/certificates/[certId]/signing/route';
import { POST as postSimulate } from './[id]/inspections/[inspectionId]/certificates/[certId]/simulate/route';
import { POST as postVoid } from './[id]/inspections/[inspectionId]/certificates/[certId]/void/route';
import { GET as getExternal, POST as postExternal } from './[id]/inspections/[inspectionId]/external-completion/route';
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

// 案件狀態不允許時，點交證明的撤回與簽署輔助仍然放行（案件進入結算中之後，簽署中的證明要能處理）。委託結束之後不放行（#1676）。
describe('租賃代管案件：案件已在結算中，點交證明還在簽署中', () => {
  async function signingInSettling(): Promise<{ seed: CertificateCaseSeed; id: string }> {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    expect((await postSend(jsonReq('POST', { practitioner: CHEN }), certCtx(seed.caseId, seed.recordId, id))).status).toBe(200);
    await setState(seed.caseId, 'settling');
    asPractice();
    return { seed, id };
  }
  const query = <T>(sql: string, values: unknown[]) => withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<T>(sql, values)).rows);
  const setState = (caseId: string, state: string) => query(`UPDATE org.cases SET state = $2, state_version = state_version + 1 WHERE id = $1`, [caseId, state]);
  async function endMandate(caseId: string, state: 'terminated' | 'expired' = 'terminated'): Promise<void> {
    const rows = await query<{ id: string }>(`SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [caseId]);
    expect(rows).toHaveLength(1);
    await setState(rows[0].id, state);
  }
  // 用資料表擁有者的身分讀：委託結束之後案件當下由屋主經手（#1594），業者自己的交易讀不到這一列
  const stateOf = (id: string) =>
    kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      try {
        return (await db.query<{ state: string }>('SELECT state FROM org.inspection_certificates WHERE id = $1', [id])).rows[0].state;
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });

  it('委託有效：讀得到簽署進度，能模擬簽署，能撤回', async () => {
    const { seed, id } = await signingInSettling();
    const target = () => certCtx(seed.caseId, seed.recordId, id);
    expect((await getSigning(jsonReq('GET'), target())).status).toBe(200);
    // 模擬的簽署服務商沒有簽署連結，權限通過之後回 409
    expect((await getSignLink(jsonReq('GET'), target())).status).toBe(409);
    expect((await postSimulate(jsonReq('POST', { event: 'signed' }), target())).status).toBe(200);
    expect((await postVoid(jsonReq('POST'), target())).status).toBe(200);
    expect(await stateOf(id)).toBe('lapsed');
  });

  it.each([
    ['終止', 'terminated'],
    ['到期', 'expired'],
  ] as const)('委託%s：簽署進度、簽署連結、模擬簽署與撤回都和案件不存在逐位元相同，證明不變', async (_name, ended) => {
    const { seed, id } = await signingInSettling();
    await endMandate(seed.caseId, ended);
    asPractice();
    const target = () => certCtx(seed.caseId, seed.recordId, id);
    expect(await snap(await getSigning(jsonReq('GET'), target()))).toEqual(NOT_FOUND);
    expect(await snap(await getSignLink(jsonReq('GET'), target()))).toEqual(NOT_FOUND);
    expect(await snap(await postSimulate(jsonReq('POST', { event: 'signed' }), target()))).toEqual(NOT_FOUND);
    expect(await snap(await postVoid(jsonReq('POST'), target()))).toEqual(NOT_FOUND);
    expect(await stateOf(id)).toBe('signing');
  });

  it.each([
    ['有效', null, 'lapsed'],
    ['終止', 'terminated', 'generated'],
    ['到期', 'expired', 'generated'],
  ] as const)('已產出、還沒送簽的證明，委託%s時作廢：委託有效才成立，結束後和案件不存在逐位元相同', async (_name, ended, after) => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    await setState(seed.caseId, 'settling');
    if (ended) await endMandate(seed.caseId, ended);
    asPractice();
    const res = await snap(await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id)));
    expect(res).toEqual(ended ? NOT_FOUND : { status: 200, body: JSON.stringify({ data: { id, state: 'lapsed' } }) });
    expect(await stateOf(id)).toBe(after);
  });

  // 委託仍然有效，但這家業者已經不能代做點交（#1693）
  const UNQUALIFIED = [
    ['委託範圍不含點交', `UPDATE registry.request_mandate_scopes SET scopes = '["repair","rent_collection"]'::jsonb WHERE org_id = $1`],
    ['代管業別失效', `UPDATE registry.practice_licenses SET state = 'lapsed' WHERE kind = 'management' AND entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`],
    [
      '沒有可簽章的專任管理人員',
      `UPDATE registry.practitioner_employments SET state = 'lapsed', ended_on = '2026-02-01' WHERE entity_id IN (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
    ],
  ] as const;
  // 直接改登錄資料，模擬證明送簽之後才發生的變化
  async function disqualify(sql: string): Promise<void> {
    const changed = await kit.asOwner(async (db) => (await db.query(`${sql} RETURNING 1`, [kit.orgA])).rows.length);
    expect(changed).toBeGreaterThan(0);
    asPractice();
  }
  const UNQUALIFIED_BY_STATE = UNQUALIFIED.flatMap(([name, sql]) => (['active', 'move_out', 'settling'] as const).map((state) => [name, state, sql] as const));

  it.each(UNQUALIFIED_BY_STATE)('委託有效但%s，案件是 %s：簽署進度、簽署連結、模擬簽署與撤回都和案件不存在逐位元相同，證明不變', async (_name, state, sql) => {
    const { seed, id } = await signingInSettling();
    await setState(seed.caseId, state);
    await disqualify(sql);
    const target = () => certCtx(seed.caseId, seed.recordId, id);
    expect({
      signing: await snap(await getSigning(jsonReq('GET'), target())),
      signLink: await snap(await getSignLink(jsonReq('GET'), target())),
      simulate: await snap(await postSimulate(jsonReq('POST', { event: 'signed' }), target())),
      void: await snap(await postVoid(jsonReq('POST'), target())),
      state: await stateOf(id),
    }).toEqual({ signing: NOT_FOUND, signLink: NOT_FOUND, simulate: NOT_FOUND, void: NOT_FOUND, state: 'signing' });
  });

  it.each(UNQUALIFIED_BY_STATE)('委託有效但%s，案件是 %s：已產出、還沒送簽的證明不能作廢', async (_name, state, sql) => {
    const seed = await seedManaged(['handover']);
    const id = await generate(seed);
    await setState(seed.caseId, state);
    await disqualify(sql);
    const res = await snap(await postVoid(jsonReq('POST'), certCtx(seed.caseId, seed.recordId, id)));
    expect({ res, state: await stateOf(id) }).toEqual({ res: NOT_FOUND, state: 'generated' });
  });

  it.each(UNQUALIFIED)('委託有效但%s：記錄系統外完成不是代操作，仍說明案件不在退租中', async (_name, sql) => {
    const { seed } = await signingInSettling();
    await disqualify(sql);
    const refused = await postExternal(jsonReq('POST', { completedOn: '2026-12-01', note: '雙方在現場簽了紙本' }), listCtx(seed.caseId, seed.recordId));
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'wrong_state' });
  });

  it('記錄系統外完成：委託有效時說明案件不在退租中，委託終止後和案件不存在相同', async () => {
    const { seed } = await signingInSettling();
    const target = () => listCtx(seed.caseId, seed.recordId);
    const record = () => postExternal(jsonReq('POST', { completedOn: '2026-12-01', note: '雙方在現場簽了紙本' }), target());
    const refused = await record();
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'wrong_state' });
    expect((await json(await getExternal(jsonReq('GET'), target()))).meta).toEqual({ canRecord: false, blocker: 'wrong_state' });

    await endMandate(seed.caseId);
    asPractice();
    expect(await snap(await record())).toEqual(NOT_FOUND);
    // 委託終止之後案件當下由屋主經手（#1594）：業者已經不是經手方，讀取也和案件不存在相同
    expect(await snap(await getExternal(jsonReq('GET'), target()))).toEqual(NOT_FOUND);
  });
});
