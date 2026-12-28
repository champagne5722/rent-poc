import { authorize, bindAccessContext, Forbidden } from './authorize';
import { getCaseSourceRequestId } from './case-store/repository';
import { lockedPartyRolesOf } from './contract-locked-parties';
import { getContract, getContractCase, getContractCaseId } from './contracts';
import { withPayeeAccount } from './contracts/payee-account';
import { withPlatformParties } from './contracts/platform-parties';
import { requestContext } from './current-request-context';
import { getMandateItems } from './mandate-schedule/repository';
import type { MandateItem } from './mandate-schedule';
import { withTx } from './pg/database';
import { isUlid } from './pg/ulid';
import { loadMasterLeaseSendFacts } from './master-lease-validity/facts';
import { loadCoOwnerConsentFacts } from './ownership/consent-facts';
import { loadLeasingAuthorityFacts } from './ownership/send-facts';
import { buildPractitionerPayload, type PractitionerPayload } from './practitioner-assignment/payload';
import { getAssignments } from './practitioner-assignment/repository';
import { toDbContext } from './request-context';
import { loadContractRoutingFacts } from './signature-routing/repository';
import type { Contract, ContractPartyRole } from './types';

// 建約精靈（草稿續編）的資料載入（MIL-176）。精靈頁在 server component 呼叫它，client component 只管步驟與互動。
// 讀的資料與原本精靈載入時打的三支 GET API 相同：合約、委託標的清單（只有委託管理合約）、指派資料。
// 存檔後重讀指派資料仍走 GET /api/contracts/[id]/practitioners，那是操作後的更新，不是首屏載入。

export interface ContractWizardData {
  contract: Contract;
  /** 所屬的案件，麵包屑用。沒有案件的舊合約是 null。 */
  parentCase: { id: string; title: string } | null;
  /** 委託標的清單。沒有清單的合約類型是 null。 */
  mandateItems: MandateItem[] | null;
  /** 指派資料。分流條件無效時是 null，由畫面退回第①步改條件。 */
  practitioners: PractitionerPayload | null;
  /** 伺服器鎖住的當事人角色（委託管理、來自申請的包租、租賃代管的甲方，MIL-212 畫面段甲）。畫面停用這幾方的姓名與 Email。 */
  lockedPartyRoles: ContractPartyRole[];
}

export type ContractWizardLoad =
  | ({ kind: 'ok' } & ContractWizardData)
  // 格式錯誤的 ID、別的組織的 ID、不存在的 ID、沒有查看權限，對外同一個畫面（P0-02 AC1）
  | { kind: 'not_found' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入精靈要用的資料。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 readInOrgTx，才能把拒絕轉成 401、403 的回應。
 */
export async function loadContractWizard(id: string): Promise<ContractWizardLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };

  let read;
  try {
    read = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const found = await getContract(tx, id);
      if (!found) return null;
      // 乙方在案件更正過 email 時帶入更正後的（#1268），和 GET /api/contracts/[id] 相同
      // 收款帳號（#1336）：讀得到完整帳號的身分帶入完整帳號，和 GET /api/contracts/[id] 相同
      const contract = await withPayeeAccount(tx, await withPlatformParties(tx, found));
      const routing = await loadContractRoutingFacts(tx, id);
      const caseId = contract.contract_type === 'master_lease' ? await getContractCaseId(tx, id) : null;
      return {
        contract,
        parentCase: await getContractCase(tx, id),
        lockedPartyRoles: lockedPartyRolesOf({
          contractType: contract.contract_type,
          routing: routing.ok ? routing.facts : null,
          hasSourceRequest: caseId ? (await getCaseSourceRequestId(tx, caseId)) !== null : false,
        }),
        mandateItems: contract.contract_type === 'management' ? await getMandateItems(tx, id) : null,
        routing,
        stored: await getAssignments(tx, id),
        leasingAuthority: await loadLeasingAuthorityFacts(tx, contract),
        coOwnerConsent: await loadCoOwnerConsentFacts(tx, contract),
        masterLease: await loadMasterLeaseSendFacts(tx, contract),
      };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
  if (!read) return { kind: 'not_found' };

  // 登錄查詢在交易外（ADR-0012 決議 10）
  const practitioners = read.routing.ok
    ? await buildPractitionerPayload({
        contract: read.contract,
        // 已帶入完整帳號，和預覽 PDF 印的相同
        previewContract: read.contract,
        routing: read.routing,
        assignments: read.stored.map(({ slot, entityId, practitionerId, partySignerId }) => ({ slot, entityId, practitionerId, partySignerId })),
        leasingAuthority: read.leasingAuthority,
        coOwnerConsent: read.coOwnerConsent,
        masterLease: read.masterLease,
        ...(read.mandateItems ? { mandateItems: read.mandateItems } : {}),
      })
    : null;
  return { kind: 'ok', contract: read.contract, parentCase: read.parentCase, mandateItems: read.mandateItems, practitioners, lockedPartyRoles: read.lockedPartyRoles };
}
