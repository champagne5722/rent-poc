import { describe, expect, it } from 'vitest';
import { parseTerminateReason, TERMINATE_MESSAGES, TERMINATE_REASON_MAX_LENGTH, TERMINATE_REASON_PRIVACY_HINT } from './mandate-terminate-rules';

describe('parseTerminateReason', () => {
  it('去掉前後空白，保留中間內容', () => {
    expect(parseTerminateReason({ reason: '  雙方合意終止 ' })).toEqual({ ok: true, reason: '雙方合意終止' });
  });

  it.each([undefined, null, [], 'text', 5, {}, { reason: '' }, { reason: '  ' }, { reason: 7 }, { reason: null }])('缺少或空白的原因被拒：%j', (body) => {
    expect(parseTerminateReason(body)).toEqual({ ok: false, message: TERMINATE_MESSAGES.required });
  });

  it('字數以字元計：200 可以，201 不行，罕見字不重複計算', () => {
    expect(parseTerminateReason({ reason: '字'.repeat(TERMINATE_REASON_MAX_LENGTH) }).ok).toBe(true);
    expect(parseTerminateReason({ reason: '字'.repeat(TERMINATE_REASON_MAX_LENGTH + 1) })).toEqual({ ok: false, message: TERMINATE_MESSAGES.tooLong });
    expect(parseTerminateReason({ reason: '𠀀'.repeat(TERMINATE_REASON_MAX_LENGTH) }).ok).toBe(true);
  });

  it('多的鍵丟掉，只回原因', () => {
    expect(parseTerminateReason({ reason: '原因', state: 'active', caseId: 'x' })).toEqual({ ok: true, reason: '原因' });
  });

  it('畫面的提示文字說明原因刪不掉，要求不填個人資料', () => {
    expect(TERMINATE_REASON_PRIVACY_HINT).toContain('無法刪除');
    expect(TERMINATE_REASON_PRIVACY_HINT).toContain('個人資料');
  });
});
