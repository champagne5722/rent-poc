import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStore } from '../../file-store';
import { parseObjectKey } from '../../file-store';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { renderListingPhoto } from '../../listings/photo-image';
import { addListingPhoto, removeListingPhoto, setListingCover, storeListingPhoto } from '../../listings/photos';
import { withTx } from '../../pg/database';
import type { OrgTx } from '../../pg/with-tx';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { ListingCode } from '../mock-data/codes';
import { orgContextOf, type SeedCtx } from '../mock-data/seed/ctx';
import { OLD_DEMO_DESCRIPTION, PHOTO_DEMO_DESCRIPTION, realPhotoBytes, realPhotoFiles } from '../mock-data/seed/listing-photos';
import { floorPlanPng } from '../mock-data/seed/photo-art';
import { createSeedCtx, runMockSeed, runMockSeedWith } from '../mock-data/seed/run';
import { backfillListingPhotos, demoListingStatus, meanDiff, thumbOf } from './listings';

// 補示範資料：把示範刊登的平面示意圖換成實景照片（#1327）。
// 資料庫是 PGlite（app_rw，RLS 生效）。種子做出公開的 LS-01 到 LS-05 與下架的 LS-06 到 LS-08。
// 每個情境先把刊登改回「舊種子的樣子」（平面示意圖加舊說明），再跑補資料。

// 這個檔的情境要編碼多張實景照片，CI 的機器上單一測試用過 14.7 到 18.8 秒（執行 51336167300、51339844481），超過全域的 15 秒。
// 斷言沒有失敗，是編碼慢，所以只替這個檔放寬，不改全域設定（#1340）。
vi.setConfig({ testTimeout: 60_000 });

const NOW = new Date();
const SKIP_MODIFIED = '示範刊登的照片：使用者已改動';
const SKIP_INTERRUPTED = '示範刊登的照片：處理中斷，下次執行接著做';

let kit: RouteDb;
let storeRoot: string;
let store: FileStore;
let ctx: SeedCtx;
let failWritesAfter: number | null = null;
let writes = 0;

/** 包一層：能在第 N 次寫檔時丟例外，模擬中途失敗。 */
function flakyStore(inner: FileStore): FileStore {
  return {
    ...inner,
    write: async (key, bytes, meta) => {
      writes += 1;
      if (failWritesAfter !== null && writes > failWritesAfter) throw new Error('模擬寫檔失敗');
      return inner.write(key, bytes, meta);
    },
    read: (key) => inner.read(key),
    exists: (key) => inner.exists(key),
    delete: (key) => inner.delete(key),
  };
}

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-backfill-listings-'));
  store = createLocalFileStore(storeRoot);
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await kit.asSeed(() => runMockSeed({ now: NOW, store: flakyStore(store) }, { skipAcceptance: true }));
    ctx = createSeedCtx({ now: NOW, store: flakyStore(store) });
    await kit.asSeed(() => runMockSeedWith(ctx, { upTo: 'organizations' }));
  } finally {
    spy.mockRestore();
  }
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const recOf = (code: ListingCode) => ctx.data.listings.find((l) => l.code === code)!;
const orgOfCode = (code: ListingCode) => orgContextOf(ctx, recOf(code).lister);
const inListerOrg = <T>(code: ListingCode, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx(orgContextOf(ctx, recOf(code).lister), fn);

async function listingId(code: ListingCode): Promise<string> {
  return inListerOrg(code, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.listings WHERE title = $1', [recOf(code).title])).rows[0].id);
}
async function photoRows(code: ListingCode) {
  const id = await listingId(code);
  return inListerOrg(code, async (tx) => (await tx.query<{ id: string; position: number; card_key: string; card_sha256: string }>('SELECT id, position, card_key, card_sha256 FROM org.listing_photos WHERE listing_id = $1 ORDER BY position, id', [id])).rows);
}
async function descriptionOf(code: ListingCode): Promise<string> {
  return inListerOrg(code, async (tx) => (await tx.query<{ description: string }>('SELECT description FROM org.listings WHERE title = $1', [recOf(code).title])).rows[0].description);
}
async function publishedDescription(code: ListingCode): Promise<string> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ description: string }>('SELECT description FROM control.published_listings WHERE title = $1', [recOf(code).title])).rows[0].description);
}

type Encoded = Awaited<ReturnType<typeof renderListingPhoto>>;
async function addPhoto(code: ListingCode, bytes: Uint8Array, recode?: (e: Extract<Encoded, { ok: true }>) => Promise<{ card: Uint8Array; full: Uint8Array }>): Promise<string> {
  const rendered = await renderListingPhoto(bytes);
  if (!rendered.ok) throw new Error('測試的圖讀不出來');
  const image = recode ? await recode(rendered) : rendered;
  const id = await listingId(code);
  const org = orgOfCode(code);
  const stored = await storeListingPhoto(store, org.orgId, id, { card: image.card, full: image.full });
  const added = await inListerOrg(code, (tx) => addListingPhoto(tx, id, stored));
  if (!added.ok) throw new Error(added.reason);
  return added.id;
}

/** 把刊登改回舊種子的樣子：只有平面示意圖，說明是舊說明。 */
async function makeOld(code: ListingCode, recode?: Parameters<typeof addPhoto>[2]): Promise<void> {
  const id = await listingId(code);
  for (const row of await photoRows(code)) await inListerOrg(code, (tx) => removeListingPhoto(tx, id, row.id));
  for (let i = 0; i < recOf(code).photoCount; i += 1) await addPhoto(code, await floorPlanPng(code, i), recode);
  await inListerOrg(code, (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, OLD_DEMO_DESCRIPTION]));
}

/** 這筆刊登每張照片的種類：第幾張實景照、第幾張平面示意圖，或不認得。 */
async function kindsOf(code: ListingCode): Promise<string[]> {
  const out: string[] = [];
  const realCount = recOf(code).photoCount;
  const reals = await Promise.all(Array.from({ length: realPhotoFiles(code).length }, async (_, i) => thumbOf(realPhotoBytes(code, i)!)));
  const arts = await Promise.all(
    Array.from({ length: realCount }, async (_, i) => {
      const rendered = await renderListingPhoto(await floorPlanPng(code, i));
      if (!rendered.ok) throw new Error('x');
      return thumbOf(rendered.card);
    }),
  );
  for (const row of await photoRows(code)) {
    const bytes = await store.read(parseObjectKey(row.card_key));
    const t = await thumbOf(bytes!);
    const real = reals.findIndex((r) => meanDiff(r, t) < 8);
    const art = arts.findIndex((a) => meanDiff(a, t) < 3);
    out.push(real >= 0 ? `real${real}` : art >= 0 ? `art${art}` : 'other');
  }
  return out;
}
/** 回到新種子的樣子：實景照片、新說明。 */
async function makeNew(code: ListingCode): Promise<void> {
  const id = await listingId(code);
  for (const row of await photoRows(code)) await inListerOrg(code, (tx) => removeListingPhoto(tx, id, row.id));
  for (let i = 0; i < recOf(code).photoCount; i += 1) await addPhoto(code, realPhotoBytes(code, i)!);
  await inListerOrg(code, (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, PHOTO_DEMO_DESCRIPTION]));
}

const reals = (n: number) => Array.from({ length: n }, (_, i) => `real${i}`);
const arts = (n: number) => Array.from({ length: n }, (_, i) => `art${i}`);

const run = () => backfillListingPhotos(ctx);

beforeEach(async () => {
  failWritesAfter = null;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await makeNew('LS-01');
  await makeNew('LS-03');
});

describe('種子：新建的示範站', () => {
  it('公開的 LS-01 到 LS-05 放實景照片與新說明，張數照規格；下架的 LS-06 到 LS-08 維持平面示意圖與舊說明', async () => {
    // 這一個測試不能先改刊登：beforeEach 只動 LS-01 與 LS-03，而且改回的就是新種子的樣子
    for (const [code, count] of [['LS-01', 4], ['LS-02', 3], ['LS-03', 5], ['LS-04', 4], ['LS-05', 4]] as const) {
      expect(await kindsOf(code), code).toEqual(reals(count));
      expect(await descriptionOf(code), code).toBe(PHOTO_DEMO_DESCRIPTION);
    }
    for (const code of ['LS-06', 'LS-07', 'LS-08'] as const) {
      expect(await kindsOf(code), code).toEqual(arts(3));
      expect(await descriptionOf(code), code).toBe(OLD_DEMO_DESCRIPTION);
    }
  });

  it('同一筆的照片是同一組拍攝，不同筆不重複：每張實景照片的內容各不相同', async () => {
    const sums = new Set<string>();
    for (const code of ['LS-01', 'LS-02', 'LS-03', 'LS-04', 'LS-05'] as const) for (let i = 0; i < recOf(code).photoCount; i += 1) sums.add(Buffer.from(realPhotoBytes(code, i)!).toString('base64').slice(-200) + (await thumbOf(realPhotoBytes(code, i)!)).join(','));
    expect(sums.size).toBe(20);
  });
});

describe('補示範資料：示範刊登的照片換成實景照片', () => {
  it('舊種子的樣子：照片是平面示意圖，說明是舊說明；補完之後照片是實景照片、說明是新說明，前台的快照同步', async () => {
    await makeOld('LS-01');
    await makeOld('LS-03');
    expect(await kindsOf('LS-01')).toEqual(arts(4));
    expect(await publishedDescription('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
    const result = await run();
    expect(result).toMatchObject({ swapped: 2, described: 2, failed: 0, skipped: {} });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
    expect(await kindsOf('LS-03')).toEqual(reals(5));
    expect(await descriptionOf('LS-01')).toBe(PHOTO_DEMO_DESCRIPTION);
    expect(await publishedDescription('LS-03')).toBe(PHOTO_DEMO_DESCRIPTION);
    // 封面是第一張實景照
    const front = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM control.published_listing_photos p JOIN control.published_listings l ON l.listing_id = p.listing_id WHERE l.title = $1', [recOf('LS-01').title])).rows[0].n);
    expect(front).toBe(4);
  });

  it('第二次執行：沒有要補的項目，不寫任何資料', async () => {
    await makeOld('LS-01');
    await makeOld('LS-03');
    await run();
    const before = { a: await photoRows('LS-01'), b: await photoRows('LS-03') };
    const result = await run();
    expect(result).toMatchObject({ swapped: 0, described: 0, failed: 0, skipped: {} });
    expect({ a: await photoRows('LS-01'), b: await photoRows('LS-03') }).toEqual(before);
  });

  it('舊的示意圖是用別的編碼設定存的（雜湊值不同、像素相同）：照樣認得是種子的圖，換掉', async () => {
    await makeOld('LS-01', async (e) => ({ card: new Uint8Array(await sharp(e.card).webp({ quality: 55 }).toBuffer()), full: new Uint8Array(await sharp(e.full).webp({ quality: 55 }).toBuffer()) }));
    const sample = (await photoRows('LS-01'))[0];
    const regenerated = await renderListingPhoto(await floorPlanPng('LS-01', 0));
    if (!regenerated.ok) throw new Error('x');
    const { createHash } = await import('node:crypto');
    expect(sample.card_sha256).not.toBe(createHash('sha256').update(regenerated.card).digest('hex'));
    expect(await run()).toMatchObject({ swapped: 1, described: 1, skipped: {} });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
  });

  it('使用者自己上傳過的圖：整筆不動，計入「使用者已改動」', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    const mine = (await photoRows('LS-01'))[1];
    await inListerOrg('LS-01', (tx) => removeListingPhoto(tx, id, mine.id));
    await addPhoto('LS-01', new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: '#a03030' } }).jpeg().toBuffer()));
    const before = await photoRows('LS-01');
    const result = await run();
    expect(result).toMatchObject({ swapped: 0, described: 0, failed: 0, skipped: { [SKIP_MODIFIED]: 1 } });
    expect(await photoRows('LS-01')).toEqual(before);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
  });

  it('使用者換過封面：整筆不動', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    const rows = await photoRows('LS-01');
    await inListerOrg('LS-01', (tx) => setListingCover(tx, id, rows[2].id));
    const before = await photoRows('LS-01');
    expect(await run()).toMatchObject({ swapped: 0, skipped: { [SKIP_MODIFIED]: 1 } });
    expect(await photoRows('LS-01')).toEqual(before);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
  });

  it('使用者移除過一張（包含最後一張）：整筆不動', async () => {
    for (const which of [0, 3]) {
      await makeOld('LS-01');
      const id = await listingId('LS-01');
      const rows = await photoRows('LS-01');
      await inListerOrg('LS-01', (tx) => removeListingPhoto(tx, id, rows[which].id));
      const before = await photoRows('LS-01');
      expect(await run(), `移除第 ${which + 1} 張`).toMatchObject({ swapped: 0, skipped: { [SKIP_MODIFIED]: 1 } });
      expect(await photoRows('LS-01')).toEqual(before);
    }
  });

  it('使用者多加了一張自己的圖：整筆不動', async () => {
    await makeOld('LS-03');
    await addPhoto('LS-03', new Uint8Array(await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3050a0' } }).png().toBuffer()));
    expect(await run()).toMatchObject({ swapped: 0, skipped: { [SKIP_MODIFIED]: 1 } });
    expect((await photoRows('LS-03')).length).toBe(6);
  });

  it('使用者改過說明：照片照換，說明保留', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, '自己寫的說明']));
    expect(await run()).toMatchObject({ swapped: 1, described: 0 });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
    expect(await descriptionOf('LS-01')).toBe('自己寫的說明');
  });

  it('寫檔中途失敗：舊的示意圖還在、前台不會沒有照片、說明不變；重跑接著做完', async () => {
    await makeOld('LS-01');
    writes = 0;
    failWritesAfter = 5; // 每張照片寫 2 個檔：寫完 2 張，第 3 張失敗
    const failed = await run();
    failWritesAfter = null;
    expect(failed).toMatchObject({ swapped: 0, described: 0, failed: 1, skipped: { [SKIP_INTERRUPTED]: 1 } });
    expect(await kindsOf('LS-01')).toEqual([...arts(4), 'real0', 'real1']);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
    expect(await run()).toMatchObject({ swapped: 1, described: 1, failed: 0, skipped: {} });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
    expect(await descriptionOf('LS-01')).toBe(PHOTO_DEMO_DESCRIPTION);
    expect(await run()).toMatchObject({ swapped: 0, described: 0, skipped: {} });
  });

  it('新照片都放好、舊示意圖還沒移除時中斷：重跑只移除舊的，不重複放新的', async () => {
    await makeOld('LS-01');
    for (let i = 0; i < 4; i += 1) await addPhoto('LS-01', realPhotoBytes('LS-01', i)!);
    // 讓舊的示意圖排在新的前面（建立的順序是舊的先放）。這是中斷時的實際狀態
    expect(await kindsOf('LS-01')).toEqual([...arts(4), ...reals(4)]);
    expect(await run()).toMatchObject({ swapped: 1, described: 1, failed: 0 });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
  });

  it('舊的示意圖移除到一半中斷：重跑把剩下的移除', async () => {
    await makeOld('LS-01');
    for (let i = 0; i < 4; i += 1) await addPhoto('LS-01', realPhotoBytes('LS-01', i)!);
    const id = await listingId('LS-01');
    const rows = await photoRows('LS-01');
    for (const row of rows.slice(0, 2)) await inListerOrg('LS-01', (tx) => removeListingPhoto(tx, id, row.id));
    expect(await kindsOf('LS-01')).toEqual(['art2', 'art3', ...reals(4)]);
    expect(await run()).toMatchObject({ swapped: 1, described: 1 });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
  });

  it('舊檔刪不掉（補資料的身分不能刪檔）：照樣補完，不算失敗', async () => {
    await makeOld('LS-03');
    const noDelete: FileStore = { ...store, write: (k, b, m) => store.write(k, b, m), read: (k) => store.read(k), exists: (k) => store.exists(k), delete: async () => { throw new Error('403 沒有刪除權限'); } };
    const spyCtx = createSeedCtx({ now: NOW, store: noDelete });
    await kit.asSeed(() => runMockSeedWith(spyCtx, { upTo: 'organizations' }));
    const result = await backfillListingPhotos(spyCtx);
    expect(result).toMatchObject({ swapped: 1, described: 1, failed: 0, skipped: {} });
    expect(await kindsOf('LS-03')).toEqual(reals(5));
  });

  it('標題和現在的種子不同（#1231 改標題之前建的示範站）：照樣認得，照片與說明照換', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET title = $2 WHERE id = $1', [id, '舊版種子的標題']));
    const result = await run();
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET title = $2 WHERE id = $1', [id, recOf('LS-01').title]));
    expect(result).toMatchObject({ swapped: 1, described: 1, failed: 0, skipped: {} });
    expect(await kindsOf('LS-01')).toEqual(reals(4));
  });

  it('照片的檔案讀不到：無法確定，整筆不動，回報出來', async () => {
    await makeOld('LS-01');
    const rows = await photoRows('LS-01');
    await store.delete(parseObjectKey(rows[1].card_key));
    const before = await photoRows('LS-01');
    expect(await run()).toMatchObject({ swapped: 0, described: 0, failed: 0, skipped: { '示範刊登的照片：讀不到檔案，沒有處理': 1 } });
    expect(await photoRows('LS-01')).toEqual(before);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
  });

  it('使用者改過租金（找不到對應的示範刊登）：不處理、不報錯', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET rent = rent + 1 WHERE id = $1', [id]));
    const result = await run();
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET rent = rent - 1 WHERE id = $1', [id]));
    // 找不到的另計一個類別，不是靜默略過
    expect(result).toMatchObject({ swapped: 0, described: 0, failed: 0 });
    expect(result.skipped).toEqual({ '示範刊登：找不到，沒有處理': 1 });
    expect(await kindsOf('LS-01')).toEqual(arts(4));
  });

  it('四張都認不出來（沒有示意圖、也不是新照片）：不動，計入「認不出來」', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    for (const row of await photoRows('LS-01')) await inListerOrg('LS-01', (tx) => removeListingPhoto(tx, id, row.id));
    for (const color of ['#a03030', '#30a030', '#3030a0', '#a0a030']) await addPhoto('LS-01', new Uint8Array(await sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).jpeg().toBuffer()));
    const before = await photoRows('LS-01');
    const result = await run();
    expect(result.skipped).toEqual({ '示範刊登的照片：認不出來，沒有處理': 1 });
    expect(result).toMatchObject({ swapped: 0, described: 0, failed: 0 });
    expect(await photoRows('LS-01')).toEqual(before);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
  });

  it('已經是新照片、使用者另外加了自己的圖：不計入「認不出來」', async () => {
    await addPhoto('LS-01', new Uint8Array(await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3050a0' } }).png().toBuffer()));
    expect((await run()).skipped).toEqual({});
  });

  it('放好新照片之後、移除之前，使用者換了封面：不移除舊圖也不換說明；這次放的新照片收回，使用者的內容都在；重跑不會卡住', async () => {
    await makeOld('LS-01');
    const id = await listingId('LS-01');
    const target = (await photoRows('LS-01'))[2].id;
    const result = await backfillListingPhotos(ctx, { beforeRemove: async (code) => { if (code === 'LS-01') await inListerOrg('LS-01', (tx) => setListingCover(tx, id, target)); } });
    expect(result).toMatchObject({ swapped: 0, described: 0, failed: 0, skipped: { [SKIP_MODIFIED]: 1 } });
    // 舊圖都還在，順序是使用者換過的（第三張在最前面）；新照片收回，沒有重複的一組
    const rows = await photoRows('LS-01');
    expect(rows).toHaveLength(4);
    expect(rows[0].id).toBe(target);
    expect(await kindsOf('LS-01')).toEqual(['art2', 'art0', 'art1', 'art3']);
    expect(await descriptionOf('LS-01')).toBe(OLD_DEMO_DESCRIPTION);
    // 重跑：判成使用者已改動而略過，不再放新照片
    expect(await run()).toMatchObject({ swapped: 0, skipped: { [SKIP_MODIFIED]: 1 } });
    expect(await photoRows('LS-01')).toEqual(rows);
  });

  it('實景照片完整、說明是舊說明（只差說明就中斷）：補上新說明', async () => {
    const id = await listingId('LS-01');
    await inListerOrg('LS-01', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, OLD_DEMO_DESCRIPTION]));
    expect(await run()).toMatchObject({ swapped: 0, described: 1 });
    expect(await descriptionOf('LS-01')).toBe(PHOTO_DEMO_DESCRIPTION);
  });
});

describe('補示範資料：示範刊登的狀態（只讀）', () => {
  it('公開幾筆、不在前台幾筆，不在前台的原因各幾筆；只有筆數與類別', async () => {
    const writes = async () => {
      let total = 0;
      for (const code of ['LS-01', 'LS-03', 'LS-06'] as const) total += await inListerOrg(code, async (tx) => (await tx.query<{ n: number }>('SELECT (SELECT count(*) FROM audit.events)::int + (SELECT count(*) FROM org.listings)::int + (SELECT count(*) FROM org.listing_photos)::int AS n')).rows[0].n);
      return total;
    };
    const before = await writes();
    const status = await demoListingStatus(ctx);
    expect(status).toMatchObject({ public: 5, offFront: 3, unrecognized: 0 });
    expect(status.reasons).toEqual({
      '合約送簽，自動下架': 2,
      '包租或委託租賃結束，自動下架': 1,
    });
    expect(JSON.stringify(status)).not.toContain('找不到');
    expect(JSON.stringify(status)).not.toMatch(/@|[0-9A-HJKMNP-TV-Z]{26}|LS-0|文山|信義/);
    expect(await writes()).toBe(before);
  });
});

describe('補示範資料：示範刊登的狀態，讀真正的狀態', () => {
  it('公開的刊登說明被使用者改過：仍算公開，不算成不在前台', async () => {
    const id = await listingId('LS-02');
    await inListerOrg('LS-02', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, '自己寫的說明']));
    const status = await demoListingStatus(ctx);
    await inListerOrg('LS-02', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, PHOTO_DEMO_DESCRIPTION]));
    expect(status).toMatchObject({ public: 5, offFront: 3, unrecognized: 0 });
  });

  it('認不出來的（下架的那幾筆說明被改過）：另列一個數字，不併入不在前台', async () => {
    const id = await listingId('LS-06');
    await inListerOrg('LS-06', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, '自己寫的說明']));
    const status = await demoListingStatus(ctx);
    await inListerOrg('LS-06', (tx) => tx.query('UPDATE org.listings SET description = $2 WHERE id = $1', [id, OLD_DEMO_DESCRIPTION]));
    expect(status).toMatchObject({ public: 5, offFront: 2, unrecognized: 1 });
    expect(Object.values(status.reasons).reduce((a, b) => a + b, 0)).toBe(2);
  });
});

describe('比對圖片的方法', () => {
  it('同一張圖換編碼設定，差距很小；不同的圖差距很大', async () => {
    const a = await thumbOf(await floorPlanPng('LS-01', 0));
    const reencoded = new Uint8Array(await sharp(await floorPlanPng('LS-01', 0)).jpeg({ quality: 50 }).toBuffer());
    expect(meanDiff(a, await thumbOf(reencoded))).toBeLessThan(3);
    const others = [await thumbOf(await floorPlanPng('LS-01', 1)), await thumbOf(await floorPlanPng('LS-03', 0)), await thumbOf(realPhotoBytes('LS-01', 0)!)];
    for (const other of others) expect(meanDiff(a, other)).toBeGreaterThan(5);
  });
});
