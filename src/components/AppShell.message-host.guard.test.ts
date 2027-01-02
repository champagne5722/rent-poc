// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AppShell from './AppShell';

// 守門測試（#1777）：所有頁面（含不走主後台外殼的 /tenant、/owner、登入前與公開連結頁、官方外框頁、前台）
// 都必須在 AppShell 內有 antd 的 App 容器，避免呼叫 App.useApp() 時拿到空物件而丟例外。
// 這支測試同時從靜態匯入圖找出所有會呼叫 App.useApp() 的頁面，並在每個路由實際渲染 AppShell 驗證
// App.useApp() 回傳的 message / notification / modal 都有方法可用。

let pathname = '/';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => pathname,
}));

const ROOT = process.cwd();
const EXTENSIONS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

function walkFiles(relDir: string): string[] {
  const out: string[] = [];
  const visit = (rel: string) => {
    for (const entry of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const child = posix.join(rel, entry.name);
      if (entry.isDirectory()) visit(child);
      else out.push(child);
    }
  };
  visit(relDir);
  return out.sort();
}

const sourceCache = new Map<string, string>();
function readSource(rel: string): string {
  let text = sourceCache.get(rel);
  if (text === undefined) {
    text = readFileSync(join(ROOT, rel), 'utf8');
    sourceCache.set(rel, text);
  }
  return text;
}

function resolveProjectImport(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = posix.normalize(`src/${specifier.slice(2)}`);
  else if (specifier.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(from), specifier));
  else return null;
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    const full = join(ROOT, candidate);
    if (existsSync(full) && statSync(full).isFile()) return candidate;
  }
  return null;
}

/** 判斷檔案是否實際呼叫 App.useApp()（用 TypeScript AST 排除註解與字串）。 */
function callsUseApp(rel: string): boolean {
  const src = readSource(rel);
  if (!src.includes('useApp')) return false;
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (ts.isIdentifier(expr) && expr.text === 'useApp') found = true;
      else if (ts.isPropertyAccessExpression(expr) && expr.name.text === 'useApp') found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 判斷檔案是否匯入 antd 的 App 且在 JSX 裡渲染它（例如 <AntApp> 或 <App>）。 */
function rendersLocalAntApp(rel: string): boolean {
  const src = readSource(rel);
  if (!src.includes('antd')) return false;
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  const aliases = new Set<string>();
  const findImports = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === 'antd') {
      const named = node.importClause?.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          const orig = el.propertyName?.text ?? el.name.text;
          if (orig === 'App' && !el.isTypeOnly) aliases.add(el.name.text);
        }
      }
    }
    ts.forEachChild(node, findImports);
  };
  findImports(sf);
  if (aliases.size === 0) return false;
  let rendered = false;
  const findJsx = (node: ts.Node): void => {
    if (rendered) return;
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && aliases.has(node.tagName.text)) {
      rendered = true;
    }
    ts.forEachChild(node, findJsx);
  };
  findJsx(sf);
  return rendered;
}

/** 列出檔案的非純型別專案內匯入（跳過僅匯入非元件純函式的情況，避免像 annexOptions、processItems 這類 helper 誤連）。 */
function componentImportsOf(rel: string): string[] {
  const src = readSource(rel);
  const sf = ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
  const targets = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause && !clause.isTypeOnly) {
        const target = resolveProjectImport(rel, node.moduleSpecifier.text);
        if (target && /\.(ts|tsx)$/.test(target)) {
          const hasDefault = Boolean(clause.name);
          const named = clause.namedBindings;
          if (hasDefault || (named && ts.isNamespaceImport(named))) {
            targets.add(target);
          } else if (named && ts.isNamedImports(named)) {
            const valueNames = named.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName?.text ?? e.name.text));
            // 只要有 PascalCase 元件名稱，或該函式內部渲染了客製元件（非單純回傳資料／antd 文字），就追蹤該檔
            const targetSrc = readSource(target);
            const mayRender = valueNames.some((name) => {
              if (/^[A-Z]/.test(name)) return true;
              const match = targetSrc.match(new RegExp(`export\\s+(?:function|const)\\s+${name}\\b[\\s\\S]{0,600}`));
              if (!match) return false;
              // 若該函式本身呼叫 useApp()，或渲染了自訂元件（函式內出現 JSX 且該檔有匯入其他元件）
              return /\buseApp\s*\(/.test(match[0]) || /<[A-Z][A-Za-z0-9]*Panel\b|<[A-Z][A-Za-z0-9]*Form\b|<[A-Z][A-Za-z0-9]*View\b|<[A-Z][A-Za-z0-9]*Section\b|<[A-Z][A-Za-z0-9]*Card\b|<[A-Z][A-Za-z0-9]*Modal\b|<[A-Z][A-Za-z0-9]*Dialog\b|<[A-Z][A-Za-z0-9]*Detail\b|<[A-Z][A-Za-z0-9]*List\b/.test(match[0]);
            });
            if (mayRender) targets.add(target);
          }
        }
      }
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const target = resolveProjectImport(rel, node.moduleSpecifier.text);
      if (target && /\.(ts|tsx)$/.test(target)) targets.add(target);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...targets];
}

/** 把 src/app 下的 page.tsx 路徑轉成可渲染的樣本網址。 */
function pageFileToSamplePath(pageFile: string): string {
  const withoutPrefix = pageFile.replace(/^src\/app/, '').replace(/\/page\.tsx$/, '');
  const segments = withoutPrefix
    .split('/')
    .filter((seg) => seg !== '' && !/^\([^)]+\)$/.test(seg))
    .map((seg) => {
      if (/^\[\.\.\.[^\]]+\]$/.test(seg)) return 'sample';
      if (/^\[[^\]]+\]$/.test(seg)) return '01TEST';
      return seg;
    });
  return `/${segments.join('/')}`;
}

/** 從 page.tsx 往下追蹤，找出所有會呼叫 useApp() 的元件，以及該路徑上是否已有元件自己包了 <AntApp>。 */
function findUseAppReachFrom(pageFile: string): Array<{ component: string; hasLocalAntApp: boolean }> {
  const hits: Array<{ component: string; hasLocalAntApp: boolean }> = [];
  const queue: Array<{ file: string; hasLocalAntApp: boolean }> = [{ file: pageFile, hasLocalAntApp: rendersLocalAntApp(pageFile) }];
  const visited = new Map<string, boolean>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const prev = visited.get(cur.file);
    // 若已經用「沒有 local AntApp」走訪過，不需要再走；反之若這次是不帶 local AntApp 的路徑，要重走以找出最壞情況
    if (prev !== undefined && (!prev || cur.hasLocalAntApp)) continue;
    visited.set(cur.file, cur.hasLocalAntApp);

    const localNow = cur.hasLocalAntApp || rendersLocalAntApp(cur.file);
    if (callsUseApp(cur.file)) {
      hits.push({ component: cur.file, hasLocalAntApp: localNow });
    }
    for (const next of componentImportsOf(cur.file)) {
      queue.push({ file: next, hasLocalAntApp: localNow });
    }
  }
  return hits;
}

/** 實際呼叫 AntApp.useApp() 的探針元件：確認 message / notification / modal 方法存在。 */
function UseAppProbe() {
  const api = AntApp.useApp();
  const hasMessage = typeof api.message?.success === 'function' && typeof api.message?.error === 'function';
  const hasNotification = typeof api.notification?.open === 'function';
  const hasModal = typeof api.modal?.confirm === 'function';
  return createElement('span', {
    'data-use-app-ready': String(hasMessage && hasNotification && hasModal),
    'data-message-ready': String(hasMessage),
  });
}

function appShellProvidesUseApp(routePath: string): boolean {
  pathname = routePath;
  const html = renderToStaticMarkup(createElement(AppShell, null, createElement(UseAppProbe)));
  return html.includes('data-use-app-ready="true"');
}

const ALL_PAGES = walkFiles('src/app').filter((f) => f.endsWith('/page.tsx') || f === 'src/app/page.tsx');

beforeEach(() => {
  pathname = '/';
});

describe('AppShell 必須為所有頁面提供 antd App 容器（#1777）', () => {
  it('根版面 src/app/layout.tsx 用 AppShell 包住 children', () => {
    const layout = readSource('src/app/layout.tsx');
    expect(layout).toContain('<AppShell>{children}</AppShell>');
  });

  it('所有呼叫 App.useApp() 的頁面（特別是元件未自行包 AntApp 者）在 AppShell 下皆有可用容器', () => {
    const missing: string[] = [];
    let inspectedPages = 0;

    for (const pageFile of ALL_PAGES) {
      const reaches = findUseAppReachFrom(pageFile);
      if (reaches.length === 0) continue;
      inspectedPages += 1;
      const samplePath = pageFileToSamplePath(pageFile);
      if (!appShellProvidesUseApp(samplePath)) {
        const unwrapped = reaches.filter((r) => !r.hasLocalAntApp).map((r) => r.component);
        const detail = unwrapped.length > 0 ? `未自行包 AntApp 的元件：${unwrapped.join(', ')}` : '僅靠子元件自包 AntApp，外殼缺容器';
        missing.push(`${samplePath}（${pageFile}）— ${detail}`);
      }
    }

    expect(inspectedPages).toBeGreaterThan(10);
    expect(missing, `以下使用 App.useApp() 的頁面缺少 AppShell 的 AntApp 容器：\n${missing.join('\n')}`).toEqual([]);
  });

  it('所有路由（含 /tenant、/owner、登入與公開連結頁、官方外框頁、/rent）在 AppShell 下都提供同一個 AntApp 容器', () => {
    const missing: string[] = [];
    for (const pageFile of ALL_PAGES) {
      const samplePath = pageFileToSamplePath(pageFile);
      if (!appShellProvidesUseApp(samplePath)) {
        missing.push(`${samplePath}（${pageFile}）`);
      }
    }
    expect(ALL_PAGES.length).toBeGreaterThan(30);
    expect(missing, `以下路由在 AppShell 下沒有 AntApp 容器（新增使用 App.useApp() 的元件時會拋例外）：\n${missing.join('\n')}`).toEqual([]);
  });
});
