// 合約草稿存簽名框時的檢查（#1521 第 5 項，ADR-0121 決議 4）：PUT /api/contracts/[id] 呼叫，不靠編輯器擋。
// 頁內與重疊沿用編輯器用的同一組函式（signature-layout 的 clampRect、crossSignerOverlaps、overlapMessage、EPS），
// 席位沿用 signature-routing 的 seatOfField，這裡只把它們組成存檔前的判斷，不另寫一份規則。
//
// 存著的舊框（#1521 修正輪）：編輯器每次存檔都送出整份陣列，連沒動過的舊框一起送。頁數跟著內容變，
// 分流事實改了席位也會變，所以舊框可能落在已不存在的頁或席位上。編輯器列出這種框，使用者按下才刪（staleSignatureFields，#1536）。
// 因此存檔只完整檢查這次新增或改過的框；和資料庫裡存著的完全相同的框不因頁碼或席位已失效而擋下存檔，
// 改由送簽前檢查列出並擋下送簽（storedSignatureFieldProblems，send-check.ts 呼叫）。

import { signerRoleTitle, type ContractType } from './labels';
import type { SigningMethodChoice } from './labels/paper-signing-labels';
import { clampRect, crossSignerOverlaps, EPS, overlapMessage } from './signature-layout';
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
  /** 訊息裡簽署人的稱謂依合約類型。 */
  contractType: ContractType;
  /** 資料庫裡存著的框。沒帶時當作沒有舊框，送來的框全部完整檢查。 */
  stored?: readonly SignatureField[];
}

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

/** 框在頁面範圍內：有寬高，而且夾回頁內之後位置與大小不變。編輯器存的值都經過 clampRect，再夾一次不會變。 */
function insidePage(field: SignatureField): boolean {
  if (field.w <= 0 || field.h <= 0) return false;
  const clamped = clampRect(field);
  return (['x', 'y', 'w', 'h'] as const).every((key) => Math.abs(clamped[key] - field[key]) < EPS);
}

const sameField = (a: SignatureField, b: SignatureField): boolean =>
  a.id === b.id && a.signer === b.signer && a.slot === b.slot && a.page === b.page && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** 這次新增或改過的框：存著的框裡沒有同一個編號、簽署人、席位、頁碼、位置與大小都相同的。 */
export function changedSignatureFields(sent: readonly SignatureField[], stored: readonly SignatureField[]): SignatureField[] {
  const byId = new Map(stored.map((f) => [f.id, f]));
  return sent.filter((f) => {
    const before = byId.get(f.id);
    return !before || !sameField(f, before);
  });
}

/** 只留簽名框已知的欄位（#1536）。存檔前用，請求多帶的鍵不寫進資料庫。呼叫前必須先過 signatureFieldsError 的形狀檢查。 */
export function knownSignatureFieldKeys(fields: readonly SignatureField[]): SignatureField[] {
  return fields.map(({ id, signer, slot, page, x, y, w, h }) => ({ id, signer, ...(slot === undefined ? {} : { slot }), page, x, y, w, h }));
}

type Problem = { code: 'signature_field_off_page' | 'signature_field_unknown_seat'; message: string };

const signerOf = (field: SignatureField, contractType: ContractType) => signerRoleTitle(field.signer, contractType);
const pageMissing = (field: SignatureField, pageCount: number | null) => pageCount !== null && field.page >= pageCount;
const seatMissing = (field: SignatureField, seats: readonly SeatView[]) => {
  const seat = seatOfField(field, seats);
  return !seat || seat.role !== field.signer;
};
const pageMissingText = (field: SignatureField, pageCount: number, contractType: ContractType) =>
  `${signerOf(field, contractType)}的簽名框在第 ${field.page + 1} 頁，合約只有 ${pageCount} 頁`;
const seatMissingText = (field: SignatureField, contractType: ContractType) =>
  `第 ${field.page + 1} 頁${signerOf(field, contractType)}的簽名框不是這份合約的簽署席位`;

/** 存檔前的檢查。合格回 null；不合格回第一個問題。 */
export function signatureFieldsError(fields: readonly unknown[], context: SignatureFieldsContext): SignatureFieldsError | null {
  if (!fields.every(isSignatureField)) return { code: 'signature_fields_invalid', message: '簽署區域格式有誤' };
  const list = fields as readonly SignatureField[];
  if (new Set(list.map((f) => f.id)).size !== list.length) return { code: 'signature_fields_invalid', message: '簽署區域的編號重複' };

  const { pageCount, seats, contractType } = context;
  const changed = changedSignatureFields(list, context.stored ?? []);
  if (changed.length > 0 && seats === null) {
    return { code: 'signature_routing_invalid', message: '分流條件還沒定好，這份合約還沒有簽署席位，不能放簽名框。請先調整分流條件' };
  }
  for (const field of changed) {
    if (seatMissing(field, seats!)) return { code: 'signature_field_unknown_seat', message: `${seatMissingText(field, contractType)}，請重新放置` };
  }
  for (const field of changed) {
    if (pageMissing(field, pageCount)) return { code: 'signature_field_off_page', message: `${pageMissingText(field, pageCount!, contractType)}，請放回頁內` };
    if (!insidePage(field)) return { code: 'signature_field_off_page', message: `第 ${field.page + 1} 頁${signerOf(field, contractType)}的簽名框超出頁面，請放回頁內` };
  }
  const changedIds = new Set(changed.map((f) => f.id));
  const overlaps = crossSignerOverlaps([...list]).filter((o) => o.ids.some((id) => changedIds.has(id)));
  const overlap = overlapMessage(list, overlaps);
  if (overlap) return { code: 'signature_field_overlap', message: overlap };
  return null;
}

/** 現在能不能放、改簽名框：草稿而且選了線上簽署。紙本不用簽名框；還沒選簽署方式（null）只看預覽。 */
export const canPlaceSignatureFields = (readOnly: boolean, method: SigningMethodChoice | null): boolean => !readOnly && method === 'online';

/** 不會被接受的框與原因。 */
export interface StaleSignatureField {
  field: SignatureField;
  code: Problem['code'];
  /** 第幾頁、哪一位簽署人、哪裡不對。 */
  reason: string;
}

/**
 * 落在不存在的頁上、或簽署人不是這份合約席位的框，每個框一項。送簽前檢查與編輯器的清單（#1536）同一份判斷。
 * 頁數不知道時（pageCount 是 null）不判斷頁碼。分流條件不成立時（seats 是 null）由分流的檢查擋，這裡不列席位。
 */
export function staleSignatureFields(fields: readonly SignatureField[], context: Omit<SignatureFieldsContext, 'stored'>): StaleSignatureField[] {
  const { pageCount, seats, contractType } = context;
  return fields.flatMap((field): StaleSignatureField[] => {
    if (pageMissing(field, pageCount)) return [{ field, code: 'signature_field_off_page', reason: pageMissingText(field, pageCount!, contractType) }];
    if (seats !== null && seatMissing(field, seats)) return [{ field, code: 'signature_field_unknown_seat', reason: seatMissingText(field, contractType) }];
    return [];
  });
}

/** 存著的框裡不會被接受的框（送簽前檢查用）。這種框存檔時不擋（見檔頭），所以送簽前要列出並擋下。 */
export function storedSignatureFieldProblems(fields: readonly SignatureField[], context: Omit<SignatureFieldsContext, 'stored'>): Problem[] {
  return staleSignatureFields(fields, context).map(({ code, reason }) => ({ code, message: `${reason}，請刪除或重新放置這個簽名框` }));
}
