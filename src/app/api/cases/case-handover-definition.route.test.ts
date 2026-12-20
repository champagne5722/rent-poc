import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { advanceCaseAfterMoveOutInspection } from '@/lib/inspection-records';
import { seedCertificateCase, type CertificateCaseSeed } from '@/lib/inspection-certificates/test-kit';
import { certificateSubject, signing } from '@/lib/signing-module';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { POST as postGenerate } from './[id]/inspections/[inspectionId]/certificates/route';
import { POST as postSend } from './[id]/inspections/[inspectionId]/certificates/[certId]/send/route';
import { GET as getSigning } from './[id]/inspections/[inspectionId]/certificates/[certId]/signing/route';
import { GET as getSignLink } from './[id]/inspections/[inspectionId]/certificates/[certId]/sign-link/route';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';

// #1035（規格 #1028）：點交證明的簽署順序（R5）、簽署連結（R9）與退租點交完成的定義（R11）。
// R5：代管與轉租的點交證明由承租人先簽。包租是出租人（屋主）先簽，不在這條。
// R9：簽署連結經簽署模組現查，回應只有簽署人的角色、姓名、email 與連結，簽署進度的回應不含連結與 email（畫面不顯示網址，#979）。
// R11：退租點交完成的定義。自管是雙方確認，代管與包租是點交證明完成簽章；轉租同包租。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。簽署走 mock 模式。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'case-handover-definition-')),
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
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const listCtx = (id: string, inspectionId: string) => ({ params: Promise.resolve({ id, inspectionId }) });
const certCtx = (id: string, inspectionId: string, certId: string) => ({ params: Promise.resolve({ id, inspectionId, certId }) });

const WANG = { name: '王建國', email: 'wang.jianguo@beichen.example.com' };
const CHEN = { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' };
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const caseState = async (caseId: string) => (await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;
const asTenant = (partyId: string) => actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId, requestId: 't' });
const asOrg = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

async function generated(seed: CertificateCaseSeed): Promise<string> {
  const res = await postGenerate(req('POST'), listCtx(seed.caseId, seed.recordId));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
}

async function sent(seed: CertificateCaseSeed, practitioner: unknown = CHEN): Promise<string> {
  const id = await generated(seed);
  const res = await postSend(req('POST', { practitioner }), certCtx(seed.caseId, seed.recordId, id));
  expect({ id, status: res.status }).toEqual({ id, status: 200 });
  return id;
}

describe('R5：代管與轉租的點交證明由承租人先簽', () => {
  it('轉租：第一位簽署人是承租人（乙方），其次專任管理人員，最後是包租業', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'sublease', landlord: WANG });
    const id = await sent(seed);
    const progress = (await signing.getProgress(certificateSubject(id)))!;
    expect(progress.signers.map((s) => s.role)).toEqual(['party_b', 'practitioner', 'party_a']);
    expect((await json(await getSigning(req('GET'), certCtx(seed.caseId, seed.recordId, id)))).data.currentSigner).toEqual({ role: 'party_b', name: '王大同' });
  });

  it('包租不是承租人先簽：第一位是出租人（屋主，甲方）。這個差別證明規則只套用代管與轉租', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'master_lease', tenant: WANG, lessees: [{ email: WANG.email, name: WANG.name }] });
    const id = await sent(seed);
    const progress = (await signing.getProgress(certificateSubject(id)))!;
    expect(progress.signers.map((s) => s.role)).toEqual(['party_a', 'practitioner', 'party_b']);
  });
});

describe('R9：簽署連結經簽署模組現查，畫面不顯示網址', () => {
  it('取得簽署連結：回應只有簽署人的角色、姓名、email 與連結，連結是簽署模組給的', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'sublease', landlord: WANG });
    const id = await sent(seed);
    const spy = vi.spyOn(signing, 'getSignLink').mockResolvedValue({ signer: { role: 'party_b', name: '王大同', email: 'lessee1@example.com' }, url: 'https://sign.example.com/abc' });
    const res = await getSignLink(req('GET'), certCtx(seed.caseId, seed.recordId, id));
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(Object.keys(data).sort()).toEqual(['email', 'name', 'role', 'signLink']);
    expect(data).toMatchObject({ role: 'party_b', name: '王大同', signLink: 'https://sign.example.com/abc' });
    expect(spy).toHaveBeenCalledWith(certificateSubject(id), `http://localhost/cases/${seed.caseId}`);
  });

  it('簽署進度的回應沒有連結與 email：畫面要連結只能按「取得簽署連結」現查', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'sublease', landlord: WANG });
    const id = await sent(seed);
    const text = JSON.stringify(await json(await getSigning(req('GET'), certCtx(seed.caseId, seed.recordId, id))));
    expect(text).not.toMatch(/https?:|@/);
  });

  it('承租人（party 脈絡）取不到簽署連結：簽署連結能代簽，視同寫入', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'sublease', landlord: WANG });
    const id = await sent(seed);
    asTenant(Object.values(seed.lessees)[0]);
    expect((await getSignLink(req('GET'), certCtx(seed.caseId, seed.recordId, id))).status).toBe(403);
  });
});

describe('R11：退租點交完成的定義', () => {
  async function seedMoveOut(variant: 'master_lease' | 'sublease') {
    return seedCertificateCase(kit, {
      variant,
      state: 'move_out',
      recordKind: 'move_out',
      record: 'pending',
      ...(variant === 'sublease' ? { landlord: WANG } : { tenant: WANG, lessees: [{ email: WANG.email, name: WANG.name }] }),
    });
  }

  it('包租與轉租：承租人確認後案件仍在 move_out，點交證明全員完成簽章之後才進 settling', async () => {
    for (const variant of ['master_lease', 'sublease'] as const) {
      const seed = await seedMoveOut(variant);
      asTenant(Object.values(seed.lessees)[0]);
      const confirmed = await json(await tenantConfirm(req('POST'), listCtx(seed.caseId, seed.recordId)));
      expect(confirmed.data).toMatchObject({ completed: true, caseAdvanced: false });
      expect(await caseState(seed.caseId)).toBe('move_out');
      asOrg();
      const id = await sent(seed, variant === 'sublease' ? CHEN : { entityId: 'org-pe-beichen', practitionerId: 'pr-chen', partySignerId: 'ps-wang' });
      await signing.simulateEvent(certificateSubject(id), 'signed');
      expect(await caseState(seed.caseId)).toBe('move_out'); // 簽到一半不算完成
      const rest = (await signing.getProgress(certificateSubject(id)))!.signers.length - 1;
      for (let i = 0; i < rest; i++) await signing.simulateEvent(certificateSubject(id), 'signed');
      await signing.simulateEvent(certificateSubject(id), 'completed');
      expect(await caseState(seed.caseId)).toBe('settling');
    }
  });

  it('租賃代管：退租點交已確認但點交證明還沒完成簽章，不推進；證明完成之後才推進', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'managed', state: 'move_out', recordKind: 'move_out', record: 'confirmed' });
    const before = await inA((tx) => advanceCaseAfterMoveOutInspection(tx, { caseId: seed.caseId, actorPartyId: TEST_PARTY_ID }));
    expect(before.advanced).toBe(false);
    expect(await caseState(seed.caseId)).toBe('move_out');
    const after = await inA((tx) => advanceCaseAfterMoveOutInspection(tx, { caseId: seed.caseId, certificateCompleted: true, actorPartyId: TEST_PARTY_ID }));
    expect(after).toEqual({ advanced: true, via: 'certificate_completed' });
    expect(await caseState(seed.caseId)).toBe('settling');
  });

  it('租賃自管：雙方確認就推進，不看點交證明', async () => {
    const seed = await seedCertificateCase(kit, { variant: 'self_managed', state: 'move_out', recordKind: 'move_out', record: 'confirmed' });
    const outcome = await inA((tx) => advanceCaseAfterMoveOutInspection(tx, { caseId: seed.caseId, actorPartyId: TEST_PARTY_ID }));
    expect(outcome).toEqual({ advanced: true, via: 'both_confirmed' });
    expect(await caseState(seed.caseId)).toBe('settling');
  });
});
