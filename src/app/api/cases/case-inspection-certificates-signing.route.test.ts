import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { seedCertificateCase, type CertificateCaseSeed, type CertificateSeedOptions } from '@/lib/inspection-certificates/test-kit';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { GET as getOne } from './[id]/inspections/[inspectionId]/certificates/[certId]/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { GET as getSigning } from './[id]/inspections/[inspectionId]/certificates/[certId]/signing/route';
import { GET as getSignLink } from './[id]/inspections/[inspectionId]/certificates/[certId]/sign-link/route';
import { POST as postSimulate } from './[id]/inspections/[inspectionId]/certificates/[certId]/simulate/route';

// 點交證明送簽之後的簽署輔助（MIL-267）：簽署進度、取得簽署連結、mock 模式的模擬簽署。
// 與合約頁的「取得簽署連結」「模擬 webhook」同一套簽署模組。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-inspection-certificates-signing-')),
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
afterEach(() => vi.restoreAllMocks());

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const listCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });

const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const WANG = { name: '王建國', email: 'wang.jianguo@beichen.example.com' };
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = (orgId: string, partyId = TEST_PARTY_ID, role: OrgRole = 'admin') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId, role, requestId: 't' });

const seedCase = (opts: CertificateSeedOptions = {}) => seedCertificateCase(kit, { variant: 'sublease', landlord: WANG, ...opts });

/** 產出點交證明，回傳證明 ID。 */
async function generated(seed: CertificateCaseSeed): Promise<string> {
  const created = await postGenerate(req('POST'), listCtx(seed.caseId, seed.recordId));
  expect(created.status).toBe(201);
  return (await json(created)).data.id as string;
}

/** 產出並送簽，回傳證明 ID。 */
async function sentCertificate(seed: CertificateCaseSeed): Promise<string> {
  const id = await generated(seed);
  expect((await postSend(req('POST', { practitioner: CHEN }), certCtx(seed.caseId, seed.recordId, id))).status).toBe(200);
  return id;
}

const signingOf = (seed: CertificateCaseSeed, id: string) => getSigning(req('GET'), certCtx(seed.caseId, seed.recordId, id));
const linkOf = (seed: CertificateCaseSeed, id: string) => getSignLink(req('GET'), certCtx(seed.caseId, seed.recordId, id));
const simulate = (seed: CertificateCaseSeed, id: string, body: unknown) => postSimulate(req('POST', body), certCtx(seed.caseId, seed.recordId, id));
const stateOf = async (seed: CertificateCaseSeed, id: string) => (await json(await getOne(req('GET'), certCtx(seed.caseId, seed.recordId, id)))).data.state as string;

describe('GET .../certificates/[certId]/signing：簽署進度與簽署模式', () => {
  it('簽署中：回簽署模式、當前簽署人的角色與姓名、待簽人數', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    const res = await signingOf(seed, id);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { mode: 'mock', currentSigner: { role: 'party_b', name: '王大同' }, pendingCount: 3 } });
  });

  it('尚未送簽：沒有簽署任務，當前簽署人是 null', async () => {
    const seed = await seedCase();
    const id = await generated(seed);
    expect(await json(await signingOf(seed, id))).toEqual({ data: { mode: 'mock', currentSigner: null, pendingCount: 0 } });
  });

  it('不回 email：簽署人的 email 只在取得簽署連結時給', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    expect(JSON.stringify(await json(await signingOf(seed, id)))).not.toContain('@');
  });
});

describe('GET .../certificates/[certId]/sign-link：取得簽署連結', () => {
  it('mock 模式：409 與訊息，與合約的簽署連結相同', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    const res = await linkOf(seed, id);
    expect(res.status).toBe(409);
    expect((await json(res)).error).toEqual(expect.any(String));
  });

  it('向簽署模組要當前簽署人的連結，簽完導回案件頁', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    const spy = vi.spyOn(signing, 'getSignLink').mockResolvedValue({
      signer: { role: 'party_b', name: '王大同', email: 'lessee1@example.com' },
      url: 'https://sign.example.com/abc',
    });
    const res = await linkOf(seed, id);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { role: 'party_b', name: '王大同', email: 'lessee1@example.com', signLink: 'https://sign.example.com/abc' } });
    expect(spy).toHaveBeenCalledWith(certificateSubject(id), `http://localhost/cases/${seed.caseId}`);
  });

  it('尚未送簽：沒有簽署任務，不給連結', async () => {
    const seed = await seedCase();
    const id = await generated(seed);
    expect((await linkOf(seed, id)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('POST .../certificates/[certId]/simulate：mock 模式的模擬簽署', () => {
  it('依序模擬簽署，最後一位完成後證明完成', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    for (const expected of ['practitioner', 'party_a']) {
      const res = await simulate(seed, id, { event: 'signed' });
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ data: { id, status: 'signing' } });
      expect((await json(await signingOf(seed, id))).data.currentSigner.role).toBe(expected);
    }
    const done = await simulate(seed, id, { event: 'completed' });
    expect(done.status).toBe(200);
    expect(await stateOf(seed, id)).toBe('completed');
  });

  it('模擬拒簽：證明失效（declined），之後得重新產出', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    expect((await simulate(seed, id, { event: 'declined', reason: '內容有誤' })).status).toBe(200);
    const cert = (await json(await getOne(req('GET'), certCtx(seed.caseId, seed.recordId, id)))).data;
    expect(cert).toMatchObject({ state: 'lapsed', lapseReason: 'declined' });
  });

  it('不支援的事件 400；失效的證明不接受事件 409', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    expect((await simulate(seed, id, { event: 'voided' })).status).toBe(400);
    expect((await simulate(seed, id, { event: 'declined' })).status).toBe(200);
    expect((await simulate(seed, id, { event: 'signed' })).status).toBe(409);
  });

  it('案件進入下一個狀態後仍能模擬（不看案件狀態）', async () => {
    const seed = await seedCase({ state: 'move_out' });
    const id = await sentCertificate(seed);
    await inA((tx) => tx.query(`UPDATE org.cases SET state = 'settling' WHERE id = $1`, [seed.caseId]));
    expect((await simulate(seed, id, { event: 'signed' })).status).toBe(200);
    expect((await signingOf(seed, id)).status).toBe(200);
  });
});

describe('權限：與送簽、撤回同一個動作 inspection_certificate.issue', () => {
  it('不是主辦組織、唯讀角色、承租人都不行', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    const calls = [() => signingOf(seed, id), () => linkOf(seed, id), () => simulate(seed, id, { event: 'signed' })];
    asOrg(kit.orgB);
    for (const call of calls) expect((await call()).status).toBe(404);
    asOrg(kit.orgA, TEST_PARTY_ID, 'viewer');
    for (const call of calls) expect((await call()).status).toBe(404);
    asTenant(seed.lessees['lessee1@example.com']);
    for (const call of calls) expect((await call()).status).toBe(403);
    actAs(kit.orgA);
    expect((await json(await signingOf(seed, id))).data.currentSigner.role).toBe('party_b');
  });

  it('證明的 ID 對不上點交紀錄或格式不合：404', async () => {
    const seed = await seedCase();
    const id = await sentCertificate(seed);
    expect((await getSigning(req('GET'), certCtx(seed.caseId, newUlid(), id))).status).toBe(404);
    expect((await getSignLink(req('GET'), certCtx(seed.caseId, newUlid(), id))).status).toBe(404);
    expect((await postSimulate(req('POST', { event: 'signed' }), certCtx(seed.caseId, newUlid(), id))).status).toBe(404);
    expect((await getSigning(req('GET'), certCtx(seed.caseId, seed.recordId, newUlid()))).status).toBe(404);
    expect((await getSigning(req('GET'), certCtx('abc', seed.recordId, id))).status).toBe(404);
  });
});
