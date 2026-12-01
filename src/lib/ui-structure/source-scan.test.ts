import { describe, expect, it } from 'vitest';
import { globToRegExp, isUiStructureExempt, stripComments, uiStructureCssSources, uiStructureSources } from './source-scan';

// 守門測試共用的讀檔工具本身的測試：glob 轉換、排除清單、去註解、範圍內的檔案數。

describe('globToRegExp', () => {
  it('** 跨目錄，* 不跨目錄', () => {
    expect(globToRegExp('src/app/tenant/**').test('src/app/tenant/a/b/page.tsx')).toBe(true);
    expect(globToRegExp('src/components/Tenant*.tsx').test('src/components/TenantShell.tsx')).toBe(true);
    expect(globToRegExp('src/components/Tenant*.tsx').test('src/components/tenant/x.tsx')).toBe(false);
    expect(globToRegExp('**/*Skeleton.tsx').test('src/components/page/ListPageSkeleton.tsx')).toBe(true);
    expect(globToRegExp('**/*Skeleton.tsx').test('FooSkeleton.tsx')).toBe(true);
  });
});

describe('isUiStructureExempt', () => {
  it('承租人端、屋主端自己的殼層頁、公開連結頁、登入頁、設計頁、demo、骨架、測試檔都排除', () => {
    for (const path of [
      'src/app/tenant/page.tsx',
      'src/components/TenantShell.tsx',
      'src/app/owner/page.tsx',
      'src/components/OwnerShell.tsx',
      'src/app/confirm/[code]/page.tsx',
      'src/app/proxy-confirm/[code]/page.tsx',
      'src/app/request/[code]/page.tsx',
      'src/app/login/page.tsx',
      'src/app/design/page.tsx',
      'src/app/demo/page.tsx',
      'src/components/page/DetailPageSkeleton.tsx',
      'src/components/Foo.test.tsx',
    ]) {
      expect(isUiStructureExempt(path), path).toBe(true);
    }
  });

  it('後台頁面與共用版型在範圍內；requests 不會被誤判成 request', () => {
    for (const path of ['src/app/requests/(list)/page.tsx', 'src/components/page/ListPage.tsx', 'src/components/CaseDetail.tsx']) {
      expect(isUiStructureExempt(path), path).toBe(false);
    }
  });
});

describe('stripComments', () => {
  it('去掉區塊與單行註解，保留網址裡的 //', () => {
    expect(stripComments('a /* x */ b\n// c\nconst u = "https://x.y";')).toContain('https://x.y');
    expect(stripComments('a /* x */ b\n// c\n')).not.toContain('x');
    expect(stripComments('a /* x */ b\n// c\n')).not.toContain('c\n');
  });
});

describe('範圍內的檔案數', () => {
  it('掃得到後台的元件與共用版型', () => {
    const files = uiStructureSources();
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain('src/components/page/ListPage.tsx');
    expect(files.some((p) => p.includes('Skeleton'))).toBe(false);
    expect(files.some((p) => p.startsWith('src/app/tenant/'))).toBe(false);
    expect(uiStructureCssSources().length).toBeGreaterThan(20);
  });
});
