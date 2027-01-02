import { describe, expect, it } from 'vitest';
import { FAILURE_REASON_MAILBOX, FAILURE_REASON_NOT_OWNER, FAILURE_REASON_SERVICE, noticeDeliveryOf, RECIPIENT_NOT_OWNER_NOTE } from './delivery';

// 通知出租人的每封信的寄送結果（#1086）。純函式：輸入寄出時間、outbox 的狀態與最後的錯誤原文，輸出給畫面的結果與安全的原因。

const SENT = new Date('2026-12-20T01:00:00Z');

describe('寄送結果', () => {
  it('有寄出時間：已寄出，沒有原因', () => {
    expect(noticeDeliveryOf({ sentAt: SENT, outboxStatus: 'done', lastError: null })).toEqual({ delivery: 'sent', failureReason: null });
  });

  it.each(['pending', 'sending', null] as const)('outbox 狀態 %s 且沒寄出：寄送中', (outboxStatus) => {
    expect(noticeDeliveryOf({ sentAt: null, outboxStatus, lastError: '寄信失敗（測試）' })).toEqual({ delivery: 'sending', failureReason: null });
  });

  it.each(['dead', 'failed'] as const)('outbox 狀態 %s：寄送失敗，原因是固定句子', (outboxStatus) => {
    const r = noticeDeliveryOf({ sentAt: null, outboxStatus, lastError: '寄信失敗（測試）' });
    expect(r).toEqual({ delivery: 'failed', failureReason: FAILURE_REASON_SERVICE });
  });

  it('last_error 開頭有 [recipient_rejected] 代碼：歸為「收件信箱無法投遞」', () => {
    const err = '[recipient_rejected] 550 5.1.1 mailbox unavailable';
    expect(noticeDeliveryOf({ sentAt: null, outboxStatus: 'dead', lastError: err }).failureReason).toBe(FAILURE_REASON_MAILBOX);
  });

  it('沒有代碼的錯誤原文含 recipient、mailbox、bounce 字樣：仍是「寄信服務暫時失敗」，不從原文猜', () => {
    for (const err of ['connect timeout while resolving recipient mx', 'mailbox quota check failed, retry later', 'bounce handler unavailable', '[service] 503 temporary']) {
      expect(noticeDeliveryOf({ sentAt: null, outboxStatus: 'dead', lastError: err }).failureReason, err).toBe(FAILURE_REASON_SERVICE);
    }
  });

  it('略過（收件人沒有信箱）算寄送失敗，原因是收件信箱無法投遞', () => {
    expect(noticeDeliveryOf({ sentAt: null, outboxStatus: 'skipped', lastError: null })).toEqual({ delivery: 'failed', failureReason: FAILURE_REASON_MAILBOX });
  });

  it('略過（寄出之前收件人已不是屋主）：原因照實寫，不說成信箱的問題', () => {
    expect(noticeDeliveryOf({ sentAt: null, outboxStatus: 'skipped', lastError: RECIPIENT_NOT_OWNER_NOTE })).toEqual({ delivery: 'failed', failureReason: FAILURE_REASON_NOT_OWNER });
  });

  it('原因不帶收件人、主機名稱與錯誤原文', () => {
    const raw = 'connect ECONNREFUSED smtp.internal.example.com:587 for owner-wang@example.com';
    const r = noticeDeliveryOf({ sentAt: null, outboxStatus: 'dead', lastError: raw });
    expect(r.failureReason).toBe(FAILURE_REASON_SERVICE);
    expect(JSON.stringify(r)).not.toMatch(/smtp|example|@|ECONN/);
  });
});
