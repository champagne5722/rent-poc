import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveDetailTab, writeTabToUrl, type DetailTabItem } from './DetailPage';

// DetailPage 的頂層頁籤（#259）：網址的 tab 參數對得上就開那一個，否則開第一個。
const items: DetailTabItem[] = [
  { key: 'sign', label: '簽署', children: null },
  { key: 'content', label: '合約內容', children: null },
];

describe('resolveDetailTab', () => {
  it('參數對得上某個頁籤：開那個頁籤', () => {
    expect(resolveDetailTab(items, 'content')).toBe('content');
  });

  it('沒有參數或參數無效：開第一個頁籤', () => {
    expect(resolveDetailTab(items, null)).toBe('sign');
    expect(resolveDetailTab(items, 'nope')).toBe('sign');
  });

  it('有預設頁籤：沒有參數或參數無效時開預設，有效的參數優先，預設對不上時開第一個（#260）', () => {
    expect(resolveDetailTab(items, null, 'content')).toBe('content');
    expect(resolveDetailTab(items, 'nope', 'content')).toBe('content');
    expect(resolveDetailTab(items, 'sign', 'content')).toBe('sign');
    expect(resolveDetailTab(items, null, 'gone')).toBe('sign');
  });
});

describe('writeTabToUrl', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('replaceState 的第一個參數是 null，不帶 Next.js 的內部狀態，網址帶正確的 tab 值', () => {
    const replaceState = vi.fn();
    vi.stubGlobal('window', {
      location: { href: 'https://example.test/contracts/c1?foo=1&tab=sign' },
      history: { state: { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: [] }, replaceState },
    });
    writeTabToUrl('content');
    expect(replaceState).toHaveBeenCalledTimes(1);
    const [state, unused, url] = replaceState.mock.calls[0];
    expect(state).toBeNull();
    expect(unused).toBe('');
    expect(String(url)).toBe('https://example.test/contracts/c1?foo=1&tab=content');
  });
});
