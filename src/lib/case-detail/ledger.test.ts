import { describe, expect, it } from 'vitest';
import {
  emptyReceiptForm,
  firstReceiptError,
  ledgerPaneVisible,
  receiptSuccessText,
  toReceiptFormData,
  validateReceipt,
  type ReceiptForm,
} from './ledger';

// 新版案件詳情「帳務」頁籤的純邏輯（#1042，規格 #1028 R7）：什麼時候顯示、登錄表單怎麼檢查、成功後寫什麼。

describe('帳務頁籤何時出現', () => {
  it('租賃類案件，生效中以後才有', () => {
    for (const s of ['active', 'move_out', 'settling', 'closed']) expect(ledgerPaneVisible('lease', s)).toBe(true);
    for (const s of ['draft', 'signing', 'abandoned']) expect(ledgerPaneVisible('lease', s)).toBe(false);
  });
  it('委託管理與委託租賃沒有帳務', () => {
    expect(ledgerPaneVisible('management', 'active')).toBe(false);
    expect(ledgerPaneVisible('letting_mandate', 'active')).toBe(false);
  });
});

const form = (over: Partial<ReceiptForm> = {}): ReceiptForm => ({ purpose: 'rent', amount: '12000', valueDate: '2026-12-10', paymentAccountId: 'ACC1', ...over });

describe('登錄收租的表單檢查', () => {
  const today = '2026-12-21';
  it('欄位齊全時沒有錯誤', () => {
    expect(validateReceipt(form(), today)).toEqual({});
  });
  it('金額必須是大於 0 的整數', () => {
    for (const amount of ['', '0', '-5', '12.5', 'abc']) expect(validateReceipt(form({ amount }), today).amount).toBeTruthy();
  });
  it('入帳日必填，而且不得晚於今天', () => {
    expect(validateReceipt(form({ valueDate: '' }), today).valueDate).toBeTruthy();
    expect(validateReceipt(form({ valueDate: '2026-12-22' }), today).valueDate).toBeTruthy();
    expect(validateReceipt(form({ valueDate: '2026-12-21' }), today)).toEqual({});
  });
  it('收款帳戶必選', () => {
    expect(validateReceipt(form({ paymentAccountId: '' }), today).paymentAccountId).toBeTruthy();
  });
  it('第一個錯誤依欄位順序', () => {
    expect(firstReceiptError(validateReceipt(form({ amount: '', paymentAccountId: '' }), today))).toBe('amount');
    expect(firstReceiptError({})).toBeNull();
  });
});

describe('送出的內容', () => {
  it('預設用途是租金、入帳日是今天，帶入預設收款帳戶', () => {
    expect(emptyReceiptForm('2026-12-21', 'ACC9')).toEqual({ purpose: 'rent', amount: '', valueDate: '2026-12-21', paymentAccountId: 'ACC9' });
    expect(emptyReceiptForm('2026-12-21', null).paymentAccountId).toBe('');
  });
  it('FormData 帶冪等鍵；確認持有人規則與證明檔只在有時才帶', () => {
    const plain = toReceiptFormData(form(), 'form-abc12345', null, false);
    expect(plain.get('idempotencyKey')).toBe('form-abc12345');
    expect(plain.get('amount')).toBe('12000');
    expect(plain.get('purpose')).toBe('rent');
    expect(plain.get('acknowledgeHolderWarning')).toBeNull();
    expect(plain.get('evidence')).toBeNull();
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });
    const full = toReceiptFormData(form(), 'k', file, true);
    expect(full.get('acknowledgeHolderWarning')).toBe('true');
    expect((full.get('evidence') as File).name).toBe('a.pdf');
  });
});

describe('登錄成功的訊息', () => {
  it('列出配到的期別與預收租金', () => {
    expect(receiptSuccessText({ allocations: [{ periodKey: '2026-12', amount: 12000 }], prepaid: 3000 })).toBe('已登錄收租：2026-12 $12,000、預收租金 $3,000');
  });
  it('沒有配置時只寫已登錄', () => {
    expect(receiptSuccessText({ allocations: [], prepaid: 0 })).toBe('已登錄收租');
  });
});
