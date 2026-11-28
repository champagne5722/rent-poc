import type { OrgTx } from '../pg/with-tx';
import type { OwnershipRosterReview, OwnershipRosterRowView, PropertyOwnershipRoster } from '../types';
import type { OwnershipType } from './roster';

// 所有權部的讀取（MIL-223，migration 0092）。資料庫函式的薄包裝，誰能讀與回什麼寫在 0092 的函式註解。
// 寫入只發生在 registry.decide_ownership_check 內部，這裡沒有寫入函式。

interface RawRosterRow {
  ownership_type: OwnershipType;
  printed_on: string | null;
  recorded: boolean;
  row_count: number;
  row_no: number;
  registration_seq: string | null;
  holder_masked: string;
  share_num: number;
  share_den: number;
  share_presumed: boolean;
  is_mine: boolean;
}

/**
 * 物件的所有權部。組織脈絡（org，或營運者進入的組織）。
 * 回 null 的情況對外相同：物件不存在、別的組織的物件、物件的核對還沒通過、呼叫者在這個物件上沒有已核對的節點
 * （例如只有營運資料列的代管業者）。呼叫端不得區分這些情況。
 * 沒有所有權部的已核對物件回「單獨所有，未記錄」。
 */
export async function getPropertyRoster(tx: OrgTx, propertyId: string): Promise<PropertyOwnershipRoster | null> {
  const { rows: props } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
  if (!props[0]) return null;
  const { rows } = await tx.query<RawRosterRow>(
    `SELECT ownership_type, printed_on::text AS printed_on, recorded, row_count, row_no, registration_seq, holder_masked,
            share_num, share_den, share_presumed, is_mine
       FROM registry.get_ownership_roster($1) ORDER BY row_no`,
    [props[0].rental_unit_id],
  );
  if (rows.length === 0) return null;
  const first = rows[0];
  return {
    ownership_type: first.ownership_type,
    printed_on: first.printed_on,
    recorded: first.recorded,
    row_count: rows.length,
    rows: rows.map(
      (r): OwnershipRosterRowView => ({
        row_no: r.row_no,
        registration_seq: r.registration_seq,
        holder_masked: r.holder_masked,
        share_num: r.share_num,
        share_den: r.share_den,
        share_presumed: r.share_presumed,
        is_mine: r.is_mine,
      }),
    ),
  };
}

/** 審核項目的所有權部（已記錄的，或被個案擋住時的草稿）。平台組織的 operator 脈絡。沒有回 null。 */
export async function getRosterForReview(tx: OrgTx, itemId: string): Promise<OwnershipRosterReview | null> {
  const { rows } = await tx.query<{ r: OwnershipRosterReview | null }>('SELECT registry.ownership_roster_for_item($1) AS r', [itemId]);
  return rows[0]?.r ?? null;
}
