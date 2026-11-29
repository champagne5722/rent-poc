// 點交證明區塊的判斷（MIL-138 畫面段）。純函式，沒有 I/O。
// 規則來源在伺服器：能不能送簽看 check 的回應，內容有沒有被動過看 contentIntact，畫面不另判斷。
// 這裡只決定顯示什麼文字，與哪些按鈕出現、能不能按。

import type { CertificateState, InspectionCertificateView } from '@/lib/inspection-certificates/types';
import { CERTIFICATE_LAPSE_REASON_TEXT, CERTIFICATE_TEXT } from '@/lib/labels/certificate-labels';
import type { InspectionKind } from '@/lib/labels/inspection-labels';
import type { PractitionerAssignmentInput } from '@/lib/practitioner-assignment/seats';
import type { CertificateApiResult, CertificateBlockReason, CertificateCheckResult, PractitionerChoice } from './certificate-api';

/** 案件在這兩個狀態才能產出與送簽（動作 inspection_certificate.issue）。撤回與作廢不看案件狀態。 */
export const ISSUE_CASE_STATES: readonly string[] = ['active', 'move_out'];

export type CertificateActionId = 'generate' | 'regenerate' | 'send' | 'preview' | 'discard' | 'withdraw' | 'download';

export interface CertificateAction {
  id: CertificateActionId;
  label: string;
  enabled: boolean;
  /** 不能按時寫在按鈕旁的原因。能按時是 null。 */
  disabledReason: string | null;
}

/** 送簽前檢查在畫面上的狀態。 */
export type CheckState =
  | { status: 'checking' }
  | { status: 'ok'; result: CertificateCheckResult }
  | { status: 'blocked'; reasons: CertificateBlockReason[] }
  | { status: 'error'; message: string };

/** check 的回應轉成畫面狀態。通過是 ok，有原因清單是 blocked，其他（網路、權限）是 error。 */
export function checkStateOf(result: CertificateApiResult<CertificateCheckResult>): CheckState {
  if (!result.ok) return result.reasons.length > 0 ? { status: 'blocked', reasons: result.reasons } : { status: 'error', message: result.message };
  return result.data.ok ? { status: 'ok', result: result.data } : { status: 'blocked', reasons: result.data.reasons };
}

/** 選單的指派轉成 API 的 practitioner。還沒選到執業人員時是 null，伺服器沿用合約上的專任管理人員。 */
export function practitionerChoiceOf(assignments: readonly PractitionerAssignmentInput[]): PractitionerChoice | null {
  const picked = assignments.find((a) => a.entityId !== '' && a.practitionerId !== '');
  return picked ? { entityId: picked.entityId, practitionerId: picked.practitionerId, partySignerId: picked.partySignerId } : null;
}

export interface CertificateViewInput {
  /** 這筆點交紀錄最新的一列證明。沒有證明是 null。 */
  certificate: InspectionCertificateView | null;
  kind: InspectionKind;
  /** 使用者能寫入（已合併呼叫端與伺服器的 canWrite）。 */
  canWrite: boolean;
  caseState: string;
  /** 送簽前檢查的狀態。只有尚未送簽的證明用得到。 */
  check?: CheckState;
}

export interface CertificateViewModel {
  /** 沒有證明是 null。 */
  state: CertificateState | null;
  description: string;
  /** 失效時寫原因。其他狀態是 null。 */
  lapseText: string | null;
  /** 內容快照重算的雜湊與存的不同。畫面要警示，並停用送簽與下載。 */
  notIntact: boolean;
  /** 狀態對應的時間。沒有證明是 null。 */
  time: { label: string; at: string } | null;
  actions: CertificateAction[];
}

const action = (id: CertificateActionId, label: string, disabledReason: string | null = null): CertificateAction => ({ id, label, enabled: disabledReason === null, disabledReason });

function sendDisabledReason(check: CheckState | undefined): string | null {
  switch (check?.status) {
    case 'ok':
      return null;
    case 'blocked':
      return CERTIFICATE_TEXT.checkBlocked;
    case 'error':
      return CERTIFICATE_TEXT.checkFailed;
    default:
      return CERTIFICATE_TEXT.checkPending;
  }
}

/** 由證明的狀態、使用者的權限與案件狀態，推出要顯示的文字與按鈕。 */
export function certificateViewOf({ certificate, kind, canWrite, caseState, check }: CertificateViewInput): CertificateViewModel {
  const canIssue = canWrite && ISSUE_CASE_STATES.includes(caseState);
  const caseBlocked = ISSUE_CASE_STATES.includes(caseState) ? null : CERTIFICATE_TEXT.caseStateBlocked;

  if (!certificate) {
    return {
      state: null,
      description: kind === 'move_out' ? CERTIFICATE_TEXT.noneDetailMoveOut : CERTIFICATE_TEXT.noneDetail,
      lapseText: null,
      notIntact: false,
      time: null,
      actions: canWrite ? [action('generate', CERTIFICATE_TEXT.generate, caseBlocked)] : [],
    };
  }

  const notIntact = !certificate.contentIntact;
  const intactReason = notIntact ? CERTIFICATE_TEXT.intactBlocked : null;
  const base = { state: certificate.state, notIntact, lapseText: null as string | null };

  switch (certificate.state) {
    case 'generated':
      return {
        ...base,
        description: CERTIFICATE_TEXT.generatedDetail,
        time: { label: CERTIFICATE_TEXT.generatedAt, at: certificate.createdAt },
        actions: canWrite
          ? [
              action('send', CERTIFICATE_TEXT.send, caseBlocked ?? intactReason ?? sendDisabledReason(check)),
              action('preview', CERTIFICATE_TEXT.preview),
              action('discard', CERTIFICATE_TEXT.discard),
            ]
          : [],
      };
    case 'signing':
      return {
        ...base,
        description: CERTIFICATE_TEXT.signingDetail,
        time: certificate.sentAt ? { label: CERTIFICATE_TEXT.sentAt, at: certificate.sentAt } : null,
        actions: canWrite ? [action('withdraw', CERTIFICATE_TEXT.withdraw)] : [],
      };
    case 'completed':
      return {
        ...base,
        description: CERTIFICATE_TEXT.completedDetail,
        time: certificate.completedAt ? { label: CERTIFICATE_TEXT.completedAt, at: certificate.completedAt } : null,
        actions: [action('download', CERTIFICATE_TEXT.download, intactReason)],
      };
    case 'lapsed':
      return {
        ...base,
        description: CERTIFICATE_TEXT.lapsedDetail,
        lapseText: certificate.lapseReason ? CERTIFICATE_LAPSE_REASON_TEXT[certificate.lapseReason] : null,
        time: certificate.lapsedAt ? { label: CERTIFICATE_TEXT.lapsedAt, at: certificate.lapsedAt } : null,
        actions: canWrite ? [action('regenerate', CERTIFICATE_TEXT.regenerate, caseBlocked)] : [],
      };
  }
}

/** 區塊要不要顯示：點交紀錄已完成（confirmed），而且案件有點交證明。不看案件狀態與點交種類（MIL-138 畫面段決定 1）。 */
export const showsCertificateSection = (recordState: string, hasCertificate: boolean): boolean => recordState === 'confirmed' && hasCertificate;

/** 由新到舊的列表裡，畫面顯示的那一列：最新的一列。 */
export const currentCertificateOf = (certificates: readonly InspectionCertificateView[]): InspectionCertificateView | null => certificates[0] ?? null;
