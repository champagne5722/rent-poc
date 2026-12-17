import type { OrgTx } from '@/lib/pg/with-tx';
import type { MovableRepair } from '@/lib/repairs';

// 屋主讀管理方資料區裡連到自己動產的紀錄（#521）。只讀，入口與條件在資料庫（migration 0323）。
// 讀不到的一切情形（不是自己的動產、委託結束、沒有紀錄）都是空陣列，不說原因。
// 自己主辦的案件，紀錄在自己的資料區，由 listRepairsOfMovable 讀，不在這裡。

export async function hostedMovableRepairs(tx: OrgTx, movableId: string): Promise<MovableRepair[]> {
  const { rows } = await tx.query<{ reported_on: string; location: string; description: string; state: MovableRepair['state']; completed_on: string | null }>(
    `SELECT to_char(reported_on, 'YYYY-MM-DD') AS reported_on, location, description, state, to_char(completed_on, 'YYYY-MM-DD') AS completed_on
       FROM registry.hosted_movable_repairs($1)`,
    [movableId],
  );
  return rows.map((r) => ({ reportedOn: r.reported_on, location: r.location, description: r.description, state: r.state, completedOn: r.completed_on }));
}

/** 一件動產在已確認的點交紀錄裡的那一列。 */
export interface MovableInspection {
  kind: 'move_in' | 'move_out';
  inspectedOn: string;
  state: string;
  condition: string;
  note: string;
}

export async function hostedMovableInspections(tx: OrgTx, movableId: string): Promise<MovableInspection[]> {
  const { rows } = await tx.query<{ kind: MovableInspection['kind']; inspected_on: string; state: string; condition: string; note: string }>(
    `SELECT kind, to_char(inspected_on, 'YYYY-MM-DD') AS inspected_on, state, condition, note FROM registry.hosted_movable_inspections($1)`,
    [movableId],
  );
  return rows.map(({ inspected_on: inspectedOn, ...row }) => ({ ...row, inspectedOn }));
}
