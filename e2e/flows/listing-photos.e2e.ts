import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { seedVerifiedProperty, uniqueSuffix } from '../helpers/api';
import { clickUntil, visit } from '../helpers/ui';
import { newUserContext } from '../baseline/session';

// 刊登照片從畫面測完一遍（#1326，依據 #866、ADR-0114）。
// 刊登者在後台的資產詳情上傳、換封面、移除、下架、重新上架；每個動作之後，用沒有登入的瀏覽器（桌機與手機各一個）
// 看前台的找租屋列表與租屋頁，確認照片張數、順序與封面和後台一致，而且圖片真的載到內容。
// 準備資料（物件、刊登草稿、第一次發布）用既有的 API；被測的動作一律走畫面。
// 測試用的照片由程式產生：每張一種純色，顏色就是辨認封面與順序的依據，不下載任何外部圖片。
// LISTING_PHOTOS_OUT 有值時，每個動作後把後台與前台的畫面存成截圖（.github/workflows/listing-photos.yml 設定）。
// 截圖只含這次執行自己建的假資料。登入頁、信箱與驗證碼不截。

const SHOTS_DIR = process.env.LISTING_PHOTOS_OUT;

test.use({ actionTimeout: 30_000 });

// ---- 測試用的照片 ------------------------------------------------------------

const COLORS = {
  red: { rgb: [255, 0, 0], hex: '#ff0000' },
  green: { rgb: [0, 170, 0], hex: '#00aa00' },
  blue: { rgb: [0, 0, 255], hex: '#0000ff' },
  yellow: { rgb: [255, 255, 0], hex: '#ffff00' },
} as const;
type ColorName = keyof typeof COLORS;
/** 圖片主色與測試顏色的最大距離（RGB 空間，滿分 441）。 */
const COLOR_TOLERANCE = 60;

/** 照片檔裡的拍攝位置與裝置資料。前台拿到的檔案不得留下它們。 */
const MAKER = 'E2E-Phone-Maker';
const GPS = { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1', GPSLongitudeRef: 'E', GPSLongitude: '121/1 32/1 36/1' };

async function solid(color: ColorName, format: 'jpeg' | 'png', withLocation = false): Promise<Buffer> {
  const image = sharp({ create: { width: 1600, height: 1200, channels: 3, background: COLORS[color].hex } });
  if (format === 'png') return image.png().toBuffer();
  return (withLocation ? image.withExif({ IFD0: { Make: MAKER, Model: 'X1' }, IFD3: GPS }) : image).jpeg().toBuffer();
}

/** 圖片的主色：縮成一個像素，找最接近的測試顏色。圖片已被重新編碼成有損的 WebP，所以不比對精確值。 */
async function colorOf(bytes: Buffer): Promise<ColorName | '不是測試顏色'> {
  const { data } = await sharp(bytes).resize(1, 1, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const distance = (rgb: readonly number[]) => Math.sqrt(rgb.reduce((sum, v, i) => sum + (v - data[i]) ** 2, 0));
  const nearest = (Object.keys(COLORS) as ColorName[]).sort((a, b) => distance(COLORS[a].rgb) - distance(COLORS[b].rgb))[0];
  // 有損壓縮只會讓顏色偏一點點；距離太大（例如純白、全黑的錯誤占位圖）不算任何一種測試顏色
  return distance(COLORS[nearest].rgb) <= COLOR_TOLERANCE ? nearest : '不是測試顏色';
}

/** EXIF 資料（TIFF 格式）的 IFD0 是否有 GPS 區段的項目（標記 0x8825）。 */
function hasGpsIfd(exif: Buffer): boolean {
  const tiff = exif.subarray(exif.indexOf('Exif\0\0') >= 0 ? exif.indexOf('Exif\0\0') + 6 : 0);
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd0 = u32(4);
  const entries = u16(ifd0);
  for (let i = 0; i < entries; i += 1) if (u16(ifd0 + 2 + i * 12) === 0x8825) return true;
  return false;
}

// ---- 共用動作 ----------------------------------------------------------------

async function shot(page: Page | Locator, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
}

/** 地圖的圖資改成空的，結果才不受外部服務影響（做法同 usability.e2e.ts）。 */
async function stubMapTiles(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().endsWith('/planet')
      ? route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/empty/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: '' } })
      : route.fulfill({ body: '' }),
  );
}

/** 元素已經由 React 接手（hydrate 完成）。沒接手前上傳檔案或按按鈕不會有任何反應。 */
async function hydrated(target: Locator): Promise<void> {
  await expect.poll(() => target.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$') || k.startsWith('__reactFiber$')))).toBe(true);
}

const loaded = (img: Locator) => img.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0);

/** 用這個頁面的 cookie 讀一張圖，回主色；讀不到時回狀態碼，讓測試訊息看得出是哪一張。 */
async function fetchColor(page: Page, src: string): Promise<ColorName | '不是測試顏色' | `HTTP ${number}`> {
  const response = await page.request.get(src);
  return response.ok() ? colorOf(await response.body()) : (`HTTP ${response.status()}` as const);
}

// ---- 後台（刊登者） -----------------------------------------------------------

const listingSection = (page: Page) => page.getByRole('region', { name: '刊登', exact: true });
const photoSection = (page: Page) => page.getByRole('region', { name: '照片', exact: true });
const notice = (page: Page) => listingSection(page).getByRole('status');

/** 後台縮圖的順序，以顏色表示。縮圖要登入才讀得到，所以用刊登者的頁面讀。 */
async function adminColors(page: Page): Promise<(ColorName | string)[]> {
  const srcs = await photoSection(page).locator('li img').evaluateAll((els) => els.map((el) => el.getAttribute('src') ?? ''));
  return Promise.all(srcs.map((src) => fetchColor(page, src)));
}

async function expectAdmin(page: Page, expected: ColorName[]): Promise<void> {
  await expect.poll(() => adminColors(page)).toEqual(expected);
  await expect(photoSection(page).getByRole('heading', { name: `照片（${expected.length} / 10）` })).toBeVisible();
  // 縮圖真的載到內容，不只是有 img 元素
  const imgs = photoSection(page).locator('li img');
  for (let i = 0; i < expected.length; i += 1) await expect.poll(() => loaded(imgs.nth(i))).toBe(true);
  // 只在有圖片的項目裡找：錯誤訊息（role=alert）的清單也是 listitem，但它不是照片
  if (expected.length > 0) await expect(photoSection(page).getByRole('listitem').filter({ has: page.locator('img') }).first().getByText('封面', { exact: true })).toBeVisible();
}

// ---- 前台（沒有登入） ---------------------------------------------------------

interface Viewer {
  name: 'desktop' | 'mobile';
  page: Page;
}

/** 租屋頁的照片區。前台圖片的 alt 是空字串（照片有按鈕的名稱），所以圖片只能用 img 元素找，不能用角色。 */
const gallery = (page: Page) => page.getByRole('region', { name: '租屋照片', exact: true });

const PHOTO_URL = /\/api\/rent\/photos\/([0-9A-Za-z]+)\/(card|full)$/;
const photoIdOf = (src: string): string => src.match(PHOTO_URL)?.[1] ?? `不是前台圖片網址：${src}`;

async function checkSearch(viewer: Viewer, listingId: string, expected: ColorName[], step: string): Promise<void> {
  const { page } = viewer;
  await visit(page, '/rent/search');
  const card = page.locator(`a[href="/rent/listings/${listingId}"]`).first();
  await expect(card).toBeVisible();
  if (expected.length === 0) {
    await expect(card.getByText('刊登者尚未提供照片')).toBeVisible();
    await expect(card.locator('img')).toHaveCount(0);
  } else {
    const cover = card.locator('img').first();
    await expect(cover).toBeVisible();
    await expect.poll(() => loaded(cover)).toBe(true);
    const src = (await cover.getAttribute('src')) ?? '';
    expect(await fetchColor(page, src), `${viewer.name} 列表的封面`).toBe(expected[0]);
  }
  await shot(page, `${step}-${viewer.name}-search`);
}

/** 租屋頁：照片張數與順序和後台一致、看得見的照片都載到內容。回照片的網址。 */
async function checkListingPage(viewer: Viewer, listingId: string, title: string, expected: ColorName[], step: string): Promise<string[]> {
  const { page } = viewer;
  await visit(page, `/rent/listings/${listingId}`);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  const srcs: string[] = [];
  if (expected.length === 0) {
    await expect(page.getByText('刊登者尚未提供照片')).toBeVisible();
    await expect(gallery(page)).toHaveCount(0);
  } else {
    const imgs = gallery(page).locator(':scope > ul img');
    await expect(imgs).toHaveCount(expected.length);
    srcs.push(...(await imgs.evaluateAll((els) => els.map((el) => el.getAttribute('src') ?? ''))));
    const colors = await Promise.all(srcs.map((src) => fetchColor(page, src)));
    expect(colors, `${viewer.name} 租屋頁的照片順序`).toEqual(expected);
    // 該看見幾張：手機全部；桌機照 PhotoGallery.tsx 的 desktopLayout（1 張露 1、2 張露 2、3 到 4 張露 3、5 張以上露 5）
    const total = expected.length;
    const shown = viewer.name === 'mobile' ? total : total === 1 ? 1 : total === 2 ? 2 : total < 5 ? 3 : 5;
    for (let i = 0; i < total; i += 1) {
      const img = imgs.nth(i);
      if (i >= shown) {
        await expect(img, `${viewer.name} 租屋頁第 ${i + 1} 張應該收起來`).toBeHidden();
        continue;
      }
      await img.scrollIntoViewIfNeeded();
      await expect(img, `${viewer.name} 租屋頁第 ${i + 1} 張應該看得見`).toBeVisible();
      await expect.poll(() => loaded(img), { message: `${viewer.name} 租屋頁第 ${i + 1} 張沒有載到內容` }).toBe(true);
    }
    await gallery(page).locator(':scope > ul').evaluate((el) => el.scrollTo(0, 0));
    if (expected.length > 1) {
      if (viewer.name === 'mobile') await expect(gallery(page).locator(':scope > p', { hasText: `1 / ${expected.length}` })).toBeVisible();
      else await expect(page.getByRole('button', { name: `看全部 ${expected.length} 張照片` })).toBeVisible();
    }
  }
  await shot(page, `${step}-${viewer.name}-listing`);
  return srcs;
}

async function checkFront(viewers: Viewer[], listingId: string, title: string, expected: ColorName[], step: string): Promise<string[]> {
  let srcs: string[] = [];
  for (const viewer of viewers) {
    await checkSearch(viewer, listingId, expected, step);
    srcs = await checkListingPage(viewer, listingId, title, expected, step);
  }
  return srcs;
}

/** 前台已經看不到這筆刊登，原本的圖片網址也讀不到。 */
async function checkFrontGone(viewers: Viewer[], listingId: string, photoUrls: string[], step: string): Promise<void> {
  for (const { page, name } of viewers) {
    await visit(page, '/rent/search');
    // 搜尋結果的標題（src/lib/front/search.ts searchHeading，沒有條件時，0 筆也是這個句型）；錯誤頁不得通過
    await expect(page.getByRole('heading', { level: 1, name: /^目前有 \d+ 間租屋可以詢問$/ })).toBeVisible();
    await expect(page.locator(`a[href="/rent/listings/${listingId}"]`)).toHaveCount(0);
    await shot(page, `${step}-${name}-search`);
    await visit(page, `/rent/listings/${listingId}`);
    await expect(page.getByRole('heading', { level: 1, name: '找不到這間租屋' })).toBeVisible();
    await shot(page, `${step}-${name}-listing`);
    for (const url of photoUrls) expect((await page.request.get(url)).status(), `${name}：${url}`).toBe(404);
  }
}

/** 前台的檔案沒有位置、拍攝時間與裝置資料：兩種尺寸都是 WebP，沒有任何中繼資料。 */
async function expectNoMetadata(page: Page, srcs: string[]): Promise<void> {
  for (const src of srcs) {
    for (const size of ['card', 'full']) {
      const response = await page.request.get(src.replace(/\/(card|full)$/, `/${size}`));
      expect(response.status(), src).toBe(200);
      expect(response.headers()['content-type']).toBe('image/webp');
      const bytes = await response.body();
      const meta = await sharp(bytes).metadata();
      expect(meta.format).toBe('webp');
      expect([meta.exif, meta.xmp, meta.iptc, meta.orientation], `${src} ${size}`).toEqual([undefined, undefined, undefined, undefined]);
      expect(bytes.toString('latin1')).not.toMatch(new RegExp(`${MAKER}|EXIF|XMP |GPS`));
    }
  }
}

// ---- 測試 --------------------------------------------------------------------

test('刊登照片：後台上傳、換封面、移除、下架、重新上架，前台馬上一致', async ({ page, browser }) => {
  test.setTimeout(900_000);
  const suffix = uniqueSuffix();
  const title = `E2E 照片刊登 ${suffix}`;

  // 準備資料（走 API）：已核對的物件、一筆有位置而且已發布、還沒有照片的刊登
  const property = await seedVerifiedProperty(page, browser, `E2E 刊登照片 ${suffix}`, `台北市大安區和平東路二段 ${200 + Math.floor(Math.random() * 600)} 號 3 樓`);
  const created = await page.request.post(`/api/properties/${property.id}/listing`, {
    data: { title, rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5435 },
  });
  expect(created.ok(), `建立刊登：${created.status()}`).toBe(true);
  const listingId = ((await created.json()) as { data: { id: string } }).data.id;
  const published = await page.request.post(`/api/listings/${listingId}/publish`);
  expect(published.ok(), `發布刊登：${published.status()}`).toBe(true);

  // 沒有登入的瀏覽器：桌機與手機各一個，新的 context 沒有任何 cookie
  const viewers: Viewer[] = [];
  for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]] as const) {
    const context = await newUserContext(browser, { viewport });
    expect(await context.cookies(), `${name} 沒有登入的瀏覽器不得帶任何 cookie`).toEqual([]);
    const viewerPage = await context.newPage();
    await stubMapTiles(viewerPage);
    viewers.push({ name, page: viewerPage });
  }

  try {
    // 測試檔案：四張有顏色的照片（紅色那張帶拍攝位置與裝置資料），加兩個不能上傳的檔案
    const sources = { red: await solid('red', 'jpeg', true), green: await solid('green', 'png'), blue: await solid('blue', 'png'), yellow: await solid('yellow', 'jpeg') };
    const source = await sharp(sources.red).metadata();
    expect(source.exif, '測試用的照片必須真的帶 EXIF').toBeDefined();
    expect(sources.red.toString('latin1'), '測試用的照片必須真的帶位置與裝置資料').toContain(MAKER);
    // EXIF 裡要有 GPS 區段（IFD0 的標記 0x8825 指向它）：TIFF 檔頭之後找 IFD0 的項目
    expect(hasGpsIfd(source.exif!), '測試用的照片必須真的帶 GPS 區段').toBe(true);

    await test.step('發布後還沒有照片：後台提醒，前台顯示占位', async () => {
      await visit(page, `/properties/${property.id}`);
      await expect(photoSection(page).getByRole('heading', { name: '照片（0 / 10）' })).toBeVisible();
      await expect(photoSection(page).getByText('這筆刊登還沒有照片')).toBeVisible();
      await shot(listingSection(page), '00-published-admin');
      await checkFront(viewers, listingId, title, [], '00-published');
    });

    await test.step('一次上傳多個檔案：四張成功，格式不符的逐張寫出原因', async () => {
      const input = photoSection(page).getByLabel('新增照片');
      await hydrated(input);
      await input.setInputFiles([
        { name: 'red.jpg', mimeType: 'image/jpeg', buffer: sources.red },
        { name: 'notes.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a 不是照片') },
        { name: 'green.png', mimeType: 'image/png', buffer: sources.green },
        { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('這不是 JPEG 檔') },
        { name: 'blue.png', mimeType: 'image/png', buffer: sources.blue },
        { name: 'yellow.jpg', mimeType: 'image/jpeg', buffer: sources.yellow },
      ]);
      await expect(notice(page)).toHaveText('已新增 4 張照片', { timeout: 90_000 });
      // 畫面逐張寫出原因：瀏覽器端擋下的格式，與瀏覽器放行、伺服器看檔頭才擋下的檔案
      const problems = photoSection(page).getByRole('alert');
      await expect(problems).toContainText('2 張沒有成功');
      await expect(problems.getByText('notes.gif：照片只收 JPEG 與 PNG')).toBeVisible();
      await expect(problems.getByText('broken.jpg：照片只收 JPEG 與 PNG')).toBeVisible();
      // 其他張照常上傳，順序照選檔的順序，第一張是封面
      await expectAdmin(page, ['red', 'green', 'blue', 'yellow']);
      await shot(listingSection(page), '01-uploaded-admin');
      const srcs = await checkFront(viewers, listingId, title, ['red', 'green', 'blue', 'yellow'], '01-uploaded');
      // 帶拍攝位置的那張，前台拿到的檔案沒有位置資料
      await expectNoMetadata(viewers[0].page, srcs);
    });

    let remaining: string[] = [];
    let beforeRemove: string[] = [];
    await test.step('把第 3 張設為封面：後台與前台的封面和順序一起換', async () => {
      await photoSection(page).getByRole('button', { name: '設為封面：第 3 張照片' }).click();
      await expect(notice(page)).toHaveText('已設為封面');
      await expectAdmin(page, ['blue', 'red', 'green', 'yellow']);
      await expect(photoSection(page).getByRole('alert')).toHaveCount(0);
      await shot(listingSection(page), '02-cover-admin');
      beforeRemove = await checkFront(viewers, listingId, title, ['blue', 'red', 'green', 'yellow'], '02-cover');
    });

    await test.step('移除第 2 張：前台立刻少一張，其餘順序不變', async () => {
      await photoSection(page).getByRole('button', { name: '移除：第 2 張照片' }).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: '移除', exact: true }).click();
      await expect(notice(page)).toHaveText('已移除照片');
      await expectAdmin(page, ['blue', 'green', 'yellow']);
      await shot(listingSection(page), '03-removed-admin');
      remaining = await checkFront(viewers, listingId, title, ['blue', 'green', 'yellow'], '03-removed');
      // 被移除的那一張（原本的第 2 張）：前台的 card 與 full 網址都讀不到
      const gone = beforeRemove[1];
      expect(remaining.map(photoIdOf), '被移除的照片不該還在前台').not.toContain(photoIdOf(gone));
      for (const size of ['card', 'full']) {
        for (const { page: viewerPage, name } of viewers) {
          const url = gone.replace(/\/(card|full)$/, `/${size}`);
          expect((await viewerPage.request.get(url)).status(), `${name}：被移除的照片 ${url}`).toBe(404);
        }
      }
    });

    const urls = remaining.flatMap((src) => [src.replace(/\/(card|full)$/, '/card'), src.replace(/\/(card|full)$/, '/full')]);

    await test.step('下架：前台看不到這筆刊登，原本的圖片網址讀不到', async () => {
      await clickUntil(listingSection(page).getByRole('button', { name: '下架', exact: true }), page.getByRole('alertdialog'));
      await page.getByRole('alertdialog').getByRole('button', { name: '下架', exact: true }).click();
      await expect(notice(page)).toHaveText('已下架');
      await expect(listingSection(page).getByRole('button', { name: '發布', exact: true })).toBeVisible();
      // 下架後照片仍在後台，仍然能移除
      await expectAdmin(page, ['blue', 'green', 'yellow']);
      await shot(listingSection(page), '04-unlisted-admin');
      await checkFrontGone(viewers, listingId, urls, '04-unlisted');
    });

    await test.step('重新上架：照片還在，順序不變，原本的圖片網址又讀得到', async () => {
      await clickUntil(listingSection(page).getByRole('button', { name: '發布', exact: true }), page.getByRole('alertdialog'));
      await page.getByRole('alertdialog').getByRole('button', { name: '發布', exact: true }).click();
      await expect(notice(page)).toHaveText('已發布');
      await expect(listingSection(page).getByRole('button', { name: '下架', exact: true })).toBeVisible();
      await expectAdmin(page, ['blue', 'green', 'yellow']);
      await shot(listingSection(page), '05-relisted-admin');
      const srcs = await checkFront(viewers, listingId, title, ['blue', 'green', 'yellow'], '05-relisted');
      expect(srcs.map(photoIdOf), '重新上架後是原本那幾張').toEqual(remaining.map(photoIdOf));
      for (const url of urls) expect((await viewers[0].page.request.get(url)).status(), url).toBe(200);
    });
  } finally {
    for (const { page: viewerPage } of viewers) await viewerPage.context().close().catch(() => undefined);
  }
});
