// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RepairExport from './RepairExport';

// 下載修繕紀錄 PDF（#1107）：按鈕，不是連結。失敗訊息在 RepairExport 內部狀態，網路行為見 repair-export-api.test.ts。
describe('RepairExport 的下載', () => {
  it('下載是按鈕，沒有指向 API 的連結', () => {
    const html = renderToStaticMarkup(createElement(RepairExport, { caseId: 'C1', mode: { download: true, send: false } }));
    expect(html).toMatch(/<button[^>]*>下載修繕紀錄 PDF<\/button>/);
    expect(html).not.toContain('<a ');
  });
});
