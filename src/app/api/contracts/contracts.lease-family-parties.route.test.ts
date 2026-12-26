import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from '@/lib/case-store/entry-test-kit';
import { applyAssignmentReadback } from '@/lib/contract-draft/assignment-readback';
import { FILLED_LESSEE_CONTACT, FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from '@/lib/lease-party-contact/fixtures';
import { loadProxyMandatorContact } from '@/lib/management-platform';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { PUT as putContract } from './[id]/route';
import { POST } from './route';
import { checkSend } from './send-check-test-kit';

// 包租契約書 v6 與轉租契約書 v5 的當事人與管理人員的聯絡資料（#1317）：建立草稿與指派時從哪裡帶入、帶不到時留空、存草稿的形狀檢查與更換承租人。
// 接縫是 route。新版本用 NEW_DRAFT_TEMPLATE_VERSIONS 指定。連線是 PGlite 的 app_rw，RLS 生效。姓名、地址、電話都是假的。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Type = 'master_lease' | 'sublease';
const LATEST = 'master_lease:6,sublease:5';
const OWNER_PARTY = newUlid();
const SECOND_PARTY = newUlid();
const SECOND_EMAIL = 'second-manager@example.com';
const ACCOUNT_EMAIL = 'first-manager@example.com';

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());

beforeEach(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1317@example.com', '王大明'), ($2, $3, '第二位經理') ON CONFLICT DO NOTHING`, [OWNER_PARTY, SECOND_PARTY, SECOND_EMAIL]);
    await db.query(`UPDATE control.parties SET email = $2 WHERE id = $1`, [TEST_PARTY_ID, ACCOUNT_EMAIL]);
    // 同一家業者的第二位租賃住宅管理人員
    const [id, key] = [newUlid(), 'rental_housing_manager:113:內授營:000002'];
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '113', '內授營', '000002', $3, '2024-03-01', '2036-03-01', 'verified')`,
      [id, SECOND_PARTY, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       SELECT $1, $2, $3, 'rental_housing_manager', id, 'verified', '2026-01-01' FROM registry.practice_entities WHERE org_id = $4`,
      [newUlid(), id, key, kit.orgA],
    );
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const put = (id: string, fields: Json) => putContract(req('PUT', { fields }), ctx(id));
async function save(id: string, fields: Json): Promise<Json> {
  const res = await put(id, fields);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await json(res)).data;
}
const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, fn);
const stored = (id: string) => inOrg(kit.orgA, async (tx) => (await tx.query<{ fields: Json }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields);
const missing = async (id: string) => (await checkSend(id)).reasons.map((r) => r.field);

const grant = () => grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
async function create(granted: GrantedProperty, type: Type, versions = LATEST): Promise<{ id: string; caseId: string }> {
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', versions);
  const res = await POST(req('POST', { property_id: granted.propertyId, case_kind: type, ...(type === 'master_lease' ? { request_id: granted.requestId } : {}) }));
  expect(res.status, await res.clone().text()).toBe(201);
  const data = (await json(res)).data;
  return { id: data.id, caseId: data.case_id };
}

type Who = 'first' | 'second';
/** 指派管理人員：第一位（測試帳號）或第二位。 */
async function assign(id: string, who: Who): Promise<void> {
  const { options } = (await json(await getPractitioners(req('GET'), ctx(id)))).data;
  const assignments = options.seats.map((seat: Json) => {
    const entity = seat.entities[0];
    const person = entity.practitioners.find((p: Json) => (p.name === '第二位經理') === (who === 'second'));
    expect(person, JSON.stringify(entity.practitioners)).toBeDefined();
    return { slot: seat.ruleId, entityId: entity.id, practitionerId: person.id, partySignerId: entity.partySigners[0]?.id ?? null };
  });
  const res = await putPractitioners(req('PUT', { assignments }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
}
/** 建包租草稿、指派、存當事人資料、讓它生效，再建轉租草稿。 */
async function createSublease({ terms, who = 'first', masterVersions = LATEST, versions = LATEST }: { terms?: Json; who?: Who; masterVersions?: string; versions?: string } = {}) {
  const granted = await grant();
  const master = await create(granted, 'master_lease', masterVersions);
  await assign(master.id, who);
  if (terms) await save(master.id, { terms });
  await activateCase(kit, kit.orgA, master.caseId);
  return { granted, masterId: master.id, ...(await create(granted, 'sublease', versions)) };
}
const draftOf = async (type: Type, versions = LATEST) => (type === 'master_lease' ? create(await grant(), type, versions) : createSublease({ versions, masterVersions: versions }));

/** 屋主自己填的三項（申請上的代辦確認資料）。 */
const OWNER_CONTACT = { registeredAddress: '臺北市（示範）大安區測試路 1 號', mailingAddress: '臺北市（示範）大安區測試路 2 號', phone: '0912-000-111' };
const writeOwnerContact = (requestId: string, contact: Json) =>
  kit.asOwner((db) =>
    db.query(
      `UPDATE registry.mandate_requests SET proxy_owner = '{"name":"王大明"}'::jsonb, proxy_confirmed_at = now(), proxy_notice_version = 't1', proxy_statement_version = 't1',
              proxy_ua_sha256 = repeat('a', 64), proxy_owner_contact = $2::jsonb WHERE id = $1`,
      [requestId, JSON.stringify(contact)],
    ),
  );

describe('包租：出租人的地址與電話', () => {
  it('來源申請上有屋主自己填的資料時帶入，草稿上得修改', async () => {
    const granted = await grant();
    await writeOwnerContact(granted.requestId, OWNER_CONTACT);
    const { id } = await create(granted, 'master_lease');
    expect((await stored(id)).terms.partyA).toEqual(OWNER_CONTACT);
    await save(id, { terms: { partyA: { ...OWNER_CONTACT, phone: '0912-999-999' } } });
    expect((await stored(id)).terms.partyA.phone).toBe('0912-999-999');
  });

  it('格式不對的那一項不帶，其他項目照帶，草稿存得了檔', async () => {
    const granted = await grant();
    await writeOwnerContact(granted.requestId, { ...OWNER_CONTACT, phone: '請打市話' });
    const { id } = await create(granted, 'master_lease');
    const { terms } = await stored(id);
    expect(terms.partyA).toEqual({ registeredAddress: OWNER_CONTACT.registeredAddress, mailingAddress: OWNER_CONTACT.mailingAddress });
    await save(id, { terms });
  });

  it('申請上沒有時留空，送簽前列為缺漏；包租業與管理人員的地址電話沒有來源，也留空', async () => {
    const { id } = await create(await grant(), 'master_lease');
    await assign(id, 'first');
    const { terms } = await stored(id);
    expect(terms).not.toHaveProperty('partyA');
    for (const key of ['representative', 'registeredAddress', 'phone']) expect(terms.partyB, key).not.toHaveProperty(key);
    for (const key of ['mailingAddress', 'phone']) expect(terms.manager, key).not.toHaveProperty(key);
    expect(terms.manager.email).toBe(ACCOUNT_EMAIL);
    expect(await missing(id)).toEqual(expect.arrayContaining(['出租人戶籍地址', '出租人通訊地址', '出租人聯絡電話', '包租業代表人姓名', '包租業營業地址', '包租業聯絡電話', '租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話']));
    expect(await missing(id)).not.toContain('租賃住宅管理人員電子郵件信箱');
  });

  it('別的組織讀不到這份申請的屋主資料', async () => {
    const granted = await grant();
    await writeOwnerContact(granted.requestId, OWNER_CONTACT);
    expect(await inOrg(kit.orgA, (tx) => loadProxyMandatorContact(tx, granted.requestId))).toEqual(OWNER_CONTACT);
    expect(await inOrg(kit.orgB, (tx) => loadProxyMandatorContact(tx, granted.requestId))).toBeUndefined();
  });
});

describe('轉租：從涵蓋這個單位的包租契約帶入', () => {
  const OPERATOR = FILLED_MASTER_LEASE_CONTACTS.partyB!;
  const MANAGER = FILLED_MASTER_LEASE_CONTACTS.manager!;

  it('包租業的代表人、營業地址、電話帶入，得修改；出租人（屋主）的地址電話不帶到轉租', async () => {
    const { id } = await createSublease({ terms: FILLED_MASTER_LEASE_CONTACTS });
    const fields = await stored(id);
    expect(fields.terms.partyA).toEqual(OPERATOR);
    expect(JSON.stringify(fields)).not.toContain(FILLED_MASTER_LEASE_CONTACTS.partyA!.registeredAddress);
    expect(fields.terms).not.toHaveProperty('manager');
    await save(id, { terms: { ...fields.terms, partyA: { ...OPERATOR, phone: '02-0000-9999' } } });
    expect((await stored(id)).terms.partyA.phone).toBe('02-0000-9999');
  });

  it('包租契約沒有填時留空，送簽前列為缺漏', async () => {
    const { id } = await createSublease();
    expect((await stored(id)).terms?.partyA).toBeUndefined();
    expect(await missing(id)).toEqual(expect.arrayContaining(['包租業代表人姓名', '包租業營業地址', '包租業聯絡電話']));
  });

  it('包租契約是 v5（不檢查形狀）：合得上的帶入，格式不對的不帶，轉租草稿存得了檔', async () => {
    const { id } = await createSublease({ masterVersions: '', terms: { partyB: { representative: '王代表', registeredAddress: '字'.repeat(300), phone: 'abc' } } });
    const { terms } = await stored(id);
    expect(terms.partyA).toEqual({ representative: '王代表' });
    await save(id, { terms });
  });

  it('管理人員指派的是同一位：帶入包租契約的通訊地址、電話與信箱', async () => {
    const { id } = await createSublease({ terms: FILLED_MASTER_LEASE_CONTACTS });
    await assign(id, 'first');
    expect((await stored(id)).terms.manager).toMatchObject(MANAGER);
  });

  it('同一位而包租契約沒有信箱：用平台帳號的 Email', async () => {
    const { id } = await createSublease({ terms: { ...FILLED_MASTER_LEASE_CONTACTS, manager: { ...MANAGER, email: '' } } });
    await assign(id, 'first');
    expect((await stored(id)).terms.manager).toMatchObject({ ...MANAGER, email: ACCOUNT_EMAIL });
  });

  it('指派的是另一位：前一份契約那一位的地址電話不帶，信箱用這一位的帳號', async () => {
    const { id } = await createSublease({ terms: FILLED_MASTER_LEASE_CONTACTS });
    await assign(id, 'second');
    const { manager } = (await stored(id)).terms;
    expect(manager).toEqual({ name: '第二位經理', certificateNo: expect.stringContaining('000002'), email: SECOND_EMAIL });
    expect(await missing(id)).toEqual(expect.arrayContaining(['租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話']));
  });
});

describe.each(['master_lease', 'sublease'] as const)('%s：管理人員的聯絡資料', (type) => {
  const MINE = { mailingAddress: '自己填的地址', phone: '0988-000-888', email: 'typed@example.com' };

  it('同一位：使用者改過的留著，清掉的不再帶入；請求改不動姓名與證書字號，也不會因此清掉資料', async () => {
    const { id } = await draftOf(type);
    await assign(id, 'first');
    const { certificateNo, name } = (await stored(id)).terms.manager;
    await save(id, { terms: { manager: MINE } });
    expect((await stored(id)).terms.manager).toEqual({ name, certificateNo, ...MINE });
    // 帶的地址、電話、信箱和存著的相同：沒有東西沒採用，不帶標記
    expect(await save(id, { terms: { manager: { ...MINE, name: '偽造的人', certificateNo: '偽造證號' } } })).not.toHaveProperty('manager_contact_ignored');
    expect((await stored(id)).terms.manager).toEqual({ name, certificateNo, ...MINE });
    await save(id, { terms: { manager: { ...MINE, email: null } } });
    expect((await stored(id)).terms.manager).not.toHaveProperty('email');
    await assign(id, 'first');
    expect((await stored(id)).terms.manager).not.toHaveProperty('email');
  });

  it('改派另一位：前一位的地址、電話與信箱清掉', async () => {
    const { id } = await draftOf(type);
    await assign(id, 'first');
    await save(id, { terms: { manager: MINE } });
    await assign(id, 'second');
    expect((await stored(id)).terms.manager).toEqual({ name: '第二位經理', certificateNo: expect.stringContaining('000002'), email: SECOND_EMAIL });
  });

  it('改派之後草稿頁讀回再存檔：前一位的資料不會寫回去，帶入的資料也不會被清掉', async () => {
    const { id } = await draftOf(type);
    await assign(id, 'first');
    await save(id, { terms: { manager: MINE } });
    const screen = await stored(id);
    await assign(id, 'second');
    const reassigned = await stored(id);
    const { terms } = applyAssignmentReadback(type, screen, reassigned, []) as Json;
    await save(id, { terms });
    expect((await stored(id)).terms.manager).toEqual(reassigned.terms.manager);
  });

  it('改派後送舊內容（另一個分頁還是改派前的畫面）：前一位的地址、電話與信箱不寫到新的人名下，同一次存檔的其他欄位照存', async () => {
    const { id } = await draftOf(type);
    await assign(id, 'first');
    await save(id, { terms: { manager: MINE } });
    const stale = (await stored(id)).terms;
    await assign(id, 'second');
    const reassigned = (await stored(id)).terms.manager;
    const personKey = type === 'master_lease' ? 'partyA' : 'partyB';
    const res = await save(id, { terms: { ...stale, [personKey]: { phone: '0912-000-111' } } });
    // 回應寫明這一組沒有採用，畫面收到後重讀草稿（#1492）
    expect(res.manager_contact_ignored).toEqual({ code: 'manager_reassigned', message: '管理人員已經改派，這次帶的管理人員通訊地址、電話與電子郵件信箱沒有採用。其他欄位已儲存' });
    const saved = (await stored(id)).terms;
    expect(saved.manager).toEqual(reassigned);
    expect(saved[personKey]).toEqual({ phone: '0912-000-111' });
    // 重讀之後帶著現在的證書字號，改得動
    expect(await save(id, { terms: { ...saved, manager: { ...saved.manager, phone: '0977-000-777' } } })).not.toHaveProperty('manager_contact_ignored');
    expect((await stored(id)).terms.manager).toEqual({ ...reassigned, phone: '0977-000-777' });
  });

  it('指派之前先填的資料，指派之後留著', async () => {
    const { id } = await draftOf(type);
    await save(id, { terms: { manager: MINE } });
    await assign(id, 'first');
    expect((await stored(id)).terms.manager).toMatchObject(MINE);
  });
});

describe.each(['master_lease', 'sublease'] as const)('%s：存草稿的形狀檢查', (type) => {
  const operatorKey = type === 'master_lease' ? 'partyB' : 'partyA';
  const personKey = type === 'master_lease' ? 'partyA' : 'partyB';

  it.each([
    ['個人那一方的電話', { [personKey]: { phone: 'abc' } }],
    ['包租業的電話', { [operatorKey]: { phone: 'abc' } }],
    ['包租業的地址太長', { [operatorKey]: { registeredAddress: '字'.repeat(201) } }],
    ['管理人員的信箱', { manager: { email: 'not-an-email' } }],
    ['不認得的欄位', { manager: { hacked: 'x' } }],
  ])('%s：回 400，草稿不變', async (_name, terms) => {
    const { id } = await draftOf(type);
    const before = await stored(id);
    expect((await put(id, { terms })).status).toBe(400);
    expect(await stored(id)).toEqual(before);
  });

  it('前後空白去掉，null 與空字串清掉；最上層的 partyA、partyB 不收', async () => {
    const { id } = await draftOf(type);
    await save(id, { terms: { [personKey]: { phone: ' 0912-000-111 ', mailingAddress: '', registeredAddress: null } }, partyA: { phone: '0900' }, partyB: { phone: '0900' } });
    const fields = await stored(id);
    expect(fields.terms[personKey]).toEqual({ phone: '0912-000-111' });
    expect(fields).not.toHaveProperty('partyA');
    expect(fields).not.toHaveProperty('partyB');
  });

  it('全部填好之後，當事人與管理人員沒有缺漏', async () => {
    const { id } = await draftOf(type);
    await assign(id, 'first');
    await save(id, { terms: type === 'master_lease' ? FILLED_MASTER_LEASE_CONTACTS : FILLED_SUBLEASE_CONTACTS });
    expect((await missing(id)).filter((field) => /地址|聯絡電話|電子郵件信箱|代表人/.test(field ?? ''))).toEqual([]);
  });
});

describe('轉租：更換承租人（terms.partyB）', () => {
  const A = { tenantName: '李小姐', tenantEmail: 'a-1317@example.com', terms: FILLED_SUBLEASE_CONTACTS };
  async function draftForA(): Promise<string> {
    const { id } = await createSublease();
    await save(id, A);
    return id;
  }

  it('Email 換成另一位：前一位的地址電話清掉，回應帶 lessee_contact_cleared；包租業的資料留著', async () => {
    const id = await draftForA();
    expect((await save(id, { ...A, tenantEmail: 'c-1317@example.com' })).lessee_contact_cleared).toBe(true);
    const { terms } = await stored(id);
    expect(terms).not.toHaveProperty('partyB');
    expect(terms.partyA).toMatchObject(FILLED_SUBLEASE_CONTACTS.partyA!);
  });

  it('Email 先清空再填回同一位：資料全程留著；請求帶的 partyBEmail 丟掉', async () => {
    const id = await draftForA();
    expect(await save(id, { ...A, tenantEmail: '', partyBEmail: 'forged@example.com' })).not.toHaveProperty('lessee_contact_cleared');
    expect(await stored(id)).toMatchObject({ partyBEmail: A.tenantEmail, terms: { partyB: FILLED_LESSEE_CONTACT } });
    expect(await save(id, A)).not.toHaveProperty('lessee_contact_cleared');
    const back = await stored(id);
    expect(back).not.toHaveProperty('partyBEmail');
    expect(back.terms.partyB).toEqual(FILLED_LESSEE_CONTACT);
  });
});

describe('新草稿現在綁的版本（包租 v5、轉租 v3）行為不變', () => {
  it.each(['master_lease', 'sublease'] as const)('%s：不帶入、不檢查形狀、不清，也不列新的缺漏', async (type) => {
    const granted = await grant();
    await writeOwnerContact(granted.requestId, OWNER_CONTACT);
    const master = await create(granted, 'master_lease', '');
    let id = master.id;
    if (type === 'sublease') {
      await assign(master.id, 'first');
      await save(master.id, { terms: FILLED_MASTER_LEASE_CONTACTS });
      await activateCase(kit, kit.orgA, master.caseId);
      id = (await create(granted, 'sublease', '')).id;
    }
    expect((await stored(id)).terms).toBeUndefined();
    await assign(id, 'first');
    expect(Object.keys((await stored(id)).terms.manager).sort()).toEqual(['certificateNo', 'name']);
    const odd = { partyA: { phone: 'abc' }, partyB: { phone: 'def' }, manager: { phone: 'ghi', hacked: 'x' } };
    await save(id, { tenantEmail: 'a-1317@example.com', terms: odd });
    expect(await save(id, { tenantEmail: 'c-1317@example.com', terms: odd })).not.toHaveProperty('lessee_contact_cleared');
    expect((await stored(id)).terms).toMatchObject(odd);
    await assign(id, 'second');
    expect((await stored(id)).terms.manager).toMatchObject({ name: '第二位經理', phone: 'ghi' });
    for (const label of ['包租業營業地址', '包租業聯絡電話', '租賃住宅管理人員通訊地址', '租賃住宅管理人員電子郵件信箱', '出租人戶籍地址', '承租人戶籍地址']) expect(await missing(id)).not.toContain(label);
  });
});
