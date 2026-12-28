import { ownerMovablesForCase } from '../movables/equipment';
import type { OrgTx } from '../pg/with-tx';
import type { CurrentMovable, CurrentMovableOption, InspectionRow } from './types';

// 退租清點的「現在的那一件」（#520，規格 #461「點交與修繕」）。
// 候選集合：提供者是主辦組織的列，是主辦組織自己放在案件租賃單位裡的使用中動產。
// 提供者是產權擁有方的列，是受託管理方入口回傳的動產。候選以外的一律不收。
// 屋主接手的案件（#1594）：讀不到業者的動產，所以業者提供的列只能是合約附件上的那一件，或標成不在這個租賃單位。

interface Candidate extends CurrentMovableOption {
  /** 這件動產取代過的所有舊編號。 */
  replacedIds: string[];
}

export type CandidateSet = Candidate[];

/** 讀案件租賃單位裡現在的動產。案件沒有租賃單位時是空的。listed 是這份點交紀錄的設備列。 */
export async function loadCurrentCandidates(tx: OrgTx, caseId: string, listed: readonly InspectionRow[]): Promise<CandidateSet> {
  const { rows } = await tx.query<{ id: string; kind_name: string; name: string | null; quantity: number; replaced_ids: string[] }>(
    `SELECT m.id, v.name AS kind_name, m.name, m.quantity, org.movable_ancestors(m.id) AS replaced_ids
       FROM org.cases k
       JOIN org.movables m ON m.org_id = k.org_id AND m.rental_unit_id = k.rental_unit_id AND m.status = 'in_use'
       JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
      WHERE k.id = $1 AND k.org_id = current_setting('app.org_id', true)
      ORDER BY m.id`,
    [caseId],
  );
  const elsewhere = (await tx.query<{ yes: boolean }>('SELECT org.handling_elsewhere() AS yes')).rows[0].yes;
  const own = elsewhere ? listedByHost(listed) : rows.map((r): Candidate => ({ provider: 'host', movableId: r.id, name: r.kind_name, model: r.name, quantity: r.quantity, replacedIds: r.replaced_ids }));
  const owners = (await ownerMovablesForCase(tx, caseId)).map(
    (m): Candidate => ({ provider: 'owner', movableId: m.movableId, name: m.kindName, model: m.model, quantity: m.quantity, replacedIds: m.replacedIds }),
  );
  return [...own, ...owners];
}

/** 點交紀錄上業者提供的那幾件：附件原本的，以及業者換手前選過的現在的那一件。 */
const listedByHost = (listed: readonly InspectionRow[]): CandidateSet =>
  listed
    .filter((r) => r.provider === 'host')
    .flatMap((r) => [
      { provider: 'host' as const, movableId: r.movableId, name: r.name, model: null, quantity: r.quantity, replacedIds: [] },
      ...(r.current && r.current.movableId !== r.movableId ? [{ provider: 'host' as const, ...r.current, replacedIds: [] }] : []),
    ]);

const toCurrent = ({ movableId, name, model, quantity }: Candidate): CurrentMovable => ({ movableId, name, model, quantity });

/** 畫面的選單。 */
export const currentOptionsOf = (candidates: CandidateSet): CurrentMovableOption[] => candidates.map((c) => ({ provider: c.provider, ...toCurrent(c) }));

/**
 * 預填一列現在的那一件：原本那一件還在這個租賃單位就是它，汰換過就是沿取代關係找到的那一件。
 * 報廢、移出、登錄錯誤，或搬到別的地方，都找不到，標成不在這個租賃單位。
 */
export function withCurrent(row: InspectionRow, candidates: CandidateSet): InspectionRow {
  const found = candidates.find((c) => c.provider === row.provider && (c.movableId === row.movableId || c.replacedIds.includes(row.movableId)));
  return { ...row, current: found ? toCurrent(found) : null, notInUnit: !found };
}

/** 用現在的資料更新已選的那一件，例如拆分之後數量變少。那一件已不在候選集合時回 null，沒有選的列原樣回傳。 */
export function refreshCurrent(row: InspectionRow, candidates: CandidateSet): InspectionRow | null {
  return row.current ? chooseCurrent(row, row.current.movableId, candidates) : row;
}

/** 使用者在草稿改選現在的那一件。null 是標成不在這個租賃單位。選的不在候選集合時回 null。 */
export function chooseCurrent(row: InspectionRow, movableId: string | null, candidates: CandidateSet): InspectionRow | null {
  if (movableId === null) return { ...row, current: null, notInUnit: true };
  const found = candidates.find((c) => c.provider === row.provider && c.movableId === movableId);
  return found ? { ...row, current: toCurrent(found), notInUnit: false } : null;
}
