import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedAnotherPractitioner, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { applyAssignmentReadback } from '@/lib/contract-draft/assignment-readback';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getPdf } from './[id]/pdf/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { GET as getContract, PUT as putContract } from './[id]/route';
import { POST } from './route';
import { checkSend } from './send-check-test-kit';

// 委託管理與委託租賃契約改派執業人員之後，契約上那一位的資料（#1665）。規則和包租、轉租相同（contracts.lease-family-parties.route.test.ts，#1317、#1492）。
// 接縫是 route。連線是 PGlite 的 app_rw，RLS 生效。姓名、地址、電話都是假的。已送簽的契約在 contracts.management-flow.route.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Kind = 'management' | 'letting_mandate';
const OWNER_PARTY = newUlid();

/** 每種契約的執業人員：存在哪個鍵、第一位（也是接受申請時指派的人）與第二位的姓名、使用者填的聯絡資料、清掉之後的樣子。 */
const CASES = {
  management: {
    key: 'manager',
    first: '路由測試帳號',
    second: { name: '第二位經理', certificateNo: '113內授營000002' },
    platform: { email: 'second-manager@example.com' },
    typed: { mailingAddress: '前一位的地址', phone: '0988-000-888' },
    blank: {},
    ignored: { code: 'manager_reassigned', message: '管理人員已經改派，這次帶的管理人員通訊地址與電話沒有採用。其他欄位已儲存' },
  },
  letting_mandate: {
    key: 'broker',
    first: '周經紀',
    second: { name: '第二位經紀', certificateNo: '113北市地登000002' },
    platform: {},
    typed: { mailingAddress: '前一位的地址', phone: '0988-000-888', registeredAddress: '前一位的戶籍地' },
    blank: { mailingAddress: '', phone: '', registeredAddress: '' },
    ignored: { code: 'broker_reassigned', message: '經紀人已經改派，這次帶的經紀人電話、通訊住址與地址沒有採用。其他欄位已儲存' },
  },
} as const;

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
});

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-1665@example.com', '王大明')`, [OWNER_PARTY]));
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } });
  await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'rental_housing_manager', name: '第二位經理', email: 'second-manager@example.com', serial: '000002' });
  await seedAnotherPractitioner(kit, { orgId: kit.orgA, kind: 'real_estate_broker', name: '第二位經紀', email: 'second-broker@example.com', serial: '000002' });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown, query = '') => new NextRequest(`http://localhost/api/x${query}`, { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const fieldsOf = async (id: string) => (await json(await getContract(req('GET'), ctx(id)))).data.fields as Json;

async function draft(kind: Kind): Promise<string> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER_PARTY });
  const res = await POST(req('POST', { case_kind: kind, request_id: granted.requestId }));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data.id;
}

async function save(id: string, fields: Json): Promise<Json> {
  const res = await putContract(req('PUT', { fields }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return (await json(res)).data;
}

async function assign(id: string, name: string): Promise<void> {
  const { options } = (await json(await getPractitioners(req('GET'), ctx(id)))).data;
  const assignments = options.seats.map((seat: Json) => {
    const entity = seat.entities[0];
    const person = entity.practitioners.find((p: Json) => p.name === name);
    expect(person, JSON.stringify(entity.practitioners)).toBeDefined();
    return { slot: seat.ruleId, entityId: entity.id, practitionerId: person.id, partySignerId: entity.partySigners[0]?.id ?? null };
  });
  const res = await putPractitioners(req('PUT', { assignments }), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
}

/** 席位上的簽章人（簽署欄印的人）的姓名。 */
async function seatNames(id: string): Promise<string[]> {
  const { printed } = (await json(await getPractitioners(req('GET', undefined, '?only=printed'), ctx(id)))).data;
  return Object.values(printed as Record<string, { name: string }>).map((p) => p.name);
}

async function pdfText(id: string): Promise<string> {
  const res = await getPdf(req('GET'), ctx(id));
  expect(res.status, res.status === 200 ? '' : await res.clone().text()).toBe(200);
  return squash((await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText).join(''));
}

describe.each(['management', 'letting_mandate'] as const)('%s：改派執業人員', (kind) => {
  const { key, first, second, platform, typed, blank, ignored } = CASES[kind];

  it('還沒指派：用接受申請時指派的人；先填的聯絡資料，指派同一位之後留著', async () => {
    const id = await draft(kind);
    expect((await fieldsOf(id))[key]).toMatchObject({ name: first });
    await save(id, { [key]: typed });
    expect((await fieldsOf(id))[key]).toMatchObject({ name: first, ...typed });
    await assign(id, first);
    expect((await fieldsOf(id))[key]).toMatchObject({ name: first, ...typed });
  });

  it('改派另一位：換成席位上的人，前一位的聯絡資料清掉；再存檔也不會換回來', async () => {
    const id = await draft(kind);
    await assign(id, first);
    await save(id, { [key]: typed });
    await assign(id, second.name);
    const expected = { ...second, ...platform, ...blank };
    expect((await fieldsOf(id))[key]).toEqual(expected);
    await save(id, { termStart: '2027-01-01' });
    expect((await fieldsOf(id))[key]).toEqual(expected);
  });

  it('重新指派同一位：已填的留著，清掉的不再帶入', async () => {
    const id = await draft(kind);
    await assign(id, second.name);
    await save(id, { [key]: { ...typed, phone: '' } });
    const before = (await fieldsOf(id))[key];
    await assign(id, second.name);
    expect((await fieldsOf(id))[key]).toEqual(before);
    expect(before).toMatchObject({ ...second, mailingAddress: typed.mailingAddress, phone: '' });
  });

  it('改派前就開著的分頁再存檔：前一位的聯絡資料不寫回去，回應寫明沒有採用，其他欄位照存', async () => {
    const id = await draft(kind);
    await assign(id, first);
    await save(id, { [key]: typed });
    const stale = (await fieldsOf(id))[key];
    await assign(id, second.name);
    const reassigned = (await fieldsOf(id))[key];
    const res = await save(id, { [key]: stale, termStart: '2027-01-01' });
    expect(res.manager_contact_ignored).toEqual(ignored);
    expect(await fieldsOf(id)).toMatchObject({ termStart: '2027-01-01' });
    expect((await fieldsOf(id))[key]).toEqual(reassigned);
    // 重讀之後帶著現在的證書字號，改得動
    expect(await save(id, { [key]: { ...reassigned, phone: '0977-000-777' } })).not.toHaveProperty('manager_contact_ignored');
    expect((await fieldsOf(id))[key]).toEqual({ ...reassigned, phone: '0977-000-777' });
  });

  it('改派之後草稿頁讀回再存檔：前一位的聯絡資料不會寫回去', async () => {
    const id = await draft(kind);
    await assign(id, first);
    await save(id, { [key]: typed });
    const screen = await fieldsOf(id);
    await assign(id, second.name);
    const reassigned = await fieldsOf(id);
    const next = applyAssignmentReadback(kind, screen, reassigned, ['party_b']);
    expect(next[key]).toEqual(reassigned[key]);
    expect(await save(id, { [key]: next[key] })).not.toHaveProperty('manager_contact_ignored');
    expect((await fieldsOf(id))[key]).toEqual(reassigned[key]);
  });

  it('預覽 PDF 印的人就是席位上的簽章人，沒有前一位的聯絡資料', async () => {
    const id = await draft(kind);
    await assign(id, first);
    await save(id, { [key]: typed });
    await assign(id, second.name);
    await save(id, { [key]: { mailingAddress: '新的人的地址', phone: '0966-000-666' } });
    expect(await seatNames(id)).toEqual([second.name]);
    const text = await pdfText(id);
    expect(text).toContain(`姓名：${second.name}`);
    expect(text).toContain(`證書字號：${second.certificateNo}`);
    expect(text).toContain('新的人的地址');
    for (const value of Object.values(typed)) expect(text).not.toContain(value);
  });
});

describe('委託管理：改派之後的送簽前檢查與條文', () => {
  it('還沒填新的人的通訊地址與電話：列為缺漏；填了就不列', async () => {
    const missing = async (id: string) => (await checkSend(id)).reasons.map((r) => r.field);
    const labels = ['租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話'];
    const id = await draft('management');
    await assign(id, CASES.management.first);
    await save(id, { manager: CASES.management.typed });
    for (const label of labels) expect(await missing(id)).not.toContain(label);
    await assign(id, CASES.management.second.name);
    expect(await missing(id)).toEqual(expect.arrayContaining(labels));
    await save(id, { manager: { mailingAddress: '新的人的地址', phone: '0966-000-666' } });
    for (const label of labels) expect(await missing(id)).not.toContain(label);
  });

  it('條文的管理人員那一行，姓名、證書字號與電子郵件信箱都是席位上的人', async () => {
    const id = await draft('management');
    await assign(id, CASES.management.second.name);
    await save(id, { manager: { mailingAddress: '新的人的地址', phone: '0966-000-666' } });
    const { second, platform } = CASES.management;
    expect(await pdfText(id)).toContain(
      `租賃住宅管理人員之姓名：${second.name}，證書字號：${second.certificateNo}，通訊地址：新的人的地址，聯絡電話：0966-000-666，電子郵件信箱：${platform.email}`,
    );
  });
});
