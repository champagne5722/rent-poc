// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PropertyListSkeleton from './PropertyListSkeleton';

// 物件列表的載入骨架（#832）：外框、頁首高度與工具列和 ListWorkspace（資產列表用的版型；舊的 PropertyList 在 #903 移除）對齊，載入完成時不跳動。

const list = readFileSync(join(__dirname, '..', 'list-workspace', 'ListWorkspace.tsx'), 'utf8');
const html = renderToStaticMarkup(createElement(PropertyListSkeleton));

describe('PropertyListSkeleton', () => {
  it('標示載入中', () => {
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="載入中"');
  });

  it('外框、頁首與工具列的版面類別和列表相同', () => {
    for (const token of ['h-12', 'border-b px-6']) {
      expect(list, `列表沒有 ${token}`).toContain(token);
      expect(html, `骨架沒有 ${token}`).toContain(token);
    }
  });
});
