import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INFO_LAYOUT_COVERAGE, uncoveredInfoRoutes } from '../../../e2e/helpers/info-layout-coverage';
import { ROUTE_REGISTRY } from './route-registry.mjs';
import { readRepoFile } from './source-scan';

// 已遷移的資訊頁都要有渲染後的區塊主從量測（#1132）。
// 量測函式是 e2e/helpers/info-layout.ts 的 infoLayoutProblems；每個 info 且 migrated 的路由必須在
// e2e/helpers/info-layout-coverage.ts 登記由哪支測試量，而且那支測試真的呼叫它。登記了新的資訊頁卻沒接上量測，這支測試失敗。

const entry = (over: Partial<(typeof ROUTE_REGISTRY)[number]>) => ({ route: '/x', page: 'src/app/x/page.tsx', mains: [], template: 'info' as const, status: 'migrated' as const, kind: '詳情', ...over });
const reader = (files: Record<string, string>) => (path: string) => (path in files ? files[path] : null);

describe('資訊頁的區塊主從量測', () => {
  it('每個已遷移的資訊頁都有量測', () => {
    const problems = uncoveredInfoRoutes(ROUTE_REGISTRY, INFO_LAYOUT_COVERAGE, (path) => (existsSync(path) ? readRepoFile(path) : null));
    expect(problems, '改法：在 e2e/helpers/info-layout-coverage.ts 登記，並在那支測試對渲染後的頁面呼叫 infoLayoutProblems').toEqual([]);
  });

  it('登記表裡沒有已不是已遷移資訊頁的項目', () => {
    const live = new Set(ROUTE_REGISTRY.filter((e) => e.template === 'info' && e.status === 'migrated').map((e) => e.route));
    expect(Object.keys(INFO_LAYOUT_COVERAGE).filter((r) => !live.has(r))).toEqual([]);
  });

  it('反例：新登記一個資訊頁卻沒登記量測，會被抓到', () => {
    const registry = [entry({ route: '/new/[id]' })];
    const problems = uncoveredInfoRoutes(registry, {}, reader({}));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/new/[id]');
  });

  it('反例：登記了，但那支測試沒有呼叫 infoLayoutProblems，會被抓到', () => {
    const registry = [entry({ route: '/new/[id]' })];
    const coverage = { '/new/[id]': { spec: 'e2e/flows/a.e2e.ts', marker: '/new/[id]' } };
    expect(uncoveredInfoRoutes(registry, coverage, reader({ 'e2e/flows/a.e2e.ts': "const ROUTE = '/new/[id]';" }))).toHaveLength(1);
  });

  it('反例：測試檔沒有提到這個路由，或檔案不存在，會被抓到', () => {
    const registry = [entry({ route: '/new/[id]' })];
    const coverage = { '/new/[id]': { spec: 'e2e/flows/a.e2e.ts', marker: '/new/[id]' } };
    expect(uncoveredInfoRoutes(registry, coverage, reader({ 'e2e/flows/a.e2e.ts': 'await infoLayoutProblems(page);' }))).toHaveLength(1);
    expect(uncoveredInfoRoutes(registry, coverage, reader({}))).toHaveLength(1);
  });

  it('量測有接上時通過；pending 與非資訊頁不要求', () => {
    const registry = [entry({ route: '/new/[id]' }), entry({ route: '/p/[id]', status: 'pending' }), entry({ route: '/l', template: 'list' })];
    const coverage = { '/new/[id]': { spec: 'e2e/flows/a.e2e.ts', marker: '/new/[id]' } };
    expect(uncoveredInfoRoutes(registry, coverage, reader({ 'e2e/flows/a.e2e.ts': "const R = '/new/[id]'; await infoLayoutProblems(page);" }))).toEqual([]);
  });
});
