import { NextRequest } from 'next/server';
import fs from 'node:fs';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { PHOTO_MAX_BYTES } from '@/lib/file-store';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '@/lib/lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '@/lib/lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '@/lib/lease-notice/premises-fixtures';
import { FILLED_LEASE_PAYMENT_TERMS } from '@/lib/lease-payment-terms/fixtures';
import { FILLED_PREMISES_TERMS } from '@/lib/lease-premises/fixtures';
import { PREMISES_TERM_LABELS as T } from '@/lib/lease-premises/terms';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { asAnotherRequest } from '@/lib/pg/half-write-test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { pageText, readPdfItems, squash } from '@/lib/pdf-text-kit';
import type { SignatureField } from '@/lib/types';
import { POST as copyRoute } from './[id]/copy/route';
import { DELETE as deleteDiagram, GET as getDiagram, POST as postDiagram } from './[id]/layout-diagram/route';
import { GET as pdfRoute } from './[id]/pdf/route';
import { DELETE as deleteContract, GET as getOne, PUT } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { POST as voidRoute } from './[id]/void/route';
import { POST as createRoute } from './route';
import { readyToSend } from './signature-page-test-kit';
import { checkSend, checkThenSend } from './send-check-test-kit';

// #1337：住宅租賃契約的位置格局示意圖。上傳、換圖、移除、讀取、引用與刪除、預覽與送簽的讀檔核對。
// 檔案儲存換成記憶體，可以看有沒有留下孤兒檔、也能弄壞檔案。PGlite，app_rw，RLS、觸發器與 authorize() 都生效。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-layout-diagram-')),
  };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const stored = new Map<string, Uint8Array>();
const hooks: {
  failWrite: boolean;
  afterWrite: ((key: string) => Promise<void>) | null;
  failAttach: boolean;
  failFind: boolean;
} = { failWrite: false, afterWrite: null, failAttach: false, failFind: false };
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      if (hooks.failWrite) throw new Error('儲存失敗');
      stored.set(key, bytes);
      await hooks.afterWrite?.(key);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => stored.get(key) ?? null,
    exists: async (key: string) => stored.has(key),
    delete: async (key: string) => void stored.delete(key),
  }),
}));
// 模擬存資料列的交易丟出例外（提交結果不明）與接著查資料列也失敗
vi.mock('@/lib/lease-premises/layout-diagram', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/lease-premises/layout-diagram')>();
  return {
    ...real,
    attachLayoutDiagram: async (...args: Parameters<typeof real.attachLayoutDiagram>) => {
      if (hooks.failAttach) throw new Error('提交失敗');
      return real.attachLayoutDiagram(...args);
    },
    findLayoutDiagram: async (...args: Parameters<typeof real.findLayoutDiagram>) => {
      if (hooks.failFind) throw new Error('查詢失敗');
      return real.findLayoutDiagram(...args);
    },
  };
});

let kit: RouteDb;
let photo: Uint8Array;
beforeAll(async () => {
  kit = await setupRouteDb();
  photo = new Uint8Array(
    await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#336699' } })
      .withExif({ IFD0: { Make: 'SecretPhone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1' } })
      .jpeg()
      .toBuffer(),
  );
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  stored.clear();
  hooks.failWrite = false;
  hooks.afterWrite = null;
  hooks.failAttach = false;
  hooks.failFind = false;
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method = 'GET', body?: BodyInit) => new NextRequest('http://localhost/api/contracts/x/layout-diagram', { method, body });

const BASE = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
  deposit: 42000,
  // v7 的草稿不預填每月繳款日（#1336）
  payDay: 5,
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  paymentTerms: FILLED_LEASE_PAYMENT_TERMS,
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
};
const READY = { ...BASE, ...FILLED_LEASE_PREMISES_FIELDS };
const PART = { ...FILLED_PREMISES_TERMS, scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20 };
const BOXES: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

async function create(templateVersion: 6 | 7 = 7): Promise<string> {
  // 還沒開放的 v7 用環境變數指定（contracts/unopened-template.ts，#1492）；v6 是新草稿目前綁的版本
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', templateVersion === 7 ? 'lease:7' : '');
  const res = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' }) }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id as string;
}
const put = (id: string, fields: Record<string, unknown>) =>
  PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ fields, signature_fields: BOXES, signing_method: 'online' }) }), ctx(id));
const read = async (id: string) => (await json(await getOne(new NextRequest('http://localhost/api/contracts/x'), ctx(id)))).data;
const form = (bytes: Uint8Array, name = '格局.jpg') => {
  const f = new FormData();
  f.append('diagram', new File([new Uint8Array(bytes)], name, { type: 'image/jpeg' }));
  return f;
};
const upload = (id: string, bytes: Uint8Array = photo) => postDiagram(req('POST', form(bytes)), ctx(id));
const uploaded = async (id: string): Promise<string> => {
  const res = await upload(id);
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data.id as string;
};
const sql = <T extends Record<string, unknown> = Record<string, unknown>>(orgId: string, text: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(text, params)).rows);
const diagramRows = async () => (await sql<{ id: string }>(kit.orgA, 'SELECT id FROM org.contract_layout_diagrams ORDER BY id')).map((r) => r.id);
const diagramKeys = () => [...stored.keys()].filter((key) => key.includes('/layout-diagram/'));
const statusOf = async (id: string) => (await sql<{ status: string }>(kit.orgA, 'SELECT status FROM org.contracts WHERE id = $1', [id]))[0].status;
const reviewDelivered = async (id: string) => (await sql<{ d: string | null }>(kit.orgA, 'SELECT review_delivered_on::text AS d FROM org.contracts WHERE id = $1', [id]))[0].d;
const pdfPages = async (id: string) => {
  const res = await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return (await readPdfItems(new Uint8Array(await res.arrayBuffer()))).map(pageText);
};
const TITLE = squash('租賃住宅位置格局示意圖');

/** 填好的 v7 草稿，選「部分」，還沒上傳圖。 */
async function partDraft(): Promise<string> {
  const id = await create();
  expect((await put(id, { ...READY, premisesTerms: PART })).status).toBe(200);
  return id;
}
/** 填好的 v7 草稿，選「部分」並上傳了圖，交付日也記好，可以送簽。 */
async function sendableDraft(): Promise<{ id: string; diagramId: string }> {
  const id = await partDraft();
  const diagramId = await uploaded(id);
  await readyToSend(id);
  return { id, diagramId };
}

describe('上傳與讀取', () => {
  it('只存重新編碼的 JPEG：長邊 2000 像素以內、沒有拍攝資料與原檔名；契約欄位有編號；讀得回', async () => {
    const id = await partDraft();
    const res = await upload(id);
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data.width).toBe(2000);
    expect(diagramKeys()).toEqual([`org/${kit.orgA}/layout-diagram/${data.id}.jpg`]);
    const bytes = stored.get(diagramKeys()[0])!;
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'jpeg', width: data.width, height: data.height });
    expect((await sharp(bytes).metadata()).exif).toBeUndefined();
    expect(Buffer.from(bytes).toString('latin1')).not.toMatch(/SecretPhone|格局\.jpg/);
    expect((await read(id)).fields.layoutDiagramId).toBe(data.id);
    expect(await diagramRows()).toEqual([data.id]);
    const got = await getDiagram(req(), ctx(id));
    expect([got.status, got.headers.get('content-type'), got.headers.get('cache-control')]).toEqual([200, 'image/jpeg', 'private, no-store']);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
  });

  it('不是圖、壞檔、太大：回 400 或 413 與看得懂的原因，不留檔案也不改契約', async () => {
    const id = await partDraft();
    const before = await read(id);
    const notImage = await upload(id, new TextEncoder().encode('%PDF-1.4'));
    expect([notImage.status, (await json(notImage)).error]).toEqual([400, '圖檔只收 JPEG 與 PNG']);
    const broken = await upload(id, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]));
    expect([broken.status, (await json(broken)).error]).toEqual([400, '圖檔讀不出來，檔案可能壞了']);
    const big = new Uint8Array(PHOTO_MAX_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect((await upload(id, big)).status).toBe(413);
    const noField = await postDiagram(req('POST', new FormData()), ctx(id));
    expect(noField.status).toBe(400);
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
    expect(await read(id)).toEqual(before);
  });

  it('PUT 帶的 layoutDiagramId 一律丟掉，存著的保留', async () => {
    const id = await partDraft();
    expect((await put(id, { layoutDiagramId: '01KDIAGRAM000000000000000A' })).status).toBe(200);
    expect((await read(id)).fields).not.toHaveProperty('layoutDiagramId');
    const diagramId = await uploaded(id);
    for (const sent of ['01KDIAGRAM000000000000000A', null, '']) {
      expect((await put(id, { layoutDiagramId: sent })).status).toBe(200);
      expect((await read(id)).fields.layoutDiagramId).toBe(diagramId);
    }
  });

  it('換圖：新圖掛上，舊圖的資料列與檔案刪掉；契約內容有改，審閱期的交付日清空', async () => {
    const { id, diagramId } = await sendableDraft();
    expect(await reviewDelivered(id)).not.toBeNull();
    const second = await uploaded(id);
    expect(second).not.toBe(diagramId);
    expect(await reviewDelivered(id)).toBeNull();
    expect((await read(id)).fields.layoutDiagramId).toBe(second);
    expect(await diagramRows()).toEqual([second]);
    expect(diagramKeys()).toEqual([`org/${kit.orgA}/layout-diagram/${second}.jpg`]);
  });

  it('移除：契約欄位拿掉編號，資料列與檔案刪掉；沒有圖時回 404', async () => {
    const id = await partDraft();
    expect((await deleteDiagram(req('DELETE'), ctx(id))).status).toBe(404);
    const diagramId = await uploaded(id);
    const res = await deleteDiagram(req('DELETE'), ctx(id));
    expect([res.status, (await json(res)).data]).toEqual([200, { id: diagramId }]);
    expect((await read(id)).fields).not.toHaveProperty('layoutDiagramId');
    expect(await diagramRows()).toEqual([]);
    expect(diagramKeys()).toEqual([]);
    expect((await getDiagram(req(), ctx(id))).status).toBe(404);
  });
});

describe('權限與狀態', () => {
  it('別的組織：讀、換、移除都和不存在的合約同一個回應，也引用不到', async () => {
    const id = await partDraft();
    const diagramId = await uploaded(id);
    const ghost = newUlid();
    const mine = { get: await snap(await getDiagram(req(), ctx(ghost))), post: await snap(await upload(ghost)), del: await snap(await deleteDiagram(req('DELETE'), ctx(ghost))) };
    actAs(kit.orgB);
    expect(await snap(await getDiagram(req(), ctx(id)))).toEqual(mine.get);
    expect(await snap(await upload(id))).toEqual(mine.post);
    expect(await snap(await deleteDiagram(req('DELETE'), ctx(id)))).toEqual(mine.del);
    expect(await sql(kit.orgB, 'SELECT id FROM org.contract_layout_diagrams')).toEqual([]);
    actAs(kit.orgA);
    expect((await read(id)).fields.layoutDiagramId).toBe(diagramId);
    expect(diagramKeys()).toHaveLength(1);
  });

  it('資料庫擋下別的組織的引用：契約的欄位指到別的組織的圖，和指到不存在的圖一樣寫不進去', async () => {
    const id = await partDraft();
    const foreign = newUlid();
    await sql(kit.orgB, `INSERT INTO org.contract_layout_diagrams (id, org_id, object_key, sha256, width, height) VALUES ($1, $2, $3, repeat('a', 64), 10, 10)`, [foreign, kit.orgB, `org/${kit.orgB}/layout-diagram/${foreign}.jpg`]);
    const link = (value: string) => sql(kit.orgA, `UPDATE org.contracts SET fields = fields || jsonb_build_object('layoutDiagramId', $2::text) WHERE id = $1`, [id, value]);
    await expect(link(foreign)).rejects.toThrow(/不存在，或不屬於這個組織/);
    await expect(link(newUlid())).rejects.toThrow(/不存在，或不屬於這個組織/);
    await expect(sql(kit.orgA, `UPDATE org.contracts SET fields = fields || '{"layoutDiagramId": 5}'::jsonb WHERE id = $1`, [id])).rejects.toThrow(/必須是文字/);
    expect((await read(id)).fields).not.toHaveProperty('layoutDiagramId');
  });

  it('建立後不得改寫：資料庫擋下 UPDATE', async () => {
    const id = await partDraft();
    const diagramId = await uploaded(id);
    await expect(sql(kit.orgA, 'UPDATE org.contract_layout_diagrams SET sha256 = repeat($2, 64) WHERE id = $1', [diagramId, 'b'])).rejects.toThrow(/不得修改/);
  });

  it('同組織但沒有權限的人（唯讀成員）：讀得到，換圖與移除被擋下，圖與契約都不變', async () => {
    const id = await partDraft();
    const diagramId = await uploaded(id);
    const before = await read(id);
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 'test' });
    expect((await getDiagram(req(), ctx(id))).status).toBe(200);
    const post = await upload(id);
    const del = await deleteDiagram(req('DELETE'), ctx(id));
    // 沒有寫入權限的回應和不存在的合約相同（ADR-0028），所以是 404
    expect([post.status, del.status]).toEqual([404, 404]);
    actAs(kit.orgA);
    expect(await read(id)).toEqual(before);
    expect(await diagramRows()).toEqual([diagramId]);
    expect(diagramKeys()).toHaveLength(1);
  });

  // 包租 v6、轉租 v5 起收（contracts.lease-family-premises.route.test.ts）
  it.each([['master_lease', 5], ['sublease', 4]] as const)('%s v%i：回 400 layout_diagram_unsupported，不留檔', async (type, version) => {
    const id = await partDraft();
    await sql(kit.orgA, `UPDATE org.contracts SET contract_type = $2, fields = fields || jsonb_build_object('templateVersion', $3::int) WHERE id = $1`, [id, type, version]);
    const res = await upload(id);
    expect([res.status, (await json(res)).code]).toEqual([400, 'layout_diagram_unsupported']);
    expect((await deleteDiagram(req('DELETE'), ctx(id))).status).toBe(400);
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
  });

  it('送簽之後不能換圖也不能移除：回 409，圖與契約欄位都不變', async () => {
    const { id, diagramId } = await sendableDraft();
    await checkThenSend(id);
    const before = await read(id);
    expect(before.status).not.toBe('draft');
    expect((await upload(id)).status).toBe(409);
    expect((await deleteDiagram(req('DELETE'), ctx(id))).status).toBe(409);
    expect(await read(id)).toEqual(before);
    expect(await diagramRows()).toEqual([diagramId]);
    expect(diagramKeys()).toHaveLength(1);
    // 就算繞過 API，資料庫也不讓已送簽的契約改編號
    await expect(sql(kit.orgA, `UPDATE org.contracts SET fields = fields - 'layoutDiagramId' WHERE id = $1`, [id])).rejects.toThrow(/已送簽的合約內容不得改寫/);
  });
});

describe('引用：同一張圖可以被好幾份契約引用', () => {
  async function voidedWithCopy(): Promise<{ id: string; diagramId: string; copyId: string }> {
    const { id, diagramId } = await sendableDraft();
    await checkThenSend(id);
    expect((await voidRoute(new NextRequest('http://localhost/api/contracts/x/void', { method: 'POST', body: JSON.stringify({ reason: '改租金' }) }), ctx(id))).status).toBe(200);
    const copied = await copyRoute(new NextRequest('http://localhost/api/contracts/x/copy', { method: 'POST' }), ctx(id));
    expect(copied.status).toBe(201);
    return { id, diagramId, copyId: (await json(copied)).data.id };
  }

  it('複製為新草稿沿用同一張圖；刪掉新草稿時還有別的契約引用，資料列與檔案都留著', async () => {
    const { diagramId, copyId } = await voidedWithCopy();
    expect((await read(copyId)).fields.layoutDiagramId).toBe(diagramId);
    expect((await deleteContract(req('DELETE'), ctx(copyId))).status).toBe(200);
    expect(await diagramRows()).toEqual([diagramId]);
    expect(diagramKeys()).toHaveLength(1);
  });

  it('新草稿換圖時，原本那張還有別的契約引用，不刪；資料庫也擋下直接刪除', async () => {
    const { diagramId, copyId } = await voidedWithCopy();
    const second = await uploaded(copyId);
    expect((await diagramRows()).sort()).toEqual([diagramId, second].sort());
    expect(diagramKeys()).toHaveLength(2);
    await expect(sql(kit.orgA, 'DELETE FROM org.contract_layout_diagrams WHERE id = $1', [diagramId])).rejects.toThrow(/還有契約引用這張位置格局示意圖/);
    // 新草稿移除圖：它自己的那張沒有別人引用，刪掉；撤回的那份仍引用原本那張
    expect((await deleteDiagram(req('DELETE'), ctx(copyId))).status).toBe(200);
    expect(await diagramRows()).toEqual([diagramId]);
  });

  it('刪草稿：沒有別的契約引用時，圖的資料列與檔案一起刪掉', async () => {
    const id = await partDraft();
    await uploaded(id);
    expect(diagramKeys()).toHaveLength(1);
    expect((await deleteContract(req('DELETE'), ctx(id))).status).toBe(200);
    expect(await diagramRows()).toEqual([]);
    expect(diagramKeys()).toEqual([]);
  });
});

describe('上傳中途失敗不留孤兒檔', () => {
  it('寫檔失敗：沒有資料列、沒有檔案、契約不變', async () => {
    const id = await partDraft();
    const before = await read(id);
    hooks.failWrite = true;
    await expect(upload(id)).rejects.toThrow('儲存失敗');
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
    expect(await read(id)).toEqual(before);
  });

  it('存資料列的交易丟出例外，查到那一列確實不在：刪掉新檔，例外照樣往外丟', async () => {
    const id = await partDraft();
    hooks.failAttach = true;
    await expect(upload(id)).rejects.toThrow('提交失敗');
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
  });

  it('存資料列的交易丟出例外，但那一列其實已經提交了（提交結果不明）：保留新檔，契約正在引用的圖不被刪', async () => {
    const id = await partDraft();
    // 模擬「提交成功但回應遺失」：寫檔之後，另一個交易先把同一個編號的資料列存進去，route 自己的交易就撞主鍵而丟例外
    hooks.afterWrite = async (key) => {
      hooks.afterWrite = null;
      const diagramId = key.replace(/^.*\//, '').replace(/\.jpg$/, '');
      await sql(kit.orgA, `INSERT INTO org.contract_layout_diagrams (id, org_id, object_key, sha256, width, height) VALUES ($1, $2, $3, repeat('a', 64), 10, 10)`, [diagramId, kit.orgA, key]);
    };
    await expect(upload(id)).rejects.toThrow();
    expect(diagramKeys()).toHaveLength(1);
    expect(await diagramRows()).toHaveLength(1);
  });

  it('存資料列的交易丟出例外，連查那一列也失敗（查不到結果）：留著檔案，不刪', async () => {
    const id = await partDraft();
    hooks.failAttach = true;
    hooks.failFind = true;
    await expect(upload(id)).rejects.toThrow('提交失敗');
    expect(diagramKeys()).toHaveLength(1);
    expect(await diagramRows()).toEqual([]);
  });

  it('處理影像與寫檔的這段時間，契約被刪或已送簽：交易內的檢查擋下，剛寫的檔刪掉', async () => {
    const id = await partDraft();
    hooks.afterWrite = async () => {
      hooks.afterWrite = null;
      // 別人在這段時間刪掉契約：不算在這次上傳的請求頭上（#1720 的自動檢查）
      await asAnotherRequest(() => sql(kit.orgA, 'DELETE FROM org.contracts WHERE id = $1', [id]));
    };
    expect((await upload(id)).status).toBe(404);
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
  });

  it('同上，改成已離開草稿：回 409，不留檔', async () => {
    const id = await partDraft();
    hooks.afterWrite = async () => {
      hooks.afterWrite = null;
      await asAnotherRequest(() => sql(kit.orgA, `UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [id]));
    };
    expect((await upload(id)).status).toBe(409);
    expect(diagramKeys()).toEqual([]);
    expect(await diagramRows()).toEqual([]);
  });
});

describe('印製', () => {
  it('選「部分」而且有圖：整份 PDF 的最後加一頁，標題、門牌與租賃範圍；前面每一頁和沒有圖時相同', async () => {
    const id = await partDraft();
    const without = await pdfPages(id);
    await uploaded(id);
    const withPage = await pdfPages(id);
    expect(withPage).toHaveLength(without.length + 1);
    expect(withPage.slice(0, -1)).toEqual(without);
    const last = withPage[withPage.length - 1];
    expect(last.startsWith(TITLE)).toBe(true);
    expect(last).toContain(squash('租賃範圍：第3層房間2間，面積20平方公尺'));
    expect(last).toContain(squash('門牌：'));
  });

  it('選「全部」不印，圖留著；改回「部分」又印', async () => {
    const id = await partDraft();
    const diagramId = await uploaded(id);
    const printed = await pdfPages(id);
    expect((await put(id, { premisesTerms: { ...PART, scope: 'whole' } })).status).toBe(200);
    const whole = await pdfPages(id);
    // 條文裡引用圖的名稱，所以看有沒有一頁以標題開頭
    expect(whole.some((page) => page.startsWith(TITLE))).toBe(false);
    expect(whole).toHaveLength(printed.length - 1);
    expect((await read(id)).fields.layoutDiagramId).toBe(diagramId);
    expect(await diagramRows()).toEqual([diagramId]);
    expect((await put(id, { premisesTerms: PART })).status).toBe(200);
    expect(await pdfPages(id)).toEqual(printed);
  });

  it('v6 的契約不印這一頁，條文與頁數都不變', async () => {
    const id = await create(6);
    const v6 = { ...BASE, leaseTerms: undefined, paymentTerms: undefined, conditionAnnex: undefined, tenantRepairAnnex: undefined };
    expect((await put(id, { ...v6, premisesTerms: PART })).status).toBe(200);
    const without = await pdfPages(id);
    await uploaded(id);
    expect(await pdfPages(id)).toEqual(without);
    expect((await pdfPages(id)).some((page) => page.startsWith(TITLE))).toBe(false);
  });

  it('算頁數不用讀圖：檔案不見了，存新的簽名框（要量頁數）與送簽前檢查照常，不會因為讀不到圖而失敗', async () => {
    const { id } = await sendableDraft();
    stored.clear();
    const moreBoxes = [...BOXES, { id: 'f3', signer: 'party_a', page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.1 }];
    const res = await PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify({ signature_fields: moreBoxes }) }), ctx(id));
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await read(id)).signature_fields).toHaveLength(3);
    const check = await checkSend(id);
    expect(check.reasons.map((r) => r.field)).not.toContain(T.layoutDiagram);
  });

  it.each([
    ['檔案不見了', () => stored.clear()],
    ['檔案內容和紀錄的 sha256 不符', () => void [...stored.keys()].forEach((key) => stored.set(key, new Uint8Array([1, 2, 3])))],
  ])('%s：預覽、送簽都停止，不印出空白框，也不送簽', async (_name, damage) => {
    const { id } = await sendableDraft();
    damage();
    const preview = await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id));
    expect([preview.status, (await json(preview)).code]).toEqual([409, 'layout_diagram_unreadable']);
    const got = await getDiagram(req(), ctx(id));
    expect([got.status, (await json(got)).code]).toEqual([409, 'layout_diagram_unreadable']);
    const sent = await send(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST' }), ctx(id));
    expect([sent.status, (await json(sent)).code]).toEqual([409, 'layout_diagram_unreadable']);
    expect(await statusOf(id)).toBe('draft');
  });

  it('選「全部」時圖壞了也不影響預覽與送簽：不印就不讀', async () => {
    const id = await partDraft();
    await uploaded(id);
    expect((await put(id, { premisesTerms: { ...PART, scope: 'whole' } })).status).toBe(200);
    await readyToSend(id);
    stored.clear();
    expect((await pdfRoute(new NextRequest('http://localhost/api/contracts/x/pdf'), ctx(id))).status).toBe(200);
    expect((await checkThenSend(id)).res.status).toBe(200);
  });
});

describe('送簽前', () => {
  it('選「部分」沒有圖：列為缺漏，送簽被擋下；上傳之後缺漏消失，送簽成功', async () => {
    const id = await partDraft();
    const blocked = await checkThenSend(id);
    expect(blocked.check.reasons.map((r) => r.field)).toContain(T.layoutDiagram);
    expect(blocked.res.status).toBe(400);
    await uploaded(id);
    await readyToSend(id);
    const { res, check } = await checkThenSend(id);
    expect(check.reasons.map((r) => r.field)).not.toContain(T.layoutDiagram);
    expect(res.status).toBe(200);
  });
});
