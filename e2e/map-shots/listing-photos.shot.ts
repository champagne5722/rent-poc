import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { LISTINGS } from '../../src/lib/demo-seed/mock-data/listings';
import { adminStepProblem } from '../../scripts/ci/map-shots-core.mjs';
import { signIn } from '../baseline/session';
import { clickUntil } from '../helpers/ui';
import { BASE_URL, DESKTOP, EMPTY_STORAGE, MOBILE, expectMapReady, resetScroll, saveShot, settleImages, trackRequests, writeNote, type Variant } from './shot-kit';

// 示範租屋的實景照片截圖（#1327）：前台找租屋列表、前台租屋頁（電腦版與手機版），後台刊登照片區（電腦版：上傳前、上傳後、換封面後、移除後）。
// 資料是 run-e2e.sh map-shots 灌進資料庫的示範種子，不連示範站。每張圖上方都有「測試環境，示範資料」色帶，產品畫面一個字都沒改。
// 順序固定：前台先拍（看到的是種子原樣），最後才輪到後台改照片，所以三組測試必須在同一個檔案、依序執行（serial）。
//
// 前台兩組沒有登入：context 都帶空的登入狀態。後台用示範種子裡 LS-01 刊登者（屋主 OW-LIN 的管理員）的帳號登入，走 email 驗證碼，
// 登入頁與驗證碼頁不截圖，驗證碼不印、不存。專案設定沒有 trace，所以流程不留紀錄。
// 截圖前確認頁面上每一張看得見的照片都載到內容並解碼成功（scripts/ci/map-shots-core.mjs 的 imageProblem），載不到就讓測試失敗，不留圖。

const LISTER_EMAIL = 'lin@example.com';
const SHOWN = LISTINGS.find((l) => l.code === 'LS-01');
if (!SHOWN) throw new Error('示範種子沒有 LS-01');
/** 前台列表上的卡片數：公開的示範刊登（LS-01 到 LS-05，都有實景照片）。 */
const PUBLIC_COUNT = LISTINGS.filter((l) => l.status === 'public').length;
/** 後台上傳用的照片：repo 內的示範照片，不用純色測試圖。 */
const UPLOAD_FILE = 'assets/demo-listing-photos/ls-03-3.jpg';

test.describe.configure({ mode: 'serial' });

/** 租屋頁桌機露出幾張（PhotoGallery.tsx 的 desktopLayout）；手機全部都露出。 */
const shownOnListingPage = (total: number, mobile: boolean) => (mobile ? total : total === 1 ? 1 : total === 2 ? 2 : total < 5 ? 3 : 5);

async function openPublic(browser: Browser, variant: Variant): Promise<Page> {
  const context = await browser.newContext({ ...variant.options, storageState: EMPTY_STORAGE, baseURL: BASE_URL });
  return context.newPage();
}

for (const variant of [DESKTOP, MOBILE]) {
  test(`前台找租屋列表與租屋頁的照片截圖：${variant.name}`, async ({ browser }) => {
    test.setTimeout(240_000);
    expect(PUBLIC_COUNT, '示範種子的公開刊登必須是 5 筆').toBe(5);
    const page = await openPublic(browser, variant);
    const scale = variant.options.deviceScaleFactor ?? 1;
    try {
      const requests = trackRequests(page);

      // 1. 找租屋列表：所有公開刊登的卡片都有封面照片
      await page.goto('/rent/search', { waitUntil: 'load' });
      const list = page.getByRole('region', { name: '租屋列表' });
      if (variant.mobile) {
        // 手機的列表是蓋在地圖上的面板，一開始只有一半高度。按一下把手展開成整頁列表
        await clickUntil(page.getByRole('button', { name: /間租屋可以詢問/ }), page.getByRole('button', { name: '看地圖' }));
        // 面板上移的動畫 250 毫秒，等它停下來再量
        await page.waitForTimeout(600);
      } else {
        await expectMapReady(page, requests);
      }
      const cards = list.locator('a[href^="/rent/listings/"]');
      await expect(cards).toHaveCount(PUBLIC_COUNT);
      const listPhotos = await settleImages(list, PUBLIC_COUNT, `列表（${variant.name}）`);
      await resetScroll(page);
      const href = await cards.filter({ hasText: SHOWN.title }).first().getAttribute('href');
      if (!href) throw new Error(`列表上找不到「${SHOWN.title}」`);
      await saveShot(browser, page, `front-search-${variant.key}.png`, scale);

      // 2. 租屋頁：照片區
      await page.goto(href, { waitUntil: 'load' });
      await expect(page.getByRole('heading', { level: 1, name: SHOWN.title })).toBeVisible();
      const gallery = page.getByRole('region', { name: '租屋照片', exact: true });
      await expect(gallery).toBeVisible();
      const minimum = shownOnListingPage(SHOWN.photoCount, variant.mobile);
      const pagePhotos = await settleImages(gallery.locator(':scope > ul'), minimum, `租屋頁（${variant.name}）`);
      await resetScroll(page);
      await saveShot(browser, page, `front-listing-${variant.key}.png`, scale);

      writeNote(`front-${variant.key}.txt`, [
        variant.name,
        `列表上的卡片 ${PUBLIC_COUNT} 張，看得見而且解碼成功的照片 ${listPhotos.length} 張`,
        `租屋頁（${SHOWN.title}）看得見而且解碼成功的照片 ${pagePhotos.length} 張（預期至少 ${minimum}）`,
      ]);
    } finally {
      await page.context().close();
    }
  });
}

// ---- 後台 ---------------------------------------------------------------------

const listingSection = (page: Page) => page.getByRole('region', { name: '刊登', exact: true });
const photoSection = (page: Page) => page.getByRole('region', { name: '照片', exact: true });
const notice = (page: Page) => listingSection(page).getByRole('status');

/** 元素已經由 React 接手（hydrate 完成）。沒接手前上傳檔案或按按鈕不會有任何反應。 */
async function hydrated(target: Locator): Promise<void> {
  await expect.poll(() => target.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$')))).toBe(true);
}

/** 後台縮圖的照片編號，依畫面順序（第一張是封面）。縮圖網址的最後一段是照片編號。 */
async function photoIds(page: Page): Promise<string[]> {
  const srcs = await photoSection(page).locator('li img').evaluateAll((els) => els.map((el) => el.getAttribute('src') ?? ''));
  return srcs.map((src) => src.split('?')[0].split('/').pop() ?? '');
}

/** 等後台的照片張數到預期，回傳編號。上傳、換封面與移除後頁面會重新讀取，所以輪詢。 */
async function idsWhenCount(page: Page, count: number): Promise<string[]> {
  await expect(photoSection(page).getByRole('heading', { name: `照片（${count} / 10）` })).toBeVisible();
  await expect.poll(async () => (await photoIds(page)).length).toBe(count);
  return photoIds(page);
}

test('後台刊登照片區的截圖：上傳前、上傳後、換封面後、移除後（電腦版）', async ({ browser }) => {
  test.setTimeout(420_000);
  const context = await browser.newContext({ ...DESKTOP.options, storageState: EMPTY_STORAGE, baseURL: BASE_URL });
  try {
    const page = await context.newPage();
    // 登入頁與驗證碼頁不截圖：signIn 只讀驗證碼，截圖只在登入後的資產詳情頁
    await signIn(page, LISTER_EMAIL);

    // 示範刊登 LS-01 所在的物件：用刊登者自己的物件清單，找出地址有「松仁路」的那一筆
    const listed = await page.request.get('/api/properties');
    expect(listed.ok(), `讀物件清單：${listed.status()}`).toBe(true);
    const properties = ((await listed.json()) as { data: Array<{ id: string }> }).data;
    const property = properties.find((p) => JSON.stringify(p).includes('松仁路'));
    if (!property) throw new Error('刊登者的物件清單裡找不到松仁路的物件（示範種子的 LS-01 所在的物件）');
    await page.goto(`/properties/${property.id}`, { waitUntil: 'load' });

    const scale = DESKTOP.options.deviceScaleFactor ?? 1;
    const photos = photoSection(page);
    const shoot = async (file: string, count: number): Promise<void> => {
      await settleImages(photos, count, `後台照片區（${file}）`);
      await photos.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await saveShot(browser, page, file, scale);
    };

    // 上傳前：示範種子的 LS-01 有 4 張照片
    const before = await idsWhenCount(page, SHOWN.photoCount);
    await shoot('admin-photos-1-before-desktop-1440.png', before.length);

    // 上傳：用 repo 內的示範照片
    const input = photos.getByLabel('新增照片');
    await hydrated(input);
    await input.setInputFiles({ name: 'ls-03-3.jpg', mimeType: 'image/jpeg', buffer: readFileSync(UPLOAD_FILE) });
    await expect(notice(page)).toHaveText('已新增 1 張照片', { timeout: 90_000 });
    const uploaded = await idsWhenCount(page, before.length + 1);
    const uploadProblem = adminStepProblem('upload', before, uploaded);
    if (uploadProblem) throw new Error(uploadProblem);
    const added = uploaded[uploaded.length - 1];
    await shoot('admin-photos-2-uploaded-desktop-1440.png', uploaded.length);

    // 換封面：把第 3 張設為封面
    const picked = uploaded[2];
    await photos.getByRole('button', { name: '設為封面：第 3 張照片' }).click();
    await expect(notice(page)).toHaveText('已設為封面');
    await expect.poll(async () => (await photoIds(page))[0]).toBe(picked);
    const covered = await idsWhenCount(page, uploaded.length);
    const coverProblem = adminStepProblem('cover', uploaded, covered, picked);
    if (coverProblem) throw new Error(coverProblem);
    await shoot('admin-photos-3-cover-desktop-1440.png', covered.length);

    // 移除：把剛上傳的那一張移除，張數回到原本
    const position = covered.indexOf(added) + 1;
    await photos.getByRole('button', { name: `移除：第 ${position} 張照片` }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: '移除', exact: true }).click();
    await expect(notice(page)).toHaveText('已移除照片');
    const removed = await idsWhenCount(page, before.length);
    const removeProblem = adminStepProblem('remove', covered, removed, added);
    if (removeProblem) throw new Error(removeProblem);
    await shoot('admin-photos-4-removed-desktop-1440.png', removed.length);

    writeNote('admin-photos.txt', ['後台刊登照片區（電腦版 1440 寬）', `上傳前 ${before.length} 張，上傳後 ${uploaded.length} 張，換封面後 ${covered.length} 張（封面換成原本的第 3 張），移除後 ${removed.length} 張`]);
  } finally {
    await context.close();
  }
});
