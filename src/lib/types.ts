// 領域型別與詞彙，術語定義見 repo 根目錄 GLOSSARY.md

import type { BusinessType, StatutoryCaseKind } from './cases';
import { PRACTITIONER_TITLE, TERMS } from './labels';
import type { LettingMandateFields } from './letting-mandate/types';
import type { OwnershipType, RegistrationReason } from './ownership/roster';
import type { StatusAnnex } from './status-annex/types';
import type { ConditionAnnex, OperatorRepairAnnex, RepairAnnex } from './master-lease-annex/types';
import type { PremisesMark } from './premises-mark/types';
import type { TenantRepairAnnex } from './lease-notice/repair-annex-types';

export const PROPERTY_TYPES = ['整層住家', '套房', '雅房'] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

// 設備詞彙庫的平台預設項目（ADR-0008）：每個組織第一次用到詞彙庫時，由 properties 的 repository 補進 org.equipment_vocabulary，
// 房東自訂項目與這些項目同一份字典，之後一律從資料庫讀，不再直接引用這個常數當選項。
export const EQUIPMENT_OPTIONS = [
  '冷氣',
  '洗衣機',
  '冰箱',
  '熱水器',
  '床',
  '衣櫃',
  '書桌',
  '網路',
  '第四台',
  '瓦斯爐',
] as const;

// 動產類別的性質（#508，規格 #461）：實體或服務。建立後不得改。服務不計入動產的數量。
export const MOVABLE_CATEGORY_NATURES = ['physical', 'service'] as const;
export type MovableCategoryNature = (typeof MOVABLE_CATEGORY_NATURES)[number];

// 動產類別：動產的上層分類，平台預設六個，組織能新增自己的。不得刪除，只能停用。
export interface MovableCategory {
  id: string; // ULID
  name: string;
  nature: MovableCategoryNature;
  is_custom: boolean;
  is_disabled: boolean;
  created_at: string;
}

// 設備詞彙庫的一筆項目（動產的「種類」）：組織層級的字典，平台預設與自訂項目差在 is_custom。
// 每個種類屬於一個類別（#508）。停用的種類，或停用類別底下的種類，新登記時不出現。
export interface EquipmentVocabularyItem {
  id: string; // ULID（ADR-0012 決議 9）
  name: string;
  is_custom: boolean;
  created_at: string;
  category_id: string;
  category_name: string;
  category_nature: MovableCategoryNature;
  is_disabled: boolean;
}

// 動產的使用狀態（#509，規格 #461）：只能從使用中到不再使用，不能恢復。
export const MOVABLE_STATUSES = ['in_use', 'retired'] as const;
export type MovableStatus = (typeof MOVABLE_STATUSES)[number];

// 不再使用的原因：汰換、報廢、移出、登錄錯誤。
export const MOVABLE_RETIRE_REASONS = ['replaced', 'scrapped', 'removed_out', 'entry_error'] as const;
export type MovableRetireReason = (typeof MOVABLE_RETIRE_REASONS)[number];

// 動產：使用者自己申報的資產，屬於登記它的組織。類別由種類決定，不存在動產上（這裡的類別欄位來自種類）。
// 性質是服務的類別沒有數量欄位，quantity 固定是 1。日期欄位是 YYYY-MM-DD。
export interface Movable {
  id: string; // ULID
  kind_id: string;
  kind_name: string;
  category_id: string;
  category_name: string;
  category_nature: MovableCategoryNature;
  name: string | null;
  quantity: number;
  condition_note: string | null;
  acquired_on: string | null;
  /** 放在哪個租賃單位。空值是沒有放在任何租賃單位。 */
  rental_unit_id: string | null;
  location_note: string | null;
  status: MovableStatus;
  retired_reason: MovableRetireReason | null;
  retired_on: string | null;
  replaces_id: string | null;
  split_from_id: string | null;
  created_at: string;
  updated_at: string;
  created_by_party_id: string | null;
  updated_by_party_id: string | null;
}

// 設備清單的一項：種類名稱加數量（quantity 為 >= 1 的整數）。讀取時由租賃單位裡使用中的動產推導，不另外存。
// 修繕責任與備註屬合約層的設備附件，不在這裡（GLOSSARY.md）。
export interface EquipmentItem {
  name: string;
  quantity: number;
}

// 修繕責任（GLOSSARY.md）：設備附件每列的修繕歸屬，預設出租人（呼應內政部範本第八條精神）。
// 只存在合約層，動產不記責任。
export const REPAIR_RESPONSIBILITIES = ['landlord', 'tenant'] as const;
export type RepairResponsibility = (typeof REPAIR_RESPONSIBILITIES)[number];

export const REPAIR_RESPONSIBILITY_LABELS: Record<RepairResponsibility, string> = {
  landlord: TERMS.lessor,
  tenant: TERMS.lessee,
};

// 設備附件的提供者（規格 #461）：主辦組織自己的動產，或產權擁有方放在同一個租賃單位的動產。PDF 不印。
export const EQUIPMENT_PROVIDERS = ['host', 'owner'] as const;
export type EquipmentProvider = (typeof EQUIPMENT_PROVIDERS)[number];

export const EQUIPMENT_PROVIDER_LABELS: Record<EquipmentProvider, string> = {
  host: '主辦組織',
  owner: '產權擁有方',
};

// 設備附件的一列（ADR-0008、規格 #461）：動產編號、提供者、項目（種類名稱）、數量、修繕責任、備註。
// 同名可以有多列（兩台不同型號的冷氣是兩件動產），同一件動產只列一次。點交與修繕用動產編號對照。
export interface EquipmentAnnexRow {
  movableId: string;
  provider: EquipmentProvider;
  name: string;
  quantity: number;
  repair: RepairResponsibility;
  note: string;
}

/**
 * 物件對外的文件核對狀態（ADR-0028 決議 2，MIL-201）。只由所有權節點決定，不讀 registry.anchors.status。
 * 待平台核對文件：還沒送文件、文件待核對，或節點已失效。已核對：說明文字固定為「平台已比對出租權源文件」。
 * 文件不符：兩項比對有一項不符，使用者修正後能重新送出。
 */
export const PROPERTY_VERIFICATION_STATUSES = ['pending_verification', 'verified', 'failed'] as const;
export type PropertyVerificationStatus = (typeof PROPERTY_VERIFICATION_STATUSES)[number];

/**
 * 一個組織看一筆登錄的階段（MIL-221，ADR-0031）。判定函式是 src/lib/properties/stage.ts 的 propertyStage。
 * - property：物件已成立，而且這個組織自己的所有權節點已核對。
 * - ownership_changed：物件已成立，但這個組織的節點已失效（後來的一方成立之後的先前一方）。唯讀，只能封存。
 * - registration：其他情況，是登錄申請。
 */
export const PROPERTY_STAGES = ['property', 'ownership_changed', 'registration'] as const;
export type PropertyStage = (typeof PROPERTY_STAGES)[number];

/**
 * 登錄申請的子狀態（MIL-221）。判定函式是 src/lib/properties/stage.ts 的 registrationStep。
 * 被個案擋住（held）的申請與一般的平台核對中，對外完全相同，都是 under_review。
 */
export const REGISTRATION_STEPS = ['awaiting_transcript', 'under_review', 'failed'] as const;
export type RegistrationStep = (typeof REGISTRATION_STEPS)[number];

/** 所有權節點的狀態（ADR-0026 決議 2）。轉移規則在 src/lib/ownership/status.ts。 */
export type OwnershipNodeStatus = 'pending_verification' | 'verified' | 'failed' | 'lapsed';

/** 謄本顯示信託登記時，使用者補的四項資料（ADR-0026 決議 1）。 */
export interface OwnershipTrustView {
  registered_owner: string;
  /** 唯讀成員沒有這個欄位（#416、#1272）：欄位不存在是沒有權限，空字串才是沒填。 */
  related_parties?: string;
  registration_status: string;
  lease_clause: string;
}

/** 一次謄本送件。不含原檔的 key 與 SHA-256：原檔只經 GET /api/properties/[id]/ownership/file 讀，每次讀取寫稽核事件。 */
export interface OwnershipSubmissionView {
  id: string;
  seq: number;
  /**
   * 使用者主張的所有權人。管理員與業務人員讀到使用者自己填的原文。
   * 唯讀成員讀到的是核對有結果後謄本登記名義人的遮罩姓名（不是使用者填的），核對有結果前是空字串（#1384）。
   */
  claimed_owner_name: string;
  /** 謄本的取得時間。 */
  acquired_at: string;
  submitted_at: string;
  /** 謄本沒有信託登記時是 null。 */
  trust: OwnershipTrustView | null;
  file_name: string;
  content_type: string;
  byte_size: number;
}

// ---------------------------------------------------------------------------
// 兩方都通過核對時的衝突個案（MIL-208）。只給平台營運者的審核台，組織的 API 不回這些型別。

/** 營運者的三種決定。 */
export type OwnershipConflictDecision = 'later_prevails' | 'later_rejected' | 'coexist';
/** 後來的不成立時，記成哪一項不符（走既有的驗證失敗訊息）。 */
export type OwnershipConflictBasis = 'key_mismatch' | 'holder_mismatch' | 'both_mismatch';
export type OwnershipConflictContactTarget = 'earlier' | 'later';
export type OwnershipConflictContactChannel = 'phone' | 'email' | 'other';

export interface OwnershipConflictContact {
  id: string;
  target: OwnershipConflictContactTarget;
  channel: OwnershipConflictContactChannel;
  outcome: string;
  contactedAt: string;
  recordedBy: string;
  recordedAt: string;
}

/** 衝突的一方。只有判定所需的欄位：遮罩的登記名義人、通過核對或送件的時間、取得時間、檔案的參照。 */
export interface OwnershipConflictSide {
  orgId: string;
  orgName: string | null;
  nodeId: string;
  submissionId: string | null;
  holderMasked: string | null;
  /** 先前的一方：通過核對的時間。後來的一方沒有。 */
  verifiedAt: string | null;
  /** 先前的一方：謄本的取得時間（讀它的組織取得）。後來的一方的取得時間在項目詳情的 submission。 */
  acquiredAt: string | null;
}

export interface OwnershipConflictView {
  id: string;
  itemId: string;
  status: 'open' | 'decided';
  createdAt: string;
  decision: OwnershipConflictDecision | null;
  decisionBasis: OwnershipConflictBasis | null;
  decisionReason: string | null;
  /** later_prevails 才有值：先前的一方進行中的案件數。其餘是 0。 */
  affectedCaseCount: number | null;
  decidedBy: string | null;
  decidedAt: string | null;
  claimedKey: { cityCode: string; townCode: string; sectionCode: string; buildingNo: string; subNo: string };
  later: OwnershipConflictSide;
  earlier: OwnershipConflictSide;
  contacts: OwnershipConflictContact[];
  /** 個案為什麼開（MIL-225 資料段三）。舊個案是 null，審核台顯示「未記錄」。 */
  openReason: OwnershipConflictOpenReason | null;
  /** 別的組織現在有幾個已驗證的節點（同一個鍵）。 */
  earlierLiveCount: number;
  /** 其中在最新所有權部沒有任何對應的有幾個（例如舊的並存決定）。 */
  unlinkedLiveCount: number;
  /** 先前一方的存續錨點上列印日期最新的所有權部。沒有，或存續錨點不是剛好一個時是 null。不含任何組織或節點的 ID。 */
  existingRoster: OwnershipConflictRosterView | null;
}

/** 個案開啟的原因（MIL-225 資料段三）。與 src/lib/ownership/conflict-decision.ts 的 OPEN_REASONS 相同。 */
export type OwnershipConflictOpenReason =
  | 'no_roster'
  | 'survivor_unclear'
  | 'survivor_without_roster'
  | 'draft_not_newer'
  | 'change_ambiguous'
  | 'row_contested';

/** 既有所有權部的一列，加上這一列的對應狀態。live 是對應的節點現在已驗證，lapsed 是對應還在但節點已失效，null 是沒有對應。 */
export interface OwnershipConflictRosterRowView {
  rowNo: number;
  registrationSeq: string | null;
  holderMasked: string;
  shareNum: number;
  shareDen: number;
  sharePresumed: boolean;
  link: 'live' | 'lapsed' | null;
}

export interface OwnershipConflictRosterView {
  printedOn: string;
  ownershipType: 'sole' | 'common' | 'joint';
  rows: OwnershipConflictRosterRowView[];
}

/**
 * 營運者決定的預覽（MIL-225 資料段三，POST /api/desk/ownership/[id]/conflict-preview）。
 * 只有總數，沒有任何組織、案件或節點的 ID 與名稱。
 */
export interface OwnershipConflictDecisionPreview {
  decision: OwnershipConflictDecision;
  /** 個案已決定時是 decided，其他欄位沒有意義。 */
  status: 'open' | 'decided';
  /** 這個決定現在能不能做。 */
  allowed: boolean;
  /** 不能做時的錯誤碼（與決定 route 的 409 code 相同），能做時是 null。 */
  blockCode: 'draft_older_than_roster' | 'coexist_roster_mismatch' | 'conflict_needs_reopen' | null;
  /** 資料動作的種類。reject、legacy、same_row、change、coexist_link、coexist_legacy。 */
  branch: string | null;
  /** 後來的成立必須帶 confirm_ownership_change: true。 */
  needsConfirmation: boolean;
  /** 會失效的節點數（每個節點一個組織）。 */
  lapsingOrgCount: number;
  /** 這些組織進行中的案件總數。 */
  activeCaseCount: number;
}

/**
 * 物件頁「所有權文件」的狀態（MIL-201，GET /api/properties/[id]/ownership）。
 * 只含呼叫者自己組織的資料。別的組織是否登錄過同一個鍵、核對是否因此停住，這裡看不出來（ADR-0028 決議 1）。
 */
export interface PropertyOwnership {
  property_id: string;
  /** 對外的核對狀態。畫面用狀態呈現表的 propertyVerification。 */
  verification_status: PropertyVerificationStatus;
  /** 節點狀態。還沒送過文件是 null。 */
  node_status: OwnershipNodeStatus | null;
  /** 給使用者看的固定文字，依序顯示。驗證失敗時是不符項目對應的訊息，文字在 src/lib/ownership/messages.ts。 */
  messages: string[];
  /** 已核對時固定為「平台已比對出租權源文件」，其餘是 null。 */
  verified_note: string | null;
  checked_at: string | null;
  /** 營運者照謄本填的已遮罩登記名義人。只在已核對或驗證失敗時有值。 */
  holder_masked: string | null;
  /** 最新一次送件。 */
  submission: OwnershipSubmissionView | null;
  submission_count: number;
  has_key: boolean;
  /** 能送出謄本：有建號、物件未封存，而且沒有節點或節點驗證失敗。 */
  can_submit: boolean;
  /** 謄本個資告知。agreed 為 true 才能開啟上傳頁。 */
  consent: { notice_type: string; version: number; title: string; text: string; agreed: boolean };
}

// ---------------------------------------------------------------------------
// 已成立物件的修正建號（MIL-219）。

/** 修正建號的鍵，資料庫的五欄。 */
export interface AnchorRekeyKey {
  city_code: string;
  town_code: string;
  section_code: string;
  building_no: string;
  sub_no: string;
}

/** 修正建號的狀態：沒送過、等營運者決定、已核准、已駁回。 */
export type AnchorRekeyStatus = 'none' | 'pending' | 'approved' | 'rejected';

/**
 * 申請人讀到的最新一筆修正建號（GET /api/properties/[id]/anchor-key）。只含呼叫者自己組織的資料。
 * 新建號有沒有人持有、營運者為什麼核准或駁回的內部原因，這裡看不出來。駁回時只有營運者寫的原因文字。
 */
export interface PropertyAnchorRekey {
  status: AnchorRekeyStatus;
  /** 申請的新建號。沒送過是 null。 */
  claimed_key: AnchorRekeyKey | null;
  /** pending 時：新謄本補傳了沒有。沒補傳之前營運者不能核准。 */
  has_transcript: boolean;
  transcript_file_name: string | null;
  /** 只有 rejected 有值：營運者寫的原因。 */
  reject_reason: string | null;
  decided_at: string | null;
  /** 給使用者看的固定文字。pending 且還沒補傳謄本時提示補傳，其他是 null。 */
  message: string | null;
}

/** 核准被擋下的原因。只給營運者的審核台。 */
export type AnchorRekeyBlocker =
  | 'no_transcript'
  | 'merged_anchor'
  | 'not_established'
  | 'node_not_verified'
  | 'has_co_owner'
  | 'roster_co_owned'
  | 'conflict_open'
  | 'in_use'
  | 'section_invalid'
  | 'key_in_use';

/** 審核台的修正建號項目內容（只給營運者）。 */
export interface AnchorRekeyReview {
  /** 物件現在的建號。 */
  current_key: AnchorRekeyKey;
  /** 申請的新建號。 */
  claimed_key: AnchorRekeyKey;
  /** 申請組織已核對的遮罩登記名義人。核對新謄本的登記名義人時對照用。 */
  holder_masked: string | null;
  has_transcript: boolean;
  transcript_file_name: string | null;
  /** 已駁回時營運者寫的原因。 */
  reject_reason: string | null;
  /** 現在核准會被擋下的原因。可以核准或項目已結案是 null。預覽，以核准時的檢查為準。 */
  blocker: AnchorRekeyBlocker | null;
  /** blocker 對應的營運者用說明。 */
  blocker_message: string | null;
}

// ---------------------------------------------------------------------------
// 所有權部（MIL-223）。謄本的所有權部是物件的屬性，全系統一份，以列印日期最新者為準。

export type { OwnershipType };
export type { RegistrationReason };

/** 所有權部的一列。不含任何組織或節點的 ID，也不含別的列有沒有對應到平台上的組織。 */
export interface OwnershipRosterRowView {
  /** 顯示順序，從 1 起。 */
  row_no: number;
  /** 登記次序，4 位數字。謄本沒有或沒填時是 null。 */
  registration_seq: string | null;
  /** 謄本上已遮罩的姓名。 */
  holder_masked: string;
  /** 應有部分的分子與分母（兩個整數）。 */
  share_num: number;
  share_den: number;
  /** 為 true 代表謄本沒寫，由平台推定均等。 */
  share_presumed: boolean;
  /** 這一列是呼叫者自己的組織。 */
  is_mine: boolean;
  /**
   * 登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237）。YYYY-MM-DD 或文字，沒記錄是 null。
   * 只有 is_mine 為 true、而且這份所有權部是呼叫者自己交的（不是規則 3 之後帶過來的）時才有值，其他一律是 null。
   * 別人的列與帶過來的列，值在資料庫就是 null，不是畫面藏起來的。
   */
  registered_on: string | null;
  cause_occurred_on: string | null;
  registration_reason: RegistrationReason | null;
  registration_reason_other: string | null;
}

/**
 * 物件的所有權部（GET /api/properties/[id]/ownership-roster）。只給在這個物件上有已核對節點的組織。
 * 沒有所有權部的已核對物件（本功能之前核對的）回「單獨所有，未記錄」：recorded 為 false，printed_on 是 null，
 * 一列、1/1、遮罩姓名取自自己的核對、is_mine 為 true。
 */
export interface PropertyOwnershipRoster {
  ownership_type: OwnershipType;
  /** 謄本列印日期，YYYY-MM-DD。未記錄時是 null。 */
  printed_on: string | null;
  recorded: boolean;
  /** 共有人數。等於 rows 的長度。 */
  row_count: number;
  rows: OwnershipRosterRowView[];
}

/** 審核台看到的所有權部：已記錄的，或被個案擋住時暫存的草稿。申請人那一列有標記，沒有任何 ID。 */
export interface OwnershipRosterReview {
  status: 'recorded' | 'draft';
  ownership_type: OwnershipType;
  printed_on: string;
  rows: Array<{
    row_no: number;
    registration_seq: string | null;
    holder_masked: string;
    share_num: number;
    share_den: number;
    share_presumed: boolean;
    is_applicant: boolean;
    /** 營運者核對時抄的登記日期、原因發生日期、登記原因與「其他」的文字（MIL-237）。沒記錄是 null。草稿的舊列由資料庫補成 null。 */
    registered_on: string | null;
    cause_occurred_on: string | null;
    registration_reason: RegistrationReason | null;
    registration_reason_other: string | null;
  }>;
}

/**
 * 物件頁的建號區塊用的物件摘要（MIL-143）。不含物件的 registry ID：它是跨組織的全域資料，畫面用不到。
 * 沒有填建號的舊資料，五欄鍵與名稱都是 null。名稱一律是「臺」，來自 registry 的參照表。
 * 鍵是使用者自己填的鍵。就算它與別的組織重複，這裡仍是使用者填的鍵（ADR-0028 決議 2）。
 * 不含內部狀態：keyed 與 pending_verification 的差別只留在資料庫，對外不得出現。
 */
export interface PropertyAnchor {
  city_code: string | null;
  town_code: string | null;
  section_code: string | null;
  building_no: string | null;
  sub_no: string | null;
  city_name: string | null;
  town_name: string | null;
  /** 段名加小段名，例如「龍泉 一」。 */
  section_name: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** 租賃單位類型與狀態（ADR-0013 決議 5、6，ADR-0025 決議 14）。whole 是整戶，後綴固定 0000。 */
export const RENTAL_UNIT_TYPES = ['whole', 'sublet'] as const;
export type RentalUnitType = (typeof RENTAL_UNIT_TYPES)[number];
export const RENTAL_UNIT_STATUSES = ['active', 'merged', 'retired'] as const;
export type RentalUnitStatus = (typeof RENTAL_UNIT_STATUSES)[number];

/**
 * 物件持有的租賃單位摘要（MIL-145）。不含單位 ID 與錨點 ID 之外的跨組織資料。
 * 顯示編碼不含段碼與建號（R13）。沒有填建號的舊資料沒有縣市與鄉鎮編碼，顯示編碼是 null，補建號後才產生。
 */
export interface PropertyUnit {
  /** 單位後綴 4 碼，整戶 `0000`，分租從 `0001` 起。房號不是後綴。 */
  suffix: string;
  /** 房號或顯示名稱，只是標籤。整戶通常是 null。 */
  label: string | null;
  floor: string | null;
  unit_type: RentalUnitType;
  status: RentalUnitStatus;
  display_code: string | null;
}

/** 同一物件下，自己組織的一個租賃單位與它的營運資料（物件頁「單位」分頁）。 */
export interface SiblingUnit extends PropertyUnit {
  property_id: string;
  name: string;
  archived_at: string | null;
}

/**
 * 物件列是不是因為申請而來（MIL-210 後半資料段二）。業者接受申請後看得到的物件，與業者在受託物件上建的分租單位，
 * 這一列的 source 是來源申請的 ID 與種類。自己登錄的物件是 null。
 * 只放業者自己的申請 ID 與種類，不放屋主的組織 ID 與名稱。申請無效時，這一列讀不到，所以不會出現「已失效的來源」。
 */
export interface PropertySource {
  request_id: string;
  kind: MandateRequestKind;
}

export interface Property {
  id: string; // ULID（ADR-0012 決議 9）
  // 物件持有的租賃單位，建物件時由 registry 同交易建立，不得為空（ADR-0013）
  rental_unit_id: string;
  /** 租賃單位摘要。讀不到時是 null（不應發生，畫面照樣能顯示）。 */
  unit: PropertyUnit | null;
  /** 封存時間。有任何合約的物件刪除時改為封存（P0-06 AC8）。封存的物件不得編輯與建約。 */
  archived_at: string | null;
  /** 租賃單位所屬物件的建號摘要。讀不到時是 null（不應發生，畫面照樣能顯示）。 */
  anchor: PropertyAnchor | null;
  /** 物件對外的文件核對狀態。畫面一律用狀態呈現表的 propertyVerification。 */
  verification_status: PropertyVerificationStatus;
  /** 階段（MIL-221）：物件、所有權已變更、登錄申請。只由呼叫者自己組織的資料決定。 */
  stage: PropertyStage;
  /** 這一列來自哪一份申請。自己登錄的是 null（MIL-210 後半資料段二）。 */
  source: PropertySource | null;
  name: string;
  address: string;
  type: PropertyType;
  size: number | null;
  default_rent: number | null;
  note: string;
  equipment: EquipmentItem[];
  created_at: string;
  updated_at: string | null;
}

/**
 * 物件列表依物件分組時，組內的一個租賃單位（MIL-202）。欄位同 Property，
 * 但建號與核對狀態屬於物件，放在 PropertyGroup，單位不重複帶。
 */
export type PropertyGroupUnit = Omit<Property, 'anchor' | 'verification_status' | 'stage'>;

/**
 * 物件列表的一筆：一個物件，底下是呼叫者組織自己的租賃單位（MIL-202，GET /api/properties?group=object）。
 * - id 是組內整戶單位的營運資料 ID（org.properties.id）。沒有整戶時是後綴最小的單位。
 *   用它對應到建案入口：它就是 units 裡某一項的 id。
 * - 不含登記庫的建號節點 ID，也不含別的組織的資料。
 * - address 與 anchor 取自代表單位（同 id 的那一項）。
 */
export interface PropertyGroup {
  id: string;
  /** 物件對外的文件核對狀態。畫面一律用狀態呈現表的 propertyVerification。 */
  verification_status: PropertyVerificationStatus;
  /** 階段（MIL-221）。預設的物件列表只有 property 與 ownership_changed。 */
  stage: PropertyStage;
  /** 代表單位的來源申請。自己登錄的是 null。 */
  source: PropertySource | null;
  anchor: PropertyAnchor | null;
  address: string;
  /** 依後綴排序，整戶（0000）在前。被合併的單位解析到存續單位，同一個存續單位只留一筆。封存的單位照樣列出。 */
  units: PropertyGroupUnit[];
}

/**
 * 登錄申請（MIL-221，GET /api/registrations）：階段固定是 registration，加上子狀態。
 * 一份申請一筆，只有一個整戶單位。申請不佔建號，也不是物件。
 */
export interface Registration extends Omit<Property, 'stage'> {
  stage: 'registration';
  step: RegistrationStep;
}

/** `GET /api/registrations/[id]` 的 `data`：申請加上謄本的狀態與下一步要用的資料（同意告知、能不能送件、最新一次送件）。 */
export interface RegistrationDetail extends Registration {
  ownership: PropertyOwnership;
}

/** 從物件建立案件時能選的案件種類（MIL-209，ADR-0030）。委託管理案件不綁單一物件，不在內。 */
export type PropertyCaseKind = 'lease' | 'master_lease' | 'sublease';

/** `GET /api/properties/[id]` 的 `data`：物件加上目前組織能建立的案件種類。未核對是空陣列。 */
export interface PropertyDetail extends Property {
  available_case_kinds: PropertyCaseKind[];
  /** 業者在這個物件上，各種案件現在建不成、但使用者自己能排除的第一個原因（#1255）。沒被擋下的種類沒有。 */
  case_blocks?: Partial<Record<'lease' | 'management' | 'letting_mandate' | 'master_lease' | 'sublease', { code: string; message: string }>>;
}

export const CONTRACT_STATUSES = [
  'draft',
  'awaiting_tenant',
  'awaiting_practitioner',
  'awaiting_landlord',
  'completed',
  'declined',
  'voided',
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

// 簽署中：合約狀態由當前簽署人的角色投影（ADR-0010），三種待簽狀態都算。
// 各畫面判斷簽署中一律用 isSigningStatus，不自行列舉狀態。
export const SIGNING_STATUSES = ['awaiting_tenant', 'awaiting_practitioner', 'awaiting_landlord'] as const;
export type SigningStatus = (typeof SIGNING_STATUSES)[number];

export function isSigningStatus(status: ContractStatus): status is SigningStatus {
  return (SIGNING_STATUSES as readonly ContractStatus[]).includes(status);
}

export const CONTRACT_STATUS_LABELS: Record<ContractStatus, string> = {
  draft: '草稿',
  // 不分合約類型的寫法。顯示單一合約時用 `contractStatusLabel(status, contractType)`，帶法定稱謂（MIL-232）
  awaiting_tenant: '簽署中',
  awaiting_landlord: '簽署中',
  awaiting_practitioner: '待執業人員簽',
  completed: '已完成',
  declined: '已拒簽',
  voided: '已撤回',
};

// 範本（Template）：平台提供、版面與條款寫死的租約底稿，版本化（ADR-0005）。
// PoC 只有一份，內容是平台資料而非使用者資料，維護介面屬 Admin 後台（範圍外）。
export interface ContractTemplate {
  id: string;
  name: string;
  version: number;
  provider: string;
  note: string;
  // 法務審閱旗標（P0-10 AC5）：標記這個版本的條文是否經法務審閱。範本維護者審閱後才改成 true。
  // 正式金鑰下，綁到未審閱範本的合約無法送簽（src/lib/template-review.ts）。
  legalReviewed: boolean;
}

// 選用條款（Optional Clause）：平台提供、經法務審閱的可勾選附加條款，逐約勾選後併入合約產出。
export interface OptionalClause {
  id: string;
  title: string;
  body: string;
  version: number;
}

/**
 * 合約裡的條款快照：形狀與 OptionalClause 相同，但值屬於合約自己的資料。
 * 建約時整段複製過來，之後平台條款改版不回溯影響（ADR-0005）。
 */
export type ClauseSnapshot = OptionalClause;

/**
 * 合約對範本的綁定與條款快照。收在 ContractFields 的 JSON 裡，不另開資料表欄位。
 * 三個欄位都可選：MIL-26 之前建立的合約沒有這些值，一律當成「未綁定版本、沒勾條款」。
 */
export interface TemplateBinding {
  templateId?: string;
  templateVersion?: number;
  clauses?: ClauseSnapshot[];
}

/**
 * 合約的設備附件快照（ADR-0008）。建約時由租賃單位裡使用中的動產帶入，逐約調整後隨合約凍結。
 * 一律用 equipment.ts 的 contractEquipmentAnnex() 讀。
 */
export interface EquipmentAnnexSnapshot {
  equipmentAnnex?: EquipmentAnnexRow[];
}

/**
 * 分流條件（ADR-0021 決議 1）：收在 `fields.routing`，由建約入口依案件種類寫入並隨草稿保存。
 * 選填：沒有這個鍵的合約視為自管租賃合約。
 * 形狀是案件種類加「是否有經紀業者居間」。只有租賃案件帶業務類型（ADR-0030 決議 3，MIL-203）。
 * 形狀與讀取規則見 src/lib/signature-routing/README.md。
 */
export type ContractRoutingConditions =
  | { caseKind: 'lease'; businessType: BusinessType; brokerMediated: boolean }
  | { caseKind: Exclude<StatutoryCaseKind, 'lease'>; brokerMediated: boolean };

// 合約欄位依合約類型（`contract_type`）分成兩種形狀，共用部分放在 ContractFieldsBase（MIL-73）。
// 欄位形狀由 `Contract` 的 `contract_type` 判別，欄位物件本身不帶類型，既有合約（沒有類型欄位前建立）
// 一律讀成租賃合約。依類型取值、檢核與建立草稿都經 src/lib/contract-types，共用流程不直接讀具體欄位。

/** 各合約類型共用的欄位：分流條件、範本綁定與條款快照、其他約定事項。 */
export interface ContractFieldsBase extends TemplateBinding {
  routing?: ContractRoutingConditions;
  extra: string; // 其他約定事項
}

/**
 * 租賃類合約（租賃、包租、轉租）共用的欄位（MIL-199）：兩方當事人、物件快照、租金、押金、租期與設備附件。
 * 三種合約各有自己的欄位型別，共用這一份。甲方是出租的一方，乙方是承租的一方：
 * 租賃合約是出租人與承租人，包租合約是出租人與包租業，轉租合約是包租業與承租人（GLOSSARY「甲方」「乙方」）。
 * 欄位名稱沿用 landlord 與 tenant，指的是位置，不是法定稱謂。
 */
export interface LeaseTermsFields extends ContractFieldsBase, EquipmentAnnexSnapshot {
  landlordName: string; // 甲方（出租的一方）
  landlordEmail: string;
  tenantName: string; // 乙方（承租的一方）
  tenantEmail: string;
  propertyName: string;
  propertyAddress: string;
  propertyType: string;
  propertySize: number | null;
  rent: number | null;
  deposit: number | null; // 押金（元）
  startDate: string; // YYYY-MM-DD
  endDate: string;
  payDay: number | null; // 每月付款日
}

/**
 * 出租人就租賃標的的權利範圍（MIL-226，租賃合約範本 v4 起印在「租賃標的」條）。
 * whole 是全部（單獨所有）。share 是出面簽約的共有人的應有部分，約分後的分子與分母。
 * 由伺服器端在建立合約時，從最新核對的所有權部算出，不接受使用者編輯。
 */
export type RightsScope = { kind: 'whole' } | { kind: 'share'; num: number; den: number };

// 租賃合約欄位值：建立時由物件帶入快照，之後與物件脫鉤（見 docs/domain-model.md）
export interface LeaseContractFields extends LeaseTermsFields {
  /**
   * 權利範圍（MIL-226）。選填：舊合約與沒有所有權部的物件沒有這個鍵。範本 v4 起才印，v3 以下的合約有這個鍵也不印。
   */
  rightsScope?: RightsScope;
  /**
   * 承租人（乙方）的聯絡資料（#763，ADR-0108 決議 3）。從詢問擬約時帶入手機（`phone`）。選填：沒有詢問的合約沒有這個鍵。
   * 範本 v7 起第二十三條印這個欄位（戶籍或營業登記地址、通訊地址、聯絡電話；#1337），v6 以下不印。包租與轉租合約的同名資料在 `terms.partyB`。
   * 換成另一位承租人時不留給新的承租人；更正同一位承租人的 Email 不算換人，保留（src/lib/lease-party-contact/README.md）。
   */
  partyB?: LeasePartyContact;
  /**
   * 承租人 Email 變成空白的期間，記下原本的 Email（#1337）：Email 變空白不算換人，`partyB` 留著；之後填回同一個，資料保留，填另一個就照換人的規則逐項清。
   * 只在 Email 空白、而且 `partyB` 有內容時存在，填好 Email 就拿掉。由伺服器寫：存檔請求帶的值丟掉，存著的保留；案件更正 Email 時跟著更正；複製與續約不帶。
   */
  partyBEmail?: string;
  /**
   * 承租人 Email 空白的期間，`partyB` 的地址與電話裡新填了哪幾項（#1492）：這幾項屬於新的人，之後填另一個 Email 時留下。只記項目名稱，不印在契約上。
   * 和 `partyBEmail` 同時存在、同時拿掉，由伺服器寫，請求帶的值丟掉；複製與續約不帶。沒有這個鍵代表空白期間沒有新填的。
   */
  partyBNewItems?: readonly LesseeContactItem[];
  /**
   * 出租人（甲方）的聯絡資料（#1337，公告第二十三點）。和 `partyB` 同一個型別，位置在合約欄位最上層；包租與轉租的同類資料在 `terms.partyA`、`terms.partyB`，
   * 兩邊用同一份規則（src/lib/lease-party-contact/）。屋主自管的租賃契約，平台沒有出租人地址與電話的來源，由出租人或業者手填；業者代管的租賃契約，出租人就是委託人，建立草稿時從同一家業者對這個單位目前有效、已簽完的委託管理契約的 `mandatorContact` 帶入，草稿上得修改（contracts/managed-lessor-contact.ts）。選填：範本 v7 以前的合約沒有這個鍵。
   */
  partyA?: LeasePartyContact;
  /**
   * 租賃標的專有部分的建號（#1337，公告第二點（一）2），例如 `01234-000`。建立草稿時從物件的建號資料帶入，之後與物件脫鉤，草稿上得修改。
   * 物件沒有建號資料的舊物件沒有這個鍵，送簽前列為缺漏。
   */
  propertyBuildingNo?: string;
  /**
   * 租賃標的裡契約自己要記的項目（#1337，範本 v7 起）：租賃範圍、車位使用時間、其他、他項權利與查封。
   * 登記標示（地號、面積、車位等）在 `premises`，由物件帶入；這裡的項目物件沒有，每份契約自己填。v6 以下的合約有這個鍵也不印。
   */
  premisesTerms?: LeasePremisesTerms;
  /**
   * 位置格局示意圖的編號（#1337，公告第二點（二）1，範本 v7 起）：`org.contract_layout_diagrams` 的列，一份契約一張，圖只存重新編碼過的 JPEG。
   * 只有伺服器能寫：`POST` 與 `DELETE /api/contracts/[id]/layout-diagram` 改它，`PUT /api/contracts/[id]` 帶的值丟掉、存著的保留。
   * 編號在契約欄位裡，所以換圖會清空審閱期的交付日，送簽之後跟著契約內容一起凍結。
   * 出租一部分（`premisesTerms.scope` 是 `part`）而且有圖時，契約書最後一頁印這張圖；選全部時不印，圖留著。v6 以下不印。
   * 複製為新草稿與續約沿用同一張圖（`RENEWAL_KEY_SOURCE`）。
   */
  layoutDiagramId?: string;
  /**
   * 現況確認附件的內容（MIL-71）。轉租案件的租賃合約必附，其他組合不顯示也不印。
   * 選填：送簽前就存在的舊合約沒有這個鍵，讀入不報錯，送簽後的舊合約 PDF 也不會多出附件頁。
   */
  statusAnnex?: StatusAnnex;
  /**
   * 公告要租賃雙方選擇的項目（#1335，範本 v7 起）。沒有預設值：沒選過的鍵不存在，條文印空白的勾選框，送簽前列為缺漏。
   * v6 以下的合約沒有這個鍵，條文不變，也不檢查這些項目（押金與租期的限制不分版本，見 contract-types/lease.ts）。
   */
  leaseTerms?: LeaseNoticeTerms;
  /**
   * 租金支付、費用與稅費（#1336，範本 v7 起，公告第四、六、七點）。和 `leaseTerms` 一樣沒有預設值：沒選過的鍵不存在。
   * v6 以下的條文不印、不檢查。完整的轉帳帳號不在這裡，見 `LeasePaymentTerms.transferAccount`。
   */
  paymentTerms?: LeasePaymentTerms;
  /**
   * 租賃標的的登記標示（#1481，ADR-0120 決議 6）。建立草稿時由物件當時的登記標示帶入，之後與物件脫鉤；草稿上得修改，
   * 對草稿執行重新帶入時整份換成物件當時的值。帶入的規則只在 src/lib/premises-mark/contract-draft.ts。
   * 選填：物件還沒有登記標示時、這次改版前建立的合約沒有這個鍵。空物件與沒有這個鍵視為同一件事。
   * 範本 v7 起條文印它（lease-notice/premises-clause.ts），送簽前檢查讀它（lease-premises/terms.ts）；v6 以下的條文不讀。複製為新草稿沿用來源契約的值，不從物件重新帶入。
   */
  premises?: PremisesMark;
  /**
   * 附件一「租賃標的現況確認書」的內容（#1338，範本 v7 起）：住宅租賃公告的 12 項，形狀與包租、轉租合約的 `conditionAnnex` 相同。
   * 第 12 項由設備表產生，存的第 12 項內容不算數（master-lease-annex 的 leaseConditionAnnexOf）。v6 以下的合約有這個鍵也不印。
   */
  conditionAnnex?: ConditionAnnex;
  /**
   * 附件三「承租人負責修繕項目及範圍確認書」的內容（#1338，範本 v7 起，lease-notice/repair-annex.ts）。列的項目由承租人修繕，沒列的由出租人修繕。
   * v6 以下的合約有這個鍵也不印。
   */
  tenantRepairAnnex?: TenantRepairAnnex;
}

/**
 * 租賃標的的欄位（#1337、#1317）：住宅租賃契約書 v7、包租契約書 v6 與轉租契約書 v5 用同一組，說明寫在 LeaseContractFields 的同名欄位。
 * 哪些合約與版本收這一組由 lease-premises/terms.ts 的 premisesProfileOf 決定。包租 v5 以下與轉租 v4 以下的合約沒有這些鍵。
 * 包租與轉租的 `rightsScope`：包租取案件的來源申請，轉租取涵蓋這個單位、已簽完的包租契約（ownership/consent-facts.ts、contracts/covering-master-lease.ts）。
 */
export type LeasePremisesFields = Pick<LeaseContractFields, 'rightsScope' | 'propertyBuildingNo' | 'premisesTerms' | 'layoutDiagramId' | 'premises'>;

/** 租賃住宅是全部出租或一部出租（公告第二點（二）1）。 */
export const LEASE_SCOPES = ['whole', 'part'] as const;
export type LeaseScope = (typeof LEASE_SCOPES)[number];

/** 車位的使用時間（公告第二點（二）2（3））。 */
export const PARKING_USE_TIMES = ['all_day', 'day', 'night', 'other'] as const;
export type ParkingUseTime = (typeof PARKING_USE_TIMES)[number];

/** 出租一部分時，範圍寫成房間數或第幾室。 */
export const PART_ROOM_KINDS = ['rooms', 'unit'] as const;
export type PartRoomKind = (typeof PART_ROOM_KINDS)[number];

/**
 * 租賃標的裡契約自己要記的項目（#1337）。標籤、缺漏與存檔檢查在 `src/lib/lease-premises/`。
 * 每一項都沒有預設值：沒選過的不印成約定，送簽前列為缺漏。切換選項之後，不適用的舊值留著也不印、不擋（例如改回「全部」之後的樓層與面積）。
 */
export interface LeasePremisesTerms {
  /** 第二點（二）1：租賃住宅全部或部分。 */
  scope?: LeaseScope;
  /** 出租一部分時：第幾層。 */
  partFloor?: string;
  /** 出租一部分時：寫房間數（`partRooms`）或第幾室（`partUnitNo`）。 */
  partRoomKind?: PartRoomKind;
  partRooms?: number;
  partUnitNo?: string;
  /** 出租一部分時：租賃範圍的面積（平方公尺）。 */
  partArea?: number;
  /** 有車位時：使用時間。選「其他」時寫 `parkingUseNote`。 */
  parkingUse?: ParkingUseTime;
  parkingUseNote?: string;
  /** 第二點（二）4：其他。選填，沒填印「無」（登記標示或其他項目填過之後；整份都還沒填時印空格）。 */
  otherNote?: string;
  /** 第二點（一）5：有無設定他項權利。有時寫權利種類。 */
  encumbrance?: 'yes' | 'no';
  encumbranceKind?: string;
  /** 第二點（一）6：有無查封登記。 */
  seizure?: 'yes' | 'no';
}

/** 費用由誰負擔：甲方（出租的一方）、乙方（承租的一方）或其他。和 `LeaseFamilyTerms.feePayers` 一樣用合約位置，包租與轉租也能用。 */
export const LEASE_FEE_PAYERS = ['party_a', 'party_b', 'other'] as const;
export type LeaseFeePayer = (typeof LEASE_FEE_PAYERS)[number];

/** 公證費由誰負擔：甲方、乙方、雙方平均負擔或其他。 */
export const NOTARIZATION_FEE_PAYERS = ['party_a', 'party_b', 'split', 'other'] as const;
export type NotarizationFeePayer = (typeof NOTARIZATION_FEE_PAYERS)[number];

/**
 * 租金支付、費用與稅費的約定（#1336）。租賃類契約共用的形狀：住宅租賃契約 v7、包租契約書 v6 與轉租契約書 v5（#1316）。
 * 每一項都沒有預設值。標籤、選項、缺漏與存檔檢查在 `src/lib/lease-payment-terms/`。
 */
export interface LeasePaymentTerms {
  /** 租金支付方式（住宅租賃公告第四點）。 */
  rentPayment?: 'cash' | 'transfer' | 'other';
  /** 選「其他」時的說明。 */
  rentPaymentOtherNote?: string;
  /** 轉帳繳付：金融機構。 */
  transferBank?: string;
  /** 轉帳繳付：戶名。 */
  transferAccountName?: string;
  /**
   * 轉帳繳付：完整的帳號。只出現在存草稿的請求與讀取的回應，不存在合約欄位：伺服器端拿掉它，存進 `org.contract_payee_accounts`。
   * 讀取時只有主辦組織與案件的出租人、承租人、共同承租人拿得到（資料庫的讀取政策決定），其他人只拿得到 `transferAccountMasked`。
   */
  transferAccount?: string | null;
  /** 遮罩後的帳號：數字 8 碼以上時只留末四碼，少於 8 碼時全部換成「*」；其他數字換成「*」，「-」與長度不變。由伺服器端寫入，請求帶的值一律丟掉。 */
  transferAccountMasked?: string;
  /** 帳號每次改動時換一個新值，合約內容才算改了（交付日被清空，送簽後不得再改）。由伺服器端寫入。 */
  transferAccountRevision?: string;
  /** 管理費（第六點第一款）。 */
  managementFee?: LeaseFeePayer;
  managementFeeOtherNote?: string;
  /** 管理費由乙方負擔時：租賃住宅每月金額（元）。 */
  managementFeeMonthly?: number | null;
  /** 管理費由乙方負擔時：停車位每月金額（元）。 */
  parkingFeeMonthly?: number | null;
  waterFee?: LeaseFeePayer;
  waterFeeOtherNote?: string;
  /** 電費。住宅租賃與轉租公告沒有「其他」，包租公告有。 */
  electricityFee?: LeaseFeePayer;
  electricityFeeOtherNote?: string;
  /** 電費由乙方負擔時的計費方式。 */
  electricityBilling?: 'per_kwh' | 'per_period';
  gasFee?: LeaseFeePayer;
  gasFeeOtherNote?: string;
  internetFee?: LeaseFeePayer;
  internetFeeOtherNote?: string;
  /** 其他費用及其支付方式。沒填時契約印「無」。 */
  otherFeesNote?: string;
  /** 雙方同意辦理公證時：公證費（元，第七點第二款）。 */
  notarizationFee?: number | null;
  notarizationFeePayer?: NotarizationFeePayer;
  notarizationFeePayerOtherNote?: string;
  /** 雙方同意辦理公證時：公證代辦費（元）。只有包租與轉租公告有這一項（包租第六點、轉租第七點），住宅租賃不收（#1316）。 */
  notarizationAgentFee?: number | null;
  notarizationAgentFeePayer?: NotarizationFeePayer;
  notarizationAgentFeePayerOtherNote?: string;
  /** 其他稅費及其支付方式。沒填時契約印「無」。 */
  otherTaxesNote?: string;
}

/** 公證書載明應逕受強制執行的事項（住宅租賃公告第二十一點第二項的三款）。 */
export const LEASE_ENFORCEMENT_ITEMS = ['vacate', 'arrears', 'deposit'] as const;
export type LeaseEnforcementItem = (typeof LEASE_ENFORCEMENT_ITEMS)[number];

/** 第二十點第三項：雙方得約定的電子通知方式。 */
export const LEASE_NOTICE_WAYS = ['email', 'sms', 'messaging'] as const;
export type LeaseNoticeWay = (typeof LEASE_NOTICE_WAYS)[number];

/**
 * 由租賃雙方選擇的項目（#1335）。住宅租賃契約 v7、包租契約書 v6 與轉租契約書 v5（#1316）共用，每一項都沒有預設值。
 * 點次寫的是住宅租賃公告；包租與轉租對應的點次不同，見 `src/lib/lease-notice/terms.ts` 的差異。
 */
export interface LeaseNoticeTerms {
  /** 只有包租（包租公告第七點第二項）：出租人是否同意包租業以出借或轉租以外的方式供他人居住使用。 */
  otherUse?: 'allowed' | 'not_allowed';
  /** 只有包租（包租公告第九點第一項）：出租人是否同意包租業進行室內裝修。 */
  renovation?: 'allowed' | 'not_allowed';
  /** 只有包租（包租公告第九點第三項）：同意室內裝修時，費用由誰負擔。 */
  renovationCostPayer?: LeaseFeePayer;
  /** 費用負擔選「其他」時的說明。 */
  renovationCostOtherNote?: string;
  /** 第十點第三項：經同意室內裝修，返還時回復原狀、現況返還或其他。 */
  restoreOnReturn?: 'restore' | 'as_is' | 'other';
  /** 選「其他」時的說明。 */
  restoreOtherNote?: string;
  /** 第十四點第一項：租期屆滿前雙方得否任意終止租約。 */
  earlyTermination?: 'allowed' | 'not_allowed';
  /** 第二十點第三項：是否約定以電子方式通知。不約定時只以郵寄通知。 */
  electronicNotice?: 'agreed' | 'not_agreed';
  /** 約定以電子方式通知時，用哪幾種。 */
  electronicNoticeWays?: LeaseNoticeWay[];
  /** 第二十一點第一項：是否辦理公證。 */
  notarization?: 'agreed' | 'not_agreed';
  /** 第二十一點第二項：辦理公證時，是否同意公證書載明逕受強制執行。 */
  enforcement?: 'agreed' | 'not_agreed';
  /** 同意逕受強制執行時，勾選的事項。 */
  enforcementItems?: LeaseEnforcementItem[];
}

/** 費用項目：住宅包租契約與住宅轉租契約的「租賃期間相關費用之支付」逐項約定負擔人。 */
export const LEASE_FEE_ITEMS = ['management', 'water', 'electricity', 'gas', 'internet'] as const;
export type LeaseFeeItem = (typeof LEASE_FEE_ITEMS)[number];

/** 一方當事人的聯絡資料。公告要求載明的資料，平台目前沒有蒐集的部分先留空，條文印底線。待法務確認（MIL-62）。 */
export interface LeasePartyContact {
  /**
   * 當事人是個人或公司（#1337，住宅租賃契約第二十三條）。只換條文裡的標籤（姓名或名稱、戶籍地址或營業登記地址），不是契約的約定。
   * 沒有這個鍵視為個人。包租 v6 與轉租 v5 起，個人那一方（包租的出租人、轉租的承租人）也讀這個鍵；包租業那一方一定是公司，不讀（#1317）。
   */
  kind?: 'person' | 'company';
  /** 個人：戶籍地址。公司：營業登記地址（包租業是營業地址）。 */
  registeredAddress?: string;
  mailingAddress?: string;
  phone?: string;
  /** 公司名稱。由平台從核對過的登錄資料帶入。沒有這個鍵時印當事人的姓名。 */
  entityName?: string;
  /** 公司才填：代表人姓名、統一編號、租賃住宅服務業登記證字號。後兩項由平台帶入。 */
  representative?: string;
  taxId?: string;
  licenseNo?: string;
  /**
   * 當事人是執業主體時，代表它簽署的人（當事人簽署人）的姓名（#1287）。當事人名稱（欄位的 `*Name`、`entityName`）是公司的登記名稱，
   * 不是這個人。姓名由平台依案件上指派的簽署人帶入，取他帳號的顯示名稱（平台沒有核對過），使用者不能改。簽署人不要求持證（ADR-0018 決議 2）。
   */
  signatoryName?: string;
}

/** 當事人聯絡資料裡的地址與電話三項（#1492）。換承租人時逐項判斷是前一位的還是新填的，見 lease-party-contact/terms.ts。 */
export type LesseeContactItem = 'registeredAddress' | 'mailingAddress' | 'phone';

/** 租賃住宅管理人員的資料。公告要求載明證書字號，ADR-0018 決議 14 決定簽署欄不印證號，這裡只在有填時印。 */
export interface LeaseManagerContact {
  name?: string;
  certificateNo?: string;
  mailingAddress?: string;
  phone?: string;
  email?: string;
}

/**
 * 住宅包租契約與住宅轉租契約的選項型約定（MIL-199）。公告的應約定事項與應記載事項有許多「□…□…」的選項，
 * 這裡存逐約的選擇。全部可選：沒填時用 `lease-family-terms.ts` 的預設值，預設值都待法務確認。
 * 包租契約書 v6 與轉租契約書 v5 起，租金支付、費用負擔與雙方約定事項改存 `paymentTerms` 與 `leaseTerms`（#1316），不讀這裡的對應鍵。
 * 甲方與乙方是合約位置：包租合約的甲方是出租人、乙方是包租業，轉租合約的甲方是包租業、乙方是承租人。
 * 建約精靈目前沒有編輯這些欄位的畫面，欄位由後續的票接上。
 */
export interface LeaseFamilyTerms {
  /** 租賃範圍：全部或一部。一部時在 scopeNote 寫房間與位置。包租 v6 與轉租 v5 起改用 `premisesTerms`，不讀這兩個鍵（#1317）。 */
  scope?: 'whole' | 'part';
  scopeNote?: string;
  /** 土地與建物登記資料、車位、他項權利與查封登記的說明（公告租賃標的第一款的各目）。包租 v6 與轉租 v5 起改用 `premises` 與 `premisesTerms`，不讀這個鍵（#1317）。 */
  titleNote?: string;
  rentPaymentMethod?: 'cash' | 'transfer' | 'other';
  /** 轉帳時寫金融機構、戶名與帳號。其他方式時寫方式。 */
  rentPaymentNote?: string;
  /** 各費用項目由甲方或乙方負擔。 */
  feePayers?: Partial<Record<LeaseFeeItem, 'party_a' | 'party_b'>>;
  /** 管理費的月額（元）。 */
  managementFeeMonthly?: number | null;
  parkingFeeMonthly?: number | null;
  /** 其他費用及其支付方式。 */
  otherFeesNote?: string;
  /** 轉租合約：電費由承租人負擔時的計費方式。 */
  electricityBilling?: 'per_kwh' | 'per_period';
  /** 包租合約：出租人是否同意包租業以出借或轉租以外的方式供他人居住使用。 */
  otherUse?: 'allowed' | 'not_allowed';
  /** 包租合約：出租人是否同意包租業室內裝修。 */
  renovation?: 'allowed' | 'not_allowed';
  /** 包租合約：室內裝修費用由誰負擔。 */
  renovationCostPayer?: 'party_a' | 'party_b';
  /** 返還時回復原狀或現況返還。 */
  restoreOnReturn?: 'restore' | 'as_is';
  /** 租期屆滿前雙方得否終止租約。 */
  earlyTermination?: 'allowed' | 'not_allowed';
  /** 是否辦理公證，及公證後是否同意逕受強制執行。 */
  notarization?: 'agreed' | 'not_agreed';
  /** 修繕責任的項目與範圍（包租合約是出租人負擔修繕費用的項目，轉租合約是包租業負責修繕的項目）。 */
  repairScopeNote?: string;
  /**
   * 兩方當事人與管理人員的聯絡資料。包租契約書 v6 與轉租契約書 v5 起存檔時檢查形狀、送簽前列缺漏（#1317，src/lib/lease-party-contact/lease-family.ts）。
   * 轉租的包租業與管理人員資料，建立草稿與指派時從涵蓋這個單位的包租契約帶入。
   */
  partyA?: LeasePartyContact;
  partyB?: LeasePartyContact;
  manager?: LeaseManagerContact;
}

/**
 * 包租合約欄位值（MIL-199）：屋主（出租人，甲方）把租賃單位出租給包租業者（包租業，乙方）並同意它轉租。
 * 法定文件名是住宅包租契約書，條文依內政部公告，見 `master-lease-clauses.ts`。
 */
export interface MasterLeaseContractFields extends LeaseTermsFields, LeasePremisesFields {
  terms?: LeaseFamilyTerms;
  /** 租金支付、費用與稅費（#1316）。範本 v6 起才用，v5 以下讀 `terms`，存草稿時也不收。收款帳號只有遮罩。 */
  paymentTerms?: LeasePaymentTerms;
  /** 由租賃雙方選擇的項目（#1316）。範本 v6 起才用，v5 以下讀 `terms`。 */
  leaseTerms?: LeaseNoticeTerms;
  /**
   * 立約日（YYYY-MM-DD）。範本 v4：印在契約書的效力條款、簽署欄、附件二與附件三，送簽前必填（#855）。
   * 範本 v5 起只有紙本簽署要填，契約書與三份附件印同一天；線上簽署不印，簽約日是租賃雙方完成電子簽署之日（#1315）。
   */
  contractDate?: string;
  /** 附件一「租賃標的現況確認書」的內容（ADR-0112 決議 5）。範本 v4 起才印，v3 以下的合約有這個鍵也不印。 */
  conditionAnnex?: ConditionAnnex;
  /** 附件三「出租人負擔修繕費用之項目及範圍確認書」的內容（#862）。範本 v4 起才印。 */
  repairAnnex?: RepairAnnex;
}

/**
 * 轉租合約欄位值（MIL-199）：包租業者（包租業，甲方）把承租的租賃單位轉租給承租人（乙方）。
 * 法定文件名是住宅轉租契約，條文依內政部公告，見 `sublease-clauses.ts`。
 * 現況確認附件跟著轉租合約（ADR-0030 決議 6），內容存在 `statusAnnex`。
 */
export interface SubleaseContractFields extends LeaseTermsFields, LeasePremisesFields {
  statusAnnex?: StatusAnnex;
  terms?: LeaseFamilyTerms;
  /** 承租人 Email 空白期間記下的原本 Email（#1317，範本 v5 起）。用途與規則同 `LeaseContractFields.partyBEmail`，護的是 `terms.partyB`。只有伺服器寫。 */
  partyBEmail?: string;
  /** 承租人 Email 空白期間新填了哪幾項（#1492）。規則同 `LeaseContractFields.partyBNewItems`。只有伺服器寫。 */
  partyBNewItems?: readonly LesseeContactItem[];
  /** 租金支付、費用與稅費（#1316）。範本 v5 起才用，v4 以下讀 `terms`，存草稿時也不收。收款帳號只有遮罩。 */
  paymentTerms?: LeasePaymentTerms;
  /** 由租賃雙方選擇的項目（#1316）。範本 v5 起才用，v4 以下讀 `terms`。 */
  leaseTerms?: LeaseNoticeTerms;
  /** 包租契約的租賃期間（YYYY-MM-DD）。轉租期間不得逾包租契約的租賃期間，有填時檢核。 */
  masterLeaseStart?: string;
  masterLeaseEnd?: string;
  /**
   * 附件一「租賃標的現況確認書」的內容（#1318）：轉租公告的 12 項，形狀與包租合約的 `conditionAnnex` 相同。
   * 範本 v4 起才印，這時不再印 `statusAnnex`；v3 以下的合約有這個鍵也不印。
   */
  conditionAnnex?: ConditionAnnex;
  /** 附件三「包租業負責修繕項目及範圍確認書」的內容（#1319）。範本 v5 起才印，v4 以下的合約有這個鍵也不印。 */
  operatorRepairAnnex?: OperatorRepairAnnex;
}

// 報酬約定的形式（MIL-74）。保守版本只有兩種：每月固定金額、每月租金百分比。待法務確認（MIL-62）。
export const MANAGEMENT_FEE_MODES = ['monthly_fixed', 'rent_percentage'] as const;
export type ManagementFeeMode = (typeof MANAGEMENT_FEE_MODES)[number];

export const MANAGEMENT_FEE_MODE_LABELS: Record<ManagementFeeMode, string> = {
  monthly_fixed: '每月固定金額（元）',
  rent_percentage: '每月租金百分比（%）',
};

/**
 * 委託管理項目的代碼（MIL-238，公告應記載事項第五點）。
 * 固定七項（第（一）款到第（七）款）一定委託。選配七項（第（八）款第 1 目到第 7 目）逐約勾選。
 * `handover`（點交）、`repair`（修繕）、`rent_collection`（收取租金）、`deposit_management`（管理押金）
 * 與委託標的清單的委託範圍代碼（`MandateScope`）相同，其他模組靠它判斷受託人能不能代為處理，不得改名。
 */
export const MANAGEMENT_FIXED_ITEM_CODES = [
  'handover',
  'occupant_verification',
  'rent_dunning',
  'repair',
  'dispute_mediation',
  'settlement',
  'return_urging',
] as const;
export type ManagementFixedItemCode = (typeof MANAGEMENT_FIXED_ITEM_CODES)[number];

export const MANAGEMENT_OPTIONAL_ITEM_CODES = [
  'rent_collection',
  'deposit_collection',
  'deposit_management',
  'advance_payment',
  'common_area_cleaning',
  'leftover_handling',
  'furniture_procurement',
] as const;
export type ManagementOptionalItemCode = (typeof MANAGEMENT_OPTIONAL_ITEM_CODES)[number];

export type ManagementItemCode = ManagementFixedItemCode | ManagementOptionalItemCode;

/** 報酬的給付方式（公告應記載事項第四點第二項）。 */
export const MANAGEMENT_FEE_PAY_METHODS = ['cash', 'deduct_from_rent', 'transfer', 'other'] as const;
export type ManagementFeePayMethod = (typeof MANAGEMENT_FEE_PAY_METHODS)[number];

/** 一方當事人對電子通知的同意（電子簽章法第五條）。各自勾選，沒勾視為不同意。 */
export interface ElectronicNoticeConsent {
  /** 同意以契約記載的電子郵件信箱作為書面通知。 */
  email: boolean;
  /** 同意以平台的站內通知作為書面通知。 */
  platform: boolean;
}

/**
 * 委託管理契約範本 v3 的選項與約定（MIL-238）。全部可選：v2 以下的合約沒有這個鍵，也不讀。
 * 沒填的值條文印「未填」或底線，送簽前的檢核（`missingFieldsForSend`）擋下必填沒填的合約。
 */
export interface ManagementTerms {
  /** 審閱日數，至少三日。沒填時條文印三日。 */
  reviewDays?: number;
  /** 報酬給付的週期，單位是月：1 是按月，多於 1 是按期。 */
  feePeriodMonths?: number | null;
  /** 每期給付的日（1 到 31）。 */
  feePayDay?: number | null;
  feePayMethods?: ManagementFeePayMethod[];
  /** 轉帳時的金融機構、戶名與帳號。只是契約文字，平台不收款也不入帳。 */
  feeBankName?: string;
  feeAccountName?: string;
  feeAccountNo?: string;
  feeOtherNote?: string;
  /** 勾選的選配項目。固定七項不在這裡。 */
  optionalItems?: ManagementOptionalItemCode[];
  /** 代為收取租金與押金時的交付方式。 */
  rentDeliveryNote?: string;
  depositDeliveryNote?: string;
  /** 繳款期限屆滿後幾日內催收（第九點第一項第四款）。 */
  dunningDays?: number | null;
  /** 代收租金或押金後幾日內交付，不得超過三十日（第九點第一項第七款）。 */
  deliveryDays?: number | null;
  /**
   * 委託人的部分只由委託人本人選（#1321），有選擇紀錄（`MandatorNoticeChoice`）才算數。
   * 舊草稿裡業者代勾的只有 email 與 platform 兩個布林，視為還沒選（`src/lib/mandator-notice-choice.ts`）。
   */
  electronicNotice?: { mandator?: MandatorNoticeChoice | ElectronicNoticeConsent; mandatary?: ElectronicNoticeConsent };
}

/**
 * 委託人本人對電子通知的選擇（#1321）。選的人與時間由資料庫寫（觸發器 org.contracts_mandator_notice_guard），
 * 請求帶的值一律丟掉；textVersion 是委託人當時看到的說明文字版本。
 */
export interface MandatorNoticeChoice extends ElectronicNoticeConsent {
  textVersion: number;
  partyId: string;
  chosenAt: string;
}

/**
 * 委託標的清單中一個租賃單位的標示與範圍（MIL-238，公告應記載事項第二點），以租賃單位的 propertyId 為鍵。
 * 門牌取自委託標的清單的地址快照，不在這裡。
 * 平台帶入的三項（`buildingNo`、`rightsScope`、`platformVerified`）由伺服器端從已核對的所有權部寫入，
 * 使用者的輸入一律丟掉。權利範圍的算法與 `LeaseContractFields.rightsScope` 相同（MIL-226）。
 */
export interface ManagementUnitMark {
  buildingNo?: string;
  rightsScope?: RightsScope;
  /** 這個租賃單位的出租權源已通過平台核對。全部單位都是 true，條文才印「受託人已核對有權委託之證明文件」。 */
  platformVerified?: boolean;
  /** 基地坐落地號。 */
  lotNo?: string;
  /** 有無設定他項權利：委託人擬約時填，null 或沒有鍵是尚未填。 */
  hasEncumbrance?: boolean | null;
  /** 他項權利的種類。有設定時必填。 */
  encumbranceKinds?: string;
  /** 有無查封登記：委託人擬約時填。 */
  hasSeizure?: boolean | null;
  /** 租賃住宅委託管理的範圍：全部或一部。一部時在 rangeNote 寫房間、面積與車位。 */
  range?: 'whole' | 'part';
  rangeNote?: string;
  /** 以下為選填，平台沒有這些資料，沒填時條文印「未填」。 */
  totalArea?: number | null;
  mainBuilding?: string;
  accessoryBuilding?: string;
  commonPart?: string;
  hasParking?: boolean | null;
  parkingCars?: number | null;
  parkingMotorcycles?: number | null;
}

/** 受託人（公司）的資料。`entityName` 與統一編號、登記證字號由伺服器端從已驗證的執業主體帶入，其餘由受託人填。 */
export interface ManagementMandataryInfo extends LeasePartyContact {
  entityName?: string;
}

/**
 * 委託管理合約欄位值（MIL-74）。委託人（甲方）與受託人（乙方）的姓名與 email、委託期間、報酬約定。
 * 受託人的執業主體與專任管理人員存成案件成員（org.case_members 的席位欄），
 * 委託標的清單與委託範圍存在 contract_mandate_items（src/lib/mandate-schedule），不在欄位裡。
 * 受託人是執業主體時，乙方姓名與 email 由當事人簽署人帶入（ADR-0018 決議 2）。
 *
 * 範本 v3（MIL-238）起，條文依內政部公告逐點撰寫，欄位加了下面全部可選的鍵。v2 以下的合約不讀這些鍵。
 */
export interface ManagementContractFields extends ContractFieldsBase {
  mandatorName: string; // 委託人（甲方）
  mandatorEmail: string;
  mandataryName: string; // 受託人（乙方）
  mandataryEmail: string;
  termStart: string; // 委託期間起日 YYYY-MM-DD
  termEnd: string; // 委託期間迄日
  feeMode: ManagementFeeMode | null; // 報酬約定的形式
  feeValue: number | null; // 元，或租金的百分比
  /** 委託人的戶籍地址、通訊地址與聯絡電話。只由委託人自己填，不從別處帶入。 */
  mandatorContact?: LeasePartyContact;
  mandatary?: ManagementMandataryInfo;
  /** 租賃住宅管理人員。姓名、證書字號與 email 由伺服器端從已驗證的執業人員帶入。 */
  manager?: LeaseManagerContact;
  /** 各租賃單位的標示與範圍，鍵是委託標的清單的 propertyId。 */
  units?: Record<string, ManagementUnitMark>;
  managementTerms?: ManagementTerms;
  /** 委託管理標的現況確認書的內容。範本 v3 起必附。 */
  statusAnnex?: StatusAnnex;
}

/** 委託租賃合約的欄位：範本的全部欄位（src/lib/letting-mandate），加上各合約共用的分流條件。範本沒有「其他約定事項」，`extra` 一律是空字串。 */
export interface LettingMandateContractFields extends LettingMandateFields {
  routing?: ContractRoutingConditions;
  extra: string;
}

/** 合約欄位：以合約的 `contract_type` 判別（見 `Contract`）。 */
export type ContractFields =
  | LeaseContractFields
  | ManagementContractFields
  | MasterLeaseContractFields
  | SubleaseContractFields
  | LettingMandateContractFields;

// 簽署角色（ADR-0010）：簽署人在文件上的地位。`party_a`、`party_b` 是平台內部的角色鍵，不是顯示的稱謂。
// `co_owner` 是共有人同意書的簽署人（#536）。共有人不是執業人員，不寫簽章紀錄與簽署失效紀錄。
export const SIGNER_ROLES = ['party_a', 'party_b', 'practitioner', 'co_owner'] as const;
export type SignerRole = (typeof SIGNER_ROLES)[number];

// 合約與簽章規則表用的簽署角色：不含共有人。合約的簽署序列與歷程只有這三種。
export type ContractSignerRole = Exclude<SignerRole, 'co_owner'>;

// 合約當事人的簽署角色。簽署區編輯器與範本簽署欄只有這兩種，執業人員的簽署欄屬 P0-12。
export const CONTRACT_PARTY_ROLES = ['party_a', 'party_b'] as const satisfies readonly SignerRole[];
export type ContractPartyRole = (typeof CONTRACT_PARTY_ROLES)[number];

// 簽署區域：座標為「相對該頁的比例值」（0~1，原點左上、y 向下，同瀏覽器慣例）。
// 送簽時由點點簽 adapter 轉成 PDF points（原點左下）。
export interface SignatureField {
  id: string;
  signer: SignerRole;
  // 簽署席位（ADR-0021 決議 5）：值是規則列的 rule_id。居間加包租時有兩位執業人員，靠它區分。
  // 選填。舊資料沒有，以簽署角色對應（歸該角色的第一個席位）。
  slot?: string;
  page: number; // 0-based
  x: number;
  y: number;
  w: number;
  h: number;
}

// 合約完成時向點點簽取回並隨合約保存的兩份文件（規格第 9 節）
export const CONTRACT_FILE_KINDS = ['signed_pdf', 'audit_trail'] as const;
export type ContractFileKind = (typeof CONTRACT_FILE_KINDS)[number];

export const CONTRACT_FILE_LABELS: Record<ContractFileKind, string> = {
  signed_pdf: '已簽 PDF',
  audit_trail: '簽署紀錄檔',
};

export type ContractFileStatus = 'saved' | 'failed';

// 保存結果一律入庫：成功記檔案資訊，失敗記錯誤訊息供補抓
export interface ContractFile {
  id: number;
  contract_id: string; // 合約的 ULID
  kind: ContractFileKind;
  status: ContractFileStatus;
  file_name: string;
  sha256: string | null; // 檔案內容的 SHA-256，失敗時為 null
  byte_size: number | null;
  content_type: string | null;
  error: string | null;
  saved_at: string;
}

interface ContractBase {
  id: string; // ULID（ADR-0012 決議 9）。畫面顯示末 6 碼，用 shortUlid
  // 物件的 ULID，與合約同組織（複合外鍵 (org_id, property_id)）
  property_id: string | null;
  status: ContractStatus;
  signature_fields: SignatureField[];
  declined_reason: string | null;
  // 衍生自哪份合約（ADR-0006）：只有「撤回後複製為新草稿」的修約路徑會記錄，拒簽後的複製為 null
  derived_from: string | null;
  // 審閱期（MIL-242）：業者聲明的「交付契約全文的日期」（台北日期，YYYY-MM-DD）與伺服端記下填寫的時間。
  // 沒有記錄是 null。草稿的內容改動、撤回後複製的新草稿都是 null。可簽日用 review-period 的 reviewSignableOn 算
  review_delivered_on: string | null;
  review_delivered_at: string | null;
  /**
   * 草稿的契約內容（fields）最後一次改動的台北日期（YYYY-MM-DD），由資料庫的觸發器寫（#1312）。
   * 交付日不得早於它。null 或沒有帶是還沒記錄過交付日、或這個欄位出現之前的草稿沒有紀錄：沒有下限。
   * 簽署方式、簽名框的改動不算內容改動，不更新它。
   */
  changed_after_delivery_on?: string | null;
  /**
   * 草稿選的簽署方式（#785）。null 是「還沒選」：新草稿都從這裡開始，選了之後才能送簽（#1137）。沒有帶時也視為還沒選。
   * 選過之後，送簽請求沒帶方式時用這裡的值，有帶時以請求為準。
   */
  signing_method?: 'online' | 'paper' | null;
  created_at: string;
  updated_at: string | null;
}

// 合約類型（ADR-0021 決議 2）：決定簽章分流的文件類型與欄位形狀。既有合約一律是 lease。
export interface LeaseContract extends ContractBase {
  contract_type: 'lease';
  fields: LeaseContractFields;
}

export interface ManagementContract extends ContractBase {
  contract_type: 'management';
  fields: ManagementContractFields;
}

export interface MasterLeaseContract extends ContractBase {
  contract_type: 'master_lease';
  fields: MasterLeaseContractFields;
}

export interface SubleaseContract extends ContractBase {
  contract_type: 'sublease';
  fields: SubleaseContractFields;
}

export interface LettingMandateContract extends ContractBase {
  contract_type: 'letting_mandate';
  fields: LettingMandateContractFields;
}

/** 合約：以 `contract_type` 判別的聯集，欄位形狀跟著類型走。 */
export type Contract = LeaseContract | ManagementContract | MasterLeaseContract | SubleaseContract | LettingMandateContract;

/** 租賃類合約：租賃、包租、轉租。兩方當事人、租金、押金與租期的欄位相同（`LeaseTermsFields`），案件與帳務的處理也相同。 */
export type LeaseFamilyContract = LeaseContract | MasterLeaseContract | SubleaseContract;

/** 租賃類合約的類型。 */
export const LEASE_FAMILY_TYPES = ['lease', 'master_lease', 'sublease'] as const;

export function isLeaseFamilyContract(contract: Contract): contract is LeaseFamilyContract {
  return (LEASE_FAMILY_TYPES as readonly string[]).includes(contract.contract_type);
}

// 衍生鏈上的一份合約（詳情頁「關聯合約」分頁只需編號與狀態）
export interface ContractRelationRef {
  id: string;
  status: ContractStatus;
}

// 一份合約的衍生關聯：前身（本約衍生自誰）與後繼（誰衍生自本約）
export interface ContractRelations {
  derived_from: ContractRelationRef | null;
  derived_contracts: ContractRelationRef[];
}

// 合約歷程（見 GLOSSARY.md、ADR-0007）：附屬合約的 append-only 里程碑事件。
// 只記這十一種；草稿編輯流水與下載／查看等讀式操作不記。
export const CONTRACT_EVENT_TYPES = [
  'created', // 建立（衍生自撤回合約時附註來源）
  'sent', // 送簽
  'tenant_signed', // 乙方簽署。舊資料專用，只保留顯示，新事件用 signer_signed
  'signer_signed', // 簽署人簽署，行為者為該位角色
  'declined', // 拒簽（附註原因）
  'completed', // 簽署完成
  'voided', // 撤回
  'copied', // 被複製為新草稿
  'credential_lapsed', // 執業人員簽署時不可簽章（MIL-75，ADR-0018 決議 11）
  'auto_void_failed', // 簽署時不可簽章後，自動撤回失敗（MIL-75，ADR-0021 決議 7）
  'signers_merged', // 同一人兼任當事人簽署人與執業人員，送簽時合併成一位簽署人（MIL-76，ADR-0018 決議 9）
] as const;
export type ContractEventType = (typeof CONTRACT_EVENT_TYPES)[number];

export const CONTRACT_EVENT_TYPE_LABELS: Record<ContractEventType, string> = {
  created: '建立合約',
  sent: '送簽',
  tenant_signed: '乙方簽署',
  signer_signed: '簽署人簽署',
  declined: '拒簽',
  completed: '簽署完成',
  voided: '撤回',
  copied: '被複製為新草稿',
  credential_lapsed: '簽署時不可簽章',
  auto_void_failed: '自動撤回失敗',
  signers_merged: '同一人兼任，合併簽署人',
};

// 簽署人的行為者一律用簽署角色。landlord 是送簽與撤回的發動者，tenant 只有舊資料。
// 合約歷程的行動者。清單必須和 contract_events 的 actor CHECK 一致，共有人不會出現在合約歷程。
export const CONTRACT_EVENT_ACTORS = ['landlord', 'tenant', 'system', 'party_a', 'party_b', 'practitioner'] as const;
export type ContractEventActor = (typeof CONTRACT_EVENT_ACTORS)[number];

// 簽署角色 party_a、party_b 的稱謂依合約類型決定，不在這張表：用 `contract-detail.ts` 的 `contractEventActorLabel(actor, contractType)`（MIL-232）。
export const CONTRACT_EVENT_ACTOR_LABELS: Record<Exclude<ContractEventActor, ContractPartyRole>, string> = {
  landlord: TERMS.lessor,
  tenant: TERMS.lessee,
  system: '系統',
  practitioner: PRACTITIONER_TITLE,
};

export interface ContractEvent {
  id: string; // ULID，同一份合約內依 id 排序就是發生順序
  contract_id: string;
  type: ContractEventType;
  actor: ContractEventActor;
  note: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// 申請：委託管理申請與住宅包租申請（MIL-206，spec MIL-193，ADR-0029、ADR-0030）
// 路徑在 src/app/api/mandate-requests。業者端與屋主端各有一種形狀：業者端沒有屋主的任何資料，
// 所以「沒人打開」「有人打開」「已綁定但沒送出」三種情況在業者端的回應逐位元相同。

export const MANDATE_REQUEST_KINDS = ['management', 'master_lease', 'letting_mandate'] as const;
/** management 是委託管理申請，master_lease 是住宅包租申請，letting_mandate 是委託租賃申請（ADR-0112 決議 10）。 */
export type MandateRequestKind = (typeof MANDATE_REQUEST_KINDS)[number];

/** 讀取時判定的狀態：待屋主確認、待業者接受、已接受、未接受、已收回、已結束、已完成，加上依期限判定的失效。 */
export type MandateRequestStatus =
  | 'pending_owner'
  | 'pending_practice'
  | 'accepted'
  | 'declined'
  | 'withdrawn'
  | 'ended'
  | 'completed'
  | 'expired';

/** 未接受與已結束的是哪一方。未接受一律是 practice。 */
export type MandateRequestClosedBy = 'owner' | 'practice';

/** 業者代填的房子資料。欄位集合與登錄物件的請求本文相同，屋主確認時由登錄入口重新驗證。 */
export interface MandateRequestDraft {
  name: string;
  address: string;
  type?: PropertyType;
  size?: number | null;
  default_rent?: number | null;
  note?: string;
  anchor?: {
    key?: { city: string; town: string; section: string; buildingNo: string; subNo?: string };
    latitude?: number | null;
    longitude?: number | null;
  };
}

/** 業者代傳謄本時填的謄本表單欄位（與物件頁上傳謄本相同）。 */
export interface MandateRequestTranscriptForm {
  claimed_owner: string;
  acquired_at: string;
  has_trust?: boolean;
  trust_registered_owner?: string;
  trust_related_parties?: string;
  trust_registration_status?: string;
  trust_lease_clause?: string;
}

/** 業者端讀到的申請（GET /api/mandate-requests、GET /api/mandate-requests/[id]）。不含屋主的任何資料。 */
export interface PracticeMandateRequest {
  id: string;
  kind: MandateRequestKind;
  /** 法定名稱：委託管理申請、住宅包租申請、委託租賃申請。 */
  kind_label: string;
  status: MandateRequestStatus;
  created_at: string;
  /** 目前仍有效的期限。已完成、已收回、未接受、已結束、已失效是 null。 */
  deadline: string | null;
  submitted_at: string | null;
  withdrawn_at: string | null;
  /** 業者接受的時間。MIL-210 起有值。 */
  accepted_at: string | null;
  /** 業者接受時指派的管理人員的任職 ID（自己組織的）。接受之前是 null。 */
  manager_employment_id: string | null;
  /** 未接受或已結束的時間。 */
  closed_at: string | null;
  /** 未接受（一律是 practice）或已結束的是哪一方。 */
  closed_by: MandateRequestClosedBy | null;
  /** 業者自己代填的資料。連結失效後是 null。 */
  draft: MandateRequestDraft | null;
  transcript_file_name: string | null;
  /** 屋主送出後才有數字。送出前是 null。 */
  unit_count: number | null;
  /**
   * 接受後，申請現在有效時，業者組織自己的營運資料列（MIL-210 後半）。接受之前、結束、失效、案件終止與屋主賣掉房子之後是空陣列。
   * 只有地址、名稱與租賃單位。不含屋主、謄本與其他共有人的任何資料。
   */
  units: PracticeRequestUnit[];
}

/** 業者因為申請而看得到的租賃單位（業者組織自己的營運資料列）。名稱第一版與地址相同，不是屋主的自訂名稱。 */
export interface PracticeRequestUnit {
  /** 業者組織的營運資料 ID（org.properties.id）。 */
  property_id: string;
  rental_unit_id: string;
  name: string;
  address: string;
  /**
   * 這個單位是業者自己因為這份申請新增的分租單位，不是申請原本涵蓋的單位（#1255）。
   * 伺服端建立包租與委託租賃案件只接受申請原本涵蓋的單位，所以來源與選單必須排除它。從資料庫讀出時一定有值。
   */
  added_by_practice?: boolean;
}

/**
 * 業者申請詳情的一個租賃單位的建號與委託人的權利範圍（registry.request_unit_marks，MIL-210 畫面段）。
 * 只有委託人自己的應有部分，沒有其他共有人的資料。rights 是 null 表示未核對（沒有所有權部的舊物件）。
 */
export interface PracticeRequestUnitMark {
  rental_unit_id: string;
  building_no: string | null;
  rights: RightsScope | null;
}

/** 業者申請詳情的委託人。只在身分是 admin 或 staff、而且申請已接受或已完成時才讀（讀一次寫一筆稽核）。 */
export type PracticeRequestPrincipal =
  /** 沒讀：身分是 viewer，或申請不是已接受、已完成。畫面不顯示委託人。 */
  | { access: 'hidden' }
  /** 讀不到：屋主還沒有同意資料告知、申請已失效，或舊的申請沒有送出者。三者不可區分。 */
  | { access: 'unavailable' }
  | { access: 'granted'; display_name: string; email: string };

/** 業者組織自己主辦、來源是這份申請的案件（MIL-210 畫面段）。畫面用它判斷擬約按鈕要不要出現。 */
export interface PracticeRequestCase {
  id: string;
  case_kind: StatutoryCaseKind;
  state: string;
  /** 包租案件的物件（業者組織的營運資料 ID）。委託管理案件是 null。 */
  property_id: string | null;
}

/** 產生連結的回應（POST /api/mandate-requests，201）。碼與連結只在這一次回應出現，之後沒有地方能取回。 */
export interface MandateRequestCreated extends PracticeMandateRequest {
  /** 站內路徑 /request/<碼>。畫面組成完整網址與 QR code。 */
  link_path: string;
}

/** 登入前的連結頁（GET /api/mandate-requests/link/[code]）。只有業者的公開資訊。 */
export interface MandateRequestLinkView {
  kind: MandateRequestKind;
  kind_label: string;
  practice: { name: string; tax_id: string; verified_kinds: string[] };
  expires_at: string;
}

/**
 * 屋主這份申請走到哪一步（MIL-224，registry.owner_request_progress）。連結失效的申請是 null，沒有進度可說。
 * - not_confirmed：還沒確認代填資料（沒有代填資料的申請也是這個值，那種屋主從選單選已成立的物件）。
 * - confirmed_awaiting_transcript：已確認，還沒交謄本。
 * - under_review：平台核對中。被個案擋住也是這個值，屋主分不出（ADR-0028 決議 1）。
 * - not_passed：核對沒通過。
 * - ready_to_submit：物件已成立，能選租賃單位送出。
 * - submitted：已送出，狀態由申請的 status 說明。
 */
export const OWNER_REQUEST_STEPS = [
  'not_confirmed',
  'confirmed_awaiting_transcript',
  'under_review',
  'not_passed',
  'ready_to_submit',
  'submitted',
] as const;
export type OwnerRequestStep = (typeof OWNER_REQUEST_STEPS)[number];

/** 選單裡一個租賃單位的狀態（MIL-224，registry.owner_unit_options）。只有 submittable 能選。 */
export const UNIT_OPTION_STATES = ['submittable', 'in_review', 'not_passed', 'no_transcript'] as const;
export type UnitOptionState = (typeof UNIT_OPTION_STATES)[number];

/** `GET /api/mandate-requests/unit-options` 的 `data`：屋主送出申請時的租賃單位選單。 */
export interface OwnerUnitOptions {
  /** 只含 states 有列出的租賃單位。能不能選看 states。 */
  groups: PropertyGroup[];
  /** 租賃單位 ID 對狀態。節點已失效（所有權已變更）的租賃單位不列出。 */
  states: Record<string, UnitOptionState>;
}

/**
 * 屋主的申請上，「申請送出者資料告知」的狀態（MIL-210 畫面段，registry.owner_request_principal_notice）。
 * - recorded：申請上已記下告知版本。業者要有它才讀得到委託人。還沒送出的申請一定是 false。
 * - is_submitter：呼叫者是不是送出申請的人。還沒送出時是 null。舊的申請沒有記錄送出者，補同意的人會成為送出者，所以是 true。
 * 補同意的按鈕只在 recorded 是 false 而且 is_submitter 是 true 時顯示。
 */
export interface OwnerPrincipalNotice {
  recorded: boolean;
  is_submitter: boolean | null;
}

/**
 * 屋主的申請詳情上，補共有人同意書的租賃單位（MIL-227 畫面段丙）。只含申請送出的單位，物件編號是讀遮罩名單用的。
 * label 是地址加單位種類，同一份申請有多個單位時用來分辨。
 */
export interface OwnerRequestConsentUnit {
  unitId: string;
  propertyId: string;
  label: string;
}

/** 屋主端讀到的申請（GET /api/mandate-requests/[id]）。 */
export interface OwnerMandateRequest {
  id: string;
  kind: MandateRequestKind;
  kind_label: string;
  status: MandateRequestStatus;
  created_at: string;
  deadline: string | null;
  submitted_at: string | null;
  withdrawn_at: string | null;
  /** 業者接受的時間。屋主看得到已接受，看不到業者指派的管理人員。 */
  accepted_at: string | null;
  /** 未接受或已結束的時間。 */
  closed_at: string | null;
  /** 已結束的是哪一方。未接受時是 practice，不含任何原因。 */
  closed_by: MandateRequestClosedBy | null;
  practice: { name: string; tax_id: string; verified_kinds: string[] };
  /** 業者代填的資料。屋主確認前的待確認內容。連結失效或送出後是 null。 */
  draft: MandateRequestDraft | null;
  has_transcript: boolean;
  /** 屋主已確認代填資料。確認後登錄的租賃單位 ID。 */
  confirmed_unit_id: string | null;
  /** 已送出的申請含的租賃單位。 */
  unit_ids: string[];
  /** 這份申請的個資告知文字，屋主確認代填資料時必須顯示。 */
  consent_notice: { notice_type: string; version: number; title: string; text: string } | null;
  /** 申請走到哪一步（MIL-224）。只有屋主端有，業者端的申請沒有這個欄位。連結失效時是 null。 */
  progress: OwnerRequestStep | null;
  /** 申請送出者資料告知的狀態（MIL-210 畫面段）。 */
  principal_notice: OwnerPrincipalNotice;
}

/** 業者接受申請時能指派的管理人員（GET /api/mandate-requests/manager-candidates）。只回自己組織合格的人。 */
export interface MandateManagerCandidate {
  /** 任職 ID。接受時帶進 body 的 manager_employment_id。 */
  employment_id: string;
  display_name: string;
  certificate_kind: 'rental_housing_manager' | 'real_estate_broker';
}

// ---------------------------------------------------------------------------
// 共有人同意書（MIL-227 資料段一）。只給上傳者組織的 admin 與 staff。不含原檔的 key 與 SHA-256、遮罩姓名、登記次序與所有權部 ID：
// 原檔只經 GET /api/contracts/[id]/co-owner-consents/[consentId]/file 讀，每次讀取寫稽核事件。

export type CoOwnerConsentKind = 'consent_letter' | 'management_agreement';
export type CoOwnerConsentStatus = 'pending_review' | 'verified' | 'rejected' | 'ended' | 'withdrawn';

/** 一份上傳的同意書。covered_row_nos 是涵蓋的列號，對照上傳者讀得到的所有權部。 */
export interface CoOwnerConsentView {
  id: string;
  /** 同一份合約從 1 起的序號。 */
  seq: number;
  kind: CoOwnerConsentKind;
  /**
   * pending_review 待核對、verified 營運者核對通過、rejected 退回、withdrawn 上傳者撤下、ended 通過後失效（共有人撤回同意）。
   * 通過不代表現在計入門檻：所有權部換新後對不上的列不計入，人數與應有部分合計看 summary。
   */
  status: CoOwnerConsentStatus;
  covered_row_nos: number[];
  file_name: string;
  content_type: string;
  byte_size: number;
  uploaded_at: string;
  /** 退回時的固定原因碼（REJECT_REASONS），其他狀態是 null。 */
  reject_reason: string | null;
  /** 失效時的固定原因碼（END_REASONS），其他狀態是 null。 */
  ended_reason: string | null;
  /** 營運者通過、退回，或上傳者撤下的時間。待核對是 null。 */
  resolved_at: string | null;
  /** 通過時記下的文件期間（YYYY-MM-DD）。文件沒寫是 null。 */
  period_start: string | null;
  period_end: string | null;
}

/** 屋主端的同意人數與應有部分合計（MIL-227 資料段二甲）。不含姓名與列號。status 不是 evaluated 時只有 status。 */
export interface CoOwnerConsentSummary {
  status: 'not_applicable' | 'no_roster' | 'signer_not_on_roster' | 'evaluated';
  /** 已核對而且現在計入的共有人數，不含簽約人自己。 */
  verified_count?: number;
  /** 同意的人數，含簽約人自己。 */
  agreed_count?: number;
  /** 所有權部的列數。 */
  total?: number;
  /** 人數過半需要的人數。 */
  required_count?: number;
  /** 同意的應有部分合計，分數的字串。 */
  agreed_share?: { num: string; den: string };
  met?: boolean;
  share_over_half?: boolean;
  share_over_two_thirds?: boolean;
}

/** GET /api/contracts/[id]/co-owner-consents。notice 是共有人同意書個資告知，agreed 為 true 才能上傳。 */
export interface CoOwnerConsentList {
  contract_id: string;
  consents: CoOwnerConsentView[];
  /** 有一份 pending_review 時為 true，要先撤下才能再上傳。 */
  has_pending: boolean;
  /** 目前同意的人數與應有部分合計。 */
  summary: CoOwnerConsentSummary;
  notice: { notice_type: string; version: number; title: string; text: string; agreed: boolean };
  /** 上傳說明：書面、載明房屋、事項與期間、簽名或蓋章、請勿上傳身分證影本。 */
  requirements: string;
  max_bytes: number;
}

/**
 * GET /api/mandate-requests/[id]/units/[unitId]/co-owner-consents（MIL-227 資料段二丙）。業者主辦的合約，屋主補同意書。
 * 形狀同 CoOwnerConsentList，目標是申請加租賃單位。summary 是這個單位目前同意的人數與應有部分合計。
 */
export interface RequestCoOwnerConsentList extends Omit<CoOwnerConsentList, 'contract_id'> {
  request_id: string;
  rental_unit_id: string;
}
