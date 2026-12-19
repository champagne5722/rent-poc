import { expect, test } from '@playwright/test';
import { newUserContext } from '../baseline/session';

// #940：多個使用者同時開著頁面的流程測試（例如五種業務），任一頁第一次打到還沒編譯的路由時，
// next dev 重新編譯，接著把新的編譯雜湊（sync 訊息）送給所有已連線的頁面。頁面收到和連線時不同的雜湊，
// 就當成伺服器重啟而整頁重載，打斷正在進行的換頁與點擊。這個測試確認測試用的 context 不會被這樣重載。

test.use({ storageState: { cookies: [], origins: [] } });

// 只有 next dev 會熱更新。外殼預設用正式建置（next start），要跑這題時設 E2E_SERVER=dev。
test.skip(process.env.E2E_SERVER !== 'dev', '只在 next dev 有意義：E2E_SERVER=dev npm run e2e -- e2e/flows/dev-server-reload.e2e.ts');

// 預熱（e2e/setup/auth.setup.ts）沒有走過的頁面。換成已預熱的頁面就不會觸發編譯，測試失去意義。
// 除了前台 /rent，其他頁面要登入才會編譯（沒登入時 proxy 直接導到登入頁），所以另一頁用預熱存下的登入狀態。
const UNWARMED_PATHS = ['/rent', '/requests', '/cases', '/inquiries', '/settings/members', '/payment-accounts'];

test('其他頁面第一次編譯新路由時，已開著的頁面不會整頁重載', async ({ browser }) => {
  test.setTimeout(240_000);
  const watched = await (await newUserContext(browser)).newPage();
  await watched.goto('/login');
  await expect(watched.getByRole('button', { name: '寄送驗證碼' })).toBeVisible();
  // 只算整頁載入（load 事件）。頁面完成 hydration 後改網址（history API）也會觸發 framenavigated，那不是重載
  const navigations: string[] = [];
  watched.on('load', () => navigations.push(watched.url()));

  const other = await (await newUserContext(browser, { storageState: 'e2e-results/.auth/state.json' })).newPage();
  for (const path of UNWARMED_PATHS) {
    // 頁面要真的載入成功，編譯才算發生；失敗時這個測試量不到東西
    const response = await other.goto(path);
    expect(response?.status(), path).toBeLessThan(400);
    // 重載發生在編譯完成後的幾秒內
    await other.waitForTimeout(4_000);
  }
  // 最後一頁編譯完後再等一段：重載沒有事件可等，只能等過它通常發生的時間再看有沒有發生
  await other.waitForTimeout(6_000);
  expect(navigations, '開著的登入頁被整頁重載').toEqual([]);
  // 頁面仍可操作：寄送驗證碼要 hydration 完成才會顯示結果（擋錯熱更新訊息時，表單會變成原生送出）
  await watched.getByLabel('email').fill(`e2e-reload-${Date.now()}@example.com`);
  await watched.getByRole('button', { name: '寄送驗證碼' }).click();
  await expect(watched.getByText('驗證碼已寄出')).toBeVisible();
  await watched.context().close();
  await other.context().close();
});
