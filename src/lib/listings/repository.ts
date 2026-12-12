// 刊登的讀寫（#760，ADR-0101）。全部在刊登者組織的交易內，RLS 隔離。
// 發布快照由資料庫觸發器同步（db/migrations/0270_listings.sql），這裡不直接寫 control.published_listings。
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { Property } from '../types';
import { listingAreaOf } from './address';
import type { ListingInput } from './input';

export type ListingStatus = 'draft' | 'published' | 'unlisted';
export type UnlistReason = 'manual' | 'case_signing';

export interface Listing extends ListingInput {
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
  published_at: string | null;
  unlisted_at: string | null;
  unlisted_reason: UnlistReason | null;
  created_at: string;
  updated_at: string;
}

/** 屋主自己刊登時，刊登頁的刊登者標示。業者刊登時改成業者名稱（ADR-0101 決議 5），開放業者刊登時再加。 */
export const OWNER_LISTER_LABEL = '屋主自租';

const COLUMNS = `id, property_id, rental_unit_id, status, title, description, rent, deposit, management_fee,
  to_char(available_from, 'YYYY-MM-DD') AS available_from, building_age, legal_use, city, district, public_address,
  property_type, size, equipment, lister_label, published_at, unlisted_at, unlisted_reason, created_at, updated_at`;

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
    equipment: property.equipment.map((e) => ({ name: e.name, quantity: e.quantity })),
  };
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
       available_from, building_age, legal_use, city, district, public_address, property_type, size, equipment, lister_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19)`,
    [
      id, orgId, property.id, property.rental_unit_id, input.title, input.description, input.rent, input.deposit, input.management_fee,
      input.available_from, input.building_age, input.legal_use, p.city, p.district, p.public_address, p.property_type, p.size,
      JSON.stringify(p.equipment), OWNER_LISTER_LABEL,
    ],
  );
  return id;
}

/** 修改刊登的內容，並重新帶入物件的欄位。刊登中的刊登修改後前台立即更新（觸發器同步快照）。 */
export async function updateListing(tx: OrgTx, listing: Listing, property: Property, input: ListingInput): Promise<void> {
  const p = fromProperty(property);
  await tx.query(
    `UPDATE org.listings SET title = $2, description = $3, rent = $4, deposit = $5, management_fee = $6, available_from = $7,
       building_age = $8, legal_use = $9, city = $10, district = $11, public_address = $12, property_type = $13, size = $14,
       equipment = $15::jsonb
     WHERE id = $1`,
    [
      listing.id, input.title, input.description, input.rent, input.deposit, input.management_fee, input.available_from,
      input.building_age, input.legal_use, p.city, p.district, p.public_address, p.property_type, p.size, JSON.stringify(p.equipment),
    ],
  );
}

/** 發布。同一個租賃單位已有刊登中的刊登時回 false（唯一索引擋下）。 */
export async function publishListing(tx: OrgTx, id: string): Promise<boolean> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.listings a JOIN org.listings b ON b.rental_unit_id = a.rental_unit_id
      WHERE a.id = $1 AND b.id <> a.id AND b.status = 'published'`,
    [id],
  );
  if (rows[0].n > 0) return false;
  await tx.query(
    `UPDATE org.listings SET status = 'published', published_at = now(), unlisted_at = NULL, unlisted_reason = NULL WHERE id = $1`,
    [id],
  );
  return true;
}

export async function unlistListing(tx: OrgTx, id: string, reason: UnlistReason): Promise<void> {
  await tx.query(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = $2 WHERE id = $1 AND status = 'published'`, [
    id,
    reason,
  ]);
}

/** 這個租賃單位的租賃案件送簽或生效時呼叫（ADR-0101 決議 7 第 1 項）。回下架的筆數。 */
export async function unlistForRentalUnit(tx: OrgTx, rentalUnitId: string, reason: UnlistReason): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = $2
      WHERE rental_unit_id = $1 AND status = 'published' RETURNING id`,
    [rentalUnitId, reason],
  );
  return rows.length;
}
