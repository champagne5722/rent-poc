import type { TenantRelation } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { normalizePartyEmail } from './repository';
import { CASE_PARTY_NAME_SQL } from './party-name-sql';

// 合約上的乙方 email，對到案件現在的哪一位承租人（#1053、#1268）。只讀。
// 送簽時換不換人、複製新草稿帶誰的 email、送簽前檢查、附件二的收件人都用這一份，答案才會相同。

export interface CurrentLessee {
  memberId: string;
  partyId: string;
  name: string;
  email: string;
  /** 合約上的 email 是更正之前的，這個人現在用別的 email。 */
  corrected: boolean;
}

export type ActiveTenant = Omit<CurrentLessee, 'corrected'>;

/** 案件現在有效的承租人或共同承租人，依加入順序。要這兩種人的名單時都用這一份，不另寫有效的條件。 */
export async function listActiveTenants(tx: OrgTx, caseId: string, relation: TenantRelation): Promise<ActiveTenant[]> {
  const { rows } = await tx.query<{ id: string; party_id: string; name: string; email: string }>(
    `SELECT m.id, m.party_id, ${CASE_PARTY_NAME_SQL('m.case_id', 'm.party_id')} AS name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.org_id = current_setting('app.org_id', true) AND m.relation = $2 AND upper_inf(m.valid_period) ORDER BY m.id`,
    [caseId, relation],
  );
  return rows.map((r) => ({ memberId: r.id, partyId: r.party_id, name: r.name, email: r.email }));
}

/** 案件現在有效的承租人，依加入順序。正常只有一位；#1268 之前換過人的案件可能有兩位。 */
export const listActiveLessees = (tx: OrgTx, caseId: string): Promise<ActiveTenant[]> => listActiveTenants(tx, caseId, 'lessee');

/**
 * 從合約的乙方 email 出發，沿著更正 email 的紀錄（member_replaced 事件）找到現在的人。
 * email 格式不符、沒有這位當事人，或他（含更正後的他）不是有效的承租人時回 null。
 */
export async function findCurrentLessee(tx: OrgTx, caseId: string, tenantEmail: string | undefined): Promise<CurrentLessee | null> {
  const email = normalizePartyEmail(tenantEmail ?? '');
  if (email === null) return null;
  const active = new Map((await listActiveLessees(tx, caseId)).map((m) => [m.partyId, m]));
  const { rows } = await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email]);
  const { rows: replaced } = await tx.query<{ from: string; to: string }>(
    `SELECT payload ->> 'fromPartyId' AS "from", payload ->> 'toPartyId' AS "to" FROM org.case_events
      WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND type = 'member_replaced' AND payload ->> 'relation' = 'lessee' ORDER BY id`,
    [caseId],
  );
  // 同一個人被更正過兩次時取最後一次，所以後面的蓋掉前面的
  const next = new Map(replaced.map((r) => [r.from, r.to]));
  const seen = new Set<string>();
  const start = rows.at(0)?.id;
  let lessee: ActiveTenant | null = null;
  // 走到底，取最後一位有效的：#1268 之前更正前與更正後的人可能都有效，這時留更正後的
  for (let id = start; id !== undefined && !seen.has(id); id = next.get(id)) {
    seen.add(id);
    lessee = active.get(id) ?? lessee;
  }
  return lessee ? { ...lessee, corrected: lessee.partyId !== start } : null;
}
