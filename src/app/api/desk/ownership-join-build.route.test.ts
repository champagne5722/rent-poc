import { currentNoticeVersion } from '@/lib/consent';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { POST as postAnchorKey } from '@/app/api/properties/[id]/anchor-key/route';
import { POST as postConsent } from '@/app/api/properties/[id]/ownership/consent/route';
import { GET as getRoster } from '@/app/api/properties/[id]/ownership-roster/route';
import { POST as postOwnership } from '@/app/api/properties/[id]/ownership/route';
import { GET as getOne, PUT as putOne } from '@/app/api/properties/[id]/route';
import { GET as getSublets, POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { GET as getList, POST as postProperty } from '@/app/api/properties/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { GET as getRegistrations } from '@/app/api/registrations/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { readOwnerOverviewFacts } from '@/lib/owner-overview-pg-source';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import type { OrgTx } from '@/lib/pg/with-tx';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// MIL-225 資料段四（migration 0030_properties）：加入的共有人（弟弟）在自己的物件上新增分租單位與修正建號。
// 主要 seam：route handler 直接呼叫，配 PGlite 與切換組織。資料庫函式本身的案例在 src/lib/pg/co-owner-build.test.ts。
//
// 甲組織是先通過核對的王先生，乙組織是弟弟。兩邊登錄同一個建號，謄本寫兩人各二分之一。
// 不洩漏（ADR-0028 決議 1，story 24）：
//   1. 王先生的任何讀取回應，在弟弟新增分租單位、修正建號、改設備前後逐位元相同。
//   2. 弟弟讀不到王先生的分租單位，王先生讀不到弟弟的。
//   3. 失效的一方與別的組織：回應與一般屋主相同。

const KEY = { city: 'A', town: '02', section: '0021', buildingNo: '21700', subNo: '' };
const PDF = new TextEncoder().encode('%PDF-1.7\n謄本內容');
const NOW = new Date('2026-11-29T00:00:00Z');

beforeAll(async () => {
  kit = await setupPracticeKit();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) => new Request('http://localhost/x', body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) });
const nreq = (method: string, body?: unknown) => new NextRequest('http://localhost/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId, partyId: '00000000000000000000000004' }, fn);

async function actAsOperator() {
  const op = await kit.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

async function submitted(orgId: string) {
  actAs(orgId);
  const res = await postProperty(new NextRequest('http://localhost/api/properties', { method: 'POST', body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [], anchor: { key: KEY } }) }));
  const id = (await json(res)).data.id as string;
  await postConsent(nreq('POST', { decision: 'agree', version: currentNoticeVersion('transcript_id_pii') }), ctx(id));
  const form = new FormData();
  form.set('claimed_owner', '王大明');
  form.set('acquired_at', '2026-11-01');
  form.set('file', new File([PDF as BlobPart], '謄本.pdf', { type: 'application/pdf' }));
  await postOwnership(new NextRequest('http://localhost/x', { method: 'POST', body: form }), ctx(id));
  const rows = await kit.kit.asOwner(async (db) => (await db.query<{ id: string; payload: Record<string, string> }>(`SELECT id, payload FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open'`)).rows);
  return { orgId, propertyId: id, itemId: rows.find((r) => r.payload.claimant_org_id === orgId)!.id };
}
type Party = Awaited<ReturnType<typeof submitted>>;
const decide = (itemId: string, applicant: number) => deskDecision(req({ key_match: true, holder_match: true, reason: '相符', roster: twoHalves(applicant) }), ctx(itemId));

/** 王先生先成立，弟弟再送同一個建號，營運者判定加入為共有人。 */
async function bothJoined(): Promise<{ wang: Party; brother: Party }> {
  const wang = await submitted(kit.kit.orgA);
  await actAsOperator();
  await decide(wang.itemId, 1);
  const brother = await submitted(kit.kit.orgB);
  await actAsOperator();
  await decide(brother.itemId, 2);
  return { wang, brother };
}

/** 規則 1：只有一個屋主，自己成立。 */
async function aloneEstablished(orgId: string): Promise<Party> {
  const p = await submitted(orgId);
  await actAsOperator();
  await decide(p.itemId, 2);
  return p;
}

const sublet = (party: Party, label = '一樓', propertyId = party.propertyId) => {
  actAs(party.orgId);
  return postSublet(nreq('POST', { label }), ctx(propertyId));
};
const snap = async (res: Response) => ({ status: res.status, text: await res.text() });

const ULID = /[0-9A-HJKMNP-TV-Z]{26}/g;
function normalizeIds(text: string): string {
  const seen = new Map<string, string>();
  return text.replace(ULID, (m) => {
    if (!seen.has(m)) seen.set(m, `<id${seen.size}>`);
    return seen.get(m)!;
  });
}

/** 一個組織從外面能觀察到的輸出：物件列表與詳情、同層單位、所有權部、通知、申請列表、屋主總覽的資料，加上資料庫裡自己組織的列。 */
async function observe(party: Party) {
  actAs(party.orgId);
  const get = async (res: Response) => ({ status: res.status, text: await res.text() });
  const property = await get(await getOne(nreq('GET'), ctx(party.propertyId)));
  const list = await get(await getList(new NextRequest('http://localhost/api/properties?include=registrations')));
  const grouped = await get(await getList(new NextRequest('http://localhost/api/properties?group=object')));
  const siblings = await get(await getSublets(nreq('GET'), ctx(party.propertyId)));
  const roster = await get(await getRoster(nreq('GET'), ctx(party.propertyId)));
  const notifications = await get(await getNotifications(new NextRequest('http://localhost/api/notifications')));
  const registrations = await get(await getRegistrations());
  const rows = await asOrg(party.orgId, async (tx) => ({
    overview: await readOwnerOverviewFacts(tx, party.orgId, NOW),
    properties: (await tx.query('SELECT id, rental_unit_id, name, address, note, equipment, archived_at, updated_at FROM org.properties ORDER BY id')).rows,
    siblingUnits: (await tx.query('SELECT * FROM registry.get_sibling_units($1) ORDER BY suffix, property_id', [(await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [party.propertyId])).rows[0].rental_unit_id])).rows,
    notificationRows: (await tx.query('SELECT kind, title, body, link_path, read_at FROM org.notifications ORDER BY id')).rows,
    events: (await tx.query('SELECT actor_type, actor_id, action, object_type, object_id, payload FROM audit.events ORDER BY seq')).rows,
    nodes: (await tx.query('SELECT id, anchor_id, status, key_match, holder_match, holder_masked FROM org.ownership_nodes ORDER BY created_at')).rows,
  }));
  return { property, list, grouped, siblings, roster, notifications, registrations, ...rows };
}

const lapseNodeOf = async (orgId: string) =>
  kit.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE org_id = $1 AND status = 'verified'`, [orgId]);
      await db.query('SELECT registry.lapse_ownership_node($1)', [rows[0].id]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

describe('弟弟加入後新增分租單位：回應與一般屋主相同', () => {
  it('201 與回應形狀與王先生自己新增相同，後綴各自從 0001 起，不共用編號', async () => {
    const { wang, brother } = await bothJoined();
    const w = await sublet(wang, '王一');
    const b = await sublet(brother, '弟一');
    const b2 = await sublet(brother, '弟二');
    expect(w.status).toBe(201);
    expect(b.status).toBe(201);
    const wBody = await json(w);
    const bBody = await json(b);
    expect(Object.keys(bBody)).toEqual(Object.keys(wBody));
    expect(Object.keys(bBody.data)).toEqual(Object.keys(wBody.data));
    expect(wBody.data.suffix).toBe('0001');
    expect(bBody.data.suffix).toBe('0001');
    expect((await json(b2)).data.suffix).toBe('0002');
  });

  it('弟弟自己讀得到：新物件在他的列表與詳情，同層單位有整戶與新單位；設備與建案件的閘照一般屋主', async () => {
    const { brother } = await bothJoined();
    const created = (await json(await sublet(brother, '弟一'))).data.id as string;
    actAs(brother.orgId);
    const detail = await json(await getOne(nreq('GET'), ctx(created)));
    expect(detail.data).toMatchObject({ id: created, available_case_kinds: ['lease'] });
    const siblings = (await json(await getSublets(nreq('GET'), ctx(brother.propertyId)))).data as Array<{ suffix: string }>;
    expect(siblings.map((s) => s.suffix)).toEqual(['0000', '0001']);
    const put = await putOne(nreq('PUT', { name: '弟弟的分租', address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [{ name: '冷氣', quantity: 2 }] }), ctx(created));
    expect(put.status).toBe(200);
  });

  it('設備的閘：弟弟與一般屋主在已核對的物件上都能改設備，回應形狀相同', async () => {
    const { brother } = await bothJoined();
    const input = { name: '大安區溫馨兩房', address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [{ name: '冷氣', quantity: 2 }] };
    actAs(brother.orgId);
    const joined = await snap(await putOne(nreq('PUT', input), ctx(brother.propertyId)));
    await kit.reset();
    const alone = await aloneEstablished(kit.kit.orgB);
    actAs(alone.orgId);
    const single = await snap(await putOne(nreq('PUT', input), ctx(alone.propertyId)));
    expect(joined.status).toBe(200);
    expect(normalizeIds(joined.text)).toBe(normalizeIds(single.text).replace(/"updated_at":"[^"]*"/g, '"updated_at":"<t>"'));
  });
});

describe('弟弟送修正建號：回應與一般屋主相同', () => {
  it('200 與 change_requested，回應形狀相同；鍵不變，排一張審核項目', async () => {
    const { brother } = await bothJoined();
    actAs(brother.orgId);
    const joined = await snap(await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(brother.propertyId)));
    const items = await kit.kit.asOwner(async (db) => (await db.query<{ subject_id: string; building: string }>(`SELECT subject_id, payload #>> '{claimed_key,building_no}' AS building FROM registry.review_items WHERE type = 'anchor_rekey' AND status = 'open'`)).rows);
    expect(items).toHaveLength(1);
    expect(items[0].building).toBe('21799');
    await kit.reset();
    const alone = await aloneEstablished(kit.kit.orgB);
    actAs(alone.orgId);
    const single = await snap(await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(alone.propertyId)));
    expect(joined.status).toBe(200);
    expect(JSON.parse(joined.text).data.change_requested).toBe(true);
    expect(normalizeIds(joined.text)).toBe(normalizeIds(single.text));
  });
});

describe('不洩漏', () => {
  it('王先生的讀取回應在弟弟新增分租單位、修正建號、改設備前後逐位元相同', async () => {
    const { wang, brother } = await bothJoined();
    const before = await observe(wang);
    const created = (await json(await sublet(brother, '弟一'))).data.id as string;
    await sublet(brother, '弟二');
    actAs(brother.orgId);
    await putOne(nreq('PUT', { name: '弟弟的分租', address: '台北市大安區和平東路二段 100 號 3 樓', equipment: [{ name: '冷氣', quantity: 2 }] }), ctx(created));
    expect((await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(brother.propertyId))).status).toBe(200);
    const after = await observe(wang);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(after).toEqual(before);
  });

  it('王先生的同層單位與總覽沒有弟弟的單位：弟弟新增前後都只有他自己的整戶單位', async () => {
    const { wang, brother } = await bothJoined();
    await sublet(brother, '弟一');
    const seen = await observe(wang);
    expect((JSON.parse(seen.siblings.text).data as unknown[]).length).toBe(1);
    expect(seen.siblingUnits).toHaveLength(1);
    expect(seen.overview.units).toHaveLength(1);
  });

  it('弟弟讀不到王先生的分租單位，王先生讀不到弟弟的：列表只有自己的，詳情與同層單位回應等同不存在', async () => {
    const { wang, brother } = await bothJoined();
    const w = (await json(await sublet(wang, '王一'))).data.id as string;
    const b = (await json(await sublet(brother, '弟一'))).data.id as string;
    const missing = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

    actAs(brother.orgId);
    expect(await snap(await getOne(nreq('GET'), ctx(w)))).toEqual(await snap(await getOne(nreq('GET'), ctx(missing))));
    const brotherList = (await json(await getList(new NextRequest('http://localhost/api/properties?include=registrations')))).data as Array<{ id: string }>;
    expect(brotherList.map((p) => p.id).sort()).toEqual([brother.propertyId, b].sort());
    const brotherSiblings = (await json(await getSublets(nreq('GET'), ctx(brother.propertyId)))).data as Array<{ property_id: string }>;
    expect(brotherSiblings.map((s) => s.property_id)).not.toContain(w);

    actAs(wang.orgId);
    expect(await snap(await getOne(nreq('GET'), ctx(b)))).toEqual(await snap(await getOne(nreq('GET'), ctx(missing))));
    const wangList = (await json(await getList(new NextRequest('http://localhost/api/properties?include=registrations')))).data as Array<{ id: string }>;
    expect(wangList.map((p) => p.id).sort()).toEqual([wang.propertyId, w].sort());
    const wangSiblings = (await json(await getSublets(nreq('GET'), ctx(wang.propertyId)))).data as Array<{ property_id: string }>;
    expect(wangSiblings.map((s) => s.property_id)).not.toContain(b);
  });

  it('別的組織往弟弟的物件新增分租單位或修正建號：回應與不存在的物件相同，什麼都沒寫', async () => {
    const { wang, brother } = await bothJoined();
    const missing = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const unitsBefore = await kit.kit.asOwner(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n);
    actAs(wang.orgId);
    const toBrother = await snap(await postSublet(nreq('POST', { label: '偷建' }), ctx(brother.propertyId)));
    const toMissing = await snap(await postSublet(nreq('POST', { label: '偷建' }), ctx(missing)));
    expect(toBrother).toEqual(toMissing);
    const keyToBrother = await snap(await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(brother.propertyId)));
    const keyToMissing = await snap(await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(missing)));
    expect(keyToBrother).toEqual(keyToMissing);
    const unitsAfter = await kit.kit.asOwner(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n);
    expect(unitsAfter).toBe(unitsBefore);
  });

  it('失效的一方（弟弟的節點已失效）：新增分租單位的回應與失效的一般屋主相同', async () => {
    const { brother } = await bothJoined();
    await lapseNodeOf(kit.kit.orgB);
    const joined = await snap(await sublet(brother, '弟一'));
    await kit.reset();
    const alone = await aloneEstablished(kit.kit.orgB);
    await lapseNodeOf(kit.kit.orgB);
    const single = await snap(await sublet(alone, '弟一'));
    expect(joined.status).toBe(409);
    expect(normalizeIds(joined.text)).toBe(normalizeIds(single.text));
    const created = await kit.kit.asOwner(async (db) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM registry.rental_units WHERE unit_type = 'sublet'`)).rows[0].n);
    expect(created).toBe(0);
  });

  it('失效的一方送修正建號：仍被擋，回應與資料段四之前相同（409 與固定文字），什麼都沒排', async () => {
    const { brother } = await bothJoined();
    await lapseNodeOf(kit.kit.orgB);
    actAs(brother.orgId);
    const joined = await snap(await postAnchorKey(nreq('POST', { ...KEY, buildingNo: '21799' }), ctx(brother.propertyId)));
    expect(joined).toEqual({ status: 409, text: '{"error":"物件目前不能修正建號"}' });
    const items = await kit.kit.asOwner(async (db) => (await db.query(`SELECT 1 FROM registry.review_items WHERE type = 'anchor_rekey'`)).rows);
    expect(items).toHaveLength(0);
  });
});
