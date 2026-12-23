// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { signingMethodOf } from './signing-method';

// 簽署方式的讀法（#1137）：草稿的空值是還沒選；離開草稿的空值是新舊版本交錯留下的，當線上。

describe('signingMethodOf', () => {
  it('有值就照值，不分狀態', () => {
    expect(signingMethodOf({ status: 'draft', signing_method: 'paper' })).toBe('paper');
    expect(signingMethodOf({ status: 'completed', signing_method: 'paper' })).toBe('paper');
    expect(signingMethodOf({ status: 'awaiting_tenant', signing_method: 'online' })).toBe('online');
  });

  it('草稿的空值或沒有欄位：還沒選', () => {
    expect(signingMethodOf({ status: 'draft', signing_method: null })).toBeNull();
    expect(signingMethodOf({ status: 'draft' })).toBeNull();
  });

  it('不是草稿的空值：一律當線上', () => {
    for (const status of ['awaiting_landlord', 'awaiting_tenant', 'awaiting_practitioner', 'completed', 'declined', 'voided'] as const) {
      expect(signingMethodOf({ status, signing_method: null }), status).toBe('online');
    }
  });
});
