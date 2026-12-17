import type { LeasingAuthoritySendFacts, TrustItem } from '../leasing-authority/preconditions';
import { propertyStage } from '../properties/stage';
import type { MandateRequestKind, PropertyStage } from '../types';
import type { OwnershipStatus } from './status';

// 「物件通過核對後才能建立案件與送簽」的規則（MIL-205，ADR-0028 決議 5）。
// 純函式，沒有 I/O，前端與伺服器端都能匯入。節點的讀取在 repository.ts 的 `getOwnershipGate`，
// 建立案件與送簽都只經由它，不各自查節點。
//
// MIL-222：判定改成「物件已成立，而且這個組織自己的節點已核對」，也就是 `propertyStage` 等於 property。
// 新增分租單位與設備的閘（`canBuildOnProperty`）用同一個判定。資料庫側的對應是 registry.org_established_on。

/** 錯誤碼。route 回應的 `code` 欄位，畫面據此判斷。 */
export const PROPERTY_NOT_VERIFIED_CODE = 'property_not_verified' as const;

/** 固定的原因文字。ADR-0028 決議 1：文字不得因別的組織是否登錄過同一個物件而不同。 */
export const PROPERTY_NOT_VERIFIED_MESSAGE = '物件尚未通過平台的文件核對';

/** 錯誤碼。新增分租單位、設備與照片在物件成立之前被擋下時，route 回應的 `code` 欄位（MIL-222）。 */
export const PROPERTY_NOT_ESTABLISHED_CODE = 'property_not_established' as const;

/** 固定的原因文字。與物件是不是別人先登錄過無關，只看呼叫者自己的資料。 */
export const PROPERTY_NOT_ESTABLISHED_MESSAGE = '物件尚未成立，要等平台核對通過才能新增分租單位、設備與照片';

/** 節點目前送件的文件事實，給送簽前提的必要文件檢查用。 */
export interface OwnershipNodeDocuments {
  id: string;
  /** 節點有目前送件。 */
  hasSubmission: boolean;
  /** 目前送件有信託登記。 */
  trustRegistered: boolean;
  /** 信託登記的四項資料，各自有沒有填。 */
  trustItemsProvided: TrustItem[];
}

/** 這個組織對一個租賃單位的核對事實。 */
export interface OwnershipGate {
  /** 物件是否已成立（存續錨點有成立時間）。只描述呼叫者自己的物件。 */
  established: boolean;
  /**
   * 節點的狀態，含已失效（lapsed）。有未失效的節點時取它，否則取最近一個已失效的。沒有節點是 null。
   * 對外的「核對狀態」用 `toPropertyVerificationStatus`，不要直接顯示這個值。
   */
  nodeStatus: OwnershipStatus | null;
  node: OwnershipNodeDocuments | null;
  /**
   * 這個組織因為一份有效的申請看得到物件（業者，MIL-210 後半）。沒有自己的節點，nodeStatus 來自申請：已核對或待核對。
   * 送簽前提的權源種類（資料段二）看這個欄位。沒有這個欄位或是 false 代表核對事實來自自己的節點。
   */
  viaRequest?: boolean;
  /**
   * 業者因為哪幾份有效的申請持有這個單位，最早接受的在前（registry.caller_unit_grants）。只有 viaRequest 時有值。
   * 送簽前提的權源種類取第一份的種類：management 是 mandate_request，master_lease 是 master_lease。
   * 共有人同意的判定對每一份申請各問一次，任何一份達標就算達標。
   */
  requestGrants?: readonly RequestGrant[];
}

/** 業者因為有效的申請持有單位：哪一份申請，什麼種類。申請 ID 是業者自己的申請。 */
export interface RequestGrant {
  requestId: string;
  kind: MandateRequestKind;
}

type GateFacts = Pick<OwnershipGate, 'nodeStatus' | 'established'>;

/**
 * 物件已成立，而且呼叫者自己的節點已核對。建立案件、送簽、新增分租單位與設備的唯一判定條件。
 * 節點已核對但物件沒有成立的組合在資料上不會出現（核對通過與成立在同一個交易），這裡仍然擋下，fail closed。
 */
export function isVerified(gate: GateFacts): boolean {
  return propertyStage(gate) === 'property';
}

/** 建立案件：只有已成立而且節點已核對的物件能放行。 */
export function canCreateCase(gate: GateFacts): boolean {
  return isVerified(gate);
}

/** 送簽：只有已成立而且節點已核對的物件能放行。待驗證、驗證失敗、已失效與沒有節點都擋下。 */
export function canSendContract(gate: GateFacts): boolean {
  return isVerified(gate);
}

/**
 * 新增分租單位、設備與照片：與建立案件同一個判定（MIL-222）。物件還在申請階段，或所有權已變更，都擋下。
 * 輸入是物件已有的 `stage`（`propertyStage` 的結果），不另外查。
 */
export function canBuildOnProperty(property: { stage: PropertyStage }): boolean {
  return property.stage === 'property';
}

/**
 * 把核對事實轉成送簽前提要的權源事實（`checkSendPreconditions` 的 `leasingAuthority`）。
 * 節點是所有權（kind: ownership）。必要文件取自目前送件：有送件就視為謄本與取得時間已提供。
 * 沒有節點時 primaryAuthority 是 null，並設 propertyNotVerified，原因只列「物件尚未通過平台的文件核對」。
 * 有節點時由節點狀態的原因說明（待驗證、驗證失敗、已失效），不重複列物件原因。
 */
export function leasingAuthorityFactsOf(rentalUnitId: string, gate: OwnershipGate): LeasingAuthoritySendFacts {
  const base = { rentalUnitId, hasPendingSuspectedDuplicate: false };
  // 節點已核對但物件沒有成立：不放行（與 isVerified 同一個判定）
  if (gate.nodeStatus === 'verified' && !gate.established) return { ...base, primaryAuthority: null, propertyNotVerified: true };
  // 業者因為有效的申請持有單位：出租權源是申請（MIL-210 後半資料段二）。沒有節點，也沒有文件要補。
  // 申請無效時 viaRequest 不成立，gate 的 nodeStatus 是 null，落到下面「沒有節點」的結果，原因與沒有權源相同
  const grant = gate.requestGrants?.[0];
  if (gate.viaRequest && gate.nodeStatus === 'verified' && grant) {
    return {
      ...base,
      propertyNotVerified: false,
      primaryAuthority: {
        id: grant.requestId,
        kind: grant.kind === 'master_lease' ? 'master_lease' : 'mandate_request',
        status: 'verified',
        providedDocuments: [],
      },
    };
  }
  if (!gate.node || gate.nodeStatus === null) return { ...base, primaryAuthority: null, propertyNotVerified: true };
  return {
    ...base,
    propertyNotVerified: false,
    primaryAuthority: {
      id: gate.node.id,
      kind: 'ownership',
      status: gate.nodeStatus,
      providedDocuments: gate.node.hasSubmission ? ['registry_transcript', 'transcript_obtained_at'] : [],
      trust: gate.node.trustRegistered
        ? { registered: true, providedItems: gate.node.trustItemsProvided }
        : { registered: false },
    },
  };
}
