import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveDetailTab, writeTabToUrl, type DetailPageProps, type DetailTabItem } from './DetailPage';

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

// K5：詳情頁一定要傳 nextStep。這是型別測試，由 tsc 檢查：下面兩行少了 @ts-expect-error 或多了錯誤，npm run typecheck 都會失敗。
describe('DetailPage 的 nextStep 必填（K5）', () => {
  it('沒有傳 nextStep 的寫法會被型別擋下', () => {
    // @ts-expect-error 非頁籤的寫法缺少 nextStep
    const missing: DetailPageProps = { header: { title: '物件', back: { href: '/properties', label: '返回物件' } }, aside: null, children: null };
    const given: DetailPageProps = { header: { title: '物件', back: { href: '/properties', label: '返回物件' } }, nextStep: null, aside: null, children: null };
    expect(missing).toBeDefined();
    expect(given.nextStep).toBeNull();
  });
});
