// 刊登者讀與處理詢問（#761）。全部在刊登者組織的交易內，RLS 隔離。
import type { OrgTx } from '../pg/with-tx';

export type InquiryStatus = 'new' | 'contacted' | 'drafted' | 'closed';

export interface Inquiry {
  id: string;
  listing_id: string;
  listing_title: string;
  property_id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  viewing_note: string | null;
  message: string | null;
  /** 刊登者記下的看屋時間與會合地點（#869）。兩者一起有值或一起是 null。 */
  viewing_at: string | null;
  viewing_place: string | null;
  status: InquiryStatus;
  contract_id: string | null;
  contact_purged_at: string | null;
  created_at: string;
}

const SELECT = `SELECT i.id, i.listing_id, l.title AS listing_title, l.property_id, i.name, i.phone, i.email, i.viewing_note, i.message,
  i.viewing_at, i.viewing_place, i.status, i.contract_id, i.contact_purged_at, i.created_at
  FROM org.listing_inquiries i JOIN org.listings l ON l.org_id = i.org_id AND l.id = i.listing_id`;

type Row = Omit<Inquiry, 'created_at' | 'contact_purged_at' | 'viewing_at'> & { created_at: Date | string; contact_purged_at: Date | string | null; viewing_at: Date | string | null };

const toIso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

const toInquiry = (r: Row): Inquiry => ({
  ...r,
  created_at: new Date(r.created_at).toISOString(),
  contact_purged_at: toIso(r.contact_purged_at),
  viewing_at: toIso(r.viewing_at),
});

export async function listInquiries(tx: OrgTx): Promise<Inquiry[]> {
  const { rows } = await tx.query<Row>(`${SELECT} ORDER BY i.created_at DESC, i.id DESC LIMIT 500`);
  return rows.map(toInquiry);
}

export async function getInquiry(tx: OrgTx, id: string): Promise<Inquiry | null> {
  const { rows } = await tx.query<Row>(`${SELECT} WHERE i.id = $1`, [id]);
  return rows[0] ? toInquiry(rows[0]) : null;
}

/** 刊登者手動改的狀態只有已聯絡與已結束。已擬約由擬約時寫入（#762）。 */
export const MANUAL_STATUSES = ['contacted', 'closed'] as const;
export type ManualStatus = (typeof MANUAL_STATUSES)[number];

export function isManualStatus(value: unknown): value is ManualStatus {
  return (MANUAL_STATUSES as readonly unknown[]).includes(value);
}

/** 條件和 status-rule.ts 的 manualStatusBlock 相同，在寫入當下再擋一次（同時有人改時）。沒有寫入時回 false。 */
export async function setInquiryStatus(tx: OrgTx, id: string, status: ManualStatus): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.listing_inquiries SET status = $2
      WHERE id = $1 AND status IN ('new', 'contacted') AND contact_purged_at IS NULL AND ($2 <> 'contacted' OR status = 'new')
      RETURNING id`,
    [id, status],
  );
  return rows.length > 0;
}

export interface InquiryDraftFacts {
  propertyId: string;
  name: string;
  email: string;
  /** 承租人的手機，帶入租約的承租人聯絡電話（ADR-0108 決議 3）。 */
  phone: string | null;
  /** 刊登的租金、押金與可入住日，帶入合約的租金、押金與起租日。 */
  rent: number;
  deposit: number;
  availableFrom: string | null;
}

/** 擬約用的資料。詢問不存在、聯絡資料已刪除、已擬約時回 null。 */
export async function inquiryForDraft(tx: OrgTx, id: string): Promise<InquiryDraftFacts | null> {
  const { rows } = await tx.query<{
    property_id: string; name: string | null; email: string | null; phone: string | null; status: InquiryStatus; contact_purged_at: unknown;
    rent: number; deposit: number; available_from: string | null;
  }>(
    `SELECT l.property_id, i.name, i.email, i.phone, i.status, i.contact_purged_at, l.rent, l.deposit, to_char(l.available_from, 'YYYY-MM-DD') AS available_from
       FROM org.listing_inquiries i JOIN org.listings l ON l.org_id = i.org_id AND l.id = i.listing_id WHERE i.id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r || r.status === 'drafted' || r.contact_purged_at !== null || !r.name || !r.email) return null;
  return { propertyId: r.property_id, name: r.name, email: r.email, phone: r.phone, rent: r.rent, deposit: r.deposit, availableFrom: r.available_from };
}

/** 從這筆詢問擬約後呼叫：狀態變成已擬約，記下合約。 */
export async function markInquiryDrafted(tx: OrgTx, id: string, contractId: string): Promise<void> {
  await tx.query(`UPDATE org.listing_inquiries SET status = 'drafted', contract_id = $2 WHERE id = $1`, [id, contractId]);
}
