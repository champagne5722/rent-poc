import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { axeViolations } from '../helpers/usability';

// 簽署人的三個公開連結頁換成官方元件之後的畫面檢查（#1537）：紙本簽署確認頁、代辦確認頁（含補填頁）、轉租同意頁。
// 公開 API 用 page.route 換成固定的回應：可處理的狀態要有已簽的合約、代傳的謄本與送簽的案件才造得出連結，
// 這些前置資料與這一票要驗的畫面無關，而且 API 本身的行為已有 route 測試。所以這裡驗的是：同一份回應之下，畫面在手機與桌機寬度都能用。
// 每個狀態量四件事：375 寬沒有橫向捲動（320 寬也量）、axe 沒有違規、手機上按鈕與連結至少 44 px、只用鍵盤能走完確認與否認。
// 檔名以 design-system- 開頭，CI 的 usability 工作（.github/workflows/ci-deploy.yml）用這個樣式挑檔，所以它在 CI 會跑。
// 環境變數 PUBLIC_CONFIRM_SHOTS_DIR 有值時，每個畫面存成截圖（給主控驗收用，平常不設）。連結失效的真實頁面另在 usability.e2e.ts 量。

test.use({ storageState: { cookies: [], origins: [] } });

const SHOTS_DIR = process.env.PUBLIC_CONFIRM_SHOTS_DIR;
const MOBILE = { width: 375, height: 812 };
const NARROW = { width: 320, height: 640 };
const DESKTOP = { width: 1280, height: 800 };
const CODE = 'A'.repeat(43);
const INVALID = '這個連結已失效或不存在。';

const LONG_NAME = '示範國際不動產租賃管理顧問股份有限公司臺北市大安區信義分公司第三營業處（示範用的超長公司名稱）';
const LONG_ADDRESS = '臺北市大安區和平東路二段一百號三樓之一，與一長串沒有空白的字串：' + 'A'.repeat(80);

type Reply = { status: number; body?: unknown };

const paperView = (long = false) => ({
  practice_name: long ? LONG_NAME : '示範租賃管理股份有限公司',
  document_name: long ? '住宅租賃契約書（示範用的超長文件名稱，含附件一到附件三）' : '住宅租賃契約書',
  party_a: { title: '出租人', name: long ? '王' + '大明'.repeat(20) : '林屋主' },
  party_b: { title: '承租人', name: '王小明' },
  property_address: long ? LONG_ADDRESS : '臺北市大安區和平東路二段 100 號 3 樓',
  signed_on: '2026-11-01',
  seat_title: '承租人',
  notice: { version: 'paper-notice-v2', paragraphs: ['這份契約由示範公司蒐集你的個人資料。', '蒐集的目的是履行示範公司與你之間的契約。', '資料的保存期間，自契約屆滿或終止之日起五年。'] },
  statement: { version: 'paper-statement-v1', text: '契約上的簽名是我本人簽署，或我承認並同意受此契約拘束。' },
});

const proxyView = (kind: 'management' | 'master_lease' = 'management', long = false) => ({
  kind,
  kind_label: kind === 'management' ? '委託管理申請' : '住宅包租申請',
  practice: { name: long ? LONG_NAME : '示範租賃管理股份有限公司', tax_id: '12345678' },
  owner_name: long ? '林' + '屋主'.repeat(15) : '林屋主',
  property: { address: long ? LONG_ADDRESS : '臺北市大安區和平東路二段 100 號 3 樓', building_text: '大安段二小段 1234 建號' },
  notice: { version: 'proxy-notice-v3', paragraphs: ['你的個人資料由示範公司蒐集。', '蒐集的目的有四項。一是登錄你的物件。二是核對你是不是物件的登記所有權人。'] },
  transcript_notice: { version: 2, title: '謄本個資告知', text: '第一行告知。\n第二行告知，換行要保留。\n\n空一行之後的第三段。' },
  principal_notice: { version: 1, title: '送出者資料告知', text: '送出者資料的告知全文。' },
  statement: { version: 'proxy-statement-v2', sentences: ['我把這個物件交給示範公司。', '我與示範公司的契約是我簽的，或我承認這份契約。'], consent_sentence: '我已讀完上方的告知，同意本平台與示範公司依告知蒐集、處理與利用我的個人資料。' },
});

const contactView = () => ({
  kind: 'management',
  kind_label: '委託管理申請',
  practice: { name: '示範租賃管理股份有限公司', tax_id: '12345678' },
  owner_name: '林屋主',
  property_address: null,
  notice: { version: 'proxy-notice-v3', lines: ['示範公司請你補填三項資料。', '本平台另外告知這三項的蒐集。'] },
  consent_sentence: '我已讀完上方的告知，同意本平台與示範公司依告知蒐集、處理與利用我的個人資料。',
});

/** 把一組公開 API 換成固定的回應。get 是載入時的回應，posts 依序是每次送出的回應（用完就重複最後一個）。回傳每次 POST 的本文。 */
async function plan(page: Page, base: string, get: Reply, posts: Reply[] = [{ status: 200, body: { data: {} } }], contactGet?: Reply): Promise<{ bodies: string[] }> {
  const bodies: string[] = [];
  let sent = 0;
  await page.route(`**${base}**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isContact = url.pathname.endsWith('/contact');
    if (request.method() === 'GET') {
      const reply = isContact && contactGet ? contactGet : isContact ? { status: 404, body: { error: INVALID } } : get;
      return route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body ?? {}) });
    }
    bodies.push(request.postData() ?? '');
    const reply = posts[Math.min(sent, posts.length - 1)];
    sent += 1;
    return route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body ?? {}) });
  });
  return { bodies };
}

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/**
 * 手機上每個能點的元素（按鈕、連結、輸入框、核取方塊）小於 44 px 的清單。核取方塊看包住它的整列標籤（點文字也能勾選），
 * 和展示站原型的量法相同（design-system-prototypes.e2e.ts 的 targetHeights）。段落內的行內連結不量。
 */
async function smallTargets(page: Page, min = 44): Promise<string[]> {
  return page.evaluate((minSize) => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main :is(button, a[href], input, textarea, [role="checkbox"])'))) {
      const box = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el) : el;
      const rect = box.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // 核取方塊在表單裡時，Radix 會多放一個看不見、不接受點擊的同名 input（aria-hidden，pointer-events: none），不是使用者點的目標
      if (el.getAttribute('aria-hidden') === 'true') continue;
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li')) continue;
      if (rect.height < minSize || rect.width < minSize) out.push(`${(box.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 16)} ${Math.round(rect.width)}x${Math.round(rect.height)}`);
    }
    return out;
  }, min);
}

/** 一個畫面的四項量測。手機寬度才量點擊目標：桌機以滑鼠為主，24 px 由 axe 的 target-size 管。 */
async function measure(page: Page, name: string, options: { touch: boolean }): Promise<void> {
  await shot(page, name);
  expect(await horizontalOverflow(page), `${name}：橫向捲動`).toBeLessThanOrEqual(0);
  expect(await axeViolations(page), `${name}：axe`).toEqual([]);
  if (options.touch) expect(await smallTargets(page), `${name}：小於 44 px 的點擊目標`).toEqual([]);
}

/** 只用鍵盤：一直按 Tab，直到目標拿到焦點（最多 40 次）。 */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
  }
  throw new Error('用 Tab 走不到目標');
}

const sizes = [
  { label: '375', size: MOBILE, touch: true },
  { label: '1280', size: DESKTOP, touch: false },
];

// ---------------------------------------------------------------------------
// 紙本簽署確認頁 /confirm/[code]

test.describe('紙本簽署確認頁', () => {
  for (const { label, size, touch } of sizes) {
    test(`${label} 寬：可處理、再確認、送出失敗、連結失效、載入失敗`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView() } }, [{ status: 500, body: { error: '處理時發生錯誤，請稍後再按一次' } }]);
      await page.goto(`/confirm/${CODE}`);
      await expect(page.getByRole('heading', { level: 1, name: '住宅租賃契約書' })).toBeVisible();
      await measure(page, `paper-可處理-${label}`, { touch });

      await page.getByRole('checkbox').click();
      await page.getByRole('button', { name: '我沒有簽這份契約' }).click();
      await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
      await page.getByLabel('原因（選填，200 字以內）').fill('不是我簽的');
      await measure(page, `paper-再確認否認-${label}`, { touch });

      await page.getByRole('button', { name: '送出否認' }).click();
      await expect(page.getByRole('alert').filter({ hasText: '處理時發生錯誤' })).toBeVisible();
      // 送出失敗後焦點回到送出鈕，選擇與已填的原因都還在
      await expect(page.getByRole('button', { name: '送出否認' })).toBeFocused();
      await expect(page.getByLabel('原因（選填，200 字以內）')).toHaveValue('不是我簽的');
      await measure(page, `paper-送出失敗-${label}`, { touch });
    });

    test(`${label} 寬：資料很長不撐出橫向捲動`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView(true) } });
      await page.goto(`/confirm/${CODE}`);
      await expect(page.getByRole('heading', { level: 1 })).toContainText('超長文件名稱');
      await measure(page, `paper-資料很長-${label}`, { touch });
    });

    test(`${label} 寬：連結失效與載入失敗`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/paper-confirm/', { status: 404, body: { error: INVALID } });
      await page.goto(`/confirm/${CODE}`);
      await expect(page.getByRole('heading', { name: '連結無法使用' })).toBeVisible();
      await expect(page.getByText(INVALID)).toBeVisible();
      await measure(page, `paper-連結失效-${label}`, { touch });

      await page.unroute('**/api/paper-confirm/**');
      await plan(page, '/api/paper-confirm/', { status: 500 });
      await page.reload();
      await expect(page.getByRole('heading', { name: '暫時無法開啟' })).toBeVisible();
      await measure(page, `paper-載入失敗-${label}`, { touch });
    });
  }

  test('375 寬：只用鍵盤走完確認', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView() } }, [{ status: 200, body: { data: { outcome: 'confirmed' } } }]);
    await page.goto(`/confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByRole('checkbox'));
    await page.keyboard.press('Space');
    await expect(page.getByRole('checkbox')).toBeChecked();
    await tabTo(page, page.getByRole('button', { name: '這是我簽的契約' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
    await tabTo(page, page.getByRole('button', { name: '送出確認' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeVisible();
    expect(JSON.parse(bodies[0])).toEqual({ noticeVersion: 'paper-notice-v2', statementVersion: 'paper-statement-v1' });
  });

  test('375 寬：只用鍵盤走完否認，原因照打字送出', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView() } }, [{ status: 200, body: { data: { outcome: 'declined' } } }]);
    await page.goto(`/confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByRole('checkbox'));
    await page.keyboard.press('Space');
    await tabTo(page, page.getByRole('button', { name: '我沒有簽這份契約' }));
    await page.keyboard.press('Enter');
    await tabTo(page, page.getByLabel('原因（選填，200 字以內）'));
    await page.keyboard.type('不是我簽的');
    await tabTo(page, page.getByRole('button', { name: '送出否認' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的否認' })).toBeVisible();
    expect(JSON.parse(bodies[0])).toEqual({ noticeVersion: 'paper-notice-v2', reason: '不是我簽的' });
  });

  test('409（告知版本過期）：訊息顯示，焦點在「重新整理頁面」，不掉到頁面最上面', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView() } }, [{ status: 409, body: { error: '個資告知已更新，請重新整理頁面並閱讀後再回答' } }]);
    await page.goto(`/confirm/${CODE}`);
    await page.getByRole('checkbox').click();
    await page.getByRole('button', { name: '這是我簽的契約' }).click();
    await page.getByRole('button', { name: '送出確認' }).click();
    await expect(page.getByRole('alert').filter({ hasText: '個資告知已更新' })).toBeVisible();
    await expect(page.getByRole('button', { name: '重新整理頁面' })).toBeFocused();
  });

  test('320 寬：可處理、再確認與資料很長都沒有橫向捲動', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView(true) } });
    await page.goto(`/confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('超長文件名稱');
    expect(await horizontalOverflow(page), '可處理').toBeLessThanOrEqual(0);
    await page.getByRole('checkbox').click();
    await page.getByRole('button', { name: '我沒有簽這份契約' }).click();
    await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
    expect(await horizontalOverflow(page), '再確認').toBeLessThanOrEqual(0);
  });

  test('連點兩下送出，只送出一次', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/paper-confirm/', { status: 200, body: { data: paperView() } }, [{ status: 200, body: { data: { outcome: 'confirmed' } } }]);
    await page.goto(`/confirm/${CODE}`);
    await page.getByRole('checkbox').click();
    await page.getByRole('button', { name: '這是我簽的契約' }).click();
    await page.getByRole('button', { name: '送出確認' }).dblclick();
    await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeVisible();
    expect(bodies).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 代辦確認頁 /proxy-confirm/[code]

const GOOD_CONTACT = { registeredAddress: '臺北市大安區和平東路二段 100 號 3 樓', mailingAddress: '臺北市大安區和平東路二段 100 號 3 樓', phone: '0912-345-678' };

async function fillContact(page: Page): Promise<void> {
  await page.getByLabel('戶籍地址').fill(GOOD_CONTACT.registeredAddress);
  await page.getByLabel('通訊地址').fill(GOOD_CONTACT.mailingAddress);
  await page.getByLabel('聯絡電話').fill(GOOD_CONTACT.phone);
}

test.describe('代辦確認頁', () => {
  for (const { label, size, touch } of sizes) {
    test(`${label} 寬：可處理、欄位錯誤、否認的第二步、送出失敗`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 503, body: { error: '服務暫時無法使用，請稍後再按一次。' } }]);
      await page.goto(`/proxy-confirm/${CODE}`);
      await expect(page.getByRole('heading', { level: 1, name: '確認代辦申請' })).toBeVisible();
      await measure(page, `proxy-可處理-${label}`, { touch });

      // 沒填聯絡資料就按確認：不送出，錯誤在欄位下，第一個錯誤欄位拿到焦點
      await page.getByRole('checkbox').click();
      await page.getByRole('button', { name: '確認', exact: true }).click();
      await expect(page.getByLabel('戶籍地址')).toBeFocused();
      await expect(page.getByLabel('戶籍地址')).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('#proxy-contact-error-registeredAddress')).toBeVisible();
      await expect(page.getByLabel('戶籍地址')).toHaveAttribute('aria-describedby', /proxy-contact-error-registeredAddress/);
      await measure(page, `proxy-欄位錯誤-${label}`, { touch });

      // 填好之後送出，API 回 503：訊息顯示、焦點回到確認鈕、已填的資料保留
      await fillContact(page);
      await page.getByRole('button', { name: '確認', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: '服務暫時無法使用' })).toBeVisible();
      await expect(page.getByRole('button', { name: '確認', exact: true })).toBeFocused();
      await expect(page.getByLabel('聯絡電話')).toHaveValue(GOOD_CONTACT.phone);
      await measure(page, `proxy-送出失敗-${label}`, { touch });

      // 否認不需要勾選，第二步再確認一次
      await page.getByRole('button', { name: '否認', exact: true }).click();
      await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
      await measure(page, `proxy-否認第二步-${label}`, { touch });

      // 否認的第二步送出失敗：訊息顯示，焦點回到「送出否認」
      await page.getByRole('button', { name: '送出否認' }).click();
      await expect(page.getByRole('alert').filter({ hasText: '服務暫時無法使用' })).toBeVisible();
      await expect(page.getByRole('button', { name: '送出否認' })).toBeFocused();
    });

    test(`${label} 寬：資料很長、住宅包租沒有聯絡欄位、補填頁、連結失效、載入失敗`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView('management', true) } });
      await page.goto(`/proxy-confirm/${CODE}`);
      await expect(page.getByRole('heading', { level: 1, name: '確認代辦申請' })).toBeVisible();
      await measure(page, `proxy-資料很長-${label}`, { touch });

      await page.unroute('**/api/proxy-confirm/**');
      await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView('master_lease') } });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: '確認代辦申請' })).toBeVisible();
      await expect(page.getByLabel('戶籍地址')).toHaveCount(0);
      await measure(page, `proxy-住宅包租-${label}`, { touch });

      await page.unroute('**/api/proxy-confirm/**');
      await plan(page, '/api/proxy-confirm/', { status: 404, body: { error: INVALID } }, undefined, { status: 200, body: { data: contactView() } });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: '補填聯絡資料' })).toBeVisible();
      await measure(page, `proxy-補填頁-${label}`, { touch });

      await page.unroute('**/api/proxy-confirm/**');
      await plan(page, '/api/proxy-confirm/', { status: 404, body: { error: INVALID } });
      await page.reload();
      await expect(page.getByRole('heading', { name: '連結無法使用' })).toBeVisible();
      await measure(page, `proxy-連結失效-${label}`, { touch });

      await page.unroute('**/api/proxy-confirm/**');
      await plan(page, '/api/proxy-confirm/', { status: 500 });
      await page.reload();
      await expect(page.getByRole('heading', { name: '暫時無法開啟' })).toBeVisible();
      await measure(page, `proxy-載入失敗-${label}`, { touch });
    });
  }

  test('320 寬：可處理的畫面沒有橫向捲動', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView('management', true) } });
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });

  test('320 寬：住宅包租、否認的第二步與補填頁也沒有橫向捲動', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView('master_lease', true) } });
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await horizontalOverflow(page), '住宅包租').toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: '否認', exact: true }).click();
    await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
    expect(await horizontalOverflow(page), '否認的第二步').toBeLessThanOrEqual(0);

    await page.unroute('**/api/proxy-confirm/**');
    await plan(page, '/api/proxy-confirm/', { status: 404, body: { error: INVALID } }, undefined, { status: 200, body: { data: contactView() } });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: '補填聯絡資料' })).toBeVisible();
    expect(await horizontalOverflow(page), '補填頁').toBeLessThanOrEqual(0);
  });

  test('375 寬：告知的換行原樣保留', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } });
    await page.goto(`/proxy-confirm/${CODE}`);
    const text = page.getByText('第二行告知，換行要保留。');
    await expect(text).toBeVisible();
    // 三段文字在畫面上是三個不同的行：高度明顯大於單行
    const [box, lineHeight] = await text.evaluate((el) => [el.getBoundingClientRect().height, parseFloat(getComputedStyle(el).lineHeight)] as const);
    expect(box).toBeGreaterThanOrEqual(lineHeight * 3);
  });

  test('375 寬：只用鍵盤填三項、勾選、確認，請求內容的欄位名稱與版本號不變', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 200, body: { data: { outcome: 'confirmed' } } }]);
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByLabel('戶籍地址'));
    await page.keyboard.type(GOOD_CONTACT.registeredAddress);
    await tabTo(page, page.getByLabel('通訊地址'));
    await page.keyboard.type(GOOD_CONTACT.mailingAddress);
    await tabTo(page, page.getByLabel('聯絡電話'));
    await page.keyboard.type(GOOD_CONTACT.phone);
    await tabTo(page, page.getByRole('checkbox'));
    await page.keyboard.press('Space');
    await tabTo(page, page.getByRole('button', { name: '確認', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeVisible();
    expect(JSON.parse(bodies[0])).toEqual({
      noticeVersion: 'proxy-notice-v3',
      statementVersion: 'proxy-statement-v2',
      transcriptNoticeVersion: 2,
      principalNoticeVersion: 1,
      mandatorContact: GOOD_CONTACT,
    });
  });

  // 在單行的電話欄按 Enter：只觸發表單的主要送出（確認），不繞過勾選與欄位檢查，也不觸發「否認」
  test('375 寬：在電話欄按 Enter，已勾選就送出確認，不是否認', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 200, body: { data: { outcome: 'confirmed' } } }]);
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await fillContact(page);
    await page.getByRole('checkbox').click();
    await page.getByLabel('聯絡電話').press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0])).toMatchObject({ mandatorContact: GOOD_CONTACT });
  });

  test('375 寬：在電話欄按 Enter，沒勾選同意就不送出，也不進否認的第二步', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 200, body: { data: { outcome: 'confirmed' } } }]);
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await fillContact(page);
    await page.getByLabel('聯絡電話').press('Enter');
    await page.waitForTimeout(300);
    expect(bodies).toHaveLength(0);
    await expect(page.getByRole('heading', { name: '再確認一次' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '確認', exact: true })).toBeDisabled();
  });

  test('375 寬：已勾選但欄位沒填，在電話欄按 Enter 不送出，焦點到第一個錯誤欄位', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } });
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('checkbox').click();
    await page.getByLabel('聯絡電話').press('Enter');
    await expect(page.getByLabel('戶籍地址')).toBeFocused();
    expect(bodies).toHaveLength(0);
  });

  test('375 寬：只用鍵盤走完否認，不需要勾選，也不送聯絡資料', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 200, body: { data: { outcome: 'declined' } } }]);
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByRole('button', { name: '否認', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
    await tabTo(page, page.getByRole('button', { name: '送出否認' }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的否認' })).toBeVisible();
    expect(bodies).toEqual(['']);
  });

  test('409 之後重新讀取：顯示請從頭再讀的提示，勾選清空', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await plan(page, '/api/proxy-confirm/', { status: 200, body: { data: proxyView() } }, [{ status: 409, body: { error: 'x' } }]);
    await page.goto(`/proxy-confirm/${CODE}`);
    await fillContact(page);
    await page.getByRole('checkbox').click();
    await page.getByRole('button', { name: '確認', exact: true }).click();
    await expect(page.getByText('告知或確認文字已更新，頁面已重新載入。請從頭再讀一次，再回答。')).toBeVisible();
    await expect(page.getByRole('checkbox')).not.toBeChecked();
    await measure(page, 'proxy-版本更新後-375', { touch: true });
  });

  test('補填頁：只用鍵盤填三項、勾選、送出；沒有確認與否認', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 404, body: { error: INVALID } }, [{ status: 200, body: { data: {} } }], { status: 200, body: { data: contactView() } });
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1, name: '補填聯絡資料' })).toBeVisible();
    await expect(page.getByRole('button', { name: '否認', exact: true })).toHaveCount(0);
    await tabTo(page, page.getByLabel('戶籍地址'));
    await page.keyboard.type(GOOD_CONTACT.registeredAddress);
    await tabTo(page, page.getByLabel('通訊地址'));
    await page.keyboard.type(GOOD_CONTACT.mailingAddress);
    await tabTo(page, page.getByLabel('聯絡電話'));
    await page.keyboard.type(GOOD_CONTACT.phone);
    await tabTo(page, page.getByRole('checkbox'));
    await page.keyboard.press('Space');
    await tabTo(page, page.getByRole('button', { name: '送出', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: '已記錄你的聯絡資料' })).toBeVisible();
    expect(JSON.parse(bodies[0])).toEqual({ noticeVersion: 'proxy-notice-v3', ...GOOD_CONTACT });
  });

  test('補填頁：在電話欄按 Enter 送出；送出失敗後焦點回到「送出」，已填的資料保留', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    const { bodies } = await plan(page, '/api/proxy-confirm/', { status: 404, body: { error: INVALID } }, [{ status: 503, body: { error: '服務暫時無法使用，請稍後再按一次。' } }, { status: 200, body: { data: {} } }], { status: 200, body: { data: contactView() } });
    await page.goto(`/proxy-confirm/${CODE}`);
    await expect(page.getByRole('heading', { level: 1, name: '補填聯絡資料' })).toBeVisible();
    await fillContact(page);
    await page.getByRole('checkbox').click();
    await page.getByLabel('聯絡電話').press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: '服務暫時無法使用' })).toBeVisible();
    await expect(page.getByRole('button', { name: '送出', exact: true })).toBeFocused();
    await expect(page.getByLabel('聯絡電話')).toHaveValue(GOOD_CONTACT.phone);
    // 再按一次就送出，請求只多一次
    await page.getByRole('button', { name: '送出', exact: true }).click();
    await expect(page.getByRole('heading', { name: '已記錄你的聯絡資料' })).toBeVisible();
    expect(bodies).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 轉租同意頁 /sublease-consent/[code]

test.describe('轉租同意頁', () => {
  for (const { label, size, touch } of sizes) {
    test(`${label} 寬：可處理、資料很長、連結失效、載入失敗`, async ({ page }) => {
      await page.setViewportSize(size);
      await plan(page, '/api/sublease-consent/', { status: 200, body: { data: { practice_name: '示範包租業者股份有限公司', property_address: '臺北市大安區和平東路二段 100 號 3 樓' } } });
      await page.goto(`/sublease-consent/${CODE}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const download = page.getByRole('link', { name: '下載文件（PDF）' });
      await expect(download).toHaveAttribute('href', `/api/sublease-consent/${CODE}/file`);
      await measure(page, `consent-可處理-${label}`, { touch });

      await page.unroute('**/api/sublease-consent/**');
      await plan(page, '/api/sublease-consent/', { status: 200, body: { data: { practice_name: LONG_NAME, property_address: LONG_ADDRESS } } });
      await page.reload();
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await measure(page, `consent-資料很長-${label}`, { touch });

      await page.unroute('**/api/sublease-consent/**');
      await plan(page, '/api/sublease-consent/', { status: 404, body: { error: INVALID } });
      await page.reload();
      await expect(page.getByRole('heading', { name: '連結無法使用' })).toBeVisible();
      await measure(page, `consent-連結失效-${label}`, { touch });

      await page.unroute('**/api/sublease-consent/**');
      await plan(page, '/api/sublease-consent/', { status: 500 });
      await page.reload();
      await expect(page.getByRole('heading', { name: '暫時無法開啟' })).toBeVisible();
      await measure(page, `consent-載入失敗-${label}`, { touch });
    });
  }

  test('320 寬：可處理與資料很長都沒有橫向捲動', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await plan(page, '/api/sublease-consent/', { status: 200, body: { data: { practice_name: LONG_NAME, property_address: LONG_ADDRESS } } });
    await page.goto(`/sublease-consent/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  });

  test('只用鍵盤能走到下載連結', async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await plan(page, '/api/sublease-consent/', { status: 200, body: { data: { practice_name: '示範包租業者股份有限公司', property_address: '' } } });
    await page.goto(`/sublease-consent/${CODE}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await tabTo(page, page.getByRole('link', { name: '下載文件（PDF）' }));
  });
});
