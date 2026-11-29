// 出租權源的送簽前提（MIL-150 先做範圍、ADR-0026 決議 10、MIL-42 Q2 補充規則 1、2）。
// 純函式：輸入權源與錨點事實，輸出擋下原因與給告知文字用的事實。不讀資料庫，不讀時間。
//
// 與 D 線 `checkSendPreconditions`（MIL-69、ADR-0018 決議 10）的對接方式：
//
// 1. D 線在送簽前組出 `LeasingAuthoritySendFacts`。資料來源是 B 線的權源與錨點讀取方法
//    （MIL-149、MIL-144 完成後提供）。本模組不負責讀取。
// 2. D 線呼叫 `checkLeasingAuthorityPreconditions(facts)`。
// 3. `reasons` 的每一項都是 `{ code, message }`，與 D 線其他原因同形。D 線把它們接在
//    自己的原因清單後面，全部列給使用者。代碼前綴不重疊，所以不需要改名。
// 4. 主要出租權源待驗證時擋下送簽（ADR-0028 決議 5，MIL-205）。「出租權源未驗證」的告知不再產生，
//    所以本模組不再回傳告知用的事實。
//
//   const authority = checkLeasingAuthorityPreconditions(authorityFacts);
//   const reasons = [...practitionerReasons, ...authority.reasons];
//   if (reasons.length > 0) return { ok: false, reasons };
//
// 事實由 `src/lib/ownership/send-facts.ts` 從所有權節點組出。
//
// 不列入送簽前提：謄本新鮮度（ADR-0026 決議 14）、疑似重複（ADR-0025 決議 10、P0-07 AC6）。

/**
 * ADR-0026 決議 1 的三種出租權源，加上業者因為申請持有單位的兩種（MIL-210 後半資料段二）：
 * mandate_request 是委託管理申請被接受，master_lease 是包租申請被接受。兩者不重用 authorization：
 * 申請有效時權源成立，沒有文件要補，也沒有上游鏈條，申請無效時的原因與沒有權源相同。
 */
export type LeasingAuthorityKind = 'ownership' | 'authorization' | 'sublease_consent' | 'mandate_request' | 'master_lease';

/** ADR-0026 決議 2 的四種狀態。 */
export type LeasingAuthorityStatus = 'pending_verification' | 'verified' | 'failed' | 'lapsed';

/** 使用者上傳或填寫的文件。 */
export type LeasingAuthorityDocument =
  | 'registry_transcript'
  | 'transcript_obtained_at'
  | 'authorization_letter'
  | 'sublease_consent_letter';

/** 謄本有信託登記時必須填的四項資料（ADR-0026 決議 1）。 */
export type TrustItem =
  | 'trust_registered_owner'
  | 'trust_parties'
  | 'trust_registration_status'
  | 'trust_leasing_power_clause';

/** 必要文件的全部項目。`registered_upstream` 由上游清單推導，不是上傳的檔案。 */
export type RequiredDocument = LeasingAuthorityDocument | TrustItem | 'registered_upstream';

export type TrustFacts = { registered: false } | { registered: true; providedItems: TrustItem[] };

/** 鏈條上的一個上游節點。 */
export interface UpstreamAuthorityFacts {
  id: string;
  kind: 'ownership' | 'authorization';
  status: LeasingAuthorityStatus;
}

interface AuthorityBase {
  id: string;
  status: LeasingAuthorityStatus;
  providedDocuments: LeasingAuthorityDocument[];
}

/** 租賃單位的主要出租權源。種類決定有哪些欄位：所有權是鏈條的根，沒有上游。 */
export type PrimaryLeasingAuthorityFacts =
  | (AuthorityBase & { kind: 'ownership'; trust: TrustFacts })
  | (AuthorityBase & { kind: 'authorization'; upstream: UpstreamAuthorityFacts[] })
  // 業者因為有效的申請持有單位：id 是申請 ID。申請有效時狀態是 verified，沒有必要文件，也沒有上游
  | (AuthorityBase & { kind: 'mandate_request' | 'master_lease' })
  | (AuthorityBase & {
      kind: 'sublease_consent';
      upstream: UpstreamAuthorityFacts[];
      /** 出租人是 H706021 已驗證的執業主體。C 線完成前由 `practiceRegistry` 判定。 */
      lessorIsVerifiedPracticeEntity: boolean;
    });

export interface LeasingAuthoritySendFacts {
  rentalUnitId: string;
  /**
   * 這個租賃單位在畫面與原因文字裡的名稱（MIL-212）。委託管理合約有多個受託單位，原因要指出是哪一個，
   * 名稱取業者自己的物件列（委託標的清單的快照），不用屋主的資料。單一單位的合約不帶。
   */
  unitLabel?: string;
  primaryAuthority: PrimaryLeasingAuthorityFacts | null;
  /**
   * 租賃單位所屬的物件還沒通過平台的文件核對（ADR-0028 決議 5）。
   * 由文件核對的結果決定，不得由鍵是否重複決定：送簽的結果不能讓使用者分辨別的組織是否登錄過同一個鍵。
   * 已有節點時由主要出租權源的狀態原因說明，不重複列，所以呼叫端只在沒有節點時設 true。
   */
  propertyNotVerified: boolean;
  /** 疑似重複待審。不擋送簽，也不得顯示給使用者（ADR-0025 決議 10）。 */
  hasPendingSuspectedDuplicate: boolean;
}

/** 送簽前提的權源事實：單一單位，或委託管理合約逐個受託單位一份（MIL-212）。 */
export type LeasingAuthoritySendFactsInput = LeasingAuthoritySendFacts | readonly LeasingAuthoritySendFacts[];

/** 統一成陣列。單一單位是只有一個元素的陣列。 */
export function leasingAuthorityFactsList(input: LeasingAuthoritySendFactsInput | undefined): readonly LeasingAuthoritySendFacts[] {
  if (input === undefined) return [];
  return Array.isArray(input) ? input : [input as LeasingAuthoritySendFacts];
}

export type LeasingAuthorityBlockCode =
  | 'no_primary_authority'
  | 'primary_authority_pending'
  | 'primary_authority_failed'
  | 'primary_authority_lapsed'
  | 'missing_documents'
  | 'upstream_not_verified'
  | 'lessor_not_verified_practice_entity'
  | 'property_not_verified';

export interface LeasingAuthorityBlockReason {
  code: LeasingAuthorityBlockCode;
  message: string;
  /** 只在 `missing_documents` 出現。 */
  missingDocuments?: RequiredDocument[];
  /** 只在 `upstream_not_verified` 出現。 */
  upstreamAuthorityIds?: string[];
}

export interface LeasingAuthorityPreconditionResult {
  blocked: boolean;
  reasons: LeasingAuthorityBlockReason[];
}

export const REQUIRED_DOCUMENT_LABELS: Record<RequiredDocument, string> = {
  registry_transcript: '第二類謄本',
  transcript_obtained_at: '謄本取得時間',
  authorization_letter: '授權書',
  sublease_consent_letter: '轉租同意書',
  registered_upstream: '已登錄的上游出租權源',
  trust_registered_owner: '信託的登記所有權人',
  trust_parties: '信託關係人',
  trust_registration_status: '信託登記狀態',
  trust_leasing_power_clause: '出租權限條款',
};

const TRUST_ITEMS: TrustItem[] = [
  'trust_registered_owner',
  'trust_parties',
  'trust_registration_status',
  'trust_leasing_power_clause',
];

/** ADR-0026 決議 6 的必要文件，依固定順序。 */
export function requiredDocumentsFor(kind: LeasingAuthorityKind, trustRegistered: boolean): RequiredDocument[] {
  switch (kind) {
    case 'ownership':
      return ['registry_transcript', 'transcript_obtained_at', ...(trustRegistered ? TRUST_ITEMS : [])];
    case 'authorization':
      return ['authorization_letter', 'registered_upstream'];
    case 'sublease_consent':
      return ['sublease_consent_letter', 'registered_upstream'];
    case 'mandate_request':
    case 'master_lease':
      return [];
  }
}

function missingDocumentsOf(authority: PrimaryLeasingAuthorityFacts): RequiredDocument[] {
  const provided = new Set<RequiredDocument>(authority.providedDocuments);
  if (authority.kind === 'ownership') {
    if (authority.trust.registered) for (const item of authority.trust.providedItems) provided.add(item);
  } else if ('upstream' in authority && authority.upstream.length > 0) {
    provided.add('registered_upstream');
  }
  const trustRegistered = authority.kind === 'ownership' && authority.trust.registered;
  return requiredDocumentsFor(authority.kind, trustRegistered).filter((doc) => !provided.has(doc));
}

function reason(
  code: LeasingAuthorityBlockCode,
  message: string,
  extra: Partial<LeasingAuthorityBlockReason> = {},
): LeasingAuthorityBlockReason {
  return { code, message, ...extra };
}

/**
 * 原因依固定順序排列：權源本身、文件、鏈條、出租人資格、物件核對。
 * 多項同時成立時全部列出，讓使用者一次補正。
 */
export function checkLeasingAuthorityPreconditions(
  facts: LeasingAuthoritySendFacts,
): LeasingAuthorityPreconditionResult {
  const reasons: LeasingAuthorityBlockReason[] = [];
  const authority = facts.primaryAuthority;

  if (authority === null) {
    // 物件沒有通過核對時，由 property_not_verified 說明，不再重複說「沒有出租權源」
    if (!facts.propertyNotVerified) {
      reasons.push(reason('no_primary_authority', '這個租賃單位沒有主要出租權源。請先登錄出租權源再送簽。'));
    }
  } else {
    if (authority.status === 'failed') {
      reasons.push(
        reason('primary_authority_failed', '主要出租權源驗證失敗，平台比對文件不符。請補件後重新送審。'),
      );
    } else if (authority.status === 'lapsed') {
      reasons.push(reason('primary_authority_lapsed', '主要出租權源已失效。請登錄新的出租權源再送簽。'));
    } else if (authority.status === 'pending_verification') {
      reasons.push(reason('primary_authority_pending', '主要出租權源還在等平台核對文件。核對通過後才能送簽。'));
    }

    const missing = missingDocumentsOf(authority);
    if (missing.length > 0) {
      const labels = missing.map((doc) => REQUIRED_DOCUMENT_LABELS[doc]).join('、');
      reasons.push(
        reason('missing_documents', `出租權源的必要文件未齊，缺少：${labels}。`, { missingDocuments: missing }),
      );
    }

    if ('upstream' in authority) {
      const notVerified = authority.upstream.filter((node) => node.status !== 'verified').map((node) => node.id);
      if (notVerified.length > 0) {
        reasons.push(
          reason('upstream_not_verified', '出租權源的上游不是已驗證。上游驗證完成後才能送簽。', {
            upstreamAuthorityIds: notVerified,
          }),
        );
      }
    }

    if (authority.kind === 'sublease_consent' && !authority.lessorIsVerifiedPracticeEntity) {
      reasons.push(
        reason(
          'lessor_not_verified_practice_entity',
          '轉租同意的出租人必須是已驗證的包租業執業主體。請先完成業別驗證。',
        ),
      );
    }
  }

  if (facts.propertyNotVerified) {
    reasons.push(reason('property_not_verified', '物件尚未通過平台的文件核對。通過後才能送簽。'));
  }

  // 疑似重複待審不擋送簽，也不得出現在原因或事實裡（ADR-0025 決議 10）

  return { blocked: reasons.length > 0, reasons };
}
