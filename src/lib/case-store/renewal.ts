import { appendAudit } from '../audit';
import type { CaseState } from '../cases';
import { buildCaseEvent } from '../cases';
import { newUlid } from '../pg/ulid';
import { inOwnOrg } from '../pg/acting-org';
import type { OrgTx } from '../pg/with-tx';
import { loadCorrections, samePerson } from './corrections';
import { listActiveLessees, listActiveTenants } from './current-lessee';
import { addCaseMember } from './commands';
import { insertCaseEvent, normalizePartyEmail } from './repository';

// 屋主自租案件的續約（#1473，規格 #1471）。續約是一件新的租賃自管案件，新案件記下續約自哪一件案件（org.case_renewals，migration 0480）。
// 這是「接續」，不是前提：不進 org.case_links，也不參與前提是否生效的判斷。前提關係的定義在 ADR-0112 決議 3；續約是接續、不是前提，依據是規格 #1471 與 #1428。來源案件結束後，續約案件照常進行。
// 建立案件與草稿走 createCaseDraftFromProperty 的同一個核心（src/lib/contracts/create-draft.ts 的 createRenewalCaseDraft 呼叫它），
// 這裡只放續約自己的事實：鎖住來源案件、能不能續約、記關係、案件事件與稽核。

export const CASE_NOT_IN_FORCE_CODE = 'case_not_in_force';
export const CASE_NOT_IN_FORCE_MESSAGE = '只有生效中而且有已簽完的租賃契約的案件能續約';
export const RENEWAL_EXISTS_CODE = 'renewal_exists';
export const RENEWAL_EXISTS_MESSAGE = '這件案件已有進行中的續約案件';

// 屋主接手的案件（#1594，ADR-0124）：來源案件的資料放在前一手的組織，續約案件是屋主自己的，建在屋主的組織。
// 讀寫來源案件要切過去（inSourceOrg），讀寫續約案件要在自己的組織（inOwnOrg，src/lib/pg/acting-org.ts）。兩邊同一個組織時，兩個函式都不切換。

/** 在來源案件的資料所在的組織做一段，做完回到自己的組織。切過去時鎖住來源案件的經手紀錄。呼叫前交易必須在自己的組織。 */
export async function inSourceOrg<R>(tx: OrgTx, ownOrgId: string, sourceCaseId: string, fn: (sourceOrgId: string) => Promise<R>): Promise<R> {
  const { rows } = await tx.query<{ org: string }>(`SELECT data_org_id AS org FROM org.enter_handled_record($1, 'case', $2, true)`, [ownOrgId, sourceCaseId]);
  if (!rows[0]) return fn(ownOrgId);
  const result = await fn(rows[0].org);
  await tx.query(`SELECT 1 FROM org.enter_handled_record($1, 'case', NULL, false)`, [ownOrgId]);
  return result;
}

/** 來源案件。只有目前組織經手的租賃自管案件讀得到。 */
export interface RenewalSource {
  id: string;
  orgId: string;
  state: string;
  propertyId: string | null;
  rentalUnitId: string | null;
}

/**
 * 鎖住來源案件並讀它。orgId 是來源案件的資料所在的組織，交易必須在那裡。回 null：不是目前組織的案件、不存在、或不是租賃自管案件（呼叫端回應與「案件不存在」相同）。
 * 同一件來源案件的兩個續約請求同時到達時，第二個在這裡等第一個結束，之後看得到第一個寫的續約案件。
 * 鎖用 FOR NO KEY UPDATE，與 lockCase（case-lock.ts）同一個強度：不擋別的交易對這一列的外鍵檢查。
 */
export async function lockRenewalSource(tx: OrgTx, orgId: string, caseId: string): Promise<RenewalSource | null> {
  const { rows } = await tx.query<{ id: string; org_id: string; state: string; property_id: string | null; rental_unit_id: string | null }>(
    `SELECT id, org_id, state, property_id, rental_unit_id FROM org.cases
      WHERE id = $1 AND org_id = $2 AND case_kind = 'lease' AND coalesce(handled_as, business_type) = 'self_managed'
      FOR NO KEY UPDATE`,
    [caseId, orgId],
  );
  const row = rows[0];
  return row ? { id: row.id, orgId: row.org_id, state: row.state, propertyId: row.property_id, rentalUnitId: row.rental_unit_id } : null;
}

/**
 * 新的租約要建在哪一個物件。來源案件在自己的組織時是它的物件；資料放在前一手的組織時，前一手的物件不能用，
 * 改用自己組織裡同一個租賃單位的物件。沒有時回 null。交易必須在自己的組織。
 */
export async function renewalPropertyOf(tx: OrgTx, ownOrgId: string, source: Pick<RenewalSource, 'orgId' | 'propertyId' | 'rentalUnitId'>): Promise<string | null> {
  if (source.orgId === ownOrgId) return source.propertyId;
  const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE org_id = $1 AND rental_unit_id = $2 ORDER BY archived_at IS NOT NULL, id LIMIT 1', [ownOrgId, source.rentalUnitId]);
  return rows[0]?.id ?? null;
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
export async function linkRenewal(tx: OrgTx, input: { caseId: string; sourceCaseId: string; sourceOrgId?: string; actorPartyId: string; now: Date }): Promise<void> {
  const { rows } = await tx.query<{ org_id: string }>(
    `INSERT INTO org.case_renewals (id, org_id, case_id, source_case_id, source_org_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, coalesce($4, current_setting('app.org_id', true))) RETURNING org_id`,
    [newUlid(), input.caseId, input.sourceCaseId, input.sourceOrgId ?? null],
  );
  await inSourceOrg(tx, rows[0].org_id, input.sourceCaseId, () =>
    insertCaseEvent(tx, input.sourceCaseId, {
      event: buildCaseEvent('renewal_started', input.now, { renewalCaseId: input.caseId }),
      actorPartyId: input.actorPartyId,
    }),
  );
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

export const RENEWAL_SOURCE_UNAVAILABLE_CODE = 'renewal_source_unavailable';
export const RENEWAL_SOURCE_UNAVAILABLE_MESSAGE =
  '這份續約的上一件案件現在不是由你經手，系統無法核對續約的租期與承租人，所以這份草稿現在不能修改，也不能送簽。上一件案件回到你經手之後得繼續；不續約時，請放棄這份草稿';

/**
 * 這件案件是續約案件，但來源案件現在讀不到（#1594 盲審必改 4）。
 * 會發生在屋主接手的案件：屋主在經手期間建了續約草稿，之後來源案件換回業者經手（同一家業者的新委託開始，或退版時換回），
 * 屋主的組織就不再憑經手讀得到它。續約的守門（起日接在上一份之後、承租人和上一份相同、共同承租人帶入）都要讀來源案件，
 * 讀不到時不得當成一般新約放行：寫入的呼叫端必須擋下並說明，只讀的呼叫端用 `renewalSourceLookup` 自己決定怎麼顯示。
 */
export class RenewalSourceUnavailable extends Error {
  readonly code = RENEWAL_SOURCE_UNAVAILABLE_CODE;
  constructor(readonly caseId: string, readonly sourceCaseId: string) {
    super(RENEWAL_SOURCE_UNAVAILABLE_MESSAGE);
    this.name = 'RenewalSourceUnavailable';
  }
}

export type RenewalSourceLookup = { kind: 'not_renewal' } | { kind: 'available'; source: RenewalSourceRef } | { kind: 'unavailable'; sourceCaseId: string };

/**
 * 這件案件是不是續約案件、來源案件讀不讀得到。三種結果分開回，不把「讀不到」併進「不是續約案件」。
 * 續約關係（org.case_renewals）放在續約案件自己的組織，主辦組織一定讀得到；來源案件可能放在別的組織，只有今天經手它的組織與它的成員讀得到。
 */
export async function renewalSourceLookup(tx: OrgTx, caseId: string): Promise<RenewalSourceLookup> {
  const { rows } = await tx.query<{ source_case_id: string; visible: boolean; title: string | null; term_end: string | null }>(
    `SELECT r.source_case_id, k.id IS NOT NULL AS visible, k.title, to_char(k.term_end, 'YYYY-MM-DD') AS term_end
       FROM org.case_renewals r LEFT JOIN org.cases k ON k.org_id = r.source_org_id AND k.id = r.source_case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND r.case_id = $1`,
    [caseId],
  );
  const row = rows[0];
  if (!row) return { kind: 'not_renewal' };
  if (!row.visible) return { kind: 'unavailable', sourceCaseId: row.source_case_id };
  return { kind: 'available', source: { sourceCaseId: row.source_case_id, title: row.title ?? '', termEnd: row.term_end } };
}

/**
 * 讀續約案件的來源案件。不是續約案件回 null。是續約案件而來源案件現在讀不到時丟 `RenewalSourceUnavailable`：
 * 續約的守門都經過這裡，預設就是擋下，不會因為漏接一個呼叫端而被當成一般新約。
 */
export async function renewalSourceOf(tx: OrgTx, caseId: string): Promise<RenewalSourceRef | null> {
  const found = await renewalSourceLookup(tx, caseId);
  if (found.kind === 'unavailable') throw new RenewalSourceUnavailable(caseId, found.sourceCaseId);
  return found.kind === 'available' ? found.source : null;
}

/**
 * 續約案件的來源案件的租期迄日（YYYY-MM-DD）。沒有迄日回 null；這件案件不是續約案件回 undefined。
 * 續約草稿存檔時，起日的鎖用它（src/lib/contracts/renewal-draft.ts）。來源案件讀不到時丟 `RenewalSourceUnavailable`。
 */
export async function renewalSourceTermEnd(tx: OrgTx, caseId: string): Promise<string | null | undefined> {
  const source = await renewalSourceOf(tx, caseId);
  return source ? source.termEnd : undefined;
}

/**
 * 來源案件進行中的續約案件（在自己組織的那一件）、它的狀態（不是已放棄，也不是已結案）與起租日。沒有時回 null。
 * 起租日：案件的租期起日（送簽時由契約寫入）；還沒送簽時取目前契約草稿的起日，和案件詳情續約案件那一側的取法相同。沒填時是 null。
 */
export async function openRenewalCaseOf(tx: OrgTx, sourceCaseId: string): Promise<{ caseId: string; state: CaseState; termStart: string | null } | null> {
  const { rows } = await inOwnOrg(tx, () => tx.query<{ case_id: string; state: CaseState; term_start: string | null }>(
    `SELECT r.case_id, n.state,
            coalesce(to_char(n.term_start, 'YYYY-MM-DD'), nullif((SELECT c.fields ->> 'startDate' FROM org.contracts c WHERE c.org_id = n.org_id AND c.id = org.case_contract_id(n.org_id, n.id)), '')) AS term_start FROM org.case_renewals r JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND r.source_case_id = $1 AND n.state NOT IN ('aborted', 'closed')
      ORDER BY r.id LIMIT 1`,
    [sourceCaseId],
  ));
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
export const RENEWAL_LESSEE_CHANGED_MESSAGE =
  '續約的承租人必須和上一份完全相同（人數與身分）。同一位承租人換了 Email 時，請先在上一件案件更正 Email；換了承租人時，請另建新案件';
export const RENEWAL_SOURCE_LESSEE_UNCLEAR_CODE = 'renewal_source_lessee_unclear';
/** 來源案件的有效承租人不是剛好一位（#1268 之前換過人的舊資料）：系統認不出續約要接續哪一位。這不是屋主換了承租人，所以不叫他另建案件。 */
export const renewalSourceLesseeUnclearMessage = (count: number) =>
  `上一件案件現在有 ${count} 位有效的承租人，續約只能接續一位，系統認不出要接續哪一位。請聯絡平台整理上一件案件的承租人，再送簽`;

export type RenewalLesseeCheck = { kind: 'same' } | { kind: 'changed' } | { kind: 'source_unclear'; count: number };

/**
 * 續約契約的承租人和來源案件相同嗎（#1471 留言 8039427749 第 3 條）。tenantEmail 是送簽時的乙方 Email（已照 withCorrectedTenantEmail 帶入兩邊的更正）。
 * 「是不是同一人」走兩件案件合起來的更正紀錄（corrections.ts 的 samePerson），和乙方 Email 的帶入共用同一份紀錄與走法。
 * - 乙方：必須和來源案件現在那一位承租人是同一人。只更正 Email 不算不同。
 *   來源案件的有效承租人不是剛好一位時回 source_unclear，不判斷。
 * - 共同承租人：續約案件現在的共同承租人，加上送簽時才會帶入的（pendingRenewalCoLessees），必須和來源案件現在的共同承租人一位對一位是同一人。
 *   屋主在續約案件手動多加一位，或拿掉帶入的那位換成別人，都算不同。
 * 系統靠 Email 認人：屋主直接把乙方改成兩邊的更正紀錄都連不到的 Email，分不出是同一人還是換人，一律算不同（主控定案）。
 */
export async function renewalLesseeCheck(tx: OrgTx, input: { caseId: string; sourceCaseId: string; tenantEmail: string }): Promise<RenewalLesseeCheck> {
  const lessees = await listActiveLessees(tx, input.sourceCaseId);
  if (lessees.length !== 1) return { kind: 'source_unclear', count: lessees.length };
  const email = normalizePartyEmail(input.tenantEmail ?? '');
  const party = email === null ? undefined : (await tx.query<{ id: string }>('SELECT id FROM control.parties WHERE email = $1', [email])).rows[0]?.id;
  const cases = [input.caseId, input.sourceCaseId];
  if (!party || !samePerson(party, lessees[0].partyId, await loadCorrections(tx, cases, 'lessee'))) return { kind: 'changed' };

  const coCorrections = await loadCorrections(tx, cases, 'co_lessee');
  const sourceCo = await listActiveTenants(tx, input.sourceCaseId, 'co_lessee');
  const renewalCo = [...(await listActiveTenants(tx, input.caseId, 'co_lessee')).map((m) => m.partyId), ...(await pendingRenewalCoLessees(tx, input.caseId, input.sourceCaseId))];
  if (sourceCo.length !== renewalCo.length) return { kind: 'changed' };
  const unmatched = sourceCo.map((m) => m.partyId);
  for (const partyId of renewalCo) {
    const index = unmatched.findIndex((s) => samePerson(partyId, s, coCorrections));
    if (index < 0) return { kind: 'changed' };
    unmatched.splice(index, 1);
  }
  return { kind: 'same' };
}

/**
 * 送簽時才帶入續約案件的共同承租人：來源案件現在的共同承租人裡，續約案件從來沒有過同一人的成員列（有效或已結束都算）的那些。
 * 屋主在續約案件拿掉帶入的那一位之後，下次送簽不會再帶回來，「承租人相同」的檢查會擋下。回當事人編號。
 */
export async function pendingRenewalCoLessees(tx: OrgTx, caseId: string, sourceCaseId: string): Promise<string[]> {
  const { rows } = await tx.query<{ party_id: string }>(
    `SELECT DISTINCT party_id FROM org.case_members WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND relation = 'co_lessee'`,
    [caseId],
  );
  const corrections = await loadCorrections(tx, [caseId, sourceCaseId], 'co_lessee');
  return (await listActiveTenants(tx, sourceCaseId, 'co_lessee')).map((m) => m.partyId).filter((s) => !rows.some((r) => samePerson(r.party_id, s, corrections)));
}

/**
 * 續約契約送簽時，把 pendingRenewalCoLessees 帶入續約案件（#1475，主控定案）：承租人本人也是送簽時才成為續約案件的成員（settleContractLessee），
 * 共同承租人照同一條規則，草稿階段承租人端看不到續約案件。屋主不用手動加人。不是續約案件時什麼都不做。
 * 走加入成員的正式寫入（addCaseMember），寫案件事件與稽核。呼叫端是送簽（contract-subscription.ts），已鎖住案件。
 */
export async function carryRenewalCoLessees(tx: OrgTx, caseId: string, now: Date): Promise<void> {
  const source = await renewalSourceOf(tx, caseId);
  if (!source) return;
  for (const partyId of await pendingRenewalCoLessees(tx, caseId, source.sourceCaseId)) {
    await addCaseMember(tx, caseId, { partyId, relation: 'co_lessee' }, { now });
  }
}
