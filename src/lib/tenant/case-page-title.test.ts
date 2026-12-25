import { describe, expect, it } from 'vitest';
import { TENANT_CASE_FALLBACK_TITLE, tenantCaseDocumentTitle } from './case-page-title';

// 承租人案件頁的 <title>（MIL-263 段一）。格式同後台頁：「頁面主題｜不動產資產管理平台」。

describe('tenantCaseDocumentTitle', () => {
  it('標題是案件名稱加站名', () => {
    expect(tenantCaseDocumentTitle('信義小宅 住宅租賃契約書')).toBe('信義小宅 住宅租賃契約書｜不動產資產管理平台');
  });

  it('案件沒有名稱時，與頁面標題一樣寫（未命名案件）', () => {
    for (const empty of ['', '   ', null, undefined]) expect(tenantCaseDocumentTitle(empty)).toBe('（未命名案件）｜不動產資產管理平台');
  });

  it('名稱前後的空白不進標題', () => {
    expect(tenantCaseDocumentTitle('  信義小宅  ')).toBe('信義小宅｜不動產資產管理平台');
  });
});

describe('TENANT_CASE_FALLBACK_TITLE', () => {
  it('查不到案件時的固定標題不含任何案件資料，格式與一般標題相同', () => {
    expect(TENANT_CASE_FALLBACK_TITLE).toBe('案件詳情｜不動產資產管理平台');
  });
});
