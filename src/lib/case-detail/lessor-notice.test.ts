import { describe, expect, it } from 'vitest';
import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from '../sublease-owner-notice/reads';
import { lessorNoticeItemWords, lessorNoticeView } from './lessor-notice';

// 新版案件詳情的「通知出租人」狀態（#1050）。事實來自 getSubleaseOwnerNoticeStatus（#1086），這裡只決定寫成哪一種狀態與有哪些操作。

const notice = (over: Partial<SubleaseOwnerNoticeRecord> = {}): SubleaseOwnerNoticeRecord => ({
  id: 'N1', origin: 'contract_completed', queuedAt: '2026-12-01T02:00:00.000Z', sentAt: null, delivery: 'sending', failureReason: null,
  recipientEmail: 'owner@example.com', subject: '通知', bodyText: '內文', ...over,
});
const status = (over: Partial<SubleaseOwnerNoticeStatus> = {}): SubleaseOwnerNoticeStatus => ({
  applicable: true, completedOn: '2026-12-01', dueOn: '2026-12-31', state: 'pending', channel: 'electronic', notified: false, hasOwner: true,
  ownerCanReceiveEmail: true, resendRecipient: 'owner@example.com', externalRecord: null, notices: [], ...over,
});
const all = { send: true, record: true };
const TODAY = '2026-12-10';
const recorded = { id: 'R1', notifiedOn: '2026-12-05', method: 'registered_mail' as const, note: null, hasEvidence: true, evidenceName: '掛號.pdf', recordedAt: '2026-12-05T04:00:00.000Z' };

describe('lessorNoticeView', () => {
  it('不適用（轉租合約還沒簽完）時沒有這一區', () => {
    expect(lessorNoticeView(status({ applicable: false }), all, TODAY)).toBeNull();
  });

  it('沒有任何通知：未寄出，期限內不標逾期；可重寄、可記錄', () => {
    expect(lessorNoticeView(status(), all, TODAY)).toMatchObject({ kind: 'not_sent', overdue: false, canResend: true, canRecord: true, recipient: 'owner@example.com' });
  });

  it('已過期限仍未寄出：標逾期', () => {
    expect(lessorNoticeView(status(), all, '2027-01-01')!.overdue).toBe(true);
  });

  it('最近一封寄送失敗：寄送失敗，帶整理過的原因', () => {
    const v = lessorNoticeView(status({ notices: [notice({ delivery: 'failed', failureReason: '收件信箱無法投遞' })] }), all, TODAY)!;
    expect(v).toMatchObject({ kind: 'failed', failureReason: '收件信箱無法投遞', canResend: true });
  });

  it('先寄出過、最近一封重寄失敗：狀態仍是已寄出，另外標出最近一封失敗與原因', () => {
    const v = lessorNoticeView(status({ notified: true, notices: [notice({ id: 'N2', delivery: 'failed', origin: 'resend', failureReason: '寄信服務暫時失敗' }), notice({ delivery: 'sent', sentAt: '2026-12-01T02:00:00.000Z' })] }), all, TODAY)!;
    expect(v).toMatchObject({ kind: 'sent', latestFailed: true, failureReason: '寄信服務暫時失敗' });
  });

  it('寄送中（含等重試）：不是未寄出，也不能再重寄', () => {
    expect(lessorNoticeView(status({ notices: [notice()] }), all, TODAY)).toMatchObject({ kind: 'sending', canResend: false });
  });

  it('有一封已寄出：已寄出，並帶寄出日期（台北日期）', () => {
    const v = lessorNoticeView(status({ notified: true, state: 'done', notices: [notice({ delivery: 'sent', sentAt: '2026-12-01T17:00:00.000Z' })] }), all, TODAY)!;
    expect(v).toMatchObject({ kind: 'sent', lastSentOn: '2026-12-02' });
  });

  it('已記錄書面通知：優先於其他狀態，不能再重寄或記錄', () => {
    const v = lessorNoticeView(status({ notified: true, notices: [notice({ delivery: 'failed' })], externalRecord: recorded }), all, TODAY)!;
    expect(v).toMatchObject({ kind: 'recorded', canResend: false, canRecord: false, record: { notifiedOn: '2026-12-05', methodLabel: '掛號信', evidenceName: '掛號.pdf', hasEvidence: true } });
  });

  it('沒有權限：不給重寄與記錄', () => {
    expect(lessorNoticeView(status(), { send: false, record: false }, TODAY)).toMatchObject({ canResend: false, canRecord: false });
  });

  it('出租人沒有能收 email 的帳號：不能重寄，只能記錄書面通知', () => {
    expect(lessorNoticeView(status({ ownerCanReceiveEmail: false, resendRecipient: null }), all, TODAY)).toMatchObject({ canResend: false, canRecord: true, recipient: null });
  });

  it('寄送紀錄新的在前，每封寫出結果', () => {
    const v = lessorNoticeView(status({ notices: [notice({ id: 'N2', origin: 'resend', delivery: 'sent', sentAt: '2026-12-03T02:00:00.000Z' }), notice({ delivery: 'failed', failureReason: '寄信服務暫時失敗' })] }), all, TODAY)!;
    expect(v.history.map((h) => [h.id, h.delivery, h.originLabel])).toEqual([['N2', 'sent', '重寄'], ['N1', 'failed', '簽完後自動寄出']]);
  });
});

describe('lessorNoticeItemWords：概況文件項目列的狀態與下一步', () => {
  const words = (s: Partial<SubleaseOwnerNoticeStatus>) => lessorNoticeItemWords(lessorNoticeView(status(s), all, TODAY)!);
  it('未寄出', () => expect(words({})).toMatchObject({ statusLabel: '未寄出', tone: 'current' }));
  it('寄送失敗：標錯誤，下一步寫原因', () => {
    const w = words({ notices: [notice({ delivery: 'failed', failureReason: '收件信箱無法投遞' })] });
    expect(w).toMatchObject({ statusLabel: '寄送失敗', tone: 'error' });
    expect(w.next).toContain('收件信箱無法投遞');
  });
  it('寄送中', () => expect(words({ notices: [notice()] })).toMatchObject({ statusLabel: '寄送中' }));
  it('已寄出：完成，沒有下一步', () => expect(words({ notified: true, notices: [notice({ delivery: 'sent', sentAt: '2026-12-01T02:00:00.000Z' })] })).toMatchObject({ statusLabel: '已寄出', tone: 'done', next: null }));
  it('已記錄書面通知：完成', () => expect(words({ notified: true, externalRecord: recorded })).toMatchObject({ statusLabel: '已記錄書面通知', tone: 'done', next: null }));
});
