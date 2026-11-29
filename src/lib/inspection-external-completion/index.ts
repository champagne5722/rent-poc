// 點交證明在系統外完成的公開介面（MIL-254）。其他模組只從這裡匯入。
export { externalCompletionBlocker, recordExternalCompletion } from './record';
export {
  getExternalCompletion,
  getExternalCompletionScanRef,
  openExternalCompletionScan,
  type ExternalCompletionScanRef,
  type OpenScanResult,
} from './read';
export { parseExternalCompletionRequest, type ExternalCompletionRequest, type ParseExternalCompletionRequestResult } from './request';
export {
  EXTERNAL_COMPLETION_NOTE_MAX,
  EXTERNAL_COMPLETION_SCAN_MAX_BYTES,
  type ExternalCompletionFailure,
  type ExternalCompletionFailureReason,
  type ExternalCompletionRecord,
  type ExternalCompletionScanInput,
  type RecordExternalCompletionInput,
  type RecordExternalCompletionResult,
} from './types';
