import { ACTIONS, actionForUncasedObject, requiresValidMandate, type AccessFacts, type ActionId, type CaseAccessFacts } from '../access';
import type { BusinessType, CaseMemberRelation, LeaseCaseState, ManagementCaseState, StatutoryCaseKind } from '../cases';
import { LIVE_RELATIONS_OF_PARTY_SQL } from '../cases/member-live-sql';
import type { OrgTx, Tx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { loadOnBehalfFacts } from './on-behalf-facts';
import type { AuthObject } from './types';

// 載入 decideAccess 需要的事實（MIL-108，ADR-0023 決議 6）。
// 只讀，不寫稽核，不開交易，用呼叫端給的 tx。

/** 物件查詢的結果。`caseId` 是物件所屬案件，沒有案件是 `null`。 */
interface ResolvedObject {
  exists: boolean;
  caseId: string | null;
}

const ABSENT: ResolvedObject = { exists: false, caseId: null };

/**
 * 查物件是否存在，以及它屬於哪個案件。
 *
 * - `org`：組織本身，永遠存在，沒有案件。
 * - `property`：查詢帶 `org_id`，別的組織的資料一律當作不存在。
 * - `contract`：同上，另外帶出 `case_id`（MIL-115）。合約只在組織脈絡內可見，承租人（party）脈絡走案件物件。
 * - `case`：不綁 `org_id`。案件可能在別的組織（屋主是代管案件的 lessor，案件在代管業者的組織），
 *   可見性交給 RLS：今天的經手方（org_isolation，換手之後對前一手關上）或案件成員（member_read）看得到才算存在，其餘當作不存在。
 */
async function resolveObject(t: Tx, rc: RequestContext, object: AuthObject): Promise<ResolvedObject> {
  if (object.type === 'org') return { exists: true, caseId: null };
  if (object.type === 'case') {
    const { rows } = await t.query('SELECT 1 FROM org.cases WHERE id = $1', [object.id]);
    return rows.length > 0 ? { exists: true, caseId: object.id } : ABSENT;
  }
  // 物件與合約表只在組織脈絡內可見。承租人（party）脈絡看不到，當作不存在。
  if (rc.kind !== 'org') return ABSENT;
  if (object.type === 'property') {
    const { rows } = await t.query('SELECT 1 FROM org.properties WHERE id = $1 AND org_id = $2', [object.id, rc.orgId]);
    return { exists: rows.length > 0, caseId: null };
  }
  const { rows } = await t.query<{ case_id: string | null }>(
    'SELECT case_id FROM org.contracts WHERE id = $1 AND org_id = $2',
    [object.id, rc.orgId],
  );
  return rows.length > 0 ? { exists: true, caseId: rows[0].case_id } : ABSENT;
}

/**
 * 這個組織今天是不是案件的經手方。案件的狀態與成員不影響這個判斷。
 * `lock` 為真時（接下來要寫入）鎖住經手紀錄到交易結束：換手會等這個交易；換手先開始時，這裡等它提交後才回答（ADR-0122 決議 4）。
 */
async function isHandlerOrg(t: Tx, orgId: string, caseId: string, lock: boolean): Promise<boolean> {
  const { rows } = await t.query<{ handles: boolean }>(`SELECT org.${lock ? 'lock_handled_case' : 'handled_case_org'}($1, $2) IS NOT NULL AS handles`, [orgId, caseId]);
  return rows[0].handles;
}

/**
 * 載入案件事實：案件種類與狀態、是不是經手方的成員、目前身分的成員關係。
 *
 * - 成員關係只取查詢時點 `valid_period` 有效、而且現在算數的列（資料庫的 `now()` 與 `org.case_member_live`，與讀取政策同一個時鐘、同一個判斷）。
 *   委託終止後受託人的列已關閉，結案不關閉（ADR-0016 決議 15）。靠在職身分才有的列，當事人離開組織後不算數（migration 0610）。
 * - 經手方的成員：目前脈絡是組織脈絡，且組織是這件案件今天的經手方（ADR-0122）。不看案件的 `org_id`：那是資料放在哪裡，換手之後不變。
 * - 代管案件的 `onBehalf`：目前身分是經手方的成員，而且交易是組織脈絡時，由 `loadOnBehalfFacts` 載入（MIL-212 資料段二）。
 *   沒有有效的委託、不是經手方的成員、不是組織脈絡（例如案件成員的交易）時是 `null`，代操作動作回 `no_mandate_link`（拒絕，不放行）。
 *   寫入動作（凍結規則，MIL-245）也要載入：委託無效時經手方的寫入一律拒絕，只有 `MANDATE_FREEZE_EXEMPT_ACTIONS` 例外。
 * - 事實欄位來源見 `src/lib/access/README.md`。
 */
async function loadCaseFacts(t: Tx, rc: RequestContext, caseId: string, isHandlerOrgMember: boolean, needsOnBehalf: boolean): Promise<CaseAccessFacts | null> {
  const { rows } = await t.query<{
    state: string;
    business_type: BusinessType | null;
    case_kind: StatutoryCaseKind;
  }>(
    'SELECT state, business_type, case_kind FROM org.cases WHERE id = $1',
    [caseId],
  );
  const row = rows[0];
  // 查物件之後才看不到（換手、成員關係結束）：和不存在相同，不是伺服器錯誤。
  // 靠在職身分的成員關係不會在這裡消失：讀取政策第一次放行時就握住那筆成員資格到交易結束（migration 0610）
  if (!row) return null;
  const { rows: memberRows } = await t.query<{ relation: CaseMemberRelation }>(LIVE_RELATIONS_OF_PARTY_SQL, [caseId, rc.partyId]);
  const base = {
    isHandlerOrgMember,
    relations: memberRows.map((r) => r.relation),
  };
  // 委託租賃案件的狀態與權限和委託管理案件相同（#855）
  if (row.case_kind === 'management' || row.case_kind === 'letting_mandate') {
    return { kind: 'management', state: row.state as ManagementCaseState, ...base };
  }
  // 只有租賃案件有業務類型（ADR-0030 決議 3）。包租案件與轉租案件的規則分類看案件種類，業務類型是 null 是正常的
  if (row.case_kind === 'lease' && row.business_type === null) throw new Error(`租賃案件 ${caseId} 沒有業務類型`);
  return {
    kind: 'lease',
    state: row.state as LeaseCaseState,
    caseKind: row.case_kind,
    businessType: row.business_type,
    // 只有代管租賃案件的經手方路徑用得到。其餘一律不查，不讀委託管理案件
    onBehalf:
      needsOnBehalf && row.case_kind === 'lease' && row.business_type === 'managed' && base.isHandlerOrgMember && t.kind === 'org'
        ? await loadOnBehalfFacts(t as OrgTx, caseId)
        : null,
    ...base,
  };
}

export type LoadedFacts =
  | { ok: true; facts: AccessFacts; action: ActionId }
  | { ok: false; reason: 'object_not_found' | 'no_case' };

/**
 * 載入事實，並決定實際用哪個動作判斷。
 *
 * 物件沒有案件時，案件動作改用它的 `uncased` 對應動作（依組織角色）。沒有對應的動作回 `no_case`。
 * 物件查不到一律回 `object_not_found`，不看角色，避免角色不同洩漏物件存在與否。
 *
 * `lock`：接下來要寫入這件案件。先查出物件屬於哪件案件，再鎖住經手紀錄，之後才讀案件的狀態與成員，所以事實與之後的寫入都是同一個經手方。
 */
export async function loadAccessFacts(
  t: Tx,
  rc: RequestContext,
  action: ActionId,
  object: AuthObject,
  lock: boolean,
): Promise<LoadedFacts> {
  const resolved = await resolveObject(t, rc, object);
  if (!resolved.exists) return { ok: false, reason: 'object_not_found' };

  const orgRole = rc.kind === 'org' ? rc.role : null;
  if (resolved.caseId === null) {
    const effective = actionForUncasedObject(action);
    if (effective === null) return { ok: false, reason: 'no_case' };
    return { ok: true, facts: { orgRole, caseFacts: null }, action: effective };
  }
  const isHandlerOrgMember = rc.kind === 'org' && (await isHandlerOrg(t, rc.orgId, resolved.caseId, lock));
  // 等鎖的時候案件剛換手：上面查到的已經看不到了，和不存在相同。還看得到的是案件成員（例如別的組織的屋主）
  if (lock && !isHandlerOrgMember && !(await resolveObject(t, rc, object)).exists) return { ok: false, reason: 'object_not_found' };
  // 標了委託範圍的動作，與凍結規則管的寫入動作（MIL-245，委託無效時經手方不能寫）才需要委託事實。讀取與例外動作不多查
  const rule = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  const needsOnBehalf = rule !== null && rule.scope === 'case' && (rule.onBehalfScope !== null || requiresValidMandate(action, rule));
  const caseFacts = await loadCaseFacts(t, rc, resolved.caseId, isHandlerOrgMember, needsOnBehalf);
  if (caseFacts === null) return { ok: false, reason: 'object_not_found' };
  return { ok: true, facts: { orgRole, caseFacts }, action };
}
