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
  adminMenuFor,
  resolveIdentityNavKey,
  resolveNavKey,
  resolveNavLabel,
  resolveRegionName,
  resolveOwnerNavKey,
  shellFor,
} from './nav';
import { NAV_GROUP_LABEL, NAV_LABEL, backTo } from './nav/labels';

describe('resolveNavKey（側邊選單高亮）', () => {
  it('根路徑對應工作台', () => {
    expect(resolveNavKey('/')).toBe('workbench');
  });

  it('一級頁面對應各自的選單項', () => {
    expect(resolveNavKey('/properties')).toBe('properties');
    expect(resolveNavKey('/contracts')).toBe('contracts');
    // 設計不在選單內（#249），網址保留，所以沒有選單高亮
    expect(resolveNavKey('/design')).toBeNull();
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
  it('各身分共用的選單項目是八項，不含設計（#249）', () => {
    expect(NAV_ITEMS.map((i) => i.key)).toEqual([
      'workbench',
      'properties',
      'inquiries',
      'cases',
      'contracts',
      'requests',
      'payment-accounts',
      'notifications',
    ]);
    expect(NAV_ITEMS.map((i) => i.href)).toEqual([
      '/',
      '/properties',
      '/inquiries',
      '/cases',
      '/contracts',
      '/requests',
      '/payment-accounts',
      '/notifications',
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

  it('登錄物件頁屬於物件一級頁面，側邊選單高亮「物件」，頂部列左側顯示「物件」（#273）', () => {
    expect(resolveNavKey('/properties/new')).toBe('properties');
    expect(resolveRegionName('/properties/new')).toBe('物件');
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

describe('resolveNavLabel 與 resolveRegionName（頂部列的區域名稱，#249）', () => {
  it('一級頁面不顯示區域名稱，二級以下顯示上層的選單名稱', () => {
    expect(resolveRegionName('/')).toBe('');
    expect(resolveRegionName('/contracts')).toBe('');
    expect(resolveRegionName('/contracts/')).toBe('');
    expect(resolveRegionName('/contracts/new')).toBe('合約');
    expect(resolveRegionName('/contracts/42')).toBe('合約');
    expect(resolveRegionName('/properties/7/edit')).toBe('物件');
    expect(resolveRegionName('/registrations/01ABC')).toBe('物件');
    expect(resolveRegionName('/requests/proxy/new')).toBe('申請');
    expect(resolveRegionName('/inquiries')).toBe('');
    expect(resolveRegionName('/inquiries/01ABC')).toBe('詢問');
    expect(resolveRegionName('/desk/items/01ABC')).toBe('審核台');
  });

  it('設計頁沒有選單入口，仍有名稱；它是一級頁面所以頂部列不顯示', () => {
    expect(resolveNavLabel('/design')).toBe('設計');
    expect(resolveRegionName('/design')).toBe('');
  });

  it('成員頁在側邊選單底部，用後台殼層，高亮成員', () => {
    expect(resolveNavLabel(MEMBERS_HREF)).toBe('成員');
    expect(resolveRegionName(MEMBERS_HREF)).toBe('');
    expect(resolveNavKey(MEMBERS_HREF)).toBeNull();
    expect(resolveIdentityNavKey(MEMBERS_HREF)).toBe('members');
    expect(shellFor(MEMBERS_HREF)).toBe('admin');
  });

  it('不認得的路徑沒有名稱', () => {
    expect(resolveNavLabel('/nowhere')).toBe('');
    expect(resolveRegionName('/nowhere')).toBe('');
  });
});

describe('adminMenuFor（後台側邊選單，#203 的決定）', () => {
  const labels = (entries: readonly { label: string }[]) => entries.map((e) => e.label);

  it('業者：頂部是工作台、通知。中間一群「租賃業務」是物件、詢問、申請、合約、案件。底部是執業主體、我的證書、成員、收款帳戶', () => {
    const menu = adminMenuFor('practice');
    expect(labels(menu.top)).toEqual(['工作台', '通知']);
    expect(menu.groups.map((g) => g.title)).toEqual(['租賃業務']);
    expect(labels(menu.groups[0].items)).toEqual(['物件', '詢問', '申請', '合約', '案件']);
    expect(labels(menu.bottom)).toEqual(['執業主體', '我的證書', '成員', '收款帳戶']);
  });

  it('屋主：頂部多資產總覽排在最前面，中間同業者，底部只有成員與收款帳戶', () => {
    const menu = adminMenuFor('owner');
    expect(labels(menu.top)).toEqual(['資產總覽', '工作台', '通知']);
    expect(labels(menu.groups[0].items)).toEqual(['物件', '詢問', '申請', '合約', '案件']);
    expect(labels(menu.bottom)).toEqual(['成員', '收款帳戶']);
  });

  it('平台營運者：只有審核台，不分群', () => {
    const menu = adminMenuFor('operator');
    expect(labels(menu.top)).toEqual(['審核台']);
    expect(menu.groups).toEqual([]);
    expect(menu.bottom).toEqual([]);
  });

  it('個人身分與身分還沒載入：只有各身分共用的項目，沒有成員，也沒有身分專屬的入口', () => {
    for (const kind of ['party', null]) {
      const menu = adminMenuFor(kind);
      expect(labels(menu.top)).toEqual(['工作台', '通知']);
      expect(labels(menu.groups[0].items)).toEqual(['物件', '詢問', '申請', '合約', '案件']);
      expect(labels(menu.bottom)).toEqual(['收款帳戶']);
    }
  });

  it('每個項目連到自己的頁面，且成員連到 /settings/members', () => {
    const menu = adminMenuFor('practice');
    const all = [...menu.top, ...menu.groups.flatMap((g) => g.items), ...menu.bottom];
    expect(Object.fromEntries(all.map((e) => [e.label, e.href]))).toEqual({
      工作台: '/',
      通知: '/notifications',
      物件: '/properties',
      詢問: '/inquiries',
      申請: '/requests',
      合約: '/contracts',
      案件: '/cases',
      執業主體: '/practice',
      我的證書: '/practitioner',
      成員: '/settings/members',
      收款帳戶: '/payment-accounts',
    });
  });

  it('任何身分的選單都不含設計，也不含 /design', () => {
    for (const kind of ['practice', 'owner', 'operator', 'party', null]) {
      const menu = adminMenuFor(kind);
      const all = [...menu.top, ...menu.groups.flatMap((g) => g.items), ...menu.bottom];
      expect(all.map((e) => e.label)).not.toContain('設計');
      expect(all.map((e) => e.href)).not.toContain('/design');
    }
  });

  // K22：不綁特定選單內容。選單加減項目時，只要結構規則仍成立，這條不用改。
  it('每個身分的選單：有標題的群組各有 3 到 5 項，底部那一段沒有標題（K22）', () => {
    for (const kind of ['practice', 'owner', 'operator', 'party', null]) {
      const menu = adminMenuFor(kind);
      for (const group of menu.groups) {
        expect(group.title, `${String(kind)} 的群組要有標題`).toBeTruthy();
        expect(group.items.length, `${String(kind)} 的群組「${group.title}」項數`).toBeGreaterThanOrEqual(3);
        expect(group.items.length, `${String(kind)} 的群組「${group.title}」項數`).toBeLessThanOrEqual(5);
      }
      // 底部（設定那一段）是項目陣列，型別上沒有標題欄位。
      for (const entry of menu.bottom) expect(entry).not.toHaveProperty('title');
    }
  });

  // K25：不綁特定選單內容。同一個目的地在殼層只有一個常駐入口。
  it('每個身分的選單：沒有兩個項目連到同一個目的地（K25）', () => {
    for (const kind of ['practice', 'owner', 'operator', 'party', null]) {
      const menu = adminMenuFor(kind);
      const hrefs = [...menu.top, ...menu.groups.flatMap((g) => g.items), ...menu.bottom].map((e) => e.href);
      expect(new Set(hrefs).size, `${String(kind)} 的選單 href 不得重複：${hrefs.join(', ')}`).toBe(hrefs.length);
    }
  });

  it('群組標題與項目名稱都取自 labels.ts', () => {
    expect(NAV_GROUP_LABEL).toBe('租賃業務');
    expect(adminMenuFor('practice').groups[0].items.map((e) => e.label)).toEqual([
      NAV_LABEL.properties,
      NAV_LABEL.inquiries,
      NAV_LABEL.requests,
      NAV_LABEL.contracts,
      NAV_LABEL.cases,
    ]);
  });

  it('屋主端上方列的名稱與後台選單同名', () => {
    const menu = adminMenuFor('owner');
    const all = [...menu.top, ...menu.groups.flatMap((g) => g.items), ...menu.bottom];
    for (const item of OWNER_NAV_ITEMS) {
      expect(all.find((e) => e.href === item.href)?.label).toBe(item.label);
    }
  });
});

describe('backTo（返回連結的文字）', () => {
  it('「返回」加選單名稱', () => {
    expect(backTo(NAV_LABEL.contracts)).toBe('返回合約');
    expect(backTo(NAV_LABEL.requests)).toBe('返回申請');
    expect(backTo(NAV_LABEL.desk)).toBe('返回審核台');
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

describe('後台每一頁都屬於一個選單名稱（MIL-174、#249）', () => {
  it('找得到後台頁面', () => {
    expect(adminPagePaths()).toEqual(expect.arrayContaining(['/', '/contracts', '/desk', '/practice', '/practitioner', '/settings/members']));
  });

  it.each(adminPagePaths())('%s 有選單名稱', (pathname) => {
    expect(resolveNavLabel(pathname)).not.toBe('');
  });
});

describe('依身分出現的入口（MIL-109）', () => {
  it('執業主體組織看到「執業主體」，平台營運者看到「審核台」，屋主看到「資產總覽」，承租人沒有專屬入口', async () => {
    const { identityNavItems } = await import('./nav');
    expect(identityNavItems('practice').map((i) => [i.label, i.href])).toEqual([['成員', '/settings/members'], ['執業主體', '/practice']]);
    expect(identityNavItems('operator').map((i) => [i.label, i.href])).toEqual([['審核台', '/desk']]);
    // 屋主身分在後台多一個回到資產總覽的入口（MIL-268）。成員在側邊選單底部（#249）
    expect(identityNavItems('owner').map((i) => [i.label, i.href])).toEqual([['資產總覽', '/owner'], ['成員', '/settings/members']]);
    expect(identityNavItems('party')).toEqual([]);
    expect(identityNavItems(null)).toEqual([]);
  });

  it('子頁面沿用高亮與標題；只是前綴相同的路徑不算', async () => {
    const { resolveIdentityNavKey } = await import('./nav');
    expect(resolveIdentityNavKey('/desk')).toBe('desk');
    expect(resolveIdentityNavKey('/desk/items/01ABC')).toBe('desk');
    expect(resolveIdentityNavKey('/practice')).toBe('practice');
    expect(resolveIdentityNavKey('/desktop')).toBeNull();
    expect(resolveNavLabel('/desk/items/01ABC')).toBe('審核台');
    expect(resolveNavLabel('/practice')).toBe('執業主體');
  });
});
