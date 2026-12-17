import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { seedPublishedListing, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';
import { axeCounts, invisibleFocusCount, smallTouchTargetCount } from '../helpers/usability';

// 可用性基準的渲染檢查（usability-baseline skill，第 1 層，前台與後台共用）。
// 每一頁量三件事：axe 的 WCAG 2.2 A 與 AA 違規（含 24px 的 target-size）、前台 44px 的觸控目標、Tab 走過時焦點看不到的次數。
// 結果和 usability-baseline.json 比對：多於基準報錯（新增的違規），少於基準也報錯（改好了要把基準降下來）。
// 更新基準：USABILITY_UPDATE_BASELINE=1 npm run e2e -- e2e/flows/usability.e2e.ts，並在 PR 寫明原因。
// 新頁面加進下面的清單。

const BASELINE_FILE = path.join(__dirname, 'usability-baseline.json');

interface Target {
  /** 基準檔裡的名稱 */
  name: string;
  path: string | ((propertyId: string) => string);
  /** 觸控為主的畫面（前台）：另外量 44px 的觸控目標（front-site-ui C3）。後台的 24px 由 axe 的 target-size 檢查 */
  touch?: boolean;
  viewport?: { width: number; height: number };
  /** 不帶登入狀態 */
  anonymous?: boolean;
  /** 等這個名稱的按鈕出現才量。給頁面載入後才出現的內容用，例如地圖的租金標籤 */
  waitForButton?: string;
}

const BACKOFFICE = {};
const FRONT = { touch: true, viewport: { width: 390, height: 844 }, anonymous: true };

const TARGETS: Target[] = [
  { name: '登入', path: '/login', ...BACKOFFICE, anonymous: true },
  { name: '工作台', path: '/', ...BACKOFFICE },
  { name: '物件', path: '/properties', ...BACKOFFICE },
  { name: '物件（新版）', path: '/properties?ui=next', ...BACKOFFICE },
  { name: '物件詳情', path: (id) => `/properties/${id}`, ...BACKOFFICE },
  { name: '新增物件', path: '/properties/new', ...BACKOFFICE },
  { name: '合約', path: '/contracts', ...BACKOFFICE },
  { name: '案件', path: '/cases', ...BACKOFFICE },
  { name: '通知', path: '/notifications', ...BACKOFFICE },
  { name: '成員', path: '/settings/members', ...BACKOFFICE },
  { name: '前台首頁', path: '/rent', ...FRONT },
  { name: '前台搜尋', path: '/rent/search', ...FRONT, waitForButton: 'NT$ 18,000' },
  { name: '前台搜尋（桌機）', path: '/rent/search', ...FRONT, viewport: { width: 1440, height: 900 }, waitForButton: 'NT$ 18,000' },
];

/** 地圖的圖資改成空的，結果才不受外部服務影響。標籤、按鈕與說明都是頁面自己的元素，照常量得到。 */
async function stubMapTiles(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().endsWith('/planet')
      ? route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/empty/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> 資料來自 <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' } })
      : route.fulfill({ body: '' }),
  );
}

type Counts = Record<string, Record<string, number>>;

async function measure(page: Page, target: Target, propertyId: string): Promise<Record<string, number>> {
  if (target.viewport) await page.setViewportSize(target.viewport);
  await page.goto(typeof target.path === 'string' ? target.path : target.path(propertyId));
  await page.waitForLoadState('networkidle');
  if (target.waitForButton) await page.getByRole('button', { name: target.waitForButton }).waitFor();
  const counts: Record<string, number> = await axeCounts(page);
  if (target.touch) {
    const small = await smallTouchTargetCount(page);
    if (small > 0) counts['touch-target-under-44px'] = small;
  }
  const focus = await invisibleFocusCount(page);
  if (focus > 0) counts['focus-not-visible'] = focus;
  return counts;
}

test('可用性基準：WCAG 2.2 AA、點擊目標、焦點可見', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const property = await seedVerifiedProperty(page, browser, `E2E 可用性 ${uniqueSuffix()}`);

  // 刊登掛在另一個物件，物件詳情量的仍然是沒有刊登的樣子
  const listed = await seedVerifiedProperty(page, browser, `E2E 找租屋 ${uniqueSuffix()}`);
  await seedPublishedListing(page, listed.id);

  const actual: Counts = {};
  for (const target of TARGETS) {
    if (target.anonymous) {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
      const anon = await context.newPage();
      await stubMapTiles(anon);
      actual[target.name] = await measure(anon, target, property.id);
      await context.close();
    } else {
      await page.setViewportSize({ width: 1440, height: 900 });
      actual[target.name] = await measure(page, target, property.id);
    }
  }

  if (process.env.USABILITY_UPDATE_BASELINE) {
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }

  const baseline: Counts = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  const diffs: string[] = [];
  for (const target of TARGETS) {
    const now = actual[target.name] ?? {};
    const before = baseline[target.name] ?? {};
    for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
      const a = now[key] ?? 0;
      const b = before[key] ?? 0;
      if (a > b) diffs.push(`${target.name}：${key} 從 ${b} 增加到 ${a}，請修正（見 usability-baseline 的 checklist）`);
      if (a < b) diffs.push(`${target.name}：${key} 從 ${b} 降到 ${a}，請把基準降下來`);
    }
  }
  expect(diffs, diffs.join('\n')).toEqual([]);
});
