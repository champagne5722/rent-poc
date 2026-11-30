// 共有人同意書的公開介面（MIL-227 資料段一）。伺服器端的程式從這裡 import。
// 前端只 import 純函式與常數：./rules（不要從這裡 import，這裡有伺服器端的程式）。
export {
  openConsentFileFlow,
  uploadConsentFlow,
  withdrawConsentFlow,
  type ConsentActor,
  type ConsentFlowDeps,
  type ConsentTarget,
  type OpenFileFlowResult,
  type UploadFlowResult,
  type UploadInput,
  type WithdrawFlowResult,
} from './flows';
export { getConsentList, getRequestConsentList, listConsents, listRequestConsents, noticeState, recordNoticeConsent } from './repository';
export {
  CONSENT_FILE_MAX_BYTES,
  CONSENT_KINDS,
  CONSENT_NOTICE,
  COVERED_ROWS_MESSAGES,
  FORM_REQUIREMENTS_NOTE,
  NO_ID_COPY_NOTE,
  coveredRowsProblem,
  isConsentKind,
  type ConsentKind,
  type ConsentStatus,
  type CoveredRowsProblem,
} from './rules';
