import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { expect, test, type Page } from '@playwright/test';
import { seedInquiry, seedPublishedListing, seedVerifiedProperty, uniqueSuffix } from '../helpers/api';
import { frameViolations } from '../helpers/frame';
import { axeCounts, invisibleFocusCount, smallTouchTargetCount } from '../helpers/usability';
import { clickUntil } from '../helpers/ui';
import { waitForButtonOrReload } from '../helpers/wait-for-button';

// 可用性基準的渲染檢查（usability-baseline skill，第 1 層，前台與後台共用）。
// 每一頁量三件事：axe 的 WCAG 2.2 A 與 AA 違規（含 24px 的 target-size）、前台 44px 的觸控目標、Tab 走過時焦點看不到的次數。
// 後台頁另外量外框的捲動結構（frame: 開頭，對齊 Linear，docs/ui/linear-parity.md），基準是 0。
// 結果和 usability-baseline.json 比對：多於基準報錯（新增的違規），少於基準也報錯（改好了要把基準降下來）。
// 更新基準：USABILITY_UPDATE_BASELINE=1 npm run e2e -- e2e/flows/usability.e2e.ts，並在 PR 寫明原因。
// 新頁面加進下面的清單。

const BASELINE_FILE = path.join(__dirname, 'usability-baseline.json');

interface Target {
  /** 基準檔裡的名稱 */
  name: string;
  path: string | ((seeded: Seeded) => string);
  /** 觸控為主的畫面（前台）：另外量 44px 的觸控目標（front-site-ui C3）。後台的 24px 由 axe 的 target-size 檢查 */
  touch?: boolean;
  viewport?: { width: number; height: number };
  /** 不帶登入狀態 */
  anonymous?: boolean;
  /** 後台外框：量捲動結構 */
  frame?: boolean;
  /** 等這個名稱的按鈕出現才量。給頁面載入後才出現的內容用，例如地圖的租金標籤 */
  waitForButton?: string;
  /** 載入後點列表的這一列，量右側摘要開著的樣子。值是列的文字 */
  openRow?: RegExp;
}

/** 測試開頭建立的資料：一個通過核對的物件、一份草稿合約與它所屬的案件、一筆還沒約看屋的詢問 */
interface Seeded {
  propertyId: string;
  contractId: string;
  caseId: string;
  /** 有照片的刊登 */
  listingId: string;
  inquiryId: string;
}

const BACKOFFICE = { frame: true };

/** 建立一份草稿合約，回傳合約與它所屬的案件（建立合約的回應帶案件編號） */
async function seedDraftWithCase(page: Page, propertyId: string): Promise<{ contractId: string; caseId: string }> {
  const response = await page.request.post('/api/contracts', { data: { property_id: propertyId, case_kind: 'lease' } });
  if (!response.ok()) throw new Error(`建立合約草稿失敗：${response.status()} ${await response.text()}`);
  const { data } = (await response.json()) as { data: { id: string; case_id: string } };
  return { contractId: data.id, caseId: data.case_id };
}
const FRONT = { touch: true, viewport: { width: 390, height: 844 }, anonymous: true };

const TARGETS: Target[] = [
  { name: '登入', path: '/login', anonymous: true },
  { name: '工作台', path: '/', ...BACKOFFICE },
  // 讀資料庫的我的待辦（#910）：測試開頭建立的草稿案件與一筆新的詢問都在清單裡。
  // 案件的待辦點一下直接開到案件詳情（#874），所以摘要用不是案件的待辦（詢問）量
  { name: '我的待辦', path: '/?ui=next', ...BACKOFFICE },
  { name: '我的待辦的摘要', path: '/?ui=next', ...BACKOFFICE, openRow: /回覆詢問/ },
  // 示範資料的我的待辦（帶 account）：八個示範帳號的驗收用，仍要量
  { name: '我的待辦（示範資料）', path: '/?ui=next&account=a.pm1@example.com', ...BACKOFFICE },
  { name: '我的待辦的摘要（示範資料）', path: '/?ui=next&account=a.pm1@example.com', ...BACKOFFICE, openRow: /回應報修/ },
  { name: '新版案件列表', path: '/cases?ui=next', ...BACKOFFICE },
  { name: '新版案件列表的摘要', path: '/cases?ui=next', ...BACKOFFICE, openRow: /E2E 可用性/ },
  { name: '新版案件詳情', path: '/cases/L-05c?ui=next', ...BACKOFFICE },
  // 網址是資料庫的案件編號時讀真實資料（#913）
  { name: '新版案件詳情（真實案件）', path: (s) => `/cases/${s.caseId}?ui=next`, ...BACKOFFICE },
  { name: '新版文件頁', path: '/contracts/L-05b?ui=next', ...BACKOFFICE },
  { name: '新版附件一現況確認書', path: '/contracts/P-03/attachments/condition?ui=next', ...BACKOFFICE },
  { name: '新版附件一現況確認書（送簽後）', path: '/contracts/P-04/attachments/condition?ui=next', ...BACKOFFICE },
  { name: '新版附件三修繕費用確認書', path: '/contracts/P-03/attachments/repair?ui=next', ...BACKOFFICE },
  { name: '新版附件三修繕費用確認書（送簽後）', path: '/contracts/P-04/attachments/repair?ui=next', ...BACKOFFICE },
  // 資料庫的合約（#914）：網址是合約的 ID，草稿沒有簽署人
  { name: '新版文件頁（資料庫）', path: (s) => `/contracts/${s.contractId}?ui=next`, ...BACKOFFICE },
  // 帶示範帳號是示範資料（第二批資料還沒寫進資料庫，#912）；不帶是資料庫的資料
  { name: '新版資產列表', path: '/properties?ui=next&account=lin%40example.com', ...BACKOFFICE },
  { name: '新版資產列表（資料庫）', path: '/properties?ui=next', ...BACKOFFICE },
  { name: '新版資產詳情', path: '/properties/RE-05?ui=next', ...BACKOFFICE },
  { name: '新版資產詳情的案件分頁', path: '/properties/RE-05?ui=next&tab=cases', ...BACKOFFICE },
  // 網址的編號是物件的營運資料編號時讀資料庫（#915）
  { name: '新版資產詳情（資料庫）', path: (s) => `/properties/${s.propertyId}?ui=next`, ...BACKOFFICE },
  { name: '新版資產詳情（資料庫）的案件分頁', path: (s) => `/properties/${s.propertyId}?ui=next&tab=cases`, ...BACKOFFICE },
  { name: '新版資產列表的摘要', path: '/properties?ui=next&account=lin%40example.com', ...BACKOFFICE, openRow: /^臺北市大安區和平東路二段/ },
  { name: '新版資產列表的摘要（資料庫）', path: '/properties?ui=next', ...BACKOFFICE, openRow: /^台北市大安區和平東路二段 100 號 3 樓/ },
  // 屋主端殼層（OwnerShell）不是後台外框，不量外框的捲動結構
  { name: '新版資產總覽', path: '/owner?ui=next' },
  { name: '新版資產總覽（示範資料）', path: '/owner?ui=next&account=lin%40example.com' },
  { name: '物件', path: '/properties', ...BACKOFFICE },
  { name: '物件詳情', path: (s) => `/properties/${s.propertyId}`, ...BACKOFFICE },
  { name: '新增物件', path: '/properties/new', ...BACKOFFICE },
  { name: '建立合約', path: (s) => `/contracts/new?property=${s.propertyId}&kind=lease`, ...BACKOFFICE },
  { name: '編輯合約', path: (s) => `/contracts/${s.contractId}/edit`, ...BACKOFFICE },
  { name: '合約詳情', path: (s) => `/contracts/${s.contractId}`, ...BACKOFFICE },
  { name: '案件詳情', path: (s) => `/cases/${s.caseId}`, ...BACKOFFICE },
  { name: '合約', path: '/contracts', ...BACKOFFICE },
  { name: '案件', path: '/cases', ...BACKOFFICE },
  { name: '詢問', path: '/inquiries', ...BACKOFFICE },
  { name: '詢問詳情', path: (s) => `/inquiries/${s.inquiryId}`, ...BACKOFFICE },
  { name: '通知', path: '/notifications', ...BACKOFFICE },
  { name: '成員', path: '/settings/members', ...BACKOFFICE },
  { name: '前台首頁', path: '/rent', ...FRONT },
  { name: '前台搜尋', path: '/rent/search', ...FRONT, waitForButton: 'NT$ 18,000' },
  { name: '前台搜尋（桌機）', path: '/rent/search', ...FRONT, viewport: { width: 1440, height: 900 }, waitForButton: 'NT$ 18,000' },
  { name: '前台租屋頁', path: (s) => `/rent/listings/${s.listingId}`, ...FRONT },
  { name: '前台租屋頁（桌機）', path: (s) => `/rent/listings/${s.listingId}`, ...FRONT, viewport: { width: 1440, height: 900 } },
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

// next dev 的已用堆積超過上限的 80% 時會自行重啟（next/dist/server/lib/start-server.js）。
// 重啟當下的請求收到空回應或連線重設，也可能一直沒有回應，直到整個測試逾時（#834）。
// 這是開發伺服器的行為，不是頁面的錯，所以對這三種情況重試一次：空回應與連線錯誤，以及 goto 逾時。
// goto 逾時取 90 秒：正常首次編譯最慢約數十秒。第二次仍失敗，就讓測試失敗並寫出網址。其他錯誤直接丟出。
const GOTO_TIMEOUT_MS = 90_000;
const DEV_RESTART_ERRORS = /ERR_EMPTY_RESPONSE|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|Timeout \d+ms exceeded/;

async function gotoSurvivingDevRestart(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { timeout: GOTO_TIMEOUT_MS });
  } catch (e) {
    if (!DEV_RESTART_ERRORS.test(String(e))) throw e;
    await page.waitForTimeout(3000);
    try {
      await page.goto(url, { timeout: GOTO_TIMEOUT_MS });
    } catch (second) {
      throw new Error(`開啟 ${url} 失敗：重試一次後仍沒有回應或連線失敗（${GOTO_TIMEOUT_MS / 1000} 秒逾時）。${String(second)}`);
    }
  }
}

async function measure(page: Page, target: Target, seeded: Seeded): Promise<Record<string, number>> {
  if (target.viewport) await page.setViewportSize(target.viewport);
  const load = async () => {
    await gotoSurvivingDevRestart(page, typeof target.path === 'string' ? target.path : target.path(seeded));
    await page.waitForLoadState('networkidle');
  };
  await load();
  if (target.waitForButton) await waitForButtonOrReload(page, { pageName: target.name, button: target.waitForButton, reload: load });
  if (target.openRow) {
    const row = page.getByRole('button', { name: target.openRow });
    const panel = page.getByRole('dialog');
    await clickUntil(row, panel);
    // 摘要淡入時文字半透明，對比會量到中途的值。等動畫結束才量
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    // 清單保持可見：摘要開著時，點的那一列還在畫面上
    await expect(row).toBeVisible();
  }
  const counts: Record<string, number> = await axeCounts(page);
  if (target.touch) {
    const small = await smallTouchTargetCount(page);
    if (small > 0) counts['touch-target-under-44px'] = small;
  }
  if (target.frame) Object.assign(counts, await frameViolations(page));
  const focus = await invisibleFocusCount(page);
  if (focus > 0) counts['focus-not-visible'] = focus;
  return counts;
}

test('可用性基準：WCAG 2.2 AA、點擊目標、焦點可見', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const property = await seedVerifiedProperty(page, browser, `E2E 可用性 ${uniqueSuffix()}`);
  const draft = await seedDraftWithCase(page, property.id);

  // 刊登掛在另一個物件，物件詳情量的仍然是沒有刊登的樣子
  // 地址不同於上一個物件：資產列表的摘要靠地址找列（#912）
  const listed = await seedVerifiedProperty(page, browser, `E2E 找租屋 ${uniqueSuffix()}`, '台北市大安區和平東路二段 101 號 3 樓');
  const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#8aa' } }).png().toBuffer();
  const listingId = await seedPublishedListing(page, listed.id, [photo, photo, photo]);
  const seeded: Seeded = { propertyId: property.id, ...draft, listingId, inquiryId: await seedInquiry(page, listingId) };

  const actual: Counts = {};
  for (const target of TARGETS) {
    if (target.anonymous) {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
      const anon = await context.newPage();
      await stubMapTiles(anon);
      actual[target.name] = await measure(anon, target, seeded);
      await context.close();
    } else {
      await page.setViewportSize({ width: 1440, height: 900 });
      actual[target.name] = await measure(page, target, seeded);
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
