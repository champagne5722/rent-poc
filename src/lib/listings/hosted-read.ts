import type { OrgTx } from '../pg/with-tx';

// 屋主唯讀業者在自己物件上的刊登（#1024）。入口與條件在資料庫（migration 0331）：
// 判斷只有 registry.listing_viewer_is_owner 一個，列表與詳情都經過 registry.owner_visible_listings。
// 讀不到的一切情形（不是自己的單位、不相關的組織、草稿、不存在）都是空陣列或 null，不說原因。

export type HostedListingStatus = 'published' | 'unlisted';

/** 屋主看到的業者刊登：只有公開欄位，沒有案件、申請與組織的編號。 */
export interface HostedListing {
  id: string;
  status: HostedListingStatus;
  title: string;
  description: string;
  rent: number;
  deposit: number;
  managementFee: number;
  availableFrom: string | null;
  buildingAge: number | null;
  legalUse: string | null;
  city: string;
  district: string;
  publicAddress: string;
  propertyType: string;
  size: number | null;
  equipment: { name: string; quantity: number }[];
  listerLabel: string;
  publishedAt: string | null;
  unlistedAt: string | null;
  unlistedReason: string | null;
  sourceCaseKind: 'master_lease' | 'letting_mandate';
}

interface Row {
  id: string;
  status: HostedListingStatus;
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
  published_at: Date | string | null;
  unlisted_at: Date | string | null;
  unlisted_reason: string | null;
  source_case_kind: 'master_lease' | 'letting_mandate';
}

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

const COLUMNS = `id, status, title, description, rent, deposit, management_fee, to_char(available_from, 'YYYY-MM-DD') AS available_from,
  building_age, legal_use, city, district, public_address, property_type, size, equipment, lister_label, published_at, unlisted_at, unlisted_reason, source_case_kind`;

function toHosted(r: Row): HostedListing {
  return {
    id: r.id,
    status: r.status,
    title: r.title,
    description: r.description,
    rent: r.rent,
    deposit: r.deposit,
    managementFee: r.management_fee,
    availableFrom: r.available_from,
    buildingAge: r.building_age,
    legalUse: r.legal_use,
    city: r.city,
    district: r.district,
    publicAddress: r.public_address,
    propertyType: r.property_type,
    size: r.size,
    equipment: r.equipment,
    listerLabel: r.lister_label,
    publishedAt: iso(r.published_at),
    unlistedAt: iso(r.unlisted_at),
    unlistedReason: r.unlisted_reason,
    sourceCaseKind: r.source_case_kind,
  };
}

/** 誰能呼叫：已在 `inOrgTx` 內的屋主。新到舊。 */
export async function listHostedListings(tx: OrgTx, unitId: string): Promise<HostedListing[]> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM registry.owner_visible_listings($1, NULL) ORDER BY id DESC`, [unitId]);
  return rows.map(toHosted);
}

export async function getHostedListing(tx: OrgTx, unitId: string, id: string): Promise<HostedListing | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM registry.owner_visible_listings($1, $2)`, [unitId, id]);
  return rows[0] ? toHosted(rows[0]) : null;
}
