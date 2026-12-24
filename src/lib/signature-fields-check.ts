// 合約草稿存簽名框時的檢查（#1521 第 5 項，ADR-0121 決議 4）：PUT /api/contracts/[id] 呼叫，不靠編輯器擋。
// 頁內與重疊沿用編輯器用的同一組函式（signature-layout 的 clampRect、crossSignerOverlaps、overlapWarning），
// 席位沿用 signature-routing 的 seatOfField，這裡只把它們組成存檔前的判斷，不另寫一份規則。

import { clampRect, crossSignerOverlaps, overlapWarning } from './signature-layout';
import { seatOfField, type SeatView } from './signature-routing';
import { SIGNER_ROLES, type SignatureField } from './types';

export type SignatureFieldsErrorCode =
  | 'signature_fields_invalid'
  | 'signature_field_off_page'
  | 'signature_field_overlap'
  | 'signature_field_unknown_seat'
  | 'signature_routing_invalid';

export interface SignatureFieldsError {
  code: SignatureFieldsErrorCode;
  message: string;
}

export interface SignatureFieldsContext {
  /** 合約 PDF 的頁數。這種合約沒有預覽（算不出頁數）時是 null，不查頁碼。 */
  pageCount: number | null;
  /** 這份合約的簽署席位。分流條件不成立時是 null，不能放任何框。 */
  seats: readonly SeatView[] | null;
}

/** 比例座標的容許誤差：編輯器存的值都經過 clampRect，只會差在浮點數的尾數。 */
const EPS = 1e-6;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function isSignatureField(value: unknown): value is SignatureField {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || value.id === '' || value.id.length > 100) return false;
  if (!(SIGNER_ROLES as readonly unknown[]).includes(value.signer)) return false;
  if (value.slot !== undefined && (typeof value.slot !== 'string' || value.slot === '')) return false;
  if (!Number.isInteger(value.page) || (value.page as number) < 0) return false;
  return isNumber(value.x) && isNumber(value.y) && isNumber(value.w) && isNumber(value.h);
}

/** 框在頁面範圍內：有寬高，而且夾回頁內之後位置與大小不變。 */
function insidePage(field: SignatureField): boolean {
  if (field.w <= 0 || field.h <= 0) return false;
  const clamped = clampRect(field);
  return (['x', 'y', 'w', 'h'] as const).every((key) => Math.abs(clamped[key] - field[key]) < EPS);
}

/** 存檔前的檢查。合格回 null；不合格回第一個問題。 */
export function signatureFieldsError(fields: readonly unknown[], context: SignatureFieldsContext): SignatureFieldsError | null {
  if (!fields.every(isSignatureField)) return { code: 'signature_fields_invalid', message: '簽署區域格式有誤' };
  const list = fields as readonly SignatureField[];
  if (new Set(list.map((f) => f.id)).size !== list.length) return { code: 'signature_fields_invalid', message: '簽署區域的編號重複' };

  if (list.length > 0 && context.seats === null) {
    return { code: 'signature_routing_invalid', message: '分流條件還沒定好，這份合約還沒有簽署席位，不能放簽名框。請先調整分流條件' };
  }
  for (const field of list) {
    const seat = context.seats ? seatOfField(field, context.seats) : undefined;
    if (!seat || seat.role !== field.signer) {
      return { code: 'signature_field_unknown_seat', message: '簽名框的簽署人不是這份合約的簽署席位，請重新放置' };
    }
  }
  for (const field of list) {
    if ((context.pageCount !== null && field.page >= context.pageCount) || !insidePage(field)) {
      return { code: 'signature_field_off_page', message: `第 ${field.page + 1} 頁的簽名框超出頁面，請放回頁內` };
    }
  }
  if (crossSignerOverlaps([...list]).length > 0) {
    return { code: 'signature_field_overlap', message: overlapWarning([...list])! };
  }
  return null;
}
