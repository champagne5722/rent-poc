// 標籤對照表（MIL-122）：介面與文件上的稱謂一律從這裡取字。
// 用詞來源：GLOSSARY「角色與合約地位」、PRD 0.2 與 P0-01。只匯出純函式與常數。

import type { StatutoryCaseKind } from '../cases/case-kind';

/**
 * 合約類型（ADR-0021 決議 2、ADR-0030 決議 6）：租賃、委託管理、包租、轉租、委託租賃五種，各有自己的範本。
 * `master_lease` 與 `sublease` 與案件種類同名同義：包租是屋主租給包租業者那一份，轉租是包租業者租給承租人那一份。
 */
export type ContractType = StatutoryCaseKind;

/** 稱謂的單一來源。其他常數與函式都從這裡組字，不另寫字串。 */
export const TERMS = {
  partyA: '甲方',
  partyB: '乙方',
  lessor: '出租人',
  lessee: '承租人',
  mandator: '委託人',
  mandatary: '受託人',
  /** 包租合約的乙方、轉租合約的甲方。法定稱謂照公告原文寫「包租業」。 */
  masterLessor: '包租業',
} as const;

export interface PartyLabels {
  /** 甲方的稱謂，例如「出租人」。 */
  partyA: string;
  /** 乙方的稱謂，例如「承租人」。 */
  partyB: string;
  /** 帶括號的完整寫法，例如「甲方（出租人）」。 */
  partyAFull: string;
  partyBFull: string;
}

const PARTY_TITLES: Record<ContractType, { partyA: string; partyB: string }> = {
  lease: { partyA: TERMS.lessor, partyB: TERMS.lessee },
  management: { partyA: TERMS.mandator, partyB: TERMS.mandatary },
  // 包租合約：出租人（屋主）與包租業。轉租合約：包租業與承租人（GLOSSARY「甲方」「乙方」）
  master_lease: { partyA: TERMS.lessor, partyB: TERMS.masterLessor },
  sublease: { partyA: TERMS.masterLessor, partyB: TERMS.lessee },
  letting_mandate: { partyA: TERMS.mandator, partyB: TERMS.mandatary },
};

/**
 * 五種合約的法定文件名（ADR-0030 決議 1、7，MIL-204）。畫面、送簽檔名與 PDF 標題都從這裡取字。
 * 合約類型定義的 `documentName` 與範本名稱讀這一份，不另寫字串。
 */
export const CONTRACT_DOCUMENT_NAMES: Record<ContractType, string> = {
  lease: '住宅租賃契約書',
  management: '租賃住宅委託管理契約書',
  master_lease: '住宅包租契約書',
  sublease: '住宅轉租契約書',
  letting_mandate: '房屋委託租賃契約書',
};

/**
 * 改名前的法定文件名（#586）。名稱照內政部範本更正：租賃、包租、轉租補「書」字，委託管理改字序。
 * 範本版本低於 `DOCUMENT_NAME_CURRENT_SINCE_VERSION` 的合約，PDF 標題與範本名稱維持這一份，
 * 已建立與已完成的合約不因改名而改變（ADR-0005）。
 */
export const PREVIOUS_DOCUMENT_NAMES: Record<ContractType, string> = {
  lease: '住宅租賃契約',
  management: '委託管理租賃住宅契約書',
  master_lease: '住宅包租契約',
  sublease: '住宅轉租契約',
  letting_mandate: '房屋委託租賃契約書',
};

/** 改用現行法定文件名的起始範本版本（#586）。租賃升到 v6，委託管理升到 v4，包租與轉租升到 v3。 */
export const DOCUMENT_NAME_CURRENT_SINCE_VERSION: Record<ContractType, number> = {
  lease: 6,
  management: 4,
  master_lease: 3,
  sublease: 3,
  letting_mandate: 1,
};

/** 合約類型現行的法定文件名。畫面與新建的合約用這個；舊版範本的文件標題用 `documentNameAtVersion`。 */
export function documentNameOf(contractType: ContractType): string {
  return CONTRACT_DOCUMENT_NAMES[contractType];
}

/** 綁某個範本版本的合約，文件上印的法定文件名。 */
export function documentNameAtVersion(contractType: ContractType, templateVersion: number): string {
  return templateVersion >= DOCUMENT_NAME_CURRENT_SINCE_VERSION[contractType]
    ? CONTRACT_DOCUMENT_NAMES[contractType]
    : PREVIOUS_DOCUMENT_NAMES[contractType];
}

/**
 * 文件改印法定稱謂的起始範本版本（MIL-204）。
 * 綁在這個版本以上的合約，PDF 與條文只印法定稱謂與法定文件名，不印「甲方」「乙方」。
 * 版本以下的合約維持原文，已建立與已完成的合約不因平台改版而改變（ADR-0005）。
 * 租賃升到 v3，委託管理、包租、轉租升到 v2。
 */
export const STATUTORY_TITLES_SINCE_VERSION: Record<ContractType, number> = {
  lease: 3,
  management: 2,
  master_lease: 2,
  sublease: 2,
  letting_mandate: 1,
};

/** 範本版本是否已改印法定稱謂與法定文件名。 */
export function usesStatutoryTitles(contractType: ContractType, templateVersion: number): boolean {
  return templateVersion >= STATUTORY_TITLES_SINCE_VERSION[contractType];
}

/**
 * 簽署角色在這種合約上的稱謂：當事人是法定稱謂（出租人、承租人等），執業人員是「執業人員」。
 * 畫面與文件顯示簽署角色時用這個函式，不用 types.ts 裡舊的簽署角色稱呼常數（MIL-204）。
 */
export function signerRoleTitle(role: 'party_a' | 'party_b' | 'practitioner' | 'co_owner',contractType: ContractType): string {
  if (role === 'practitioner') return PRACTITIONER_TITLE;
  if (role === 'co_owner') return CO_OWNER_TITLE;
  const { partyA, partyB } = PARTY_TITLES[contractType];
  return role === 'party_a' ? partyA : partyB;
}

/** 共有人簽署人的稱謂（GLOSSARY「共有人」）。共有人同意書的簽署人角色是 co_owner。 */
export const CO_OWNER_TITLE = '共有人';

/** 執業人員簽署欄的稱謂。 */
export const PRACTITIONER_TITLE = '執業人員';

/** 甲方與乙方的稱謂依合約類型決定（GLOSSARY「甲方」「乙方」）。 */
export function partyLabels(contractType: ContractType): PartyLabels {
  const { partyA, partyB } = PARTY_TITLES[contractType];
  return {
    partyA,
    partyB,
    partyAFull: `${TERMS.partyA}（${partyA}）`,
    partyBFull: `${TERMS.partyB}（${partyB}）`,
  };
}

/** 業別（ADR-0017 決議 5）。一個執業主體得兼營多種業別。 */
export type LicenseKind = 'management' | 'master_lease' | 'brokerage';

/**
 * 案件的業務類型：自管、代管（ADR-0030 決議 3，GLOSSARY「業務類型」）。只有租賃案件有。
 * 包租案件、轉租案件與委託管理案件沒有業務類型，它們由案件種類區分，見 src/lib/cases/case-kind.ts。
 */
export type BusinessType = 'self_managed' | 'managed';

/** 業務類型的畫面標籤（GLOSSARY「業務類型」）。 */
export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  self_managed: '自管',
  managed: '代管',
};

/** 證書種類（MIL-61 統一識別字）。 */
export type CertificateKind =
  | 'rental_housing_manager'
  | 'real_estate_broker'
  | 'real_estate_sales_agent';

const LICENSE_TITLES: Record<LicenseKind, string> = {
  management: '租賃住宅代管業者',
  master_lease: '租賃住宅包租業者',
  brokerage: '不動產經紀業者',
};

/** 決定兼營稱謂所需的案件事實：案件種類，租賃案件再加業務類型。 */
export interface TitleCaseBasis {
  caseKind: StatutoryCaseKind;
  /** 只有租賃案件看它。其他案件種類忽略。 */
  businessType?: BusinessType | null;
}

/** 案件要求哪一種業別。租賃自管不要求任何業別。 */
function requiredLicenseOf(basis: TitleCaseBasis): LicenseKind | null {
  switch (basis.caseKind) {
    case 'management':
      return 'management';
    case 'master_lease':
    case 'sublease':
      return 'master_lease';
    case 'letting_mandate':
      return 'brokerage';
    case 'lease':
      return basis.businessType === 'managed' ? 'management' : null;
  }
}

/**
 * 執業主體的法定稱謂（PRD 0.2、P0-01 AC2、AC5）。
 * 只有一種業別時，稱謂由業別決定，案件不影響。
 * 兼營時，稱謂由案件決定（ADR-0030，MIL-203）：委託管理案件與租賃代管案件用代管業者，包租案件與轉租案件用包租業者，委託租賃案件用經紀業者。
 * 兼營卻無法由案件決定時拋 RangeError，不猜稱謂。
 */
export function statutoryTitle(
  licenseKind: LicenseKind | readonly LicenseKind[],
  basis?: TitleCaseBasis,
): string {
  const kinds = [...new Set(typeof licenseKind === 'string' ? [licenseKind] : licenseKind)];
  if (kinds.length === 0) throw new RangeError('statutoryTitle：至少要有一種業別');
  if (kinds.length === 1) return LICENSE_TITLES[kinds[0]];

  const required = basis ? requiredLicenseOf(basis) : null;
  if (required && kinds.includes(required)) return LICENSE_TITLES[required];
  throw new RangeError(
    `statutoryTitle：兼營 ${kinds.join('、')} 時，案件種類 ${basis?.caseKind ?? '未提供'} 無法決定稱謂`,
  );
}

const PRACTITIONER_TITLES: Record<CertificateKind, string> = {
  rental_housing_manager: '租賃住宅管理人員',
  real_estate_broker: '不動產經紀人',
  real_estate_sales_agent: '不動產經紀營業員',
};

/** 執業人員依證書種類的法定稱謂（GLOSSARY「法定稱謂」）。 */
export function practitionerTitle(certificateKind: CertificateKind): string {
  return PRACTITIONER_TITLES[certificateKind];
}

/**
 * 介面與文件禁用的舊用詞（MIL-122 AC7）。給舊用詞 lint 測試用（legacy-terms.lint.test.ts）。
 * - everywhere：所有介面字串都禁用。
 * - contractPdfAndLessee：合約 PDF、承租人端與標章的字串另外禁用。
 * - exemptPhrases：含禁用詞作為子字串的合法詞，掃描時先排除。
 */
export const LEGACY_TERMS = {
  everywhere: ['房東', '租客', '房客', '出租方', '承租方', '業主'],
  contractPdfAndLessee: ['經理人'],
  exemptPhrases: ['執業主體'],
} as const;
