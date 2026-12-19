// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hasCreateScreen } from './entries';

describe('hasCreateScreen（#946、#948）', () => {
  it('新版五種案件都有建立畫面：租賃、包租、轉租（#947）與委託管理、委託租賃（#948）', () => {
    for (const kind of ['lease', 'master_lease', 'sublease', 'management', 'letting_mandate']) expect(hasCreateScreen(kind)).toBe(true);
  });
  it('不認得的種類沒有', () => {
    expect(hasCreateScreen('sale')).toBe(false);
  });
});
