// 新版案件詳情「帳務」頁籤的純邏輯（#1042，規格 #1028 R7）。沒有 I/O，只管畫面層，不改權限與狀態轉移。
// 能不能登錄收租由伺服器回的 canRecordPayment 決定（出租人，或委託範圍含收租的代管業者）；真正的檢查在 POST /api/cases/[id]/receipts。
// 何時取消應收期別（POST /api/cases/[id]/ledger/cancel-periods）屬於結算與終止的畫面（#1038、#1043），這裡不做。

export type ReceiptPurposeValue = 'rent' | 'security_deposit';

const PANE_STATES: readonly string[] = ['active', 'move_out', 'settling', 'closed'];

/** 帳務區出現的條件：租賃類案件，生效中以後（與頁籤骨架一致）。委託管理與委託租賃沒有帳務。 */
export function ledgerPaneVisible(caseKind: string, state: string): boolean {
  if (caseKind === 'management' || caseKind === 'letting_mandate') return false;
  return PANE_STATES.includes(state);
}

export interface ReceiptForm {
  purpose: ReceiptPurposeValue;
  amount: string;
  valueDate: string;
  paymentAccountId: string;
}

export type ReceiptField = keyof ReceiptForm;
export const RECEIPT_FIELD_ORDER: readonly ReceiptField[] = ['purpose', 'amount', 'valueDate', 'paymentAccountId'];

export function emptyReceiptForm(today: string, defaultAccountId: string | null): ReceiptForm {
  return { purpose: 'rent', amount: '', valueDate: today, paymentAccountId: defaultAccountId ?? '' };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 送出前的檢查。伺服器仍是最後一道檢查。 */
export function validateReceipt(form: ReceiptForm, today: string): Partial<Record<ReceiptField, string>> {
  const errors: Partial<Record<ReceiptField, string>> = {};
  if (!/^[0-9]{1,16}$/.test(form.amount.trim()) || !Number.isSafeInteger(Number(form.amount)) || Number(form.amount) <= 0) errors.amount = '金額必須是大於 0 的整數元';
  if (!DATE.test(form.valueDate)) errors.valueDate = '請選擇入帳日';
  else if (form.valueDate > today) errors.valueDate = '入帳日必須是今天或更早的日期';
  if (form.paymentAccountId === '') errors.paymentAccountId = '請選擇收款帳戶';
  return errors;
}

export function firstReceiptError(errors: Partial<Record<ReceiptField, string>>): ReceiptField | null {
  return RECEIPT_FIELD_ORDER.find((f) => errors[f]) ?? null;
}

/** POST /api/cases/[id]/receipts 的請求本文。冪等鍵讓連點兩次只入帳一次。 */
export function toReceiptFormData(form: ReceiptForm, idempotencyKey: string, evidence: File | null, acknowledgeHolderWarning: boolean): FormData {
  const data = new FormData();
  data.set('idempotencyKey', idempotencyKey);
  data.set('purpose', form.purpose);
  data.set('amount', form.amount.trim());
  data.set('valueDate', form.valueDate);
  data.set('paymentAccountId', form.paymentAccountId);
  if (acknowledgeHolderWarning) data.set('acknowledgeHolderWarning', 'true');
  if (evidence) data.set('evidence', evidence);
  return data;
}

export const money = (n: number): string => `$${n.toLocaleString('zh-TW')}`;

export function receiptSuccessText(result: { allocations: readonly { periodKey: string; amount: number }[]; prepaid: number }): string {
  const parts = result.allocations.map((a) => `${a.periodKey} ${money(a.amount)}`);
  if (result.prepaid > 0) parts.push(`預收租金 ${money(result.prepaid)}`);
  return parts.length > 0 ? `已登錄收租：${parts.join('、')}` : '已登錄收租';
}
