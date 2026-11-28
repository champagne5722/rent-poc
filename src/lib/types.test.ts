import { describe, expect, it } from 'vitest';
import {
  CONTRACT_EVENT_ACTOR_LABELS,
  CONTRACT_STATUSES,
  CONTRACT_STATUS_LABELS,
  REPAIR_RESPONSIBILITY_LABELS,
  isSigningStatus,
} from './types';

describe('CONTRACT_STATUSES（合約狀態）', () => {
  it('七個狀態，第七態是待執業人員簽', () => {
    expect(CONTRACT_STATUSES).toContain('awaiting_practitioner');
    expect(CONTRACT_STATUSES).toHaveLength(7);
    expect(CONTRACT_STATUS_LABELS.awaiting_practitioner).toBe('待執業人員簽');
  });
});

describe('修繕責任與合約歷程行為者的標籤（MIL-122）', () => {
  it('修繕責任是出租人、承租人', () => {
    expect(REPAIR_RESPONSIBILITY_LABELS).toEqual({ landlord: '出租人', tenant: '承租人' });
  });

  it('行為者是出租人、承租人、系統、執業人員，當事人的簽署角色依合約類型取法定稱謂（MIL-232）', () => {
    expect(CONTRACT_EVENT_ACTOR_LABELS).toEqual({
      landlord: '出租人',
      tenant: '承租人',
      system: '系統',
      practitioner: '執業人員',
    });
  });
});

describe('isSigningStatus（簽署中）', () => {
  it('待乙方簽、待執業人員簽、待甲方簽都算簽署中', () => {
    expect(isSigningStatus('awaiting_tenant')).toBe(true);
    expect(isSigningStatus('awaiting_practitioner')).toBe(true);
    expect(isSigningStatus('awaiting_landlord')).toBe(true);
  });

  it('草稿與已結束的狀態不算簽署中', () => {
    expect(CONTRACT_STATUSES.filter((s) => !isSigningStatus(s))).toEqual([
      'draft',
      'completed',
      'declined',
      'voided',
    ]);
  });
});
