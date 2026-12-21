import type { OrgTx } from '../pg/with-tx';
import { normalizePartyEmail } from './repository';

// 契約上的乙方 email，對到案件現在的哪一位承租人（#1053、#1268）。只讀。
// 送簽時換不換人、複製新草稿帶誰的 email、送簽前檢查、附件二的收件人都用這一份，答案才會相同。

export interface CurrentLessee {
  memberId: string;
  partyId: string;
  name: string;
  email: string;
  /** 契約上的 email 是更正之前的，這個人現在用別的 email。 */
  corrected: boolean;
}

/** 案件現在有效的承租人，依加入順序。正常只有一位；#1268 之前換過人的案件可能有兩位。 */
export async function listActiveLessees(tx: OrgTx, caseId: string): Promise<Omit<CurrentLessee, 'corrected'>[]> {
  const { rows } = await tx.query<{ id: string; party_id: string; name: string; email: string }>(
    `SELECT m.id, m.party_id, p.display_name AS name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.org_id = current_setting('app.org_id', true) AND m.relation = 'lessee' AND upper_inf(m.valid_period) ORDER BY m.id`,
    [caseId],
  );
  return rows.map((r) => ({ memberId: r.id, partyId: r.party_id, name: r.name, email: r.email }));
}

/**
 * 從契約的乙方 email 出發。這個人已經不是有效的承租人時，沿著更正 email 的紀錄（member_replaced 事件）找到現在的人。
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
  let current: string | undefined = start;
  while (current !== undefined && !active.has(current) && !seen.has(current)) {
    seen.add(current);
    current = next.get(current);
  }
  const lessee = current === undefined ? undefined : active.get(current);
  return lessee ? { ...lessee, corrected: current !== start } : null;
}
