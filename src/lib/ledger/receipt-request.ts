// 登錄入帳確認的請求檢查（MIL-125）。純函式，沒有 I/O。route 在開交易前先檢查，格式錯誤時不佔連線。
// JSON 與 multipart 兩種請求長一樣的欄位，multipart 的值都是字串，所以數字與布林都要接受字串。

import { isUlid } from '../pg/ulid';
import { isValidEffectiveDate } from './header';
import { RECEIPT_PURPOSES, type ReceiptPurpose } from './receipt-types';

export interface ReceiptRequest {
  /** 表單產生的冪等鍵，連點兩次只入帳一次。 */
  idempotencyKey: string;
  purpose: ReceiptPurpose;
  amount: number;
  valueDate: string;
  paymentAccountId: string;
  acknowledgeHolderWarning: boolean;
}

export type ParseReceiptRequestResult = { ok: true; value: ReceiptRequest } | { ok: false; error: string };

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

function readAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  if (typeof value === 'string' && /^[0-9]{1,16}$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export function parseReceiptRequest(raw: unknown): ParseReceiptRequestResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: '請求內容不合法' };
  const body = raw as Record<string, unknown>;

  if (typeof body.idempotencyKey !== 'string' || !KEY_PATTERN.test(body.idempotencyKey)) {
    return { ok: false, error: '表單的識別碼不合法，請重新整理頁面' };
  }
  if (typeof body.purpose !== 'string' || !(RECEIPT_PURPOSES as readonly string[]).includes(body.purpose)) {
    return { ok: false, error: '請選擇入帳用途：租金或押金' };
  }
  const amount = readAmount(body.amount);
  if (amount === null || amount <= 0) return { ok: false, error: '入帳金額必須是大於 0 的整數元' };
  if (typeof body.valueDate !== 'string' || !isValidEffectiveDate(body.valueDate)) {
    return { ok: false, error: '入帳日必須是存在的日期（YYYY-MM-DD）' };
  }
  if (typeof body.paymentAccountId !== 'string' || !isUlid(body.paymentAccountId)) {
    return { ok: false, error: '請選擇收款帳戶' };
  }
  const ack = body.acknowledgeHolderWarning;
  if (ack !== undefined && ack !== true && ack !== false && ack !== 'true' && ack !== 'false' && ack !== '') {
    return { ok: false, error: '押金帳戶規則的確認欄位不合法' };
  }
  return {
    ok: true,
    value: {
      idempotencyKey: body.idempotencyKey,
      purpose: body.purpose as ReceiptPurpose,
      amount,
      valueDate: body.valueDate,
      paymentAccountId: body.paymentAccountId,
      acknowledgeHolderWarning: ack === true || ack === 'true',
    },
  };
}
