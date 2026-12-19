// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hasCreateScreen } from './entries';

describe('hasCreateScreen（#946）', () => {
  it('新版有租賃、包租與轉租的建立畫面（#947）；委託管理與委託租賃是 #948', () => {
    for (const kind of ['lease', 'master_lease', 'sublease']) expect(hasCreateScreen(kind)).toBe(true);
    for (const kind of ['management', 'letting_mandate']) expect(hasCreateScreen(kind)).toBe(false);
  });
});
