import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { retireMovable, updateMovable } from '@/lib/movables';
import { placeMovable } from '@/lib/movables/test-kit';
import { createPropertyAt, createVerifiedProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { withTx } from '@/lib/pg/database';
import { POST as postContract } from '../contracts/route';
import type { OrgTx } from '@/lib/pg/with-tx';
import { GET as getProperty, PUT as putProperty } from '../properties/[id]/route';
import { GET as getForProperty, POST as createForProperty } from '../properties/[id]/listing/route';
import { GET as searchFront } from '../rent/listings/route';
import { GET as getFront } from '../rent/listings/[id]/route';
import { GET as getOne, PUT } from './[id]/route';
import { POST as publish } from './[id]/publish/route';
import { POST as unlist } from './[id]/unlist/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #760：刊登的 API 與前台讀的發布快照。PGlite，app_rw，RLS 生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const body = (payload: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(payload) });
const empty = () => new NextRequest('http://localhost/x', { method: 'POST' });
const frontSearch = (qs = '') => searchFront(new NextRequest(`http://localhost/api/rent/listings${qs}`));

const valid = { title: '大安區近捷運套房', description: '採光好', rent: 18000, deposit: 36000, management_fee: 500, available_from: '2027-01-01' };
/** 發布必須有位置（#823），所以草稿預設都標好 */
const marked = { marked_lat: 25.0337, marked_lng: 121.5434 };

async function newDraft(over: Record<string, unknown> = {}): Promise<{ propertyId: string; listingId: string }> {
  const propertyId = await createVerifiedProperty(kit);
  const res = await createForProperty(body({ ...valid, ...marked, ...over }), ctx(propertyId));
  expect(res.status).toBe(201);
  return { propertyId, listingId: (await json(res)).data.id };
}

describe('建立刊登', () => {
  it('已核對的物件建立草稿，地址只到路段，縣市與區已正規化', async () => {
    const { propertyId, listingId } = await newDraft();
    const got = await json(await getForProperty(new NextRequest('http://localhost/x'), ctx(propertyId)));
    expect(got.data).toMatchObject({ id: listingId, status: 'draft', city: '臺北市', district: '大安區', public_address: '臺北市大安區某路', lister_label: '屋主自租' });
  });

  it('未核對的物件不能刊登', async () => {
    const propertyId = await createPropertyAt(kit, 'pending_verification');
    const res = await createForProperty(body(valid), ctx(propertyId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('property_not_verified');
  });

  it('押金超過兩個月租金、含禁用字串，回 400', async () => {
    const propertyId = await createVerifiedProperty(kit);
    expect((await createForProperty(body({ ...valid, deposit: 36001 }), ctx(propertyId))).status).toBe(400);
    const res = await createForProperty(body({ ...valid, description: '廣告僅供參考' }), ctx(propertyId));
    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain('廣告僅供參考');
  });

  it('別的組織的物件，回應與不存在相同', async () => {
    const propertyId = await createVerifiedProperty(kit);
    actAs(kit.orgB);
    const other = await createForProperty(body(valid), ctx(propertyId));
    const missing = await createForProperty(body(valid), ctx(newUlid()));
    expect(other.status).toBe(missing.status);
    expect(await other.text()).toBe(await missing.text());
  });
});

describe('發布、修改與下架', () => {
  it('發布後前台搜得到、讀得到；前台的欄位不含組織與物件編號', async () => {
    const { listingId } = await newDraft();
    expect((await json(await frontSearch())).data).toEqual([]);
    const res = await publish(empty(), ctx(listingId));
    expect((await json(res)).data.status).toBe('published');

    const list = (await json(await frontSearch('?city=台北市&district=大安區&rent_max=20000'))).data;
    expect(list.map((l: { id: string }) => l.id)).toEqual([listingId]);
    expect(Object.keys(list[0])).not.toEqual(expect.arrayContaining(['org_id']));
    expect(list[0]).not.toHaveProperty('property_id');
    expect(list[0]).not.toHaveProperty('rental_unit_id');
    expect((await json(await frontSearch('?rent_max=10000'))).data).toEqual([]);

    const one = await getFront(new NextRequest('http://localhost/x'), ctx(listingId));
    expect((await json(one)).data).toMatchObject({ id: listingId, title: valid.title, rent: 18000, public_address: '臺北市大安區某路' });
  });

  it('刊登中修改，前台立即顯示新內容', async () => {
    const { listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    const res = await PUT(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ ...valid, rent: 17000, deposit: 34000 }) }), ctx(listingId));
    expect(res.status).toBe(200);
    expect((await json(await getFront(new NextRequest('http://localhost/x'), ctx(listingId)))).data.rent).toBe(17000);
  });

  it('同一個租賃單位只能有一筆刊登中', async () => {
    const { propertyId, listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    const second = (await json(await createForProperty(body({ ...valid, ...marked }), ctx(propertyId)))).data.id;
    const res = await publish(empty(), ctx(second));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('unit_already_listed');
  });

  it('下架後前台讀單筆，與不存在、格式錯誤的回應相同', async () => {
    const { listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    expect((await json(await unlist(empty(), ctx(listingId)))).data.status).toBe('unlisted');
    const gone = await getFront(new NextRequest('http://localhost/x'), ctx(listingId));
    const missing = await getFront(new NextRequest('http://localhost/x'), ctx(newUlid()));
    const bad = await getFront(new NextRequest('http://localhost/x'), ctx('bad'));
    expect(gone.status).toBe(404);
    const missingText = await missing.text();
    expect(await gone.text()).toBe(missingText);
    expect(await bad.text()).toBe(missingText);
    expect((await json(await getOne(new NextRequest('http://localhost/x'), ctx(listingId)))).data).toMatchObject({ status: 'unlisted', unlisted_reason: 'manual' });
  });

  it('別的組織讀不到也改不了刊登', async () => {
    const { listingId } = await newDraft();
    actAs(kit.orgB);
    expect((await getOne(new NextRequest('http://localhost/x'), ctx(listingId))).status).toBe(404);
    expect((await publish(empty(), ctx(listingId))).status).toBe(404);
    expect((await unlist(empty(), ctx(listingId))).status).toBe(404);
  });
});

describe('刊登的位置與大概位置（#820）', () => {
  const at = { marked_lat: 25.0337, marked_lng: 121.5434 };
  const get = () => new NextRequest('http://localhost/x');
  const put = (id: string, payload: unknown) => PUT(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify(payload) }), ctx(id));
  const front = async (id: string) => (await json(await getFront(get(), ctx(id)))).data;

  it('刊登中的刊登有大概位置，前台的單筆與列表都讀不到原位置', async () => {
    const { listingId } = await newDraft(at);
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject(at);
    await publish(empty(), ctx(listingId));
    const one = await front(listingId);
    // 200 公尺約是緯度 0.0018 度、經度 0.002 度
    expect(Math.abs(one.approx_lat - at.marked_lat)).toBeLessThan(0.0019);
    expect(Math.abs(one.approx_lng - at.marked_lng)).toBeLessThan(0.0021);
    const [listed] = (await json(await frontSearch())).data;
    expect(listed).toMatchObject({ approx_lat: one.approx_lat, approx_lng: one.approx_lng });
    // 單筆比列表多全部照片的編號（#866）
    expect(one.photo_ids).toEqual([]);
    delete one.photo_ids;
    for (const row of [one, listed]) {
      // 前台能看到的全部欄位。多一欄就要先想清楚它能不能推回原位置
      expect(Object.keys(row).sort()).toEqual(
        ['approx_lat', 'approx_lng', 'available_from', 'building_age', 'city', 'cover_photo_id', 'deposit', 'description', 'district', 'equipment', 'id', 'legal_use', 'lister_label', 'management_fee', 'property_type', 'public_address', 'published_at', 'rent', 'size', 'title'],
      );
    }
  });

  it('草稿沒有位置時能儲存，發布時擋下並說要先標位置；標好之後就能發布', async () => {
    const { listingId } = await newDraft({ marked_lat: null, marked_lng: null });
    const res = await publish(empty(), ctx(listingId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'location_missing', error: expect.stringContaining('還沒有標位置') });
    expect((await json(await getOne(get(), ctx(listingId)))).data.status).toBe('draft');
    await put(listingId, { ...valid, ...at });
    expect((await publish(empty(), ctx(listingId))).status).toBe(200);
  });

  it('刊登中的刊登沒有位置時，修改其他內容不會被擋下，也不會下架；大概位置是空值', async () => {
    const { listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    await put(listingId, { ...valid, marked_lat: null, marked_lng: null });
    expect((await put(listingId, { ...valid, title: '只改標題' })).status).toBe(200);
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject({ status: 'published', title: '只改標題', marked_lat: null });
    expect(await front(listingId)).toMatchObject({ approx_lat: null, approx_lng: null });
  });

  it('修改時沒有帶位置就保留，帶 null 就清掉', async () => {
    const { listingId } = await newDraft(at);
    expect((await put(listingId, { ...valid, title: '改標題' })).status).toBe(200);
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject({ title: '改標題', ...at });
    expect((await put(listingId, { ...valid, marked_lat: null, marked_lng: null })).status).toBe(200);
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject({ marked_lat: null, marked_lng: null });
  });

  it.each([
    ['只有緯度', { marked_lat: 25.03 }, '位置必須同時有緯度與經度'],
    ['經度是 null', { marked_lat: 25.03, marked_lng: null }, '位置必須同時有緯度與經度'],
    ['不是數字', { marked_lat: '25.03', marked_lng: '121.5' }, '位置必須同時有緯度與經度'],
    ['在臺灣以外', { marked_lat: 35.68, marked_lng: 139.76 }, '位置必須在臺灣與離島內'],
  ])('位置不合格（%s）時，建立與修改都回 400', async (_name, location, message) => {
    const { propertyId, listingId } = await newDraft();
    for (const res of [await createForProperty(body({ ...valid, ...location }), ctx(propertyId)), await put(listingId, { ...valid, ...location })]) {
      expect(res.status).toBe(400);
      expect((await json(res)).error).toBe(message);
    }
  });
});

describe('發布的並行', () => {
  it('同一個租賃單位的兩筆草稿同時發布，只有一筆成功，另一筆回 409 而不是 500', async () => {
    const { propertyId, listingId } = await newDraft();
    const second = (await json(await createForProperty(body({ ...valid, ...marked }), ctx(propertyId)))).data.id;
    const results = await Promise.all([publish(empty(), ctx(listingId)), publish(empty(), ctx(second))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});

describe('物件修改後，刊登跟著物件更新（條例第 13 條第 1 項）', () => {
  const get = () => new NextRequest('http://localhost/x');
  async function editProperty(propertyId: string, change: Record<string, unknown>): Promise<Response> {
    const { data } = await json(await getProperty(get(), ctx(propertyId)));
    const payload = { name: data.name, address: data.address, type: data.type, size: data.size, default_rent: data.default_rent, note: data.note, ...change };
    return putProperty(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify(payload) }), ctx(propertyId));
  }
  const unlistedNotices = () =>
    withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ title: string; link_path: string }>("SELECT title, link_path FROM org.notifications WHERE kind = 'listing.unlisted'")).rows);

  it('刊登中的刊登：物件的地址、坪數改了，前台立即顯示新的值', async () => {
    const { propertyId, listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    const res = await editProperty(propertyId, { address: '台北市中山區南京東路二段 10 號 3 樓', size: 30 });
    expect(res.status).toBe(200);
    const front = (await json(await getFront(get(), ctx(listingId)))).data;
    expect(front).toMatchObject({ city: '臺北市', district: '中山區', public_address: '臺北市中山區南京東路二段', size: 30 });
    expect(JSON.stringify(front)).not.toContain('10 號');
  });

  it('設備是發布時由動產帶入的快照；刊登中動產變動時跟著更新，下架後不更新', async () => {
    const { propertyId, listingId } = await newDraft();
    const asOwner = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
    const equipmentOf = () => asOwner(async (tx) => (await tx.query<{ equipment: unknown }>('SELECT equipment FROM org.listings WHERE id = $1', [listingId])).rows[0].equipment);
    const cooler = await asOwner((tx) => placeMovable(tx, propertyId, '冷氣'));
    // 草稿不跟著動
    expect(await equipmentOf()).toEqual([]);
    expect((await publish(empty(), ctx(listingId))).status).toBe(200);
    expect(await equipmentOf()).toEqual([{ name: '冷氣', quantity: 1 }]);
    const fridge = await asOwner((tx) => placeMovable(tx, propertyId, '冰箱'));
    const front = async () => (await json(await getFront(get(), ctx(listingId)))).data.equipment;
    expect(await front()).toEqual([{ name: '冷氣', quantity: 1 }, { name: '冰箱', quantity: 1 }]);
    await asOwner((tx) => updateMovable(tx, cooler.id, { rentalUnitId: null }));
    expect(await front()).toEqual([{ name: '冰箱', quantity: 1 }]);
    await asOwner((tx) => tx.query(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1`, [listingId]));
    await asOwner((tx) => retireMovable(tx, fridge.id, { reason: 'scrapped' }));
    expect(await equipmentOf()).toEqual([{ name: '冰箱', quantity: 1 }]);
  });

  it.each([
    ['縣市', '新北市大安區某路 1 號'],
    ['行政區', '台北市信義區某路 1 號'],
    ['路段', '台北市大安區和平東路二段 1 號'],
  ])('%s改變時刊登的位置清空，刊登維持刊登中；只改門牌時位置不變', async (_name, address) => {
    const at = { marked_lat: 25.0337, marked_lng: 121.5434 };
    const { propertyId, listingId } = await newDraft(at);
    await publish(empty(), ctx(listingId));
    const listing = async () => (await json(await getOne(get(), ctx(listingId)))).data;
    await editProperty(propertyId, { address: '台北市大安區某路 99 號 9 樓', size: 31 });
    expect(await listing()).toMatchObject({ status: 'published', size: 31, ...at });
    await editProperty(propertyId, { address });
    expect(await listing()).toMatchObject({ status: 'published', marked_lat: null, marked_lng: null });
    expect((await json(await getFront(get(), ctx(listingId)))).data).toMatchObject({ approx_lat: null, approx_lng: null });
  });

  it('草稿也跟著更新，之後發布不會帶出舊的地址', async () => {
    const { propertyId, listingId } = await newDraft();
    await editProperty(propertyId, { address: '新北市板橋區文化路一段 1 號' });
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject({ status: 'draft', city: '新北市', district: '板橋區', public_address: '新北市板橋區文化路一段' });
  });

  it('物件地址讀不到縣市與鄉鎮市區：物件照樣儲存，刊登中的刊登自動下架並通知組織', async () => {
    const { propertyId, listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    const res = await editProperty(propertyId, { address: '某某社區 5 號' });
    expect(res.status).toBe(200);
    expect((await json(await getProperty(get(), ctx(propertyId)))).data.address).toBe('某某社區 5 號');
    expect((await getFront(get(), ctx(listingId))).status).toBe(404);
    expect((await json(await getOne(get(), ctx(listingId)))).data).toMatchObject({ status: 'unlisted', unlisted_reason: 'property_changed' });
    const notes = await unlistedNotices();
    expect(notes).toHaveLength(1);
    expect(notes[0].link_path).toBe(`/properties/${propertyId}`);
  });

  it('物件地址讀不到縣市區時，草稿不能發布', async () => {
    const { propertyId, listingId } = await newDraft();
    await editProperty(propertyId, { address: '某某社區 5 號' });
    const res = await publish(empty(), ctx(listingId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('address_unparsable');
  });

  it('物件只改了刊登不用的欄位（備註）時，刊登不變，也不寫通知', async () => {
    const { propertyId, listingId } = await newDraft();
    await publish(empty(), ctx(listingId));
    const before = (await json(await getOne(get(), ctx(listingId)))).data;
    expect((await editProperty(propertyId, { note: '只改備註' })).status).toBe(200);
    const after = (await json(await getOne(get(), ctx(listingId)))).data;
    expect(after.updated_at).toBe(before.updated_at);
    expect(await unlistedNotices()).toHaveLength(0);
  });
});

describe('業者的刊登權（#855，ADR-0106 決議 6、10）', () => {
  const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
  const publishWith = (id: string, payload?: unknown) => publish(payload === undefined ? new NextRequest('http://localhost/x', { method: 'POST' }) : body(payload), ctx(id));

  const createListing = async (propertyId: string): Promise<string> => {
    const res = await createForProperty(body({ ...valid, ...marked }), ctx(propertyId));
    const created = await json(res);
    expect({ status: res.status, error: created.error }).toEqual({ status: 201, error: undefined });
    return created.data.id;
  };

  async function activeCase(kind: 'master_lease' | 'letting_mandate') {
    await seedPracticeOrg(kit, {
      orgId: kit.orgA,
      licenses: { brokerage: 'verified' },
      broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' },
    });
    const owner = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [owner]));
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: owner, address: '台北市大安區某路 1 號' });
    asPractice();
    const created = await postContract(body(kind === 'master_lease' ? { property_id: granted.propertyId, case_kind: kind, request_id: granted.requestId } : { case_kind: kind, request_id: granted.requestId }));
    const createdBody = await json(created);
    expect({ status: created.status, error: createdBody.error }).toEqual({ status: 201, error: undefined });
    return { granted, caseId: createdBody.data.case_id as string };
  }

  it('申請已接受但案件還沒生效：不能刊登', async () => {
    const { granted } = await activeCase('master_lease');
    const res = await createForProperty(body({ ...valid, ...marked }), ctx(granted.propertyId));
    expect({ status: res.status, code: (await json(res)).code }).toEqual({ status: 409, code: 'lister_not_allowed' });
  });

  it('包租案件生效：能刊登，刊登者標示是業者名稱；案件進入退租中就自動下架', async () => {
    const { granted, caseId } = await activeCase('master_lease');
    await activateCase(kit, kit.orgA, caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const listing = await createListing(granted.propertyId);
    expect((await publishWith(listing)).status).toBe(200);
    const read = async () => (await json(await getForProperty(new NextRequest('http://localhost/x'), ctx(granted.propertyId)))).data;
    expect(await read()).toMatchObject({ status: 'published', lister_label: '測試管理公司' });
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await read()).toMatchObject({ status: 'unlisted', unlisted_reason: 'case_ended' });
  });

  it('委託租賃案件生效：發布前要指定自家可簽章的經紀人', async () => {
    const { granted, caseId } = await activeCase('letting_mandate');
    await activateCase(kit, kit.orgA, caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const listing = await createListing(granted.propertyId);
    expect((await json(await publishWith(listing))).code).toBe('broker_required');
    expect((await json(await publishWith(listing, { broker_employment_id: newUlid() }))).code).toBe('broker_required');
    const employmentId = await kit.asOwner(
      async (db) => (await db.query<{ id: string }>(`SELECT id FROM registry.practitioner_employments WHERE certificate_kind = 'real_estate_broker'`)).rows[0].id,
    );
    expect((await publishWith(listing, { broker_employment_id: employmentId })).status).toBe(200);
  });
});
