import { authorize, bindAccessContext, checkAccess, Forbidden } from './authorize';
import { getContract, getContractCase, getContractRelations, listContractEvents } from './contracts';
import { requestContext } from './current-request-context';
import { withTx } from './pg/database';
import { isUlid } from './pg/ulid';
import { loadCoOwnerConsentFacts } from './ownership/consent-facts';
import { consentNoticeOfFacts, type ConsentNotice } from './ownership/consent-notice';
import { getMandateItems } from './mandate-schedule/repository';
import type { MandateItem } from './mandate-schedule';
import { getPracticeRegistry } from './practice-registry';
import { getAssignments } from './practitioner-assignment/repository';
import { loadSeatBadges } from './practitioner-assignment/badges';
import { loadPrintedPractitionersWithParties } from './practitioner-assignment/service';
import { getCertificateBadges } from './practitioners';
import type { CertificateBadge } from './registry-rules';
import type { PrintedPractitioner } from './practitioner-assignment/seats';
import { getProperty } from './properties';
import { toDbContext } from './request-context';
import { loadContractRoutingFacts } from './signature-routing/repository';
import { signatureRecordDetails } from './signature-records/detail';
import { listSignatureRecords, listSignatureRecordSigners } from './signature-records/repository';
import type { SignatureRecordDetail } from './signature-records/types';
import { listSigningLapses } from './signing-lapse/repository';
import type { SigningLapseDetail } from './signing-lapse/types';
import { contractSubject, signing } from './signing-module';
import type { SigningProgress } from './signing-module/sign-task-store';
import type { Contract, ContractEvent, ContractFile, ContractRelations } from './types';

// 合約詳情的資料載入（MIL-175）。詳情頁在 server component 呼叫它，client component 只管畫面與操作。
// 讀的資料與原本詳情頁打的 7 支 GET API 相同：合約與衍生鏈、簽署進度、歷程、文件、已指派的執業人員、
// 簽章紀錄、簽署中失效紀錄。簽署模式（mock）與物件顯示編碼也在這裡一併帶出。

export interface ContractDetailData {
  contract: Contract;
  relations: ContractRelations;
  /** 所屬的案件，麵包屑用。沒有案件的舊合約是 null。 */
  parentCase: { id: string; title: string } | null;
  signingProgress: SigningProgress | null;
  events: ContractEvent[];
  files: ContractFile[];
  /** 已指派的執業人員，以席位 rule_id 為鍵。 */
  practitioners: Record<string, PrintedPractitioner>;
  /** 已指派的執業人員的證書標章，以席位 rule_id 為鍵（MIL-189）。現況的標章，沒有標章的席位不在裡面。 */
  practitionerBadges: Record<string, CertificateBadge>;
  signatureRecords: SignatureRecordDetail[];
  signingLapses: SigningLapseDetail[];
  /** 物件的顯示編碼。沒有物件讀取權限或讀不到物件時是 undefined，畫面不顯示這一列。 */
  displayCode: string | null | undefined;
  /** 簽署模式是 mock。 */
  mock: boolean;
  /** 委託標的清單（MIL-212 畫面段甲）。只有委託管理合約有，其他合約類型是 null。 */
  mandateItems: MandateItem[] | null;
  /** 草稿合約的共有人同意說明（MIL-226 畫面段）。已送簽、已達門檻、單獨所有、轉租或沒有所有權部時是 null。 */
  coOwnerConsent: ConsentNotice | null;
}

export type ContractDetailLoad =
  | ({ kind: 'ok' } & ContractDetailData)
  // 格式錯誤的 ID、別的組織的 ID、不存在的 ID、沒有查看權限，對外同一個畫面（P0-02 AC1）
  | { kind: 'not_found' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入一份合約的詳情。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 readInOrgTx，才能把拒絕轉成 401、403 的回應。
 */
export async function loadContractDetail(id: string): Promise<ContractDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };

  let read;
  try {
    read = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'contract.read', { type: 'contract', id });
      const contract = await getContract(tx, id);
      if (!contract) return null;
      const records = await listSignatureRecords(tx, id);
      // 顯示編碼是輔助資訊：沒有物件讀取權限時，詳情照常顯示
      const canReadProperty = contract.property_id
        ? (await checkAccess(tx, 'property.read', { type: 'property', id: contract.property_id })).allowed
        : false;
      return {
        contract,
        relations: await getContractRelations(tx, contract),
        parentCase: await getContractCase(tx, id),
        events: await listContractEvents(tx, id),
        mandateItems: contract.contract_type === 'management' ? await getMandateItems(tx, id) : null,
        routing: await loadContractRoutingFacts(tx, id),
        assignments: await getAssignments(tx, id),
        records,
        signers: records.length > 0 ? await listSignatureRecordSigners(tx, id) : new Map(),
        lapses: await listSigningLapses(tx, id),
        // 只有草稿需要：送簽前的門檻說明。事實由伺服器端依合約與物件決定，與送簽前提共用同一組事實
        coOwnerConsent:
          contract.status === 'draft' ? consentNoticeOfFacts(await loadCoOwnerConsentFacts(tx, contract), contract.contract_type) : null,
        displayCode:
          canReadProperty && contract.property_id
            ? ((await getProperty(tx, contract.property_id))?.unit?.display_code ?? null)
            : undefined,
      };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
  if (!read) return { kind: 'not_found' };

  // 簽署任務、文件與執業人員登錄在交易外讀（簽署任務在簽署模組，登錄是外部來源，ADR-0012 決議 10）
  const subject = contractSubject(id);
  const resolution = getPracticeRegistry();
  const [signingProgress, files, printed, signatureRecords, mode] = await Promise.all([
    signing.getProgress(subject),
    signing.listFiles(subject),
    read.routing.ok
      ? loadPrintedPractitionersWithParties(
          read.routing.facts,
          read.assignments.map(({ slot, entityId, practitionerId, partySignerId }) => ({ slot, entityId, practitionerId, partySignerId })),
          resolution
        )
      : Promise.resolve({ printed: {}, partyIds: {} }),
    signatureRecordDetails(read.records, read.signers),
    signing.mode(),
  ]);

  // 標章是證書層的現況，在交易裡查。讀取權限同合約詳情，只回 party ID、證書種類與核對日
  const practitionerBadges = await loadSeatBadges(printed.partyIds, (partyIds) =>
    withTx(toDbContext(rc), (tx) => getCertificateBadges(tx, partyIds))
  );

  return {
    kind: 'ok',
    contract: read.contract,
    relations: read.relations,
    signingProgress,
    events: read.events,
    // 物件 key 是儲存層的位置，不對外；SHA-256 對外給（MIL-87）
    // 回應形狀與 GET /api/contracts/[id]/files 相同。型別沿用 ContractFile（它的 id 還是舊的數字型別，實際是字串）
    files: files.map(({ object_key, ...rest }) => {
      void object_key;
      return { ...rest, contract_id: id };
    }) as unknown as ContractFile[],
    practitioners: printed.printed,
    practitionerBadges,
    signatureRecords,
    signingLapses: read.lapses,
    displayCode: read.displayCode,
    parentCase: read.parentCase,
    mock: mode === 'mock',
    coOwnerConsent: read.coOwnerConsent,
    mandateItems: read.mandateItems,
  };
}
