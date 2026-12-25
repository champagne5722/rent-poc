// 案件模型的型別（ADR-0094、ADR-0111、ADR-0112，#855）。沒有 I/O，畫面與伺服器共用。
// 名稱與資料表的對照在 docs/data-model.md。

import type { BusinessType, CaseMemberRelation } from '../cases/transitions';
import type { LicenseKind } from '../labels';

/** 案件狀態。每種業務只用其中一部分，由業務定義的 `transitions` 決定。 */
export const CASE_STATES = ['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'terminated', 'expired', 'aborted'] as const;
export type CaseState = (typeof CASE_STATES)[number];

/** 資產類型（#461）。土地與「其他」之後再加值。 */
export type AssetType = 'property' | 'movable';

/** 案件的一個標的。房子以租賃單位為標的。 */
export type CaseTarget =
  | { assetType: 'property'; propertyId: string; rentalUnitId: string }
  | { assetType: 'movable'; movableId: string };

export type TargetIssue = 'no_target' | 'asset_type_not_allowed' | 'too_many_targets' | 'different_properties';

/** 決定文件項目、前提與主辦組織資格的案件條件。 */
export interface CaseConditions {
  /** 經營方式，只有租賃案件有。欄位名沿用 business_type（ADR-0111 決議 5）。 */
  businessType: BusinessType | null;
  /** 仲介成交：平台把有生效委託租賃案件的經紀業者帶入居間（ADR-0106 決議 8）。 */
  brokered: boolean;
  /** 標的有多位所有權人，要共有人同意（ADR-0031 決議 8）。 */
  coOwned: boolean;
}

/** 前提關係的種類，存在 case_links.kind。 */
export type CaseLinkKind = 'managed_under' | 'sublet_under' | 'brokered_under';

/** 簽約前的申請種類。 */
export type RequestKind = 'management' | 'master_lease' | 'letting_mandate';

export type DocumentType = 'contract' | 'co_owner_consent' | 'sublease_consent' | 'property_disclosure' | 'lessor_notice';

/** 文件項目屬於骨幹的哪一步：確認當事人、準備合約與文件（含簽署）、進行中。 */
export type DocumentStep = 'parties' | 'documents' | 'ongoing';

/** 固定簽署順序的文件由誰簽：出租人、承租人，或經紀業者指派的經紀人。 */
export type DocumentSigner = 'lessor' | 'lessee' | 'real_estate_broker';

type When = (conditions: CaseConditions) => boolean;

/** 業務要求的一個文件項目。寫在程式裡，主辦組織不得增刪（ADR-0112 決議 2）。 */
export interface DocumentRequirement {
  /** `<案件種類>.<名稱>`，存在 case_documents.requirement_key。 */
  key: string;
  documentType: DocumentType;
  /** 畫面與文件的名稱。契約用內政部範本的標題。 */
  title: string;
  step: DocumentStep;
  required: boolean;
  /** 沒有寫代表一律適用。 */
  appliesWhen?: When;
  /** 同一件案件裡，這些項目完成後，本項才得送簽。 */
  sendAfter?: readonly string[];
  /** 線上送簽前要滿三日的審閱期。 */
  reviewPeriod?: boolean;
  /** 簽署人的順序。契約的順序由簽章分流規則決定，不寫在這裡。 */
  signers?: readonly DocumentSigner[];
  /** 要一起交給簽約對方的已簽文件副本，不必再簽。 */
  enclosedCopies?: readonly string[];
}

export interface PrerequisiteRule {
  link: CaseLinkKind;
  /** 前提案件的業務。 */
  caseKind: string;
  appliesWhen?: When;
}

/** 當事人的席位。`step` 之前必須填好。 */
export interface PartySeat {
  relation: CaseMemberRelation;
  /** 法定稱謂。 */
  title: string;
  step: 'parties' | 'documents';
  appliesWhen?: When;
}

/** 案件成立前必須滿足的條件。 */
export type EstablishmentCondition =
  /** 物件已成立，而且出面的屋主通過所有權核對。 */
  | 'property_verified'
  /** 主辦組織的業別通過核對。 */
  | 'host_license_verified'
  /** 主辦組織至少有一位可簽章的專任管理人員。 */
  | 'signable_manager'
  /** 主辦組織至少有一位可簽章的經紀人。 */
  | 'signable_broker'
  /** 屋主的申請已由主辦組織接受。 */
  | 'request_accepted';

/**
 * 案件結束時寫回資產的內容（ADR-0094 決議 3）。放棄的案件不寫回。
 * 執行在資料庫：case_history 與 movable_condition 由 migration 0401 的 registry.write_back_on_case_end（#1038，0481 履歷多「續約」），
 * sublease_authority_lapsed 由 cases_lapse_sublease_consent，listing_unlisted 由 case_terms_unlist 與每日計時器。
 */
export type AssetWriteBack =
  /** 租賃單位的履歷多一筆：業務、期間與結束的原因。 */
  | 'case_history'
  /** 退租點交記下的狀況寫到對應的動產（ADR-0092 決議 9）。 */
  | 'movable_condition'
  /** 包租業者的「轉租同意」出租權源失效。包租結束後，同意轉租的依據就不在了。ADR-0026 沒有寫這個情況，#855 補上。 */
  | 'sublease_authority_lapsed'
  /** 主辦組織在這個租賃單位的刊登下架（ADR-0101 決議 7、ADR-0106 決議 9）。 */
  | 'listing_unlisted';

/** 屋主把租賃單位的哪一件事交出去。出租方式由它推導。 */
export type Entrustment = 'letting' | 'management' | 'master_lease';

/** 一種業務的定義。新增一種業務只加一份定義，不改推導函式。 */
export interface BusinessDefinition {
  /** 案件種類，存在 cases.case_kind。 */
  kind: string;
  /** 畫面用詞，例如「租賃案件」。 */
  caseName: string;
  assetTypes: readonly AssetType[];
  targets: {
    cardinality: 'one_unit' | 'units_of_one_property' | 'many_units';
    /** 同一個租賃單位上，這種業務的期間不得重疊（跨組織）。續約得先簽好，起日接在舊的迄日之後（ADR-0104 決議 4）。 */
    exclusiveTerm: boolean;
  };
  /** 案件有經營方式（自管、代管）。 */
  hasBusinessType: boolean;
  seats: readonly PartySeat[];
  /** 主辦組織必須通過核對的業別。null 是屋主的組織，不看業別。 */
  hostLicense: (conditions: CaseConditions) => LicenseKind | null;
  /** 從哪一種申請開始。null 是直接建立。 */
  request: RequestKind | null;
  establishment: readonly { condition: EstablishmentCondition; appliesWhen?: When }[];
  documents: readonly DocumentRequirement[];
  prerequisites: readonly PrerequisiteRule[];
  transitions: Partial<Record<CaseState, readonly CaseState[]>>;
  writeBacks: readonly AssetWriteBack[];
  /** 沒有填迄日時視為仍有效。false 時視為無效。 */
  openEnded: boolean;
  /** 生效時給主辦組織的刊登權（ADR-0106 決議 6）。 */
  listingRight: { license: LicenseKind; requiresDesignatedBroker: boolean } | null;
  /** 生效時，租賃單位已經租給別人。 */
  leasesUnit: boolean;
  /** 屋主清單的區段：委託、出租。null 是屋主不是當事人。 */
  ownerSection: 'entrust' | 'rent' | null;
  entrusts: Entrustment | null;
}

/** 依案件條件算好的業務要求。 */
export interface CaseRequirements {
  hostLicense: LicenseKind | null;
  request: RequestKind | null;
  establishment: readonly EstablishmentCondition[];
  seats: readonly PartySeat[];
  documents: readonly DocumentRequirement[];
  prerequisites: readonly PrerequisiteRule[];
}
