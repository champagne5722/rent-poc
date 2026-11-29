import type { IssuedSeatLink, PaperWarning } from './upload';
import { PAPER_UPLOAD_FORM } from './upload';
import type { PaperStatus } from './status';

// 業者端 route 的回應形狀（MIL-249）。內部用 camelCase，API 用 snake_case，與其他合約 route 一致。
// 連結碼的明碼只出現在 linkJson（上傳與重發的回應），狀態的回應不含任何碼或碼的雜湊。

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** 新發出的連結。code 是明碼，只在產生的這次回應出現。 */
export function linkJson(link: IssuedSeatLink) {
  return {
    confirmation_id: link.confirmationId,
    signer_id: link.signerId,
    role: link.role,
    role_title: link.roleTitle,
    name: link.name,
    code: link.code,
    path: link.path,
    expires_at: link.expiresAt.toISOString(),
  };
}

export function warningJson(warning: PaperWarning) {
  return { code: warning.code, message: warning.message, ...(warning.signableOn ? { signable_on: warning.signableOn } : {}) };
}

/**
 * 業者端的紙本簽署狀態。
 * - stage：awaiting_scan（待上傳掃描檔）、awaiting_confirmation（待對方確認）、completed、declined、voided。
 * - seats：每位對方席位的狀態 no_link（沒有連結）、pending（待確認）、expired（逾期未確認，不視為確認）、confirmed、declined。
 *   沒有明碼，也沒有碼的雜湊：要新的連結用重發。
 * - upload：只有 awaiting_scan 有。上傳表單的上限與聲明（文字與版本取自這裡，畫面不另寫）。
 * - event_resend：這次讀取是否補送了卡住的事件。none 沒有要補，sent 已補送（task_status 是補送之後的狀態），failed 補送失敗，下次讀取會再試。
 */
export function statusJson(status: PaperStatus, eventResend: 'none' | 'sent' | 'failed') {
  return {
    contract_id: status.contractId,
    task_status: status.taskStatus,
    stage: status.stage,
    signing: status.signing
      ? {
          id: status.signing.id,
          signed_on: status.signing.signedOn,
          scan_byte_size: status.signing.scanByteSize,
          scan_sha256: status.signing.scanSha256,
          declaration_version: status.signing.declarationVersion,
          uploaded_at: status.signing.uploadedAt.toISOString(),
        }
      : null,
    seats: status.seats.map((seat) => ({
      signer_id: seat.signerId,
      role: seat.role,
      role_title: seat.roleTitle,
      name: seat.name,
      status: seat.status,
      confirmation_id: seat.confirmationId,
      expires_at: iso(seat.expiresAt),
      outcome_at: iso(seat.outcomeAt),
      notice_version: seat.noticeVersion,
      statement_version: seat.statementVersion,
    })),
    upload:
      status.stage === 'awaiting_scan'
        ? {
            max_bytes: PAPER_UPLOAD_FORM.maxBytes,
            declaration_version: PAPER_UPLOAD_FORM.declarationVersion,
            declaration_texts: PAPER_UPLOAD_FORM.declarationTexts,
          }
        : null,
    event_resend: eventResend,
  };
}
