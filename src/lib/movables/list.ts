import type { OrgTx } from '@/lib/pg/with-tx';
import type { MovableCategoryNature, MovableRetireReason, MovableStatus } from '@/lib/types';

// 資產列表用的動產列（#912）：目前組織的全部動產，含不再使用的，一次查詢。
// 持有人與歸屬待確認不在這裡，由資產清冊（inventory.ts 的 listAssets）提供。

export interface MovableListRow {
  id: string;
  name: string | null;
  quantity: number;
  status: MovableStatus;
  retiredOn: string | null;
  retiredReason: MovableRetireReason | null;
  rentalUnitId: string | null;
  locationNote: string | null;
  kindName: string;
  categoryName: string;
  nature: MovableCategoryNature;
}

export async function listMovableRows(tx: OrgTx): Promise<MovableListRow[]> {
  const { rows } = await tx.query<{
    id: string;
    name: string | null;
    quantity: number;
    status: MovableStatus;
    retired_on: string | null;
    retired_reason: MovableRetireReason | null;
    rental_unit_id: string | null;
    location_note: string | null;
    kind_name: string;
    category_name: string;
    nature: MovableCategoryNature;
  }>(
    `SELECT m.id, m.name, m.quantity, m.status, to_char(m.retired_on, 'YYYY-MM-DD') AS retired_on, m.retired_reason,
            m.rental_unit_id, m.location_note, v.name AS kind_name, c.name AS category_name, c.nature
       FROM org.movables m
       JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
       JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
      ORDER BY m.id`,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    quantity: r.quantity,
    status: r.status,
    retiredOn: r.retired_on,
    retiredReason: r.retired_reason,
    rentalUnitId: r.rental_unit_id,
    locationNote: r.location_note,
    kindName: r.kind_name,
    categoryName: r.category_name,
    nature: r.nature,
  }));
}
