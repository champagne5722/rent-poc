// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from '@/lib/sublease-owner-notice/reads';
import { lastSentAt, ownerNoticeView, taipeiToday } from './owner-notice-view';

// 通知屋主區塊的顯示狀態（MIL-211 畫面段甲）。

const record = (over: Partial<SubleaseOwnerNoticeRecord> = {}): SubleaseOwnerNoticeRecord => ({
  id: '01HZ0000000000000000000001',
  origin: 'contract_completed',
  queuedAt: '2026-12-01T01:00:00.000Z',
  sentAt: '2026-12-01T01:00:05.000Z',
  recipientEmail: 'owner@example.com',
  subject: '轉租通知',
  bodyText: '內文',
  ...over,
});

const status = (over: Partial<SubleaseOwnerNoticeStatus> = {}): SubleaseOwnerNoticeStatus => ({
  applicable: true,
  completedOn: '2026-12-01',
  dueOn: '2026-12-31',
  notified: false,
  hasOwner: true,
  notices: [],
  ...over,
});

describe('顯示狀態', () => {
  it('不適用：不顯示，補寄也不給', () => {
    expect(ownerNoticeView(status({ applicable: false, completedOn: null, dueOn: null, hasOwner: false }), true, '2026-12-05')).toEqual({ kind: 'hidden', lastSentAt: null, canResend: false });
  });

  it('已寄出：成功狀態，帶最近一次寄出的時間，有權限就能補寄', () => {
    const notices = [record({ id: 'b', origin: 'resend', sentAt: '2026-12-10T01:00:00.000Z' }), record({ id: 'a' })];
    expect(ownerNoticeView(status({ notified: true, notices }), true, '2026-12-11')).toEqual({ kind: 'notified', lastSentAt: '2026-12-10T01:00:00.000Z', canResend: true });
  });

  it('已寄出，但沒有寫入權限：不能補寄', () => {
    expect(ownerNoticeView(status({ notified: true, notices: [record()] }), false, '2026-12-11').canResend).toBe(false);
  });

  it('沒有屋主：警示狀態，補寄停用', () => {
    expect(ownerNoticeView(status({ hasOwner: false }), true, '2026-12-05')).toEqual({ kind: 'no_owner', lastSentAt: null, canResend: false });
  });

  it('已排入但還沒寄出（寄送失敗或排程中）：排入狀態，能補寄', () => {
    expect(ownerNoticeView(status({ notices: [record({ sentAt: null })] }), true, '2026-12-05')).toEqual({ kind: 'queued', lastSentAt: null, canResend: true });
  });

  it('尚未寄出，期限內：待寄出。期限當天仍在期限內', () => {
    expect(ownerNoticeView(status(), true, '2026-12-05').kind).toBe('pending');
    expect(ownerNoticeView(status(), true, '2026-12-31').kind).toBe('pending');
  });

  it('尚未寄出，台北今天晚於期限：逾期', () => {
    expect(ownerNoticeView(status(), true, '2027-01-01')).toEqual({ kind: 'overdue', lastSentAt: null, canResend: true });
  });
});

describe('輔助函式', () => {
  it('最近一次寄出：新的在前，略過沒有寄出時間的列', () => {
    expect(lastSentAt([record({ id: 'c', sentAt: null }), record({ id: 'b', sentAt: '2026-12-09T00:00:00.000Z' }), record()])).toBe('2026-12-09T00:00:00.000Z');
    expect(lastSentAt([])).toBeNull();
  });

  it('台北今天：UTC 晚上 16 點已是台北隔天', () => {
    expect(taipeiToday(new Date('2026-12-31T15:59:00.000Z'))).toBe('2026-12-31');
    expect(taipeiToday(new Date('2026-12-31T16:00:00.000Z'))).toBe('2027-01-01');
  });
});
