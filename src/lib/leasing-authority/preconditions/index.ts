// 出租權源送簽前提的公開介面。對接說明見 `./preconditions.ts` 檔頭。
export {
  checkLeasingAuthorityPreconditions,
  leasingAuthorityFactsList,
  requiredDocumentsFor,
  REQUIRED_DOCUMENT_LABELS,
} from './preconditions';
export type {
  LeasingAuthorityBlockCode,
  LeasingAuthorityBlockReason,
  LeasingAuthorityDocument,
  LeasingAuthorityKind,
  LeasingAuthorityPreconditionResult,
  LeasingAuthoritySendFacts,
  LeasingAuthoritySendFactsInput,
  LeasingAuthorityStatus,
  PrimaryLeasingAuthorityFacts,
  RequiredDocument,
  TrustFacts,
  TrustItem,
  UpstreamAuthorityFacts,
} from './preconditions';
