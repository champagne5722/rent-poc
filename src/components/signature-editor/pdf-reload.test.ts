// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isReloading, reloadResultShown } from './pdf-reload';

// 重新讀取的狀態由「這個來源的這次重讀有沒有結果」推出來，不另記會過期的旗標（#1566）。

describe('isReloading：這個來源的這次重讀還沒有結果', () => {
  const asked = { source: '/a.pdf', n: 1 };
  it('按了重新讀取、這個來源還沒有更新的結果：讀取中', () => {
    expect(isReloading(asked, '/a.pdf', [])).toBe(true);
    expect(isReloading(asked, '/a.pdf', [{ source: '/a.pdf', n: 0 }])).toBe(true);
  });
  it('這次重讀成功或失敗之後：不在讀取中', () => {
    expect(isReloading(asked, '/a.pdf', [{ source: '/a.pdf', n: 1 }])).toBe(false);
    expect(isReloading(asked, '/a.pdf', [{ source: '/a.pdf', n: 0 }, { source: '/a.pdf', n: 2 }])).toBe(false);
  });
  it('來源換掉或變成 null：不會停在讀取中', () => {
    expect(isReloading(asked, '/b.pdf', [])).toBe(false);
    expect(isReloading(asked, null, [])).toBe(false);
  });
  it('別的來源的結果不算這個來源的結果', () => {
    expect(isReloading(asked, '/a.pdf', [{ source: '/b.pdf', n: 5 }])).toBe(true);
  });
  it('沒按過：不在讀取中', () => {
    expect(isReloading(null, '/a.pdf', [])).toBe(false);
  });
});

describe('reloadResultShown：讀完之後才寫「合約已重新讀取」並移焦點', () => {
  const done = { announce: true, error: null, reloading: false, current: true };
  it('焦點原本在重新讀取上，讀完成功：顯示', () => {
    expect(reloadResultShown(done)).toBe(true);
  });
  it('焦點原本不在重新讀取上：不搶', () => {
    expect(reloadResultShown({ ...done, announce: false })).toBe(false);
  });
  it('還在讀、仍失敗、或讀完的不是目前來源：不顯示', () => {
    expect(reloadResultShown({ ...done, reloading: true })).toBe(false);
    expect(reloadResultShown({ ...done, error: 'x' })).toBe(false);
    expect(reloadResultShown({ ...done, current: false })).toBe(false);
  });
});
