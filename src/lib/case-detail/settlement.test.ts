// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { settlementPaneVisible } from './settlement';

describe('結算頁籤的內容', () => {
  it('租賃、包租、轉租案件在結算中與已結案有內容', () => {
    for (const kind of ['lease', 'master_lease', 'sublease']) {
      for (const state of ['settling', 'closed']) expect(settlementPaneVisible(kind, state)).toBe(true);
    }
  });
  it('生效中與退租中沒有（還不能記錄）', () => {
    for (const state of ['draft', 'signing', 'active', 'move_out', 'abandoned']) expect(settlementPaneVisible('lease', state)).toBe(false);
  });
  it('委託類案件沒有結算', () => {
    expect(settlementPaneVisible('management', 'settling')).toBe(false);
    expect(settlementPaneVisible('letting_mandate', 'closed')).toBe(false);
  });
});
