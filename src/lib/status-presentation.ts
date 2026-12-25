// 狀態呈現表（MIL-172、MIL-167、ADR-0090）：同一個狀態在每一頁同名、同色。
// 純資料與純函式，client 與 server 都能用。只管狀態的名稱與色調，狀態轉移不在這裡。
// 法定稱謂走 src/lib/labels 的標籤對照表（MIL-122）。合約狀態的不分類型名稱在 types.ts 的 CONTRACT_STATUS_LABELS，
// 單一合約的待簽署狀態用 contractStatusLabel 帶法定稱謂（MIL-232），這裡只決定色調。
// 新增狀態值時：型別（Record）會要求補進這張表，src/lib/status-presentation.test.ts 也會失敗。

import type { StatutoryCaseKind } from './cases/case-kind';
import type { CaseState } from './cases/transitions';
import type { CertificateState } from './inspection-certificates/types';
import type { InquiryStatus } from './inquiries/repository';
import type { ListingStatus } from './listings/repository';
import type { DocumentCheckResult, OwnershipItemStatus } from './ownership/review-status';
import type { LicensePhase } from './practice-entities/applicant';
import type { QueueStatus } from './practice-entities/queue-status';
import type { CredentialState } from './registry-rules';
import type { PractitionerPhase } from './practice-entities/display';
import type { AuthorityStatus, LeaseState } from './owner-overview';
import { NO_OWN_CASE_LABEL } from './owner-overview-messages';
import type { PeriodStatus } from './receivables';
import { signerRoleTitle, type ContractType } from './labels';
import {
  CONTRACT_STATUS_LABELS,
  type CoOwnerConsentStatus,
  type ContractStatus,
  type MandateRequestStatus,
  type PropertyStage,
  type PropertyVerificationStatus,
  type RegistrationStep,
} from './types';

/** 色調只有 5 種，對應 legacy-antd-theme.yaml 的語意色：中性（灰階）、進行中（primary）、成功、警告、錯誤。 */
export const STATUS_TONES = ['neutral', 'progress', 'success', 'warning', 'error'] as const;
export type StatusTone = (typeof STATUS_TONES)[number];

/**
 * 色調對到後台設計系統的四種狀態色（#1132，ReUI 主題的語意代號第 3 組）：資訊、成功、警告、危險。中性（灰階）不屬於四種，維持 ReUI 的淡灰標籤。
 * 這是業務狀態對到狀態色的唯一對照表：狀態標籤的 data-tone 照色調名稱寫出，src/components/reui/theme-reui.css 的 --tone-* 規則
 * 照這張表接到 --state-*，兩邊是否一致由 src/lib/ui-structure/reui-tokens.guard.test.ts 檢查。
 */
export type DesignState = 'info' | 'success' | 'warning' | 'danger';
export const TONE_STATE: Record<StatusTone, DesignState | null> = {
  neutral: null,
  progress: 'info',
  success: 'success',
  warning: 'warning',
  error: 'danger',
};

/** 狀態種類與各自的狀態值。新增種類在這裡加一列，並在下方 PRESENTATION 補表。 */
export interface StatusValues {
  /** 合約狀態。 */
  contract: ContractStatus;
  /** 案件狀態（租賃案件與委託管理案件）。 */
  case: CaseState;
  /**
   * 案件種類（ADR-0030）：租賃、委託管理、包租、轉租。不是狀態，但名稱與色調同樣只能有一份。
   * 包租案件指屋主租給包租業者那一份，轉租案件指包租業者租給承租人那一份，見 cases/case-kind.ts。
   */
  caseKind: StatutoryCaseKind;
  /** 審核台項目的狀態。 */
  reviewItem: QueueStatus;
  /** 應收期別的入帳狀態（MIL-125）。逾期是顯示狀態：每日排程已判定逾期，而且期別仍未足額。 */
  receivablePeriod: PeriodStatus | 'overdue';
  /** 物件對外的文件核對狀態（MIL-196，ADR-0028 決議 2）。只由文件核對決定，不讀 registry.anchors.status。 */
  propertyVerification: PropertyVerificationStatus;
  /** 一個組織看一筆登錄的階段（MIL-221）。物件列表只用到已成立與所有權已變更。判定在 src/lib/properties/stage.ts。 */
  propertyStage: PropertyStage;
  /** 登錄申請的子狀態（MIL-221）。被個案擋住的申請與平台核對中相同。 */
  registrationStep: RegistrationStep;
  /** 審核台出租權源項目的狀態（MIL-201）。只給平台營運者看，登錄的一方看不到 held。 */
  ownershipItem: OwnershipItemStatus;
  /** 文件核對的單項比對結果：建號是否與謄本相符、登記名義人是否與主張的所有權人相符（MIL-201）。 */
  documentCheck: DocumentCheckResult;
  /** 收款帳戶的使用狀態（MIL-181）。 */
  paymentAccount: 'active' | 'inactive';
  /** 執業主體各業別的送件進度（MIL-181）。「尚未送件」是這個種類唯一的名稱，證書端的進度共用同一個詞。 */
  licensePhase: LicensePhase;
  /** 執業人員證書、任職與同意書的進度（MIL-181）。 */
  practitionerPhase: PractitionerPhase;
  /** 業別或證書的驗證狀態（MIL-181）：待驗證、已驗證、已失效。 */
  credentialState: CredentialState;
  /** 屋主資產總覽每個租賃單位的合約狀態（MIL-182）。 */
  leaseState: LeaseState;
  /** 租賃單位的出租權源驗證狀態（MIL-182）。 */
  leaseAuthority: AuthorityStatus;
  /** 委託管理申請與住宅包租申請的狀態（MIL-206）。值是讀取時判定的狀態，含依期限判定的已失效。 */
  mandateRequest: MandateRequestStatus;
  /** 共有人同意書的狀態（MIL-227）。營運者端與屋主端共用。已失效是通過之後共有人撤回同意。 */
  coOwnerConsent: CoOwnerConsentStatus;
  /** 點交證明的狀態（MIL-138）。失效的原因（拒簽、撤回、作廢）另寫在 labels/certificate-labels.ts，不拆成狀態。 */
  inspectionCertificate: CertificateState;
  /** 刊登的狀態（#763，ADR-0101）。下架的原因另寫在 listings/display.ts，不拆成狀態。 */
  listing: ListingStatus;
  /** 詢問的處理狀態（#763）。已擬約由擬約時寫入，已聯絡與已結束由刊登者手動標記。 */
  inquiry: InquiryStatus;
}
export type StatusKind = keyof StatusValues;
export type StatusValueOf<K extends StatusKind> = StatusValues[K];

export interface StatusView {
  label: string;
  tone: StatusTone;
}

const contractView = (status: ContractStatus, tone: StatusTone): StatusView => ({
  label: CONTRACT_STATUS_LABELS[status],
  tone,
});

/**
 * 單一合約的狀態名稱。待簽署的兩個狀態帶當事人的法定稱謂，例如「待承租人簽」「待出租人簽」（MIL-232）。
 * 沒有合約類型時（例如混合列表的分頁）用不分類型的寫法。
 */
export function contractStatusLabel(status: ContractStatus, contractType?: ContractType): string {
  if (!contractType) return CONTRACT_STATUS_LABELS[status];
  if (status === 'awaiting_tenant') return `待${signerRoleTitle('party_b', contractType)}簽`;
  if (status === 'awaiting_landlord') return `待${signerRoleTitle('party_a', contractType)}簽`;
  return CONTRACT_STATUS_LABELS[status];
}

const PRESENTATION: { [K in StatusKind]: Record<StatusValues[K], StatusView> } = {
  contract: {
    draft: contractView('draft', 'neutral'),
    awaiting_tenant: contractView('awaiting_tenant', 'progress'),
    awaiting_landlord: contractView('awaiting_landlord', 'progress'),
    awaiting_practitioner: contractView('awaiting_practitioner', 'progress'),
    completed: contractView('completed', 'success'),
    declined: contractView('declined', 'error'),
    voided: contractView('voided', 'warning'),
  },
  case: {
    draft: { label: '草稿', tone: 'neutral' },
    signing: { label: '簽署中', tone: 'progress' },
    active: { label: '生效中', tone: 'success' },
    move_out: { label: '退租中', tone: 'warning' },
    settling: { label: '結算中', tone: 'warning' },
    closed: { label: '已結案', tone: 'neutral' },
    aborted: { label: '已放棄', tone: 'neutral' },
    terminated: { label: '已終止', tone: 'warning' },
    expired: { label: '已到期', tone: 'warning' },
  },
  caseKind: {
    lease: { label: '租賃案件', tone: 'neutral' },
    management: { label: '委託管理案件', tone: 'neutral' },
    master_lease: { label: '包租案件', tone: 'neutral' },
    sublease: { label: '轉租案件', tone: 'neutral' },
    letting_mandate: { label: '委託租賃案件', tone: 'neutral' },
  },
  reviewItem: {
    open: { label: '待核對', tone: 'progress' },
    resolved: { label: '已結案', tone: 'neutral' },
  },
  receivablePeriod: {
    unpaid: { label: '未入帳', tone: 'neutral' },
    partial: { label: '部分入帳', tone: 'warning' },
    paid: { label: '已入帳', tone: 'success' },
    overdue: { label: '逾期', tone: 'error' },
    cancelled: { label: '已取消', tone: 'neutral' },
  },
  propertyVerification: {
    // 「已核對」的說明文字固定為「平台已比對出租權源文件」（VERIFIED_NOTE，src/lib/ownership/messages.ts），不寫成保證
    pending_verification: { label: '待平台核對文件', tone: 'progress' },
    verified: { label: '已核對', tone: 'success' },
    failed: { label: '文件不符', tone: 'error' },
  },
  propertyStage: {
    property: { label: '已成立', tone: 'success' },
    ownership_changed: { label: '所有權登記已變更', tone: 'warning' },
    registration: { label: '登錄申請', tone: 'progress' },
  },
  registrationStep: {
    awaiting_transcript: { label: '待交謄本', tone: 'warning' },
    under_review: { label: '平台核對中', tone: 'progress' },
    failed: { label: '未通過', tone: 'error' },
  },
  ownershipItem: {
    pending: { label: '待核對', tone: 'progress' },
    overdue: { label: '超過 1 個工作日', tone: 'warning' },
    held: { label: '待處理', tone: 'warning' },
    verified: { label: '已通過', tone: 'success' },
    failed: { label: '不符', tone: 'error' },
    superseded: { label: '已被取代', tone: 'neutral' },
  },
  documentCheck: {
    pending: { label: '待判定', tone: 'neutral' },
    match: { label: '相符', tone: 'success' },
    mismatch: { label: '不符', tone: 'error' },
  },
  paymentAccount: {
    active: { label: '使用中', tone: 'success' },
    inactive: { label: '已停用', tone: 'neutral' },
  },
  licensePhase: {
    not_submitted: { label: '尚未送件', tone: 'neutral' },
    awaiting_review: { label: '待核對', tone: 'progress' },
    needs_resubmission: { label: '待補件', tone: 'warning' },
    verified: { label: '已驗證', tone: 'success' },
    lapsed: { label: '已失效', tone: 'error' },
  },
  practitionerPhase: {
    not_submitted: { label: '尚未送件', tone: 'neutral' },
    awaiting_review: { label: '待核對', tone: 'progress' },
    needs_resubmission: { label: '待補件', tone: 'warning' },
    verified: { label: '已驗證', tone: 'success' },
    lapsed: { label: '已失效', tone: 'error' },
    ended: { label: '已失效', tone: 'error' },
  },
  credentialState: {
    pending: { label: '待驗證', tone: 'neutral' },
    verified: { label: '已驗證', tone: 'success' },
    lapsed: { label: '已失效', tone: 'error' },
  },
  leaseState: {
    vacant: { label: NO_OWN_CASE_LABEL, tone: 'neutral' },
    draft: { label: '草擬中', tone: 'neutral' },
    signing: { label: '簽約中', tone: 'progress' },
    active: { label: '出租中', tone: 'success' },
    move_out: { label: '退租中', tone: 'progress' },
    settling: { label: '押金結算中', tone: 'progress' },
  },
  leaseAuthority: {
    verified: { label: '已驗證', tone: 'success' },
    pending: { label: '待驗證', tone: 'warning' },
    failed: { label: '驗證失敗', tone: 'error' },
    expired: { label: '已失效', tone: 'error' },
  },
  mandateRequest: {
    pending_owner: { label: '待屋主確認', tone: 'progress' },
    pending_practice: { label: '待業者接受', tone: 'progress' },
    accepted: { label: '已接受', tone: 'success' },
    declined: { label: '未接受', tone: 'neutral' },
    withdrawn: { label: '已收回', tone: 'neutral' },
    ended: { label: '已結束', tone: 'neutral' },
    completed: { label: '已完成', tone: 'success' },
    expired: { label: '已失效', tone: 'warning' },
  },
  coOwnerConsent: {
    pending_review: { label: '待核對', tone: 'progress' },
    verified: { label: '已通過', tone: 'success' },
    rejected: { label: '已退回', tone: 'warning' },
    ended: { label: '已失效', tone: 'warning' },
    withdrawn: { label: '已撤下', tone: 'neutral' },
  },
  inspectionCertificate: {
    generated: { label: '待送簽', tone: 'neutral' },
    signing: { label: '簽署中', tone: 'progress' },
    completed: { label: '已完成', tone: 'success' },
    lapsed: { label: '已失效', tone: 'warning' },
  },
  listing: {
    draft: { label: '草稿', tone: 'neutral' },
    published: { label: '刊登中', tone: 'success' },
    unlisted: { label: '已下架', tone: 'neutral' },
  },
  inquiry: {
    new: { label: '待聯絡', tone: 'progress' },
    contacted: { label: '已聯絡', tone: 'progress' },
    drafted: { label: '已擬約', tone: 'success' },
    closed: { label: '已結束', tone: 'neutral' },
  },
};

/** 查某個狀態的名稱與色調。 */
export function statusPresentation<K extends StatusKind>(
  kind: K,
  value: StatusValues[K],
  /** 只對合約狀態有效：帶入合約類型時，待簽署的狀態用法定稱謂。 */
  options: { contractType?: ContractType } = {},
): StatusView {
  const view = (PRESENTATION[kind] as Record<StatusValues[K], StatusView>)[value];
  if (kind === 'contract' && options.contractType) {
    return { ...view, label: contractStatusLabel(value as ContractStatus, options.contractType) };
  }
  return view;
}

/** 色調對應 antd Tag 的語意色（antd 依 legacy-antd-theme.yaml 的 semantic-* 與 primary 派生）。 */
export type TagColor = 'default' | 'processing' | 'success' | 'warning' | 'error';

const TONE_TAG_COLORS: Record<StatusTone, TagColor> = {
  neutral: 'default',
  progress: 'processing',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

export const toneTagColor = (tone: StatusTone): TagColor => TONE_TAG_COLORS[tone];

/** 某一種狀態有哪些值，依表中的順序。 */
export function statusValues<K extends StatusKind>(kind: K): StatusValues[K][] {
  return Object.keys(PRESENTATION[kind]) as StatusValues[K][];
}

/** 某一種狀態的「值 → 名稱」對照。給仍用舊 LABELS 常數的呼叫端，讓名稱只有一份定義。 */
export function statusLabelMap<K extends StatusKind>(kind: K): Record<StatusValues[K], string> {
  const table = PRESENTATION[kind] as Record<StatusValues[K], StatusView>;
  return Object.fromEntries(Object.entries(table).map(([value, view]) => [value, (view as StatusView).label])) as Record<
    StatusValues[K],
    string
  >;
}

/** 某一種狀態的「值 → antd Tag 顏色」對照。給仍用舊 COLORS 常數的呼叫端，讓顏色只有一份定義。 */
export function statusTagColorMap<K extends StatusKind>(kind: K): Record<StatusValues[K], TagColor> {
  const table = PRESENTATION[kind] as Record<StatusValues[K], StatusView>;
  return Object.fromEntries(
    Object.entries(table).map(([value, view]) => [value, toneTagColor((view as StatusView).tone)]),
  ) as Record<StatusValues[K], TagColor>;
}
