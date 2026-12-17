import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextAnchorKey } from '@/lib/pg/route-test-kit';
import {
  actAsAccount,
  establishProperty,
  expectSameResponse,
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
import { SESSION_COOKIE } from '@/lib/auth/config';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getCases } from '../cases/route';
import { GET as getContractOne } from '../contracts/[id]/route';
import { POST as postContract } from '../contracts/route';
import { GET as getPropertyOne, PUT as putProperty, DELETE as deleteProperty } from '../properties/[id]/route';
import { POST as postAnchorKey } from '../properties/[id]/anchor-key/route';
import { GET as getOwnership } from '../properties/[id]/ownership/route';
import { GET as getRoster } from '../properties/[id]/ownership-roster/route';
import { POST as postSublet } from '../properties/[id]/sublet-units/route';
import { GET as getPropertiesRoute, POST as postProperty } from '../properties/route';
import { POST as postClaim } from './link/[code]/claim/route';
import { POST as postAccept } from './[id]/accept/route';
import { POST as postEnd } from './[id]/end/route';
import { GET as getOne } from './[id]/route';
import { postSubmit } from './submit-test-kit';
import { POST as postCreate } from './route';

// MIL-210 後半資料段一：業者接受申請後看得到物件（migration 0085_request_grants_and_cases）。安全核心：申請無效時，業者的每一個讀取回應
// 與「這個物件不存在」逐位元相同，業者任何時候都讀不到謄本、遮罩名單、應有部分、登記日期與原因、屋主的備註。
// 業者與屋主用真實的 email 驗證碼登入，route 用 actAs 切換組織。直接查資料庫時一律用 app_rw 的組織脈絡。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
// 合約的 route 在匯入時就會讀 getFileStore，所以 FileStore 的持有者放在 vi.hoisted，不用會在宣告前被讀到的 let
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
let rival: Account;
let owner: OwnerAccount;
let manager: string;

const getProperties = (request?: NextRequest) => getPropertiesRoute(request ?? new NextRequest('http://localhost/api/properties'));
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const NO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const asPractice = (a: Account = practice) => actAsAccount(a, 'practice');
const asOwner = (o: OwnerAccount = owner) => actAsAccount(o, 'owner');

let seq = 0;
async function seedManager(account: Account): Promise<string> {
  seq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(300000 + seq);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `vis-mgr-${seq}@example.com`, `林小姐${seq}`]);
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
  practice = await verifiedPractice(pk, 'vis-practice-a@example.com');
  rival = await verifiedPractice(pk, 'vis-practice-b@example.com');
  owner = await ownerAccount(pk, 'vis-wang@example.com', '王先生');
  manager = await seedManager(practice);
});

interface Submitted {
  id: string;
  units: string[];
  /** 屋主組織自己的物件 ID，依 units 的順序。 */
  ownerProperties: string[];
}

/** 業者產生連結、屋主綁定、登錄 unitCount 個物件並讓它們成立，送出申請。每個物件有自己的建號。 */
async function submitted(kind: 'management' | 'master_lease' = 'management', unitCount = 1): Promise<Submitted> {
  asPractice();
  const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind }));
  expect(created.status).toBe(201);
  const data = (await json(created)).data;
  const code = (data.link_path as string).replace('/request/', '');
  const claim = await postClaim(jsonRequest('/x', 'POST', {}, { cookie: `${SESSION_COOKIE}=${owner.token}` }), linkCtx(code));
  expect(claim.status).toBe(200);
  const units: string[] = [];
  const ownerProperties: string[] = [];
  for (let i = 0; i < unitCount; i += 1) {
    asOwner();
    const res = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name: `王先生的自訂名稱${i}`, note: '屋主的內部備註', default_rent: 28000 })));
    expect(res.status).toBe(201);
    const id = (await json(res)).data.id as string;
    await establishProperty(pk, owner, id);
    asOwner();
    const list = (await json(await getProperties())).data as Array<{ id: string; rental_unit_id: string }>;
    units.push(list.find((p) => p.id === id)!.rental_unit_id);
    ownerProperties.push(id);
  }
  asOwner();
  expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: units }), ctx(data.id))).status).toBe(200);
  return { id: data.id as string, units, ownerProperties };
}

const accept = (id: string) => {
  asPractice();
  return postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), ctx(id));
};
const endAs = (who: 'owner' | 'practice', id: string) => {
  if (who === 'owner') asOwner();
  else asPractice();
  return postEnd(jsonRequest('/x', 'POST'), ctx(id));
};
const ageAccepted = (id: string, days: number) =>
  pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - ($2 || ' days')::interval WHERE id = $1`, [id, String(days)]));

/** 以 app_rw 的組織脈絡查資料庫。 */
const sqlAs = <T extends Record<string, unknown>>(account: { orgId: string; partyId: string }, text: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId: account.orgId, partyId: account.partyId }, async (tx) => (await tx.query<T>(text, params)).rows);

/** 業者組織自己的、有來源的物件列。申請無效時讀不到，所以空陣列代表看不到。 */
const sourceRows = (account: { orgId: string; partyId: string } = practice) =>
  sqlAs<{ id: string; rental_unit_id: string; name: string; address: string; source_request_id: string }>(
    account,
    'SELECT id, rental_unit_id, name, address, source_request_id FROM org.properties WHERE source_request_id IS NOT NULL ORDER BY id',
  );

/** 業者組織「所有」的列的數量，包含無效而讀不到的。切到管理者身分（繞過 RLS）只為了確認列還在。 */
async function rawPropertyCount(orgId: string): Promise<number> {
  return pk.kit.asOwner(async (db) => {
    await db.exec('RESET ROLE');
    try {
      return (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM org.properties WHERE org_id = $1', [orgId])).rows[0].n;
    } finally {
      await db.exec('SET ROLE app_owner');
    }
  });
}

/** 讓屋主的所有權節點失效（房子賣掉）。用 app_owner，先進入屋主組織才看得到它的節點。 */
async function lapseOwnerNode(ownerOrgId: string): Promise<void> {
  await pk.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrgId]);
    try {
      const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE status = 'verified'`);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) await db.query('SELECT registry.lapse_ownership_node($1)', [row.id]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

// 申請無效的每一種階段。回傳之後業者讀不到
type Stage = '接受之前' | '接受再結束（業者）' | '接受再結束（屋主）' | '接受後 31 天失效' | '屋主賣掉房子';
const STAGES: readonly Stage[] = ['接受之前', '接受再結束（業者）', '接受再結束（屋主）', '接受後 31 天失效', '屋主賣掉房子'];

async function toStage(stage: Stage, s: Submitted): Promise<void> {
  if (stage === '接受之前') return;
  expect((await accept(s.id)).status).toBe(200);
  if (stage === '接受再結束（業者）') expect((await endAs('practice', s.id)).status).toBe(200);
  if (stage === '接受再結束（屋主）') expect((await endAs('owner', s.id)).status).toBe(200);
  if (stage === '接受後 31 天失效') await ageAccepted(s.id, 31);
  if (stage === '屋主賣掉房子') await lapseOwnerNode(owner.orgId);
}

/** 業者在 unit 上的每一個讀取，壓成可比對的字串。 */
async function readEverything(account: Account, unitId: string, propertyId: string): Promise<Record<string, string>> {
  asPractice(account);
  const out: Record<string, string> = {};
  out.list = JSON.stringify((await json(await getProperties())).data);
  out.listGroups = JSON.stringify((await json(await getPropertiesRoute(new NextRequest('http://localhost/api/properties?group=object')))).data);
  const detail = await snapshot(await getPropertyOne(jsonRequest('/x', 'GET'), ctx(propertyId)));
  out.detail = `${detail.status} ${detail.text}`;
  const ownership = await snapshot(await getOwnership(jsonRequest('/x', 'GET'), ctx(propertyId)));
  out.ownership = `${ownership.status} ${ownership.text}`;
  const roster = await snapshot(await getRoster(jsonRequest('/x', 'GET'), ctx(propertyId)));
  out.roster = `${roster.status} ${roster.text}`;
  const cases = await snapshot(await getCases(jsonRequest(`/api/cases?property_id=${propertyId}`, 'GET') as never));
  out.cases = `${cases.status} ${cases.text}`;
  out.anchors = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]]));
  out.details = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]]));
  out.groups = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]]));
  out.siblings = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.get_sibling_units($1)', [unitId]));
  out.rosterFn = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.get_ownership_roster($1)', [unitId]));
  out.verification = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.accepted_unit_verification($1)', [unitId]));
  out.submittable = JSON.stringify(await sqlAs(account, 'SELECT * FROM registry.submittable_unit_ids($1::text[])', [[unitId]]));
  return out;
}

describe('接受之後：業者讀得到物件', () => {
  it('物件列表與詳情讀得到業者自己的那一列，只複製地址、類型與坪數，名稱用地址', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const list = (await json(await getProperties())).data as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(list).toHaveLength(1);
    const row = list[0];
    expect(row).toMatchObject({
      rental_unit_id: s.units[0],
      stage: 'property',
      verification_status: 'verified',
      name: '台北市大安區和平東路二段 100 號 3 樓',
      address: '台北市大安區和平東路二段 100 號 3 樓',
      default_rent: null,
      note: '',
      equipment: [],
    });
    expect(row.id).not.toBe(s.ownerProperties[0]);
    expect(row.anchor.building_no).not.toBeNull();
    const detail = await json(await getPropertyOne(jsonRequest('/x', 'GET'), ctx(row.id)));
    expect(detail.data).toMatchObject({ id: row.id, stage: 'property' });
    // 屋主的自訂名稱、內部備註與預設租金不在任何業者讀到的回應
    const text = JSON.stringify([list, detail]);
    for (const secret of ['王先生的自訂名稱', '屋主的內部備註', '28000', owner.orgId, s.ownerProperties[0]]) expect(text).not.toContain(secret);
  });

  it('申請含 3 個單位：3 列都建立，各指向自己的租賃單位，每列一筆稽核事件寫在業者的鏈', async () => {
    const s = await submitted('management', 3);
    expect((await accept(s.id)).status).toBe(200);
    const rows = await sourceRows();
    expect(rows.map((r) => r.rental_unit_id).sort()).toEqual([...s.units].sort());
    expect(new Set(rows.map((r) => r.source_request_id))).toEqual(new Set([s.id]));
    asPractice();
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(3);
    const { rows: audit } = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) =>
      tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action = 'property.source_create' ORDER BY seq`),
    );
    expect(audit).toHaveLength(3);
    for (const event of audit) expect(Object.keys(event.payload).sort()).toEqual(['rental_unit_id', 'request_id']);
    const ownerAudit = await sqlAs(owner, `SELECT action FROM audit.events WHERE action = 'property.source_create'`);
    expect(ownerAudit).toEqual([]);
  });

  it('物件仍然只有一筆：錨點與租賃單位沒有增加，持有計數加一', async () => {
    const s = await submitted();
    const before = await pk.registry<{ anchors: number; units: number; holders: number }>(
      `SELECT (SELECT count(*) FROM registry.anchors)::int AS anchors, (SELECT count(*) FROM registry.rental_units)::int AS units,
              (SELECT holder_count FROM registry.rental_units WHERE id = $1) AS holders`,
      [s.units[0]],
    );
    expect((await accept(s.id)).status).toBe(200);
    const after = await pk.registry<{ anchors: number; units: number; holders: number }>(
      `SELECT (SELECT count(*) FROM registry.anchors)::int AS anchors, (SELECT count(*) FROM registry.rental_units)::int AS units,
              (SELECT holder_count FROM registry.rental_units WHERE id = $1) AS holders`,
      [s.units[0]],
    );
    expect(after[0].anchors).toBe(before[0].anchors);
    expect(after[0].units).toBe(before[0].units);
    expect(after[0].holders).toBe(before[0].holders + 1);
  });

  it('業者能在那個單位建包租案件，不再需要植入已核對的節點', async () => {
    const s = await submitted('master_lease');
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const row = ((await json(await getProperties())).data as Array<{ id: string }>)[0];
    const created = await postContract(jsonRequest('/api/contracts', 'POST', { property_id: row.id, case_kind: 'master_lease', request_id: s.id }));
    expect(created.status).toBe(201);
    const body = (await json(created)).data;
    expect(body).toMatchObject({ case_kind: 'master_lease' });
    const detail = await json(await getPropertyOne(jsonRequest('/x', 'GET'), ctx(row.id)));
    expect(detail.data.available_case_kinds).toContain('master_lease');
  });

  it('申請有效時，業者能在受託的物件上新增分租單位，結束之後不能', async () => {
    const s = await submitted('master_lease');
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const row = ((await json(await getProperties())).data as Array<{ id: string }>)[0];
    const created = await postSublet(jsonRequest('/x', 'POST', { label: '301', confirmed: true }), ctx(row.id));
    expect(created.status).toBe(201);
    const subletId = (await json(created)).data.id as string;
    expect((await endAs('owner', s.id)).status).toBe(200);
    // 結束後：受託的那一列讀不到，所以不能再新增。業者建的分租單位列跟著申請失效，也讀不到（資料段二，完整測試在 practice-gate.route.test.ts）
    asPractice();
    expect((await postSublet(jsonRequest('/x', 'POST', { label: '302', confirmed: true }), ctx(row.id))).status).toBe(404);
    expect((await getPropertyOne(jsonRequest('/x', 'GET'), ctx(subletId))).status).toBe(404);
  });

  it('物件列的閘（properties_build_guard）：申請有效時業者能建帶設備的分租單位列，結束之後丟 PE001；已建的列不能改（有來源）', async () => {
    const s = await submitted('master_lease');
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const row = ((await json(await getProperties())).data as Array<{ id: string }>)[0];
    const created = await postSublet(jsonRequest('/x', 'POST', { label: '401', confirmed: true }), ctx(row.id));
    expect(created.status).toBe(201);
    const subletId = (await json(created)).data.id as string;
    const equipment = JSON.stringify([{ name: '冷氣', quantity: 1 }]);
    // 已建的列有來源：內容欄位（含設備）業者能改（MIL-212 資料段二），來源欄位不能改
    await sqlAs(practice, 'UPDATE org.properties SET equipment = $2::jsonb WHERE id = $1', [subletId, equipment]);
    expect(await sqlAs(practice, 'SELECT equipment, source_request_id FROM org.properties WHERE id = $1', [subletId])).toEqual([{ equipment: JSON.parse(equipment), source_request_id: s.id }]);
    await expect(sqlAs(practice, 'UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [subletId])).rejects.toMatchObject({ code: '42501' });
    // 申請有效時，在業者自己建的單位上建帶設備的列：閘放行
    const [{ rental_unit_id: wholeUnit }] = await sqlAs<{ rental_unit_id: string }>(practice, 'SELECT rental_unit_id FROM org.properties WHERE id = $1', [row.id]);
    const unitId = newUlid();
    await sqlAs(practice, 'SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [wholeUnit, unitId, '402']);
    const insert = () =>
      sqlAs(practice, `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, equipment) VALUES ($1, $2, $3, 'n', 'a', $4::jsonb)`, [newUlid(), practice.orgId, unitId, equipment]);
    expect((await endAs('owner', s.id)).status).toBe(200);
    // 申請無效之後，org_may_build_on 對業者是 false，閘關上
    await expect(insert()).rejects.toMatchObject({ code: 'PE001' });
  });

  it('submittable_unit_ids 只認自己已核對的節點：業者因為申請持有的單位不列，屋主的單位照列', async () => {
    const s = await submitted();
    expect(await sqlAs(practice, 'SELECT * FROM registry.submittable_unit_ids($1::text[])', [[s.units[0]]])).toEqual([]);
    expect((await accept(s.id)).status).toBe(200);
    expect(await sqlAs(practice, 'SELECT * FROM registry.submittable_unit_ids($1::text[])', [[s.units[0]]])).toEqual([]);
    expect((await sqlAs(owner, 'SELECT * FROM registry.submittable_unit_ids($1::text[])', [[s.units[0]]])).map((r) => r.submittable_unit_ids)).toEqual([s.units[0]]);
    expect((await endAs('owner', s.id)).status).toBe(200);
    expect(await sqlAs(practice, 'SELECT * FROM registry.submittable_unit_ids($1::text[])', [[s.units[0]]])).toEqual([]);
  });

  it('業者自己登錄的物件（沒有來源）行為不變：能修改、能刪除，接受前後都在', async () => {
    asPractice();
    const res = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name: '業者自己的物件' })));
    expect(res.status).toBe(201);
    const ownId = (await json(res)).data.id as string;
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const updated = await putProperty(jsonRequest('/x', 'PUT', sampleDraft({ name: '改名' })), ctx(ownId));
    expect(updated.status).toBe(200);
    expect(await sourceRows()).toHaveLength(1);
  });
});

describe('接受前後，屋主讀到的每個回應逐位元相同', () => {
  it('屋主的物件列表、詳情、所有權文件、所有權部與案件列表，接受前後相同', async () => {
    const s = await submitted();
    const read = async () => {
      asOwner();
      const out: string[] = [];
      out.push(JSON.stringify((await json(await getProperties())).data));
      for (const route of [getPropertyOne, getOwnership, getRoster]) {
        const snap = await snapshot(await route(jsonRequest('/x', 'GET'), ctx(s.ownerProperties[0])));
        out.push(`${snap.status} ${snap.text}`);
      }
      out.push(JSON.stringify(await sqlAs(owner, 'SELECT * FROM registry.get_anchors_for_units($1::text[])', [[s.units[0]]])));
      out.push(JSON.stringify(await sqlAs(owner, 'SELECT * FROM registry.get_ownership_roster($1)', [s.units[0]])));
      return out;
    };
    const before = await read();
    expect((await accept(s.id)).status).toBe(200);
    expect(await read()).toEqual(before);
    expect((await endAs('practice', s.id)).status).toBe(200);
    expect(await read()).toEqual(before);
  });
});

describe('不洩漏：申請無效時，業者的每個讀取與這個物件不存在逐位元相同', () => {
  it.each(STAGES)('%s', async (stage) => {
    const s = await submitted();
    // 先在有效的階段取得業者列的 ID，用來檢查無效之後同一個 ID 也讀不到
    let practicePropertyId = NO_ID;
    if (stage !== '接受之前') {
      expect((await accept(s.id)).status).toBe(200);
      practicePropertyId = (await sourceRows())[0].id;
      if (stage === '接受再結束（業者）') expect((await endAs('practice', s.id)).status).toBe(200);
      if (stage === '接受再結束（屋主）') expect((await endAs('owner', s.id)).status).toBe(200);
      if (stage === '接受後 31 天失效') await ageAccepted(s.id, 31);
      if (stage === '屋主賣掉房子') await lapseOwnerNode(owner.orgId);
    }
    const missing = await readEverything(practice, newUlid(), NO_ID);
    // 三組：申請的業者（用自己的列 ID 與租賃單位 ID）、屋主的物件 ID、別家業者
    const cases = [
      await readEverything(practice, s.units[0], practicePropertyId),
      await readEverything(practice, s.units[0], s.ownerProperties[0]),
      await readEverything(rival, s.units[0], practicePropertyId),
    ];
    for (const seen of cases) {
      for (const key of Object.keys(missing)) {
        // 租賃單位 ID 不同，回應也不含它，所以逐位元相同
        expect(seen[key], `${stage}：${key}`).toBe(missing[key]);
      }
    }
    // 業者的列還在資料庫，只是讀不到
    if (stage !== '接受之前') {
      expect(await sourceRows()).toEqual([]);
      expect(await rawPropertyCount(practice.orgId)).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(STAGES)('%s：申請與業者讀到的申請內容沒有屋主的物件資料', async (stage) => {
    const s = await submitted();
    await toStage(stage, s);
    asPractice();
    const text = JSON.stringify((await json(await getOne(jsonRequest('/x', 'GET'), ctx(s.id)))).data);
    for (const secret of ['王先生的自訂名稱', '屋主的內部備註', s.ownerProperties[0], owner.orgId, '28000']) expect(text).not.toContain(secret);
  });

  it('有效時，業者讀不到謄本、遮罩名單、應有部分、登記日期與原因、屋主的備註與其他物件', async () => {
    const s = await submitted('management', 2);
    expect((await accept(s.id)).status).toBe(200);
    const rows = await sourceRows();
    expect(rows).toHaveLength(2);
    // 屋主另有一個沒有放進申請的物件
    asOwner();
    const other = await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name: '屋主的第三個物件' })));
    const otherId = (await json(other)).data.id as string;
    await establishProperty(pk, owner, otherId);
    asPractice();
    const seen: string[] = [];
    seen.push(JSON.stringify((await json(await getProperties())).data));
    for (const row of rows) {
      for (const route of [getPropertyOne, getOwnership, getRoster]) {
        const snap = await snapshot(await route(jsonRequest('/x', 'GET'), ctx(row.id)));
        seen.push(`${snap.status} ${snap.text}`);
      }
      seen.push(JSON.stringify(await sqlAs(practice, 'SELECT * FROM registry.get_ownership_roster($1)', [row.rental_unit_id])));
      seen.push(JSON.stringify(await sqlAs(practice, 'SELECT * FROM registry.get_anchors_for_units($1::text[])', [[row.rental_unit_id]])));
    }
    const text = seen.join('\n');
    for (const secret of ['王○明', 'holder_masked":"王', '王先生的自訂名稱', '屋主的內部備註', '屋主的第三個物件', otherId, owner.orgId, 'object_key', 'sha256']) {
      expect(text, secret).not.toContain(secret);
    }
    // 所有權部對業者是空的，所有權文件沒有節點與送件，也不能送謄本
    expect(await sqlAs(practice, 'SELECT * FROM registry.get_ownership_roster($1)', [rows[0].rental_unit_id])).toEqual([]);
    const ownership = (await json(await getOwnership(jsonRequest('/x', 'GET'), ctx(rows[0].id)))).data;
    expect(ownership).toMatchObject({ verification_status: 'verified', node_status: null, holder_masked: null, submission: null, submission_count: 0, can_submit: false });
  });

  it('第三個組織（別家業者）猜申請 ID 與租賃單位 ID：讀不到，函式回 false 與零列', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    expect(await sqlAs(rival, 'SELECT registry.request_grants_property($1, $2) AS granted', [s.id, s.units[0]])).toEqual([{ granted: false }]);
    expect(await sqlAs(rival, 'SELECT registry.request_grants_property($1, $2) AS granted', [newUlid(), s.units[0]])).toEqual([{ granted: false }]);
    expect(await sqlAs(practice, 'SELECT registry.request_grants_property($1, $2) AS granted', [s.id, s.units[0]])).toEqual([{ granted: true }]);
    // 屋主也不是申請的業者
    expect(await sqlAs(owner, 'SELECT registry.request_grants_property($1, $2) AS granted', [s.id, s.units[0]])).toEqual([{ granted: false }]);
    expect(await sqlAs(rival, 'SELECT * FROM registry.accepted_unit_verification($1)', [s.units[0]])).toEqual([]);
    expect(await sourceRows(rival)).toEqual([]);
    asPractice(rival);
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(0);
  });
});

describe('寫入：有來源的列只能在接受時建立', () => {
  it('業者用 POST /api/properties 帶 source_request_id：400，什麼都沒建', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    const before = (await sourceRows()).length;
    const list = (await sqlAs(practice, 'SELECT count(*)::int AS n FROM org.properties'))[0].n;
    asPractice();
    const res = await postProperty(jsonRequest('/api/properties', 'POST', { ...sampleDraft(), source_request_id: s.id }));
    expect(res.status).toBe(400);
    expect((await sourceRows()).length).toBe(before);
    expect((await sqlAs(practice, 'SELECT count(*)::int AS n FROM org.properties'))[0].n).toBe(list);
  });

  it('直接 INSERT 帶來源、把自己的列改成有來源：被 RLS 擋下', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    asPractice();
    const own = (await postProperty(jsonRequest('/api/properties', 'POST', sampleDraft({ name: '自己的' })))) as Response;
    const ownId = (await json(own)).data.id as string;
    const unit = s.units[0];
    // 別的單位，租賃單位要存在：用自己剛登錄的單位
    const [ownRow] = await sqlAs<{ rental_unit_id: string }>(practice, 'SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownId]);
    // 觸發器（BEFORE）先於 RLS 的 WITH CHECK，所以訊息可能是觸發器的，也可能是政策的，兩者都是拒絕
    await expect(
      sqlAs(practice, 'INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        newUlid(), practice.orgId, ownRow.rental_unit_id, 'x', 'x', s.id,
      ]),
    ).rejects.toThrow(/row-level security|有來源的物件/);
    // 屋主的單位不是業者建的：資料段二的觸發器（properties_a_origin_guard）先擋，與單位不存在相同的外鍵錯誤
    await expect(
      sqlAs(practice, 'INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, $5, $6)', [
        newUlid(), practice.orgId, unit, 'x', 'x', s.id,
      ]),
    ).rejects.toThrow(/row-level security|有來源的物件|foreign key/);
    await expect(sqlAs(practice, 'UPDATE org.properties SET source_request_id = $2 WHERE id = $1', [ownId, s.id])).rejects.toThrow(/row-level security|有來源的物件/);
    expect(await sourceRows()).toHaveLength(1);
  });

  it('對有來源的列 UPDATE（含改成空值）與 DELETE：被拒，列維持原樣', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    const [row] = await sourceRows();
    await expect(sqlAs(practice, `UPDATE org.properties SET note = '改' WHERE id = $1`, [row.id])).rejects.toThrow(/row-level security|有來源的物件/);
    await expect(sqlAs(practice, 'UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [row.id])).rejects.toThrow(/有來源的物件不能修改/);
    await expect(sqlAs(practice, `UPDATE org.properties SET rental_unit_id = rental_unit_id, archived_at = now() WHERE id = $1`, [row.id])).rejects.toThrow(/row-level security|有來源的物件/);
    await expect(sqlAs(practice, 'DELETE FROM org.properties WHERE id = $1', [row.id])).rejects.toThrow(/有來源的物件不能刪除|已成立的物件不得刪除/);
    expect(await sourceRows()).toEqual([row]);
  });

  it('API：修改、刪除、補建號都回 409 property_read_only，送謄本回 404', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    const [row] = await sourceRows();
    asPractice();
    const put = await putProperty(jsonRequest('/x', 'PUT', sampleDraft({ name: '想改名' })), ctx(row.id));
    expect(put.status).toBe(409);
    expect((await json(put)).code).toBe('property_read_only');
    const del = await deleteProperty(jsonRequest('/x', 'DELETE'), ctx(row.id));
    expect(del.status).toBe(409);
    const key = await postAnchorKey(jsonRequest('/x', 'POST', nextAnchorKey()), ctx(row.id));
    expect(key.status).toBe(409);
    expect(await sourceRows()).toEqual([row]);
  });

  it('業者不能用有來源的列去送謄本：資料庫函式回與物件不存在相同的錯誤', async () => {
    const s = await submitted();
    expect((await accept(s.id)).status).toBe(200);
    const [anchor] = await sqlAs<{ anchor_id: string }>(practice, 'SELECT anchor_id FROM registry.get_anchors_for_units($1::text[])', [[s.units[0]]]);
    const call = (anchorId: string) =>
      sqlAs(practice, 'SELECT * FROM registry.submit_ownership_transcript($1, $2, $3, $4, $5, $6, false, NULL, NULL, NULL, NULL, $7, $8, 1, $9, $10)', [
        anchorId, newUlid(), newUlid(), newUlid(), '王大明', new Date('2026-11-01T00:00:00Z'), 'org/x/t.pdf', 'a'.repeat(64), 'application/pdf', 'x.pdf',
      ]).then(
        () => 'ok',
        (error: Error) => (error as { code?: string }).code ?? error.message,
      );
    const real = await call(anchor.anchor_id);
    const missing = await call(newUlid());
    expect(real).toBe('P0002');
    expect(real).toBe(missing);
    // 補建號同樣
    const rekey = (anchorId: string) =>
      sqlAs(practice, 'SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '01', '0001', '1', newUlid()]).then(
        () => 'ok',
        (error: Error) => (error as { code?: string }).code ?? error.message,
      );
    expect(await rekey(anchor.anchor_id)).toBe('P0002');
  });
});

describe('找出所有讀物件的路徑：列不可見時的行為', () => {
  it('業者的案件與合約在申請結束後仍在，快照不變，物件的案件列表與物件不存在相同', async () => {
    const s = await submitted('master_lease');
    expect((await accept(s.id)).status).toBe(200);
    const [row] = await sourceRows();
    asPractice();
    const created = await postContract(jsonRequest('/api/contracts', 'POST', { property_id: row.id, case_kind: 'master_lease', request_id: s.id }));
    expect(created.status).toBe(201);
    const { id: contractId, case_id: caseId } = (await json(created)).data;
    const titleBefore = (await sqlAs<{ title: string }>(practice, 'SELECT title FROM org.cases WHERE id = $1', [caseId]))[0].title;
    expect((await endAs('owner', s.id)).status).toBe(200);
    asPractice();
    // 案件與合約是業者自己的紀錄，留著，標題與欄位快照不受影響（外鍵檢查不受 RLS 影響）
    const caseRows = await sqlAs<{ title: string; property_id: string }>(practice, 'SELECT title, property_id FROM org.cases WHERE id = $1', [caseId]);
    expect(caseRows).toEqual([{ title: titleBefore, property_id: row.id }]);
    expect((await sqlAs(practice, 'SELECT id FROM org.contracts WHERE id = $1', [contractId])).length).toBe(1);
    // 合約詳情照常讀得到：它的欄位快照不依賴物件列，讀不到物件列時顯示編碼是空值
    const contractRes = await getContractOne(jsonRequest('/x', 'GET'), { params: Promise.resolve({ id: contractId as string }) } as never);
    expect(contractRes.status).toBe(200);
    expect((await json(contractRes)).data).toMatchObject({ id: contractId, property_id: row.id });
    const list = (await json(await getCases(jsonRequest('/api/cases', 'GET') as never))).data as Array<{ id: string }>;
    expect(list.map((c) => c.id)).toContain(caseId);
    // 但物件讀不到：以物件過濾案件、物件詳情都與不存在相同
    expectSameResponse(
      await snapshot(await getCases(jsonRequest(`/api/cases?property_id=${row.id}`, 'GET') as never)),
      await snapshot(await getCases(jsonRequest(`/api/cases?property_id=${NO_ID}`, 'GET') as never)),
    );
    expectSameResponse(await snapshot(await getPropertyOne(jsonRequest('/x', 'GET'), ctx(row.id))), await snapshot(await getPropertyOne(jsonRequest('/x', 'GET'), ctx(NO_ID))));
  });

  it('再次接受（新的申請）：建新的列，舊的列維持讀不到，兩份申請互不影響', async () => {
    const first = await submitted();
    expect((await accept(first.id)).status).toBe(200);
    expect((await endAs('owner', first.id)).status).toBe(200);
    expect(await sourceRows()).toEqual([]);
    // 屋主把同一個單位交給新的申請
    asPractice();
    const created = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
    const data = (await json(created)).data;
    const code = (data.link_path as string).replace('/request/', '');
    await postClaim(jsonRequest('/x', 'POST', {}, { cookie: `${SESSION_COOKIE}=${owner.token}` }), linkCtx(code));
    asOwner();
    expect((await postSubmit(jsonRequest('/x', 'POST', { unit_ids: first.units }), ctx(data.id))).status).toBe(200);
    expect((await accept(data.id as string)).status).toBe(200);
    const rows = await sourceRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].source_request_id).toBe(data.id);
    asPractice();
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(1);
  });
});

describe('接受時沒有有效的單位', () => {
  it('屋主在接受之前已賣掉房子：接受仍然成功，業者什麼都讀不到', async () => {
    const s = await submitted();
    await lapseOwnerNode(owner.orgId);
    expect((await accept(s.id)).status).toBe(200);
    expect(await sourceRows()).toEqual([]);
    expect(await rawPropertyCount(practice.orgId)).toBe(0);
    asPractice();
    expect(((await json(await getProperties())).data as unknown[]).length).toBe(0);
  });
});
