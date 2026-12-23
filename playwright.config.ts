import { defineConfig } from '@playwright/test';

// E2E 安全網（MIL-168，ADR-0090）。不要直接跑 `playwright test`，請用 `npm run e2e` 或 `npm run e2e:visual`。
// 外殼 scripts/e2e/run-e2e.sh 會先啟動 PGlite 與 dev server，再呼叫這份設定。
//
// 兩個測試專案：
// - flows：只驗證使用者看得到的行為。UI 重構後必須通過。
// - visual：截圖比對。重構改外觀時失敗是預期的，基準只在階段驗收時更新。
// 選擇器一律用角色、文字與 label，不用 class 名稱或 DOM 結構。

const baseURL = process.env.BASE_URL ?? 'http://localhost:3410';

/** 截圖與流程共用的固定環境：桌機寬度、台北時區、繁體中文。 */
const fixedEnvironment = {
  baseURL,
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  timezoneId: 'Asia/Taipei',
  locale: 'zh-TW',
  colorScheme: 'light' as const,
  trace: 'retain-on-failure' as const,
  screenshot: 'only-on-failure' as const,
};

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e-results',
  // dev server 與 PGlite 都是單一連線，測試一個接一個跑
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  // next dev 第一次編譯每條路由要數十秒，時間限制放寬
  timeout: 120_000,
  expect: {
    timeout: 20_000,
    // 同一台機器連跑兩次要一致，所以容許值只留給文字邊緣的抗鋸齒雜訊
    toHaveScreenshot: { threshold: 0.1, maxDiffPixels: 50, animations: 'disabled', caret: 'hide' },
  },
  // failure-reporter：失敗的測試一結束就印錯誤訊息。list 把錯誤留到最後才印，工作被逾時中止時就看不到（#1222）
  reporter: [['list'], ['./e2e/helpers/failure-reporter.ts']],
  // 基準檔不帶作業系統名稱，路徑固定
  snapshotPathTemplate: '{testDir}/screenshots/{testFilePath}/{arg}{ext}',
  projects: [
    { name: 'setup', testMatch: 'setup/*.setup.ts', use: fixedEnvironment },
    {
      name: 'flows',
      testMatch: 'flows/*.e2e.ts',
      dependencies: ['setup'],
      use: { ...fixedEnvironment, storageState: 'e2e-results/.auth/state.json' },
    },
    {
      name: 'visual',
      testMatch: 'visual/*.e2e.ts',
      dependencies: ['setup'],
      use: { ...fixedEnvironment, storageState: 'e2e-results/.auth/state.json' },
    },
    // 五種業務走查（#1278）：每個業務從入口走到合約生效，每一步留截圖，失敗記下停在哪一步。
    // 不在 npm run e2e（flows）與 e2e:visual 裡，不依賴 setup。啟動方式見 e2e/walkthrough/five-businesses.walk.ts 與 .github/workflows/walkthrough.yml。
    {
      name: 'walkthrough',
      testMatch: 'walkthrough/*.walk.ts',
      // 找不到按鈕時 20 秒就失敗，由步驟記成「停在第 N 步」（預設沒有上限，會一直等到測試逾時，什麼都沒留下）
      use: { ...fixedEnvironment, actionTimeout: 20_000 },
    },
    // 前台找租屋地圖的電腦版與手機版截圖（#1324）與示範租屋的照片截圖（#1327，前台沒有登入，後台那一組自己用示範帳號登入）：不依賴 setup，不留 trace。
    // 啟動方式見 .github/workflows/map-shots.yml 與 e2e/map-shots/search-map.shot.ts。不在 npm run e2e 與 e2e:visual 裡。
    // launchOptions：執行機沒有顯示卡，地圖要用軟體繪圖（SwiftShader）才有 WebGL。
    {
      name: 'map-shots',
      testMatch: 'map-shots/*.shot.ts',
      use: {
        ...fixedEnvironment,
        trace: 'off',
        screenshot: 'off',
        actionTimeout: 20_000,
        launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
      },
    },
    // 現況基準（MIL-170）：全站頁面的截圖、量測與 impeccable audit。只量測與記錄，沒有斷言，
    // 不在 npm run e2e 與 e2e:visual 裡。副檔名用 .baseline.ts，flows 與 visual 的 testMatch 不會撿到。
    // 執行方式見 docs/ui/baseline/README.md。
    {
      name: 'baseline',
      testMatch: 'baseline/*.baseline.ts',
      dependencies: ['setup'],
      use: { ...fixedEnvironment, storageState: 'e2e-results/.auth/state.json' },
    },
  ],
});
