import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ListRow from './ListRow';

// 列表的一列（#1130、#1132）。整列連到詳情，不預先抓取詳情頁。
// 理由（CI run 50660631082 的 trace）：列表一載入就點一列時，正式建置的預先抓取還沒回來就開始換頁，
// 換頁的回應已送到（200、15302 bytes），畫面卻停在空白的內容區，沒有骨架也沒有內容，主控台沒有錯誤。
// 預先抓取先完成時（同一個 trace 的前一次點擊）沒事。列的連結不預先抓取，換頁只發一個請求，不會和預先抓取互相競爭。

const linkProps: Record<string, unknown>[] = [];
vi.mock('next/link', () => ({
  default: ({ children, prefetch, ...props }: { children: ReactNode; prefetch?: unknown; href: string }) => {
    linkProps.push({ prefetch, href: props.href });
    return createElement('a', props, children);
  },
}));

describe('列表的一列', () => {
  it('整列連到詳情，而且不預先抓取', () => {
    linkProps.length = 0;
    const out = renderToStaticMarkup(createElement(ListRow, { row: { id: 'a', href: '/desk/items/a', title: '甲組織' } }));
    expect(out).toContain('href="/desk/items/a"');
    expect(linkProps).toEqual([{ prefetch: false, href: '/desk/items/a' }]);
  });
});
