import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { onContractOutcomeForCase } from '@/lib/case-store/contract-subscription';
import { DATA_DIR } from '@/lib/db';
import { setMailer } from '@/lib/mailer';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { FILLED_MASTER_ANNEXES } from '@/lib/master-lease-annex/filled.fixture';
import { defaultStatusAnnex } from '@/lib/status-annex';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as advanceDocument } from '../cases/[id]/documents/[documentId]/advance/route';
import { GET as documentFile } from '../cases/[id]/documents/[documentId]/file/route';
import { GET as deliveryStatus } from '../cases/[id]/sublease-consent-delivery/route';
import { POST as issueLink } from '../cases/[id]/sublease-consent-delivery/link/route';
import { POST as resendConsent } from '../cases/[id]/documents/sublease-consent/send/route';
import { POST as postAbandon } from '../cases/[id]/abandon/route';
import { GET as getCase } from '../cases/[id]/route';
import { POST as advance } from '../mock/advance/route';
import { POST as copyContract } from './[id]/copy/route';
import { PUT as putContract } from './[id]/route';
import { GET as getPdf } from './[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { POST as postContract } from './route';
import { checkSend, checkThenSend } from './send-check-test-kit';
import { sendContractForSigning, type ContractSendDeps } from '@/lib/contracts/send';
import { signing } from '@/lib/signing-module';

// 包租契約書與附件二（#855，ADR-0112 決議 4、5）：同一個動作送出，兩份都完成案件才生效。接縫是 route handler 的 response。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'master-lease-consent-')) };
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
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '王大明')`, [OWNER]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

/** 填完的包租草稿：欄位、三份附件、指派與契約本文的簽名框。 */
async function readyDraft(signingMethod: 'online' | null = 'online'): Promise<{ id: string; caseId: string }> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  const created = await postContract(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
  expect(created.status).toBe(201);
  const { id, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
  const { options } = (await json(await getPractitioners(req('GET'), params({ id })))).data;
  const seat = options.seats[0];
  const entity = seat.entities[0];
  expect((await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), params({ id }))).status).toBe(200);
  const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const put = await putContract(
    req('PUT', {
      fields: { startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000, deposit: 60000, payDay: 5, ...FILLED_MASTER_ANNEXES, terms: { partyB: { representative: '王代表' } } },
      ...(signingMethod ? { signing_method: signingMethod } : {}),
      signature_fields: [
        { id: 'a', signer: 'party_a', ...box },
        { id: 'b', signer: 'party_b', ...box, y: 0.3 },
        { id: 'p', signer: 'practitioner', slot: seat.ruleId, ...box, y: 0.5 },
      ],
    }),
    params({ id }),
  );
  expect(put.status).toBe(200);
  return { id, caseId };
}

const detailOf = async (caseId: string) => {
  const detail = await loadCaseDetail(caseId);
  if (detail.kind !== 'ok') throw new Error('讀不到案件');
  return detail;
};
// 送簽前先問送簽前檢查 API，斷言兩者一致（#1116）
const sendOk = async (id: string, payload?: { method: 'online' | 'paper' }) => {
  const { res } = await checkThenSend(id, payload?.method);
  expect({ status: res.status, body: await json(res) }).toMatchObject({ status: 200, body: { data: { id } } });
};
const advanceContract = (id: string, event: string) => advance(req('POST', { contract_id: id, event }));
const signersOf = (subjectId: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
    (await tx.query<{ role: string; email: string }>(`SELECT s.role, s.email FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = $1 ORDER BY s.position`, [subjectId])).rows,
  );

describe('線上簽署', () => {
  it('案件詳情 API 帶出案件文件的編號與狀態，主辦組織拿它對附件二模擬簽署、下載已簽檔（#903：舊案件頁的按鈕改走 API）', async () => {
    const { id, caseId } = await readyDraft();
    const before = (await json(await getCase(req('GET'), params({ id: caseId })))).data;
    expect(before.documents).toEqual([expect.objectContaining({ type: 'sublease_consent', id: null, status: null })]);
    await sendOk(id);
    const sent = (await json(await getCase(req('GET'), params({ id: caseId })))).data;
    const [consent] = sent.documents as Array<{ type: string; id: string; status: string }>;
    expect(consent).toMatchObject({ type: 'sublease_consent', status: 'signing' });
    expect(consent.id).toEqual(expect.any(String));
    // 編號可直接用在文件的模擬簽署
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: caseId, documentId: consent.id }))).status).toBe(200);
    const done = (await json(await getCase(req('GET'), params({ id: caseId })))).data;
    expect(done.documents[0]).toMatchObject({ id: consent.id, status: 'completed' });
  });

  it('範本 v5 線上簽署不要求立約日：沒填也送得出去，附件二寫租賃雙方完成電子簽署之日（#1315）', async () => {
    const { id, caseId } = await readyDraft();
    expect((await putContract(req('PUT', { fields: { contractDate: '' } }), params({ id }))).status).toBe(200);
    await sendOk(id);
    const consent = (await detailOf(caseId)).documents![0];
    expect(consent.status).toBe('signing');
    const stored = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ field_values: Record<string, unknown> }>('SELECT field_values FROM org.documents WHERE id = $1', [consent.id])).rows[0].field_values,
    );
    expect(stored).toMatchObject({ templateVersion: 2, signingMethod: 'online', masterLeaseContractDate: null });
  });

  it('一次送出兩份，附件二只有出租人簽；契約書先完成時案件仍在簽署中，附件二完成才生效', async () => {
    const { id, caseId } = await readyDraft();
    await sendOk(id);
    const sent = await detailOf(caseId);
    const consent = sent.documents![0];
    expect(consent).toMatchObject({ type: 'sublease_consent', status: 'signing' });
    expect(await signersOf(consent.id!)).toEqual([{ role: 'party_a', email: 'owner@example.com' }]);
    expect((await signersOf(id)).map((s) => s.email)).toContain('owner@example.com');

    expect((await advanceContract(id, 'completed')).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('signing');
    expect((await advanceDocument(req('POST', { event: 'completed' }), params({ id: caseId, documentId: consent.id! }))).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('active');
    // 轉租時把這一份交給次承租人（條例第 29 條第 2 項）
    expect((await documentFile(req('GET'), params({ id: caseId, documentId: consent.id! }))).status).toBe(200);
  });

  it('附件二被拒簽：案件不生效；能重送，也能在雙方同意終止契約後放棄', async () => {
    const { id, caseId } = await readyDraft();
    await sendOk(id);
    const consent = (await detailOf(caseId)).documents![0];
    expect((await advanceContract(id, 'completed')).status).toBe(200);
    expect((await advanceDocument(req('POST', { event: 'declined', reason: '不同意' }), params({ id: caseId, documentId: consent.id! }))).status).toBe(200);
    const declined = await detailOf(caseId);
    expect(declined).toMatchObject({ case: { state: 'signing' }, abandonBlocker: 'completed_contract_needs_agreement' });
    expect(declined.documents![0]).toMatchObject({ status: 'declined', canSend: true });

    expect((await resendConsent(req('POST'), params({ id: caseId }))).status).toBe(200);
    const again = await detailOf(caseId);
    expect(again.documents![0]).toMatchObject({ status: 'signing' });
    expect(again.documents![0].id).not.toBe(consent.id);
    expect((await advanceDocument(req('POST', { event: 'declined' }), params({ id: caseId, documentId: again.documents![0].id! }))).status).toBe(200);

    const abandoned = await postAbandon(req('POST', { contract_ended_by_agreement: true, reason: '出租人不同意轉租' }), params({ id: caseId }));
    expect(abandoned.status).toBe(200);
    const closed = await detailOf(caseId);
    expect(closed.case.state).toBe('aborted');
    expect(closed.contracts[0]).toMatchObject({ id, status: 'completed' });
  });
});

describe('還沒選簽署方式（#1137、#1315）', () => {
  it('不要求立約日：送簽前還差只有選簽署方式', async () => {
    const { id } = await readyDraft(null);
    expect((await putContract(req('PUT', { fields: { contractDate: '' } }), params({ id }))).status).toBe(200);
    const check = await checkSend(id);
    expect(check.method).toBeNull();
    expect(check.reasons.map((r) => r.field ?? r.code)).not.toContain('立約日');
    expect(check.reasons[0]?.code).toBe('signing_method_required');
    expect(check.reasons.map((r) => r.code)).not.toContain('consent_not_sendable');
    expect(check.reasons).toHaveLength(1);
  });
});

describe('紙本簽署', () => {
  it('缺立約日：兩份都不送（#1315：範本 v5 只有紙本要填）', async () => {
    const { id, caseId } = await readyDraft();
    expect((await putContract(req('PUT', { fields: { contractDate: '' } }), params({ id }))).status).toBe(200);
    const { res } = await checkThenSend(id, 'paper');
    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain('立約日');
    expect((await detailOf(caseId)).case.state).toBe('draft');
  });

  it('附件二接在契約書後面一起列印，沒有自己的簽署任務，跟著契約書一起完成', async () => {
    const { id, caseId } = await readyDraft();
    const online = await PDFDocument.load(new Uint8Array(await (await getPdf(req('GET'), params({ id }))).arrayBuffer()));
    await sendOk(id, { method: 'paper' });
    const paper = await PDFDocument.load(new Uint8Array(await (await getPdf(req('GET'), params({ id }))).arrayBuffer()));
    expect(paper.getPageCount()).toBeGreaterThan(online.getPageCount());

    const consent = (await detailOf(caseId)).documents![0];
    expect(consent.status).toBe('signing');
    expect(await signersOf(consent.id!)).toEqual([]);

    // 掃描檔上傳、出租人確認之後，簽署模組回報契約書完成。這裡直接走案件的訂閱
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [id]);
      await onContractOutcomeForCase(tx, id, { type: 'completed' });
    });
    const done = await detailOf(caseId);
    expect(done.case.state).toBe('active');
    expect(done.documents![0].status).toBe('completed');
    // 生效後的處理也要做：申請完成、台帳建立
    const [request] = await kit.asOwner(async (db) => (await db.query<{ status: string }>('SELECT status FROM registry.mandate_requests')).rows);
    expect(request.status).toBe('completed');
    const ledgers = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query('SELECT 1 FROM org.deposit_ledgers WHERE case_id = $1', [caseId]));
    expect(ledgers.rows).toHaveLength(1);
  });
});

describe('轉租契約書送簽時交付附件二（#1053）：走真正的送簽路徑', () => {
  /** 包租案件生效之後建立轉租草稿，指派執業人員並填齊欄位。 */
  async function readySublease(masterCaseId: string): Promise<{ id: string; caseId: string }> {
    const [{ property_id: propertyId }] = (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query<{ property_id: string }>('SELECT property_id FROM org.cases WHERE id = $1', [masterCaseId]))).rows;
    const created = (await json(await postContract(req('POST', { property_id: propertyId, case_kind: 'sublease' })))).data as { id: string; case_id: string };
    const { options } = (await json(await getPractitioners(req('GET'), params({ id: created.id })))).data;
    const seat = options.seats[0];
    const entity = seat.entities[0];
    expect((await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0].id }] }), params({ id: created.id }))).status).toBe(200);
    const annex = defaultStatusAnnex();
    const fields = {
      tenantName: '李小姐', tenantEmail: 'miss-li@example.com', startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, deposit: 40000, payDay: 5,
      terms: { scope: 'whole', partyA: { representative: '王代表' }, partyB: { mailingAddress: '台北市士林區某路 3 號' } },
      statusAnnex: { ...annex, rows: annex.rows.map((r) => ({ ...r, status: 'normal' as const })) },
    };
    expect((await putContract(req('PUT', { fields, signing_method: 'online' }), params({ id: created.id }))).status).toBe(200);
    return { id: created.id, caseId: created.case_id };
  }
  const deliveryOf = async (caseId: string) => (await json(await deliveryStatus(req('GET'), params({ id: caseId })))).data;

  it('包租與附件二都用紙本簽：沒有電子檔，轉租紙本送簽時照實記錄，不擋送簽，不能取得連結', async () => {
    const master = await readyDraft();
    await sendOk(master.id, { method: 'paper' });
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [master.id]);
      await onContractOutcomeForCase(tx, master.id, { type: 'completed' });
    });
    const sub = await readySublease(master.caseId);
    await sendOk(sub.id, { method: 'paper' });
    const status = await deliveryOf(sub.caseId);
    expect(status).toMatchObject({ applicable: true, linkAvailable: false, recipients: [{ relation: 'lessee', name: '李小姐', state: 'not_delivered', mailBlock: 'no_file', deliveries: [{ origin: 'contract_sent', result: 'not_sent' }] }] });
    const refused = await issueLink(req('POST', { recipient_party_id: status.recipients[0].partyId }), params({ id: sub.caseId }));
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'sublease_consent_no_file' });
  });

  it('附件二線上簽、轉租契約書紙本送簽：和線上送簽一樣，送簽時就交付', async () => {
    const master = await readyDraft();
    await sendOk(master.id);
    expect((await advanceContract(master.id, 'completed')).status).toBe(200);
    const consent = (await detailOf(master.caseId)).documents![0];
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: master.caseId, documentId: consent.id! }))).status).toBe(200);
    vi.stubEnv('APP_ORIGIN', 'https://rent.example.com');
    const mailer = createMockMailer();
    setMailer(mailer);
    try {
      const sub = await readySublease(master.caseId);
      await sendOk(sub.id, { method: 'paper' });
      // 送簽的回應之前就派送，不等排程
      expect(mailer.sent.filter((m) => m.kind === 'sublease.consent_delivery').map((m) => m.to)).toEqual(['miss-li@example.com']);
      expect(await deliveryOf(sub.caseId)).toMatchObject({ linkAvailable: true, recipients: [{ state: 'sent', deliveries: [{ origin: 'contract_sent', result: 'sent' }] }] });
    } finally {
      setMailer(undefined);
      vi.stubEnv('APP_ORIGIN', undefined);
    }
  });
});

describe('紙本簽署的延遲補送（#856 第四次審查）', () => {
  /** 案件、契約書、附件二與契約書的紙本簽署任務都改成幾天前建立（測試用擁有者身分關掉觸發器，只有測試這樣做）。 */
  async function backdateAll(caseId: string, contractId: string, documentId: string, at: Date) {
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      for (const [table, triggers, where, id] of [
        ['org.cases', ['cases_time_guard'], 'id', caseId],
        ['org.contracts', ['contracts_time_guard'], 'id', contractId],
        ['org.documents', ['documents_time_guard', 'documents_guard'], 'id', documentId],
        ['org.sign_tasks', ['sign_tasks_time_guard'], 'subject_id', contractId],
      ] as const) {
        for (const t of triggers) await db.exec(`ALTER TABLE ${table} DISABLE TRIGGER ${t}`);
        await db.query(`UPDATE ${table} SET created_at = $2 WHERE ${where} = $1`, [id, at]);
        for (const t of triggers) await db.exec(`ALTER TABLE ${table} ENABLE TRIGGER ${t}`);
      }
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  }

  it('對方兩天前確認、業者今天才補送完成事件：附件二跟著完成，案件進入生效（事件時間早於現在 5 分鐘以上也收）', async () => {
    const { id, caseId } = await readyDraft();
    await sendOk(id, { method: 'paper' });
    const consent = (await detailOf(caseId)).documents![0];
    const DAY = 24 * 3_600_000;
    await backdateAll(caseId, id, consent.id!, new Date(Date.now() - 3 * DAY));
    const confirmedAt = new Date(Date.now() - 2 * DAY);
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [id]);
      await onContractOutcomeForCase(tx, id, { type: 'completed' }, confirmedAt);
    });
    const done = await detailOf(caseId);
    expect(done.case.state).toBe('active');
    expect(done.documents![0].status).toBe('completed');
  });
});

describe('附件二已完成、契約書被拒簽', () => {
  async function declinedContract() {
    const { id, caseId } = await readyDraft();
    await sendOk(id);
    const consent = (await detailOf(caseId)).documents![0];
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: caseId, documentId: consent.id! }))).status).toBe(200);
    expect((await advanceContract(id, 'declined')).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('signing');
    const copied = await copyContract(req('POST'), params({ id }));
    expect(copied.status).toBe(201);
    const nextId = (await json(copied)).data.id as string;
    expect((await putContract(req('PUT', { signing_method: 'online' }), params({ id: nextId }))).status).toBe(200); // 複製的草稿還沒選簽署方式（#1137）
    return { caseId, consentId: consent.id!, nextId };
  }

  it('內容沒有變：重送契約書，出租人不必重簽附件二', async () => {
    const { caseId, consentId, nextId } = await declinedContract();
    await sendOk(nextId);
    expect((await detailOf(caseId)).documents![0]).toMatchObject({ id: consentId, status: 'completed' });
    expect((await advanceContract(nextId, 'completed')).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('active');
  });

  it('租期改了：附件二另建一份重簽，兩份都完成才生效', async () => {
    const { caseId, consentId, nextId } = await declinedContract();
    expect((await putContract(req('PUT', { fields: { endDate: '2028-12-31' } }), params({ id: nextId }))).status).toBe(200);
    await sendOk(nextId);
    const again = await detailOf(caseId);
    expect(again.case.state).toBe('signing');
    expect(again.documents![0].status).toBe('signing');
    expect(again.documents![0].id).not.toBe(consentId);
    expect((await advanceContract(nextId, 'completed')).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('signing');
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: caseId, documentId: again.documents![0].id! }))).status).toBe(200);
    expect((await detailOf(caseId)).case.state).toBe('active');
  });
});

// #1720 失敗卻留下一半 4：重送時要換掉已簽完的附件二，但契約書沒有送成。已簽完的那一份不得被作廢
describe('重送包租契約書失敗時，已簽完的附件二不變（#1720）', () => {
  const inOrg: ContractSendDeps['inOrg'] = (fn) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const documentsOf = (caseId: string) =>
    inOrg(async (tx) => (await tx.query<{ id: string; status: string }>('SELECT id, status FROM org.documents WHERE case_id = $1 ORDER BY created_at, id', [caseId])).rows);

  /** 附件二已簽完、契約書被拒簽，複製出新草稿並改了租期：重送時附件二要另建一份重簽。 */
  async function changedAfterDecline(method: 'online' | 'paper') {
    const { id, caseId } = await readyDraft();
    await sendOk(id);
    const consent = (await detailOf(caseId)).documents![0];
    expect((await advanceDocument(req('POST', { event: 'signed' }), params({ id: caseId, documentId: consent.id! }))).status).toBe(200);
    expect((await advanceContract(id, 'declined')).status).toBe(200);
    const nextId = (await json(await copyContract(req('POST'), params({ id })))).data.id as string;
    expect((await putContract(req('PUT', { signing_method: method, fields: { endDate: '2028-12-31', ...(method === 'paper' ? { contractDate: '2026-12-01' } : {}) } }), params({ id: nextId }))).status).toBe(200);
    return { caseId, consentId: consent.id!, nextId };
  }

  it.each(['online', 'paper'] as const)('簽署服務商建立任務失敗（%s）：送簽失敗，已簽完的附件二仍是已完成，沒有多出草稿', async (method) => {
    const { caseId, consentId, nextId } = await changedAfterDecline(method);
    const result = await sendContractForSigning({ inOrg, signing: { send: async () => Promise.reject(new Error('簽署服務商暫時無法使用')) } }, nextId, null);
    expect(result.kind).toBe('signing_failed');
    expect(await documentsOf(caseId)).toEqual([{ id: consentId, status: 'completed' }]);
    expect((await detailOf(caseId)).documents![0]).toMatchObject({ id: consentId, status: 'completed' });
    // 之後照常重送：這時才另建一份重簽
    await sendOk(nextId, method === 'paper' ? { method } : undefined);
    const docs = await documentsOf(caseId);
    expect(docs.map((d) => d.status)).toEqual(['completed', 'signing']);
    // 案件的文件項目改指向新的那一份，舊的留著當紀錄（ADR-0006）
    expect((await detailOf(caseId)).documents![0]).toMatchObject({ id: docs[1].id, status: 'signing' });
  });
});

describe('兩個人同時送簽同一份草稿，中間改過內容（#1589）', () => {
  it.each(['online', 'paper'] as const)('讀到舊內容的那一次不得覆寫附件二：系統留存的附件二和契約書相同（%s）', async (method) => {
    const { id, caseId } = await readyDraft();
    expect((await putContract(req('PUT', { signing_method: method }), params({ id }))).status).toBe(200);
    const inOrg: ContractSendDeps['inOrg'] = (fn) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
    const signal = () => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    };
    const newerPrepared = signal();
    const olderFinished = signal();
    let newer: ReturnType<typeof sendContractForSigning> | undefined;
    let calls = 0;
    // 舊的那一次：讀完契約、還沒寫附件二時，別人改了迄日並重新送簽。新的那一次備好附件二之後，舊的才繼續
    const older = await sendContractForSigning(
      {
        signing,
        inOrg: async (fn) => {
          calls += 1;
          if (calls === 3) {
            expect((await putContract(req('PUT', { fields: { endDate: '2028-12-31' } }), params({ id }))).status).toBe(200);
            newer = sendContractForSigning(
              {
                inOrg,
                signing: {
                  send: async (...args) => {
                    newerPrepared.open();
                    await olderFinished.opened;
                    return signing.send(...args);
                  },
                },
              },
              id,
              null,
            );
            await Promise.race([newerPrepared.opened, newer]);
          }
          return inOrg(fn);
        },
      },
      id,
      null,
    );
    olderFinished.open();
    expect(older).toMatchObject({ kind: 'refused', status: 409, extra: { code: 'content_changed' } });
    expect(await newer).toMatchObject({ kind: 'sent' });
    const stored = await inOrg(async (tx) => (await tx.query<{ field_values: unknown }>('SELECT field_values FROM org.documents WHERE case_id = $1', [caseId])).rows);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored[0].field_values)).toContain('2028-12-31');
    expect(JSON.stringify(stored[0].field_values)).not.toContain('2029-12-31');
  });
});
