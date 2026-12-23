import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT as putBroker } from './[id]/brokering/[leaseCaseId]/broker/route';
import { POST as postDisclosure } from './[id]/brokering/[leaseCaseId]/disclosure/route';
import { POST as advanceDocument } from './[id]/documents/[documentId]/advance/route';
import { POST as resendDocument } from './[id]/documents/[documentId]/resend/route';
import { GET as documentSignLink } from './[id]/documents/[documentId]/sign-link/route';
import { POST as sendDisclosure } from './[id]/documents/property-disclosure/send/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as postContract } from '../contracts/route';

// 不動產說明書簽署中的重寄通知與取得簽署連結（#1292）：和附件二同一組 API（case-document-signing-actions.route.test.ts）。
// 兩個組織：kit.orgA 是經紀業者，kit.orgB 是屋主，租約的主辦組織是屋主。說明書的簽署順序是經紀人、屋主、承租人。

const provider = vi.hoisted(() => ({ resent: [] as string[], links: [] as string[] }));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>();
  return {
    ...original,
    // 真的簽署服務商支援重寄與簽署連結，mock 模式不支援。替身讓兩者可用，並記下呼叫
    createMockProvider: (...args: Parameters<typeof original.createMockProvider>) => {
      const base = original.createMockProvider(...args);
      return {
        ...base,
        unsupported: { files: base.unsupported.files },
        resend: async (_taskRef: string, email: string) => {
          provider.resent.push(email);
        },
        getSignLink: async (taskRef: string, email: string) => {
          provider.links.push(email);
          return `https://sign.example.com/${taskRef}`;
        },
      };
    },
  };
});
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'disclosure-signing-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

const OWNER = newUlid();
const BROKER = { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' };
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asBrokerage = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwnerAs = (role: 'admin' | 'staff' | 'viewer') => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: OWNER, role, requestId: 't' });
const employmentId = () =>
  kit.asOwner(async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows[0].id);

async function samplePdf(): Promise<File> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return new File([(await doc.save()) as Uint8Array<ArrayBuffer>], '說明書.pdf', { type: 'application/pdf' });
}
const uploadRequest = (file: File) => {
  const form = new FormData();
  form.append('file', file);
  return new NextRequest('http://localhost/api/x', { method: 'POST', body: form });
};

beforeEach(async () => {
  await kit.reset();
  provider.resent.length = 0;
  provider.links.length = 0;
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [OWNER]));
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { management: null, master_lease: null, brokerage: 'verified' }, withManager: false, broker: BROKER });
});

/** 說明書已上傳（草稿）：委託租賃生效、租約當事人已填、經紀人已指派。操作者是屋主（租約的主辦組織）。 */
async function uploadedDisclosure(): Promise<{ caseId: string }> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER });
  asBrokerage();
  const mandate = await json(await postContract(req('POST', { case_kind: 'letting_mandate', request_id: granted.requestId })));
  await activateCase(kit, kit.orgA, mandate.data.case_id, { startDate: '2026-01-01', endDate: '2029-12-31' });
  asOwnerAs('admin');
  const lease = await json(await postContract(req('POST', { property_id: granted.ownerPropertyId, case_kind: 'lease', routing: { brokerMediated: false } })));
  const saved = await putContract(
    req('PUT', { fields: { landlordName: '林屋主', landlordEmail: 'owner@example.com', tenantName: '王租客', tenantEmail: 'tenant@example.com', rent: 20000 }, signing_method: 'online' }),
    params({ id: lease.data.id }),
  );
  expect(saved.status).toBe(200);
  const target = params({ id: mandate.data.case_id, leaseCaseId: lease.data.case_id });
  asBrokerage();
  expect((await putBroker(req('PUT', { employment_id: await employmentId() }), target)).status).toBe(200);
  expect((await postDisclosure(uploadRequest(await samplePdf()), target)).status).toBe(201);
  asOwnerAs('admin');
  return { caseId: lease.data.case_id };
}

const documentOf = async (caseId: string) => {
  const detail = await loadCaseDetail(caseId);
  if (detail.kind !== 'ok') throw new Error('讀不到租賃案件');
  return detail.documents![0];
};

describe('不動產說明書', () => {
  it('草稿：不能重寄，也不能取得連結（document_not_signing）', async () => {
    const { caseId } = await uploadedDisclosure();
    const document = await documentOf(caseId);
    expect(document).toMatchObject({ type: 'property_disclosure', status: 'draft' });
    const resent = await resendDocument(req('POST'), params({ id: caseId, documentId: document.id! }));
    const link = await documentSignLink(req('GET'), params({ id: caseId, documentId: document.id! }));
    expect({ resent: [resent.status, (await json(resent)).code], link: [link.status, (await json(link)).code] }).toEqual({ resent: [409, 'document_not_signing'], link: [409, 'document_not_signing'] });
    expect(provider.resent).toEqual([]);
  });

  it('簽署中：重寄給當前待簽的經紀人、取得他的連結；Email 遮罩，稽核紀錄不放 Email 與連結', async () => {
    const { caseId } = await uploadedDisclosure();
    expect((await sendDisclosure(req('POST'), params({ id: caseId }))).status).toBe(200);
    const document = await documentOf(caseId);
    const target = params({ id: caseId, documentId: document.id! });

    const resent = await resendDocument(req('POST'), target);
    expect(resent.status).toBe(200);
    const resentBody = await json(resent);
    expect(resentBody).toEqual({ data: { resent_to: 'b***@example.com', name: expect.any(String), role: 'practitioner' } });
    expect(provider.resent).toEqual(['broker@example.com']);

    const link = await documentSignLink(req('GET'), target);
    expect(link.status).toBe(200);
    const linkBody = await json(link);
    expect(linkBody.data).toMatchObject({ role: 'practitioner', email: 'b***@example.com', sign_link: expect.stringContaining('https://sign.example.com/') });
    expect(JSON.stringify([resentBody, linkBody])).not.toContain('broker@example.com');

    const events = await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER }, async (tx) =>
      (await tx.query<{ action: string; object_type: string; object_id: string; payload: unknown }>(`SELECT action, object_type, object_id, payload FROM audit.events WHERE action LIKE 'signing.%' ORDER BY seq`)).rows,
    );
    expect(events.map((e) => [e.action, e.object_type, e.object_id])).toEqual([
      ['signing.resend', 'property_disclosure', document.id],
      ['signing.link_issue', 'property_disclosure', document.id],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/@|sign\.example\.com/);
  });

  it('簽署中：屋主組織的唯讀成員與經紀業者不行；簽完之後也不行', async () => {
    const { caseId } = await uploadedDisclosure();
    expect((await sendDisclosure(req('POST'), params({ id: caseId }))).status).toBe(200);
    const document = await documentOf(caseId);
    const target = params({ id: caseId, documentId: document.id! });

    asOwnerAs('viewer');
    expect((await resendDocument(req('POST'), target)).status).toBe(404);
    expect((await documentSignLink(req('GET'), target)).status).toBe(404);
    asBrokerage();
    expect((await resendDocument(req('POST'), target)).status).toBe(404);
    expect((await documentSignLink(req('GET'), target)).status).toBe(404);
    expect(provider.resent).toEqual([]);
    expect(provider.links).toEqual([]);

    asOwnerAs('staff');
    for (let i = 0; i < 3; i += 1) expect((await advanceDocument(req('POST', { event: 'signed' }), target)).status).toBe(200);
    const done = await resendDocument(req('POST'), target);
    expect({ status: done.status, code: (await json(done)).code }).toEqual({ status: 409, code: 'document_not_signing' });
  });
});
