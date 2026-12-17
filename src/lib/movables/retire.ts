import { appendAudit } from '@/lib/audit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { isUlid, newUlid } from '@/lib/pg/ulid';
import type { Movable, MovableRetireReason } from '@/lib/types';
import { syncPublishedEquipment } from '@/lib/listings/equipment-sync';
import { todayOf, type WriteClock } from './clock';
import { copyHoldings } from './holdings';
import { createMovable, getMovable, movableUnitFailure, type MovableFailure, type MovableFields } from './repository';

// 動產的標記不再使用、拆分與汰換（#512，規格 #461）。
// 一件動產只有一部分要處理時，先拆成兩筆，再處理拆出來的那一筆。全部在呼叫端的同一個交易，中途失敗整體還原。
// 不受位置的閘擋下：物件已封存或所有權已變更時，搬走的東西仍然標得掉。

/** 報廢、移出、登錄錯誤。汰換走 replaceMovable，新的才會記下它取代了誰。 */
export type DirectRetireReason = Exclude<MovableRetireReason, 'replaced'>;

export interface RetireInput {
  reason: DirectRetireReason;
  /** 要處理的件數。沒給是整筆。性質是服務的動產沒有件數，忽略。 */
  quantity?: number;
  /** 標記登錄錯誤必須明確確認：這個動作無法復原。 */
  confirmed?: boolean;
}

export type RetireFailure = 'not_found' | 'retired' | 'invalid_reason' | 'confirmation_required' | 'invalid_quantity' | 'quantity_exceeds';

export type RetireResult =
  /** retired 是不再使用的那一筆。remaining 是拆分後仍使用中的原本那一筆，整筆處理時是 null。 */
  | { ok: true; retired: Movable; remaining: Movable | null }
  | { ok: false; reason: RetireFailure };

const DIRECT_REASONS: readonly DirectRetireReason[] = ['scrapped', 'removed_out', 'entry_error'];

type Target = { ok: true; movable: Movable; quantity: number } | { ok: false; reason: 'not_found' | 'retired' | 'invalid_quantity' | 'quantity_exceeds' };

/** 鎖住要處理的動產並算出件數。鎖住之後再讀，兩個人同時處理同一筆時，後到的看到先到的結果。 */
async function lockTarget(tx: OrgTx, id: string, quantity: number | undefined): Promise<Target> {
  if (!isUlid(id)) return { ok: false, reason: 'not_found' };
  await tx.query('SELECT 1 FROM org.movables WHERE id = $1 FOR UPDATE', [id]);
  const movable = await getMovable(tx, id);
  if (!movable) return { ok: false, reason: 'not_found' };
  if (movable.status === 'retired') return { ok: false, reason: 'retired' };
  if (quantity === undefined || movable.category_nature === 'service') return { ok: true, movable, quantity: movable.quantity };
  if (!Number.isInteger(quantity) || quantity < 1) return { ok: false, reason: 'invalid_quantity' };
  if (quantity > movable.quantity) return { ok: false, reason: 'quantity_exceeds' };
  return { ok: true, movable, quantity };
}

/**
 * 件數小於數量時拆成兩筆，回傳要處理的那一筆的編號。件數等於數量時不拆。
 * 拆出的那一筆：種類、名稱、狀況、取得日期與位置和原本相同，複製有效的持有關係，起日是今天。照片留在原本那一筆。
 */
async function splitOff(tx: OrgTx, movable: Movable, quantity: number, clock: WriteClock): Promise<string> {
  if (quantity === movable.quantity) return movable.id;
  const id = newUlid();
  await tx.query('UPDATE org.movables SET quantity = quantity - $2 WHERE id = $1', [movable.id, quantity]);
  await tx.query(
    `INSERT INTO org.movables (id, org_id, kind_id, name, quantity, condition_note, acquired_on, rental_unit_id, location_note, split_from_id)
     SELECT $2, m.org_id, m.kind_id, m.name, $3, m.condition_note, m.acquired_on, m.rental_unit_id, m.location_note, m.id
       FROM org.movables m WHERE m.id = $1`,
    [movable.id, id, quantity],
  );
  await copyHoldings(tx, movable.id, id, clock);
  await appendAudit(tx, { action: 'movable.split', object: { type: 'movable', id: movable.id }, payload: { split_id: id } });
  return id;
}

async function markRetired(tx: OrgTx, id: string, reason: MovableRetireReason, clock: WriteClock): Promise<void> {
  await tx.query(`UPDATE org.movables SET status = 'retired', retired_reason = $2, retired_on = $3::date WHERE id = $1`, [id, reason, await todayOf(tx, clock)]);
}

async function mustGet(tx: OrgTx, id: string): Promise<Movable> {
  const movable = await getMovable(tx, id);
  if (!movable) throw new Error('剛處理的動產讀不到');
  return movable;
}

/** 標記不再使用：報廢、移出或登錄錯誤。不得恢復，要恢復就登記新的。持有關係不結束，保留歷史。 */
export async function retireMovable(tx: OrgTx, id: string, input: RetireInput, clock: WriteClock = {}): Promise<RetireResult> {
  if (!DIRECT_REASONS.includes(input.reason)) return { ok: false, reason: 'invalid_reason' };
  if (input.reason === 'entry_error' && input.confirmed !== true) return { ok: false, reason: 'confirmation_required' };
  const target = await lockTarget(tx, id, input.quantity);
  if (!target.ok) return target;
  const retiredId = await splitOff(tx, target.movable, target.quantity, clock);
  await markRetired(tx, retiredId, input.reason, clock);
  await syncPublishedEquipment(tx, [target.movable.rental_unit_id]);
  await appendAudit(tx, { action: 'movable.retire', object: { type: 'movable', id: retiredId }, payload: { reason: input.reason } });
  return { ok: true, retired: await mustGet(tx, retiredId), remaining: retiredId === id ? null : await mustGet(tx, id) };
}

/** 汰換的新動產：當場登記一筆，或選一筆已存在的使用中動產。 */
export type Replacement =
  /** 沒給的種類與位置沿用舊的。舊的位置已經不能再放新東西時，新的登記成沒有位置。 */
  | ({ kind: 'register'; kindId?: string } & MovableFields)
  | { kind: 'existing'; movableId: string };

export interface ReplaceInput {
  quantity?: number;
  replacement: Replacement;
}

export type ReplaceFailure =
  | Exclude<RetireFailure, 'invalid_reason' | 'confirmation_required'>
  | MovableFailure
  /** 選的動產不存在、不是目前組織的、不再使用，或就是要汰換的那一筆。 */
  | 'replacement_not_found'
  /** 選的動產已經取代過別的動產。 */
  | 'replacement_taken';

export type ReplaceResult = { ok: true; retired: Movable; remaining: Movable | null; replacement: Movable } | { ok: false; reason: ReplaceFailure };

/**
 * 汰換：舊的標成不再使用、原因汰換，新的記下它取代了哪一筆。
 * 當場登記的新動產複製舊的持有關係，起日是今天。選已存在的動產時，不改它的持有。
 */
export async function replaceMovable(tx: OrgTx, id: string, input: ReplaceInput, clock: WriteClock = {}): Promise<ReplaceResult> {
  const { replacement } = input;
  const target = await lockTarget(tx, id, input.quantity);
  if (!target.ok) return target;
  const old = target.movable;

  // 失敗的原因在任何寫入之前查完，回失敗時交易裡沒有留下一半的結果
  if (replacement.kind === 'existing') {
    if (!isUlid(replacement.movableId) || replacement.movableId === id) return { ok: false, reason: 'replacement_not_found' };
    await tx.query('SELECT 1 FROM org.movables WHERE id = $1 FOR UPDATE', [replacement.movableId]);
    const found = await getMovable(tx, replacement.movableId);
    if (!found || found.status !== 'in_use') return { ok: false, reason: 'replacement_not_found' };
    if (found.replaces_id !== null) return { ok: false, reason: 'replacement_taken' };
  }

  await tx.query('SAVEPOINT replace_movable');
  const retiredId = await splitOff(tx, old, target.quantity, clock);
  await markRetired(tx, retiredId, 'replaced', clock);
  let replacementId: string;
  if (replacement.kind === 'existing') {
    replacementId = replacement.movableId;
    await tx.query('UPDATE org.movables SET replaces_id = $2 WHERE id = $1', [replacementId, retiredId]);
  } else {
    const { kind: _kind, kindId, ...fields } = replacement;
    void _kind;
    const inherited = old.rental_unit_id !== null && (await movableUnitFailure(tx, old.rental_unit_id)) === null ? old.rental_unit_id : null;
    const created = await createMovable(
      tx,
      {
        quantity: target.quantity,
        ...fields,
        kindId: kindId ?? old.kind_id,
        rentalUnitId: fields.rentalUnitId === undefined ? inherited : fields.rentalUnitId,
        locationNote: fields.locationNote === undefined ? old.location_note : fields.locationNote,
      },
      { replacesId: retiredId },
      clock,
    );
    if (!created.ok) {
      await tx.query('ROLLBACK TO SAVEPOINT replace_movable');
      return created;
    }
    replacementId = created.movable.id;
    await copyHoldings(tx, retiredId, replacementId, clock);
  }
  await tx.query('RELEASE SAVEPOINT replace_movable');
  await syncPublishedEquipment(tx, [old.rental_unit_id]);
  await appendAudit(tx, { action: 'movable.replace', object: { type: 'movable', id: retiredId }, payload: { replacement_id: replacementId } });
  return {
    ok: true,
    retired: await mustGet(tx, retiredId),
    remaining: retiredId === id ? null : await mustGet(tx, id),
    replacement: await mustGet(tx, replacementId),
  };
}

/** 一件動產的接續：沿取代關係往前的所有舊編號（近的在前），與現在使用中的那一件。找不到現在的那一件時是 null。 */
export interface MovableLineage {
  replaced: string[];
  currentId: string | null;
}

/** 讀接續關係。動產不存在或不是目前組織的，回 null。 */
export async function movableLineage(tx: OrgTx, id: string): Promise<MovableLineage | null> {
  if (!isUlid(id)) return null;
  const { rows } = await tx.query<{ replaced: string[]; current_id: string | null }>(
    'SELECT org.movable_ancestors(m.id) AS replaced, org.movable_current(m.id) AS current_id FROM org.movables m WHERE m.id = $1',
    [id],
  );
  return rows[0] ? { replaced: rows[0].replaced, currentId: rows[0].current_id } : null;
}
