import { appendAudit } from '../audit';
import type { CaseState } from '../cases';
import { buildCaseEvent } from '../cases';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { findCurrentLessee, listActiveLessees, listActiveTenants } from './current-lessee';
import { insertCaseEvent } from './repository';

// 屋主自租案件的續約（#1473，規格 #1471）。續約是一件新的租賃自管案件，新案件記下續約自哪一件案件（org.case_renewals，migration 0480）。
// 這是「接續」，不是前提：不進 org.case_links，也不參與前提是否生效的判斷。前提關係的定義在 ADR-0112 決議 3；續約是接續、不是前提，依據是規格 #1471 與 #1428。來源案件結束後，續約案件照常進行。
// 建立案件與草稿走 createCaseDraftFromProperty 的同一個核心（src/lib/contracts/create-draft.ts 的 createRenewalCaseDraft 呼叫它），
// 這裡只放續約自己的事實：鎖住來源案件、能不能續約、記關係、案件事件與稽核。

export const CASE_NOT_IN_FORCE_CODE = 'case_not_in_force';
export const CASE_NOT_IN_FORCE_MESSAGE = '只有生效中而且有已簽完的租賃契約的案件能續約';
export const RENEWAL_EXISTS_CODE = 'renewal_exists';
export const RENEWAL_EXISTS_MESSAGE = '這件案件已有進行中的續約案件';

/** 來源案件。只有目前組織主辦的租賃自管案件讀得到。 */
export interface RenewalSource {
  id: string;
  orgId: string;
  state: string;
  propertyId: string | null;
  rentalUnitId: string | null;
}

/**
 * 鎖住來源案件並讀它。回 null：不是目前組織的案件、不存在、或不是租賃自管案件（呼叫端回應與「案件不存在」相同）。
 * 同一件來源案件的兩個續約請求同時到達時，第二個在這裡等第一個結束，之後看得到第一個寫的續約案件。
 * 鎖用 FOR NO KEY UPDATE，與 sublease-consent-delivery 的 lockCase 同一個強度：不擋別的交易對這一列的外鍵檢查。
 */
export async function lockRenewalSource(tx: OrgTx, orgId: string, caseId: string): Promise<RenewalSource | null> {
  const { rows } = await tx.query<{ id: string; org_id: string; state: string; property_id: string | null; rental_unit_id: string | null }>(
    `SELECT id, org_id, state, property_id, rental_unit_id FROM org.cases
      WHERE id = $1 AND org_id = $2 AND case_kind = 'lease' AND business_type = 'self_managed'
      FOR NO KEY UPDATE`,
    [caseId, orgId],
  );
  const row = rows[0];
  return row ? { id: row.id, orgId: row.org_id, state: row.state, propertyId: row.property_id, rentalUnitId: row.rental_unit_id } : null;
}

export type RenewalBlock = { code: typeof CASE_NOT_IN_FORCE_CODE | typeof RENEWAL_EXISTS_CODE; message: string };

/**
 * 能不能續約（伺服端判斷，呼叫端不能傳入結果）。要寫入續約時，呼叫前必須先 lockRenewalSource。
 * 例外：案件詳情只讀、只拿結果顯示（src/lib/case-detail/renewal.ts），不鎖；真正建立續約時照常鎖住再判斷一次。
 * 生效中的任何時點都得續約，含租期屆滿之後：案件屆滿不自動轉移（ADR-0016 決議 8），租期不是條件。
 * 生效中而且目前的合約是已簽完的租賃契約。被擋下時什麼都還沒寫。
 */
export async function renewalBlock(tx: OrgTx, source: RenewalSource): Promise<RenewalBlock | null> {
  const { rows: contract } = await tx.query(
    `SELECT 1 FROM org.contracts WHERE org_id = $1 AND id = org.case_contract_id($1, $2) AND case_id = $2 AND contract_type = 'lease' AND status = 'completed'`,
    [source.orgId, source.id],
  );
  if (source.state !== 'active' || contract.length === 0) return { code: CASE_NOT_IN_FORCE_CODE, message: CASE_NOT_IN_FORCE_MESSAGE };
  if ((await openRenewalOf(tx, source.id)) !== null) return { code: RENEWAL_EXISTS_CODE, message: RENEWAL_EXISTS_MESSAGE };
  return null;
}

/** 來源案件進行中的續約案件編號。沒有時回 null。 */
export async function openRenewalOf(tx: OrgTx, sourceCaseId: string): Promise<string | null> {
  return (await openRenewalCaseOf(tx, sourceCaseId))?.caseId ?? null;
}

/**
 * 記下續約關係，新舊案件各寫一筆案件事件，稽核鏈記一筆。內容只放案件編號，不放姓名、地址、租金：canonical 寫入後刪不掉（ADR-0019 決議 5）。
 * 來源案件與來源契約不改寫：只讀，案件事件寫在來源案件的歷程上。
 */
export async function linkRenewal(tx: OrgTx, input: { caseId: string; sourceCaseId: string; actorPartyId: string; now: Date }): Promise<void> {
  await tx.query(
    `INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id) VALUES ($1, current_setting('app.org_id', true), $2, $3)`,
    [newUlid(), input.caseId, input.sourceCaseId],
  );
  await insertCaseEvent(tx, input.sourceCaseId, {
    event: buildCaseEvent('renewal_started', input.now, { renewalCaseId: input.caseId }),
    actorPartyId: input.actorPartyId,
  });
  await insertCaseEvent(tx, input.caseId, {
    event: buildCaseEvent('renewed_from', input.now, { sourceCaseId: input.sourceCaseId }),
    actorPartyId: input.actorPartyId,
  });
  await appendAudit(tx, {
    action: 'case.renew',
    object: { type: 'case', id: input.caseId },
    payload: { source_case_id: input.sourceCaseId, case_id: input.caseId },
  });
}

/** 續約案件的來源：來源案件的編號、標題與租期迄日（YYYY-MM-DD，沒有時是 null）。這件案件不是續約案件時回 null。 */
export interface RenewalSourceRef {
  sourceCaseId: string;
  title: string;
  termEnd: string | null;
}

/** 讀續約案件的來源案件。只有讀得到 org.case_renewals 的人讀得到（主辦組織與現任出租人，migration 0480）。 */
export async function renewalSourceOf(tx: OrgTx, caseId: string): Promise<RenewalSourceRef | null> {
  const { rows } = await tx.query<{ source_case_id: string; title: string; term_end: string | null }>(
    `SELECT r.source_case_id, k.title, to_char(k.term_end, 'YYYY-MM-DD') AS term_end
       FROM org.case_renewals r JOIN org.cases k ON k.org_id = r.org_id AND k.id = r.source_case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND r.case_id = $1`,
    [caseId],
  );
  const row = rows[0];
  return row ? { sourceCaseId: row.source_case_id, title: row.title, termEnd: row.term_end } : null;
}

/**
 * 續約案件的來源案件的租期迄日（YYYY-MM-DD）。沒有迄日回 null；這件案件不是續約案件回 undefined。
 * 續約草稿存檔時，起日的鎖用它（src/lib/contracts/renewal-draft.ts）。
 */
export async function renewalSourceTermEnd(tx: OrgTx, caseId: string): Promise<string | null | undefined> {
  const source = await renewalSourceOf(tx, caseId);
  return source ? source.termEnd : undefined;
}

/** 來源案件進行中的續約案件與它的狀態（狀態不是已放棄，也不是已結案）。沒有時回 null。 */
export async function openRenewalCaseOf(tx: OrgTx, sourceCaseId: string): Promise<{ caseId: string; state: CaseState; termStart: string | null } | null> {
  const { rows } = await tx.query<{ case_id: string; state: CaseState; term_start: string | null }>(
    `SELECT r.case_id, n.state, to_char(n.term_start, 'YYYY-MM-DD') AS term_start FROM org.case_renewals r JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND r.source_case_id = $1 AND n.state NOT IN ('aborted', 'closed')
      ORDER BY r.id LIMIT 1`,
    [sourceCaseId],
  );
  return rows[0] ? { caseId: rows[0].case_id, state: rows[0].state, termStart: rows[0].term_start } : null;
}

export const RENEWAL_IN_PROGRESS_CODE = 'renewal_in_progress';
export const RENEWAL_IN_PROGRESS_MESSAGE = '這件案件有草稿或簽署中的續約案件。要退租時，請先放棄續約案件';

/** 來源案件有草稿或簽署中的續約案件（#1475）：發起退租被擋下。續約案件已生效、已放棄或已結案時不擋。 */
export async function renewalInProgressOf(tx: OrgTx, sourceCaseId: string): Promise<string | null> {
  const open = await openRenewalCaseOf(tx, sourceCaseId);
  return open && (open.state === 'draft' || open.state === 'signing') ? open.caseId : null;
}

export const RENEWAL_LESSEE_CHANGED_CODE = 'renewal_lessee_changed';
export const RENEWAL_LESSEE_CHANGED_MESSAGE = '續約的承租人必須和上一份完全相同（人數與身分）。上一份有共同承租人時，請先把同一批人加入續約案件；承租人不同時，請另建新案件';

/**
 * 續約契約的承租人和來源案件不同（#1471 留言 8039427749 第 3 條）：人數或身分不同時回 true。
 * - 契約的乙方：沿著來源案件的更正 Email 紀錄對到來源案件現在的承租人（findCurrentLessee），所以只更正 Email 不算不同。
 *   來源案件現在的承租人必須剛好一位。
 * - 共同承租人：續約案件與來源案件現在有效的共同承租人，必須是同一組人。
 */
export async function renewalLesseeChanged(tx: OrgTx, input: { caseId: string; sourceCaseId: string; tenantEmail: string }): Promise<boolean> {
  const lessee = await findCurrentLessee(tx, input.sourceCaseId, input.tenantEmail);
  if (!lessee || (await listActiveLessees(tx, input.sourceCaseId)).length !== 1) return true;
  const coLessees = async (caseId: string) => (await listActiveTenants(tx, caseId, 'co_lessee')).map((m) => m.partyId).sort();
  return JSON.stringify(await coLessees(input.sourceCaseId)) !== JSON.stringify(await coLessees(input.caseId));
}
