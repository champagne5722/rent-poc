import { appendAudit } from '@/lib/audit';
import type { OrgTx } from '@/lib/pg/with-tx';
import { isUlid, newUlid } from '@/lib/pg/ulid';
import { todayOf, type WriteClock } from './clock';

// 動產的持有關係（#511，規格 #461）。只增不改：「修改持有」的實際動作是結束舊的、新增新的。
// 四種方式的規則只有資料庫的 registry.holding_set_problem 一份，物件的持有關係（#465）之後也呼叫它。
// 這裡先問它一次，回具體的原因。資料庫在交易結束時再檢查一次。

/** 持有的方式：單獨所有、分別共有、公同共有、信託。 */
export const HOLDING_MODES = ['sole', 'common', 'joint', 'trust'] as const;
export type HoldingMode = (typeof HOLDING_MODES)[number];

/** 公同關係的依據：繼承、合夥、信託的數位受託人、其他法律或習慣。 */
export const JOINT_BASES = ['inheritance', 'partnership', 'co_trustees', 'other_law_or_custom'] as const;
export type JointBasis = (typeof JOINT_BASES)[number];

export interface Share {
  num: number;
  den: number;
}

/** 一位所有權人持有一件動產。 */
export interface HoldingInput {
  titleholderId: string;
  mode: HoldingMode;
  /** 應有部分。單獨所有與分別共有必填，公同共有沒有，信託選填。 */
  share?: Share;
  /** 潛在應有部分。只有公同共有填，用來算同意門檻，不是謄本的登載。 */
  potentialShare?: Share;
  /** 應有部分是推定均等的。 */
  presumed?: boolean;
  basis?: JointBasis;
  /** 依據是其他法律或習慣時必填一句說明，1 到 200 字。 */
  basisNote?: string;
}

/** 目前有效的一筆持有關係。名稱：自然人是遮罩姓名，法人是完整名稱。 */
export interface MovableHolding {
  id: string;
  titleholderId: string;
  holderName: string;
  mode: HoldingMode;
  share: Share | null;
  presumed: boolean;
  basis: JointBasis | null;
  startedOn: string;
}

/** 規則的原因碼，與 registry.holding_set_problem 相同，加上單筆的依據說明。 */
export type HoldingRuleFailure =
  | 'mode_invalid'
  | 'mixed_mode'
  | 'sole_rule'
  | 'common_count'
  | 'joint_count'
  | 'share_invalid'
  | 'share_not_allowed'
  | 'potential_invalid'
  | 'share_total'
  | 'basis_required'
  | 'basis_not_allowed'
  | 'basis_note_invalid';

export type HoldingFailure = HoldingRuleFailure | 'holder_not_found' | 'declaration_required' | 'not_found' | 'retired' | 'starts_before_current';

export type ReplaceHoldingsResult = { ok: true; holdings: MovableHolding[] } | { ok: false; reason: HoldingFailure };

const isShare = (share: Share | undefined) => share === undefined || (Number.isInteger(share.num) && Number.isInteger(share.den));

async function ruleFailure(tx: OrgTx, holdings: readonly HoldingInput[]): Promise<HoldingRuleFailure | null> {
  for (const h of holdings) {
    if (!isShare(h.share)) return 'share_invalid';
    if (!isShare(h.potentialShare)) return 'potential_invalid';
    const note = h.basisNote?.trim() ?? '';
    if (h.basis === 'other_law_or_custom' ? note === '' || [...note].length > 200 : note !== '') return 'basis_note_invalid';
  }
  const set = holdings.map((h) => ({
    mode: h.mode,
    share_num: h.share?.num ?? null,
    share_den: h.share?.den ?? null,
    potential_num: h.potentialShare?.num ?? null,
    potential_den: h.potentialShare?.den ?? null,
    basis: h.basis ?? null,
  }));
  const { rows } = await tx.query<{ problem: HoldingRuleFailure | null }>(`SELECT registry.holding_set_problem('self_declared', $1::jsonb) AS problem`, [JSON.stringify(set)]);
  return rows[0].problem;
}

async function insertHolding(tx: OrgTx, movableId: string, holding: HoldingInput, startedOn: string): Promise<void> {
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.movable_holdings
       (id, org_id, movable_id, titleholder_id, mode, share_num, share_den, potential_num, potential_den, is_presumed, basis, basis_note, started_on)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::date)`,
    [
      id,
      movableId,
      holding.titleholderId,
      holding.mode,
      holding.share?.num ?? null,
      holding.share?.den ?? null,
      holding.potentialShare?.num ?? null,
      holding.potentialShare?.den ?? null,
      holding.presumed === true,
      holding.basis ?? null,
      holding.basisNote?.trim() || null,
      startedOn,
    ],
  );
  await appendAudit(tx, {
    action: 'movable_holding.create',
    object: { type: 'movable_holding', id },
    payload: { movable_id: movableId, titleholder_id: holding.titleholderId, mode: holding.mode },
  });
}

/**
 * 登記時的預設持有：組織的所有權人全部持有。一位是單獨所有，多位是分別共有，應有部分推定均等並標記。
 * 誰能當預設由 registry.default_movable_holders 決定。沒有人時不寫，動產是歸屬待確認。
 */
export async function addDefaultHoldings(tx: OrgTx, movableId: string, clock: WriteClock): Promise<void> {
  const { rows } = await tx.query<{ titleholder_id: string }>('SELECT titleholder_id FROM registry.default_movable_holders()');
  if (rows.length === 0) return;
  const startedOn = await todayOf(tx, clock);
  for (const row of rows) {
    await insertHolding(
      tx,
      movableId,
      rows.length === 1
        ? { titleholderId: row.titleholder_id, mode: 'sole', share: { num: 1, den: 1 } }
        : { titleholderId: row.titleholder_id, mode: 'common', share: { num: 1, den: rows.length }, presumed: true },
      startedOn,
    );
  }
}

interface ActiveRow {
  id: string;
  titleholder_id: string;
  mode: HoldingMode;
  share_num: number | null;
  share_den: number | null;
  potential_num: number | null;
  potential_den: number | null;
  is_presumed: boolean;
  basis: JointBasis | null;
  basis_note: string | null;
  started_on: string;
}

async function activeHoldings(tx: OrgTx, movableId: string): Promise<ActiveRow[]> {
  const { rows } = await tx.query<ActiveRow>(
    `SELECT h.id, h.titleholder_id, h.mode, h.share_num, h.share_den, h.potential_num, h.potential_den, h.is_presumed, h.basis, h.basis_note,
            to_char(h.started_on, 'YYYY-MM-DD') AS started_on
       FROM org.movable_holdings h
      WHERE h.movable_id = $1 AND NOT EXISTS (SELECT 1 FROM org.movable_holding_endings e WHERE e.org_id = h.org_id AND e.holding_id = h.id)
      ORDER BY h.id`,
    [movableId],
  );
  return rows;
}

const shareOf = (num: number | null, den: number | null): Share | undefined => (num === null || den === null ? undefined : { num, den });

/** 把一件動產目前有效的持有關係複製到另一件，起日是今天。拆分與汰換用。來源是歸屬待確認時，新的也是。 */
export async function copyHoldings(tx: OrgTx, fromId: string, toId: string, clock: WriteClock): Promise<void> {
  const rows = await activeHoldings(tx, fromId);
  if (rows.length === 0) return;
  const startedOn = await todayOf(tx, clock);
  for (const row of rows) {
    await insertHolding(
      tx,
      toId,
      {
        titleholderId: row.titleholder_id,
        mode: row.mode,
        share: shareOf(row.share_num, row.share_den),
        potentialShare: shareOf(row.potential_num, row.potential_den),
        presumed: row.is_presumed,
        basis: row.basis ?? undefined,
        basisNote: row.basis_note ?? undefined,
      },
      startedOn,
    );
  }
}

/**
 * 修改持有：結束目前有效的全部，新增傳入的全部。傳空陣列是改回歸屬待確認。
 * 所有權人必須是目前組織已有的。別的組織的與不存在的，結果相同。這個函式不建立所有權人（建立只有管理員能做，#492）。
 */
export async function replaceMovableHoldings(
  tx: OrgTx,
  movableId: string,
  holdings: readonly HoldingInput[],
  clock: WriteClock = {},
): Promise<ReplaceHoldingsResult> {
  if (!isUlid(movableId)) return { ok: false, reason: 'not_found' };
  const { rows: found } = await tx.query<{ status: string }>('SELECT status FROM org.movables WHERE id = $1 FOR UPDATE', [movableId]);
  if (!found[0]) return { ok: false, reason: 'not_found' };
  if (found[0].status !== 'in_use') return { ok: false, reason: 'retired' };
  for (const h of holdings) {
    if (!isUlid(h.titleholderId)) return { ok: false, reason: 'holder_not_found' };
    const { rows } = await tx.query<{ problem: 'not_found' | 'declaration_required' | null }>('SELECT registry.movable_holder_problem($1) AS problem', [h.titleholderId]);
    if (rows[0].problem) return { ok: false, reason: rows[0].problem === 'not_found' ? 'holder_not_found' : 'declaration_required' };
  }
  const rule = await ruleFailure(tx, holdings);
  if (rule) return { ok: false, reason: rule };

  const today = await todayOf(tx, clock);
  const current = await activeHoldings(tx, movableId);
  if (current.some((row) => row.started_on > today)) return { ok: false, reason: 'starts_before_current' };
  for (const row of current) {
    await tx.query(
      `INSERT INTO org.movable_holding_endings (id, org_id, holding_id, ended_on) VALUES ($1, current_setting('app.org_id', true), $2, $3::date)`,
      [newUlid(), row.id, today],
    );
    await appendAudit(tx, { action: 'movable_holding.end', object: { type: 'movable_holding', id: row.id }, payload: { movable_id: movableId } });
  }
  for (const holding of holdings) await insertHolding(tx, movableId, holding, today);
  return { ok: true, holdings: (await movableHoldings(tx, [movableId])).get(movableId) ?? [] };
}

/** 一批動產目前有效的持有關係，依動產編號。不在結果裡的是歸屬待確認，或不是目前組織的動產。 */
export async function movableHoldings(tx: OrgTx, movableIds: readonly string[]): Promise<Map<string, MovableHolding[]>> {
  const byMovable = new Map<string, MovableHolding[]>();
  if (movableIds.length === 0) return byMovable;
  const { rows } = await tx.query<{
    movable_id: string;
    holding_id: string;
    titleholder_id: string;
    holder_name: string;
    mode: HoldingMode;
    share_num: number | null;
    share_den: number | null;
    is_presumed: boolean;
    basis: JointBasis | null;
    started_on: string;
  }>(
    `SELECT movable_id, holding_id, titleholder_id, holder_name, mode, share_num, share_den, is_presumed, basis, to_char(started_on, 'YYYY-MM-DD') AS started_on
       FROM registry.movable_holding_summary($1::text[])`,
    [[...movableIds]],
  );
  for (const row of rows) {
    const holding: MovableHolding = {
      id: row.holding_id,
      titleholderId: row.titleholder_id,
      holderName: row.holder_name,
      mode: row.mode,
      share: shareOf(row.share_num, row.share_den) ?? null,
      presumed: row.is_presumed,
      basis: row.basis,
      startedOn: row.started_on,
    };
    byMovable.set(row.movable_id, [...(byMovable.get(row.movable_id) ?? []), holding]);
  }
  return byMovable;
}
