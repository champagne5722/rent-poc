import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '@/lib/auth/config';
import {
  actAsAccount,
  establishProperty,
  json,
  jsonRequest,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  snapshot,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getPremises, PUT as putPremises } from '../properties/[id]/premises/route';
import { PUT as putProperty } from '../properties/[id]/route';
import { POST as postProperty } from '../properties/route';
import { POST as postAccept } from './[id]/accept/route';
import { POST as postEnd } from './[id]/end/route';
import { POST as postClaim } from './link/[code]/claim/route';
import { POST as postCreate } from './route';
import { postSubmit } from './submit-test-kit';

// #1480：受託的業者讀得到屋主物件的登記標示，不能改（規格 #1478 第 2、3 點，假設 3）。
// 寫入的回應和既有「業者看屋主的物件是唯讀」相同（PUT /api/properties/[id] 的 409 property_read_only）。
// 申請無效時（這裡用業者結束申請），業者的讀與寫和物件不存在逐位元相同。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
const holder = vi.hoisted(() => ({ store: undefined as unknown }));
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => holder.store as never,
}));
let pk: PracticeKit;

beforeAll(async () => {
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
let owner: OwnerAccount;
let manager: string;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const NO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const asPractice = () => actAsAccount(practice, 'practice');
const asOwner = () => actAsAccount(owner, 'owner');
const readPremises = (id: string) => getPremises(jsonRequest('/x', 'GET'), ctx(id));
const writePremises = (id: string, mark: unknown) => putPremises(jsonRequest('/x', 'PUT', { mark }), ctx(id));

const MARK = { landSection: '龍泉段', landLotNos: '123', exclusiveArea: 98.76, mainFloors: [{ floor: '三層', area: 98.76 }], mainUse: '住家用', hasParking: false };

async function seedManager(account: Account): Promise<string> {
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = '310001';
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'premises-mgr@example.com', '林小姐')`, [party]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', (SELECT id FROM registry.practice_entities WHERE org_id = $4), 'verified', '2026-01-01')`,
      [employment, practitioner, key, account.orgId],
    );
  });
  return employment;
}

beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'premises-practice@example.com');
  owner = await ownerAccount(pk, 'premises-wang@example.com', '王先生');
  manager = await seedManager(practice);
});

/** 屋主登錄物件、讓它成立、填登記標示，送出委託管理申請，業者接受。回傳申請 ID、屋主的物件 ID 與業者的物件 ID。 */
async function accepted(): Promise<{ requestId: string; ownerProperty: string; practiceProperty: string }> {
  asPractice();
  const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
  expect(created.status).toBe(201);
  const request = (await json(created)).data;
  const code = (request.link_path as string).replace('/request/', '');
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, { cookie: `${SESSION_COOKIE}=${owner.token}` }), { params: Promise.resolve({ code }) });
  expect(claim.status).toBe(200);
  asOwner();
  const res = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft()));
  expect(res.status).toBe(201);
  const ownerProperty = (await json(res)).data.id as string;
  await establishProperty(pk, owner, ownerProperty);
  asOwner();
  expect((await writePremises(ownerProperty, MARK)).status).toBe(200);
  const unit = await withTx({ kind: 'org', orgId: owner.orgId, partyId: owner.partyId }, async (tx) =>
    (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerProperty])).rows[0].rental_unit_id,
  );
  expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: [unit] }), ctx(request.id))).status).toBe(200);
  asPractice();
  expect((await postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), ctx(request.id))).status).toBe(200);
  const practiceProperty = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, async (tx) =>
    (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE source_request_id IS NOT NULL')).rows[0].id,
  );
  return { requestId: request.id as string, ownerProperty, practiceProperty };
}

describe('受託的業者看屋主的物件', () => {
  it('讀得到屋主填的登記標示與還差哪幾項，不能改', async () => {
    const { practiceProperty } = await accepted();
    asPractice();
    const res = await readPremises(practiceProperty);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data.mark).toEqual(MARK);
    expect(data.missing).toEqual([]);
    expect(data.can_edit).toBe(false);
    expect(typeof data.updated_at).toBe('string');
  });

  it('寫入被拒絕，回應和業者改屋主的物件相同；屋主的那一份不變', async () => {
    const { ownerProperty, practiceProperty } = await accepted();
    asPractice();
    const write = await snapshot(await writePremises(practiceProperty, { landSection: '業者想改的段' }));
    const edit = await snapshot(await putProperty(jsonRequest('/x', 'PUT', sampleDraft({ name: '想改名' })), ctx(practiceProperty)));
    expect(write.status).toBe(409);
    expect(write).toEqual(edit);
    expect(JSON.parse(write.text).code).toBe('property_read_only');
    asOwner();
    expect((await json(await readPremises(ownerProperty))).data.mark).toEqual(MARK);
  });

  it('申請結束後，業者的讀與寫和物件不存在逐位元相同', async () => {
    const { requestId, practiceProperty } = await accepted();
    asPractice();
    expect((await postEnd(jsonRequest('/x', 'POST'), ctx(requestId))).status).toBe(200);
    const missing = await snapshot(await readPremises(NO_ID));
    expect(missing.status).toBe(404);
    expect(await snapshot(await readPremises(practiceProperty))).toEqual(missing);
    expect(await snapshot(await writePremises(practiceProperty, MARK))).toEqual(await snapshot(await writePremises(NO_ID, MARK)));
    expect(await snapshot(await writePremises(practiceProperty, MARK))).toEqual(missing);
  });
});
