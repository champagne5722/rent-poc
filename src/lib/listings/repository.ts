// 刊登的讀寫（#760，ADR-0101）。全部在刊登者組織的交易內，RLS 隔離。
// 發布快照由資料庫觸發器同步（db/migrations/0130_listings.sql），這裡不直接寫 control.published_listings。
import { assertClock, dbNow } from '../pg/clock';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { Property } from '../types';
import { listingAreaOf } from './address';
import type { ListingInput } from './input';
import { equipmentByUnit } from '../movables/equipment';
import { notify } from '../notifications/notify';

export type ListingStatus = 'draft' | 'published' | 'unlisted';
export type UnlistReason = 'manual' | 'case_signing' | 'property_changed' | 'case_ended' | 'whole_unit_sublet' | 'sublet_unit_sublet' | 'case_handed_over';

export interface Listing extends Omit<ListingInput, 'location'> {
  id: string;
  property_id: string;
  rental_unit_id: string;
  status: ListingStatus;
  city: string;
  district: string;
  public_address: string;
  property_type: string;
  size: number | null;
  equipment: { name: string; quantity: number }[];
  lister_label: string;
  /** 刊登者標的位置。兩欄同時有值或同時沒有。不得放進前台讀的資料 */
  marked_lat: number | null;
  marked_lng: number | null;
  /** 照片編號，依順序，第一張是封面 */
  photo_ids: string[];
  published_at: string | null;
  unlisted_at: string | null;
  unlisted_reason: UnlistReason | null;
  created_at: string;
  updated_at: string;
}

/** 屋主自己刊登時，刊登頁的刊登者標示。業者刊登時是業者名稱（ADR-0101 決議 5），發布時寫入。 */
export const OWNER_LISTER_LABEL = '屋主自租';

const COLUMNS = `id, property_id, rental_unit_id, status, title, description, rent, deposit, management_fee,
  to_char(available_from, 'YYYY-MM-DD') AS available_from, building_age, legal_use, city, district, public_address,
  property_type, size, equipment, lister_label, marked_lat, marked_lng, published_at, unlisted_at, unlisted_reason, created_at, updated_at,
  ARRAY(SELECT p.id FROM org.listing_photos p WHERE p.org_id = listings.org_id AND p.listing_id = listings.id ORDER BY p.position, p.id) AS photo_ids`;

type Row = Omit<Listing, 'published_at' | 'unlisted_at' | 'created_at' | 'updated_at'> & {
  published_at: Date | string | null;
  unlisted_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

function toListing(row: Row): Listing {
  return {
    ...row,
    published_at: iso(row.published_at),
    unlisted_at: iso(row.unlisted_at),
    created_at: iso(row.created_at)!,
    updated_at: iso(row.updated_at)!,
  };
}

export class ListingAddressUnparsable extends Error {
  constructor() {
    super('物件地址讀不到縣市與鄉鎮市區');
  }
}

/** 從物件帶出的欄位（ADR-0101 決議 6 第一類）。 */
function fromProperty(property: Property) {
  const area = listingAreaOf(property.address);
  if (!area) throw new ListingAddressUnparsable();
  return {
    city: area.city,
    district: area.district,
    public_address: area.publicAddress,
    property_type: property.type,
    size: property.size,
    // 物件的設備清單是讀取時由動產推導的（movables/equipment.ts），刊登存快照
    equipment: property.equipment.map((e) => ({ name: e.name, quantity: e.quantity })),
  };
}

/** 物件修改後，刊登跟著物件更新的結果。 */
export interface ListingSyncResult {
  /** 公開欄位已更新的刊登數量 */
  updated: number;
  /** 因地址讀不到縣市與鄉鎮市區而自動下架的刊登 */
  unlisted: { id: string; title: string }[];
}

export const LISTING_UNLISTED_NOTICE_KIND = 'listing.unlisted';

/**
 * 物件修改後，把物件帶出的欄位同步到這個物件的所有刊登（條例第 13 條第 1 項：廣告內容必須與事實相符）。
 * 必須在修改物件的同一個交易呼叫。刊登中的刊登由觸發器同步到發布快照，前台立即更新。
 * 草稿與已下架的刊登也更新，之後發布時不會帶出舊的內容。
 * 縣市、行政區或路段改變時，刊登者標的位置清空：舊位置可能與新地址不符（#818）。刊登維持原狀態，只是不上地圖。
 * 地址讀不到縣市與鄉鎮市區時不擋物件儲存：刊登中的刊登下架（property_changed），並寫站內通知給組織。
 */
export async function syncListingsWithProperty(tx: OrgTx, property: Property): Promise<ListingSyncResult> {
  const area = listingAreaOf(property.address);
  if (!area) {
    const { rows } = await tx.query<{ id: string; title: string }>(
      `UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'property_changed'
        WHERE property_id = $1 AND status = 'published'
        RETURNING id, title`,
      [property.id],
    );
    for (const row of rows) {
      await notify(tx, {
        kind: LISTING_UNLISTED_NOTICE_KIND,
        title: `刊登「${row.title}」已自動下架`,
        body: `物件「${property.name}」的地址讀不到縣市與鄉鎮市區，前台租屋頁已不顯示這筆刊登。修正物件地址後，得再發布。`,
        linkPath: `/properties/${property.id}`,
      });
    }
    return { updated: 0, unlisted: rows };
  }
  const p = fromProperty(property);
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.listings SET city = $2, district = $3, public_address = $4, property_type = $5, size = $6, equipment = $7::jsonb,
       marked_lat = CASE WHEN public_address = $4 THEN marked_lat END, marked_lng = CASE WHEN public_address = $4 THEN marked_lng END
      WHERE property_id = $1
        AND (city, district, public_address, property_type, size, equipment)
            IS DISTINCT FROM ($2, $3, $4, $5, $6::double precision, $7::jsonb)
      RETURNING id`,
    [property.id, p.city, p.district, p.public_address, p.property_type, p.size, JSON.stringify(p.equipment)],
  );
  return { updated: rows.length, unlisted: [] };
}

export async function getListing(tx: OrgTx, id: string): Promise<Listing | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.listings WHERE id = $1`, [id]);
  return rows[0] ? toListing(rows[0]) : null;
}

/** 物件最近的一筆刊登（新到舊）。沒有時回 null。 */
export async function getLatestListingForProperty(tx: OrgTx, propertyId: string): Promise<Listing | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.listings WHERE property_id = $1 ORDER BY id DESC LIMIT 1`, [propertyId]);
  return rows[0] ? toListing(rows[0]) : null;
}

export async function createListing(tx: OrgTx, orgId: string, property: Property, input: ListingInput): Promise<string> {
  const p = fromProperty(property);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, description, rent, deposit, management_fee,
       available_from, building_age, legal_use, city, district, public_address, property_type, size, equipment, lister_label,
       marked_lat, marked_lng)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21)`,
    [
      id, orgId, property.id, property.rental_unit_id, input.title, input.description, input.rent, input.deposit, input.management_fee,
      input.available_from, input.building_age, input.legal_use, p.city, p.district, p.public_address, p.property_type, p.size,
      JSON.stringify(p.equipment), OWNER_LISTER_LABEL, input.location?.lat ?? null, input.location?.lng ?? null,
    ],
  );
  return id;
}

/** 修改刊登的內容，並重新帶入物件的欄位。沒有帶位置時保留原本標的位置。刊登中的刊登修改後前台立即更新（觸發器同步快照）。 */
export async function updateListing(tx: OrgTx, listing: Listing, property: Property, input: ListingInput): Promise<void> {
  const p = fromProperty(property);
  await tx.query(
    `UPDATE org.listings SET title = $2, description = $3, rent = $4, deposit = $5, management_fee = $6, available_from = $7,
       building_age = $8, legal_use = $9, city = $10, district = $11, public_address = $12, property_type = $13, size = $14,
       equipment = $15::jsonb,
       marked_lat = CASE WHEN $16 THEN $17::double precision ELSE marked_lat END,
       marked_lng = CASE WHEN $16 THEN $18::double precision ELSE marked_lng END
     WHERE id = $1`,
    [
      listing.id, input.title, input.description, input.rent, input.deposit, input.management_fee, input.available_from,
      input.building_age, input.legal_use, p.city, p.district, p.public_address, p.property_type, p.size, JSON.stringify(p.equipment),
      input.location !== undefined, input.location?.lat ?? null, input.location?.lng ?? null,
    ],
  );
}

/**
 * 發布，並帶入租賃單位裡使用中的動產當設備快照。同一個租賃單位已有刊登中的刊登時回 false。判斷交給唯一索引，不先查再寫：兩個並行請求先查都會通過，
 * 後到的才被索引擋下。用 savepoint 接住唯一鍵違反（23505），交易不因此中止。
 */
export interface ListingBasis {
  /** 業者憑哪一件案件刊登。屋主自己刊登是 null。案件結束時資料庫依它下架。 */
  sourceCaseId: string | null;
  /** 業者名稱。屋主自己刊登是 null。 */
  listerLabel: string | null;
  /** 經紀業者指定的經紀人。確認時間記發布的時間。 */
  brokerEmploymentId: string | null;
}

export async function publishListing(tx: OrgTx, id: string, basis: ListingBasis, at?: Date): Promise<boolean> {
  // 發布時間與經紀人確認時間有法律效果（#856，ADR-0115）。沒帶時間時由資料庫取（網站的請求不帶）；
  // 帶了就要過時間檢查：網站的身分只收資料庫時間前後 5 分鐘內，種子的身分放行並記在稽核鏈
  const now = at ?? (await dbNow(tx));
  await assertClock(tx, 'listing.publish', now);
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.listings WHERE id = $1', [id]);
  const unitId = rows[0]?.rental_unit_id;
  const equipment = unitId ? ((await equipmentByUnit(tx, [unitId])).get(unitId) ?? []) : [];
  await tx.query('SAVEPOINT publish_listing');
  try {
    await tx.query(
      `UPDATE org.listings SET status = 'published', published_at = $2, unlisted_at = NULL, unlisted_reason = NULL,
              source_case_id = $3, lister_label = $4, broker_employment_id = $5, broker_confirmed_at = CASE WHEN $5::text IS NULL THEN NULL ELSE $2::timestamptz END, equipment = $6::jsonb
        WHERE id = $1`,
      [id, now.toISOString(), basis.sourceCaseId, basis.listerLabel ?? OWNER_LISTER_LABEL, basis.brokerEmploymentId, JSON.stringify(equipment)],
    );
  } catch (error) {
    if ((error as { code?: unknown }).code !== '23505') throw error;
    await tx.query('ROLLBACK TO SAVEPOINT publish_listing');
    return false;
  }
  await tx.query('RELEASE SAVEPOINT publish_listing');
  return true;
}

export async function unlistListing(tx: OrgTx, id: string, reason: UnlistReason): Promise<void> {
  await tx.query(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = $2 WHERE id = $1 AND status = 'published'`, [
    id,
    reason,
  ]);
}
