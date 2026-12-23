import sharp from 'sharp';
import { discardListingPhoto, addListingPhoto, removeListingPhoto, storeListingPhoto, type StoredListingPhoto } from '../../listings/photos';
import { getFileStore, parseObjectKey, sha256Hex, type FileStore } from '../../file-store';
import { UNLIST_REASON_LABEL } from '../../listings/display';
import { renderListingPhoto } from '../../listings/photo-image';
import { withTx } from '../../pg/database';
import type { ListingRec } from '../mock-data/listings';
import { orgContextOf, type SeedCtx } from '../mock-data/seed/ctx';
import { DEMO_DESCRIPTION_LEAD, OLD_DEMO_DESCRIPTION, PHOTO_DEMO_DESCRIPTION, hasRealPhotos, realPhotoBytes } from '../mock-data/seed/listing-photos';
import { floorPlanPng } from '../mock-data/seed/photo-art';
import { MAX_PHOTOS_PER_LISTING } from '../../listings/photo-request';

// 示範站補示範刊登的照片與說明（#1327）。
// 舊種子放的是程式畫的平面示意圖，新種子放實景照片。種子「張數夠了就不再放」，所以示範站上已有的示意圖不會自己換掉，由補資料換。
// 這是「只補不改不刪」的例外，範圍只有：
//   1. 照片：確定是種子產生的平面示意圖，而且這一筆刊登的照片沒有被使用者動過（沒新增、沒移除、沒換封面）。新照片全部放好之後才移除舊的。
//   2. 說明：和舊種子完全相同時，才換成新說明。
// 無法確定的圖視為使用者的照片，保留。舊圖能由程式重新產生，所以換掉之後仍然回得來。
// 補資料的身分對一般檔案的 bucket 只能讀與新增，不能覆寫與刪除：移除舊示意圖只刪資料列，舊檔案留在 bucket（沒有紀錄指到它）。
// 刪檔失敗不算補資料失敗，也不為了刪檔擴大權限。

/** 圖的縮圖：24x16 的 RGB，用來比對「同一張圖」。不受編碼格式、品質、套件版本與平台影響。 */
const THUMB = { width: 24, height: 16 } as const;
/** 平均每個色頻的差距（0 到 255）。同一張圖換編碼設定只差 0 到 5；校準時不同的示意圖之間至少差 6.5，示意圖與實景照片至少差 34。 */
export const ART_TOLERANCE = 3;
/** 實景照片的原始檔是 JPEG，存起來的是 WebP：校準時最大差 4.3，不同的照片之間至少差 30。 */
export const REAL_TOLERANCE = 8;

export async function thumbOf(bytes: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(bytes).flatten({ background: '#ffffff' }).resize(THUMB.width, THUMB.height, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  return new Uint8Array(out);
}

export function meanDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export interface ListingPhotoBackfill {
  /** 照片換成實景照片的刊登數。 */
  swapped: number;
  /** 說明換成新說明的刊登數。 */
  described: number;
  /** 沒有處理的刊登，依原因計筆數。 */
  skipped: Record<string, number>;
  /** 處理到一半失敗的刊登數。 */
  failed: number;
}

export const SKIP_USER_MODIFIED = '示範刊登的照片：使用者已改動';
export const SKIP_UNREADABLE = '示範刊登的照片：讀不到檔案，沒有處理';
export const SKIP_INTERRUPTED = '示範刊登的照片：處理中斷，下次執行接著做';

interface PhotoRow {
  id: string;
  card_key: string;
  card_sha256: string;
}

type Kind = { kind: 'real'; index: number } | { kind: 'art'; index: number } | { kind: 'other' } | { kind: 'missing' };

const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/**
 * 這筆示範刊登在資料庫裡的列。用「刊登者組織加租金、押金、管理費」找：這三個數字在五筆公開的示範刊登之間不重複，而且不隨建置日平移。
 * 不用標題：#1231 改過示範刊登的標題，那之前建的示範站標題不同。不用說明：使用者改過說明，照片照樣要換。
 * 使用者改過租金、押金或管理費就找不到，視為使用者的刊登，不處理。
 */
async function findListings(ctx: SeedCtx, rec: ListingRec): Promise<{ id: string }[]> {
  if (!rec.terms) return [];
  return withTx(orgContextOf(ctx, rec.lister), async (tx) =>
    (
      await tx.query<{ id: string }>(
        `SELECT id FROM org.listings WHERE org_id = current_setting('app.org_id', true) AND rent = $1 AND deposit = $2 AND management_fee = $3 ORDER BY created_at, id`,
        [rec.terms!.rent, rec.terms!.deposit, rec.terms!.managementFee],
      )
    ).rows,
  );
}

async function photosOf(ctx: SeedCtx, rec: ListingRec, listingId: string): Promise<PhotoRow[]> {
  return withTx(orgContextOf(ctx, rec.lister), async (tx) => (await tx.query<PhotoRow>('SELECT id, card_key, card_sha256 FROM org.listing_photos WHERE listing_id = $1 ORDER BY position, id', [listingId])).rows);
}

/** 讀每張照片的縮圖，判斷是第幾張實景照片、第幾張平面示意圖，或不認得（視為使用者的照片）。讀不到檔案也是不認得。 */
async function classify(store: FileStore, rec: ListingRec, rows: readonly PhotoRow[]): Promise<Kind[]> {
  const realThumbs = await Promise.all(Array.from({ length: rec.photoCount }, async (_, i) => thumbOf(realPhotoBytes(rec.code, i)!)));
  // 平面示意圖只在有照片不是實景照片時才產生。已經換完的刊登重跑時不必畫
  let arts: { sha: string; thumb: Uint8Array }[] | null = null;
  const artsOf = async () => {
    arts ??= await Promise.all(
      Array.from({ length: MAX_PHOTOS_PER_LISTING }, async (_, i) => {
        const rendered = await renderListingPhoto(await floorPlanPng(rec.code, i));
        if (!rendered.ok) throw new Error('平面示意圖產生失敗');
        return { sha: sha256Hex(rendered.card), thumb: await thumbOf(rendered.card) };
      }),
    );
    return arts;
  };
  const kinds: Kind[] = [];
  for (const row of rows) {
    const bytes = await store.read(parseObjectKey(row.card_key));
    if (!bytes) {
      kinds.push({ kind: 'missing' });
      continue;
    }
    let thumb: Uint8Array;
    try {
      thumb = await thumbOf(bytes);
    } catch {
      kinds.push({ kind: 'other' });
      continue;
    }
    const real = best(realThumbs.map((t) => meanDiff(t, thumb)), REAL_TOLERANCE);
    if (real >= 0) {
      kinds.push({ kind: 'real', index: real });
      continue;
    }
    const candidates = await artsOf();
    const byHash = candidates.findIndex((a) => a.sha === row.card_sha256);
    const art = byHash >= 0 ? byHash : best(candidates.map((a) => meanDiff(a.thumb, thumb)), ART_TOLERANCE);
    kinds.push(art >= 0 ? { kind: 'art', index: art } : { kind: 'other' });
  }
  return kinds;
}

/** 差距在容許範圍內、而且最小的那一個。沒有回 -1。 */
function best(diffs: readonly number[], tolerance: number): number {
  let at = -1;
  diffs.forEach((d, i) => {
    if (d <= tolerance && (at < 0 || d < diffs[at])) at = i;
  });
  return at;
}

const isRange = (values: readonly number[], count: number) => values.length === count && values.every((v, i) => v === i);
const increasing = (values: readonly number[]) => values.every((v, i) => i === 0 || v > values[i - 1]);

type Plan =
  | { kind: 'unreadable' }
  | { kind: 'swap'; have: number }
  | { kind: 'clean'; ordered: boolean }
  | { kind: 'modified' };

/**
 * 看照片的種類與順序，決定怎麼做。
 * swap：還有種子的平面示意圖，而且整筆沒被使用者動過。have 是已經放好的實景照片張數（上次中斷時大於 0）。
 * clean：沒有平面示意圖。ordered 是實景照片完整且依序排列（才可以換說明）。
 * modified：有平面示意圖，但照片被使用者動過。
 * unreadable：有照片的檔案讀不到，無法確定，不動。
 */
export function planOf(kinds: readonly Kind[], rec: Pick<ListingRec, 'photoCount'>): Plan {
  // 讀不到檔案時無法確定是不是種子的圖，什麼都不動，回報出來
  if (kinds.some((k) => k.kind === 'missing')) return { kind: 'unreadable' };
  const arts = kinds.filter((k): k is Extract<Kind, { kind: 'art' }> => k.kind === 'art');
  const reals = kinds.filter((k): k is Extract<Kind, { kind: 'real' }> => k.kind === 'real');
  const ordered = kinds.every((k) => k.kind === 'real') && isRange(reals.map((r) => r.index), rec.photoCount);
  if (arts.length === 0) return { kind: 'clean', ordered };
  if (kinds.some((k) => k.kind === 'other')) return { kind: 'modified' };
  // 舊的示意圖都排在新的實景照片前面（新的接在最後面）
  const firstReal = kinds.findIndex((k) => k.kind === 'real');
  if (firstReal >= 0 && kinds.slice(firstReal).some((k) => k.kind === 'art')) return { kind: 'modified' };
  const artIndexes = arts.map((a) => a.index);
  const realIndexes = reals.map((r) => r.index);
  if (!isRange(realIndexes, realIndexes.length)) return { kind: 'modified' };
  if (!increasing(artIndexes)) return { kind: 'modified' };
  // 新照片還沒放完時，舊的示意圖必須是完整的一組（張數和種子相同）。已經放完、正在移除舊的，剩下的可以是其中幾張
  if (realIndexes.length < rec.photoCount && !isRange(artIndexes, rec.photoCount)) return { kind: 'modified' };
  return { kind: 'swap', have: realIndexes.length };
}

/** 補一筆刊登：先放完新照片，再移除舊的示意圖，最後換說明。 */
async function swapPhotos(ctx: SeedCtx, store: FileStore, rec: ListingRec, listingId: string, have: number, rows: readonly PhotoRow[], kinds: readonly Kind[]): Promise<void> {
  const org = orgContextOf(ctx, rec.lister);
  for (let i = have; i < rec.photoCount; i += 1) {
    const rendered = await renderListingPhoto(realPhotoBytes(rec.code, i)!);
    if (!rendered.ok) throw new Error('實景照片處理失敗');
    const stored = await storeListingPhoto(store, org.orgId, listingId, { card: rendered.card, full: rendered.full });
    const added = await withTx(org, (tx) => addListingPhoto(tx, listingId, stored));
    if (!added.ok) {
      await discardListingPhoto(store, stored);
      throw new Error(`實景照片寫入失敗：${added.reason}`);
    }
  }
  // 新照片全部放好了，才移除舊的示意圖
  for (const [i, row] of rows.entries()) {
    if (kinds[i].kind !== 'art') continue;
    const removed: StoredListingPhoto | null = await withTx(org, (tx) => removeListingPhoto(tx, listingId, row.id));
    // 刪檔是盡力而為：補資料的身分不能刪檔，失敗不影響結果（discardListingPhoto 內部會記錄）
    if (removed) await discardListingPhoto(store, removed).catch(() => undefined);
  }
}

/** 只有說明和舊種子完全相同時才換。回傳有沒有換。 */
async function renewDescription(ctx: SeedCtx, rec: ListingRec, listingId: string): Promise<boolean> {
  const { rows } = await withTx(orgContextOf(ctx, rec.lister), (tx) =>
    tx.query('UPDATE org.listings SET description = $2 WHERE id = $1 AND description = $3 RETURNING id', [listingId, PHOTO_DEMO_DESCRIPTION, OLD_DEMO_DESCRIPTION]),
  );
  return rows.length > 0;
}

/** 一筆刊登：看照片的種類與順序，決定換、不動或略過。 */
async function backfillOne(ctx: SeedCtx, store: FileStore, rec: ListingRec, listingId: string, result: ListingPhotoBackfill): Promise<void> {
  try {
    const rows = await photosOf(ctx, rec, listingId);
    const kinds = await classify(store, rec, rows);
    const plan = planOf(kinds, rec);
    if (plan.kind === 'modified' || plan.kind === 'unreadable') {
      bump(result.skipped, plan.kind === 'modified' ? SKIP_USER_MODIFIED : SKIP_UNREADABLE);
      return;
    }
    if (plan.kind === 'swap') {
      await swapPhotos(ctx, store, rec, listingId, plan.have, rows, kinds);
      result.swapped += 1;
    }
    if ((plan.kind === 'swap' || plan.ordered) && (await renewDescription(ctx, rec, listingId))) result.described += 1;
  } catch {
    // 例外訊息可能含檔案位置，只記類別。舊的示意圖還在，前台不會沒有照片
    result.failed += 1;
    bump(result.skipped, SKIP_INTERRUPTED);
  }
}

/** 把示範站上的平面示意圖換成實景照片，並換說明。能重複執行：換完之後再跑，什麼都不寫。 */
export async function backfillListingPhotos(ctx: SeedCtx): Promise<ListingPhotoBackfill> {
  const store = ctx.deps.store ?? getFileStore('general');
  const result: ListingPhotoBackfill = { swapped: 0, described: 0, skipped: {}, failed: 0 };
  for (const rec of ctx.data.listings as readonly ListingRec[]) {
    if (!hasRealPhotos(rec.code)) continue;
    try {
        for (const listing of await findListings(ctx, rec)) await backfillOne(ctx, store, rec, listing.id, result);
    } catch {
      result.failed += 1;
      bump(result.skipped, SKIP_INTERRUPTED);
    }
  }
  return result;
}

export interface DemoListingStatus {
  /** 公開中（前台看得到）的示範刊登數。 */
  public: number;
  /** 不在前台的示範刊登數。 */
  offFront: number;
  /** 不在前台的原因，依類別計筆數。 */
  reasons: Record<string, number>;
}

export const REASON_MISSING = '找不到（已刪除，或說明被改過）';
export const REASON_DRAFT = '草稿，沒有公開過';

/**
 * 示範刊登現在的狀態。只讀，不公開、不下架任何刊登，也不寫稽核。只有筆數與類別。
 * 示範刊登是刊登者組織裡說明以「示範資料，不是真實租屋。」開頭的刊登（驗收也用它分辨）。比規格少的，記成找不到。
 */
export async function demoListingStatus(ctx: SeedCtx): Promise<DemoListingStatus> {
  const status: DemoListingStatus = { public: 0, offFront: 0, reasons: {} };
  const listers = [...new Set((ctx.data.listings as readonly ListingRec[]).map((l) => l.lister))];
  let found = 0;
  for (const lister of listers) {
    const rows = await withTx(orgContextOf(ctx, lister), async (tx) =>
      (
        await tx.query<{ status: string; unlisted_reason: keyof typeof UNLIST_REASON_LABEL | null }>(
          `SELECT status, unlisted_reason FROM org.listings WHERE org_id = current_setting('app.org_id', true) AND starts_with(description, $1)`,
          [DEMO_DESCRIPTION_LEAD],
        )
      ).rows,
    );
    for (const row of rows) {
      found += 1;
      if (row.status === 'published') status.public += 1;
      else {
        status.offFront += 1;
        bump(status.reasons, row.unlisted_reason ? UNLIST_REASON_LABEL[row.unlisted_reason] : REASON_DRAFT);
      }
    }
  }
  const missing = Math.max(0, ctx.data.listings.length - found);
  if (missing > 0) {
    status.offFront += missing;
    status.reasons[REASON_MISSING] = missing;
  }
  return status;
}
