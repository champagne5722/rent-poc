import { describe, expect, it } from 'vitest';
import { manualStatusBlock } from './status-rule';

// #1521 第 1 項：刊登者手動改詢問狀態的規則，畫面與 API 共用。
const base = { status: 'new' as const, contact_purged_at: null };

describe('manualStatusBlock', () => {
  it('新的詢問可以標成已聯絡或已結束', () => {
    expect(manualStatusBlock(base, 'contacted')).toBeNull();
    expect(manualStatusBlock(base, 'closed')).toBeNull();
  });

  it('已聯絡的詢問可以結束，不能再標已聯絡', () => {
    const contacted = { ...base, status: 'contacted' as const };
    expect(manualStatusBlock(contacted, 'closed')).toBeNull();
    expect(manualStatusBlock(contacted, 'contacted')?.code).toBe('inquiry_not_new');
  });

  it('已擬約的詢問不能改', () => {
    const drafted = { ...base, status: 'drafted' as const };
    expect(manualStatusBlock(drafted, 'closed')?.code).toBe('inquiry_drafted');
    expect(manualStatusBlock(drafted, 'contacted')?.code).toBe('inquiry_drafted');
  });

  it('已結束的詢問不能再改', () => {
    const closed = { ...base, status: 'closed' as const };
    expect(manualStatusBlock(closed, 'closed')?.code).toBe('inquiry_closed');
    expect(manualStatusBlock(closed, 'contacted')?.code).toBe('inquiry_closed');
  });

  it('聯絡資料已刪除的詢問不能改', () => {
    const purged = { ...base, contact_purged_at: '2027-01-01T00:00:00.000Z' };
    expect(manualStatusBlock(purged, 'closed')?.code).toBe('inquiry_contact_purged');
    expect(manualStatusBlock(purged, 'contacted')?.code).toBe('inquiry_contact_purged');
  });
});
