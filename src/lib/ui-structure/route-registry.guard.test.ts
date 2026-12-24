import { describe, expect, it } from 'vitest';
import { PENDING_LIMIT, ROUTE_REGISTRY, TEMPLATE_TAGS, diffRegistry, migratedSources, pendingLimitProblems, templateProblems } from './route-registry.mjs';
import { listFiles, readRepoFile, stripComments } from './source-scan';

// G6（#1130、#1128 第四節）：每個後台路由都在登記表，已遷移的主元件真的用了登記的版型。
// 登記表在 route-registry.mjs。漏登記的新頁面讓這支測試失敗。

const pages = () => listFiles('src/app', (p) => p.endsWith('/page.tsx'));
const entry = (over: Partial<(typeof ROUTE_REGISTRY)[number]>) => ({ route: '/x', page: 'src/app/x/page.tsx', mains: ['src/components/X.tsx'], template: 'list' as const, status: 'migrated' as const, kind: '列表', ...over });

describe('G6 路由版型登記表', () => {
  it('每個後台 page.tsx 都登記，登記的檔案都存在', () => {
    const { missing, stale } = diffRegistry(pages(), ROUTE_REGISTRY);
    expect(missing, `G6：這些頁面沒有登記版型：${missing.join('、')}。改法：在 src/lib/ui-structure/route-registry.mjs 加一筆。`).toEqual([]);
    expect(stale, `G6：登記表有對不到頁面的項目：${stale.join('、')}`).toEqual([]);
  });

  it('路由與頁面檔都不重複', () => {
    const routes = ROUTE_REGISTRY.map((e) => e.route);
    expect(routes.filter((r, i) => routes.indexOf(r) !== i)).toEqual([]);
    const files = ROUTE_REGISTRY.map((e) => e.page);
    expect(files.filter((r, i) => files.indexOf(r) !== i)).toEqual([]);
  });

  it('主元件的檔案都存在', () => {
    const all = new Set([...listFiles('src/components', (p) => p.endsWith('.tsx'))]);
    const missing = ROUTE_REGISTRY.flatMap((e) => e.mains).filter((m) => !all.has(m));
    expect(missing).toEqual([]);
  });

  it('不適用的路由都寫了理由', () => {
    const bad = ROUTE_REGISTRY.filter((e) => e.template === 'n/a' && !e.reason).map((e) => e.route);
    expect(bad).toEqual([]);
  });

  it('已遷移的路由，主元件用了登記的版型', () => {
    const problems = ROUTE_REGISTRY.flatMap((e) => templateProblems(e, (p) => stripComments(readRepoFile(p))));
    expect(problems, `G6：${problems.join('；')}`).toEqual([]);
  });

  it('審核台列表已遷移成列表版型（#1130）', () => {
    const desk = ROUTE_REGISTRY.find((e) => e.route === '/desk');
    expect(desk).toMatchObject({ template: 'list', status: 'migrated', mains: ['src/components/DeskQueue.tsx'] });
    expect(migratedSources()).toContain('src/app/desk/(list)/page.tsx');
  });

  it('案件列表的目標版型是官方外觀的列表（#1392）；畫面上的字登記進文案檢查之前維持 pending', () => {
    const cases = ROUTE_REGISTRY.find((e) => e.route === '/cases');
    expect(cases).toMatchObject({ template: 'official-list', status: 'pending', mains: ['src/components/case-list/CaseListPage.tsx'] });
    expect(TEMPLATE_TAGS['official-list']).toBe('DashboardListTemplate');
    expect(templateProblems({ ...cases!, status: 'migrated' }, (p) => stripComments(readRepoFile(p)))).toEqual([]);
  });

  it('案件詳情的目標版型是官方外觀的詳情（#1394）；畫面上的字登記進文案檢查之前維持 pending', () => {
    const detail = ROUTE_REGISTRY.find((e) => e.route === '/cases/[id]');
    expect(detail).toMatchObject({ template: 'official-detail', status: 'pending', mains: ['src/components/case-detail/CaseDetailNext.tsx'] });
    expect(TEMPLATE_TAGS['official-detail']).toBe('DashboardDetailTemplate');
    expect(templateProblems({ ...detail!, status: 'migrated' }, (p) => stripComments(readRepoFile(p)))).toEqual([]);
  });

  it('共有人同意書核對已遷移成資訊頁版型（#1131）', () => {
    const consent = ROUTE_REGISTRY.find((e) => e.route === '/desk/co-owner-consents/[id]');
    expect(consent).toMatchObject({ template: 'info', status: 'migrated', mains: ['src/components/CoOwnerConsentReviewPanel.tsx'] });
    expect(migratedSources()).toContain('src/app/desk/co-owner-consents/[id]/page.tsx');
  });

  it('待遷移的頁面數只減不增：等於 PENDING_LIMIT（#1132）', () => {
    const problems = pendingLimitProblems(ROUTE_REGISTRY, PENDING_LIMIT);
    expect(problems, `G6：${problems.join('；')}`).toEqual([]);
  });

  describe('判斷：抓得到該抓的', () => {
    it('待遷移多於上限時失敗，訊息寫「新頁面必須直接用版型」', () => {
      const registry = [entry({ status: 'pending' }), entry({ route: '/y', page: 'src/app/y/page.tsx', status: 'pending' })];
      const problems = pendingLimitProblems(registry, 1);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('新頁面必須直接用版型');
    });

    it('待遷移少於上限而上限沒降時失敗，訊息寫要改成多少', () => {
      const registry = [entry({ status: 'pending' }), entry({ route: '/y', page: 'src/app/y/page.tsx', status: 'migrated' })];
      const problems = pendingLimitProblems(registry, 3);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('PENDING_LIMIT 改成 1');
    });

    it('待遷移剛好等於上限時通過；已遷移的不算', () => {
      const registry = [entry({ status: 'pending' }), entry({ route: '/y', page: 'src/app/y/page.tsx', status: 'migrated' })];
      expect(pendingLimitProblems(registry, 1)).toEqual([]);
    });

    it('漏登記的頁面與過期的項目都回報', () => {
      const registry = [entry({ page: 'src/app/a/page.tsx' }), entry({ route: '/old', page: 'src/app/old/page.tsx' })];
      const diff = diffRegistry(['src/app/a/page.tsx', 'src/app/new/page.tsx', 'src/app/rent/page.tsx'], registry);
      expect(diff).toEqual({ missing: ['src/app/new/page.tsx'], stale: ['src/app/old/page.tsx'] });
    });

    it('主元件沒有用登記的版型時失敗', () => {
      const source = (p: string) => (p.endsWith('A.tsx') ? `<${TEMPLATE_TAGS.list} title="a" />` : '<div />');
      expect(templateProblems(entry({ mains: ['A.tsx'] }), source)).toEqual([]);
      expect(templateProblems(entry({ mains: ['B.tsx'] }), source)).toHaveLength(1);
      expect(templateProblems(entry({ template: 'info', mains: ['A.tsx'] }), source)).toHaveLength(1);
    });

    it('已遷移卻沒有主元件、不適用卻沒有理由時失敗；待遷移不檢查', () => {
      expect(templateProblems(entry({ mains: [] }), () => '')).toHaveLength(1);
      expect(templateProblems(entry({ template: 'n/a', status: 'pending' }), () => '')).toHaveLength(1);
      expect(templateProblems(entry({ template: 'n/a', reason: '重導' }), () => '')).toEqual([]);
      expect(templateProblems(entry({ status: 'pending', mains: ['B.tsx'] }), () => '<div />')).toEqual([]);
    });
  });
});
