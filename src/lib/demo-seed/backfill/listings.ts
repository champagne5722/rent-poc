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
/**
 * 平均每個色頻的差距（0 到 255）。2026-12-23 用 5 筆刊登各 5 張示意圖（共 25 張）量：
 * 正式設定（WebP 品質 76，與種子同一條 renderListingPhoto 路徑）重新產生的卡片，差 0（位元組都相同）；
 * 把存下的卡片改用 WebP 品質 60、40、20 重新編碼，最大差 0.35、0.42、0.91；
 * 改成 JPEG 或 PNG 再比（正式站不會這樣存）最大差 5.3 到 5.5，不在容許範圍內，視為認不出來。
 * 不同的示意圖之間最小差 5.93，示意圖與實景照片至少差 34。3 比編碼設定造成的差距（至多 0.91）大，又不到不同圖最小差的一半多，所以不調。
 */
export const ART_TOLERANCE = 3;
/** 實景照片的原始檔是 JPEG，存起來的是 WebP（品質 76）：20 張量到最大差 4.3，不同的照片之間至少差 30。 */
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
export const SKIP_UNRECOGNIZED = '示範刊登的照片：認不出來，沒有處理';
export const SKIP_NOT_FOUND = '示範刊登：找不到，沒有處理';
export const SKIP_INTERRUPTED = '示範刊登的照片：處理中斷，下次執行接著做';

interface PhotoRow {
  id: string;
  card_key: string;
  card_sha256: string;
}

type Kind = { kind: 'real'; index: number } | { kind: 'art'; index: number } | { kind: 'other' } | { kind: 'missing' };

export const bump = (counts: Record<string, number>, key: string) => {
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
      Array.from({ length: rec.photoCount }, async (_, i) => {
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
  | { kind: 'unrecognized' }
  | { kind: 'swap'; have: number }
  | { kind: 'clean'; ordered: boolean }
  | { kind: 'modified' };

/**
 * 看照片的種類與順序，決定怎麼做。
 * swap：還有種子的平面示意圖，而且整筆沒被使用者動過。have 是已經放好的實景照片張數（上次中斷時大於 0）。
 * clean：沒有平面示意圖。ordered 是實景照片完整且依序排列（才可以換說明）。
 * modified：有平面示意圖，但照片被使用者動過。
 * unrecognized：沒有示意圖也沒有實景照片，但有認不出來的圖（視為使用者的照片，不動，回報出來）。已經是新照片的不算。
 * unreadable：有照片的檔案讀不到，無法確定，不動。
 */
export function planOf(kinds: readonly Kind[], rec: Pick<ListingRec, 'photoCount'>): Plan {
  // 讀不到檔案時無法確定是不是種子的圖，什麼都不動，回報出來
  if (kinds.some((k) => k.kind === 'missing')) return { kind: 'unreadable' };
  const arts = kinds.filter((k): k is Extract<Kind, { kind: 'art' }> => k.kind === 'art');
  const reals = kinds.filter((k): k is Extract<Kind, { kind: 'real' }> => k.kind === 'real');
  const ordered = kinds.every((k) => k.kind === 'real') && isRange(reals.map((r) => r.index), rec.photoCount);
  if (arts.length === 0) return reals.length === 0 && kinds.length > 0 ? { kind: 'unrecognized' } : { kind: 'clean', ordered };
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

/** 測試用的插入點：新照片放好之後、移除舊圖之前執行（模擬使用者在這個空檔動了照片）。 */
export interface BackfillHooks {
  beforeRemove?: (code: string) => Promise<void>;
}

const idsOf = (rows: readonly { id: string }[]) => rows.map((r) => r.id).join(',');

/**
 * 補一筆刊登：先放完新照片，再在同一個交易裡移除舊的示意圖並換說明。
 * 交易先鎖刊登那一列，重讀照片的編號與順序，必須和預期完全相同（分類時的照片，加上這次放的）才動。
 * 不同代表使用者在空檔裡動過（換封面、移除、新增）：不移除舊圖，也不換說明，回 false。
 * 這時這次放的新照片由同一個交易移除。理由：它們是這次補資料放的、只有補資料知道它們的編號，移除不會讓使用者的內容消失；
 * 留著會讓使用者的刊登多出一組重複的照片，而且下一次執行看到「示意圖加一組新照片」的順序已被改過，同樣判成使用者已改動而略過，不會卡住。
 * 移除的檔案留在 bucket（補資料的身分不能刪檔），沒有紀錄指到它。
 */
async function swapPhotos(
  ctx: SeedCtx,
  store: FileStore,
  rec: ListingRec,
  listingId: string,
  have: number,
  rows: readonly PhotoRow[],
  kinds: readonly Kind[],
  hooks: BackfillHooks,
): Promise<{ swapped: boolean; described: boolean }> {
  const org = orgContextOf(ctx, rec.lister);
  const added: { id: string; files: StoredListingPhoto }[] = [];
  for (let i = have; i < rec.photoCount; i += 1) {
    const rendered = await renderListingPhoto(realPhotoBytes(rec.code, i)!);
    if (!rendered.ok) throw new Error('實景照片處理失敗');
    const stored = await storeListingPhoto(store, org.orgId, listingId, { card: rendered.card, full: rendered.full });
    const result = await withTx(org, (tx) => addListingPhoto(tx, listingId, stored));
    if (!result.ok) {
      await discardListingPhoto(store, stored);
      throw new Error(`實景照片寫入失敗：${result.reason}`);
    }
    added.push({ id: result.id, files: stored });
  }
  // 放到一半失敗時（上面丟例外）：舊圖與已放的新照片都留著，下一次執行接著放
  await hooks.beforeRemove?.(rec.code);
  const expected = [...rows.map((r) => ({ id: r.id })), ...added.map((a) => ({ id: a.id }))];
  const outcome = await withTx(org, async (tx) => {
    // 鎖刊登那一列到交易結束：並行的上傳、設封面、移除因此排隊
    await tx.query('SELECT 1 FROM org.listings WHERE id = $1 FOR UPDATE', [listingId]);
    const now = (await tx.query<{ id: string }>('SELECT id FROM org.listing_photos WHERE listing_id = $1 ORDER BY position, id', [listingId])).rows;
    if (idsOf(now) !== idsOf(expected)) {
      // 使用者動過：只移除這次放的新照片
      for (const photo of added) await removeListingPhoto(tx, listingId, photo.id);
      return { ok: false as const };
    }
    const removedFiles: StoredListingPhoto[] = [];
    for (const [i, row] of rows.entries()) {
      if (kinds[i].kind !== 'art') continue;
      const removed = await removeListingPhoto(tx, listingId, row.id);
      if (removed) removedFiles.push(removed);
    }
    const described = (await tx.query('UPDATE org.listings SET description = $2 WHERE id = $1 AND description = $3 RETURNING id', [listingId, PHOTO_DEMO_DESCRIPTION, OLD_DEMO_DESCRIPTION])).rows.length > 0;
    return { ok: true as const, described, removedFiles };
  });
  if (!outcome.ok) return { swapped: false, described: false };
  // 刪檔是盡力而為：補資料的身分不能刪檔，失敗不影響結果（discardListingPhoto 內部會記錄）
  for (const files of outcome.removedFiles) await discardListingPhoto(store, files).catch(() => undefined);
  return { swapped: true, described: outcome.described };
}

/** 只有說明和舊種子完全相同時才換。回傳有沒有換。 */
async function renewDescription(ctx: SeedCtx, rec: ListingRec, listingId: string): Promise<boolean> {
  const { rows } = await withTx(orgContextOf(ctx, rec.lister), (tx) =>
    tx.query('UPDATE org.listings SET description = $2 WHERE id = $1 AND description = $3 RETURNING id', [listingId, PHOTO_DEMO_DESCRIPTION, OLD_DEMO_DESCRIPTION]),
  );
  return rows.length > 0;
}

/** 一筆刊登：看照片的種類與順序，決定換、不動或略過。 */
async function backfillOne(ctx: SeedCtx, store: FileStore, rec: ListingRec, listingId: string, result: ListingPhotoBackfill, hooks: BackfillHooks): Promise<void> {
  try {
    const rows = await photosOf(ctx, rec, listingId);
    const kinds = await classify(store, rec, rows);
    const plan = planOf(kinds, rec);
    if (plan.kind === 'modified' || plan.kind === 'unreadable' || plan.kind === 'unrecognized') {
      bump(result.skipped, plan.kind === 'modified' ? SKIP_USER_MODIFIED : plan.kind === 'unreadable' ? SKIP_UNREADABLE : SKIP_UNRECOGNIZED);
      return;
    }
    if (plan.kind === 'swap') {
      const done = await swapPhotos(ctx, store, rec, listingId, plan.have, rows, kinds, hooks);
      if (!done.swapped) {
        bump(result.skipped, SKIP_USER_MODIFIED);
        return;
      }
      result.swapped += 1;
      if (done.described) result.described += 1;
      return;
    }
    if (plan.ordered && (await renewDescription(ctx, rec, listingId))) result.described += 1;
  } catch {
    // 例外訊息可能含檔案位置，只記類別。舊的示意圖還在，前台不會沒有照片
    result.failed += 1;
    bump(result.skipped, SKIP_INTERRUPTED);
  }
}

/** 把示範站上的平面示意圖換成實景照片，並換說明。能重複執行：換完之後再跑，什麼都不寫。 */
export async function backfillListingPhotos(ctx: SeedCtx, hooks: BackfillHooks = {}): Promise<ListingPhotoBackfill> {
  const store = ctx.deps.store ?? getFileStore('general');
  const result: ListingPhotoBackfill = { swapped: 0, described: 0, skipped: {}, failed: 0 };
  for (const rec of ctx.data.listings as readonly ListingRec[]) {
    if (!hasRealPhotos(rec.code)) continue;
    try {
      const found = await findListings(ctx, rec);
      if (found.length === 0) bump(result.skipped, SKIP_NOT_FOUND);
      for (const listing of found) await backfillOne(ctx, store, rec, listing.id, result, hooks);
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
  /** 不在前台的示範刊登數。認不出來的不算在內。 */
  offFront: number;
  /** 不在前台的原因，依類別計筆數。 */
  reasons: Record<string, number>;
  /** 認不出來的示範刊登數（比規格的 8 筆少的部分）：可能已刪除，或租金、押金、管理費與說明都被改過。不併入 offFront。 */
  unrecognized: number;
}

export const REASON_DRAFT = '草稿，沒有公開過';
export const REASON_NO_REASON = '已下架，沒有記下架原因';

/**
 * 示範刊登現在的狀態。只讀，不公開、不下架任何刊登，也不寫稽核。只有筆數與類別。
 * 找刊登的方式：公開的 LS-01 到 LS-05 用「刊登者組織加租金、押金、管理費」（和換照片同一種，使用者改過說明也找得到）；
 * 加上刊登者組織裡說明以「示範資料，不是真實租屋。」開頭的刊登（下架的 LS-06 到 LS-08 沒有條件欄，靠它找；驗收也用它分辨）。同一列只算一次。
 * 狀態讀資料庫真正的狀態，不推測。比規格少的記成認不出來，不當成不在前台。
 */
export async function demoListingStatus(ctx: SeedCtx): Promise<DemoListingStatus> {
  const status: DemoListingStatus = { public: 0, offFront: 0, reasons: {}, unrecognized: 0 };
  const recs = ctx.data.listings as readonly ListingRec[];
  const seen = new Set<string>();
  const rows: { id: string; status: string; unlisted_reason: keyof typeof UNLIST_REASON_LABEL | null }[] = [];
  for (const lister of new Set(recs.map((l) => l.lister))) {
    const terms = recs.filter((l) => l.lister === lister && l.terms).map((l) => l.terms!);
    const found = await withTx(orgContextOf(ctx, lister), async (tx) =>
      (
        await tx.query<{ id: string; status: string; unlisted_reason: keyof typeof UNLIST_REASON_LABEL | null }>(
          `SELECT id, status, unlisted_reason FROM org.listings WHERE org_id = current_setting('app.org_id', true)
             AND (starts_with(description, $1) OR (rent, deposit, management_fee) IN (SELECT * FROM unnest($2::int[], $3::int[], $4::int[])))`,
          [DEMO_DESCRIPTION_LEAD, terms.map((t) => t.rent), terms.map((t) => t.deposit), terms.map((t) => t.managementFee)],
        )
      ).rows,
    );
    for (const row of found) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
  }
  for (const row of rows) {
    if (row.status === 'published') status.public += 1;
    else {
      status.offFront += 1;
      bump(status.reasons, row.unlisted_reason ? UNLIST_REASON_LABEL[row.unlisted_reason] : row.status === 'draft' ? REASON_DRAFT : REASON_NO_REASON);
    }
  }
  status.unrecognized = Math.max(0, recs.length - rows.length);
  return status;
}
