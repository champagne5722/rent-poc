// 系統外結算紀錄的公開介面（MIL-243）。其他模組只從這裡匯入。
export { checkSettlement, recordSettlement, settlementBlocker } from './record';
export { getSettlementEvidenceRef, getSettlementRecord, openSettlementEvidence, type OpenEvidenceResult, type SettlementEvidenceRef } from './read';
export { parseSettlementRequest, type ParseSettlementRequestResult, type SettlementRequest } from './request';
export {
  SETTLEMENT_METHODS,
  SETTLEMENT_NOTE_MAX,
  UNSETTLED_REASON_MAX,
  UNSETTLED_REASON_PRIVACY_HINT,
  type RecordSettlementInput,
  type RecordSettlementResult,
  type SettlementEvidenceInput,
  type SettlementFailure,
  type SettlementMethod,
  type SettlementRecord,
} from './types';
