import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventDescription } from '@/lib/case-display';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { listCaseEvents } from '@/lib/case-store/repository';
import { getContract } from '@/lib/contracts';
import { buildObjectKey, sha256Hex, type FileStore } from '@/lib/file-store';
import { setMailer } from '@/lib/mailer';
import { createMockMailer, type MockMailer } from '@/lib/mailer/mock-mailer';
import { drainNotificationEmails } from '@/lib/notifications';
import { withTx } from '@/lib/pg/database';
import { actAsContext, actAsError, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { Unauthenticated } from '@/lib/request-context';
import { PUT as putContract } from '../contracts/[id]/route';
import { POST as postContract } from '../contracts/route';
import { GET as getLink } from '../sublease-consent/[code]/route';
import { GET as getFile } from '../sublease-consent/[code]/file/route';
import { POST as issueLink } from './[id]/sublease-consent-delivery/link/route';
import { GET as getStatus, POST as resend } from './[id]/sublease-consent-delivery/route';

// #1053：轉租案件生效時把附件二交給次承租人（條例第 29 條第 2 項，ADR-0112 決議 5、ADR-0100 決議 3、4、5、7）。
// 接縫是簽完事件（onContractOutcomeForCase）、業者端的 route、公開的下載 route 與 Mailer。
// 甲組織（kit.orgA）是包租業者，乙組織（kit.orgB）是屋主。連結的期限、上限與觸發器在 src/lib/sublease-consent-delivery/delivery-suite.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const files = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: (): Pick<FileStore, 'read'> => ({ read: async (key) => files.get(String(key)) ?? null }),
}));

const OWNER_PARTY = newUlid();
const TENANT_EMAIL = 'miss-li@example.com';
const ADDRESS = '臺北市大安區和平東路一段 1 號 3 樓';
const PDF = new TextEncoder().encode('%PDF-附件二');

let kit: RouteDb;
let mailer: MockMailer;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  files.clear();
  vi.stubEnv('APP_ORIGIN', 'https://rent.example.com');
  mailer = createMockMailer();
  setMailer(mailer);
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]).then(() => undefined));
  actAsPractice();
  return () => {
    setMailer(undefined);
    vi.unstubAllEnvs();
  };
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const codeCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const req = (method = 'GET', body?: unknown) => new NextRequest('http://localhost/api/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
function actAsPractice(role: 'admin' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
}
const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const asOwnerOf = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

/** 包租案件上出租人已簽完、已保存的附件二。 */
async function signConsent(masterCaseId: string): Promise<void> {
  const documentId = newUlid();
  const taskId = newUlid();
  const key = buildObjectKey(kit.orgA, 'sign-tasks', taskId, 'signed.pdf');
  files.set(String(key), PDF);
  await asOwnerOf(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', $4::jsonb)`, [documentId, kit.orgA, masterCaseId, JSON.stringify({ units: [{ address: ADDRESS }] })]);
  await asOwnerOf(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [documentId]);
  await asOwnerOf(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'sublease_consent', $4)`, [taskId, kit.orgA, `ref-${taskId}`, documentId]);
  await asOwnerOf(
    `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type) VALUES ($1, $2, $3, 'signed_pdf', 'saved', '附件二.pdf', $4, $5, $6, 'application/pdf')`,
    [newUlid(), kit.orgA, taskId, String(key), sha256Hex(PDF), PDF.byteLength],
  );
  await asOwnerOf(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [documentId]);
}

/** 走到轉租案件生效：建案、填約、送簽、全員簽完。 */
async function effectiveSublease(options: { complete?: boolean } = {}): Promise<string> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const master = (await json(await postContract(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId })))).data;
  await signConsent(master.case_id);
  await activateCase(kit, kit.orgA, master.case_id);
  const sub = (await json(await postContract(req('POST', { property_id: g.propertyId, case_kind: 'sublease' })))).data;
  const fields = { tenantName: '李小姐', tenantEmail: TENANT_EMAIL, startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, deposit: 40000, payDay: 5, propertyAddress: ADDRESS, terms: { scope: 'whole' } };
  expect((await putContract(req('PUT', { fields }), ctx(sub.id))).status).toBe(200);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, sub.id))!));
  if (options.complete === false) return sub.case_id;
  await asOwnerOf(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [sub.id]);
  await inPractice((tx) => onContractOutcomeForCase(tx, sub.id, { type: 'completed' }));
  return sub.case_id;
}

const statusOf = async (caseId: string) => (await json(await getStatus(req(), ctx(caseId)))).data;
const timeline = async (caseId: string) => (await inPractice((tx) => listCaseEvents(tx, caseId))).filter((e) => e.type === 'sublease_consent_delivery').map(eventDescription);
const consentMails = () => mailer.sent.filter((m) => m.kind === 'sublease.consent_delivery');
const codeIn = (text: string) => /\/sublease-consent\/([A-Za-z0-9_-]{43})/.exec(text)![1];

describe('轉租案件生效時交付附件二', () => {
  it('寄信給次承租人，信附免登入連結；沒有登入也下載得到出租人簽的附件二；事件、狀態與稽核都有紀錄', async () => {
    const caseId = await effectiveSublease();
    expect(await statusOf(caseId)).toMatchObject({ applicable: true, state: 'sending', mailBlock: null, linkAvailable: true, recipient: { name: '李小姐', email: TENANT_EMAIL } });

    await drainNotificationEmails(kit.orgA, 10);
    expect(consentMails()).toHaveLength(1);
    const [mail] = consentMails();
    expect(mail).toMatchObject({ to: TENANT_EMAIL, from: 'A 組織' });
    expect(mail.text).toContain('https://rent.example.com/sublease-consent/');
    for (const secret of ['20000', '40000', '李小姐', '王大明']) expect(mail.text, secret).not.toContain(secret);

    actAsError(new Unauthenticated());
    const code = codeIn(mail.text);
    expect((await json(await getLink(req(), codeCtx(code)))).data).toEqual({ practice_name: 'A 組織', property_address: ADDRESS });
    const file = await getFile(req(), codeCtx(code));
    expect(file.status).toBe(200);
    expect(file.headers.get('cache-control')).toBe('no-store');
    expect(file.headers.get('referrer-policy')).toBe('no-referrer');
    expect(file.headers.get('content-disposition')).toContain('attachment;');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);

    actAsPractice();
    const after = await statusOf(caseId);
    expect(after).toMatchObject({ state: 'sent', firstDownloadedAt: expect.any(String), linkExpiresAt: expect.any(String), deliveries: [{ origin: 'case_activated', result: 'sent', sentAt: expect.any(String), recipientEmail: TENANT_EMAIL }] });
    expect(JSON.stringify(after)).not.toContain(code);
    expect(await timeline(caseId)).toEqual(['轉租同意確認書交付次承租人：已排入寄送', '轉租同意確認書交付次承租人：已寄出交付信']);
    const audits = await inPractice(async (tx) => (await tx.query<{ action: string; payload: unknown }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'sublease_consent_delivery.%' ORDER BY seq`)).rows);
    expect(audits.map((a) => a.action)).toEqual(['sublease_consent_delivery.create', 'sublease_consent_delivery.send', 'sublease_consent_delivery.download']);
    expect(JSON.stringify(audits)).not.toMatch(/@|李小姐/);
  });

  it('示範站不寄信：不寫成已寄出，業者取得連結轉交，次承租人用連結下載', async () => {
    setMailer(undefined);
    const caseId = await effectiveSublease();
    expect(await statusOf(caseId)).toMatchObject({ state: 'not_delivered', mailBlock: 'mail_off', linkAvailable: true });
    const refused = await resend(req('POST'), ctx(caseId));
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'sublease_consent_mail_off' });

    const issued = await issueLink(req('POST'), ctx(caseId));
    expect(issued.status).toBe(201);
    const { link_path, link_expires_at } = (await json(issued)).data;
    expect((await getFile(req(), codeCtx(codeIn(link_path)))).status).toBe(200);
    expect(await statusOf(caseId)).toMatchObject({ state: 'link_issued', linkExpiresAt: link_expires_at });
    expect(await timeline(caseId)).toEqual(['轉租同意確認書交付次承租人：沒有寄信，待業者取得連結轉交', '轉租同意確認書交付次承租人：業者已取得連結轉交']);
  });

  it('寄送失敗照實寫，重寄後次承租人收到新的連結，舊的失效', async () => {
    const caseId = await effectiveSublease();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => ({ send: async () => Promise.reject(new Error('寄信服務中斷')), listSent: async () => [] }) });
    const failed = await statusOf(caseId);
    expect(failed).toMatchObject({ state: 'sending', deliveries: [{ sentAt: null }] }); // 還會重試
    await asOwnerOf(`UPDATE org.outbox SET status = 'dead' WHERE action = 'send_email'`, []);
    expect(await statusOf(caseId)).toMatchObject({ state: 'failed', deliveries: [{ result: 'failed', failureReason: '寄信服務暫時失敗' }] });
    expect(await timeline(caseId)).toHaveLength(1);

    expect((await resend(req('POST', { to: 'attacker@example.com' }), ctx(caseId))).status).toBe(201);
    expect(consentMails().map((m) => m.to)).toEqual([TENANT_EMAIL]);
    const first = codeIn(consentMails()[0].text);
    expect(await statusOf(caseId)).toMatchObject({ state: 'sent', deliveries: [{ origin: 'resend' }, { origin: 'case_activated' }] });
    expect((await resend(req('POST'), ctx(caseId))).status).toBe(201);
    expect((await getFile(req(), codeCtx(first))).status).toBe(404);
  });

  it('還沒生效：不產生交付，不能重寄或取得連結', async () => {
    const caseId = await effectiveSublease({ complete: false });
    expect(await statusOf(caseId)).toMatchObject({ applicable: false, state: null, deliveries: [] });
    expect(await timeline(caseId)).toEqual([]);
    for (const act of [resend, issueLink]) expect((await act(req('POST'), ctx(caseId))).status).toBeGreaterThanOrEqual(400);
  });

  it('交付失敗不讓簽完事件回滾：案件照常生效，沒有半套資料', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await kit.asOwner(async (db) => {
      await db.query(`CREATE FUNCTION org.test_fail_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '測試'; END $$`);
      await db.query(`CREATE TRIGGER test_fail_delivery BEFORE INSERT ON org.sublease_consent_deliveries FOR EACH ROW EXECUTE FUNCTION org.test_fail_delivery()`);
    });
    const caseId = await effectiveSublease();
    const [row] = await inPractice(async (tx) => (await tx.query<{ state: string; mails: number }>(`SELECT state, (SELECT count(*)::int FROM org.notification_emails WHERE kind = 'sublease.consent_delivery') AS mails FROM org.cases WHERE id = $1`, [caseId])).rows);
    expect(row).toEqual({ state: 'active', mails: 0 });
    expect(await statusOf(caseId)).toMatchObject({ applicable: true, state: 'not_delivered', linkAvailable: true, deliveries: [] });
    vi.mocked(console.error).mockRestore();
  });
});

describe('誰讀得到、操作得到', () => {
  it('屋主、別的組織：三個入口的回應都與案件不存在相同；檢視者能讀不能寄', async () => {
    const caseId = await effectiveSublease();
    const calls = [getStatus, resend, issueLink];
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
    for (const call of calls) expect(await snap(await call(req('POST'), ctx(caseId)))).toEqual(await snap(await call(req('POST'), ctx(newUlid()))));
    actAsPractice('viewer');
    expect((await getStatus(req(), ctx(caseId))).status).toBe(200);
    for (const call of [resend, issueLink]) expect((await call(req('POST'), ctx(caseId))).status).toBeGreaterThanOrEqual(400);
    expect(consentMails()).toEqual([]);
  });

  it('無效的連結：格式錯誤、查無、已作廢，兩個公開 route 的回應逐位元相同', async () => {
    const caseId = await effectiveSublease();
    const old = codeIn((await json(await issueLink(req('POST'), ctx(caseId)))).data.link_path);
    await issueLink(req('POST'), ctx(caseId));
    const answers = [];
    for (const code of ['short', 'A'.repeat(43), old]) for (const route of [getLink, getFile]) answers.push(await snap(await route(req(), codeCtx(code))));
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0].status).toBe(404);
  });

  it('檔案遺失或內容不符：同一個 404，不回內容', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const caseId = await effectiveSublease();
    const code = codeIn((await json(await issueLink(req('POST'), ctx(caseId)))).data.link_path);
    for (const key of files.keys()) files.set(key, new TextEncoder().encode('被改過'));
    expect((await getFile(req(), codeCtx(code))).status).toBe(404);
    vi.mocked(console.error).mockRestore();
  });
});
