// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MANDATOR_CONTACT_REQUIRED_CODE, mandatorContactFilled, splitSendMissing } from './management-send-missing';

// 送簽前缺漏欄位的分組（MIL-212 畫面段甲）。畫面用的原因碼必須與送簽 route 回的碼相同。

describe('原因碼', () => {
  it('與送簽回的碼相同（擋下條件在 lib/contracts/send-check.ts，送簽與送簽前檢查共用，#1116）', () => {
    const send = readFileSync(join(process.cwd(), 'src/lib/contracts/send-check.ts'), 'utf8');
    expect(send).toContain(`'${MANDATOR_CONTACT_REQUIRED_CODE}'`);
  });
});

describe('splitSendMissing', () => {
  it('委託人填的三項分開，其餘留給業者', () => {
    const missing = ['委託人戶籍地址', '受託人營業地址', '委託人聯絡電話', '報酬給付日'];
    expect(splitSendMissing(missing)).toEqual({ practice: ['受託人營業地址', '報酬給付日'], mandator: ['委託人戶籍地址', '委託人聯絡電話'] });
  });

  it('沒有缺漏：兩邊都是空的', () => {
    expect(splitSendMissing([])).toEqual({ practice: [], mandator: [] });
  });
});

describe('mandatorContactFilled', () => {
  it('三個值都有內容才算已填', () => {
    expect(mandatorContactFilled({ mandatorContact: { registeredAddress: '地址一', mailingAddress: '地址二', phone: '0912' } })).toBe(true);
  });

  it('空白、少一項、沒有物件都算尚未填寫', () => {
    expect(mandatorContactFilled({ mandatorContact: { registeredAddress: '地址一', mailingAddress: ' ', phone: '0912' } })).toBe(false);
    expect(mandatorContactFilled({ mandatorContact: { registeredAddress: '地址一', mailingAddress: '地址二' } })).toBe(false);
    expect(mandatorContactFilled({})).toBe(false);
  });
});
