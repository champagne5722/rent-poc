// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AppShell from './AppShell';

// 守門測試（#1777）：根版面用 AppShell 包住 children，且 src/app 每個頁面路由實際渲染都拿得到 AntApp.useApp() 的方法。

let pathname = '/';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => pathname,
}));

const ROOT = process.cwd();

function listPages(relDir = 'src/app'): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, relDir), { withFileTypes: true })) {
    const child = posix.join(relDir, entry.name);
    if (entry.isDirectory()) out.push(...listPages(child));
    else if (entry.name === 'page.tsx') out.push(child);
  }
  return out.sort();
}

function toSamplePath(pageFile: string): string {
  const segments = pageFile
    .replace(/^src\/app/, '')
    .replace(/\/page\.tsx$/, '')
    .split('/')
    .filter((s) => s !== '' && !/^\([^)]+\)$/.test(s))
    .map((s) => (/^\[\.\.\.[^\]]+\]$/.test(s) ? 'sample' : /^\[[^\]]+\]$/.test(s) ? '01TEST' : s));
  return `/${segments.join('/')}`;
}

function UseAppProbe() {
  const { message, notification, modal } = AntApp.useApp();
  const ready = typeof message?.success === 'function' && typeof message?.error === 'function' && typeof notification?.open === 'function' && typeof modal?.confirm === 'function';
  return createElement('span', { 'data-use-app-ready': String(ready) });
}

beforeEach(() => {
  pathname = '/';
});

describe('AppShell 為所有頁面提供 antd App 容器（#1777）', () => {
  it('根版面 src/app/layout.tsx 用 AppShell 包住 children', () => {
    expect(readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8')).toContain('<AppShell>{children}</AppShell>');
  });

  it('src/app 下每個頁面路由在 AppShell 渲染下都拿得到 message、notification、modal 的方法', () => {
    const pages = listPages();
    const missing = pages
      .map((page) => ({ page, route: toSamplePath(page) }))
      .filter(({ route }) => {
        pathname = route;
        return !renderToStaticMarkup(createElement(AppShell, null, createElement(UseAppProbe))).includes('data-use-app-ready="true"');
      })
      .map(({ page, route }) => `${route}（${page}）`);
    expect(pages.length).toBeGreaterThan(30);
    expect(missing, `以下路由在 AppShell 下沒有可用的 AntApp 容器：\n${missing.join('\n')}`).toEqual([]);
  });
});
