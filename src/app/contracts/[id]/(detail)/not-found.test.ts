// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ContractNotFound from './not-found';
import ForbiddenDetail from './ForbiddenDetail';

// #1123 第 5 項：/contracts 已導到 /cases，找不到與無權限頁的返回連結必須回到案件列表。

describe('合約找不到頁與無權限頁的返回連結', () => {
  it('找不到頁：返回連結指向 /cases，說明文字寫案件列表', () => {
    const html = renderToStaticMarkup(createElement(ContractNotFound));
    expect(html).toContain('href="/cases"');
    expect(html).not.toContain('href="/contracts"');
    expect(html).toContain('返回案件');
    expect(html).toContain('請回到案件列表');
    expect(html).not.toContain('合約列表');
  });

  it('無權限頁：返回連結指向 /cases', () => {
    const html = renderToStaticMarkup(createElement(ForbiddenDetail));
    expect(html).toContain('href="/cases"');
    expect(html).not.toContain('href="/contracts"');
    expect(html).toContain('返回案件');
  });
});
