import { brokerCandidates } from '../../../brokering';
import { getFileStore } from '../../../file-store';
import { parseViewingInput, setInquiryStatus, setInquiryViewing, submitListingInquiryForSeed } from './inquiry-write';
import { createListing, getLatestListingForProperty, parseListingInput, publishListing } from '../../../listings';
import { addListingPhoto, storeListingPhoto } from '../../../listings/photos';
import { loadListingEligibility, listerNameFor } from '../../../listings/eligibility';
import { renderListingPhoto } from '../../../listings/photo-image';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { getProperty } from '../../../properties';
import type { InquiryRec, ListingRec } from '../listings';
import type { AccountEmail } from '../codes';
import { floorPlanPng } from './photo-art';
import { accountOf, blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 刊登、照片、詢問與看屋時間（build-order：listings、inquiries）。
// 刊登的資格讀案件：屋主自己刊登，業者憑生效的案件刊登。案件還停在草稿的刊登，資格不成立，記為做不到。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

const TITLES: Record<string, string> = {};
function titleOf(ctx: SeedCtx, rec: ListingRec): string {
  const property = ctx.data.properties.find((p) => p.units.some((u) => u.code === rec.unit))!;
  const unit = property.units.find((u) => u.code === rec.unit)!;
  const kind = property.layout === '分租' || property.layout === '' ? unit.label.replace(/^\d{4}\s*/, '') : property.layout;
  return (TITLES[rec.code] ??= `${property.district}${property.address.split('（')[0]}${kind}出租（示範）`.slice(0, 60));
}

function listingInputOf(ctx: SeedCtx, rec: ListingRec) {
  // 下架的刊登不再有條件欄（規格），但它公開過：公開當時的條件用租賃單位的預設租金補
  const unitRec = (ctx.data.properties.flatMap((p) => [...p.units]) as Array<{ code: string; defaultRent: number }>).find((u) => u.code === rec.unit)!;
  const terms = rec.terms ?? { rent: unitRec.defaultRent, deposit: unitRec.defaultRent * 2, managementFee: 0, availableFrom: 'immediate' as const };
  const parsed = parseListingInput({
    title: titleOf(ctx, rec),
    description: '示範資料，不是真實租屋。照片是程式產生的平面示意圖。',
    rent: terms.rent,
    deposit: terms.deposit,
    management_fee: terms.managementFee,
    available_from: terms.availableFrom === 'immediate' ? ctx.now.toISOString().slice(0, 10) : terms.availableFrom,
    building_age: 20,
    legal_use: '住宅',
    marked_lat: rec.approxLocation?.lat,
    marked_lng: rec.approxLocation?.lng,
  });
  if (!parsed.ok) throw new Error(`${rec.code} 內容不合格：${parsed.error}`);
  return parsed.value;
}

/** 一筆刊登：憑案件的資格公開（時間是規格的公開日），再補照片。已存在就沿用。下架由案件狀態的觸發器在案件送簽或結束時做。 */
export async function seedListing(ctx: SeedCtx, rec: ListingRec): Promise<void> {
  const store = ctx.deps.store ?? getFileStore('general');
  const org = orgOf(ctx, rec.lister);
  const unit = unitHandle(ctx, rec.unit);
  const at = noon(rec.publishedOn);
  const actorEmail: AccountEmail | undefined = rec.designatedBroker;
  const actor = actorEmail ? accountOf(ctx, actorEmail) : org.admin;
  const input = listingInputOf(ctx, rec);
  if (!input) throw new Error(`${rec.code} 內容不合格`);
  const outcome = await withTx({ kind: 'org', orgId: org.orgId, partyId: actor.partyId }, async (tx) => {
    // 刊登資格讀案件的狀態：時鐘撥到公開日（ADR-0115 第 4 點）
    await setSeedClock(tx, at);
    // 同一個租賃單位的刊登依公開日由舊到新，第 n 筆對應第 n 個。已下架的舊刊登之後可能再有新的
    const sameUnit = (ctx.data.listings as readonly ListingRec[]).filter((l) => l.unit === rec.unit && l.lister === rec.lister).sort((a, b) => a.publishedOn.localeCompare(b.publishedOn));
    const order = sameUnit.findIndex((l) => l.code === rec.code);
    const existing = (await tx.query<{ id: string }>('SELECT id FROM org.listings WHERE rental_unit_id = $1 ORDER BY created_at, id', [unit.unitId])).rows;
    if (existing[order]) {
      ctx.listings.set(rec.code, existing[order].id);
      return { kind: 'exists' as const };
    }
    const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
    const property = rows[0] ? await getProperty(tx, rows[0].id) : null;
    if (!property) return { kind: 'blocked' as const, reason: '這個組織在這個租賃單位沒有營運資料。' };
    const eligibility = await loadListingEligibility(tx, property, at);
    if (!eligibility.eligible) return { kind: 'blocked' as const, reason: `刊登資格不成立：${eligibility.reason}。` };
    const broker = eligibility.requiresDesignatedBroker ? (await brokerCandidates(tx, at)).find((b) => b.name === rec.designatedBroker?.split('@')[0]) : undefined;
    const listingId = await createListing(tx, org.orgId, property, input);
    const basis = { sourceCaseId: eligibility.caseId, listerLabel: await listerNameFor(tx, eligibility), brokerEmploymentId: broker?.employmentId ?? null };
    if (!(await publishListing(tx, listingId, basis, at))) return { kind: 'blocked' as const, reason: '這個租賃單位已有刊登中的刊登。' };
    ctx.listings.set(rec.code, listingId);
    return { kind: 'created' as const };
  });
  if (outcome.kind === 'blocked') {
    blocked(ctx, `刊登：${rec.code}`, outcome.reason);
    return;
  }
  record(ctx, `刊登：${rec.code}`, outcome.kind === 'created');
  // 照片：程式產生的平面示意圖，經過正式的重新編碼與存檔
  const listingId = ctx.listings.get(rec.code)!;
  const have = await withTx({ kind: 'org', orgId: org.orgId, partyId: actor.partyId }, async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.listing_photos WHERE listing_id = $1', [listingId])).rows[0].n);
  for (let i = have; i < rec.photoCount; i += 1) {
    const rendered = await renderListingPhoto(await floorPlanPng(rec.code, i));
    if (!rendered.ok) throw new Error(`${rec.code} 第 ${i + 1} 張照片處理失敗：${rendered.error}`);
    const stored = await storeListingPhoto(store, org.orgId, listingId, { card: rendered.card, full: rendered.full });
    const added = await withTx({ kind: 'org', orgId: org.orgId, partyId: actor.partyId }, (tx) => addListingPhoto(tx, listingId, stored));
    if (!added.ok) throw new Error(`${rec.code} 第 ${i + 1} 張照片寫入失敗：${added.reason}`);
  }
  record(ctx, `刊登照片：${rec.code}（${rec.photoCount} 張）`, have < rec.photoCount);
}

/** 一則詢問：收件時間是規格的收件日。看屋時間與已聯絡、已結束的狀態由刊登者的身分寫入。 */
export async function seedInquiry(ctx: SeedCtx, rec: InquiryRec): Promise<void> {
  const listingId = ctx.listings.get(rec.listing);
  if (!listingId) {
    blocked(ctx, `詢問：${rec.code}`, `刊登 ${rec.listing} 沒有建立，前台沒有入口能送詢問。`);
    return;
  }
  const listingRec = ctx.data.listings.find((l) => l.code === rec.listing)!;
  const org = orgOf(ctx, listingRec.lister);
  const tenant = ctx.data.tenants.find((t) => t.name === rec.name);
  const email = tenant?.email ?? `iq.${rec.code.toLowerCase()}@example.com`;
  const phone = rec.phone.replace(/-/g, '');
  const receivedAt = new Date(`${rec.receivedOn}T${String(9 + (Number(rec.code.slice(3)) % 8)).padStart(2, '0')}:00:00+08:00`);
  const existing = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) =>
    (await tx.query<{ id: string }>('SELECT id FROM org.listing_inquiries WHERE listing_id = $1 AND lower(email) = lower($2) AND created_at = $3 LIMIT 1', [listingId, email, receivedAt.toISOString()])).rows[0]?.id ?? null,
  );
  let inquiryId = existing;
  if (!inquiryId) inquiryId = await submitListingInquiryForSeed(listingId, { name: rec.name, phone, email, viewingNote: '', message: rec.message }, receivedAt);
  ctx.inquiries.set(rec.code, inquiryId);
  record(ctx, `詢問：${rec.code}`, !existing);
  if ('viewing' in rec && rec.viewing) {
    const parsed = parseViewingInput({ viewing_at: `${rec.viewing.on}T${rec.viewing.time}:00+08:00`, viewing_place: rec.viewing.place }, ctx.now);
    if (!parsed.ok) throw new Error(`${rec.code} 看屋時間不合格：${JSON.stringify(parsed.errors)}`);
    const done = await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) => setInquiryViewing(tx, inquiryId!, parsed.value));
    if (done.kind !== 'ok') throw new Error(`${rec.code} 看屋時間寫入失敗：${done.kind}`);
    record(ctx, `看屋時間：${rec.code}`, done.change !== 'none');
  }
  // 規格的狀態：已聯絡與已結束由刊登者手動設定（看屋時間設定時已是已聯絡）。已擬約由擬約帶入
  if (rec.status === 'closed' || (rec.status === 'contacted' && !('viewing' in rec && rec.viewing))) {
    await withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, (tx) => setInquiryStatus(tx, inquiryId!, rec.status as 'closed' | 'contacted'));
  }
}
