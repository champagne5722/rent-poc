import type { Page } from '@playwright/test';
import { contextInitializers } from '../baseline/session';
import { must } from '../helpers/business';
import { authHeadersFor, installOriginAuth, quickSign } from '../../scripts/ci/demo-acceptance-core.mjs';
import type { WalkTarget } from './target';

// 示範站對象（#1278 第二段）：這一輪只寫好，不執行，也不對示範站發請求。
// 與 local 的差異只有兩處：
// 1. 登入：第一層保護（Basic Auth）。驗證用密碼只從環境變數 DEMO_VERIFY_PASSWORD 讀，只在記憶體，不印出、不寫檔；
//    瀏覽器經 context.route 補標頭（不用 httpCredentials：Playwright 1.65 設了它之後任何導覽都卡到逾時），page.request 經 authHeadersFor 補標頭。
//    之後仍走 email 驗證碼（/demo/otp），和 local 相同。
// 2. 簽署：點點簽沙盒。以簽署連結替每位簽署人 Quick Sign，等網站收到完成通知（最多 30 分鐘）。簽署連結只在記憶體，不印出。
// 已知缺口（這一輪只寫好，不執行）：
// - 登入還缺第一層保護標頭：contextInitializers 只補到瀏覽器 context 的請求；e2e/baseline/session.ts 的 signIn 與 helpers 用 page.request 取
//   /demo/otp 與打 API，不經 context.route，所以沒有 Authorization 標頭，對示範站會回 401。執行前要讓 page.request 也補標頭（例如在 newUserContext 之後
//   對 context.request 設 extraHTTPHeaders，只給同一個 origin）。
// - 附件二與不動產說明書的簽署連結取得方式還沒有範例（部署後驗收只做契約書），completeDocument 先明確失敗，不假裝通過。

const TIMEOUT_MS = 30 * 60 * 1000;

export function demoTarget(): WalkTarget {
  const origin = (process.env.BASE_URL ?? '').replace(/\/$/, '');
  const config = { origin, user: process.env.DEMO_VERIFY_USER ?? 'verify', password: process.env.DEMO_VERIFY_PASSWORD ?? '' };
  if (!origin || !config.password) throw new Error('示範站走查需要 BASE_URL 與 DEMO_VERIFY_PASSWORD');
  contextInitializers.push((context) => installOriginAuth(context, config));
  const headers = (path: string): Record<string, string> => authHeadersFor(new URL(path, origin).href, config) as Record<string, string>;

  return {
    name: 'demo',
    signingGap: '點點簽沙盒簽署（Quick Sign）',
    // 示範站會寄交付信：預期是「已寄出」，能做的是重寄
    consentDelivery: { status: '已寄出', action: '重寄' },
    async completeContract(page: Page, contractId: string) {
      const started = Date.now();
      const signed = new Set<string>();
      for (;;) {
        const status = await page.request.get(`/api/contracts/${contractId}`, { headers: headers(`/api/contracts/${contractId}`) });
        if (((await status.json().catch(() => null)) as { data?: { status?: string } } | null)?.data?.status === 'completed') return;
        if (Date.now() - started > TIMEOUT_MS) throw new Error(`逾時：等了 ${TIMEOUT_MS / 1000} 秒，網站還沒收到完成通知（已簽 ${signed.size} 位）`);
        const path = `/api/contracts/${contractId}/sign-link`;
        const link = await page.request.get(path, { headers: headers(path) });
        if (link.status() === 200) {
          const data = ((await link.json()) as { data?: { role?: string; email?: string; sign_link?: string } }).data ?? {};
          const key = `${data.role}:${String(data.email).toLowerCase()}`;
          if (!signed.has(key)) {
            await quickSign(String(data.sign_link)); // 錯誤訊息不含連結
            signed.add(key);
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    },
    async completeDocument(page: Page, caseId: string, type) {
      // 取得文件簽署連結的 API 還沒有驗收範例，先確認文件存在再明確失敗
      await must(page, '讀案件文件', 'GET', `/api/cases/${caseId}`);
      throw new Error(`示範站的 ${type} 簽署（點點簽沙盒）還沒有寫：缺文件簽署連結的取得方式，見 e2e/walkthrough/target-demo.ts`);
    },
  };
}
