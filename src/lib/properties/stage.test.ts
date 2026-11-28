import { describe, expect, it } from 'vitest';
import { OWNERSHIP_STATUSES } from '../ownership/status';
import { isListedAsProperty, propertyStage, registrationStep } from './stage';

describe('propertyStage（MIL-221）', () => {
  it('物件已成立而且節點已核對是物件', () => {
    expect(propertyStage({ established: true, nodeStatus: 'verified' })).toBe('property');
  });

  it('物件已成立但節點已失效是所有權已變更', () => {
    expect(propertyStage({ established: true, nodeStatus: 'lapsed' })).toBe('ownership_changed');
  });

  it('物件未成立，不論節點狀態，一律是登錄申請', () => {
    for (const nodeStatus of [...OWNERSHIP_STATUSES, null]) {
      expect(propertyStage({ established: false, nodeStatus })).toBe('registration');
    }
  });

  it('物件已成立但這個組織的節點還沒核對（待驗證、驗證失敗、沒有節點），是登錄申請', () => {
    for (const nodeStatus of ['pending_verification', 'failed', null] as const) {
      expect(propertyStage({ established: true, nodeStatus })).toBe('registration');
    }
  });
});

describe('registrationStep（MIL-221）', () => {
  it('依節點狀態分三個子狀態', () => {
    expect(registrationStep(null)).toBe('awaiting_transcript');
    expect(registrationStep('lapsed')).toBe('awaiting_transcript');
    expect(registrationStep('pending_verification')).toBe('under_review');
    expect(registrationStep('failed')).toBe('failed');
  });
});

describe('isListedAsProperty', () => {
  it('只有物件與所有權已變更列在物件列表', () => {
    expect(isListedAsProperty('property')).toBe(true);
    expect(isListedAsProperty('ownership_changed')).toBe(true);
    expect(isListedAsProperty('registration')).toBe(false);
  });
});
