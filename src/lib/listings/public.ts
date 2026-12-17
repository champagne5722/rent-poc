// 前台讀的刊登（#760，#570 定案）。只讀 control.published_listings，用沒有組織脈絡的 control 交易。
// 這裡的欄位就是前台能看到的全部，不得加入組織、物件、租賃單位的編號、完整地址與刊登者標的位置。
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { normalizeAreaName } from './address';
import { LISTING_PHOTO_SIZES } from './photo-request';

export interface PublishedListing {
  id: string;
  title: string;
  description: string;
  rent: number;
  deposit: number;
  management_fee: number;
  available_from: string | null;
  building_age: number | null;
  legal_use: string | null;
  city: string;
  district: string;
  public_address: string;
  property_type: string;
  size: number | null;
  equipment: { name: string; quantity: number }[];
  lister_label: string;
  published_at: string;
  /** 大概位置（ADR-0109）：刊登者標的位置在以它為圓心、半徑 200 公尺的圓內。刊登沒有標位置時兩欄都是 null */
  approx_lat: number | null;
  approx_lng: number | null;
  /** 封面照片的編號。沒有照片時是 null */
  cover_photo_id: string | null;
}

/** 單筆租屋：另外帶全部照片的編號，依順序，第一張是封面。列表不帶，避免送出用不到的資料。 */
export interface PublishedListingDetail extends PublishedListing {
  photo_ids: string[];
}

export interface ListingSearch {
  city?: string;
  district?: string;
  rentMax?: number;
  propertyType?: string;
}

const PHOTOS = `SELECT p.photo_id FROM control.published_listing_photos p
  WHERE p.listing_id = published_listings.listing_id ORDER BY p.position, p.photo_id`;

const COLUMNS = `listing_id AS id, title, description, rent, deposit, management_fee,
  to_char(available_from, 'YYYY-MM-DD') AS available_from, building_age, legal_use, city, district, public_address,
  property_type, size, equipment, lister_label, published_at, approx_lat, approx_lng,
  (${PHOTOS} LIMIT 1) AS cover_photo_id`;

type Row = Omit<PublishedListing, 'published_at'> & { published_at: Date | string };

const toPublished = <T extends Row>(r: T) => ({ ...r, published_at: new Date(r.published_at).toISOString() });

export const SEARCH_LIMIT = 60;

export async function searchPublishedListings(search: ListingSearch): Promise<PublishedListing[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (search.city) {
    params.push(normalizeAreaName(search.city));
    where.push(`city = $${params.length}`);
  }
  if (search.district) {
    params.push(normalizeAreaName(search.district));
    where.push(`district = $${params.length}`);
  }
  if (search.rentMax !== undefined) {
    params.push(search.rentMax);
    where.push(`rent <= $${params.length}`);
  }
  if (search.propertyType) {
    params.push(search.propertyType);
    where.push(`property_type = $${params.length}`);
  }
  const sql = `SELECT ${COLUMNS} FROM control.published_listings ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY published_at DESC, listing_id DESC LIMIT ${SEARCH_LIMIT}`;
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<Row>(sql, params)).rows.map(toPublished));
}

/** 單筆。格式錯誤、不存在、已下架都回 null，呼叫端給相同的回應（ADR-0028）。 */
export async function getPublishedListing(id: string): Promise<PublishedListingDetail | null> {
  if (!isUlid(id)) return null;
  return withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<Row & { photo_ids: string[] }>(`SELECT ${COLUMNS}, ARRAY(${PHOTOS}) AS photo_ids FROM control.published_listings WHERE listing_id = $1`, [id]);
    return rows[0] ? toPublished(rows[0]) : null;
  });
}

/** 前台圖片的檔案位置，只給伺服端讀檔。尺寸不對、格式錯誤、不存在、已移除與已下架都回 null。 */
export async function findPublishedPhotoFile(photoId: string, size: string): Promise<{ objectKey: string; sha256: string } | null> {
  if (!isUlid(photoId) || !(LISTING_PHOTO_SIZES as string[]).includes(size)) return null;
  return withTx({ kind: 'control' }, async (tx) => {
    const { rows } = await tx.query<{ object_key: string; sha256: string }>('SELECT * FROM org.published_listing_photo_file($1, $2)', [photoId, size]);
    return rows[0] ? { objectKey: rows[0].object_key, sha256: rows[0].sha256 } : null;
  });
}
