// 紙本簽署業者端畫面的純函式（MIL-250 畫面段甲）。沒有 I/O，測試直接呼叫。
// 確認連結的明碼只在上傳與重發的回應出現。畫面把它放在記憶體，離開頁面就沒有第二次。

import { PAPER_UPLOAD_FIELD_ERRORS, confirmationUrl, maxMegabytes, type PaperSeatStatus } from '@/lib/labels/paper-signing-labels';
import type { PaperIssuedLinkData, PaperSeatData, PaperStatusData } from './paper-signing-api';

export type PaperSeatAction = 'reissue' | 'revoke';

/**
 * 每個席位狀態能做的動作。
 * - 待確認：重發（舊連結立刻失效）或作廢。
 * - 沒有連結、已過期：只能重發。沒有未作廢的連結可作廢。
 * - 已確認、已否認：結果寫入後不能改，不能重發也不能作廢。
 */
export function seatActions(status: PaperSeatStatus): PaperSeatAction[] {
  switch (status) {
    case 'pending':
      return ['reissue', 'revoke'];
    case 'no_link':
    case 'expired':
      return ['reissue'];
    case 'confirmed':
    case 'declined':
      return [];
  }
}

/** 已確認的對方人數。已否認不算。 */
export function confirmedCount(seats: readonly Pick<PaperSeatData, 'status'>[]): number {
  return seats.filter((seat) => seat.status === 'confirmed').length;
}

/** 畫面上顯示的新連結。url 是目前的網域加站內路徑。 */
export interface IssuedLinkView {
  signerId: string;
  confirmationId: string;
  roleTitle: string;
  name: string;
  url: string;
  expiresAt: string;
}

export function toIssuedLink(origin: string, link: PaperIssuedLinkData): IssuedLinkView {
  return {
    signerId: link.signer_id,
    confirmationId: link.confirmation_id,
    roleTitle: link.role_title,
    name: link.name,
    url: confirmationUrl(origin, link.path),
    expiresAt: link.expires_at,
  };
}

/** 加入新發出的連結。同一位對方只留最新的一個，舊連結已經在伺服端作廢。 */
export function mergeIssuedLinks(current: readonly IssuedLinkView[], incoming: readonly IssuedLinkView[]): IssuedLinkView[] {
  const signers = new Set(incoming.map((link) => link.signerId));
  return [...current.filter((link) => !signers.has(link.signerId)), ...incoming];
}

/**
 * 狀態更新後，只留下仍然有效的連結：席位待確認，而且伺服端記的確認紀錄就是這個連結。
 * 作廢、已確認、已否認、已過期、被新連結取代的連結都會被拿掉。
 * 還沒進入待對方確認的階段（例如上傳前讀到的舊狀態）不判斷，原樣保留。
 */
export function pruneIssuedLinks(current: readonly IssuedLinkView[], status: Pick<PaperStatusData, 'stage' | 'seats'>): IssuedLinkView[] {
  if (status.stage !== 'awaiting_confirmation') return status.stage === 'awaiting_scan' ? [...current] : [];
  return current.filter((link) =>
    status.seats.some((seat) => seat.signer_id === link.signerId && seat.status === 'pending' && seat.confirmation_id === link.confirmationId),
  );
}

/** 對方的顯示名：稱謂加姓名。 */
export function seatLabel(seat: Pick<PaperSeatData, 'role_title' | 'name'>): string {
  return `${seat.role_title} ${seat.name}`;
}

/** 掃描檔的檢查。回錯誤文字的鍵，沒問題回 null。 */
export function scanFileIssue(file: { size: number; type: string; name: string } | null, maxBytes: number): 'fileRequired' | 'fileTooLarge' | 'notPdf' | null {
  if (!file || file.size === 0) return 'fileRequired';
  if (file.size > maxBytes) return 'fileTooLarge';
  // 副檔名與類型只是提早提醒，伺服端會檢查檔頭
  const looksPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  return looksPdf ? null : 'notPdf';
}

/** 掃描檔大小的顯示：未滿 1 MB 用 KB，其餘用 MB。 */
export function formatScanSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 階段是否還在進行。結案（完成、已否認、已撤回）之後只能查看，不能上傳、重發或作廢。 */
export function isPaperStageOpen(stage: PaperStatusData['stage']): boolean {
  return stage === 'awaiting_scan' || stage === 'awaiting_confirmation';
}

export interface UploadFormErrors {
  file?: string;
  signedOn?: string;
  declarations?: string;
}

/**
 * 上傳表單送出前的檢查：檔案（PDF、上限）、簽署日（必填、不得晚於今天）、三項聲明全部勾選。
 * 回每個欄位的錯誤文字，全部沒問題回空物件。伺服端會再檢查一次（檔頭、版本）。
 */
export function validateUploadForm(
  input: { file: { size: number; type: string; name: string } | null; signedOn: string; declarationsChecked: readonly boolean[]; today: string },
  maxBytes: number,
): UploadFormErrors {
  const errors: UploadFormErrors = {};
  const issue = scanFileIssue(input.file, maxBytes);
  if (issue) errors.file = issue === 'fileTooLarge' ? PAPER_UPLOAD_FIELD_ERRORS.fileTooLarge(maxMegabytes(maxBytes)) : PAPER_UPLOAD_FIELD_ERRORS[issue];
  if (!input.signedOn) errors.signedOn = PAPER_UPLOAD_FIELD_ERRORS.signedOnRequired;
  else if (input.signedOn > input.today) errors.signedOn = PAPER_UPLOAD_FIELD_ERRORS.signedOnFuture;
  if (input.declarationsChecked.length === 0 || !input.declarationsChecked.every(Boolean)) errors.declarations = PAPER_UPLOAD_FIELD_ERRORS.declarationsRequired;
  return errors;
}
