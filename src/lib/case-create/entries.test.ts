// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hasCreateScreen } from './entries';

describe('hasCreateScreen（#946）', () => {
  it('新版目前只有租賃的建立畫面；包租與轉租是 #947，委託管理與委託租賃是 #948', () => {
    expect(hasCreateScreen('lease')).toBe(true);
    for (const kind of ['master_lease', 'sublease', 'management', 'letting_mandate']) expect(hasCreateScreen(kind)).toBe(false);
  });
});
