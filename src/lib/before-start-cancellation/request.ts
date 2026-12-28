import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, safeEvidenceName, sniffEvidenceType, type EvidenceContentType } from '../file-store';
import { isValidEffectiveDate } from '../ledger/header';
import { isUlid } from '../pg/ulid';

// 起租前解除的請求檢查（#1561）。只檢查格式；日期先後與簽名的人由 record.ts 依案件判斷。

export const CANCELLATION_REASON_MAX = 200;

export type Parsed<T> = { ok: true; value: T } | { ok: false; status: 400 | 413; message: string };
const fail = (message: string, status: 400 | 413 = 400) => ({ ok: false, status, message }) as const;

export function parseReason(raw: unknown): Parsed<string> {
  const reason = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).reason : null;
  if (typeof reason !== 'string' || reason.trim() === '') return fail('請填解除的原因');
  const trimmed = reason.trim();
  return [...trimmed].length > CANCELLATION_REASON_MAX ? fail(`解除的原因不能超過 ${CANCELLATION_REASON_MAX} 個字`) : { ok: true, value: trimmed };
}

export interface PaperUpload {
  signedOn: string;
  signerPartyIds: string[];
  file: { bytes: Uint8Array; contentType: EvidenceContentType; name: string };
}

/** 欄位：evidence（掃描檔）、signedOn、signerPartyIds（每位簽名的人一個）、confirmed（true）。 */
export async function parsePaperForm(form: FormData): Promise<Parsed<PaperUpload>> {
  if (form.get('confirmed') !== 'true') return fail('請先確認：同意之後案件立刻結案，應收租金全部取消，不能復原');
  const signedOn = form.get('signedOn');
  if (typeof signedOn !== 'string' || !isValidEffectiveDate(signedOn)) return fail('請填最後一位簽名的日期（YYYY-MM-DD）');
  const signers = form.getAll('signerPartyIds');
  if (!signers.every((id): id is string => typeof id === 'string' && isUlid(id))) return fail('簽名的人不合法');
  const file = form.get('evidence');
  if (!(file instanceof File) || file.size === 0) return fail('請附上雙方簽名的掃描檔');
  if (file.size > EVIDENCE_MAX_BYTES) return fail('掃描檔不得超過 5 MB', 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const contentType = sniffEvidenceType(bytes);
  if (!contentType) return fail('掃描檔只收 PDF、JPEG 與 PNG');
  return { ok: true, value: { signedOn, signerPartyIds: [...new Set(signers)], file: { bytes, contentType, name: safeEvidenceName(file.name, `解除同意書.${EVIDENCE_TYPES[contentType]}`) } } };
}
