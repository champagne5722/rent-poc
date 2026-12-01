import { describe, expect, it } from 'vitest';
import { resolveDetailTab, type DetailTabItem } from './DetailPage';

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
});
