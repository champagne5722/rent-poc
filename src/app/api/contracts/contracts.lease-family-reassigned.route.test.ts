import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedAnotherPractitioner, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { FILLED_LEASE_NOTICE_TERMS, FILLED_MASTER_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from '@/lib/lease-party-contact/fixtures';
import { FILLED_MASTER_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { FILLED_PREMISES_FIELDS } from '@/lib/lease-premises/fixtures';
import { FILLED_MASTER_ANNEXES, FILLED_OPERATOR_REPAIR_ANNEX, FILLED_SUBLEASE_CONDITION_ANNEX } from '@/lib/master-lease-annex/filled.fixture';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { defaultStatusAnnex } from '@/lib/status-annex';
import { POST as voidDocument } from '../cases/[id]/documents/[documentId]/void/route';
import { POST as advance } from '../mock/advance/route';
import { POST as copyRoute } from './[id]/copy/route';
import { GET as getPdf } from './[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { GET as getContract, PUT as putContract } from './[id]/route';
import { POST as voidRoute } from './[id]/void/route';
import { POST } from './route';
import { checkSend, checkThenSend } from './send-check-test-kit';
import { readyToSend } from './signature-page-test-kit';

// 包租與轉租契約改派管理人員之後，沒有跟著換的草稿讀取與預覽時印誰（#1670）。委託管理與委託租賃在 contracts.reassigned-practitioner.route.test.ts（#1665），
// 改派當下那一份草稿在 contracts.lease-family-parties.route.test.ts（#1317）。
// 席位屬於案件，改派只換當下那一份草稿。同案件的另一份草稿，與從舊合約複製的草稿，都由真的送簽、撤回與複製產生。
// 接縫是 route。連線是 PGlite 的 app_rw，RLS 生效。姓名、地址、電話都是假的。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-lease-family-reassigned-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Type = 'master_lease' | 'sublease';
/** 印管理人員聯絡資料的版本（包租 v6、轉租 v5）。空字串是新草稿現在綁的版本（包租 v5、轉租 v3）。 */
const LATEST = 'master_lease:6,sublease:5';
const OWNER_PARTY = newUlid();
const FIRST = { name: '路由測試帳號' };
const SECOND = { name: '第二位經理', certificateNo: '113內授營000002' };
const SECOND_EMAIL = 'second-manager@example.com';
/** 使用者替第一位填的聯絡資料。 */
const TYPED = { mailingAddress: '前一位的地址', phone: '0988-000-888', email: 'typed-first@example.com' };
const IGNORED = { code: 'manager_reassigned', message: '管理人員已經改派，這次帶的管理人員通訊地址、電話與電子郵件信箱沒有採用。其他欄位已儲存' };

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

beforeEach(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1670@example.com', '王大明')`, [OWNER_PARTY]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'rental_housing_manager', name: SECOND.name, email: SECOND_EMAIL, serial: '000002' });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown, query = '') => new NextRequest(`http://localhost/api/x${query}`, { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
async function ok(res: Response, status = 200): Promise<Json> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await json(res)).data;
}
const contractOf = async (id: string) => ok(await getContract(req('GET'), ctx(id)));
const managerOf = async (id: string) => (await contractOf(id)).fields.terms?.manager;
const storedManager = (id: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ m: Json }>(`SELECT fields->'terms'->'manager' AS m FROM org.contracts WHERE id = $1`, [id])).rows[0].m);

async function pdfText(id: string): Promise<string> {
  const res = await getPdf(req('GET'), ctx(id));
  expect(res.status, res.status === 200 ? '' : await res.clone().text()).toBe(200);
  return squash((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join(''));
}

/** 席位上的簽章人（簽署欄印的人）的姓名。 */
async function seatNames(id: string): Promise<string[]> {
  const { printed } = await ok(await getPractitioners(req('GET', undefined, '?only=printed'), ctx(id)));
  return Object.values(printed as Record<string, { name: string }>).map((p) => p.name);
}

/** 建立草稿，還沒指派。轉租先讓包租案件生效。 */
async function createDraft(type: Type, versions = LATEST): Promise<string> {
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', versions);
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const master = await ok(await POST(req('POST', { property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId })), 201);
  if (type === 'master_lease') return master.id;
  await activateCase(kit, kit.orgA, master.case_id);
  return (await ok(await POST(req('POST', { property_id: granted.propertyId, case_kind: 'sublease' })), 201)).id;
}

/** 指派管理人員，回傳席位代號。 */
async function assign(id: string, name: string): Promise<string[]> {
  const { options } = await ok(await getPractitioners(req('GET'), ctx(id)));
  const assignments = options.seats.map((seat: Json) => {
    const entity = seat.entities[0];
    const person = entity.practitioners.find((p: Json) => p.name === name);
    expect(person, JSON.stringify(entity.practitioners)).toBeDefined();
    return { slot: seat.ruleId, entityId: entity.id, practitionerId: person.id, partySignerId: entity.partySigners[0].id };
  });
  await ok(await putPractitioners(req('PUT', { assignments }), ctx(id)));
  return assignments.map((a: { slot: string }) => a.slot);
}

interface SendOptions {
  manager?: Json;
  method?: 'online' | 'paper';
}

const save = async (id: string, terms: Json): Promise<Json> => ok(await putContract(req('PUT', { fields: { terms } }), ctx(id)));

/** 指派第一位、把草稿存滿並送簽。`manager` 是使用者替他填的聯絡資料。 */
async function sendDraft(type: Type, id: string, { manager = TYPED, method = 'online' }: SendOptions = {}): Promise<void> {
  const slots = await assign(id, FIRST.name);
  const status = defaultStatusAnnex();
  const own =
    type === 'master_lease'
      ? { ...FILLED_MASTER_ANNEXES, leaseTerms: FILLED_MASTER_LEASE_NOTICE_TERMS, terms: { ...FILLED_MASTER_LEASE_CONTACTS, manager }, paymentTerms: FILLED_MASTER_LEASE_PAYMENT_TERMS }
      : {
          tenantName: '李小姐',
          tenantEmail: 'miss-li@example.com',
          conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX,
          operatorRepairAnnex: FILLED_OPERATOR_REPAIR_ANNEX,
          statusAnnex: { ...status, rows: status.rows.map((row) => ({ ...row, status: 'normal' })) },
          leaseTerms: FILLED_LEASE_NOTICE_TERMS,
          terms: { ...FILLED_SUBLEASE_CONTACTS, manager },
          paymentTerms: { ...FILLED_MASTER_LEASE_PAYMENT_TERMS, electricityBilling: 'per_kwh' },
        };
  const box = { page: 0, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
  const signature_fields = [
    { id: 'a', signer: 'party_a', ...box },
    { id: 'b', signer: 'party_b', ...box, y: 0.3 },
    ...slots.map((slot, i) => ({ id: `p${i}`, signer: 'practitioner', slot, ...box, y: 0.5 + i * 0.1 })),
  ];
  const fields = { contractDate: '2026-12-20', startDate: '2027-02-01', endDate: '2028-01-31', rent: 30000, deposit: 60000, payDay: 5, ...FILLED_PREMISES_FIELDS, ...own };
  await ok(await putContract(req('PUT', { fields, signing_method: method, signature_fields }), ctx(id)));
  await readyToSend(id);
  const { res, check } = await checkThenSend(id);
  expect(check.reasons).toEqual([]);
  expect(res.status, await res.clone().text()).toBe(200);
}

/** 送簽後撤回的舊合約，契約上是第一位與替他填的聯絡資料。包租契約的附件二一起撤回。 */
async function voidedContract(type: Type, versions = LATEST, options: SendOptions = {}): Promise<string> {
  const id = await createDraft(type, versions);
  await sendDraft(type, id, options);
  await ok(await voidRoute(req('POST', { reason: '要改內容' }), ctx(id)));
  const signingDocuments = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ id: string; case_id: string }>(`SELECT id, case_id FROM org.documents WHERE status = 'signing'`)).rows);
  for (const document of signingDocuments) await ok(await voidDocument(req('POST'), { params: Promise.resolve({ id: document.case_id, documentId: document.id }) }));
  return id;
}
const copyOf = async (id: string): Promise<string> => (await ok(await copyRoute(req('POST'), ctx(id)), 201)).id;

describe.each(['master_lease', 'sublease'] as const)('%s：改派管理人員之後，沒有跟著換的草稿', (type) => {
  const shown = { ...SECOND, email: SECOND_EMAIL };

  it('同案件的另一份草稿：讀取與預覽都是席位上的人，沒有前一位的聯絡資料；讀取不寫資料庫', async () => {
    const voided = await voidedContract(type);
    const [current, other] = [await copyOf(voided), await copyOf(voided)];
    expect(await managerOf(other)).toMatchObject({ ...FIRST, ...TYPED });
    await assign(current, SECOND.name);

    expect(await seatNames(other)).toEqual([SECOND.name]);
    expect(await managerOf(other)).toEqual(shown);
    const text = await pdfText(other);
    expect(text).toContain(`租賃住宅管理人員之姓名：${SECOND.name}、證書字號：${SECOND.certificateNo}`);
    for (const value of Object.values(TYPED)) expect(text).not.toContain(value);
    expect(await storedManager(other)).toMatchObject({ ...FIRST, ...TYPED });
    // 送簽前檢查看到的是同一位：列出還沒填的項目
    expect((await checkSend(other)).reasons.map((r) => r.field)).toEqual(expect.arrayContaining(['租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話']));
  }, 60_000);

  it('改派之後從舊合約複製的草稿：讀取與預覽都是席位上的人；照讀到的內容填新的聯絡資料，存得進去', async () => {
    const voided = await voidedContract(type);
    await assign(await copyOf(voided), SECOND.name);
    const copied = await copyOf(voided);

    const { terms } = (await contractOf(copied)).fields;
    expect(terms.manager).toEqual(shown);
    expect(await pdfText(copied)).not.toContain(TYPED.phone);
    const filled = { ...shown, mailingAddress: '新的人的地址', phone: '0966-000-666' };
    expect(await save(copied, { ...terms, manager: filled })).not.toHaveProperty('manager_contact_ignored');
    expect(await managerOf(copied)).toEqual(filled);
    expect(await storedManager(copied)).toEqual(filled);
    expect(await pdfText(copied)).toContain('新的人的地址');
  }, 60_000);

  it('改派前就開著另一份草稿的分頁再存檔：前一位的聯絡資料不寫回去，回應寫明沒有採用', async () => {
    const voided = await voidedContract(type);
    const [current, other] = [await copyOf(voided), await copyOf(voided)];
    const { terms: stale } = (await contractOf(other)).fields;
    await assign(current, SECOND.name);
    expect((await save(other, stale)).manager_contact_ignored).toEqual(IGNORED);
    expect(await storedManager(other)).toEqual(shown);
  }, 60_000);

  it('新草稿現在綁的版本：讀取與預覽都是席位上的人', async () => {
    const voided = await voidedContract(type, '', { manager: {}, method: 'paper' });
    const [current, other] = [await copyOf(voided), await copyOf(voided)];
    await assign(current, SECOND.name);
    expect(await managerOf(other)).toEqual(SECOND);
    expect(await pdfText(other)).toContain(`租賃住宅管理人員之姓名：${SECOND.name}，證書字號：${SECOND.certificateNo}`);
  }, 60_000);
});

describe.each(['master_lease', 'sublease'] as const)('%s：不換的情況', (type) => {
  it('還沒指派：讀到的就是使用者填的；席位上是同一位：填的留著，清掉的不再帶入', async () => {
    const id = await createDraft(type);
    expect(await managerOf(id)).toBeUndefined();
    await save(id, { manager: TYPED });
    expect(await managerOf(id)).toEqual(TYPED);
    await assign(id, FIRST.name);
    await save(id, { manager: { ...TYPED, email: null } });
    const manager = await managerOf(id);
    expect(manager).toEqual({ ...FIRST, certificateNo: expect.any(String), mailingAddress: TYPED.mailingAddress, phone: TYPED.phone });
    expect(await storedManager(id)).toEqual(manager);
  });

  it('送簽後與簽完後，席位改派另一位：已送簽的契約內容不變', async () => {
    const voided = await voidedContract(type);
    // 較早的草稿：席位屬於案件，之後在它改派，席位就換了人
    const other = await copyOf(voided);
    const signing = await copyOf(voided);
    await sendDraft(type, signing);
    const atSend = await contractOf(signing);
    expect(atSend.status).not.toBe('draft');
    expect(atSend.fields.terms.manager).toMatchObject({ ...FIRST, ...TYPED });

    await assign(other, SECOND.name);
    expect(await seatNames(other)).toEqual([SECOND.name]);
    // 簽署欄印送簽當時的人，和條文是同一位（#1679）
    expect(await seatNames(signing)).toEqual([FIRST.name]);
    expect((await contractOf(signing)).fields).toEqual(atSend.fields);
    expect(await pdfText(signing)).toContain(`租賃住宅管理人員之姓名：${FIRST.name}`);

    await ok(await advance(req('POST', { contract_id: signing, event: 'completed' })));
    const completed = await contractOf(signing);
    expect(completed.status).toBe('completed');
    expect(completed.fields).toEqual(atSend.fields);
  }, 60_000);
});
