import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventDescription } from '@/lib/case-display';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { listCaseEvents, listCaseMembers } from '@/lib/case-store/repository';
import { getContract } from '@/lib/contracts';
import { hashDeliveryCode } from '@/lib/sublease-consent-delivery/link';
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
import { POST as copyContract } from '../contracts/[id]/copy/route';
import { POST as abandon } from './[id]/abandon/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';
import { POST as addMember } from './[id]/members/route';
import { POST as issueLink } from './[id]/sublease-consent-delivery/link/route';
import { GET as getStatus, POST as resend } from './[id]/sublease-consent-delivery/route';

// #1053：轉租契約書送簽時把附件二交給每一位承租人與共同承租人（條例第 29 條第 2 項，ADR-0112 決議 5、ADR-0100 決議 3、4、5、7）。
// 接縫是送簽與簽署結果的事件（onContractSentForCase、onContractOutcomeForCase）、成員的 route、業者端的 route、公開的下載 route 與 Mailer。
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
/** 公開入口的回應：狀態、本文與全部標頭（依名稱排序）。 */
const publicSnap = async (res: Response) => ({ status: res.status, body: await res.text(), headers: Object.fromEntries([...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b))) });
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

const send = async (contractId: string) => {
  await asOwnerOf(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
  await inPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, contractId))!));
};
const settle = async (contractId: string, type: 'completed' | 'declined' | 'voided') => {
  await asOwnerOf(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, type]);
  await inPractice((tx) => onContractOutcomeForCase(tx, contractId, type === 'declined' ? { type, reason: '不租了' } as never : { type } as never));
};

/** 走到轉租契約書送簽：建案、填約、送簽。 */
async function sentSublease(): Promise<{ caseId: string; contractId: string }> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const master = (await json(await postContract(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId })))).data;
  await signConsent(master.case_id);
  await activateCase(kit, kit.orgA, master.case_id);
  const sub = (await json(await postContract(req('POST', { property_id: g.propertyId, case_kind: 'sublease' })))).data;
  const fields = { tenantName: '李小姐', tenantEmail: TENANT_EMAIL, startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, deposit: 40000, payDay: 5, propertyAddress: ADDRESS, terms: { scope: 'whole' } };
  expect((await putContract(req('PUT', { fields }), ctx(sub.id))).status).toBe(200);
  await send(sub.id);
  return { caseId: sub.case_id, contractId: sub.id };
}

const statusOf = async (caseId: string) => (await json(await getStatus(req(), ctx(caseId)))).data;
const timeline = async (caseId: string) => (await inPractice((tx) => listCaseEvents(tx, caseId))).filter((e) => e.type === 'sublease_consent_delivery').map(eventDescription);
/** 唯一的收件人（承租人）的狀態。 */
const lesseeOf = async (caseId: string) => (await statusOf(caseId)).recipients[0];
const partyIdOf = async (caseId: string): Promise<string> => (await lesseeOf(caseId)).partyId;
const drain = () => drainNotificationEmails(kit.orgA, 10);
const toLessee = async (caseId: string) => req('POST', { recipient_party_id: await partyIdOf(caseId) });
const issueCode = async (caseId: string, partyId?: string) =>
  codeIn((await json(await issueLink(partyId ? req('POST', { recipient_party_id: partyId }) : await toLessee(caseId), ctx(caseId)))).data.link_path);
const memberIdOf = async (caseId: string, partyId: string) =>
  inPractice(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.case_members WHERE case_id = $1 AND party_id = $2 AND upper_inf(valid_period)', [caseId, partyId])).rows[0].id);
const correctEmail = async (caseId: string, partyId: string, email: string) =>
  patchMember(req('PATCH', { email }), { params: Promise.resolve({ id: caseId, memberId: await memberIdOf(caseId, partyId) }) });
const consentMails = () => mailer.sent.filter((m) => m.kind === 'sublease.consent_delivery');
const codeIn = (text: string) => /\/sublease-consent\/([A-Za-z0-9_-]{43})/.exec(text)![1];

describe('轉租契約書送簽時交付附件二', () => {
  it('送簽就寄信給承租人，信附免登入連結；簽名之前不必登入就下載得到；事件、狀態與稽核都有紀錄，生效時不再寄', async () => {
    const { caseId, contractId } = await sentSublease();
    expect(await statusOf(caseId)).toMatchObject({ applicable: true, linkAvailable: true, recipients: [{ relation: 'lessee', name: '李小姐', email: TENANT_EMAIL, state: 'sending', mailBlock: null }] });

    await drain();
    expect(consentMails()).toHaveLength(1);
    const [mail] = consentMails();
    expect(mail).toMatchObject({ to: TENANT_EMAIL, from: 'A 組織' });
    expect(mail.text).toContain('https://rent.example.com/sublease-consent/');
    for (const secret of ['20000', '40000', '李小姐', '王大明', '已生效']) expect(mail.text, secret).not.toContain(secret);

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
    await settle(contractId, 'completed');
    await drain();
    expect(consentMails()).toHaveLength(1);
    const after = await statusOf(caseId);
    expect(after.recipients).toMatchObject([{ state: 'sent', firstDownloadedAt: expect.any(String), linkExpiresAt: expect.any(String), deliveries: [{ origin: 'contract_sent', result: 'sent', sentAt: expect.any(String), recipientEmail: TENANT_EMAIL }] }]);
    expect(JSON.stringify(after)).not.toContain(code);
    expect(await timeline(caseId)).toEqual(['轉租同意確認書交付次承租人：已排入寄送', '轉租同意確認書交付次承租人：已寄出交付信']);
    const audits = await inPractice(async (tx) => (await tx.query<{ action: string; payload: unknown }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'sublease_consent_delivery.%' ORDER BY seq`)).rows);
    expect(audits.map((a) => a.action)).toEqual(['sublease_consent_delivery.create', 'sublease_consent_delivery.send', 'sublease_consent_delivery.download']);
    expect(JSON.stringify(audits)).not.toMatch(/@|李小姐/);
  });

  it('示範站不寄信：簽署中就讀得到沒有寄信，業者在對方簽名前取得連結轉交', async () => {
    setMailer(undefined);
    const { caseId } = await sentSublease();
    expect(await statusOf(caseId)).toMatchObject({ linkAvailable: true, recipients: [{ state: 'not_delivered', mailBlock: 'mail_off' }] });
    const refused = await resend(await toLessee(caseId), ctx(caseId));
    expect({ status: refused.status, code: (await json(refused)).code }).toEqual({ status: 409, code: 'sublease_consent_mail_off' });

    const issued = await issueLink(await toLessee(caseId), ctx(caseId));
    expect(issued.status).toBe(201);
    const { link_path, link_expires_at } = (await json(issued)).data;
    expect((await getFile(req(), codeCtx(codeIn(link_path)))).status).toBe(200);
    expect(await lesseeOf(caseId)).toMatchObject({ state: 'link_issued', linkExpiresAt: link_expires_at });
    expect(await timeline(caseId)).toEqual(['轉租同意確認書交付次承租人：沒有寄信，待業者取得連結轉交', '轉租同意確認書交付次承租人：業者已取得連結轉交']);
  });

  it('寄送失敗照實寫；重寄不收請求帶的地址，寄成功之後舊的連結失效', async () => {
    const { caseId } = await sentSublease();
    await drainNotificationEmails(kit.orgA, 10, { mailer: () => ({ send: async () => Promise.reject(new Error('寄信服務中斷')), listSent: async () => [] }) });
    expect(await lesseeOf(caseId)).toMatchObject({ state: 'sending', deliveries: [{ sentAt: null }] }); // 還會重試
    await asOwnerOf(`UPDATE org.outbox SET status = 'dead' WHERE action = 'send_email'`, []);
    expect(await lesseeOf(caseId)).toMatchObject({ state: 'failed', deliveries: [{ result: 'failed', failureReason: '寄信服務暫時失敗' }] });
    expect(await timeline(caseId)).toHaveLength(1);

    const partyId = await partyIdOf(caseId);
    expect((await resend(req('POST', { recipient_party_id: partyId, to: 'attacker@example.com' }), ctx(caseId))).status).toBe(201);
    expect(consentMails().map((m) => m.to)).toEqual([TENANT_EMAIL]);
    const first = codeIn(consentMails()[0].text);
    expect(await lesseeOf(caseId)).toMatchObject({ state: 'sent', deliveries: [{ origin: 'resend' }, { origin: 'contract_sent' }] });
    expect((await resend(await toLessee(caseId), ctx(caseId))).status).toBe(201);
    expect((await getFile(req(), codeCtx(first))).status).toBe(404);
  });

  it('交付失敗不讓送簽回滾：案件照常進入簽署中，狀態是交付出錯，和上線前的舊案件分得開；生效時補上', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await kit.asOwner(async (db) => {
      await db.query(`CREATE FUNCTION org.test_fail_delivery() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '測試'; END $$`);
      await db.query(`CREATE TRIGGER test_fail_delivery BEFORE INSERT ON org.sublease_consent_deliveries FOR EACH ROW EXECUTE FUNCTION org.test_fail_delivery()`);
    });
    const { caseId, contractId } = await sentSublease();
    await kit.asOwner(async (db) => {
      await db.query('DROP TRIGGER test_fail_delivery ON org.sublease_consent_deliveries');
      await db.query('DROP FUNCTION org.test_fail_delivery()');
    });
    vi.mocked(console.error).mockRestore();
    const [row] = await inPractice(async (tx) => (await tx.query<{ state: string; mails: number }>(`SELECT state, (SELECT count(*)::int FROM org.notification_emails WHERE kind = 'sublease.consent_delivery') AS mails FROM org.cases WHERE id = $1`, [caseId])).rows);
    expect(row).toEqual({ state: 'signing', mails: 0 });
    expect(await statusOf(caseId)).toMatchObject({ applicable: true, linkAvailable: true, recipients: [{ state: 'delivery_error', deliveries: [] }] });
    expect(await timeline(caseId)).toEqual(['轉租同意確認書交付次承租人：系統沒有產生交付，待業者重寄或取得連結轉交']);

    await settle(contractId, 'completed');
    expect(await lesseeOf(caseId)).toMatchObject({ state: 'sending', deliveries: [{ origin: 'case_activated' }] });
  });
});

describe('收件人', () => {
  it('送簽後加入的共同承租人：加入時就寄出，和承租人各自一份連結', async () => {
    const { caseId } = await sentSublease();
    await drain();
    const added = await addMember(req('POST', { email: 'chen@example.com', name: '陳先生' }), ctx(caseId));
    expect(added.status).toBe(201);
    expect(consentMails().map((m) => m.to)).toEqual([TENANT_EMAIL, 'chen@example.com']);
    for (const mail of consentMails()) expect((await getFile(req(), codeCtx(codeIn(mail.text)))).status).toBe(200);
    expect((await statusOf(caseId)).recipients).toMatchObject([{ relation: 'lessee', state: 'sent' }, { relation: 'co_lessee', name: '陳先生', state: 'sent', deliveries: [{ origin: 'member_added' }] }]);
  });

  it('更正 email：舊連結的頁面與下載都回 404，寄給新的地址，狀態不把舊的寄出算成新收件人的', async () => {
    const { caseId } = await sentSublease();
    await drain();
    const old = codeIn(consentMails()[0].text);
    mailer = createMockMailer();
    setMailer({ send: async () => Promise.reject(new Error('寄信服務中斷')), listSent: async () => [] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await correctEmail(caseId, await partyIdOf(caseId), 'li.new@example.com')).status).toBe(200);
    vi.mocked(console.error).mockRestore();
    for (const route of [getLink, getFile]) expect((await route(req(), codeCtx(old))).status).toBe(404);
    expect(await statusOf(caseId)).toMatchObject({
      recipients: [{ email: 'li.new@example.com', state: 'sending', firstDownloadedAt: null, deliveries: [{ origin: 'member_replaced', recipientEmail: 'li.new@example.com' }] }],
      formerDeliveries: [{ recipientEmail: TENANT_EMAIL, result: 'sent' }],
    });
    setMailer(mailer);
    expect((await resend(await toLessee(caseId), ctx(caseId))).status).toBe(201);
    expect(consentMails().map((m) => m.to)).toEqual(['li.new@example.com']);
  });

  it('更正 email 時信還在排隊：只寄到新的地址', async () => {
    const { caseId } = await sentSublease();
    expect((await correctEmail(caseId, await partyIdOf(caseId), 'li.new@example.com')).status).toBe(200);
    await drain();
    expect(consentMails().map((m) => m.to)).toEqual(['li.new@example.com']);
  });

  it.each(['declined', 'voided'] as const)('契約 %s：連結失效；改了承租人再送簽，只交付給現在這份契約的承租人', async (outcome) => {
    const { caseId, contractId } = await sentSublease();
    await drain();
    const old = codeIn(consentMails()[0].text);
    await settle(contractId, outcome);
    for (const route of [getLink, getFile]) expect((await route(req(), codeCtx(old))).status).toBe(404);
    expect(await statusOf(caseId)).toMatchObject({ applicable: false, recipients: [], formerDeliveries: [{ result: 'sent' }] });

    const next = (await json(await copyContract(req('POST'), ctx(contractId)))).data.id as string;
    expect((await putContract(req('PUT', { fields: { tenantName: '周先生', tenantEmail: 'chou@example.com' } }), ctx(next))).status).toBe(200);
    await send(next);
    await drain();
    expect(consentMails().map((m) => m.to)).toEqual([TENANT_EMAIL, 'chou@example.com']);
    expect((await getFile(req(), codeCtx(old))).status).toBe(404);
    expect((await getFile(req(), codeCtx(codeIn(consentMails()[1].text)))).status).toBe(200);
    // 上一位承租人在重新送簽時失去成員資格（#1268）
    expect((await inPractice((tx) => listCaseMembers(tx, caseId))).filter((m) => m.relation === 'lessee').map((m) => [m.email, m.validUntil === null])).toEqual([['chou@example.com', true], [TENANT_EMAIL, false]]);
    expect((await statusOf(caseId)).recipients).toMatchObject([{ name: '周先生', email: 'chou@example.com', state: 'sent' }]);
    // 簽署中更正 email 之後，收件人仍跟著這份契約
    expect((await correctEmail(caseId, await partyIdOf(caseId), 'chou.new@example.com')).status).toBe(200);
    expect((await statusOf(caseId)).recipients.map((r: { email: string }) => r.email)).toEqual(['chou.new@example.com']);
  });

  it('同一位承租人重新送簽：重新交付一次，用新的連結', async () => {
    const { caseId, contractId } = await sentSublease();
    await drain();
    await settle(contractId, 'voided');
    await send((await json(await copyContract(req('POST'), ctx(contractId)))).data.id);
    await drain();
    expect(consentMails().map((m) => m.to)).toEqual([TENANT_EMAIL, TENANT_EMAIL]);
    const statuses = [];
    for (const mail of consentMails()) statuses.push((await getFile(req(), codeCtx(codeIn(mail.text)))).status);
    expect(statuses).toEqual([404, 200]);
    expect((await lesseeOf(caseId)).deliveries).toMatchObject([{ origin: 'contract_sent', result: 'sent' }]);
  });

  it('簽署中更正 email 再撤回、複製、送簽：附件二寄給更正後的 email，更正前的不再收到（#1268）', async () => {
    const { caseId, contractId } = await sentSublease();
    await drain();
    expect((await correctEmail(caseId, await partyIdOf(caseId), 'li.new@example.com')).status).toBe(200);
    await settle(contractId, 'voided');
    const next = (await json(await copyContract(req('POST'), ctx(contractId)))).data.id as string;
    const before = consentMails().length;
    await send(next);
    await drain();
    expect(consentMails().slice(before).map((m) => m.to)).toEqual(['li.new@example.com']);
    expect((await statusOf(caseId)).recipients).toMatchObject([{ relation: 'lessee', email: 'li.new@example.com', state: 'sent' }]);
  });

  it('撤回後放棄案件：連結維持失效，不能再重寄或取得連結', async () => {
    const { caseId, contractId } = await sentSublease();
    const partyId = await partyIdOf(caseId);
    const code = await issueCode(caseId);
    await settle(contractId, 'voided');
    expect((await abandon(req('POST', {}), ctx(caseId))).status).toBe(200);
    for (const route of [getLink, getFile]) expect((await route(req(), codeCtx(code))).status).toBe(404);
    for (const act of [resend, issueLink]) expect(await snap(await act(req('POST', { recipient_party_id: partyId }), ctx(caseId)))).toEqual(await snap(await act(req('POST', { recipient_party_id: partyId }), ctx(newUlid()))));
  });
});

describe('誰讀得到、操作得到', () => {
  it('屋主、別的組織：三個入口的回應都與案件不存在相同；檢視者能讀不能寄', async () => {
    const { caseId } = await sentSublease();
    const body = { recipient_party_id: await partyIdOf(caseId) };
    const calls = [getStatus, resend, issueLink];
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
    for (const call of calls) {
      const answer = await snap(await call(req('POST', body), ctx(caseId)));
      expect(answer.status).toBe(404);
      expect(answer).toEqual(await snap(await call(req('POST', body), ctx(newUlid()))));
    }
    actAsPractice('viewer');
    expect((await getStatus(req(), ctx(caseId))).status).toBe(200);
    for (const call of [resend, issueLink]) expect((await call(req('POST', body), ctx(caseId))).status).toBe(404);
    expect(consentMails()).toEqual([]);
  });

  it('沒指定收件人回 400；指定不在這件案件的人回 404，不產生交付', async () => {
    const { caseId } = await sentSublease();
    for (const act of [resend, issueLink]) {
      for (const body of [undefined, {}, { recipient_party_id: 'x' }]) expect((await act(req('POST', body), ctx(caseId))).status).toBe(400);
      for (const partyId of [OWNER_PARTY, null]) {
        const res = await act(req('POST', { recipient_party_id: partyId }), ctx(caseId));
        expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 404, code: 'sublease_consent_recipient_not_found' });
      }
    }
    expect((await lesseeOf(caseId)).deliveries).toHaveLength(1);
  });

  it('無效的連結：格式錯誤、查無、已作廢、過期、更正 email 後、拒簽後，兩個公開 route 的狀態、本文與標頭逐位元相同', async () => {
    const { caseId, contractId } = await sentSublease();
    const answers: Awaited<ReturnType<typeof publicSnap>>[] = [];
    /** 每個原因各用一個本來有效的連結：先確認打得開，原因發生之後兩個公開 route 都回無效的 404。 */
    const invalidated = async (code: string, cause: () => Promise<void>) => {
      expect((await getLink(req(), codeCtx(code))).status).toBe(200);
      await cause();
      for (const route of [getLink, getFile]) answers.push(await publicSnap(await route(req(), codeCtx(code))));
    };
    for (const code of ['short', 'A'.repeat(43)]) for (const route of [getLink, getFile]) answers.push(await publicSnap(await route(req(), codeCtx(code))));
    // 作廢：同一位收件人取得新的連結，舊的作廢
    await invalidated(await issueCode(caseId), async () => void (await issueCode(caseId)));
    // 過期：觸發器擋下改期限，測試關掉觸發器把時間往前撥
    const expired = await issueCode(caseId);
    await invalidated(expired, async () => {
      await asOwnerOf('ALTER TABLE org.sublease_consent_deliveries DISABLE TRIGGER sublease_consent_deliveries_before_update', []);
      await asOwnerOf(`UPDATE org.sublease_consent_deliveries SET link_issued_at = now() - interval '8 days', link_expires_at = now() - interval '1 second' WHERE code_hash = $1`, [hashDeliveryCode(expired)]);
      await asOwnerOf('ALTER TABLE org.sublease_consent_deliveries ENABLE TRIGGER sublease_consent_deliveries_before_update', []);
    });
    // 更正 email 後：舊收件人的連結失效
    await invalidated(await issueCode(caseId), async () => {
      expect((await correctEmail(caseId, await partyIdOf(caseId), 'li.new@example.com')).status).toBe(200);
    });
    // 拒簽後：合約不再有效，連結失效
    await invalidated(await issueCode(caseId), () => settle(contractId, 'declined'));
    expect(answers).toHaveLength(12);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0].status).toBe(404);
    expect(answers[0].headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  });

  it('檔案遺失或內容不符：同一個 404，不回內容，也不算下載', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { caseId } = await sentSublease();
    const code = await issueCode(caseId);
    const [key] = files.keys();
    files.set(key, new TextEncoder().encode('被改過'));
    expect((await getFile(req(), codeCtx(code))).status).toBe(404);
    files.delete(key);
    expect((await getFile(req(), codeCtx(code))).status).toBe(404);
    vi.mocked(console.error).mockRestore();
    const counted = () => inPractice(async (tx) => (await tx.query<{ n: number; audits: number }>(`SELECT sum(download_count)::int AS n, (SELECT count(*)::int FROM audit.events WHERE action = 'sublease_consent_delivery.download') AS audits FROM org.sublease_consent_deliveries WHERE case_id = $1`, [caseId])).rows[0]);
    expect(await counted()).toEqual({ n: 0, audits: 0 });
    expect((await lesseeOf(caseId)).firstDownloadedAt).toBeNull();
    // 檔案修好之後，同一個連結還能用，這時才算第一次下載
    files.set(key, PDF);
    expect((await getFile(req(), codeCtx(code))).status).toBe(200);
    expect(await counted()).toEqual({ n: 1, audits: 1 });
  });
});
