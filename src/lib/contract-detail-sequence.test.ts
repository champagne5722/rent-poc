import { describe, expect, it } from 'vitest';
import { detailSigningSteps } from './contract-detail';
import type { SignerRecord } from './signing-module/sign-task-store';
import type { ContractStatus, SignerRole } from './types';

// 詳情頁依實際的簽署序列畫步驟與模擬按鈕（MIL-69）。清單、工作台與確認頁的進度屬 MIL-72。

function progress(roles: SignerRole[], signed: number) {
  const signers: SignerRecord[] = roles.map((role, i) => ({
    role,
    name: `${role}-name`,
    email: `${role}@example.com`,
    status: i < signed ? 'signed' : 'pending',
    signedAt: null,
  }));
  return { signers };
}

const MASTER: SignerRole[] = ['party_b', 'practitioner', 'party_a'];
const REVERSED: SignerRole[] = ['party_a', 'practitioner', 'party_b'];
const TWO_PARTY: SignerRole[] = ['party_b', 'party_a'];

describe('detailSigningSteps 依簽署進度', () => {
  it('包租：乙方、執業人員、甲方，目前在執業人員', () => {
    expect(detailSigningSteps('awaiting_practitioner', progress(MASTER, 1))).toEqual({
      titles: ['待承租人簽署', '待執業人員簽署', '待出租人簽署', '完成'],
      current: 1,
    });
  });
  it('自管且承租人是包租業者：甲方先簽', () => {
    expect(detailSigningSteps('awaiting_landlord', progress(REVERSED, 0))).toEqual({
      titles: ['待出租人簽署', '待執業人員簽署', '待承租人簽署', '完成'],
      current: 0,
    });
    expect(detailSigningSteps('awaiting_tenant', progress(REVERSED, 2)).current).toBe(2);
  });
  it('全員簽完（已完成）：停在最後一步', () => {
    expect(detailSigningSteps('completed', progress(MASTER, 3)).current).toBe(3);
  });
  it('兩方合約與沒有簽署進度時，和原本相同', () => {
    for (const status of ['awaiting_tenant', 'awaiting_landlord', 'completed'] as ContractStatus[]) {
      const withoutProgress = detailSigningSteps(status);
      expect(withoutProgress.titles).toEqual(['待承租人簽署', '待出租人簽署', '完成']);
    }
    expect(detailSigningSteps('awaiting_landlord', progress(TWO_PARTY, 1))).toEqual(detailSigningSteps('awaiting_landlord'));
    expect(detailSigningSteps('awaiting_tenant', progress(TWO_PARTY, 0))).toEqual(detailSigningSteps('awaiting_tenant'));
  });
});
