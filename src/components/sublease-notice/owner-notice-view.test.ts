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
  delivery: 'sent',
  failureReason: null,
  recipientEmail: 'owner@example.com',
  subject: '轉租通知',
  bodyText: '內文',
  ...over,
});

const status = (over: Partial<SubleaseOwnerNoticeStatus> = {}): SubleaseOwnerNoticeStatus => ({
  applicable: true,
  completedOn: '2026-12-01',
  dueOn: '2026-12-31', state: 'pending', channel: 'electronic',
  notified: false,
  hasOwner: true,
  ownerCanReceiveEmail: true,
  resendRecipient: 'owner@example.com',
  externalRecord: null,
  notices: [],
  ...over,
});

describe('顯示狀態', () => {
  it('不適用：不顯示，補寄也不給', () => {
    expect(ownerNoticeView(status({ applicable: false, completedOn: null, dueOn: null, hasOwner: false, ownerCanReceiveEmail: false }), true, '2026-12-05')).toEqual({ kind: 'hidden', lastSentAt: null, canResend: false, canRecord: false });
  });

  it('已寄出：成功狀態，帶最近一次寄出的時間，有權限就能補寄', () => {
    const notices = [record({ id: 'b', origin: 'resend', sentAt: '2026-12-10T01:00:00.000Z' }), record({ id: 'a' })];
    expect(ownerNoticeView(status({ notified: true, notices }), true, '2026-12-11')).toEqual({ kind: 'notified', lastSentAt: '2026-12-10T01:00:00.000Z', canResend: true, canRecord: false });
  });

  it('已寄出，但沒有寫入權限：不能補寄', () => {
    expect(ownerNoticeView(status({ notified: true, notices: [record()] }), false, '2026-12-11').canResend).toBe(false);
  });

  it('沒有屋主：警示狀態，補寄停用', () => {
    expect(ownerNoticeView(status({ ownerCanReceiveEmail: false }), true, '2026-12-05')).toEqual({ kind: 'no_owner', lastSentAt: null, canResend: false, canRecord: false });
  });

  it('已排入但還沒寄出（寄送失敗或排程中）：排入狀態，能補寄', () => {
    expect(ownerNoticeView(status({ notices: [record({ sentAt: null })] }), true, '2026-12-05')).toEqual({ kind: 'queued', lastSentAt: null, canResend: true, canRecord: false });
  });

  it('尚未寄出，期限內：待寄出。期限當天仍在期限內', () => {
    expect(ownerNoticeView(status(), true, '2026-12-05').kind).toBe('pending');
    expect(ownerNoticeView(status(), true, '2026-12-31').kind).toBe('pending');
  });

  it('尚未寄出，台北今天晚於期限：逾期', () => {
    expect(ownerNoticeView(status(), true, '2027-01-01')).toEqual({ kind: 'overdue', lastSentAt: null, canResend: true, canRecord: false });
  });
});

describe('記錄書面通知（MIL-259）', () => {
  const external = { id: 'x', notifiedOn: '2026-12-03', method: 'registered_mail' as const, note: null, hasEvidence: false, evidenceName: null, recordedAt: '2026-12-04T01:00:00.000Z' };

  it('有權限、還沒記錄：每一種待處理狀態都給記錄入口', () => {
    expect(ownerNoticeView(status(), true, '2026-12-05', true).canRecord).toBe(true);
    expect(ownerNoticeView(status(), true, '2027-01-02', true)).toMatchObject({ kind: 'overdue', canRecord: true });
    expect(ownerNoticeView(status({ ownerCanReceiveEmail: false }), true, '2026-12-05', true)).toMatchObject({ kind: 'no_owner', canRecord: true, canResend: false });
    expect(ownerNoticeView(status({ notices: [record({ sentAt: null })] }), true, '2026-12-05', true)).toMatchObject({ kind: 'queued', canRecord: true });
    expect(ownerNoticeView(status({ notified: true, notices: [record()] }), true, '2026-12-11', true)).toMatchObject({ kind: 'notified', canRecord: true });
  });

  it('沒有記錄的權限：不給入口', () => {
    expect(ownerNoticeView(status(), true, '2026-12-05', false).canRecord).toBe(false);
    expect(ownerNoticeView(status(), true, '2026-12-05').canRecord).toBe(false);
  });

  it('已記錄：狀態是 recorded，不再給入口（一份轉租合約最多一筆），優先於已寄出', () => {
    expect(ownerNoticeView(status({ notified: true, externalRecord: external }), true, '2026-12-05', true)).toEqual({ kind: 'recorded', lastSentAt: null, canResend: true, canRecord: false });
    expect(ownerNoticeView(status({ notified: true, externalRecord: external, notices: [record()] }), true, '2026-12-11', true).kind).toBe('recorded');
  });

  it('不適用：不給入口', () => {
    expect(ownerNoticeView(status({ applicable: false }), true, '2026-12-05', true).canRecord).toBe(false);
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
