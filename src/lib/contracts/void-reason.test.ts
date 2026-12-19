import { describe, expect, it } from 'vitest';
import { parseVoidReason, VOID_REASON_MAX_LENGTH } from './void-reason';

describe('parseVoidReason', () => {
  it('去除前後空白後回傳原因', () => {
    expect(parseVoidReason('  金額打錯  ')).toEqual({ ok: true, reason: '金額打錯' });
  });
  it('沒有值、不是字串、全空白都不合格', () => {
    for (const v of [undefined, null, 3, '', '   \n\t']) expect(parseVoidReason(v)).toEqual({ ok: false, message: '請填寫撤回原因' });
  });
  it('200 字合格，201 字不合格；空白不計入', () => {
    expect(parseVoidReason('字'.repeat(VOID_REASON_MAX_LENGTH)).ok).toBe(true);
    expect(parseVoidReason(` ${'字'.repeat(VOID_REASON_MAX_LENGTH)} `).ok).toBe(true);
    expect(parseVoidReason('字'.repeat(VOID_REASON_MAX_LENGTH + 1))).toEqual({ ok: false, message: '撤回原因不得超過 200 字' });
  });
});
