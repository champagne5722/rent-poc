import { describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import { parseReceiptRequest } from './receipt-request';

// MIL-125：登錄請求的欄位檢查。期望值是手寫字面值。

const ACCOUNT = newUlid();
const valid = (over: Record<string, unknown> = {}) => ({
  idempotencyKey: 'form-key-12345',
  purpose: 'rent',
  amount: 30000,
  valueDate: '2026-11-08',
  paymentAccountId: ACCOUNT,
  ...over,
});

describe('parseReceiptRequest', () => {
  it('JSON 請求：通過，確認欄位預設為 false', () => {
    expect(parseReceiptRequest(valid())).toEqual({
      ok: true,
      value: { idempotencyKey: 'form-key-12345', purpose: 'rent', amount: 30000, valueDate: '2026-11-08', paymentAccountId: ACCOUNT, acknowledgeHolderWarning: false },
    });
  });

  it('multipart 請求：金額與確認欄位是字串也通過', () => {
    expect(parseReceiptRequest(valid({ amount: ' 60000 ', purpose: 'security_deposit', acknowledgeHolderWarning: 'true' }))).toMatchObject({
      ok: true,
      value: { amount: 60000, purpose: 'security_deposit', acknowledgeHolderWarning: true },
    });
    expect(parseReceiptRequest(valid({ acknowledgeHolderWarning: '' }))).toMatchObject({ ok: true, value: { acknowledgeHolderWarning: false } });
  });

  it.each([
    ['不是物件', null],
    ['陣列', []],
    ['冪等鍵太短', valid({ idempotencyKey: 'abc' })],
    ['冪等鍵含空白', valid({ idempotencyKey: 'form key 12345' })],
    ['冪等鍵缺', valid({ idempotencyKey: undefined })],
    ['用途不合法', valid({ purpose: 'deposit' })],
    ['金額 0', valid({ amount: 0 })],
    ['金額有小數', valid({ amount: 100.5 })],
    ['金額字串有小數', valid({ amount: '100.5' })],
    ['金額為負', valid({ amount: '-5' })],
    ['金額超過安全整數', valid({ amount: '99999999999999999' })],
    ['入帳日不存在', valid({ valueDate: '2026-02-30' })],
    ['入帳日格式錯誤', valid({ valueDate: '2026/11/08' })],
    ['收款帳戶不是 ULID', valid({ paymentAccountId: 'x' })],
    ['確認欄位是別的字串', valid({ acknowledgeHolderWarning: 'yes' })],
  ])('拒絕：%s', (_label, raw) => {
    expect(parseReceiptRequest(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});
