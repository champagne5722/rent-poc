import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAuthScreen } from './auth/auth-screens';
import {
  NAV_ITEMS,
  CREATE_CONTRACT_HREF,
  MEMBERS_HREF,
  OWNER_NAV_ITEMS,
  OWNER_ROOT_HREF,
  resolveIdentityNavKey,
  resolveNavKey,
  resolvePageTitle,
  resolveOwnerNavKey,
  shellFor,
} from './nav';

describe('resolveNavKey（側邊選單高亮）', () => {
  it('根路徑對應工作台', () => {
    expect(resolveNavKey('/')).toBe('workbench');
  });

  it('一級頁面對應各自的選單項', () => {
    expect(resolveNavKey('/properties')).toBe('properties');
    expect(resolveNavKey('/contracts')).toBe('contracts');
    expect(resolveNavKey('/design')).toBe('design');
  });

  it('子頁面沿用一級頁面的高亮', () => {
    expect(resolveNavKey('/contracts/42')).toBe('contracts');
    expect(resolveNavKey('/properties/7/edit')).toBe('properties');
  });

  it('登錄申請詳情歸在物件（MIL-221）', () => {
    expect(resolveNavKey('/registrations/01ABC')).toBe('properties');
  });

  it('尾端斜線不影響判斷', () => {
    expect(resolveNavKey('/contracts/')).toBe('contracts');
  });

  it('只是前綴相同的路徑不算命中', () => {
    expect(resolveNavKey('/contracts-archive')).toBeNull();
  });

  it('未知路徑不高亮任何選單項', () => {
    expect(resolveNavKey('/whatever')).toBeNull();
  });
});

describe('殼層導覽定義', () => {
  it('選單是工作台、物件、案件、合約、申請、收款帳戶、移交、通知、設計九項', () => {
    expect(NAV_ITEMS.map((i) => i.key)).toEqual([
      'workbench',
      'properties',
      'cases',
      'contracts',
      'requests',
      'payment-accounts',
      'notifications',
      'design',
    ]);
    expect(NAV_ITEMS.map((i) => i.href)).toEqual([
      '/',
      '/properties',
      '/cases',
      '/contracts',
      '/requests',
      '/payment-accounts',
      '/notifications',
      '/design',
    ]);
  });

  it('每個選單項的 href 都會高亮自己', () => {
    for (const item of NAV_ITEMS) {
      expect(resolveNavKey(item.href)).toBe(item.key);
    }
  });

  it('常駐建約 CTA 指向物件列表，案件從物件往下建立', () => {
    expect(CREATE_CONTRACT_HREF).toBe('/properties');
    expect(resolveNavKey(CREATE_CONTRACT_HREF)).toBe('properties');
  });

  it('建約 wizard 與草稿續編屬於合約一級頁面', () => {
    expect(resolveNavKey('/contracts/new')).toBe('contracts');
    expect(resolveNavKey('/contracts/42/edit')).toBe('contracts');
  });
});

describe('shellFor（依路徑選殼層）', () => {
  it.each([
    ['/owner', 'owner'],
    ['/owner/', 'owner'],
    ['/tenant', 'tenant'],
    ['/tenant/', 'tenant'],
    ['/tenant/cases/01ABC', 'tenant'],
    ['/tenants', 'admin'],
    ['/contracts/tenant', 'admin'],
    ['/api/tenant/cases', 'admin'],
    ['/', 'admin'],
    ['/contracts', 'admin'],
    ['/contracts/new', 'admin'],
    ['/properties/7/edit', 'admin'],
    ['/design', 'admin'],
    ['/owners', 'admin'],
    ['/ownerx/1', 'admin'],
    ['/contracts/owner', 'admin'],
  ] as const)('%s 用 %s 殼層', (pathname, shell) => {
    expect(shellFor(pathname)).toBe(shell);
  });
});

describe('resolveOwnerNavKey（屋主端選單高亮）', () => {
  it.each([
    ['/owner', 'overview'],
    ['/owner/', 'overview'],
    ['/owner/cases/01ABC', 'cases'],
    ['/owner/unknown', null],
    ['/properties', 'properties'],
    ['/requests/01ABC', 'requests'],
    ['/notifications', 'notifications'],
  ] as const)('%s 高亮 %s', (pathname, key) => {
    expect(resolveOwnerNavKey(pathname)).toBe(key);
  });

  it('屋主端選單依序是資產總覽、物件、案件、申請、通知，連到屋主有權限的頁面（MIL-268）', () => {
    expect(OWNER_NAV_ITEMS.map((i) => [i.label, i.href])).toEqual([
      ['資產總覽', '/owner'],
      ['物件', '/properties'],
      ['案件', '/cases'],
      ['申請', '/requests'],
      ['通知', '/notifications'],
    ]);
  });

  it('屋主端選單沒有建立合約，也沒有業者專屬的頁面', () => {
    expect(OWNER_NAV_ITEMS.some((i) => i.label.includes('建立合約'))).toBe(false);
    const operatorOnlyHrefs = ['/contracts', '/desk', '/practice', '/practitioner', '/payment-accounts', '/design'];
    for (const item of OWNER_NAV_ITEMS) expect(operatorOnlyHrefs).not.toContain(item.href);
  });

  it('屋主端的選單項目在後台也有同名同址的項目，確保連得到的頁面真的存在', () => {
    for (const item of OWNER_NAV_ITEMS) {
      if (item.href === OWNER_ROOT_HREF) continue;
      expect(NAV_ITEMS.find((a) => a.href === item.href)?.label).toBe(item.label);
    }
  });

  it('屋主端的選單項目不重複', () => {
    expect(new Set(OWNER_NAV_ITEMS.map((i) => i.key)).size).toBe(OWNER_NAV_ITEMS.length);
    expect(new Set(OWNER_NAV_ITEMS.map((i) => i.href)).size).toBe(OWNER_NAV_ITEMS.length);
  });
});

describe('resolvePageTitle（後台 header 標題，MIL-106）', () => {
  it('一級頁面用選單標籤', () => {
    expect(resolvePageTitle('/')).toBe('工作台');
    expect(resolvePageTitle('/contracts/new')).toBe('合約');
  });

  it('成員管理頁不在選單內，另有標題，且用後台殼層', () => {
    expect(resolvePageTitle(MEMBERS_HREF)).toBe('成員管理');
    expect(resolveNavKey(MEMBERS_HREF)).toBeNull();
    // 成員入口只留頂部列的按鈕（MIL-268），側邊選單沒有「成員管理」，所以這一頁沒有選單高亮
    expect(resolveIdentityNavKey(MEMBERS_HREF)).toBeNull();
    expect(shellFor(MEMBERS_HREF)).toBe('admin');
  });

  it('不認得的路徑沒有標題', () => {
    expect(resolvePageTitle('/nowhere')).toBe('');
  });
});

// 頂部列左側顯示區域名稱（MIL-173、MIL-174）。後台殼層底下的每一頁都要有名稱，不能留空。
// 路徑從 src/app 的 page.tsx 推出來，新增頁面時不用回來改測試。
function adminPagePaths(): string[] {
  const root = join(process.cwd(), 'src/app');
  const paths: string[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      // 路由群組 (list) 不進網址；動態區段 [id] 換成範例值
      const name = entry.name;
      const next = name.startsWith('(') ? segments : [...segments, name.startsWith('[') ? 'x' : name];
      if (existsSync(join(dir, name, 'page.tsx'))) paths.push(`/${next.join('/')}`);
      walk(join(dir, name), next);
    }
  };
  if (existsSync(join(root, 'page.tsx'))) paths.push('/');
  walk(root, []);
  // /request/x 是申請連結頁（MIL-206），/confirm/x 是紙本簽署的確認頁（MIL-250），/proxy-confirm/x 是代辦申請的確認頁（MIL-258）：登入前的獨立頁面，不套後台殼層，所以沒有區域名稱
  return paths.filter((p) => !p.startsWith('/api') && !p.startsWith('/demo') && !p.startsWith('/request/') && !p.startsWith('/confirm/') && !p.startsWith('/proxy-confirm/') && !isAuthScreen(p) && shellFor(p) === 'admin');
}

describe('後台每一頁都有頂部列的區域名稱（MIL-174）', () => {
  it('找得到後台頁面', () => {
    expect(adminPagePaths()).toEqual(expect.arrayContaining(['/', '/contracts', '/desk', '/practice', '/practitioner', '/settings/members']));
  });

  it.each(adminPagePaths())('%s 有區域名稱', (pathname) => {
    expect(resolvePageTitle(pathname)).not.toBe('');
  });
});

describe('依身分出現的入口（MIL-109）', () => {
  it('執業主體組織看到「執業主體」，平台營運者看到「審核台」，屋主看到「資產總覽」，承租人沒有專屬入口', async () => {
    const { identityNavItems } = await import('./nav');
    expect(identityNavItems('practice').map((i) => [i.label, i.href])).toEqual([['執業主體', '/practice']]);
    expect(identityNavItems('operator').map((i) => [i.label, i.href])).toEqual([['審核台', '/desk']]);
    // 屋主身分在後台多一個回到資產總覽的入口（MIL-268）。成員管理只留頂部列的按鈕
    expect(identityNavItems('owner').map((i) => [i.label, i.href])).toEqual([['資產總覽', '/owner']]);
    expect(identityNavItems('party')).toEqual([]);
    expect(identityNavItems(null)).toEqual([]);
  });

  it('子頁面沿用高亮與標題；只是前綴相同的路徑不算', async () => {
    const { resolveIdentityNavKey } = await import('./nav');
    expect(resolveIdentityNavKey('/desk')).toBe('desk');
    expect(resolveIdentityNavKey('/desk/items/01ABC')).toBe('desk');
    expect(resolveIdentityNavKey('/practice')).toBe('practice');
    expect(resolveIdentityNavKey('/desktop')).toBeNull();
    expect(resolvePageTitle('/desk/items/01ABC')).toBe('審核台');
    expect(resolvePageTitle('/practice')).toBe('執業主體');
  });
});
