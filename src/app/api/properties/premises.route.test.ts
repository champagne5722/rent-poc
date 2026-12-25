import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { createPropertyAt, lapseOwnership, verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, nextAnchorKey } from '@/lib/pg/route-test-kit';
import { setupPracticeKit, type PracticeKit } from '@/lib/practice-entities/test-kit';
import { PREMISES_MARK_LIMITS } from '@/lib/premises-mark';
import { GET as getPremises, PUT as putPremises } from './[id]/premises/route';
import { POST as postProperty } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let kit: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => kit.store,
}));

// #1480：物件的登記標示，GET 與 PUT /api/properties/[id]/premises（規格 #1478 第 2、3、8 點）。
// 主要 seam：route handler 直接呼叫，配 PGlite 與切換組織。資料庫函式在真實 PostgreSQL 的案例在 src/lib/pg/premises-mark.pg.test.ts。
// 業者因為申請而持有的情形在 src/app/api/mandate-requests/premises-visibility.route.test.ts。

beforeAll(async () => {
  kit = await setupPracticeKit();
}, 60_000);
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const NO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

const read = (id: string) => getPremises(new NextRequest('http://localhost/x'), ctx(id));
const write = (id: string, mark: unknown) => putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ mark }) }), ctx(id));
const readAs = async (orgId: string, id: string) => {
  actAs(orgId);
  return (await json(await read(id))).data;
};
const writeAs = (orgId: string, id: string, mark: unknown) => {
  actAs(orgId);
  return write(id, mark);
};
const snap = async (res: Response) => ({ status: res.status, text: await res.text() });

const PARTIAL = { landSection: '龍泉段', landLotNos: '123、124' };
const COMPLETE = {
  landSection: '龍泉段',
  landSubSection: '一小段',
  landLotNos: '123',
  exclusiveArea: 98.76,
  mainFloors: [{ floor: '三層', area: 98.76 }],
  mainUse: '住家用',
  hasParking: true,
  carSpaces: 1,
  motorcycleSpaces: 0,
  carParking: { level: 'below', floor: '地下一層', kind: 'flat', spaceNo: '12' },
};

/** 走 API 送出登錄申請，不帶登記標示。回傳物件 ID。 */
async function register(key = nextAnchorKey()): Promise<string> {
  const res = await postProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區和平東路二段 100 號 3 樓', anchor: { key } }),
    }),
  );
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

async function archive(orgId: string, propertyId: string): Promise<void> {
  // 和 listing-photos.route.test.ts 相同：以組織自己的脈絡標上封存時間
  await withTx({ kind: 'org', orgId }, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [propertyId]));
}

describe('登錄申請階段', () => {
  it('不帶登記標示也能送出登錄申請；讀到空的登記標示，列出還差的項目，能改', async () => {
    const id = await register();
    const res = await read(id);
    expect(res.status).toBe(200);
    const { data } = await json(res);
    expect(data).toEqual({
      mark: null,
      missing: [
        { key: 'landSection', label: '基地坐落：段' },
        { key: 'landLotNos', label: '地號' },
        { key: 'exclusiveArea', label: '專有部分面積共計' },
        { key: 'mainFloors', label: '主建物各層面積' },
        { key: 'mainUse', label: '主建物用途' },
        { key: 'hasParking', label: '車位' },
      ],
      can_edit: true,
      updated_at: null,
    });
  });

  it('只填一部分也能存；寫入回傳和讀取相同的內容', async () => {
    const id = await register();
    const res = await write(id, PARTIAL);
    expect(res.status).toBe(200);
    const written = (await json(res)).data;
    expect(written.mark).toEqual(PARTIAL);
    expect(written.missing.map((i: { key: string }) => i.key)).toEqual(['exclusiveArea', 'mainFloors', 'mainUse', 'hasParking']);
    expect(written.can_edit).toBe(true);
    expect(typeof written.updated_at).toBe('string');
    expect((await json(await read(id))).data).toEqual(written);
  });

  it('寫入是整份取代：第二次沒送的鍵就沒有了', async () => {
    const id = await register();
    expect((await write(id, COMPLETE)).status).toBe(200);
    expect((await json(await read(id))).data.missing).toEqual([]);
    expect((await write(id, { mainUse: '辦公室' })).status).toBe(200);
    expect((await json(await read(id))).data.mark).toEqual({ mainUse: '辦公室' });
  });

  it('不認得的鍵被丟掉', async () => {
    const id = await register();
    expect((await write(id, { landSection: '龍泉段', rightsScope: '全部', mainFloors: [{ floor: '一層', area: 20, note: 'x' }] })).status).toBe(200);
    expect((await json(await read(id))).data.mark).toEqual({ landSection: '龍泉段', mainFloors: [{ floor: '一層', area: 20 }] });
  });

  it.each([
    ['面積是 0', { exclusiveArea: 0 }, 'exclusiveArea'],
    ['面積是負數', { mainFloors: [{ floor: '一層', area: -1 }] }, 'mainFloors'],
    ['個數不是整數', { carSpaces: 1.5 }, 'carSpaces'],
    ['個數是負數', { motorcycleSpaces: -1 }, 'motorcycleSpaces'],
    ['文字超過上限', { mainUse: '用'.repeat(PREMISES_MARK_LIMITS.textMax + 1) }, 'mainUse'],
    ['清單超過上限', { accessoryBuildings: Array.from({ length: PREMISES_MARK_LIMITS.listMax + 1 }, () => ({ use: '陽台', area: 1 })) }, 'accessoryBuildings'],
    ['不是物件', ['龍泉段'], 'mark'],
  ])('形狀或範圍錯誤回 400，什麼都不寫：%s', async (_name, mark, field) => {
    const id = await register();
    expect((await write(id, PARTIAL)).status).toBe(200);
    const res = await write(id, mark);
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ field });
    expect((await json(await read(id))).data.mark).toEqual(PARTIAL);
  });

  it('本文不是 JSON 或沒有 mark：400', async () => {
    const id = await register();
    expect((await putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: '{' }), ctx(id))).status).toBe(400);
    expect((await putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ landSection: '龍泉段' }) }), ctx(id))).status).toBe(400);
  });

  it('兩份申請主張同一個建號時，各自只讀到自己填的那一份', async () => {
    const key = nextAnchorKey();
    actAs(kit.kit.orgA);
    const a = await register(key);
    actAs(kit.kit.orgB);
    const b = await register(key);
    expect((await writeAs(kit.kit.orgA, a, { landSection: '甲填的段' })).status).toBe(200);
    expect((await readAs(kit.kit.orgB, b)).mark).toBeNull();
    expect((await writeAs(kit.kit.orgB, b, { landSection: '乙填的段' })).status).toBe(200);
    expect((await readAs(kit.kit.orgA, a)).mark).toEqual({ landSection: '甲填的段' });
    expect((await readAs(kit.kit.orgB, b)).mark).toEqual({ landSection: '乙填的段' });
  });
});

describe('物件成立之後', () => {
  it('申請通過、自己成為物件後，申請階段填的那一份就是物件的登記標示，仍能改', async () => {
    const id = await register();
    expect((await write(id, PARTIAL)).status).toBe(200);
    await verifyProperty(kit.kit, id);
    const data = await readAs(kit.kit.orgA, id);
    expect(data.mark).toEqual(PARTIAL);
    expect(data.can_edit).toBe(true);
    expect((await writeAs(kit.kit.orgA, id, COMPLETE)).status).toBe(200);
    expect((await readAs(kit.kit.orgA, id)).mark).toEqual(COMPLETE);
  });

  it('併入既有的物件：讀既有物件的那一份；之後的寫入寫在既有的物件上，共有人讀到同一份', async () => {
    const key = nextAnchorKey();
    const wang = await createPropertyAt(kit.kit, 'verified', { orgId: kit.kit.orgA, anchorKey: key, roster: twoHalves(1) });
    expect((await writeAs(kit.kit.orgA, wang, { landSection: '王先生填的段' })).status).toBe(200);
    const brother = await createPropertyAt(kit.kit, 'unsubmitted', { orgId: kit.kit.orgB, anchorKey: key });
    expect((await writeAs(kit.kit.orgB, brother, { landSection: '弟弟申請時填的段' })).status).toBe(200);
    await verifyProperty(kit.kit, brother, { orgId: kit.kit.orgB, roster: twoHalves(2) });

    expect((await readAs(kit.kit.orgB, brother)).mark).toEqual({ landSection: '王先生填的段' });
    expect((await writeAs(kit.kit.orgB, brother, { landSection: '弟弟改的段' })).status).toBe(200);
    expect((await readAs(kit.kit.orgA, wang)).mark).toEqual({ landSection: '弟弟改的段' });
    expect((await readAs(kit.kit.orgB, brother)).mark).toEqual({ landSection: '弟弟改的段' });
  });

  it('併入既有的物件，既有物件沒有登記標示：讀自己申請時填的那一份；之後寫在既有的物件上', async () => {
    const key = nextAnchorKey();
    const wang = await createPropertyAt(kit.kit, 'verified', { orgId: kit.kit.orgA, anchorKey: key, roster: twoHalves(1) });
    const brother = await createPropertyAt(kit.kit, 'unsubmitted', { orgId: kit.kit.orgB, anchorKey: key });
    expect((await writeAs(kit.kit.orgB, brother, { landSection: '弟弟申請時填的段' })).status).toBe(200);
    await verifyProperty(kit.kit, brother, { orgId: kit.kit.orgB, roster: twoHalves(2) });

    expect((await readAs(kit.kit.orgB, brother)).mark).toEqual({ landSection: '弟弟申請時填的段' });
    expect((await readAs(kit.kit.orgA, wang)).mark).toBeNull();
    expect((await writeAs(kit.kit.orgB, brother, { landSection: '弟弟改的段' })).status).toBe(200);
    expect((await readAs(kit.kit.orgA, wang)).mark).toEqual({ landSection: '弟弟改的段' });
    expect((await readAs(kit.kit.orgB, brother)).mark).toEqual({ landSection: '弟弟改的段' });
  });

  it('所有權沒有核對（已失效）：讀得到，不能改，寫入回 409', async () => {
    const id = await createPropertyAt(kit.kit, 'verified', { orgId: kit.kit.orgA });
    expect((await writeAs(kit.kit.orgA, id, PARTIAL)).status).toBe(200);
    await lapseOwnership(kit.kit, id, { orgId: kit.kit.orgA });
    const data = await readAs(kit.kit.orgA, id);
    expect(data.mark).toEqual(PARTIAL);
    expect(data.can_edit).toBe(false);
    const res = await writeAs(kit.kit.orgA, id, COMPLETE);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('premises_mark_owner_only');
    expect((await readAs(kit.kit.orgA, id)).mark).toEqual(PARTIAL);
  });

  it('呼叫者自己的那一筆已封存：讀得到，不能改，寫入回 409；共有人不受影響', async () => {
    const key = nextAnchorKey();
    const wang = await createPropertyAt(kit.kit, 'verified', { orgId: kit.kit.orgA, anchorKey: key, roster: twoHalves(1) });
    const brother = await createPropertyAt(kit.kit, 'verified', { orgId: kit.kit.orgB, anchorKey: key, roster: twoHalves(2) });
    expect((await writeAs(kit.kit.orgA, wang, PARTIAL)).status).toBe(200);
    await archive(kit.kit.orgA, wang);
    const data = await readAs(kit.kit.orgA, wang);
    expect(data.mark).toEqual(PARTIAL);
    expect(data.can_edit).toBe(false);
    const archivedRes = await writeAs(kit.kit.orgA, wang, COMPLETE);
    expect(archivedRes.status).toBe(409);
    expect((await json(archivedRes)).code).toBe('archived');
    expect((await readAs(kit.kit.orgB, brother)).can_edit).toBe(true);
    expect((await writeAs(kit.kit.orgB, brother, COMPLETE)).status).toBe(200);
  });
});

describe('不洩漏', () => {
  it('沒有持有的組織、格式錯誤的 ID、不存在的 ID：讀與寫的回應逐位元相同', async () => {
    const id = await register();
    expect((await write(id, PARTIAL)).status).toBe(200);
    actAs(kit.kit.orgB);
    const reads = [await snap(await read(id)), await snap(await read('not-a-ulid')), await snap(await read(NO_ID))];
    expect(reads[0].status).toBe(404);
    expect(reads[1]).toEqual(reads[0]);
    expect(reads[2]).toEqual(reads[0]);
    const writes = [await snap(await write(id, COMPLETE)), await snap(await write('not-a-ulid', COMPLETE)), await snap(await write(NO_ID, COMPLETE))];
    expect(writes[0]).toEqual(reads[0]);
    expect(writes[1]).toEqual(reads[0]);
    expect(writes[2]).toEqual(reads[0]);
    // 本文錯誤時也先回不存在，不洩漏別人的物件存在
    expect(await snap(await write(id, { exclusiveArea: 0 }))).toEqual(reads[0]);
    expect((await readAs(kit.kit.orgA, id)).mark).toEqual(PARTIAL);
  });

  it('回應沒有組織、使用者或錨點的 ID', async () => {
    const id = await register();
    const text = await (await write(id, PARTIAL)).text();
    expect(text).not.toContain(kit.kit.orgA);
    expect(text.match(/[0-9A-HJKMNP-TV-Z]{26}/g)).toBeNull();
  });
});
