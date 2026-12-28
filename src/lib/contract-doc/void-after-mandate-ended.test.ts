import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PUT as putBroker } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/broker/route';
import { POST as postDisclosure } from '@/app/api/cases/[id]/brokering/[leaseCaseId]/disclosure/route';
import { POST as postResendDocument } from '@/app/api/cases/[id]/documents/[documentId]/resend/route';
import { GET as getDocumentSignLink } from '@/app/api/cases/[id]/documents/[documentId]/sign-link/route';
import { POST as postVoidDocument } from '@/app/api/cases/[id]/documents/[documentId]/void/route';
import { POST as sendDisclosure } from '@/app/api/cases/[id]/documents/property-disclosure/send/route';
import { POST as postTerminate } from '@/app/api/cases/[id]/terminate/route';
import { GET as getEquipment } from '@/app/api/contracts/[id]/equipment/route';
import { POST as postRefetch } from '@/app/api/contracts/[id]/files/route';
import { DELETE as deleteLayoutDiagram } from '@/app/api/contracts/[id]/layout-diagram/route';
import { POST as postPaperScan } from '@/app/api/contracts/[id]/paper-signing/route';
import { POST as postRevokeLink } from '@/app/api/contracts/[id]/paper-signing/confirmations/[confirmationId]/revoke/route';
import { POST as postReissueLink } from '@/app/api/contracts/[id]/paper-signing/seats/[signerId]/link/route';
import { POST as postReload } from '@/app/api/contracts/[id]/premises/reload/route';
import { POST as postResend } from '@/app/api/contracts/[id]/resend/route';
import { POST as postReviewDelivery } from '@/app/api/contracts/[id]/review-delivery/route';
import { DELETE as deleteContract, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { GET as getSendCheck } from '@/app/api/contracts/[id]/send-check/route';
import { POST as postSend } from '@/app/api/contracts/[id]/send/route';
import { GET as getSignLink } from '@/app/api/contracts/[id]/sign-link/route';
import { POST as postTemplateUpgrade } from '@/app/api/contracts/[id]/template-upgrade/route';
import { deliverDraft } from '@/app/api/contracts/review-delivery-test-kit';
import { POST as postContract } from '@/app/api/contracts/route';
import { POST as postMockAdvance } from '@/app/api/mock/advance/route';
import { overviewSections } from '../case-detail/detail-blocks';
import { loadCaseDetailNext } from '../case-detail/server';
import type { CaseDetailView } from '../case-detail/view';
import { loadCaseListRows } from '../case-list/db-rows';
import { caseTables } from '../case-list/tables';
import { activateCase, activateMandate, grantPropertyToPractice, markProxyOwner } from '../case-store/entry-test-kit';
import { useAbandonKit as setupAbandonKit, type Draft } from '../contracts/abandon-sending-suite';
import { loadDraftEdit } from '../contract-draft/load';
import { DATA_DIR } from '../db';
import { roster, row } from '../ownership/outcome-cases';
import { callAs } from '../pg/concurrent-route-test-kit';
import { withTx } from '../pg/database';
import { pgliteDriver } from '../pg/drivers';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgRole } from '../request-context';
import { taipeiDateOf } from '../review-period';
import { loadContractDoc } from './load';
import type { ContractDocView } from './view';

// 委託結束之後，簽署中的代管租賃合約要撤回得了，案件才放棄得了（#1668）。其他寫入操作不論案件在什麼狀態都不放行（#1676）。
// 撤回與放棄的 API 原本就放行（MIL-253），前半驗證兩個畫面（合約頁、案件詳情）給得出撤回。最後一段驗證案件狀態和文件對不上時，其他寫入操作的畫面與 API 都不放行。
// 建立合約、送簽、終止委託、撤回與放棄都從使用者的入口（route）走，資料庫是 PGlite，簽署走模擬。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'void-after-mandate-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
// 真的簽署服務商支援重寄與簽署連結，模擬的不支援。替身讓兩者可用，並記下有沒有真的呼叫（#1676）
const provider = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>();
  return {
    ...original,
    createMockProvider: (...args: Parameters<typeof original.createMockProvider>) => {
      const base = original.createMockProvider(...args);
      return {
        ...base,
        unsupported: { files: base.unsupported.files },
        resend: async () => void provider.calls.push('resend'),
        getSignLink: async (taskRef: string) => {
          provider.calls.push('sign_link');
          return `https://sign.example.com/${taskRef}`;
        },
      };
    },
  };
});

afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const t = setupAbandonKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});

const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
/** 呼叫 route，狀態碼不是預期的就停下並印出回應。回傳 data。 */
async function ok<T>(host: Draft['host'], call: () => Promise<Response>, status = 200): Promise<T> {
  const res = await callAs(host, call);
  const body = (await res.json()) as { data: T };
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(status);
  return body.data;
}
/** 一位新的屋主，還沒有物件。 */
async function newOwner(): Promise<string> {
  const id = newUlid();
  await t.db.kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明')`, [id, `owner-${id.toLowerCase()}@example.com`]));
  return id;
}

const as = (d: Draft, role: OrgRole): Draft => ({ ...d, host: { ...d.host, role } });

async function docOf(d: Draft): Promise<ContractDocView> {
  const loaded = await callAs(d.host, () => loadContractDoc(d.contractId));
  if (loaded.kind !== 'ok') throw new Error(`合約頁讀不到：${loaded.kind}`);
  return loaded.doc;
}
async function caseOf(d: Draft): Promise<CaseDetailView> {
  const loaded = await callAs(d.host, () => loadCaseDetailNext(d.caseId));
  if (loaded.kind !== 'ok') throw new Error(`案件詳情讀不到：${loaded.kind}`);
  return loaded.detail;
}

/** 案件詳情總覽的內容。 */
const detailSections = (view: CaseDetailView) => overviewSections(view, { caseHref: (id) => id, documentHref: (id) => id });

/** 案件列表「步驟」那一欄。 */
async function listStepOf(d: Draft): Promise<string> {
  const rows = await callAs(d.host, () => withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, (tx) => loadCaseListRows(tx, new Date())));
  return String(caseTables(rows.filter((r) => r.id === d.caseId), (id) => id)[0].rows[0].values.step);
}

/** 這件租賃案件依據的委託管理案件。 */
async function mandateCaseOf(d: Draft): Promise<string> {
  const rows = await withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, async (tx) =>
    (await tx.query<{ id: string }>(`SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId])).rows,
  );
  return rows[0].id;
}
/**
 * 這個檔案的屋主都是代辦帳號：委託結束後沒有屋主能接手，案件仍由業者經手，撤回與放棄是業者唯一的出口。
 * 屋主能接手的案件，委託結束後業者讀不到（#1594），由 mandate-ended-handover.route.test.ts 驗證。
 */
async function withoutSuccessor(mandateCaseId: string): Promise<void> {
  const kit = t.db.kit as RouteDb;
  const [row] = await kit.asOwner(async (db) => (await db.query<{ request_id: string }>('SELECT request_id FROM registry.request_cases WHERE case_id = $1', [mandateCaseId])).rows);
  await markProxyOwner(kit, row.request_id);
}
async function terminateMandate(d: Draft): Promise<void> {
  const id = await mandateCaseOf(d);
  await withoutSuccessor(id);
  expect((await callAs(d.host, () => postTerminate(req('POST', { reason: '雙方合意終止' }), params({ id })))).status).toBe(200);
}
/** 到期由排程轉狀態，這裡直接擺出到期之後的狀態。 */
async function expireMandate(d: Draft): Promise<void> {
  const id = await mandateCaseOf(d);
  await withoutSuccessor(id);
  await t.db.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [d.host.orgId]);
    await db.query(`UPDATE org.cases SET state = 'expired' WHERE id = $1`, [id]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

/** 期間已過，但排程還沒把狀態轉成已到期。生效之後不能改迄日，所以擺資料時略過觸發器。只擺案件的期間，不擺委託的權源。 */
async function passMandateTerm(d: Draft): Promise<void> {
  const id = await mandateCaseOf(d);
  await withoutSuccessor(id);
  await t.db.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [d.host.orgId]);
    for (const table of ['org.cases', 'registry.case_terms']) await db.exec(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await db.query(`UPDATE org.cases SET term_start = DATE '2020-01-01', term_end = DATE '2020-12-31' WHERE id = $1`, [id]);
    await db.query(`UPDATE registry.case_terms SET term_start = DATE '2020-01-01', term_end = DATE '2020-12-31' WHERE case_id = $1`, [id]);
    for (const table of ['org.cases', 'registry.case_terms']) await db.exec(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

async function signingLease(): Promise<Draft> {
  const d = await t.d.build.managed_lease();
  const sent = await t.d.send(d);
  expect(sent, JSON.stringify(sent.body).slice(0, 400)).toMatchObject({ status: 200 });
  return d;
}

describe('委託有效時，各操作不變', () => {
  it('簽署中：合約頁有撤回、重寄與簽署連結；案件詳情有撤回', async () => {
    const d = await signingLease();
    for (const role of ['admin', 'staff'] as const) {
      expect((await docOf(as(d, role))).actions, role).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
      expect((await caseOf(as(d, role))).mainAction, role).toMatchObject({ contractId: d.contractId, keys: ['void'], primary: null });
    }
    expect((await docOf(as(d, 'viewer'))).actions).toEqual(['preview_pdf']);
    expect((await caseOf(as(d, 'viewer'))).mainAction).toBeUndefined();
  });

  it('草稿有繼續編輯與送簽；撤回之後有複製為新草稿', async () => {
    const draft = await t.d.build.managed_lease();
    expect((await docOf(draft)).actions).toEqual(['edit', 'send', 'preview_pdf']);
    expect((await caseOf(draft)).mainAction).toMatchObject({ keys: ['send'], primary: 'send' });
    const voided = await t.d.withdrawn('managed_lease', 'online');
    expect((await docOf(voided)).actions).toEqual(['copy', 'preview_pdf']);
    expect((await caseOf(voided)).mainAction).toMatchObject({ keys: ['copy'], primary: 'copy' });
  });
});

describe.each([
  ['終止', terminateMandate],
  ['到期', expireMandate],
])('委託%s之後（#1668）', (_name, endMandate) => {
  it('簽署中：合約頁有撤回，沒有重寄與簽署連結，也不下發簽署人的 Email', async () => {
    const d = await signingLease();
    await endMandate(d);
    for (const role of ['admin', 'staff'] as const) {
      const doc = await docOf(as(d, role));
      expect(doc.actions, role).toEqual(['void', 'preview_pdf']);
      expect(doc.currentSigner, role).toBeNull();
    }
  });

  it('簽署中：案件詳情要求先撤回送簽，同一頁就有撤回', async () => {
    const d = await signingLease();
    await endMandate(d);
    for (const role of ['admin', 'staff'] as const) {
      const detail = await caseOf(as(d, role));
      expect(detail.abandon, role).toEqual({ mode: 'withdraw_first' });
      expect(detail.mainAction, role).toMatchObject({ contractId: d.contractId, keys: ['void'], primary: null });
      expect(detail.mainAction?.sendPlan ?? null, role).toBeNull();
    }
  });

  it('從畫面給的撤回走到放棄案件：撤回之後兩個畫面都不給複製為新草稿，案件能放棄', async () => {
    const d = await signingLease();
    await endMandate(d);
    expect(await t.d.abandon(d)).toMatchObject({ status: 409, body: { code: 'document_in_signing' } });
    expect((await docOf(d)).actions).toContain('void');

    expect(await t.d.withdraw(d)).toMatchObject({ status: 200 });
    expect((await docOf(d)).actions).toEqual(['preview_pdf']);
    const detail = await caseOf(d);
    expect(detail.mainAction).toBeUndefined();
    expect(detail.abandon).toEqual({ mode: 'abandon', draft: true });

    expect(await t.d.abandon(d)).toEqual({ status: 200, body: { data: { state: 'aborted' } } });
    expect((await caseOf(d)).state).toBe('aborted');
  });

  it('案件詳情與案件列表寫委託已經結束，不叫人等它生效，並說明接下來能做什麼（#1675）', async () => {
    const d = await signingLease();
    const waitingText = /等委託管理案件生效|尚未生效/;
    await endMandate(d);
    const signing = await caseOf(d);
    expect(signing.nextStep.headline).toBe('委託管理案件已結束。不再進行時，先撤回簽署中的文件，再放棄案件');
    expect(signing.prerequisites).toEqual([expect.objectContaining({ caseName: '委託管理案件', effective: false, ended: true })]);
    expect(JSON.stringify(detailSections(signing))).not.toMatch(waitingText);
    expect(await listStepOf(d)).toBe('委託管理案件已結束');

    expect(await t.d.withdraw(d)).toMatchObject({ status: 200 });
    const draft = await caseOf(d);
    expect(draft.nextStep.headline).toBe('委託管理案件已結束。不再進行時，可以放棄案件');
    expect(JSON.stringify(detailSections(draft))).not.toMatch(waitingText);
  });

  it('撤回前後都不提複製新草稿（#1675）', async () => {
    const d = await signingLease();
    expect((await docOf(d)).copyClosed).toBe(false);
    expect((await caseOf(d)).mainAction?.copyClosed).toBe(false);
    await endMandate(d);
    expect((await docOf(d)).copyClosed).toBe(true);
    expect((await caseOf(d)).mainAction?.copyClosed).toBe(true);

    expect(await t.d.withdraw(d)).toMatchObject({ status: 200 });
    const withdrawn = { headline: '已撤回', owner: null, tone: 'neutral' };
    expect((await docOf(d)).nextStep).toEqual(withdrawn);
    expect(await t.d.abandon(d)).toMatchObject({ status: 200 });
    expect((await docOf(d)).nextStep).toEqual(withdrawn);
  });

  it('唯讀的成員：兩個畫面都沒有撤回', async () => {
    const d = as(await signingLease(), 'viewer');
    await endMandate(as(d, 'admin'));
    expect((await docOf(d)).actions).toEqual(['preview_pdf']);
    const detail = await caseOf(d);
    expect(detail.mainAction).toBeUndefined();
    expect(detail.abandon).toBeUndefined();
  });

  it('草稿：沒有繼續編輯與送簽，也不列還差的項目；續編頁不能寫', async () => {
    const d = await t.d.build.managed_lease();
    await endMandate(d);
    const doc = await docOf(d);
    expect(doc.actions).toEqual(['preview_pdf']);
    expect(doc.sendPlan ?? null).toBeNull();
    expect((await caseOf(d)).mainAction).toBeUndefined();
    const edit = await callAs(d.host, () => loadDraftEdit(d.contractId));
    expect(edit.kind === 'ok' && edit.view.canWrite).toBe(false);
  });
});

it('委託期間已過、狀態還沒轉成到期時，也寫委託已經結束（#1675）', async () => {
  const d = await signingLease();
  await passMandateTerm(d);
  expect((await caseOf(d)).nextStep.headline).toMatch(/^委託管理案件已結束/);
  expect((await caseOf(d)).prerequisites).toEqual([expect.objectContaining({ ended: true, stateLabel: '期間已過' })]);
  expect(await listStepOf(d)).toBe('委託管理案件已結束');
});

it('既有資料：簽署中的不是案件目前的那一份，委託結束後也先請人撤回，和放棄案件的說明一致（#1675）', async () => {
  const { sent } = await t.d.sentWithoutBeingCurrent('managed_lease', 'online');
  await terminateMandate(sent);
  const before = await caseOf(sent);
  expect(before.abandon).toEqual({ mode: 'withdraw_first' });
  expect(before.nextStep.headline).toBe('委託管理案件已結束。不再進行時，先撤回簽署中的文件，再放棄案件');

  expect(await t.d.withdraw(sent)).toMatchObject({ status: 200 });
  expect((await caseOf(sent)).nextStep.headline).toBe('委託管理案件已結束。不再進行時，可以放棄案件');
});

describe('共有的物件，委託結束之後（#1668）', () => {
  it('共有人同意那一項排在契約前面，讀不到答案時，案件詳情仍然有合約的撤回', async () => {
    const kit = t.db.kit as RouteDb;
    const { host } = await t.d.build.managed_lease();
    const owner = await newOwner();
    // 出面的屋主應有部分超過三分之二，不需要別人同意就能送簽
    const shared = roster('common', [row('王○明', '0001', [3, 4], true), row('王○華', '0002', [1, 4])]);
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: host.orgId, submittedByPartyId: owner, roster: shared });
    await activateMandate(kit, { practiceOrgId: host.orgId, granted, mandatorPartyId: owner, scopes: ['repair', 'handover'] });
    const { id, case_id } = await ok<{ id: string; case_id: string }>(host, () => postContract(req('POST', { property_id: granted.propertyId, case_kind: 'lease' })), 201);
    const day = (days: number) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
    const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
    await ok(host, () =>
      putContract(
        req('PUT', {
          fields: { tenantName: '王小明', tenantEmail: 'lessee@example.com', startDate: day(10), endDate: day(300), rent: 20000 },
          signature_fields: [{ id: 'a', signer: 'party_a', ...box }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }],
          signing_method: 'online',
        }),
        params({ id }),
      ),
    );
    await callAs(host, () => deliverDraft(id));
    const d: Draft = { contractId: id, caseId: case_id, host };
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    expect((await caseOf(d)).mainAction).toMatchObject({ keys: ['void'] });

    await terminateMandate(d);
    const detail = await caseOf(d);
    expect(detail.signingItems.map((i) => [i.requirementKey, i.status])).toEqual([['lease.co_owner_consent', 'blocked'], ['lease.contract', 'signing']]);
    expect(detail.abandon).toEqual({ mode: 'withdraw_first' });
    expect(detail.mainAction).toMatchObject({ contractId: id, keys: ['void'], primary: null });
  });
});

/** 代管又由仲介成交的租賃案件，不動產說明書在簽署中，契約書還是草稿。同一家業者兼營代管與經紀。 */
async function signingDisclosure(): Promise<Draft> {
  const kit = t.db.kit as RouteDb;
  const { host } = await t.d.build.managed_lease();
  const owner = await newOwner();
  const letting = await grantPropertyToPractice(kit, { practiceOrgId: host.orgId, kind: 'letting_mandate', submittedByPartyId: owner });
  const mandate = await ok<{ case_id: string }>(host, () => postContract(req('POST', { case_kind: 'letting_mandate', request_id: letting.requestId })), 201);
  await activateCase(kit, host.orgId, mandate.case_id, { startDate: '2026-01-01', endDate: '2029-12-31' });
  const managed = await grantPropertyToPractice(kit, { practiceOrgId: host.orgId, kind: 'management', submittedByPartyId: owner, ownerPropertyId: letting.ownerPropertyId });
  await activateMandate(kit, { practiceOrgId: host.orgId, granted: managed, mandatorPartyId: owner, scopes: ['repair', 'handover'] });

  const lease = await ok<{ id: string; case_id: string }>(host, () => postContract(req('POST', { property_id: managed.propertyId, case_kind: 'lease' })), 201);
  await ok(host, () => putContract(req('PUT', { fields: { tenantName: '王租客', tenantEmail: 'tenant@example.com', rent: 20000 }, signing_method: 'online' }), params({ id: lease.id })));
  const target = params({ id: mandate.case_id, leaseCaseId: lease.case_id });
  const [broker] = await kit.asOwner(async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows);
  await ok(host, () => putBroker(req('PUT', { employment_id: broker.id }), target));
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const form = new FormData();
  form.append('file', new File([(await pdf.save()) as Uint8Array<ArrayBuffer>], '說明書.pdf', { type: 'application/pdf' }));
  await ok(host, () => postDisclosure(new NextRequest('http://localhost/api/x', { method: 'POST', body: form }), target), 201);
  await ok(host, () => sendDisclosure(req('POST'), params({ id: lease.case_id })));
  return { contractId: lease.id, caseId: lease.case_id, host };
}
/** 這件案件的不動產說明書。 */
async function disclosureIdOf(d: Draft): Promise<string> {
  const rows = await withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, async (tx) =>
    (await tx.query<{ id: string }>(`SELECT id FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure'`, [d.caseId])).rows,
  );
  return rows[0].id;
}

describe('委託結束之後，簽署中的不動產說明書', () => {
  it('案件詳情要求先撤回送簽，不動產說明書那一列就有撤回；撤回之後能放棄案件', async () => {
    const d = await signingDisclosure();
    await terminateMandate(d);
    const detail = await caseOf(d);
    expect(detail.abandon).toEqual({ mode: 'withdraw_first' });
    const action = detail.documentActions?.['lease.property_disclosure'];
    expect(action).toMatchObject({ send: null, withdraw: { label: '撤回' } });

    const documentId = action!.withdraw!.documentId;
    expect((await callAs(d.host, () => postVoidDocument(req('POST'), params({ id: d.caseId, documentId })))).status).toBe(200);
    expect(await t.d.abandon(d)).toMatchObject({ status: 200 });
  });
});

// 案件的狀態和合約（或文件）對不上時，狀態檢查交給合約自己（authorizeIgnoringState）。委託結束之後，這條路也不放行（#1676）。
describe('案件狀態和文件對不上時', () => {
  type Call = () => Promise<Response>;
  const reply = async (d: Draft, call: Call) => {
    const res = await callAs(d.host, call);
    return { status: res.status, body: await res.text() };
  };
  const statusesOf = async (d: Draft, calls: Record<string, Call>) => Object.fromEntries(await Promise.all(Object.entries(calls).map(async ([name, call]) => [name, (await reply(d, call)).status] as const)));
  /** 每一個操作的回應，和同一個操作對不存在的編號逐位元相同。 */
  async function expectAbsent(d: Draft, id: string, callsOf: (id: string) => Record<string, Call>): Promise<void> {
    const missing = callsOf(newUlid());
    for (const [name, call] of Object.entries(callsOf(id))) {
      const answer = await reply(d, call);
      expect(answer.status, `${name} ${answer.body}`).toBe(404);
      expect(answer, name).toEqual(await reply(d, missing[name]));
    }
  }
  async function setCaseState(d: Draft, state: string): Promise<void> {
    await withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, (tx) => tx.query(`UPDATE org.cases SET state = $2, state_version = state_version + 1 WHERE id = $1`, [d.caseId, state]));
  }

  const signingCalls = (id: string): Record<string, Call> => ({
    resend: () => postResend(req('POST'), params({ id })),
    signLink: () => getSignLink(req('GET'), params({ id })),
    simulate: () => postMockAdvance(req('POST', { contract_id: id, event: 'signed' })),
  });
  const draftCalls = (id: string): Record<string, Call> => ({
    save: () => putContract(req('PUT', { fields: { rent: 25000 } }), params({ id })),
    send: () => postSend(req('POST', { method: 'online' }), params({ id })),
    sendCheck: () => getSendCheck(req('GET'), params({ id })),
    equipment: () => getEquipment(req('GET'), params({ id })),
    reviewDelivery: () => postReviewDelivery(req('POST', { delivered_on: taipeiDateOf(new Date()) }), params({ id })),
    reloadPremises: () => postReload(req('POST'), params({ id })),
    upgradeTemplate: () => postTemplateUpgrade(req('POST'), params({ id })),
    removeDiagram: () => deleteLayoutDiagram(req('DELETE'), params({ id })),
    remove: () => deleteContract(req('DELETE'), params({ id })),
  });
  const paperCalls = (id: string): Record<string, Call> => ({
    upload: () => postPaperScan(req('POST'), params({ id })),
    reissueLink: () => postReissueLink(req('POST'), params({ id, signerId: newUlid() })),
    revokeLink: () => postRevokeLink(req('POST'), params({ id, confirmationId: newUlid() })),
  });
  const refetchCalls = (id: string): Record<string, Call> => ({ refetch: () => postRefetch(req('POST'), params({ id })) });
  const contractRow = (d: Draft, id: string) =>
    withTx({ kind: 'org', orgId: d.host.orgId, partyId: d.host.partyId }, async (tx) => (await tx.query('SELECT status, fields FROM org.contracts WHERE id = $1', [id])).rows);

  /** 案件生效中，另外留著一份沒有送出的草稿。 */
  async function activeWithSpareDraft(): Promise<{ signed: Draft; spare: Draft }> {
    const source = await t.d.withdrawn('managed_lease', 'online');
    const spare = await t.d.copy(source);
    const signed = await t.d.copy(source);
    expect(await t.d.send(signed)).toMatchObject({ status: 200 });
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(signed, event)).toMatchObject({ status: 200 });
    expect((await caseOf(signed)).state).toBe('active');
    return { signed, spare };
  }

  describe('委託有效時，和以前相同', () => {
    it('案件停在草稿、合約在簽署中：能重寄、取得簽署連結與模擬簽署', async () => {
      const { sent } = await t.d.sentWithoutBeingCurrent('managed_lease', 'online');
      provider.calls.length = 0;
      const doc = await docOf(sent);
      expect(doc.actions).toEqual(['void', 'resend', 'sign_link', 'preview_pdf']);
      expect(doc.currentSigner).not.toBeNull();
      for (const [name, call] of Object.entries(signingCalls(sent.contractId))) expect((await reply(sent, call)).status, name).toBe(200);
      expect(provider.calls).toEqual(['resend', 'sign_link']);
    });

    it('案件生效中：留著的草稿能編輯；已簽完的合約回合約自己的 409；退租中與結算中能補抓', async () => {
      const { signed, spare } = await activeWithSpareDraft();
      expect((await docOf(spare)).actions).toContain('edit');
      expect((await reply(spare, draftCalls(spare.contractId).save)).status).toBe(200);
      expect(await statusesOf(signed, { save: draftCalls(signed.contractId).save, remove: draftCalls(signed.contractId).remove, resend: signingCalls(signed.contractId).resend })).toEqual({ save: 409, remove: 409, resend: 409 });
      expect(await statusesOf(signed, paperCalls(signed.contractId))).toEqual({ upload: 409, reissueLink: 409, revokeLink: 409 });
      for (const state of ['move_out', 'settling']) {
        await setCaseState(signed, state);
        expect(await statusesOf(signed, refetchCalls(signed.contractId)), state).toEqual({ refetch: 200 });
      }
    });
  });

  describe.each([
    ['終止', terminateMandate],
    ['到期', expireMandate],
  ])('委託%s之後', (_name, endMandate) => {
    it('案件停在草稿、合約在簽署中：不能重寄、取得簽署連結與模擬簽署，也看不到簽署人；仍能撤回，再放棄案件', async () => {
      const { sent } = await t.d.sentWithoutBeingCurrent('managed_lease', 'online');
      await endMandate(sent);
      provider.calls.length = 0;
      for (const role of ['admin', 'staff'] as const) {
        const d = as(sent, role);
        const doc = await docOf(d);
        expect(doc.actions, role).toEqual(['void', 'preview_pdf']);
        expect(doc.currentSigner, role).toBeNull();
        await expectAbsent(d, d.contractId, signingCalls);
      }
      expect(provider.calls).toEqual([]);

      expect(await t.d.withdraw(sent)).toMatchObject({ status: 200 });
      expect(await t.d.abandon(sent)).toMatchObject({ status: 200 });
    });

    it('案件生效中：留著的草稿不能編輯、送簽與刪除，內容不變；已簽完的合約同樣回應', async () => {
      const { signed, spare } = await activeWithSpareDraft();
      await endMandate(signed);
      const before = await contractRow(spare, spare.contractId);
      expect((await docOf(spare)).actions).toEqual(['preview_pdf']);
      await expectAbsent(spare, spare.contractId, draftCalls);
      await expectAbsent(signed, signed.contractId, (id) => ({ ...draftCalls(id), ...signingCalls(id), ...paperCalls(id) }));
      expect(await contractRow(spare, spare.contractId)).toEqual(before);
    });

    it('案件在退租中與結算中：不能補抓簽署文件', async () => {
      const { signed } = await activeWithSpareDraft();
      await endMandate(signed);
      for (const state of ['active', 'move_out', 'settling']) {
        if (state !== 'active') await setCaseState(signed, state);
        await expectAbsent(signed, signed.contractId, refetchCalls);
      }
    });

    it('例外清單照舊說明案件的狀態：案件生效中時，放棄案件回 409', async () => {
      const { signed } = await activeWithSpareDraft();
      await endMandate(signed);
      expect(await t.d.abandon(signed)).toMatchObject({ status: 409, body: { code: 'wrong_state' } });
    });
  });

  it('不動產說明書在簽署中、案件停在草稿：委託有效時能重寄與取得連結，終止之後不能，仍能撤回', async () => {
    const d = await signingDisclosure();
    await setCaseState(d, 'draft');
    const documentId = await disclosureIdOf(d);
    const calls = (id: string): Record<string, Call> => ({
      resend: () => postResendDocument(req('POST'), params({ id: d.caseId, documentId: id })),
      signLink: () => getDocumentSignLink(req('GET'), params({ id: d.caseId, documentId: id })),
    });
    provider.calls.length = 0;
    expect(await statusesOf(d, calls(documentId))).toEqual({ resend: 200, signLink: 200 });
    expect([...provider.calls].sort()).toEqual(['resend', 'sign_link']);

    await terminateMandate(d);
    provider.calls.length = 0;
    await expectAbsent(d, documentId, calls);
    expect(provider.calls).toEqual([]);
    expect((await callAs(d.host, () => postVoidDocument(req('POST'), params({ id: d.caseId, documentId })))).status).toBe(200);
  });
});
