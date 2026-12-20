import { describe, expect, it } from 'vitest';
import { subleaseNoticeTodoReason } from './todo';
import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from './reads';

// 「轉租通知待處理」的判斷（#1086）。純函式。期限是簽完日加 30 日（reads.ts 已算好 dueOn）。

const notice = (over: Partial<SubleaseOwnerNoticeRecord> = {}): SubleaseOwnerNoticeRecord => ({
  id: 'N1',
  origin: 'contract_completed',
  queuedAt: '2026-12-01T00:00:00.000Z',
  sentAt: null,
  delivery: 'sending',
  failureReason: null,
  recipientEmail: 'owner@example.com',
  subject: 's',
  bodyText: 'b',
  ...over,
});

const status = (over: Partial<SubleaseOwnerNoticeStatus> = {}): SubleaseOwnerNoticeStatus => ({
  applicable: true,
  completedOn: '2026-12-01',
  dueOn: '2026-12-31',
  state: 'pending',
  channel: 'electronic',
  notified: false,
  hasOwner: true,
  ownerCanReceiveEmail: true,
  resendRecipient: 'owner@example.com',
  externalRecord: null,
  notices: [notice()],
  ...over,
});

describe('轉租通知待處理', () => {
  it('期限還遠、信在寄送中：沒有待辦', () => {
    expect(subleaseNoticeTodoReason(status(), '2026-12-10')).toBeNull();
  });

  it('最近一封寄送失敗：待辦，即使期限還遠', () => {
    const s = status({ notices: [notice({ delivery: 'failed', failureReason: '寄信服務暫時失敗' })] });
    expect(subleaseNoticeTodoReason(s, '2026-12-10')).toBe('delivery_failed');
  });

  it('最近一封寄送中、較舊的一封失敗：不算失敗（以最近一封為準）', () => {
    const s = status({ notices: [notice({ id: 'N2' }), notice({ id: 'N1', delivery: 'failed', failureReason: '寄信服務暫時失敗' })] });
    expect(subleaseNoticeTodoReason(s, '2026-12-10')).toBeNull();
  });

  it('期限前 7 日內仍未寄出：待辦（第 7 日進，第 8 日不進）', () => {
    expect(subleaseNoticeTodoReason(status(), '2026-12-24')).toBe('due_soon');
    expect(subleaseNoticeTodoReason(status(), '2026-12-23')).toBeNull();
    expect(subleaseNoticeTodoReason(status(), '2026-12-31')).toBe('due_soon');
  });

  it('已過期限仍未通知：待辦', () => {
    expect(subleaseNoticeTodoReason(status({ state: 'overdue' }), '2027-01-02')).toBe('overdue');
  });

  it('已過期限且最近一封寄送失敗：以寄送失敗為準（要重寄）', () => {
    const s = status({ notices: [notice({ delivery: 'failed', failureReason: '收件信箱無法投遞' })] });
    expect(subleaseNoticeTodoReason(s, '2027-01-02')).toBe('delivery_failed');
  });

  it('已通知（有一封已寄出）：待辦消失，不論最近一封的結果', () => {
    const s = status({ notified: true, state: 'done', notices: [notice({ id: 'N2', delivery: 'failed', failureReason: '寄信服務暫時失敗' }), notice({ id: 'N1', delivery: 'sent', sentAt: '2026-12-02T00:00:00.000Z' })] });
    expect(subleaseNoticeTodoReason(s, '2027-01-05')).toBeNull();
  });

  it('已記錄系統外書面通知：待辦消失', () => {
    const s = status({ notified: true, state: 'done', notices: [notice({ delivery: 'failed', failureReason: '寄信服務暫時失敗' })] });
    expect(subleaseNoticeTodoReason(s, '2027-01-05')).toBeNull();
  });

  it('不適用（合約沒簽完）：沒有待辦', () => {
    expect(subleaseNoticeTodoReason(status({ applicable: false, dueOn: null, state: null, notices: [] }), '2027-01-05')).toBeNull();
  });
});
