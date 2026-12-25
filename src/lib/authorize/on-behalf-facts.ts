import { MANDATE_SCOPES as ACCESS_SCOPES, type MandateScope as AccessScope } from '../access/actions/rules';
import type { OnBehalfFacts } from '../access/facts';
import { getMyRegistration } from '../practice-entities/applicant';
import type { OrgTx } from '../pg/with-tx';
import { listOrgEmployments, type OrgEmployment } from '../practitioners/applicant';
import { signableManagers } from '../practitioners/signable-managers';

// 代操作事實的載入（MIL-212 資料段二，ADR-0023 決議 7）。
// 委託有效與委託範圍來自資料庫函式 `registry.on_behalf_mandate`，它只讀業者寫不到的判定與已完成的清單。
// 這裡再加上兩個業者資格的事實（業別已驗證、有可簽章的專任管理人員），組成 `OnBehalfFacts`。
// 沒有委託時回 `null`，decideAccess 對 `null` 一律拒絕（`no_mandate_link`）。

/**
 * 委託標的清單存的範圍字串，與動作表用的範圍名稱不同：清單的「點交」是 `handover`，動作表的點交範圍是 `inspection`。
 * 兩邊指同一件事（ADR-0023 決議 7 的點交範圍：確認點交、發起退租、入住與退租點交紀錄）。這裡是唯一的對應。
 * 不認得的字串（舊資料、測試資料）丟掉，不放行任何動作。
 */
const STORED_TO_ACCESS: Readonly<Record<string, AccessScope>> = {
  rent_collection: 'rent_collection',
  deposit_management: 'deposit_management',
  repair: 'repair',
  handover: 'inspection',
};

export function accessScopesOfStored(stored: readonly unknown[]): AccessScope[] {
  const found = new Set<AccessScope>();
  for (const raw of stored) {
    if (typeof raw !== 'string' || !Object.hasOwn(STORED_TO_ACCESS, raw)) continue;
    found.add(STORED_TO_ACCESS[raw]);
  }
  return ACCESS_SCOPES.filter((scope) => found.has(scope));
}

/**
 * 載入租賃代管案件的代操作事實。呼叫端必須先確認：交易是組織脈絡，而且呼叫者是案件今天經手方的成員。
 * 回 `null` 的情況：沒有有效的委託（委託管理案件不在生效中、申請無效、清單沒有這個單位、案件不是呼叫者的）。
 * 原因不分，與 `decideAccess` 對外的回應一致。
 */
export async function loadOnBehalfFacts(
  tx: OrgTx,
  caseId: string,
  now: Date = new Date(),
  /** member：呼叫者是業者組織的成員（預設）。case_member：呼叫者是案件成員（屋主、承租人），不是業者組織的成員，任職清單改走 registry.on_behalf_employments。 */
  caller: 'member' | 'case_member' = 'member',
): Promise<OnBehalfFacts | null> {
  const { rows } = await tx.query<{ scopes: string[] }>('SELECT scopes FROM registry.on_behalf_mandate($1)', [caseId]);
  if (rows.length === 0) return null;

  // 代管租賃案件看代管業別。業別層已驗證，才查任職與證書兩層
  const registration = await getMyRegistration(tx);
  const practiceEntityVerified = registration?.licenses.find((license) => license.kind === 'management')?.state === 'verified';
  const hasSignableManager = practiceEntityVerified ? signableManagers(caller === 'member' ? await listOrgEmployments(tx) : await listEmploymentsForCaseMember(tx, caseId), now).length > 0 : false;

  return {
    // 委託管理案件生效中、單位在清單上，已由 on_behalf_mandate 判定。只有它回一列時才走到這裡
    mandateCaseActive: true,
    rentalUnitInMandate: true,
    mandateScopes: accessScopesOfStored(rows[0].scopes ?? []),
    practiceEntityVerified: practiceEntityVerified === true,
    hasSignableManager,
  };
}

/**
 * 案件成員（屋主、承租人）讀業者的任職清單，只為了判斷有沒有可簽章的專任管理人員。
 * 資料庫函式只回判定要用的欄位，沒有姓名與證號，所以其餘欄位填空值。signableManagers 只看證書種類、任職與執業人員的狀態與期間。
 */
async function listEmploymentsForCaseMember(tx: OrgTx, caseId: string): Promise<OrgEmployment[]> {
  const { rows } = await tx.query<{
    result: Array<{ certificate_kind: OrgEmployment['certificateKind']; state: OrgEmployment['state']; started_on: string; ended_on: string | null; practitioner_state: OrgEmployment['practitionerState']; valid_until: string }>;
  }>('SELECT registry.on_behalf_employments($1) AS result', [caseId]);
  return rows[0].result.map((e, i) => ({
    id: String(i),
    displayName: '',
    certificateKind: e.certificate_kind,
    number: { year: '', word: '', serial: '' },
    state: e.state,
    startedOn: e.started_on,
    endedOn: e.ended_on,
    practitionerState: e.practitioner_state,
    validUntil: e.valid_until,
    consentRequired: false,
    consentedByEntity: false,
    isSelf: false,
  }));
}
